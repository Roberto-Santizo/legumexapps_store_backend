import { createHash } from "node:crypto"
import { col, fn, literal, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, BulkImportError, type RowIssue } from "../../../shared/errors/AppError"
import { digest } from "../../../shared/utils/digest.util"
import { loadWorkbookFromBuffer, normalizeImportText } from "../../../shared/utils/excelImport.util"
import { NEWEST_FIRST } from "../../../shared/utils/pagination.util"
import { SOURCE_COLUMNS } from "../constants/productionImport.constant"
import { SOURCE_BULK_SHEETS, SOURCE_BULK_TRANSFORMATIONS_HEADER } from "../constants/sourceBulkUpdate.constant"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { inSavepoint, reportError } from "./productionImport.service"
import { createIssueCollector, parseSources } from "./productionImportPlan"
import { compareSource, type SourceFieldChange } from "./sourceBulkUpdatePlan"
import { buildSourceBulkWorkbook } from "./sourceBulkUpdateTemplate"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { createInTransaction, updateInTransaction } from "./unprocessedRawMaterial.service"

const SHEET = SOURCE_BULK_SHEETS.data
const label = (key: string) => SOURCE_COLUMNS.find(column => column.key === key)!.header

export interface SourceBulkOutcome {
    issues: RowIssue[]
    rows: number
    unchanged: number
    created: { row: number; code: string; displayName: string; ingredientType: string; costPerPound: number; yieldPercentage: number }[]
    updated: {
        row: number; code: string; displayName: string; fields: SourceFieldChange[]
        // Costo por libra de cada materia prima procesada de este origen, antes y después del recálculo.
        transformations: { code: string; before: number | null; after: number }[]
    }[]
}

// Valida el archivo y crea o actualiza cada origen con los mismos servicios que la pantalla, dentro de la transacción
// recibida. Cada origen va en su propio savepoint: si falla (por ejemplo, una transformación que no se puede
// recalcular), su error se anota en su fila y los demás se siguen revisando.
async function execute(buffer: Buffer, userId: number, transaction: Transaction): Promise<SourceBulkOutcome> {
    const workbook = await loadWorkbookFromBuffer(buffer, { requireStyles: true })
    const { issues, issue } = createIssueCollector()
    const outcome: SourceBulkOutcome = { issues, rows: 0, unchanged: 0, created: [], updated: [] }
    if (!workbook.getWorksheet(SHEET)) { issue(SHEET, 1, SHEET, "sheets", { sheets: SHEET }); return outcome }
    const sources = parseSources(workbook, issue, [normalizeImportText(SOURCE_BULK_TRANSFORMATIONS_HEADER)])
    // Primero el formato: con errores de captura no se consulta la base.
    if (issues.length) return outcome
    if (!sources.length) { issue(SHEET, 2, SHEET, "empty"); return outcome }
    outcome.rows = sources.length

    await acquireTransformationWriteLock(transaction)
    for (const { row, input } of sources) {
        const existing = await UnprocessedRawMaterial.findOne({ where: sqlWhere(fn("lower", col("code")), input.code.toLowerCase()), lock: transaction.LOCK.UPDATE, transaction })
        if (!existing) {
            const result = await inSavepoint(transaction, savepoint => createInTransaction(input, savepoint))
            if ("error" in result) { reportError(issue, SHEET, row, label("code"), result.error); continue }
            outcome.created.push({ row, code: input.code, displayName: input.displayName, ingredientType: input.ingredientType, costPerPound: input.costPerPound, yieldPercentage: input.yieldPercentage })
            continue
        }
        const fields = compareSource({
            code: existing.code, displayName: existing.displayName, ingredientType: existing.ingredientType,
            costPerPound: existing.getDataValue("costPerPound"), yieldPercentage: existing.getDataValue("yieldPercentage"),
        }, input)
        if (!fields.length) { outcome.unchanged++; continue }
        const result = await inSavepoint(transaction, savepoint => updateInTransaction(existing, input, userId, savepoint))
        if ("error" in result) { reportError(issue, SHEET, row, label("costPerPound"), result.error); continue }
        outcome.updated.push({
            row, code: existing.code, displayName: input.displayName, fields,
            transformations: result.value.map(entry => ({ code: entry.processedCode, before: entry.previousCatalogCostPerPound, after: entry.catalogCostPerPound })),
        })
    }
    return outcome
}

// Huella de lo que se vio en la vista previa: archivo + resultado (incluidos los costos recalculados).
function previewHash(buffer: Buffer, outcome: SourceBulkOutcome) {
    return digest({ version: 1, file: createHash("sha256").update(buffer).digest("hex"), outcome })
}

class PreviewRollback extends Error {
    constructor(readonly outcome: SourceBulkOutcome) { super("preview") }
}

// Vista previa = la carga completa con el mismo camino que confirmar, y luego se revierte: los costos recalculados que
// se ven son exactamente los que quedarían guardados.
async function preview(buffer: Buffer, userId: number) {
    try {
        await sequelize.transaction(async transaction => { throw new PreviewRollback(await execute(buffer, userId, transaction)) })
    } catch (error) {
        if (error instanceof PreviewRollback) return { ...error.outcome, previewHash: previewHash(buffer, error.outcome) }
        throw error
    }
    throw new Error("Preview did not complete")
}

// Confirmar repite la carga: si algo cambió desde la vista previa (otro usuario editó un origen, una transformación o
// el archivo es otro) la huella no coincide y no se guarda nada.
async function confirm(buffer: Buffer, expectedHash: string, userId: number) {
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new AppError(422, "errors.production_import_changed")
    return sequelize.transaction(async transaction => {
        const outcome = await execute(buffer, userId, transaction)
        if (outcome.issues.length) throw new BulkImportError(outcome.issues)
        if (previewHash(buffer, outcome) !== expectedHash) throw new AppError(409, "errors.production_import_changed")
        return {
            created: outcome.created.length, updated: outcome.updated.length, unchanged: outcome.unchanged,
            recalculated: outcome.updated.reduce((total, source) => total + source.transformations.length, 0),
        }
    })
}

const TRANSFORMATION_COUNT = literal(
    `(SELECT COUNT(*)::int FROM "rawMaterialTransformations" AS t WHERE t."unprocessedRawMaterialId" = "UnprocessedRawMaterial"."id")`
)

async function exportWorkbook() {
    const rows = await UnprocessedRawMaterial.findAll({ attributes: { include: [[TRANSFORMATION_COUNT, "transformationCount"]] }, order: NEWEST_FIRST })
    return buildSourceBulkWorkbook(rows.map(row => ({
        code: row.code, displayName: row.displayName, ingredientType: row.ingredientType ?? null,
        costPerPound: Number(row.costPerPound), yieldPercentage: row.yieldPercentage == null ? null : Number(row.yieldPercentage),
        transformationCount: Number(row.get("transformationCount") ?? 0),
    })))
}

export const sourceBulkUpdateService = { exportWorkbook, preview, confirm }
