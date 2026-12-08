import ExcelJS from "exceljs"
import { PACKAGING_IMPORT_COLUMNS } from "../../features/packaging/constants/packagingImport.constant"

export type PackagingSheetRow = Record<string, string | number | null | undefined>

export const PACKAGING_IMPORT_HEADERS = Object.values(PACKAGING_IMPORT_COLUMNS).map(column => column.header)

// Archivo .xlsx real con la hoja "Empaques" y TODOS los encabezados de la plantilla actual. Las filas van por
// encabezado; si una fila no trae "Nombre (Inglés)", se usa el mismo "Nombre" (la columna es obligatoria).
export async function buildPackagingImportWorkbook(rows: PackagingSheetRow[], options: { omit?: string[]; sheetName?: string } = {}): Promise<Buffer> {
    const headers = PACKAGING_IMPORT_HEADERS.filter(header => !options.omit?.includes(header))
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(options.sheetName ?? "Empaques")
    sheet.addRow(headers)
    for (const row of rows) {
        const filled: PackagingSheetRow = Object.keys(row).length && !("Nombre (Inglés)" in row) ? { ...row, "Nombre (Inglés)": row["Nombre"] } : row
        sheet.addRow(headers.map(header => filled[header] ?? null))
    }
    return Buffer.from(await workbook.xlsx.writeBuffer())
}
