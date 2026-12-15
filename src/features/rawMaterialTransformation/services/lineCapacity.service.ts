import { Op, literal } from "sequelize"
import type { Transaction, WhereOptions } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { toDecimal } from "../../../shared/utils/money.util"
import { NEWEST_FIRST, paginate, type PaginatedResult } from "../../../shared/utils/pagination.util"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LineSkuCapacity from "../models/LineSkuCapacity.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import type { CreateLineCapacityInput, LineCapacityQuery, UpdateLineCapacityInput } from "../schemas/transformationOperation.schema"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { lockOperationSettings, operationConflict } from "./transformationConfiguration.service"
import { normalizeSkuCode } from "./lineCapacityLookup"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"

const SELF = `"LineSkuCapacity"`
// Qué es el SKU en el cotizador: materia prima procesada (salida de una ruta) o variante de producto. Se resuelve
// por código en cada lectura: el rendimiento se puede cargar antes de que exista cualquiera de los dos.
const RAW_MATERIAL_MATCH = `FROM "rawMaterials" AS r WHERE upper(btrim(r."code")) = ${SELF}."skuCode"`
const VARIANT_MATCH = `FROM "productVariants" AS v JOIN "products" AS p ON p."id" = v."productId" WHERE upper(btrim(v."skuCode")) = ${SELF}."skuCode"`
const SKU_NAME = literal(`COALESCE((SELECT r."displayName" ${RAW_MATERIAL_MATCH} LIMIT 1), (SELECT p."displayName" ${VARIANT_MATCH} LIMIT 1))`)
const SKU_KIND = literal(`CASE WHEN EXISTS (SELECT 1 ${RAW_MATERIAL_MATCH}) THEN 'processed' WHEN EXISTS (SELECT 1 ${VARIANT_MATCH}) THEN 'product' END`)
// Transformaciones cuyo snapshot usa este rendimiento (misma plantilla y mismo SKU de salida).
const TRANSFORMATION_COUNT = literal(`(SELECT COUNT(*)::int FROM "rawMaterialTransformations" AS t
    WHERE upper(btrim(t."operationSnapshot"->'configuration'->>'targetCode')) = ${SELF}."skuCode"
    AND t."operationSnapshot"->'stages' @> jsonb_build_array(jsonb_build_object('templateId', ${SELF}."templateId")))`)
const ATTRIBUTES = { include: [[SKU_NAME, "skuName"], [SKU_KIND, "skuKind"], [TRANSFORMATION_COUNT, "transformationCount"]] as [ReturnType<typeof literal>, string][] }
const INCLUDE = [
    { model: LaborTemplate, as: "template", attributes: ["id", "code", "displayName", "isActive"], include: [{ model: LaborTemplateLine, as: "line", attributes: ["code", "displayName", "shift"] }] },
]

export type SkuKind = "processed" | "product" | null

function dto(row: LineSkuCapacity) {
    return {
        id: row.id as number,
        skuCode: row.skuCode,
        skuName: (row.get("skuName") as string | null) ?? null,
        skuKind: (row.get("skuKind") as SkuKind) ?? null,
        template: { id: row.template.id as number, code: row.template.code, displayName: row.template.displayName, isActive: row.template.isActive,
            lineCode: row.template.line?.code ?? "", lineName: row.template.line?.displayName ?? "", shift: row.template.line?.shift ?? "" },
        capacityLbPerHour: Number(row.capacityLbPerHour), isPrimary: row.isPrimary,
        isActive: row.isActive, revision: row.revision, updatedAt: row.updatedAt as Date,
        transformationCount: Number(row.get("transformationCount") ?? 0),
    }
}

export type LineCapacityDto = ReturnType<typeof dto>

async function list(query: LineCapacityQuery): Promise<PaginatedResult<LineCapacityDto>> {
    const conditions: WhereOptions[] = []
    if (query.search) {
        const pattern = `%${query.search}%`
        conditions.push({ [Op.or]: ["skuCode", "$template.code$", "$template.displayName$", "$template.line.code$", "$template.line.displayName$"].map(field => ({ [field]: { [Op.iLike]: pattern } })) })
    }
    if (query.skuCode) conditions.push({ skuCode: normalizeSkuCode(query.skuCode) })
    const result = await paginate(LineSkuCapacity, {
        where: conditions.length ? { [Op.and]: conditions } : undefined, include: INCLUDE, attributes: ATTRIBUTES,
        order: NEWEST_FIRST,
    }, { page: query.page, limit: query.limit })
    return { ...result, data: result.data.map(dto) }
}

async function get(id: number, transaction?: Transaction) {
    const row = await LineSkuCapacity.findByPk(id, { include: INCLUDE, attributes: ATTRIBUTES, transaction })
    if (!row) throw new NotFoundError("LineSkuCapacity", id)
    return dto(row)
}

// Rutas activas que usan este rendimiento (su SKU de salida y esta plantilla en alguna etapa).
async function activeConfigurationsUsing(skuCode: string, templateId: number, transaction: Transaction) {
    const fragment = sequelize.escape(JSON.stringify([{ templateId }]))
    return TransformationConfiguration.findAll({ where: { isActive: true, [Op.and]: [
        literal(`upper(btrim("TransformationConfiguration"."targetCode")) = ${sequelize.escape(skuCode)}`),
        literal(`"TransformationConfiguration"."stages" @> ${fragment}::jsonb`),
    ] }, order: [["displayName", "ASC"]], transaction })
}

async function recalculate(row: LineSkuCapacity, previousCapacity: number | string | null, userId: number, transaction: Transaction) {
    const recalculated = await recalculateAffectedTransformations({ kind: "line_capacity", capacityId: row.id as number, templateId: row.templateId,
        skuCode: row.skuCode, previousCapacityLbPerHour: previousCapacity == null ? null : Number(previousCapacity) }, { userId, transaction })
    return recalculated.length
}

// Solo una línea principal por SKU: marcar una desmarca las demás.
async function clearOtherPrimaries(skuCode: string, keepId: number, userId: number, transaction: Transaction) {
    const others = await LineSkuCapacity.findAll({ where: { skuCode, isPrimary: true, id: { [Op.ne]: keepId } }, transaction })
    for (const other of others) await other.update({ isPrimary: false, revision: other.revision + 1, updatedByUserId: userId }, { transaction })
}

export async function activeTemplate(templateId: number, transaction: Transaction) {
    const template = await LaborTemplate.findByPk(templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
    if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
    return template
}

// Bloqueos en el mismo orden que el resto: transformaciones (2) y después parámetros (4).
export async function lockCapacityWrites(transaction: Transaction) {
    await acquireTransformationWriteLock(transaction)
    await lockOperationSettings(transaction)
}

async function create(input: CreateLineCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        await lockCapacityWrites(transaction)
        const { id, recalculatedTransformations } = await createInTransaction(input, userId, transaction)
        return { ...await get(id, transaction), recalculatedTransformations }
    })
}

// Núcleo de crear dentro de una transacción que ya tiene los bloqueos (también lo usa la carga por Excel).
export async function createInTransaction(input: CreateLineCapacityInput, userId: number, transaction: Transaction) {
    const template = await activeTemplate(input.templateId, transaction)
    const skuCode = normalizeSkuCode(input.skuCode)
    const duplicate = await LineSkuCapacity.findOne({ where: { templateId: template.id, skuCode }, attributes: ["id"], transaction })
    if (duplicate) throw new AppError(409, "errors.transformation_line_capacity_exists", { template: template.code, sku: skuCode })
    const row = await LineSkuCapacity.create({ ...input, skuCode, revision: 1, updatedByUserId: userId }, { transaction })
    if (input.isPrimary) await clearOtherPrimaries(skuCode, row.id as number, userId, transaction)
    // Transformaciones guardadas con esta plantilla y este SKU de salida adoptan este rendimiento.
    const recalculatedTransformations = input.isActive ? await recalculate(row, null, userId, transaction) : 0
    return { id: row.id as number, recalculatedTransformations }
}

async function update(id: number, input: UpdateLineCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        await lockCapacityWrites(transaction)
        const row = await LineSkuCapacity.findByPk(id, { transaction })
        if (!row) throw new NotFoundError("LineSkuCapacity", id)
        if (row.revision !== input.expectedVersion) throw operationConflict()
        const recalculatedTransformations = await updateInTransaction(row, input, userId, transaction)
        return { ...await get(id, transaction), recalculatedTransformations }
    })
}

// Núcleo de editar (también lo usa la carga por Excel). Devuelve cuántas transformaciones recalculó.
export async function updateInTransaction(row: LineSkuCapacity, input: Omit<UpdateLineCapacityInput, "expectedVersion">, userId: number, transaction: Transaction) {
    const changedValue = !toDecimal(row.capacityLbPerHour).equals(toDecimal(input.capacityLbPerHour))
    // No se deja una ruta activa sin rendimiento.
    if (!input.isActive && row.isActive) {
        const configurations = await activeConfigurationsUsing(row.skuCode, row.templateId, transaction)
        if (configurations.length) throw new AppError(422, "errors.transformation_line_capacity_in_use", { names: configurations.map(item => item.displayName).join(", ") })
    }
    const reactivated = input.isActive && !row.isActive
    if (!changedValue && input.isActive === row.isActive && input.isPrimary === row.isPrimary) return 0
    const previousCapacity = row.capacityLbPerHour
    await row.update({ capacityLbPerHour: input.capacityLbPerHour, isPrimary: input.isPrimary, isActive: input.isActive, revision: row.revision + 1, updatedByUserId: userId }, { transaction })
    if (input.isPrimary) await clearOtherPrimaries(row.skuCode, row.id as number, userId, transaction)
    return input.isActive && (changedValue || reactivated) ? recalculate(row, previousCapacity, userId, transaction) : 0
}

export const lineCapacityService = { list, get: (id: number) => get(id), create, update }
