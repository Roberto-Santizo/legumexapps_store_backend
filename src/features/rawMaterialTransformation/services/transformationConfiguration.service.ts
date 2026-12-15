import { Op, col, fn, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { businessDayKey } from "../../../shared/utils/businessTime.util"
import { NEWEST_FIRST, paginate, type PaginationParams, type PaginatedResult } from "../../../shared/utils/pagination.util"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationConfigurationRevision from "../models/TransformationConfigurationRevision.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { conversionIsDerived, operationConfigurationSchema, operationRateSchema, storedOperationStageSchema } from "../schemas/transformationOperation.schema"
import { capacitiesForSku, capacityKey, requireCapacity } from "./lineCapacityLookup"
import { templateHourlyCostGtq } from "./templateEquipment"
import { RATE_CHANGE_CONFIRM_PERCENT, rateChangeNeedsConfirmation, rateChangePercent } from "../constants/exchangeRate.constant"
import type { OperationConfigurationInput, OperationRateInput, OperationOptionsQuery } from "../schemas/transformationOperation.schema"

export const operationConflict = () => new AppError(409, "errors.transformation_operation_conflict")
export async function lockOperationSettings(transaction: Transaction) {
    await sequelize.query("SELECT pg_advisory_xact_lock(174226, 4)", { transaction })
}
export async function lockOperationLabor(transaction: Transaction) {
    await sequelize.query("SELECT pg_advisory_xact_lock(174226, 3)", { transaction })
}
export function configurationDto(row: TransformationConfiguration) {
    return {
        id: row.id as number, displayName: row.displayName, sourceCode: row.sourceCode, sourceName: row.sourceName,
        targetCode: row.targetCode, targetName: row.targetName,
        targetState: operationConfigurationSchema.shape.targetState.parse(row.targetState),
        isActive: row.isActive, revision: row.revision, stages: storedOperationStageSchema.array().parse(row.stages),
    }
}
type ConfigurationDto = ReturnType<typeof configurationDto>

// Agrega a cada etapa el rendimiento vigente del catálogo (null si falta o está inactivo), para que
// el cliente lo muestre y lo envíe de vuelta como versión esperada.
async function withCapacities(rows: ConfigurationDto[], transaction?: Transaction) {
    const byOutput = new Map<string, Awaited<ReturnType<typeof capacitiesForSku>>>()
    const outputKey = (row: ConfigurationDto) => `${row.targetCode.trim().toUpperCase()}:${row.targetState}`
    for (const row of rows) {
        if (!byOutput.has(outputKey(row))) byOutput.set(outputKey(row), await capacitiesForSku(row.targetCode, row.targetState, transaction))
    }
    return rows.map(row => ({ ...row, stages: row.stages.map(stage => {
        const capacity = byOutput.get(outputKey(row))!.get(capacityKey(stage.templateId))
        const active = capacity?.isActive ? capacity : null
        return { ...stage, capacityId: active?.id ?? null, capacityRevision: active?.revision ?? null,
            capacityLbPerHour: active?.capacityLbPerHour ?? null, inputState: active?.inputState ?? null }
    }) }))
}
function rateDto(row: TransformationExchangeRate | null) {
    return row ? { revision: row.revision, gtqPerUsd: Number(row.gtqPerUsd), rateDate: row.rateDate, source: row.source } : null
}
async function list() {
    return withCapacities((await TransformationConfiguration.findAll({ order: NEWEST_FIRST })).map(configurationDto))
}
async function get(id: number) {
    const row = await TransformationConfiguration.findByPk(id)
    if (!row) throw new NotFoundError("TransformationConfiguration", id)
    return (await withCapacities([configurationDto(row)]))[0]
}
async function paginatedList(pagination: PaginationParams, search?: string): Promise<PaginatedResult<Awaited<ReturnType<typeof withCapacities>>[number]>> {
    const pattern = search ? `%${search}%` : undefined
    const result = await paginate(TransformationConfiguration, {
        where: pattern ? { [Op.or]: ["displayName", "sourceCode", "sourceName", "targetCode", "targetName"].map(field => ({ [field]: { [Op.iLike]: pattern } })) } : undefined,
        order: NEWEST_FIRST,
    }, pagination)
    return { ...result, data: await withCapacities(result.data.map(configurationDto)) }
}
async function options(query?: OperationOptionsQuery) {
    const configurationsQuery = query?.sourceCode && query.targetCode ? TransformationConfiguration.findAll({
        where: { isActive: true, [Op.and]: [sqlWhere(fn("lower", col("sourceCode")), query.sourceCode.trim().toLowerCase()),
            sqlWhere(fn("lower", col("targetCode")), query.targetCode.trim().toLowerCase())] },
        order: [["displayName", "ASC"], ["id", "ASC"]],
    }) : Promise.resolve([])
    const [configurations, templates, rate] = await Promise.all([
        configurationsQuery, LaborTemplate.findAll({ where: { isActive: true }, include: [{ model: LaborTemplateLine, as: "line", where: { isActive: true } }], order: [["displayName", "ASC"]] }),
        TransformationExchangeRate.findByPk(1),
    ])
    return { configurations: await withCapacities(configurations.map(configurationDto)), rate: rateDto(rate), templates: templates.map(template => ({
        id: template.id as number, code: template.code, displayName: template.displayName, revision: template.revision,
        hourlyCostGtq: Number(template.hourlyCostGtq), lineName: template.line.displayName, shift: template.line.shift,
        // Mano de obra + energía + depreciación: lo que cuesta la hora en la vista previa (un Equipo tiene 0 de mano de obra).
        totalHourlyCostGtq: templateHourlyCostGtq(template).toNumber(),
        // Personal de la plantilla (puestos incluidos) y tipo de recurso, para mostrarlos en cada etapa de la ruta.
        includedPositions: template.includedPositions, resourceType: template.resourceType,
    })) }
}
type StoredStage = { stage: string; templateId: number; conversionPercentage?: number }
const stageKey = (stages: StoredStage[]) => JSON.stringify(stages.map(stage => [stage.stage, stage.templateId, stage.conversionPercentage ?? null]))
function sameRoute(existing: TransformationConfiguration, fields: Omit<OperationConfigurationInput, "expectedVersion">) {
    return existing.displayName === fields.displayName && existing.sourceCode === fields.sourceCode && existing.sourceName === fields.sourceName
        && existing.targetCode === fields.targetCode && existing.targetName === fields.targetName && existing.targetState === fields.targetState
        && existing.isActive === fields.isActive && stageKey(storedOperationStageSchema.array().parse(existing.stages)) === stageKey(fields.stages)
}
async function save(id: number | undefined, values: OperationConfigurationInput, userId: number) {
    return sequelize.transaction(transaction => saveConfigurationInTransaction(id, values, userId, transaction))
}

// Núcleo del guardado de una ruta dentro de una transacción ya abierta: lo usan "Guardar ruta" y "Guardar ruta
// y actualizar costo" (productionRouteOutput.service), que antes toma el bloqueo de transformaciones.
export async function saveConfigurationInTransaction(id: number | undefined, values: OperationConfigurationInput, userId: number, transaction: Transaction) {
    const input = operationConfigurationSchema.parse(values)
    await lockOperationSettings(transaction)
    await lockOperationLabor(transaction)
    const existing = id ? await TransformationConfiguration.findByPk(id, { transaction }) : null
    if (id && !existing) throw new NotFoundError("TransformationConfiguration", id)
    if ((existing?.revision ?? 0) !== input.expectedVersion) throw operationConflict()
    // El origen se elige del catálogo de Materias primas de origen: código y nombre se guardan tal como
    // están allí, aunque el cliente envíe otro texto. Solo se permite desactivar una configuración antigua
    // cuyo código ya no está en el catálogo, sin cambiar ese código.
    const source = await UnprocessedRawMaterial.findOne({ where: sqlWhere(fn("lower", col("code")), input.sourceCode.toLowerCase()), transaction })
    const deactivatesLegacy = !input.isActive && existing?.sourceCode === input.sourceCode
    if (!source && !deactivatesLegacy) throw new AppError(422, "errors.transformation_source_not_found", { code: input.sourceCode })
    const canonical = source ? { ...input, sourceCode: source.code, sourceName: source.displayName } : input
    // Cada etapa toma sus lb/h del catálogo de rendimientos por línea: plantilla + SKU de salida de la ruta,
    // medidas en libras de ese SKU (conversión 100 %). Una configuración activa exige ese rendimiento vigente.
    // Al desactivar se conservan las referencias tal cual.
    const capacities = await capacitiesForSku(canonical.targetCode, canonical.targetState, transaction)
    const templates = input.isActive ? new Map((await LaborTemplate.findAll({ where: { id: canonical.stages.map(stage => stage.templateId) },
        include: [{ model: LaborTemplateLine, as: "line" }], transaction })).map(row => [row.id as number, row])) : new Map<number, LaborTemplate>()
    const stages = []
    for (const stage of canonical.stages) {
        if (!input.isActive) { stages.push(stage); continue }
        const template = templates.get(stage.templateId)
        if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
        const capacity = requireCapacity(capacities, stage.templateId, stage.stage, { template: template.code, sku: canonical.targetCode })
        const { conversionPercentage, ...reference } = stage
        if (conversionIsDerived(capacity.inputState, canonical.targetState)) { stages.push(reference); continue }
        if (conversionPercentage === undefined) throw new AppError(422, "errors.transformation_conversion_required", { template: template.code })
        stages.push({ ...reference, conversionPercentage })
    }
    const stored = { ...canonical, stages }
    const { expectedVersion, ...fields } = stored
    // Guardar sin cambios no crea una versión nueva (ni invalida las transformaciones que la referencian).
    if (existing && sameRoute(existing, fields)) return (await withCapacities([configurationDto(existing)], transaction))[0]
    const revision = expectedVersion + 1
    const row = existing ? await existing.update({ ...fields, revision, updatedByUserId: userId }, { transaction })
        : await TransformationConfiguration.create({ ...fields, revision, updatedByUserId: userId }, { transaction })
    await TransformationConfigurationRevision.create({ configurationId: row.id, revision, snapshot: stored, createdByUserId: userId }, { transaction })
    return (await withCapacities([configurationDto(row)], transaction))[0]
}
async function saveRate(values: OperationRateInput, userId: number) {
    const input = operationRateSchema.parse(values)
    if (input.rateDate > businessDayKey(new Date())) throw new AppError(422, "errors.transformation_rate_future")
    return sequelize.transaction(async transaction => {
        await lockOperationSettings(transaction)
        const existing = await TransformationExchangeRate.findByPk(1, { transaction })
        if ((existing?.revision ?? 0) !== input.expectedVersion) throw operationConflict()
        const { expectedVersion, confirmLargeChange, ...fields } = input
        // Un salto grande contra la tasa vigente suele ser un error de tecleo: se guarda solo si el usuario lo confirmó.
        if (existing && !confirmLargeChange && rateChangeNeedsConfirmation(existing.gtqPerUsd, fields.gtqPerUsd)) {
            throw new AppError(409, "errors.transformation_rate_large_change", { previous: Number(existing.gtqPerUsd), next: fields.gtqPerUsd,
                changePercent: rateChangePercent(existing.gtqPerUsd, fields.gtqPerUsd).toDecimalPlaces(2).toNumber(), threshold: RATE_CHANGE_CONFIRM_PERCENT })
        }
        const values = { ...fields, revision: expectedVersion + 1, updatedByUserId: userId }
        const row = existing ? await existing.update(values, { transaction }) : await TransformationExchangeRate.create({ id: 1, ...values }, { transaction })
        return rateDto(row)
    })
}
async function revisions(id: number) {
    if (!await TransformationConfiguration.findByPk(id)) throw new NotFoundError("TransformationConfiguration", id)
    return TransformationConfigurationRevision.findAll({ where: { configurationId: id }, order: [["revision", "DESC"]] })
}
export const transformationConfigurationService = { list, get, paginatedList, options, save, saveRate, revisions,
    rate: async () => rateDto(await TransformationExchangeRate.findByPk(1)) }
