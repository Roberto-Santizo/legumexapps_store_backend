import type ExcelJS from "exceljs"
import { normalizeImportText } from "../../../shared/utils/excelImport.util"
import { businessDayKey } from "../../../shared/utils/businessTime.util"
import type { RowIssue } from "../../../shared/errors/AppError"
import { LABOR_IMPORT_COLUMN, LABOR_IMPORT_COLUMNS, LABOR_IMPORT_MAX_ROWS, LABOR_IMPORT_OPTIONAL_COLUMNS, LABOR_IMPORT_SHEET } from "../constants/laborImport.constant"
import type { LaborImportLine, LaborImportSettings } from "../constants/laborImport.constant"
import { saveLaborLineSchema, saveLaborTemplateSchema } from "../schemas/laborTemplate.schema"
import type { SaveLaborLineInput, SaveLaborTemplateInput } from "../schemas/laborTemplate.schema"
import { resolveLaborCalendar } from "./laborTemplateCalendar"
import { calculateLaborTemplate } from "./laborTemplateCalculation"
import { getLaborReference } from "./laborTemplateReference"

const C = LABOR_IMPORT_COLUMN
type ImportRow = { row: number; cells: (ExcelJS.Cell | null)[] }
type AddIssue = (row: number, field: string, key: string, params?: Record<string, unknown>) => void
const text = (row: ImportRow, column: number) => row.cells[column]?.text.trim() ?? ""
const hasAmount = (row: ImportRow) => text(row, C.salary) !== "" || text(row, C.bonus) !== ""
const hasFormula = (cell: ExcelJS.Cell) => cell.value && typeof cell.value === "object" && ("formula" in cell.value || "sharedFormula" in cell.value)

// Código de línea: el mismo formato del catálogo y espacio para el prefijo "MOD-" del código de plantilla (≤ 60).
const LINE_CODE = /^[A-Z0-9_-]{1,56}$/

// Montos pegados como texto desde otros sistemas: "Q 4,500.00", "4,500", "4500.5". Las comas solo se aceptan como
// separador de miles bien agrupado ("4,50" sigue rechazado: sería ambiguo). El resultado es exacto.
function amount(row: ImportRow, column: number) {
    const value = row.cells[column]?.value
    if (typeof value === "number") return value
    const valueText = text(row, column).replace(/^Q\s*/i, "").replace(/\s+/g, "")
    if (/^\d+(\.\d+)?$/.test(valueText)) return Number(valueText)
    return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(valueText) ? Number(valueText.replace(/,/g, "")) : Number.NaN
}

function readRows(workbook: ExcelJS.Workbook, issue: AddIssue): ImportRow[] {
    // Un libro de una sola hoja con otro nombre (copiado o renombrado) se acepta: los encabezados se validan igual.
    const sheet = workbook.getWorksheet(LABOR_IMPORT_SHEET) ?? (workbook.worksheets.length === 1 ? workbook.worksheets[0] : undefined)
    if (!sheet) { issue(1, LABOR_IMPORT_SHEET, "sheet"); return [] }
    // Solo cuentan filas con datos: filas vacías con formato no deben disparar el límite.
    let dataRows = 0
    sheet.eachRow(row => { if (row.number > 1) dataRows++ })
    if (dataRows > LABOR_IMPORT_MAX_ROWS) { issue(1, LABOR_IMPORT_SHEET, "limit", { max: LABOR_IMPORT_MAX_ROWS }); return [] }
    const columns = new Map<string, number>()
    sheet.getRow(1).eachCell((cell, index) => {
        const header = normalizeImportText(cell.text)
        if (columns.has(header)) issue(1, cell.text, "duplicate")
        if (!LABOR_IMPORT_COLUMNS.some(label => normalizeImportText(label) === header)) issue(1, cell.text, "column")
        if (hasFormula(cell)) issue(1, cell.address, "formula")
        columns.set(header, index)
    })
    const missing = LABOR_IMPORT_COLUMNS.filter(label => !LABOR_IMPORT_OPTIONAL_COLUMNS.includes(label) && !columns.has(normalizeImportText(label)))
    for (const label of missing) issue(1, label, "column")
    if (missing.length) return []
    const rows: ImportRow[] = []
    sheet.eachRow((row, index) => {
        if (index === 1) return
        const cells = LABOR_IMPORT_COLUMNS.map(label => {
            const column = columns.get(normalizeImportText(label))
            return column === undefined ? null : row.getCell(column)
        })
        if (cells.every(cell => !cell || (!cell.text.trim() && !cell.value))) return
        row.eachCell(cell => {
            if (hasFormula(cell)) issue(index, cell.address, "formula")
        })
        rows.push({ row: index, cells })
    })
    return rows
}

export type LaborImportPlanEntry = {
    row: number
    input: SaveLaborTemplateInput
    calculation: ReturnType<typeof calculateLaborTemplate>
    // Línea que no existe en el catálogo: se crea en la misma transacción, antes de la plantilla.
    newLine?: SaveLaborLineInput
}

export function planLaborWorkbook(workbook: ExcelJS.Workbook, lines: LaborImportLine[], existingCodes: string[], now = new Date(), settings: LaborImportSettings = getLaborReference().settings, plantName = getLaborReference().plantName) {
    const issues: RowIssue[] = []
    const issue: AddIssue = (row, field, key, params) => {
        if (!issues.some(entry => entry.row === row && entry.field === field && entry.key === `errors.labor_import_${key}`)) issues.push({ sheet: LABOR_IMPORT_SHEET, row, field, key: `errors.labor_import_${key}`, params: { field, ...params } })
    }
    const column = (index: number) => LABOR_IMPORT_COLUMNS[index]
    const rows = readRows(workbook, issue)
    // Only the LINE is validated against the catalog (decisión del dueño, 2026-12-01): a template may have
    // different positions than its catalog line, as the individual form already allows. PUESTO and the template
    // name come from the file. With a LÍNEA code, that line is used or, if it does not exist, created with the
    // file's positions (2026-12-02). Without it (five-column format), the line is resolved from the position code:
    // a known catalog position keeps its line; otherwise the active line whose code is the prefix followed only by
    // digits (1LNDTA033 → 1LNDTA).
    const byCode = new Map(lines.map(line => [line.code.toUpperCase(), line]))
    const activeLines = lines.filter(line => line.isActive)
    const catalog = new Map<string, LaborImportLine>()
    const ambiguous = new Set<string>()
    for (const line of activeLines) for (const position of line.positions) {
        if (catalog.has(position.code)) ambiguous.add(position.code)
        catalog.set(position.code, line)
    }
    const lineByPrefix = (positionCode: string) => activeLines
        .filter(line => positionCode.startsWith(line.code.toUpperCase()) && /^\d+$/.test(positionCode.slice(line.code.length)))
        .sort((a, b) => b.code.length - a.code.length)[0]
    const existing = new Set(existingCodes.map(value => value.toUpperCase()))
    const byLine = new Map<string, { line?: LaborImportLine; rows: ImportRow[] }>()
    const seen = new Set<string>()
    for (const row of rows) {
        const positionCode = text(row, C.position).toUpperCase()
        const lineCode = text(row, C.line).toUpperCase()
        let line: LaborImportLine | undefined
        if (lineCode) {
            if (!LINE_CODE.test(lineCode)) { issue(row.row, column(C.line), "lineCode", { line: lineCode }); continue }
            line = byCode.get(lineCode)
            if (line && !line.isActive) { issue(row.row, column(C.line), "inactiveLine", { line: lineCode }); continue }
            // Las plantillas del formulario manual tienen una línea propia con su mismo código, oculta del catálogo:
            // sin esta validación la vista previa la daba por nueva y la confirmación fallaba con un conflicto.
            if (!line && existing.has(lineCode)) { issue(row.row, column(C.line), "lineTaken", { line: lineCode }); continue }
        } else {
            line = ambiguous.has(positionCode) ? undefined : catalog.get(positionCode) ?? lineByPrefix(positionCode)
            if (!line) { issue(row.row, column(C.position), "reference"); continue }
        }
        const shift = text(row, C.shift).toUpperCase()
        if (line && shift && shift !== line.shift) issue(row.row, column(C.shift), "shift", { line: line.code, shift: line.shift })
        if (!positionCode) issue(row.row, column(C.position), "value")
        else if (seen.has(positionCode)) issue(row.row, column(C.position), "duplicate")
        seen.add(positionCode)
        const key = line?.code ?? lineCode
        const group = byLine.get(key) ?? { line, rows: [] }
        group.rows.push(row)
        byLine.set(key, group)
    }
    const calendar = resolveLaborCalendar("current_year", now)
    const plans: LaborImportPlanEntry[] = []
    let selected = 0
    for (const [lineCode, { line, rows: positions }] of byLine) {
        if (!positions.some(hasAmount)) continue
        selected++
        const before = issues.length
        const hasReferenceErrors = positions.some(row => issues.some(entry => entry.row === row.row))
        const firstRow = positions[0].row
        const templateCode = `MOD-${lineCode}`
        if (existing.has(templateCode)) issue(firstRow, column(C.template), "exists")
        // Every row of one line must carry the same PLANTILLA name: it becomes the template's name.
        const templateName = text(positions[0], C.template)
        for (const row of positions) if (text(row, C.template) !== templateName) issue(row.row, column(C.template), "templateName", { line: lineCode })
        for (const row of positions) for (const index of [C.salary, C.bonus]) if (/%/.test(row.cells[index]?.numFmt ?? "")) issue(row.row, column(index), "amount")
        let newLine: SaveLaborLineInput | undefined
        if (!line) {
            // Línea nueva: turno AM/PM igual en todas sus filas; nombre = PLANTILLA; puestos = los del archivo.
            const shift = text(positions[0], C.shift).toUpperCase()
            for (const row of positions) if (!["AM", "PM"].includes(text(row, C.shift).toUpperCase()) || text(row, C.shift).toUpperCase() !== shift) issue(row.row, column(C.shift), "newLineShift", { line: lineCode })
            const parsedLine = saveLaborLineSchema.safeParse({
                code: lineCode, displayName: templateName, plantName, shift, isActive: true, expectedVersion: 0,
                positions: positions.map(row => ({ code: text(row, C.position).toUpperCase(), jobTitle: text(row, C.jobTitle) })),
            })
            if (parsedLine.success) newLine = parsedLine.data
            else if (issues.length === before) issue(firstRow, column(C.line), "value")
        }
        const parsed = saveLaborTemplateSchema.safeParse({
            code: templateCode, lineCode, displayName: templateName || line?.displayName, isActive: true,
            weeklyHours: settings.weeklyHours, benefits: structuredClone(settings.benefits),
            effectiveFrom: businessDayKey(now), changeReason: "Carga de salario mensual y bono decreto desde Excel de RR. HH.",
            calendarMode: "current_year", daysPerYear: calendar.daysPerYear, expectedVersion: 0,
            positions: positions.map(row => ({
                code: text(row, C.position).toUpperCase(), jobTitle: text(row, C.jobTitle), isActive: true,
                salaryMonthlyGtq: amount(row, C.salary), bonusMonthlyGtq: amount(row, C.bonus),
                applicableBenefitCodes: settings.benefits.map(benefit => benefit.code),
            })),
        })
        if (!parsed.success) for (const error of parsed.error.issues) {
            const [section, index, field] = error.path
            if (section === "positions" && typeof index === "number" && positions[index]) {
                const target = field === "salaryMonthlyGtq" ? C.salary : field === "bonusMonthlyGtq" ? C.bonus : field === "jobTitle" ? C.jobTitle : C.position
                issue(positions[index].row, column(target), target === C.salary || target === C.bonus ? "amount" : "value")
            } else issue(firstRow, column(C.template), "configuration")
        }
        else if (issues.length === before && !hasReferenceErrors) {
            const { calendarMode, daysPerYear, weeklyHours, positions: calculatedPositions, benefits } = parsed.data
            plans.push({ row: firstRow, input: parsed.data, ...(newLine ? { newLine } : {}),
                calculation: calculateLaborTemplate({ calendarMode, daysPerYear, weeklyHours, positions: calculatedPositions, benefits }, calendar.calendarYear) })
        }
    }
    if (!selected) issue(2, "Salario Mensual / Bono Decreto", "selection")
    return { plans, issues, summary: { selected, templates: plans.length, newLines: plans.filter(plan => plan.newLine).length, positions: plans.reduce((count, plan) => count + plan.input.positions.length, 0), includedPositions: plans.reduce((count, plan) => count + plan.calculation.includedPositions, 0), errors: issues.length } }
}
