import ExcelJS from "exceljs"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { CAPACITY_COLUMNS, COST_COLUMNS, PRODUCTION_SHEETS, ROUTE_COLUMNS, SOURCE_COLUMNS } from "../constants/productionImport.constant"
import { planProductionWorkbook, readNumber } from "./productionImportPlan"
import { buildProductionImportTemplate } from "./productionImportTemplate"

const catalog = {
    templates: [{ code: "MOD-1LMPRA", displayName: "Recorte piña", resourceType: "labor", lineName: "Recorte", shift: "AM" }],
    sources: [{ code: "MANGO-TA", displayName: "Mango Tommy", costPerPound: 0.2, yieldPercentage: 50 }],
    hasRate: true,
}
const template = async () => loadWorkbookFromBuffer(await buildProductionImportTemplate(catalog), { requireStyles: true })
const add = (workbook: ExcelJS.Workbook, sheet: string, rows: unknown[][]) => { for (const row of rows) workbook.getWorksheet(sheet)!.addRow(row) }
const keys = (plan: ReturnType<typeof planProductionWorkbook>) => plan.issues.map(issue => `${issue.sheet}:${issue.row}:${issue.key.replace("errors.production_import_", "")}`)

async function pineapple() {
    const workbook = await template()
    add(workbook, PRODUCTION_SHEETS.sources, [["PINA-MD2", "Piña MD2", "Fruta", 0.12, "45%"]])
    add(workbook, PRODUCTION_SHEETS.capacities, [
        ["PINA-MD2", "MOD-1LMPRA", "Recorte", "Materia prima", 1800],
        ["pina-md2", "CONG-IQ1", "Túnel (congelado)", "recortado", "2,500"],
    ])
    add(workbook, PRODUCTION_SHEETS.routes, [
        ["PINA-CUB-IQF", "Piña en cubos IQF", "IQF pineapple chunks", "", "PINA-MD2", "Congelado", "Recorte", "MOD-1LMPRA", null],
        ["pina-cub-iqf", "", "", "", "", "", "tunel", "CONG-IQ1", 100],
    ])
    add(workbook, PRODUCTION_SHEETS.costs, [
        ["PINA-CUB-IQF", "$0.02", 10000, "Empaques", "Bolsa 40 lb", "Por unidad", 0.85, 40],
        ["PINA-CUB-IQF", null, null, "otros", "Sanitización", "Por libra procesada", 0.004, null],
    ])
    return workbook
}

test("the downloadable workbook has the sheets in flow order, the documented headers and no data rows", async () => {
    const workbook = await template()
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([
        PRODUCTION_SHEETS.instructions, PRODUCTION_SHEETS.sources, PRODUCTION_SHEETS.capacities, PRODUCTION_SHEETS.routes, PRODUCTION_SHEETS.costs, PRODUCTION_SHEETS.catalog,
    ])
    for (const [sheet, columns] of [[PRODUCTION_SHEETS.sources, SOURCE_COLUMNS], [PRODUCTION_SHEETS.capacities, CAPACITY_COLUMNS], [PRODUCTION_SHEETS.routes, ROUTE_COLUMNS], [PRODUCTION_SHEETS.costs, COST_COLUMNS]] as const) {
        expect(workbook.getWorksheet(sheet)!.getRow(1).values).toEqual([undefined, ...columns.map(column => column.header)])
        expect(workbook.getWorksheet(sheet)!.rowCount).toBe(1)
    }
    expect(workbook.getWorksheet(PRODUCTION_SHEETS.catalog)!.getCell("A2").text).toBe("MOD-1LMPRA")
    // Una plantilla sin llenar no carga nada: se informa que está vacía, sin errores de encabezados.
    expect(keys(planProductionWorkbook(workbook))).toEqual([`${PRODUCTION_SHEETS.sources}:2:empty`])
})

test("reads a complete flow: list words without accents or case, percentages, currency text and grouped rows", async () => {
    const plan = planProductionWorkbook(await pineapple())
    expect(plan.issues).toEqual([])
    expect(plan.sources).toEqual([{ row: 2, input: { code: "PINA-MD2", displayName: "Piña MD2", ingredientType: "fruit", costPerPound: 0.12, yieldPercentage: 45 } }])
    expect(plan.capacities.map(({ stage, inputState, capacityLbPerHour }) => [stage, inputState, capacityLbPerHour])).toEqual([["trimming", "raw_material", 1800], ["freezing", "trimmed", 2500]])
    expect(plan.routes).toHaveLength(1)
    expect(plan.routes[0]).toMatchObject({
        outputCode: "PINA-CUB-IQF", outputName: "Piña en cubos IQF", outputNameEn: "IQF pineapple chunks", routeName: "Piña en cubos IQF", sourceCode: "PINA-MD2", targetState: "frozen",
        stages: [{ row: 2, stage: "trimming", templateCode: "MOD-1LMPRA" }, { row: 3, stage: "freezing", templateCode: "CONG-IQ1", conversionPercentage: 100 }],
        freightPerPound: 0.02, inputQuantityPounds: 10000,
        costs: [
            { row: 2, category: "packaging", conceptName: "Bolsa 40 lb", costBasis: "per_unit", amount: 0.85, poundsPerUnit: 40 },
            { row: 3, category: "other", conceptName: "Sanitización", costBasis: "per_processed_pound", amount: 0.004, poundsPerUnit: null },
        ],
    })
})

test("a route without additional costs only needs its freight row", async () => {
    const workbook = await template()
    add(workbook, PRODUCTION_SHEETS.routes, [["MANGO-CUB", "Mango en cubos", "", "", "MANGO-TA", "Congelado", "Recorte", "MOD-1LMPRA", null]])
    add(workbook, PRODUCTION_SHEETS.costs, [["mango-cub", 0]])
    const plan = planProductionWorkbook(workbook)
    expect(plan.issues).toEqual([])
    expect(plan.routes[0]).toMatchObject({ freightPerPound: 0, inputQuantityPounds: null, costs: [] })
})

test("each problem points to its sheet, row and column", async () => {
    const workbook = await pineapple()
    add(workbook, PRODUCTION_SHEETS.sources, [["pina-md2", "Repetida", "Fruta", 0.1, 40], ["BAN", "Banano", "Tubérculo", 0.1, 40], ["COCO", "Coco", "Fruta", null, 40]])
    add(workbook, PRODUCTION_SHEETS.capacities, [["PINA-MD2", "MOD-1LMPRA", "Recorte", "Materia prima", 900], ["PINA-MD2", "MOD-1LMPRA", "Pelado", "Materia prima", 0]])
    add(workbook, PRODUCTION_SHEETS.routes, [
        ["PINA-CUB-IQF", "Otro nombre", "", "", "", "", "Lavado", "MOD-1LMPRA", null],
        ["PINA-JUGO", "Jugo", "", "", "PINA-MD2", "Semielaborado", "Proceso", "MOD-1LMPRA", 120],
    ])
    add(workbook, PRODUCTION_SHEETS.costs, [
        ["SIN-RUTA", 0],
        ["PINA-JUGO", 0, null, "Empaques", "Caja", "Por lote", 2, null],
    ])
    expect(keys(planProductionWorkbook(workbook))).toEqual(expect.arrayContaining([
        `${PRODUCTION_SHEETS.sources}:3:duplicate`,
        `${PRODUCTION_SHEETS.sources}:4:list`,
        `${PRODUCTION_SHEETS.sources}:5:required`,
        `${PRODUCTION_SHEETS.capacities}:4:duplicateCapacity`,
        `${PRODUCTION_SHEETS.capacities}:5:list`,
        `${PRODUCTION_SHEETS.routes}:4:groupMismatch`,
        `${PRODUCTION_SHEETS.routes}:5:conversion`,
        `${PRODUCTION_SHEETS.costs}:4:costsWithoutRoute`,
        `${PRODUCTION_SHEETS.costs}:5:poundsRequired`,
    ]))
})

test("a route without a costs row and costs with a missing freight are rejected", async () => {
    const workbook = await pineapple()
    add(workbook, PRODUCTION_SHEETS.routes, [["MANGO-CUB", "Mango en cubos", "", "", "MANGO-TA", "Congelado", "Recorte", "MOD-1LMPRA", null]])
    workbook.getWorksheet(PRODUCTION_SHEETS.costs)!.getRow(2).getCell(2).value = null
    expect(keys(planProductionWorkbook(workbook))).toEqual(expect.arrayContaining([
        `${PRODUCTION_SHEETS.routes}:4:costsMissing`,
        `${PRODUCTION_SHEETS.costs}:2:freightRequired`,
    ]))
})

test("formulas, unknown headers and too many decimals are rejected", async () => {
    const workbook = await pineapple()
    workbook.getWorksheet(PRODUCTION_SHEETS.sources)!.getRow(2).getCell(4).value = { formula: "0.1+0.02", result: 0.12 }
    workbook.getWorksheet(PRODUCTION_SHEETS.capacities)!.getRow(1).getCell(7).value = "Comentario"
    workbook.getWorksheet(PRODUCTION_SHEETS.costs)!.getRow(2).getCell(7).value = "0.1234567890123"
    const plan = planProductionWorkbook(workbook)
    expect(keys(plan)).toEqual(expect.arrayContaining([`${PRODUCTION_SHEETS.sources}:2:formula`, `${PRODUCTION_SHEETS.capacities}:1:column`]))
    expect(plan.issues.some(issue => issue.sheet === PRODUCTION_SHEETS.costs && issue.row === 2 && issue.key === "errors.decimal_too_many_digits")).toBe(true)
})

test("more cost lines than the maximum is reported on the route's first costs row instead of failing", async () => {
    const workbook = await template()
    add(workbook, PRODUCTION_SHEETS.routes, [["MANGO-CUB", "Mango en cubos", "", "", "MANGO-TA", "Congelado", "Recorte", "MOD-1LMPRA", null]])
    add(workbook, PRODUCTION_SHEETS.costs, Array.from({ length: 101 }, (_, index) => ["MANGO-CUB", index ? null : 0, null, "Otros costos", `Concepto ${index}`, "Por libra procesada", 0.001, null]))
    const plan = planProductionWorkbook(workbook)
    expect(plan.routes).toEqual([])
    expect(plan.issues).toEqual([expect.objectContaining({ sheet: PRODUCTION_SHEETS.costs, row: 2, field: "Concepto", key: "errors.production_import_tooManyCosts", params: expect.objectContaining({ output: "MANGO-CUB", max: 100 }) })])
})

test("a percentage between 0 and 1 without the % sign is rejected as a likely fraction; with the sign it is kept", async () => {
    const workbook = await template()
    add(workbook, PRODUCTION_SHEETS.sources, [
        ["FRACCION", "Escrita como fracción", "Fruta", 0.12, 0.45],
        ["TEXTO", "Fracción como texto", "Fruta", 0.12, "0.45"],
        ["EXPLICITA", "Menos de 1 % a propósito", "Fruta", 0.12, "0.45%"],
        ["COMPLETA", "Porcentaje completo", "Fruta", 0.12, 45],
    ])
    add(workbook, PRODUCTION_SHEETS.routes, [["MANGO-CUB", "Mango en cubos", "", "", "MANGO-TA", "Congelado", "Recorte", "MOD-1LMPRA", 0.9]])
    add(workbook, PRODUCTION_SHEETS.costs, [["MANGO-CUB", 0]])
    const plan = planProductionWorkbook(workbook)
    expect(keys(plan).filter(key => key.endsWith("percentFraction"))).toEqual([
        `${PRODUCTION_SHEETS.sources}:2:percentFraction`,
        `${PRODUCTION_SHEETS.sources}:3:percentFraction`,
        `${PRODUCTION_SHEETS.routes}:2:percentFraction`,
    ])
    expect(plan.sources.map(source => [source.input.code, source.input.yieldPercentage])).toEqual([["EXPLICITA", 0.45], ["COMPLETA", 45]])
})

test("readNumber accepts currency text and percentages exactly", () => {
    const cell = (value: ExcelJS.CellValue, numFmt?: string) => ({ value, numFmt, text: value == null ? "" : String(value) }) as unknown as ExcelJS.Cell
    expect(readNumber(cell("$1,250.50"))).toBe(1250.5)
    expect(readNumber(cell("US$ 0.35"))).toBe(0.35)
    expect(readNumber(cell("45%"), true)).toBe(45)
    expect(readNumber(cell(0.455, "0.0%"), true)).toBe(45.5)
    expect(readNumber(cell(45), true)).toBe(45)
    expect(readNumber(cell("  "))).toBeUndefined()
    expect(readNumber(cell("4,50"))).toBeNaN()
    expect(readNumber(cell("abc"))).toBeNaN()
})
