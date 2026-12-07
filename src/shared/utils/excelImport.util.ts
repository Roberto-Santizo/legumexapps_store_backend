import ExcelJS from "exceljs"
import { AppError, ExcelImportParseError } from "../errors/AppError"
import type { ParsedRow } from "./parsedWorkbook"
import { readXlsxArchive, writeStoredZip } from "./xlsxArchive.util"
import { parseXlsxData } from "./xlsxDataParser.util"

export function validateXlsxBuffer(buffer: unknown): asserts buffer is Buffer {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
    if (buffer.length > 5 * 1024 * 1024) throw new AppError(422, "errors.bulk_import_file_too_large")
    // XLSX contains ZIP local file headers. A signature alone does not establish validity;
    // ExcelJS must still parse the ZIP, workbook XML and worksheet relationships.
    if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
}

// Plumbing compartido por las cargas masivas de Excel del admin: encabezados tolerantes a variaciones
// de tipeo, inserción atómica, filas vacías ignoradas. Lo que cambia por catálogo (columnas,
// validaciones, mapeos de texto libre a keys internas) vive en la carpeta de cada feature.

// Rango Unicode de "combining diacritical marks" (U+0300-U+036F) construido con
// String.fromCodePoint en vez de un literal embebido en el regex -- evita cualquier ambigüedad
// de encoding entre el código fuente y los acentos que en realidad tiene que reconocer.
const COMBINING_DIACRITICS_REGEX = new RegExp(`[${String.fromCodePoint(0x0300)}-${String.fromCodePoint(0x036f)}]`, "g")

// Lo que puede quedar de una celda de Excel ya leída (ver readImportCell): null significa "columna no
// mapeada o celda vacía", nunca "el archivo trae la palabra null".
export type ImportCellValue = string | number | null

// trim + minúsculas + sin acentos -- tolera variaciones razonables de tipeo tanto en
// encabezados como en texto libre de celdas ("Material de Paletización" vs
// "material de paletizacion" vs "PALLET"). Recibe ImportCellValue (nunca el objeto enriquecido
// que ExcelJS puede dejar en una celda -- ver extractCellValue) para no terminar normalizando
// silenciosamente a "[object object]".
export function normalizeImportText(value: ImportCellValue): string {
    return String(value ?? "")
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(COMBINING_DIACRITICS_REGEX, "")
}

// ExcelJS puede devolver el valor de una celda como string/number/boolean directo, o como un
// objeto enriquecido (fórmulas, hipervínculos, texto con formato) -- ningún archivo de import
// espera fórmulas, pero se cubre el caso para no reventar con `[object Object]` si alguien pega
// una celda con formato raro. Compartido por readImportCell (celdas de datos) y mapImportHeaders
// (celdas de encabezado) -- mismo tipo de valor crudo, mismo desempaquetado.
function extractCellValue(value: unknown): ImportCellValue {
    if (value === null || value === undefined) return null
    if (typeof value === "object") {
        const rich = value as { text?: string; result?: unknown; richText?: { text: string }[] }
        if (rich.richText) return rich.richText.map(part => part.text).join("")
        if (typeof rich.result === "string" || typeof rich.result === "number") return rich.result
        if (typeof rich.text === "string") return rich.text
        return null
    }
    // Una celda booleana (ej. casilla de verificación pegada por error) no tiene sentido para
    // ningún campo de texto/número de estos imports -- se pasa como texto para que el validador
    // de cada feature la rechace con un mensaje claro en vez de que este helper reviente de tipos.
    return typeof value === "string" || typeof value === "number" ? value : typeof value === "boolean" ? String(value) : null
}

export function readImportCell(row: ParsedRow, columnIndex: number | undefined): ImportCellValue {
    if (columnIndex === undefined) return null
    return extractCellValue(row.getCell(columnIndex).value)
}

// Fila "en blanco" = todas las columnas que SÍ se lograron mapear del encabezado están vacías en
// esa fila -- huecos típicos que deja Excel entre bloques de datos, no se cuentan como error.
export function isImportRowBlank<TField extends string>(row: ParsedRow, columnIndexByField: Map<TField, number>): boolean {
    return Array.from(columnIndexByField.values()).every(columnIndex => {
        const value = readImportCell(row, columnIndex)
        return value === null || value === ""
    })
}

export interface ImportColumnDef {
    header: string
    // Encabezados alternativos aceptados (ya normalizados con normalizeImportText) -- tolera
    // variaciones razonables sin obligar a que el archivo calce carácter por carácter con la
    // plantilla descargable.
    aliases: string[]
}

// Mapea la fila de encabezados (fila 1) a la columna física en la que está cada campo conocido,
// por alias normalizado -- así el archivo no tiene que respetar un orden fijo de columnas.
export function mapImportHeaders<TField extends string>(
    headerRow: ParsedRow,
    columns: Record<TField, ImportColumnDef>
): Map<TField, number> {
    const columnIndexByField = new Map<TField, number>()
    const entries = Object.entries(columns) as [TField, ImportColumnDef][]
    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const normalized = normalizeImportText(extractCellValue(cell.value))
        const field = entries.find(([, def]) => def.aliases.includes(normalized))?.[0]
        if (field) columnIndexByField.set(field, colNumber)
    })
    return columnIndexByField
}


const COMMENT_RELATIONSHIP = /<(?:\w+:)?Relationship\b[^>]*\bType="[^"]*\/(?:comments|vmlDrawing)"[^>]*\/>/g
const LEGACY_DRAWING = /<(?:\w+:)?legacyDrawing\b[^>]*\/>/g

// Same archive without the worksheet relationships to cell comments and their VML drawings.
// null when there were none to remove (the failure has another cause) or ExcelJS still fails.
async function loadWithoutCellComments(archive: Map<string, Buffer>): Promise<ExcelJS.Workbook | null> {
    const repaired = new Map(archive)
    let changed = false
    for (const [name, data] of archive) {
        const isSheetRels = /^xl\/worksheets\/_rels\/[^/]+\.xml\.rels$/.test(name)
        const isSheet = /^xl\/worksheets\/[^/]+\.xml$/.test(name)
        if (!isSheetRels && !isSheet) continue
        const xml = data.toString("utf-8")
        const cleaned = xml.replace(isSheetRels ? COMMENT_RELATIONSHIP : LEGACY_DRAWING, "")
        if (cleaned !== xml) {
            repaired.set(name, Buffer.from(cleaned, "utf-8"))
            changed = true
        }
    }
    if (!changed) return null
    const workbook = new ExcelJS.Workbook()
    try {
        await workbook.xlsx.load(writeStoredZip(repaired) as unknown as Parameters<typeof workbook.xlsx.load>[0])
        return workbook.worksheets.length ? workbook : null
    } catch {
        return null
    }
}

export async function loadWorkbookFromBuffer(buffer: Buffer, options: { requireStyles?: boolean } = {}): Promise<ExcelJS.Workbook> {
    validateXlsxBuffer(buffer)
    let archive: Map<string, Buffer>
    try { archive = await readXlsxArchive(buffer) }
    catch (cause) { throw new ExcelImportParseError(cause) }
    const workbook = new ExcelJS.Workbook()
    try {
        await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
        if (!workbook.worksheets.length) throw new Error("XLSX contains no readable worksheets")
    } catch (cause) {
        // Cell comments saved by tools other than Excel (e.g. xl/comments/comment1.xml with absolute targets)
        // are valid OOXML, but ExcelJS only finds xl/commentsN.xml and crashes. No importer reads comments:
        // retry with ExcelJS without them, keeping styles and data intact.
        const withoutComments = await loadWithoutCellComments(archive)
        if (withoutComments) return withoutComments
        // Some importers use number formats to distinguish percentages from ordinary numbers.
        // Their inputs must not fall back to the data-only adapter, which discards styles.
        if (options.requireStyles) throw new ExcelImportParseError(cause)
        try {
            const data = parseXlsxData(archive)
            // One compatibility adapter for all importers, using only normalized data.
            // Keep the editable ExcelJS API for existing template round-trip callers.
            const recovered = new ExcelJS.Workbook()
            for (const sheet of data.sheets) {
                const target = recovered.addWorksheet(sheet.name)
                for (const cell of sheet.cells) target.getRow(cell.row).getCell(cell.column).value = cell.value as ExcelJS.CellValue
                if (sheet.rowCount) target.getRow(sheet.rowCount)
            }
            if (process.env.NODE_ENV === "development") console.debug("Excel import primary parser failed; fallback succeeded.")
            return recovered
        } catch (fallbackCause) {
            throw new ExcelImportParseError(cause, fallbackCause)
        }
    }
    return workbook
}

export async function writeWorkbookToBuffer(workbook: ExcelJS.Workbook): Promise<Buffer> {
    return workbook.xlsx.writeBuffer() as unknown as Promise<Buffer>
}

// ExcelJS supports range validations, but omits this API from its Worksheet type.
// A single range avoids materializing thousands of empty cells and compressing their validations.
export function addImportValidation(sheet: ExcelJS.Worksheet, range: string, validation: ExcelJS.DataValidation) {
    const ranges = (sheet as ExcelJS.Worksheet & { dataValidations: { add: (range: string, validation: ExcelJS.DataValidation) => void } }).dataValidations
    ranges.add(range, validation)
}
