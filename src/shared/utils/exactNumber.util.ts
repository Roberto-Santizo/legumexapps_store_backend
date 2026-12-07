import Decimal from "decimal.js"
import type { ZodIssue } from "zod"

// Lectura EXACTA de números escritos como texto (celdas de Excel, auditoría 2026-11-30): un número de JavaScript
// no conserva todas las cifras ("99999.123456789012" → 99999.123456789; "1000.00000000000001" → 1000). Si el
// texto no sobrevive INTACTO la conversión se devuelve NaN, que decimalInput rechaza con
// errors.decimal_too_many_digits. Un valor que ya es número (celda numérica de Excel) se devuelve tal cual.
export function parseExactNumber(value: unknown): number {
    const parsed = Number(value)
    if (typeof value !== "string" || !Number.isFinite(parsed)) return parsed
    try { return new Decimal(value.trim()).equals(new Decimal(String(parsed))) ? parsed : Number.NaN }
    catch { return parsed }
}

// Clave i18n de un error de Zod en una fila importada: un mensaje propio "errors.…" se usa tal cual.
export function zodIssueKey(issue: Pick<ZodIssue, "code" | "message">): { key: string; params?: Record<string, unknown> } {
    return issue.message.startsWith("errors.") ? { key: issue.message } : { key: `errors.zod.${issue.code}`, params: { defaultValue: issue.message } }
}

// Edición: si el valor recibido es el mismo número que el guardado (el formulario lo leyó como Number y lo
// reenvía), se conserva el guardado tal cual, con todas sus cifras, en lugar de reescribirlo acortado.
export function keepStoredWhenUnchanged<T extends number | string | undefined>(submitted: T, stored: number | string | null | undefined): T {
    return submitted !== undefined && stored != null && Number(stored) === Number(submitted) ? stored as T : submitted
}
