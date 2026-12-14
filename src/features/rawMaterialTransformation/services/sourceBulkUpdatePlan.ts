import Decimal from "decimal.js"
import { SOURCE_BULK_WARNING_PERCENT } from "../constants/sourceBulkUpdate.constant"
import type { CreateUnprocessedRawMaterialInput } from "../schemas/unprocessedRawMaterial.schema"

type Stored = number | string | null | undefined

// Lo que la comparación necesita de un origen guardado (valores crudos de la base, con todas sus cifras).
export interface StoredSource {
    code: string
    displayName: string
    ingredientType: string | null
    costPerPound: Stored
    yieldPercentage: Stored
}

export const SOURCE_BULK_FIELDS = ["displayName", "ingredientType", "costPerPound", "yieldPercentage"] as const
export type SourceBulkField = typeof SOURCE_BULK_FIELDS[number]
export type SourceBulkWarning = "large_change" | "zero_cost"

export interface SourceFieldChange {
    field: SourceBulkField
    before: string | null
    after: string | null
    percent: number | null
    warning: SourceBulkWarning | null
}

const AMOUNT_FIELDS: readonly SourceBulkField[] = ["costPerPound", "yieldPercentage"]
const amountText = (value: Stored) => value == null || value === "" ? null : new Decimal(value).toFixed()

function percentChange(before: Stored, after: number): number | null {
    if (before == null || before === "" || Number(before) === 0) return null
    return new Decimal(after).minus(before).dividedBy(before).times(100).toDecimalPlaces(2).toNumber()
}

function warningFor(field: SourceBulkField, before: Stored, after: number, percent: number | null): SourceBulkWarning | null {
    if (field === "costPerPound" && after === 0 && Number(before) !== 0) return "zero_cost"
    if (percent != null && Math.abs(percent) >= SOURCE_BULK_WARNING_PERCENT) return "large_change"
    return null
}

// Qué cambia entre lo guardado y la fila del archivo. Mismo número = sin cambio: el Excel puede mostrar menos cifras
// que las 12 guardadas y no por eso se reescribe el costo ni se recalculan las transformaciones.
export function compareSource(stored: StoredSource, input: CreateUnprocessedRawMaterialInput): SourceFieldChange[] {
    const changes: SourceFieldChange[] = []
    for (const field of SOURCE_BULK_FIELDS) {
        if (AMOUNT_FIELDS.includes(field)) {
            const before = stored[field as "costPerPound" | "yieldPercentage"]
            const after = input[field as "costPerPound" | "yieldPercentage"]
            if (before != null && before !== "" && Number(before) === after) continue
            const percent = percentChange(before, after)
            changes.push({ field, before: amountText(before), after: amountText(after), percent, warning: warningFor(field, before, after, percent) })
            continue
        }
        const before = stored[field as "displayName" | "ingredientType"] ?? null
        const after = input[field as "displayName" | "ingredientType"]
        if (before !== after) changes.push({ field, before, after, percent: null, warning: null })
    }
    return changes
}
