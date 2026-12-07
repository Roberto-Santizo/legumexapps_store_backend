import { Op, col, fn, literal, where as sqlWhere } from "sequelize"
import type { Transaction, WhereOptions } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { toDecimal } from "../../../shared/utils/money.util"
import { paginate, type PaginatedResult } from "../../../shared/utils/pagination.util"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { conversionIsDerived, storedOperationStageSchema } from "../schemas/transformationOperation.schema"
import type { CreateLineCapacityInput, LineCapacityQuery, UpdateLineCapacityInput } from "../schemas/transformationOperation.schema"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { lockOperationSettings, operationConflict } from "./transformationConfiguration.service"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import type { ProductState } from "./lineCapacityLookup"

// Transformaciones cuyo snapshot usa este rendimiento (mismo origen, plantilla y etapa).
const TRANSFORMATION_COUNT = literal(`(SELECT COUNT(*)::int FROM "rawMaterialTransformations" AS t
    WHERE t."unprocessedRawMaterialId" = "TransformationLineCapacity"."unprocessedRawMaterialId"
    AND t."operationSnapshot"->'stages' @> jsonb_build_array(jsonb_build_object('templateId', "TransformationLineCapacity"."templateId", 'stage', "TransformationLineCapacity"."stage")))`)
const ATTRIBUTES = { include: [[TRANSFORMATION_COUNT, "transformationCount"]] as [typeof TRANSFORMATION_COUNT, string][] }
const INCLUDE = [
    { model: UnprocessedRawMaterial, as: "source", attributes: ["id", "code", "displayName"] },
    { model: LaborTemplate, as: "template", attributes: ["id", "code", "displayName", "isActive"], include: [{ model: LaborTemplateLine, as: "line", attributes: ["displayName", "shift"] }] },
]

function dto(row: TransformationLineCapacity) {
    return {
        id: row.id as number,
        source: { id: row.source.id as number, code: row.source.code, displayName: row.source.displayName },
        template: { id: row.template.id as number, code: row.template.code, displayName: row.template.displayName, isActive: row.template.isActive,
            lineName: row.template.line?.displayName ?? "", shift: row.template.line?.shift ?? "" },
        stage: row.stage, inputState: row.inputState as ProductState, capacityLbPerHour: Number(row.capacityLbPerHour),
        isActive: row.isActive, revision: row.revision, updatedAt: row.updatedAt as Date,
        transformationCount: Number(row.get("transformationCount") ?? 0),
    }
}

type LineCapacityDto = ReturnType<typeof dto>

async function list(query: LineCapacityQuery): Promise<PaginatedResult<LineCapacityDto>> {
    const conditions: WhereOptions[] = []
    if (query.search) {
        const pattern = `%${query.search}%`
        conditions.push({ [Op.or]: ["$source.code$", "$source.displayName$", "$template.code$", "$template.displayName$"].map(field => ({ [field]: { [Op.iLike]: pattern } })) })
    }
    if (query.sourceCode) conditions.push(sqlWhere(fn("lower", col("source.code")), query.sourceCode.toLowerCase()))
    const result = await paginate(TransformationLineCapacity, {
        where: conditions.length ? { [Op.and]: conditions } : undefined, include: INCLUDE, attributes: ATTRIBUTES,
        order: [[col("source.code"), "ASC"], ["stage", "ASC"], [col("template.code"), "ASC"], ["id", "ASC"]],
    }, { page: query.page, limit: query.limit })
    return { ...result, data: result.data.map(dto) }
}

async function get(id: number, transaction?: Transaction) {
    const row = await TransformationLineCapacity.findByPk(id, { include: INCLUDE, attributes: ATTRIBUTES, transaction })
    if (!row) throw new NotFoundError("TransformationLineCapacity", id)
    return dto(row)
}

// Configuraciones activas que usan este rendimiento (mismo origen, plantilla y etapa).
async function activeConfigurationsUsing(sourceCode: string, templateId: number, stage: string, transaction: Transaction) {
    const fragment = sequelize.escape(JSON.stringify([{ templateId, stage }]))
    return TransformationConfiguration.findAll({ where: { isActive: true, [Op.and]: [
        sqlWhere(fn("lower", col("sourceCode")), sourceCode.toLowerCase()), literal(`"TransformationConfiguration"."stages" @> ${fragment}::jsonb`),
    ] }, order: [["displayName", "ASC"]], transaction })
}

async function recalculate(row: TransformationLineCapacity, previous: { capacity: number | string | null; inputState: string | null }, userId: number, transaction: Transaction) {
    const recalculated = await recalculateAffectedTransformations({ kind: "line_capacity", capacityId: row.id as number, sourceId: row.unprocessedRawMaterialId,
        templateId: row.templateId, stage: row.stage, previousCapacityLbPerHour: previous.capacity == null ? null : Number(previous.capacity), previousInputState: previous.inputState }, { userId, transaction })
    return recalculated.length
}

// Bloqueos en el mismo orden que el resto: transformaciones (2) y después parámetros (4).
async function create(input: CreateLineCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        const { id, recalculatedTransformations } = await createInTransaction(input, userId, transaction)
        return { ...await get(id, transaction), recalculatedTransformations }
    })
}

// Núcleo de crear dentro de una transacción ya abierta (también lo usa la carga masiva de Producción).
export async function createInTransaction(input: CreateLineCapacityInput, userId: number, transaction: Transaction) {
    await acquireTransformationWriteLock(transaction)
    await lockOperationSettings(transaction)
    const source = await UnprocessedRawMaterial.findByPk(input.unprocessedRawMaterialId, { transaction })
    if (!source) throw new AppError(422, "errors.transformation_source_not_found", { code: String(input.unprocessedRawMaterialId) })
    const template = await LaborTemplate.findByPk(input.templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
    if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
    const duplicate = await TransformationLineCapacity.findOne({ where: { unprocessedRawMaterialId: source.id, templateId: template.id, stage: input.stage }, attributes: ["id"], transaction })
    if (duplicate) throw new AppError(409, "errors.transformation_line_capacity_exists", { template: template.code, source: source.code })
    const row = await TransformationLineCapacity.create({ ...input, revision: 1, updatedByUserId: userId }, { transaction })
    // Transformaciones guardadas antes del catálogo con esta plantilla y etapa adoptan este rendimiento.
    const recalculatedTransformations = input.isActive ? await recalculate(row, { capacity: null, inputState: null }, userId, transaction) : 0
    return { id: row.id as number, recalculatedTransformations }
}

async function update(id: number, input: UpdateLineCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        await acquireTransformationWriteLock(transaction)
        await lockOperationSettings(transaction)
        const row = await TransformationLineCapacity.findByPk(id, { include: [{ model: UnprocessedRawMaterial, as: "source" }], transaction })
        if (!row) throw new NotFoundError("TransformationLineCapacity", id)
        if (row.revision !== input.expectedVersion) throw operationConflict()
        const previous = { capacity: row.capacityLbPerHour, inputState: row.inputState }
        const changedValue = !toDecimal(row.capacityLbPerHour).equals(toDecimal(input.capacityLbPerHour)) || row.inputState !== input.inputState
        const configurations = await activeConfigurationsUsing(row.source.code, row.templateId, row.stage, transaction)
        // No se deja una configuración activa sin rendimiento, ni sin el % que exige el nuevo estado de medida.
        if (!input.isActive && configurations.length) {
            throw new AppError(422, "errors.transformation_line_capacity_in_use", { names: configurations.map(item => item.displayName).join(", ") })
        }
        const missingConversion = configurations.filter(configuration => {
            const stage = storedOperationStageSchema.array().parse(configuration.stages).find(item => item.templateId === row.templateId && item.stage === row.stage)
            return !conversionIsDerived(input.inputState, configuration.targetState as ProductState) && stage?.conversionPercentage === undefined
        })
        if (missingConversion.length) {
            throw new AppError(422, "errors.transformation_line_capacity_conversion_missing", { names: missingConversion.map(item => item.displayName).join(", ") })
        }
        const reactivated = input.isActive && !row.isActive
        if (!changedValue && input.isActive === row.isActive) return { ...await get(id, transaction), recalculatedTransformations: 0 }
        await row.update({ inputState: input.inputState, capacityLbPerHour: input.capacityLbPerHour, isActive: input.isActive, revision: row.revision + 1, updatedByUserId: userId }, { transaction })
        const recalculatedTransformations = input.isActive && (changedValue || reactivated) ? await recalculate(row, previous, userId, transaction) : 0
        return { ...await get(id, transaction), recalculatedTransformations }
    })
}

export const lineCapacityService = { list, get: (id: number) => get(id), create, update }
