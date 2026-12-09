import Decimal from "decimal.js"
import { createHash } from "node:crypto"
import type { ParsedWorksheet } from "../../../shared/utils/parsedWorkbook"
import type { RowIssue } from "../../../shared/errors/AppError"
import { parseExactNumber, zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { isImportRowBlank, mapImportHeaders, normalizeImportText, readImportCell } from "../../../shared/utils/excelImport.util"
import { getPackagingVolumeLimits, packagingVolumePricingSchema } from "../schemas/packagingVolumePricing.schema"
import {
    PACKAGING_COST_AMOUNT_FIELDS,
    PACKAGING_COST_FIELDS,
    PACKAGING_COST_UPDATE_COLUMNS,
    PACKAGING_COST_WARNING_PERCENT,
    REQUIRED_PACKAGING_COST_UPDATE_COLUMNS,
    type PackagingCostField,
} from "../constants/packagingCostUpdate.constant"

type Stored = number | string | null | undefined

// Lo que el plan necesita de cada empaque guardado (valores crudos de la base, con todas sus cifras).
export interface StoredPackagingCosts {
    id: number
    code: string
    displayName: string
    classification: string
    packagingRole: string
    isActive: boolean
    unitCost: Stored
    lowVolumeMaximumQuantity: Stored
    mediumVolumeMaximumQuantity: Stored
    mediumVolumeMinimumQuantity: Stored
    mediumVolumeUnitCost: Stored
    highVolumeUnitCost: Stored
    highVolumeMaximumQuantity: Stored
    fourthVolumeMaximumQuantity: Stored
    fourthVolumeUnitCost: Stored
}

export type CostValues = Record<PackagingCostField, number | null>
export type CostWarning = "large_change" | "zero_cost" | "removed"

export interface CostFieldChange {
    field: PackagingCostField
    before: string | null
    after: string | null
    percent: number | null
    warning: CostWarning | null
}

export interface PackagingCostChange {
    row: number
    id: number
    code: string
    displayName: string
    classification: string
    fields: CostFieldChange[]
    // Valores completos que quedan guardados (límites efectivos explícitos).
    next: CostValues
}

export interface PackagingCostUpdatePlan {
    rows: number
    unchanged: number
    changes: PackagingCostChange[]
    issues: RowIssue[]
    previewHash: string
}

const num = (value: Stored) => value == null || value === "" ? null : Number(value)
const text = (value: number | null) => value == null ? null : new Decimal(value).toFixed()
const LIMIT_FIELDS = ["lowVolumeMaximumQuantity", "mediumVolumeMaximumQuantity", "highVolumeMaximumQuantity", "fourthVolumeMaximumQuantity"] as const

// Límites como los usa el cotizador (vacío = valor por defecto), para que el Excel muestre el límite real.
function effectiveLimits(values: Partial<Record<string, number | null>>): Pick<CostValues, typeof LIMIT_FIELDS[number]> {
    const limits = getPackagingVolumeLimits(values)
    return { lowVolumeMaximumQuantity: limits.low, mediumVolumeMaximumQuantity: limits.medium, highVolumeMaximumQuantity: limits.high, fourthVolumeMaximumQuantity: limits.fourth }
}

// Lo que ve el usuario en el Excel descargado: costos guardados y límites efectivos. Genérico = solo costo tramo 1.
export function currentCostValues(packaging: StoredPackagingCosts): CostValues {
    const empty = Object.fromEntries(PACKAGING_COST_FIELDS.map(field => [field, null])) as CostValues
    if (packaging.classification === "generic") return { ...empty, unitCost: num(packaging.unitCost) }
    return {
        ...empty,
        unitCost: num(packaging.unitCost),
        mediumVolumeUnitCost: num(packaging.mediumVolumeUnitCost),
        highVolumeUnitCost: num(packaging.highVolumeUnitCost),
        fourthVolumeUnitCost: num(packaging.fourthVolumeUnitCost),
        ...effectiveLimits({
            lowVolumeMaximumQuantity: num(packaging.lowVolumeMaximumQuantity),
            mediumVolumeMaximumQuantity: num(packaging.mediumVolumeMaximumQuantity),
            mediumVolumeMinimumQuantity: num(packaging.mediumVolumeMinimumQuantity),
            highVolumeMaximumQuantity: num(packaging.highVolumeMaximumQuantity),
            fourthVolumeMaximumQuantity: num(packaging.fourthVolumeMaximumQuantity),
        }),
    }
}

function percentChange(before: number | null, after: number | null): number | null {
    if (before == null || after == null || before === 0) return null
    return new Decimal(after).minus(before).dividedBy(before).times(100).toDecimalPlaces(2).toNumber()
}

function warningFor(field: PackagingCostField, before: number | null, after: number | null, percent: number | null): CostWarning | null {
    if (!PACKAGING_COST_AMOUNT_FIELDS.includes(field)) return null
    if (before != null && after == null) return "removed"
    if (after === 0 && before !== 0) return "zero_cost"
    if (percent != null && Math.abs(percent) >= PACKAGING_COST_WARNING_PERCENT) return "large_change"
    return null
}

function readCost(raw: ReturnType<typeof readImportCell>): number | null {
    if (raw == null || String(raw).trim() === "") return null
    return parseExactNumber(typeof raw === "string" ? raw.trim().replace(/^\$\s*/, "") : raw)
}

export function planPackagingCostUpdate(sheet: ParsedWorksheet, packagings: StoredPackagingCosts[]): PackagingCostUpdatePlan {
    const issues: RowIssue[] = []
    const columns = mapImportHeaders(sheet.getRow(1), PACKAGING_COST_UPDATE_COLUMNS)
    const missing = REQUIRED_PACKAGING_COST_UPDATE_COLUMNS.filter(field => !columns.has(field))
    if (missing.length) {
        issues.push({ row: 1, field: "row", key: "errors.bulk_import_missing_columns", params: { columns: missing.map(field => PACKAGING_COST_UPDATE_COLUMNS[field].header).join(", ") } })
        return { rows: 0, unchanged: 0, changes: [], issues, previewHash: "" }
    }

    const byCode = new Map(packagings.map(packaging => [normalizeImportText(packaging.code), packaging]))
    const firstRowByCode = new Map<string, number>()
    const changes: PackagingCostChange[] = []
    let rows = 0
    let unchanged = 0

    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
        const row = sheet.getRow(rowNumber)
        if (isImportRowBlank(row, columns)) continue
        rows++
        const issue = (field: string, key: string, params?: Record<string, unknown>) => issues.push({ row: rowNumber, field, key, params })

        const rawCode = readImportCell(row, columns.get("code"))
        const code = rawCode == null ? "" : String(rawCode).trim()
        if (!code) { issue(PACKAGING_COST_UPDATE_COLUMNS.code.header, "errors.packaging_cost_update_code_required"); continue }
        const codeKey = normalizeImportText(code)
        const firstRow = firstRowByCode.get(codeKey)
        if (firstRow) { issue(PACKAGING_COST_UPDATE_COLUMNS.code.header, "errors.bulk_import_duplicate_code_in_file", { code, firstRow }); continue }
        firstRowByCode.set(codeKey, rowNumber)
        const packaging = byCode.get(codeKey)
        if (!packaging) { issue(PACKAGING_COST_UPDATE_COLUMNS.code.header, "errors.packaging_cost_update_unknown_code", { code }); continue }
        if (!packaging.isActive) { issue(PACKAGING_COST_UPDATE_COLUMNS.code.header, "errors.packaging_cost_update_inactive", { code }); continue }

        const written = Object.fromEntries(PACKAGING_COST_FIELDS.map(field => [field, readCost(readImportCell(row, columns.get(field)))])) as CostValues
        if (written.unitCost == null) { issue(PACKAGING_COST_UPDATE_COLUMNS.unitCost.header, "errors.packaging_cost_update_unit_cost_required", { code }); continue }

        const parsed = packagingVolumePricingSchema.safeParse({ classification: packaging.classification, ...written })
        if (!parsed.success) {
            // Un mismo campo puede fallar dos veces por decimales de más (multipleOf y escala): basta un mensaje por campo.
            const reported = new Set<string>()
            for (const zodIssue of parsed.error.issues) {
                const field = zodIssue.path[0] as PackagingCostField | undefined
                const column = field && field in PACKAGING_COST_UPDATE_COLUMNS ? PACKAGING_COST_UPDATE_COLUMNS[field].header : "row"
                if (column !== "row" && reported.has(column)) continue
                reported.add(column)
                const { key, params } = zodIssue.code === "not_multiple_of" ? { key: "errors.decimal_too_many_digits", params: undefined } : zodIssueKey(zodIssue)
                issue(column, key, { ...params, code })
            }
            continue
        }

        const before = currentCostValues(packaging)
        const next: CostValues = packaging.classification === "generic" ? written : { ...written, ...effectiveLimits(written) }
        const fields: CostFieldChange[] = []
        for (const field of PACKAGING_COST_FIELDS) {
            // Mismo número = sin cambio (el Excel puede mostrar menos cifras que las 12 guardadas).
            if (before[field] === next[field]) continue
            const percent = percentChange(before[field], next[field])
            fields.push({ field, before: text(before[field]), after: text(next[field]), percent, warning: warningFor(field, before[field], next[field], percent) })
        }
        if (!fields.length) { unchanged++; continue }
        changes.push({ row: rowNumber, id: packaging.id, code: packaging.code, displayName: packaging.displayName, classification: packaging.classification, fields, next })
    }

    if (!rows && !issues.length) issues.push({ row: 2, field: "row", key: "errors.bulk_import_empty_file" })
    const previewHash = issues.length ? "" : createHash("sha256")
        .update(JSON.stringify(changes.map(change => [change.id, change.fields.map(field => [field.field, field.before, field.after])])))
        .digest("hex")
    return { rows, unchanged, changes, issues, previewHash }
}

// Columnas a guardar de un empaque que cambió. Específico: los 4 límites quedan explícitos (los que vio el usuario,
// así un límite por defecto no se mueve solo al cambiar otro) y se limpia el mínimo del formato antiguo; un costo
// que no cambió conserva todas sus cifras guardadas.
export function packagingCostUpdateValues(change: PackagingCostChange): Record<string, string | null> {
    const changed = new Set(change.fields.map(field => field.field))
    const values: Record<string, string | null> = {}
    for (const field of PACKAGING_COST_AMOUNT_FIELDS) {
        if (changed.has(field)) values[field] = text(change.next[field])
    }
    if (change.classification !== "generic") {
        for (const field of LIMIT_FIELDS) values[field] = text(change.next[field])
        values.mediumVolumeMinimumQuantity = null
    }
    return values
}
