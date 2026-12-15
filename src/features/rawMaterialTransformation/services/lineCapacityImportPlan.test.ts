import ExcelJS from "exceljs"
import { LINE_CAPACITY_SHEETS } from "../constants/lineCapacityImport.constant"
import { capacityChange, planLineCapacityWorkbook } from "./lineCapacityImportPlan"

// Archivo tal como lo entrega planta: encabezados en mayúsculas y "RENDIMIETO" con su error de dedo.
function plantFile(rows: unknown[][], headers: unknown[] = ["LINEA", "CODIGO LINEA", "CODIGO SKU", "PRODUCTO", "RENDIMIETO"], sheetName = "Hoja1") {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(sheetName)
    sheet.addRow(headers)
    for (const row of rows) sheet.addRow(row)
    return workbook
}
const keys = (plan: ReturnType<typeof planLineCapacityWorkbook>) => plan.issues.map(issue => `${issue.row}:${issue.key.replace("errors.line_capacity_import_", "")}`)

test("reads the plant file as is: first sheet, plant headers, SKU in uppercase, zeros kept as skipped rows", () => {
    const plan = planLineCapacityWorkbook(plantFile([
        ["REEMPAQUE 8", "1REM2A", " ptc1030131 ", "GV MANGO CHUNKS 6 X 48 OZ", 1250.5],
        ["PICADO IQF 1", "1PIQ1A", "PINA-CUB-IQF", "Piña en cubos", "2,200"],
        ["PICADO IQF 1", "1PIQ1A", "PINA-TRI-IQF", "Piña triángulo", 0],
        [null, null, null, null, null],
    ]))
    expect(plan.issues).toEqual([])
    expect(plan.sheet).toBe("Hoja1")
    expect(plan.hasPrimaryColumn).toBe(false)
    expect(plan.rows.map(row => [row.row, row.lineCode, row.skuCode, row.capacityLbPerHour, row.isPrimary])).toEqual([
        [2, "1REM2A", "PTC1030131", 1250.5, undefined],
        [3, "1PIQ1A", "PINA-CUB-IQF", 2200, undefined],
        [4, "1PIQ1A", "PINA-TRI-IQF", null, undefined],
    ])
    expect(plan.rows[0]).toMatchObject({ lineName: "REEMPAQUE 8", productName: "GV MANGO CHUNKS 6 X 48 OZ" })
})

test("the downloaded template sheet wins over other sheets and the Principal column is read", () => {
    const workbook = plantFile([["X", "1REM2A", "SKU-A", 1]], ["A", "B", "C", "D"], LINE_CAPACITY_SHEETS.instructions)
    const data = workbook.addWorksheet(LINE_CAPACITY_SHEETS.data)
    data.addRow(["Línea", "Código de línea", "Código de SKU", "Producto", "Rendimiento (lb/h)", "Principal", "Comentario"])
    data.addRow(["", "1REM2A", "SKU-A", "", 900, "Sí", "ignorado"])
    data.addRow(["", "1REM8A", "SKU-A", "", 800, "", ""])
    const plan = planLineCapacityWorkbook(workbook)
    expect(plan.issues).toEqual([])
    expect(plan.hasPrimaryColumn).toBe(true)
    expect(plan.rows.map(row => [row.lineCode, row.isPrimary])).toEqual([["1REM2A", true], ["1REM8A", false]])
})

test("reports every problem on its row; an identical repeated row is ignored", () => {
    const plan = planLineCapacityWorkbook(plantFile([
        ["", "", "SKU-A", "", 100],
        ["", "1REM2A", "", "", 100],
        ["", "1REM2A", "SKU-B", "", "mucho"],
        ["", "1REM2A", "SKU-B", "", -5],
        ["", "1REM2A", "SKU-C", "", { formula: "1+1", result: 2 }],
        ["", "1REM2A", "SKU-D", "", 100],
        ["", "1rem2a", "sku-d", "", 100],
        ["", "1REM2A", "SKU-D", "", 150],
        ["", "1REM2A", "X".repeat(61), "", 100],
    ]))
    expect(keys(plan)).toEqual(["2:required", "3:required", "4:capacity", "5:capacity", "6:formula", "9:duplicate", "10:skuCode"])
    expect(plan.rows.map(row => row.skuCode)).toEqual(["SKU-D"])
})

test("missing required columns, empty file and two primary lines for one SKU", () => {
    expect(keys(planLineCapacityWorkbook(plantFile([["L", "1REM2A"]], ["LINEA", "CODIGO LINEA"])))).toEqual(["1:column", "1:column"])
    expect(keys(planLineCapacityWorkbook(plantFile([])))).toEqual(["2:empty"])
    const primary = planLineCapacityWorkbook(plantFile([["", "1REM2A", "SKU-A", "", 1, "si"], ["", "1REM8A", "SKU-A", "", 2, "x"]],
        ["LINEA", "CODIGO LINEA", "CODIGO SKU", "PRODUCTO", "RENDIMIENTO", "PRINCIPAL"]))
    expect(keys(primary)).toEqual(["3:primaryDuplicate"])
})

test("capacityChange gives the percent against the saved value and warns from 20 %", () => {
    expect(capacityChange("1000", 1100)).toEqual({ before: 1000, after: 1100, percent: 10, warning: false })
    expect(capacityChange(1000, 750)).toEqual({ before: 1000, after: 750, percent: -25, warning: true })
})
