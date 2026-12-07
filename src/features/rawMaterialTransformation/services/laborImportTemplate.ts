import ExcelJS from "exceljs"
import { addImportValidation, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { LABOR_IMPORT_COLUMN, LABOR_IMPORT_COLUMNS, LABOR_IMPORT_EXAMPLE_LINES, LABOR_IMPORT_SHEET } from "../constants/laborImport.constant"
import type { LaborImportLine } from "../constants/laborImport.constant"

// Formato de carga con DOS líneas de ejemplo (2026-12-02): antes traía el catálogo completo (713 filas) y no
// permitía líneas nuevas. La hoja no se protege: RR. HH. agrega o borra filas, líneas y puestos libremente.
export async function buildLaborImportTemplate(sourceLines: LaborImportLine[]) {
    const workbook = new ExcelJS.Workbook()
    workbook.title = "RR. HH. · Salario mensual y bono decreto"
    const sheet = workbook.addWorksheet(LABOR_IMPORT_SHEET, {
        views: [{ state: "frozen", ySplit: 1 }],
        properties: { defaultRowHeight: 28, tabColor: { argb: "173F35" } },
        pageSetup: { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" },
    })
    const widths = [14, 10, 46, 18, 32, 20, 20]
    sheet.columns = LABOR_IMPORT_COLUMNS.map((header, index) => ({ header, width: widths[index] }))
    sheet.getRow(1).height = 34
    sheet.getRow(1).eachCell(cell => {
        cell.font = { name: "Calibri", size: 12, bold: true, color: { argb: "FFFFFF" } }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "173F35" } }
        cell.alignment = { vertical: "middle", wrapText: true }
    })
    sheet.getCell("A1").note = "Código de la línea (cuadrilla), por ejemplo 1LMPRA. Si el código no existe en el sistema, la carga crea la línea nueva con los puestos de sus filas. Puede borrar los ejemplos y agregar las filas que necesite."
    sheet.getCell("B1").note = "AM o PM. Obligatorio para una línea nueva; en una línea existente debe coincidir con su turno."
    sheet.getCell("C1").note = "Nombre de la plantilla. Debe ser el mismo en todas las filas de una línea."
    sheet.getCell("D1").note = "Código único de la posición, por ejemplo 1LMPRA001."
    sheet.getCell("F1").note = "Salario mensual en quetzales, número con hasta 2 decimales. No sume prestaciones ni bono. Complete todas las filas de la línea que va a cargar; una línea sin importes queda pendiente."
    sheet.getCell("G1").note = "Bono decreto separado del salario. Escriba 0 si no aplica. Un vacío no significa cero. El sistema calcula las prestaciones."
    const lines = sourceLines.filter(line => line.isActive && line.positions.length)
        .sort((a, b) => a.positions.length - b.positions.length || a.code.localeCompare(b.code))
        .slice(0, LABOR_IMPORT_EXAMPLE_LINES)
    for (const [lineIndex, line] of lines.entries()) {
        const positions = line.positions.slice().sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true }))
        for (const [index, position] of positions.entries()) {
            const row = sheet.addRow([line.code, line.shift, line.displayName, position.code, position.jobTitle, null, null])
            row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
                const amount = columnNumber - 1 >= LABOR_IMPORT_COLUMN.salary
                cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: amount ? "FFF2CC" : lineIndex % 2 ? "E8EFEC" : "F0F3F5" } }
                cell.font = { name: "Calibri", size: 11, color: { argb: "182D29" } }
                cell.alignment = { vertical: "middle", wrapText: true, horizontal: amount ? "right" : "left" }
                cell.border = { bottom: { style: "hair", color: { argb: "DAE2DE" } }, ...(index === 0 ? { top: { style: "medium", color: { argb: "173F35" } } } : {}) }
            })
        }
    }
    // Validaciones hasta una fila amplia: RR. HH. agrega filas debajo de los ejemplos.
    const lastRow = Math.max(sheet.rowCount, 1000)
    addImportValidation(sheet, `B2:B${lastRow}`, { type: "list", allowBlank: true, formulae: ['"AM,PM"'], showErrorMessage: true, errorTitle: "Turno", error: "Escriba AM o PM." })
    for (const column of ["F", "G"]) {
        sheet.getColumn(column).numFmt = '"Q"#,##0.00'
        addImportValidation(sheet, `${column}2:${column}${lastRow}`, {
            type: "decimal", operator: "between", allowBlank: true, formulae: [0, 1000000],
            showErrorMessage: true, errorTitle: "Ingrese un monto en quetzales", error: "Use un número de 0 a 1000000 con máximo 2 decimales. Escriba 0 si no aplica.",
            showInputMessage: true, promptTitle: "Monto mensual en GTQ", prompt: "El sistema calcula las prestaciones automáticamente.",
        })
    }
    sheet.autoFilter = { from: "A1", to: { row: Math.max(sheet.rowCount, 1), column: LABOR_IMPORT_COLUMNS.length } }
    sheet.headerFooter.oddFooter = "&LLínea, turno, plantilla, posición, puesto, salario y bono · GTQ&RPágina &P de &N"
    return writeWorkbookToBuffer(workbook)
}
