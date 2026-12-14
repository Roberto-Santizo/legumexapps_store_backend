import { createHash } from "node:crypto"
import { Op, col, fn, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import { ZodError } from "zod"
import sequelize from "../../../database/connection"
import { AppError, BulkImportError } from "../../../shared/errors/AppError"
import { digest } from "../../../shared/utils/digest.util"
import { zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { toDecimal } from "../../../shared/utils/money.util"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import { CAPACITY_COLUMNS, PRODUCTION_SHEETS, ROUTE_COLUMNS, SOURCE_COLUMNS } from "../constants/productionImport.constant"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import type { ProductionRouteOutputInput } from "../schemas/productionRouteOutput.schema"
import { createInTransaction as createCapacityInTransaction } from "./lineCapacity.service"
import { codeKey, createIssueCollector, planProductionWorkbook, summarize } from "./productionImportPlan"
import type { AddProductionIssue, ParsedCapacity, ParsedRoute, ParsedSource, ProductionImportOutcome } from "./productionImportPlan"
import { buildProductionImportTemplate } from "./productionImportTemplate"
import { saveRouteOutputInTransaction } from "./productionRouteOutput.service"
import { lockOperationLabor, lockOperationSettings } from "./transformationConfiguration.service"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { createInTransaction as createSourceInTransaction } from "./unprocessedRawMaterial.service"

const lowerEquals = (column: string, value: string) => sqlWhere(fn("lower", col(column)), value.trim().toLowerCase())
const label = (columns: { key: string; header: string }[], key: string) => columns.find(column => column.key === key)!.header

// Un origen, rendimiento o ruta en su propio savepoint: si falla, su error se anota en su fila y el resto sigue
// validándose en la misma transacción (así la vista previa muestra todos los problemas de una vez).
export async function inSavepoint<T>(transaction: Transaction, run: (savepoint: Transaction) => Promise<T>): Promise<{ value: T } | { error: AppError | ZodError }> {
    try { return { value: await sequelize.transaction({ transaction }, run) } }
    catch (error) {
        if (error instanceof AppError || error instanceof ZodError) return { error }
        throw error
    }
}
export function reportError(issue: AddProductionIssue, sheet: Parameters<AddProductionIssue>[0], row: number, field: string, error: AppError | ZodError) {
    if (error instanceof ZodError) { const { key, params } = zodIssueKey(error.issues[0]); issue(sheet, row, field, key, params); return }
    issue(sheet, row, field, error.key, error.params)
}
const sameAmount = (stored: unknown, next: number) => stored != null && toDecimal(stored as number).equals(toDecimal(next))

async function importSources(sources: ParsedSource[], issue: AddProductionIssue, transaction: Transaction, outcome: ProductionImportOutcome, failed: Set<string>) {
    const sheet = PRODUCTION_SHEETS.sources
    for (const { row, input } of sources) {
        const existing = await UnprocessedRawMaterial.findOne({ where: lowerEquals("code", input.code), transaction })
        if (existing) {
            const same = existing.displayName === input.displayName && existing.ingredientType === input.ingredientType
                && sameAmount(existing.costPerPound, input.costPerPound) && sameAmount(existing.yieldPercentage, input.yieldPercentage)
            if (same) outcome.sources.push({ row, code: existing.code, displayName: existing.displayName, status: "existing" })
            else { issue(sheet, row, label(SOURCE_COLUMNS, "code"), "sourceExists", { code: existing.code }); failed.add(codeKey(input.code)) }
            continue
        }
        const result = await inSavepoint(transaction, savepoint => createSourceInTransaction(input, savepoint))
        if ("error" in result) { reportError(issue, sheet, row, label(SOURCE_COLUMNS, "code"), result.error); failed.add(codeKey(input.code)); continue }
        outcome.sources.push({ row, code: input.code, displayName: input.displayName, status: "created" })
    }
}

function templateFinder(transaction: Transaction) {
    const cache = new Map<string, LaborTemplate | null>()
    return async (code: string) => {
        const key = codeKey(code)
        if (!cache.has(key)) cache.set(key, await LaborTemplate.findOne({ where: lowerEquals("code", code), attributes: ["id", "code"], transaction }))
        return cache.get(key)!
    }
}

async function importCapacities(capacities: ParsedCapacity[], issue: AddProductionIssue, userId: number, transaction: Transaction, outcome: ProductionImportOutcome, failed: Set<string>) {
    const sheet = PRODUCTION_SHEETS.capacities
    const findTemplate = templateFinder(transaction)
    for (const capacity of capacities) {
        // Un origen que ya falló no repite su error en cada rendimiento.
        if (failed.has(codeKey(capacity.sourceCode))) continue
        const source = await UnprocessedRawMaterial.findOne({ where: lowerEquals("code", capacity.sourceCode), transaction })
        if (!source) { issue(sheet, capacity.row, label(CAPACITY_COLUMNS, "sourceCode"), "sourceNotFound", { code: capacity.sourceCode }); continue }
        const template = await findTemplate(capacity.templateCode)
        if (!template) { issue(sheet, capacity.row, label(CAPACITY_COLUMNS, "templateCode"), "templateNotFound", { code: capacity.templateCode }); continue }
        const base = { row: capacity.row, sourceCode: source.code, templateCode: template.code, stage: capacity.stage, capacityLbPerHour: capacity.capacityLbPerHour }
        const existing = await TransformationLineCapacity.findOne({ where: { unprocessedRawMaterialId: source.id, templateId: template.id, stage: capacity.stage }, transaction })
        if (existing) {
            if (existing.isActive && existing.inputState === capacity.inputState && sameAmount(existing.capacityLbPerHour, capacity.capacityLbPerHour)) outcome.capacities.push({ ...base, status: "existing" })
            else issue(sheet, capacity.row, label(CAPACITY_COLUMNS, "capacityLbPerHour"), "capacityExists", { source: source.code, template: template.code })
            continue
        }
        const result = await inSavepoint(transaction, savepoint => createCapacityInTransaction({ unprocessedRawMaterialId: source.id as number, templateId: template.id as number,
            stage: capacity.stage, inputState: capacity.inputState, capacityLbPerHour: capacity.capacityLbPerHour, isActive: true }, userId, savepoint))
        if ("error" in result) { reportError(issue, sheet, capacity.row, label(CAPACITY_COLUMNS, "templateCode"), result.error); continue }
        outcome.capacities.push({ ...base, status: "created" })
    }
}

async function importRoute(route: ParsedRoute, issue: AddProductionIssue, userId: number, transaction: Transaction, findTemplate: ReturnType<typeof templateFinder>, outcome: ProductionImportOutcome) {
    const sheet = PRODUCTION_SHEETS.routes
    const field = (key: string) => label(ROUTE_COLUMNS, key)
    const source = await UnprocessedRawMaterial.findOne({ where: lowerEquals("code", route.sourceCode), transaction })
    if (!source) { issue(sheet, route.row, field("sourceCode"), "sourceNotFound", { code: route.sourceCode }); return }
    const stages = []
    for (const stage of route.stages) {
        const template = await findTemplate(stage.templateCode)
        if (!template) { issue(sheet, stage.row, field("templateCode"), "templateNotFound", { code: stage.templateCode }); continue }
        stages.push({ stage: stage.stage, templateId: template.id as number, ...(stage.conversionPercentage === undefined ? {} : { conversionPercentage: stage.conversionPercentage }) })
    }
    if (stages.length !== route.stages.length) return
    const duplicate = await TransformationConfiguration.findOne({ where: { [Op.and]: [lowerEquals("sourceCode", source.code), lowerEquals("targetCode", route.outputCode)] }, attributes: ["displayName"], transaction })
    if (duplicate) { issue(sheet, route.row, field("outputCode"), "routeExists", { source: source.code, output: route.outputCode, name: duplicate.displayName }); return }
    // La salida puede existir en el catálogo de materias primas: si ya tiene transformación es un error; si no, se vincula
    // (desde entonces su costo lo calcula la ruta), igual que al confirmar el aviso en la pantalla.
    const processed = await RawMaterial.findOne({ where: lowerEquals("code", route.outputCode), attributes: ["id", "code"], transaction })
    if (processed && await RawMaterialTransformation.findOne({ where: { processedRawMaterialId: processed.id }, attributes: ["id"], transaction })) {
        issue(sheet, route.row, field("outputCode"), "outputManaged", { code: processed.code }); return
    }
    const body: ProductionRouteOutputInput = {
        route: { displayName: route.routeName, sourceCode: source.code, sourceName: source.displayName, targetCode: route.outputCode, targetName: route.outputName,
            targetState: route.targetState, isActive: true, expectedVersion: 0, stages },
        output: { processedName: route.outputName, processedNameEn: route.outputNameEn, ...(processed ? { linkExistingRawMaterial: true } : {}),
            inputQuantityPounds: route.inputQuantityPounds, freightPerPound: route.freightPerPound,
            costs: route.costs.map(({ row: _row, ...cost }) => cost) },
    }
    const result = await inSavepoint(transaction, savepoint => saveRouteOutputInTransaction(undefined, body, userId, savepoint))
    if ("error" in result) { reportError(issue, sheet, route.row, field("outputCode"), result.error); return }
    const transformation = await RawMaterialTransformation.findByPk(result.value.transformationId, { attributes: ["processedCostUsd"], transaction })
    outcome.routes.push({ row: route.row, outputCode: route.outputCode, outputName: route.outputName, sourceCode: source.code, stages: stages.length,
        costs: route.costs.length, linked: !!processed, costPerPound: Number(transformation?.processedCostUsd ?? 0) })
}

// Valida el libro y, si el formato está bien, crea todo en el orden del flujo dentro de la transacción recibida:
// orígenes → rendimientos → rutas con su transformación. Usa los mismos servicios que las pantallas.
async function execute(buffer: Buffer, userId: number, transaction: Transaction): Promise<ProductionImportOutcome> {
    const plan = planProductionWorkbook(await loadWorkbookFromBuffer(buffer, { requireStyles: true }))
    const outcome: ProductionImportOutcome = { issues: plan.issues, sources: [], capacities: [], routes: [] }
    // Primero el formato: con errores de captura no se consulta la base (evita errores en cascada).
    if (plan.issues.length) return outcome
    const { issue } = createIssueCollector(outcome.issues)
    // Orden de bloqueos del módulo: transformaciones (2), parámetros (4), mano de obra (3).
    await acquireTransformationWriteLock(transaction)
    await lockOperationSettings(transaction)
    await lockOperationLabor(transaction)
    const failedSources = new Set<string>()
    await importSources(plan.sources, issue, transaction, outcome, failedSources)
    await importCapacities(plan.capacities, issue, userId, transaction, outcome, failedSources)
    if (plan.routes.length && !await TransformationExchangeRate.findByPk(1, { transaction })) {
        issue(PRODUCTION_SHEETS.routes, plan.routes[0].row, label(ROUTE_COLUMNS, "outputCode"), "rateRequired")
        return outcome
    }
    const findTemplate = templateFinder(transaction)
    for (const route of plan.routes) {
        if (failedSources.has(codeKey(route.sourceCode))) continue
        await importRoute(route, issue, userId, transaction, findTemplate, outcome)
    }
    return outcome
}

// Huella de lo que se vio en la vista previa: archivo + resultado (incluido el costo por libra de cada salida).
function previewHash(buffer: Buffer, outcome: ProductionImportOutcome) {
    return digest({ version: 1, file: createHash("sha256").update(buffer).digest("hex"), outcome })
}

class PreviewRollback extends Error {
    constructor(readonly outcome: ProductionImportOutcome) { super("preview") }
}

// Vista previa = la carga completa con el mismo camino que confirmar, y luego se revierte: el costo por libra que se
// ve es exactamente el que quedaría guardado.
async function plan(buffer: Buffer, userId: number) {
    try {
        await sequelize.transaction(async transaction => { throw new PreviewRollback(await execute(buffer, userId, transaction)) })
    } catch (error) {
        if (error instanceof PreviewRollback) return { ...error.outcome, previewHash: previewHash(buffer, error.outcome) }
        throw error
    }
    throw new Error("Preview did not complete")
}

async function confirm(buffer: Buffer, expectedHash: string, userId: number) {
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new AppError(422, "errors.production_import_changed")
    return sequelize.transaction(async transaction => {
        const outcome = await execute(buffer, userId, transaction)
        if (outcome.issues.length) throw new BulkImportError(outcome.issues)
        if (previewHash(buffer, outcome) !== expectedHash) throw new AppError(409, "errors.production_import_changed")
        return summarize(outcome)
    })
}

async function template() {
    const [templates, sources, rate] = await Promise.all([
        LaborTemplate.findAll({ where: { isActive: true }, include: [{ model: LaborTemplateLine, as: "line", where: { isActive: true } }], order: [["code", "ASC"]] }),
        UnprocessedRawMaterial.findAll({ order: [["code", "ASC"]] }),
        TransformationExchangeRate.findByPk(1),
    ])
    return buildProductionImportTemplate({
        templates: templates.map(row => ({ code: row.code, displayName: row.displayName, resourceType: row.resourceType, lineName: row.line?.displayName ?? "", shift: row.line?.shift ?? "" })),
        sources: sources.map(row => ({ code: row.code, displayName: row.displayName, costPerPound: Number(row.costPerPound), yieldPercentage: row.yieldPercentage == null ? null : Number(row.yieldPercentage) })),
        hasRate: !!rate,
    })
}

export const productionImportService = { template, plan, confirm }
