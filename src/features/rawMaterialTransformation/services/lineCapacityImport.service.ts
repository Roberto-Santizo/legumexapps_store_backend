import { createHash } from "node:crypto"
import { QueryTypes } from "sequelize"
import type { Transaction } from "sequelize"
import { ZodError } from "zod"
import sequelize from "../../../database/connection"
import { AppError, BulkImportError, type RowIssue } from "../../../shared/errors/AppError"
import { digest } from "../../../shared/utils/digest.util"
import { zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { toDecimal } from "../../../shared/utils/money.util"
import { LINE_CAPACITY_COLUMNS } from "../constants/lineCapacityImport.constant"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LineSkuCapacity from "../models/LineSkuCapacity.model"
import { createInTransaction, lockCapacityWrites, updateInTransaction } from "./lineCapacity.service"
import { capacityChange, planLineCapacityWorkbook } from "./lineCapacityImportPlan"
import type { AddLineCapacityIssue } from "./lineCapacityImportPlan"
import { buildLineCapacityWorkbook } from "./lineCapacityImportTemplate"
import { templateResolver } from "./lineTemplateResolver"
import { inSavepoint } from "./productionImport.service"

const header = (key: string) => LINE_CAPACITY_COLUMNS.find(column => column.key === key)!.header

type RowBase = { row: number; lineCode: string; templateCode: string; skuCode: string; productName: string }
export interface LineCapacityImportOutcome {
    issues: RowIssue[]
    rows: number
    unchanged: number
    // Filas en cero o vacías (la línea no hace ese SKU).
    skippedZero: number
    // Códigos de línea que no existen en el sistema: sus filas se omiten (se cargan cuando se cree la línea).
    unknownLines: { lineCode: string; lineName: string; rows: number }[]
    created: (RowBase & { capacityLbPerHour: number; isPrimary: boolean })[]
    updated: (RowBase & { before: number; after: number; percent: number | null; warning: boolean; primaryBefore: boolean; primaryAfter: boolean; reactivated: boolean; recalculated: number })[]
}

function reportError(issue: AddLineCapacityIssue, row: number, field: string, error: AppError | ZodError) {
    if (error instanceof ZodError) { const { key, params } = zodIssueKey(error.issues[0]); issue(row, field, key, params); return }
    issue(row, field, error.key, error.params)
}

// Valida el archivo y crea o actualiza cada rendimiento con el mismo servicio que la pantalla, dentro de la transacción
// recibida. Cada fila va en su propio savepoint: si falla, su error se anota en su fila y las demás se siguen revisando.
async function execute(buffer: Buffer, userId: number, transaction: Transaction): Promise<LineCapacityImportOutcome> {
    const plan = planLineCapacityWorkbook(await loadWorkbookFromBuffer(buffer))
    const outcome: LineCapacityImportOutcome = { issues: plan.issues, rows: plan.rows.length, unchanged: 0, skippedZero: 0, unknownLines: [], created: [], updated: [] }
    // Primero el formato: con errores de captura no se consulta la base.
    if (plan.issues.length) return outcome
    const issue: AddLineCapacityIssue = (row, field, key, params) => {
        const fullKey = key.startsWith("errors.") ? key : `errors.line_capacity_import_${key}`
        outcome.issues.push({ sheet: plan.sheet, row, field, key: fullKey, params: { field, ...params } })
    }

    await lockCapacityWrites(transaction)
    const findTemplate = templateResolver(transaction)
    const unknown = new Map<string, { lineCode: string; lineName: string; rows: number }>()
    const seenTemplates = new Map<string, number>()
    for (const entry of plan.rows) {
        if (entry.capacityLbPerHour === null) { outcome.skippedZero++; continue }
        const resolution = await findTemplate(entry.lineCode)
        if (resolution.status === "not_found") {
            const key = entry.lineCode.toUpperCase()
            const current = unknown.get(key) ?? { lineCode: entry.lineCode, lineName: entry.lineName, rows: 0 }
            current.rows++
            unknown.set(key, current)
            continue
        }
        if (resolution.status === "ambiguous") { issue(entry.row, header("lineCode"), "templateAmbiguous", { code: entry.lineCode, templates: resolution.codes.join(", ") }); continue }
        const template = resolution.template
        if (!template.isActive || !template.line?.isActive) { issue(entry.row, header("lineCode"), "templateInactive", { code: entry.lineCode, template: template.code }); continue }
        // El código de línea y el de su plantilla en dos filas distintas apuntan al mismo rendimiento.
        const duplicateKey = `${template.id}|${entry.skuCode}`
        if (seenTemplates.has(duplicateKey)) { issue(entry.row, header("lineCode"), "duplicate", { line: entry.lineCode, sku: entry.skuCode, row: seenTemplates.get(duplicateKey) }); continue }
        seenTemplates.set(duplicateKey, entry.row)

        const base = { row: entry.row, lineCode: template.line.code, templateCode: template.code, skuCode: entry.skuCode, productName: entry.productName }
        const existing = await LineSkuCapacity.findOne({ where: { templateId: template.id, skuCode: entry.skuCode }, lock: transaction.LOCK.UPDATE, transaction })
        if (!existing) {
            const isPrimary = entry.isPrimary ?? false
            const result = await inSavepoint(transaction, savepoint => createInTransaction({ templateId: template.id as number, skuCode: entry.skuCode,
                capacityLbPerHour: entry.capacityLbPerHour!, isPrimary, isActive: true }, userId, savepoint))
            if ("error" in result) { reportError(issue, entry.row, header("capacityLbPerHour"), result.error); continue }
            outcome.created.push({ ...base, capacityLbPerHour: entry.capacityLbPerHour!, isPrimary })
            continue
        }
        // Lo marcó otra fila de este archivo (o la pantalla) como principal: el valor vigente es el de la base.
        await existing.reload({ transaction })
        const isPrimary = entry.isPrimary ?? existing.isPrimary
        const sameCapacity = toDecimal(existing.capacityLbPerHour).equals(toDecimal(entry.capacityLbPerHour!))
        if (sameCapacity && existing.isActive && isPrimary === existing.isPrimary) { outcome.unchanged++; continue }
        const before = { capacity: existing.capacityLbPerHour, isPrimary: existing.isPrimary, isActive: existing.isActive }
        const result = await inSavepoint(transaction, savepoint => updateInTransaction(existing, { capacityLbPerHour: entry.capacityLbPerHour!, isPrimary, isActive: true }, userId, savepoint))
        if ("error" in result) { reportError(issue, entry.row, header("capacityLbPerHour"), result.error); continue }
        outcome.updated.push({ ...base, ...capacityChange(before.capacity, entry.capacityLbPerHour!), primaryBefore: before.isPrimary, primaryAfter: isPrimary,
            reactivated: !before.isActive, recalculated: result.value })
    }
    outcome.unknownLines = [...unknown.values()].sort((a, b) => b.rows - a.rows || a.lineCode.localeCompare(b.lineCode))
    return outcome
}

// Huella de lo que se vio en la vista previa: archivo + resultado.
function previewHash(buffer: Buffer, outcome: LineCapacityImportOutcome) {
    return digest({ version: 1, file: createHash("sha256").update(buffer).digest("hex"), outcome })
}

class PreviewRollback extends Error {
    constructor(readonly outcome: LineCapacityImportOutcome) { super("preview") }
}

// Vista previa = la carga completa con el mismo camino que confirmar, y luego se revierte.
async function preview(buffer: Buffer, userId: number) {
    try {
        await sequelize.transaction(async transaction => { throw new PreviewRollback(await execute(buffer, userId, transaction)) })
    } catch (error) {
        if (error instanceof PreviewRollback) return { ...error.outcome, previewHash: previewHash(buffer, error.outcome) }
        throw error
    }
    throw new Error("Preview did not complete")
}

export function summarize(outcome: LineCapacityImportOutcome) {
    return {
        rows: outcome.rows, created: outcome.created.length, updated: outcome.updated.length, unchanged: outcome.unchanged,
        skippedZero: outcome.skippedZero, skippedUnknownLine: outcome.unknownLines.reduce((total, line) => total + line.rows, 0),
        recalculated: outcome.updated.reduce((total, row) => total + row.recalculated, 0),
        warnings: outcome.updated.filter(row => row.warning).length,
    }
}

// Confirmar repite la carga: si algo cambió desde la vista previa la huella no coincide y no se guarda nada.
async function confirm(buffer: Buffer, expectedHash: string, userId: number) {
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new AppError(422, "errors.production_import_changed")
    return sequelize.transaction(async transaction => {
        const outcome = await execute(buffer, userId, transaction)
        if (outcome.issues.length) throw new BulkImportError(outcome.issues)
        if (previewHash(buffer, outcome) !== expectedHash) throw new AppError(409, "errors.production_import_changed")
        return summarize(outcome)
    })
}

// Rendimientos activos en el mismo formato que la carga (para revisar, corregir y volver a subir).
async function exportWorkbook() {
    const rows = await LineSkuCapacity.findAll({
        where: { isActive: true },
        include: [{ model: LaborTemplate, as: "template", attributes: ["code"], include: [{ model: LaborTemplateLine, as: "line", attributes: ["code", "displayName"] }] }],
    })
    const sorted = rows.map(row => ({
        lineName: row.template?.line?.displayName ?? "", lineCode: row.template?.line?.code || row.template?.code || "", skuCode: row.skuCode,
        capacityLbPerHour: Number(row.capacityLbPerHour), isPrimary: row.isPrimary,
    })).sort((a, b) => a.lineCode.localeCompare(b.lineCode) || a.skuCode.localeCompare(b.skuCode))
    // Nombre de cada SKU en el cotizador (materia prima procesada o producto), solo de consulta.
    const names = await sequelize.query<{ code: string; name: string }>(
        `SELECT upper(btrim(r."code")) AS code, r."displayName" AS name FROM "rawMaterials" r
         UNION ALL SELECT upper(btrim(v."skuCode")), p."displayName" FROM "productVariants" v JOIN "products" p ON p."id" = v."productId"`,
        { type: QueryTypes.SELECT })
    const byCode = new Map<string, string>()
    for (const entry of names) if (!byCode.has(entry.code)) byCode.set(entry.code, entry.name)
    return buildLineCapacityWorkbook(sorted.map(row => ({ ...row, productName: byCode.get(row.skuCode) ?? "" })))
}

export const lineCapacityImportService = { preview, confirm, exportWorkbook }
