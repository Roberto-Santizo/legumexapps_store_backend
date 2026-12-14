import ExcelJS from "exceljs"
import { addImportValidation, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { INGREDIENT_TYPE_LABELS, SOURCE_COLUMNS } from "../constants/productionImport.constant"
import { SOURCE_BULK_SHEETS, SOURCE_BULK_TRANSFORMATIONS_HEADER, SOURCE_BULK_WARNING_PERCENT } from "../constants/sourceBulkUpdate.constant"

export interface SourceBulkExportRow {
    code: string
    displayName: string
    ingredientType: string | null
    costPerPound: number
    yieldPercentage: number | null
    transformationCount: number
}

const BRAND = "173F35"
const INFO = "7A8A85"
const INPUT_ROWS = 2000
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } })
const typeLabels = Object.values(INGREDIENT_TYPE_LABELS).map(labels => labels[0])
const typeLabel = (type: string | null) => type ? INGREDIENT_TYPE_LABELS[type as keyof typeof INGREDIENT_TYPE_LABELS]?.[0] ?? type : null

function instructionsSheet(workbook: ExcelJS.Workbook, count: number) {
    const sheet = workbook.addWorksheet(SOURCE_BULK_SHEETS.instructions, { properties: { tabColor: { argb: BRAND } } })
    sheet.columns = [{ width: 4 }, { width: 115 }]
    const title = sheet.addRow(["", "Materias primas de origen: crear y actualizar"])
    title.getCell(2).font = { size: 16, bold: true, color: { argb: BRAND } }
    sheet.addRow(["", count
        ? `Este archivo trae las ${count} materias primas de origen de hoy, con su costo por libra y su recuperación.`
        : "Aún no hay materias primas de origen: escriba una fila por cada una en la hoja Orígenes."])
    sheet.addRow([])
    const lines = [
        ["1", "Vaya a la hoja Orígenes. Para CREAR, agregue una fila con un código nuevo. Para ACTUALIZAR, cambie el nombre, tipo, costo o recuperación de una fila existente."],
        ["2", "Puede borrar las filas que no cambian, o dejarlas: las que quedan igual no se tocan. Un origen que no está en el archivo tampoco se toca (nunca se borra)."],
        ["3", "No cambie el Código de una fila existente: es la llave. Si lo cambia, se crea un origen nuevo y el anterior queda igual."],
        ["4", "Suba el archivo en Producción → Materias primas de origen → Carga masiva. Antes de guardar verá qué se crea, qué cambia (anterior, nuevo y %) y cuánto queda el costo de cada transformación."],
        ["5", "Se guarda todo o nada. Si una fila tiene error, se indica la fila y la columna, y no se guarda ningún cambio."],
        ["", ""],
        ["•", "Cambiar el costo o la recuperación recalcula todas las transformaciones de ese origen y su costo en Materias Primas. Las cotizaciones ya guardadas no cambian."],
        ["•", `La vista previa resalta los costos y recuperaciones que cambian ${SOURCE_BULK_WARNING_PERCENT}% o más, y los costos que quedan en 0, para que los revise.`],
        ["•", "Costo por libra en dólares, hasta 12 decimales. Recuperación en %, mayor que 0 y hasta 100 (45 o 45 %, no 0.45)."],
        ["•", "Todas las columnas son obligatorias. La columna Transformaciones (consulta) es solo informativa: no se importa."],
        ["•", "No use fórmulas en las celdas: pegue los valores (si calcula un +5 %, copie y pegue como valores, redondeado)."],
    ]
    for (const [marker, value] of lines) sheet.addRow([marker, value]).getCell(2).alignment = { wrapText: true, vertical: "top" }
}

function sourcesSheet(workbook: ExcelJS.Workbook, rows: SourceBulkExportRow[]) {
    const sheet = workbook.addWorksheet(SOURCE_BULK_SHEETS.data, { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }], properties: { defaultRowHeight: 20, tabColor: { argb: "2E7D5B" } } })
    sheet.columns = [
        ...SOURCE_COLUMNS.map(column => ({ header: column.header, key: column.key, width: column.width })),
        { header: SOURCE_BULK_TRANSFORMATIONS_HEADER, key: "transformationCount", width: 18 },
    ]
    sheet.getColumn("costPerPound").numFmt = "#,##0.00##########"
    sheet.getColumn("yieldPercentage").numFmt = "0.####"
    const header = sheet.getRow(1)
    header.height = 36
    header.eachCell((cell, index) => {
        const column = SOURCE_COLUMNS[index - 1]
        cell.font = { bold: true, color: { argb: "FFFFFF" } }
        cell.fill = solid(column ? BRAND : INFO)
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }
        cell.note = column ? `Obligatorio. ${column.note}` : "Solo consulta: cuántas transformaciones usan este origen (se recalculan si cambia el costo o la recuperación). No se importa."
    })
    for (const source of rows) {
        const row = sheet.addRow({
            code: source.code, displayName: source.displayName, ingredientType: typeLabel(source.ingredientType),
            costPerPound: source.costPerPound, yieldPercentage: source.yieldPercentage, transformationCount: source.transformationCount,
        })
        row.getCell("transformationCount").font = { color: { argb: "5F6B66" } }
        // Datos que faltan en orígenes antiguos: se pintan para que se capturen.
        for (const key of ["ingredientType", "yieldPercentage"] as const) if (source[key] == null) row.getCell(key).fill = solid("FDECEA")
    }
    const typeColumn = sheet.getColumn("ingredientType").letter
    addImportValidation(sheet, `${typeColumn}2:${typeColumn}${INPUT_ROWS}`, {
        type: "list", allowBlank: true, formulae: [`"${typeLabels.join(",")}"`], showErrorMessage: true, errorTitle: "Tipo de materia prima", error: `Elija: ${typeLabels.join(", ")}.`,
    })
    sheet.autoFilter = { from: "A1", to: { row: 1, column: SOURCE_COLUMNS.length + 1 } }
}

export async function buildSourceBulkWorkbook(rows: SourceBulkExportRow[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()
    workbook.title = "Materias primas de origen"
    instructionsSheet(workbook, rows.length)
    sourcesSheet(workbook, rows)
    workbook.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: "visible" }]
    return writeWorkbookToBuffer(workbook)
}
