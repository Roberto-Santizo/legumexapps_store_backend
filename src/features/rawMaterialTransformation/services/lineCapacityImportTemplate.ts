import ExcelJS from "exceljs"
import { writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { LINE_CAPACITY_COLUMNS, LINE_CAPACITY_SHEETS, LINE_CAPACITY_WARNING_PERCENT } from "../constants/lineCapacityImport.constant"

export interface LineCapacityExportRow { lineName: string; lineCode: string; skuCode: string; productName?: string; capacityLbPerHour: number; isPrimary: boolean }

const BRAND = "173F35"
const INFO_FILL = "EEF1F0"

function instructions(workbook: ExcelJS.Workbook) {
    const sheet = workbook.addWorksheet(LINE_CAPACITY_SHEETS.instructions, { properties: { tabColor: { argb: BRAND } } })
    sheet.columns = [{ width: 4 }, { width: 120 }]
    const title = sheet.addRow(["", "Rendimientos por línea: libras por hora de cada SKU en cada línea"])
    title.getCell(2).font = { name: "Calibri", size: 16, bold: true, color: { argb: BRAND } }
    const lines: [string, string][] = [
        ["", "Es el mismo formato del archivo de rendimientos de planta: puede subir ese archivo tal cual."],
        ["•", "Código de línea: el de planta (1REM2A) o el de la plantilla (MOD-1REM2A)."],
        ["•", "Código de SKU: el SKU que sale de la línea. Si es la salida de una ruta (PCS…, SEC…), la ruta usa este rendimiento en esa etapa; si es un producto que sale desde bodega, lo usa el reempaque."],
        ["•", "El SKU puede cargarse antes de que exista en el sistema: se conecta solo cuando se crea con ese código."],
        ["•", "Rendimiento: libras de ese SKU por hora de línea. En cero o vacío la fila se omite (la línea no hace ese SKU)."],
        ["•", "Principal (opcional): Sí en la línea que reempaca el SKU cuando tiene rendimiento en varias líneas."],
        ["•", "Las líneas que no existen en el sistema se omiten y se listan en la vista previa: cree la línea y vuelva a subir el archivo."],
        ["•", "Crea los rendimientos nuevos y actualiza los que cambiaron (recalculando las transformaciones que los usan). Lo que no viene en el archivo no se toca."],
        ["•", `La vista previa resalta los cambios de ${LINE_CAPACITY_WARNING_PERCENT} % o más. Nada se guarda hasta que confirme, y se guarda todo o nada.`],
    ]
    for (const [marker, text] of lines) sheet.addRow([marker, text]).getCell(2).alignment = { wrapText: true }
}

export async function buildLineCapacityWorkbook(rows: LineCapacityExportRow[]) {
    const workbook = new ExcelJS.Workbook()
    workbook.title = "Rendimientos por línea"
    instructions(workbook)
    const sheet = workbook.addWorksheet(LINE_CAPACITY_SHEETS.data, { views: [{ state: "frozen", ySplit: 1 }], properties: { defaultRowHeight: 20, tabColor: { argb: "2E7D5B" } } })
    sheet.columns = LINE_CAPACITY_COLUMNS.map(column => ({ header: column.header, width: column.width }))
    const head = sheet.getRow(1)
    head.height = 30
    LINE_CAPACITY_COLUMNS.forEach((column, index) => {
        const cell = head.getCell(index + 1)
        cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: column.required ? "FFFFFF" : "1F2A27" } }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: column.required ? BRAND : "C9D3CF" } }
        cell.alignment = { vertical: "middle", wrapText: true }
        cell.note = `${column.required ? "Obligatorio. " : ""}${column.note}`
    })
    for (const row of rows) {
        const added = sheet.addRow([row.lineName, row.lineCode, row.skuCode, row.productName ?? "", row.capacityLbPerHour, row.isPrimary ? "Sí" : ""])
        for (const index of [1, 4]) added.getCell(index).fill = { type: "pattern", pattern: "solid", fgColor: { argb: INFO_FILL } }
    }
    sheet.getColumn(5).numFmt = "#,##0.####"
    sheet.autoFilter = { from: "A1", to: { row: 1, column: LINE_CAPACITY_COLUMNS.length } }
    return writeWorkbookToBuffer(workbook)
}
