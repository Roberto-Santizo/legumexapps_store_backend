import ExcelJS from "exceljs"
import { addImportValidation, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import {
    CAPACITY_COLUMNS, COST_BASIS_LABELS, COST_CATEGORY_LABELS, COST_COLUMNS, INGREDIENT_TYPE_LABELS, PRODUCTION_SHEETS, ROUTE_COLUMNS,
    SOURCE_COLUMNS, STAGE_LABELS, STATE_LABELS,
} from "../constants/productionImport.constant"
import type { ProductionColumn } from "../constants/productionImport.constant"

export interface ProductionTemplateCatalog {
    templates: { code: string; lineCode: string; displayName: string; resourceType: string; lineName: string; shift: string }[]
    sources: { code: string; displayName: string; costPerPound: number; yieldPercentage: number | null }[]
    hasRate: boolean
}

const BRAND = "173F35"
const INPUT_ROWS = 2000
const RESOURCE_LABELS: Record<string, string> = { labor: "Mano de obra", equipment: "Equipo", energy: "Recurso energético" }
const list = (labels: Record<string, readonly string[]>) => Object.values(labels).map(values => values[0])
const columnLetter = (index: number) => String.fromCharCode(65 + index)

function styleHeader(row: ExcelJS.Row) {
    row.height = 34
    row.eachCell(cell => {
        cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFF" } }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } }
        cell.alignment = { vertical: "middle", wrapText: true }
    })
}

// Hoja de captura vacía: encabezados con nota, listas desplegables y formatos. Los ejemplos van en Instrucciones
// para que nunca se importen por descuido.
function dataSheet(workbook: ExcelJS.Workbook, name: string, columns: ProductionColumn[], tabColor: string) {
    const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }], properties: { defaultRowHeight: 20, tabColor: { argb: tabColor } } })
    sheet.columns = columns.map(column => ({ header: column.header, width: column.width }))
    styleHeader(sheet.getRow(1))
    columns.forEach((column, index) => {
        const cell = sheet.getRow(1).getCell(index + 1)
        cell.note = `${column.required ? "Obligatorio. " : ""}${column.note}`
    })
    sheet.autoFilter = { from: "A1", to: { row: 1, column: columns.length } }
    return sheet
}

function listValidation(sheet: ExcelJS.Worksheet, columns: ProductionColumn[], key: string, values: string[], title: string) {
    const index = columns.findIndex(column => column.key === key)
    const letter = columnLetter(index)
    addImportValidation(sheet, `${letter}2:${letter}${INPUT_ROWS}`, {
        type: "list", allowBlank: true, formulae: [`"${values.join(",")}"`], showErrorMessage: true, errorTitle: title, error: `Elija: ${values.join(", ")}.`,
    })
}

function numberFormat(sheet: ExcelJS.Worksheet, columns: ProductionColumn[], key: string, format: string) {
    sheet.getColumn(columns.findIndex(column => column.key === key) + 1).numFmt = format
}

function instructions(workbook: ExcelJS.Workbook, catalog: ProductionTemplateCatalog) {
    const sheet = workbook.addWorksheet(PRODUCTION_SHEETS.instructions, { properties: { tabColor: { argb: BRAND } } })
    sheet.columns = [{ width: 4 }, { width: 120 }]
    const title = sheet.addRow(["", "Carga de Producción: de la materia prima de origen al costo por libra procesada"])
    title.getCell(2).font = { name: "Calibri", size: 16, bold: true, color: { argb: BRAND } }
    const lines: [string, string][] = [
        ["", "Llene las hojas en este orden. Puede dejar vacía una hoja si ya tiene esos datos en el sistema."],
        ["1", "Orígenes: la materia prima tal como se compra, con su costo por libra y su recuperación (%)."],
        ["2", "Rendimientos por línea: cuántas libras por hora de cada SKU saca cada línea (como el archivo de rendimientos de planta). El SKU es el código de salida de la ruta."],
        ["3", "Rutas: una fila por etapa. Las filas con el mismo Código de salida forman una ruta (origen → materia prima procesada)."],
        ["4", "Costos de transformación: flete y costos adicionales (empaques, otros) de cada ruta, una fila por concepto."],
        ["", ""],
        ["", "Reglas"],
        ["•", "Todo se relaciona por código, nunca por nombre. Las líneas y plantillas deben existir y estar activas (vea la hoja Catálogo); puede escribir el código de línea (1PIQ1A) o el de plantilla (MOD-1PIQ1A)."],
        ["•", "La mano de obra, el equipo y la energía NO se capturan: salen de las plantillas de cada etapa."],
        ["•", "Esta carga solo crea. Una fila idéntica a lo que ya existe se omite; si es distinta, se marca error: cámbiela en su pantalla."],
        ["•", "Un vacío no significa cero: escriba 0 donde no aplique (por ejemplo, el flete)."],
        ["•", "No use fórmulas en las celdas de captura; pegue los valores."],
        ["•", "Primero se valida y se muestra el costo por libra de cada salida. Nada se guarda hasta que confirme, y se guarda todo o nada."],
        ["", ""],
        ["", catalog.hasRate ? "Tipo de cambio: configurado." : "ATENCIÓN: no hay tipo de cambio configurado. Configúrelo en Parámetros de producción antes de cargar rutas."],
        ["", ""],
        ["", "Ejemplo (piña congelada): copie la idea, no las filas"],
    ]
    for (const [marker, text] of lines) {
        const row = sheet.addRow([marker, text])
        row.getCell(2).alignment = { wrapText: true }
        if (text === "Reglas" || text.startsWith("Ejemplo")) row.getCell(2).font = { bold: true, size: 12, color: { argb: BRAND } }
        if (text.startsWith("ATENCIÓN")) row.getCell(2).font = { bold: true, color: { argb: "B42318" } }
    }
    const examples: [string, string[], string[][]][] = [
        [PRODUCTION_SHEETS.sources, SOURCE_COLUMNS.map(column => column.header), [["PINA-MD2", "Piña MD2 en campo", "Fruta", "0.12", "45"]]],
        [PRODUCTION_SHEETS.capacities, CAPACITY_COLUMNS.map(column => column.header), [
            ["1LNDTA", "PINA-CUB-IQF", "2200"],
            ["1PIQ1A", "PINA-CUB-IQF", "2200"],
        ]],
        [PRODUCTION_SHEETS.routes, ROUTE_COLUMNS.map(column => column.header), [
            ["PINA-CUB-IQF", "Piña en cubos IQF", "IQF pineapple chunks", "", "PINA-MD2", "Congelado", "Recorte", "1LNDTA"],
            ["PINA-CUB-IQF", "", "", "", "", "", "Proceso", "1PIQ1A"],
        ]],
        [PRODUCTION_SHEETS.costs, COST_COLUMNS.map(column => column.header), [
            ["PINA-CUB-IQF", "0.02", "10000", "Empaques", "Bolsa 40 lb", "Por unidad", "0.85", "40"],
            ["PINA-CUB-IQF", "", "", "Otros costos", "Sanitización", "Por libra procesada", "0.004", ""],
        ]],
    ]
    for (const [name, headers, rows] of examples) {
        sheet.addRow([])
        const caption = sheet.addRow(["", `Hoja ${name}`])
        caption.getCell(2).font = { bold: true }
        const table = sheet.addRow(["", headers.join("  |  ")])
        table.getCell(2).font = { bold: true, color: { argb: "FFFFFF" } }
        table.getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } }
        for (const values of rows) sheet.addRow(["", values.map(value => value || "—").join("  |  ")]).getCell(2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "F0F3F5" } }
    }
}

function catalogSheet(workbook: ExcelJS.Workbook, catalog: ProductionTemplateCatalog) {
    const sheet = workbook.addWorksheet(PRODUCTION_SHEETS.catalog, { views: [{ state: "frozen", ySplit: 1 }], properties: { tabColor: { argb: "7A8A85" } } })
    sheet.columns = [
        { header: "Código de línea", width: 18 }, { header: "Código de plantilla", width: 22 }, { header: "Plantilla", width: 40 }, { header: "Tipo de recurso", width: 20 }, { header: "Línea", width: 30 }, { header: "Turno", width: 8 },
        { header: "", width: 4 },
        { header: "Origen existente", width: 22 }, { header: "Nombre", width: 36 }, { header: "Costo por libra (USD)", width: 20 }, { header: "Recuperación (%)", width: 18 },
    ]
    styleHeader(sheet.getRow(1))
    sheet.getCell("G1").fill = { type: "pattern", pattern: "none" }
    const rows = Math.max(catalog.templates.length, catalog.sources.length)
    for (let index = 0; index < rows; index++) {
        const template = catalog.templates[index]
        const source = catalog.sources[index]
        sheet.addRow([
            template?.lineCode || null, template?.code ?? null, template?.displayName ?? null, template ? RESOURCE_LABELS[template.resourceType] ?? template.resourceType : null, template?.lineName ?? null, template?.shift ?? null,
            null, source?.code ?? null, source?.displayName ?? null, source?.costPerPound ?? null, source?.yieldPercentage ?? null,
        ])
    }
    sheet.getCell("A1").note = "Solo consulta: esta hoja no se importa. Líneas y plantillas activas que puede usar en Rendimientos por línea y Rutas (sirve cualquiera de los dos códigos)."
    sheet.getCell("H1").note = "Solo consulta: orígenes que ya existen. Puede usarlos en las demás hojas sin volver a escribirlos en Orígenes."
    return catalog.templates.length
}

export async function buildProductionImportTemplate(catalog: ProductionTemplateCatalog) {
    const workbook = new ExcelJS.Workbook()
    workbook.title = "Carga de Producción"
    instructions(workbook, catalog)

    const sources = dataSheet(workbook, PRODUCTION_SHEETS.sources, SOURCE_COLUMNS, "2E7D5B")
    listValidation(sources, SOURCE_COLUMNS, "ingredientType", list(INGREDIENT_TYPE_LABELS), "Tipo de materia prima")
    numberFormat(sources, SOURCE_COLUMNS, "costPerPound", "0.00####")

    const capacities = dataSheet(workbook, PRODUCTION_SHEETS.capacities, CAPACITY_COLUMNS, "2E7D5B")
    numberFormat(capacities, CAPACITY_COLUMNS, "capacityLbPerHour", "#,##0.####")

    const routes = dataSheet(workbook, PRODUCTION_SHEETS.routes, ROUTE_COLUMNS, "2E7D5B")
    listValidation(routes, ROUTE_COLUMNS, "targetState", list(STATE_LABELS).filter(value => value !== "Materia prima"), "Estado de salida")
    listValidation(routes, ROUTE_COLUMNS, "stage", list(STAGE_LABELS), "Etapa")

    const costs = dataSheet(workbook, PRODUCTION_SHEETS.costs, COST_COLUMNS, "2E7D5B")
    listValidation(costs, COST_COLUMNS, "category", list(COST_CATEGORY_LABELS), "Categoría")
    listValidation(costs, COST_COLUMNS, "costBasis", list(COST_BASIS_LABELS), "Base del costo")
    numberFormat(costs, COST_COLUMNS, "freightPerPound", "0.00####")
    numberFormat(costs, COST_COLUMNS, "amount", "0.00####")

    const templateCount = catalogSheet(workbook, catalog)
    // Lista desplegable de códigos de línea desde la hoja Catálogo (sin bloquear: el servidor valida igual y acepta
    // también el código de plantilla).
    if (templateCount) {
        const range = `'${PRODUCTION_SHEETS.catalog}'!$A$2:$A$${templateCount + 1}`
        for (const [sheet, columns] of [[capacities, CAPACITY_COLUMNS], [routes, ROUTE_COLUMNS]] as const) {
            const letter = columnLetter(columns.findIndex(column => column.key === "templateCode"))
            addImportValidation(sheet, `${letter}2:${letter}${INPUT_ROWS}`, { type: "list", allowBlank: true, formulae: [range], showErrorMessage: false })
        }
    }
    return writeWorkbookToBuffer(workbook)
}
