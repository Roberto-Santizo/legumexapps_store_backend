import { Op, col, fn, literal, where as sqlWhere } from "sequelize"
import type { Transaction, WhereOptions } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { keepStoredWhenUnchanged } from "../../../shared/utils/exactNumber.util"
import { toDecimal } from "../../../shared/utils/money.util"
import { NEWEST_FIRST, paginate, type PaginatedResult, type PaginationParams } from "../../../shared/utils/pagination.util"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import type { CreateUnprocessedRawMaterialInput, UpdateUnprocessedRawMaterialInput } from "../schemas/unprocessedRawMaterial.schema"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"

// Cuántas transformaciones usan cada origen, en la misma consulta (sin cargar las transformaciones).
const TRANSFORMATION_COUNT = literal(
    `(SELECT COUNT(*)::int FROM "rawMaterialTransformations" AS t WHERE t."unprocessedRawMaterialId" = "UnprocessedRawMaterial"."id")`
)
const ATTRIBUTES = { include: [[TRANSFORMATION_COUNT, "transformationCount"]] as [typeof TRANSFORMATION_COUNT, string][] }

function dto(row: UnprocessedRawMaterial) {
    return {
        id: row.id as number,
        code: row.code,
        displayName: row.displayName,
        costPerPound: Number(row.costPerPound),
        yieldPercentage: row.yieldPercentage == null ? null : Number(row.yieldPercentage),
        ingredientType: row.ingredientType ?? null,
        transformationCount: Number(row.get("transformationCount") ?? 0),
        updatedAt: row.updatedAt as Date,
    }
}

type UnprocessedRawMaterialDto = ReturnType<typeof dto>

async function list(pagination: PaginationParams, search?: string): Promise<PaginatedResult<UnprocessedRawMaterialDto>> {
    const pattern = search ? `%${search}%` : undefined
    const where: WhereOptions | undefined = pattern
        ? { [Op.or]: [{ code: { [Op.iLike]: pattern } }, { displayName: { [Op.iLike]: pattern } }] }
        : undefined
    const result = await paginate(UnprocessedRawMaterial, { where, attributes: ATTRIBUTES, order: NEWEST_FIRST }, pagination)
    return { ...result, data: result.data.map(dto) }
}

async function get(id: number) {
    const row = await UnprocessedRawMaterial.findByPk(id, { attributes: ATTRIBUTES })
    if (!row) throw new NotFoundError("UnprocessedRawMaterial", id)
    return dto(row)
}

// Comparte el lock de escrituras de transformaciones: crear un origen no compite con nadie, pero
// así el chequeo de código duplicado y la creación no se intercalan con otro guardado.
async function create(input: CreateUnprocessedRawMaterialInput) {
    return get(await sequelize.transaction(transaction => createInTransaction(input, transaction)))
}

// Núcleo de crear dentro de una transacción ya abierta (también lo usa la carga masiva de Producción).
export async function createInTransaction(input: CreateUnprocessedRawMaterialInput, transaction: Transaction) {
    await acquireTransformationWriteLock(transaction)
    const duplicate = await UnprocessedRawMaterial.findOne({ where: sqlWhere(fn("lower", col("code")), input.code.toLowerCase()), attributes: ["id"], transaction })
    if (duplicate) throw new AppError(409, "errors.unprocessed_raw_material_code_exists", { code: input.code })
    const row = await UnprocessedRawMaterial.create({ ...input }, { transaction })
    return row.id as number
}

// El costo y la recuperación del origen son los de todas sus transformaciones: cambiar cualquiera
// de los dos las recalcula todas y actualiza su costo en el catálogo, en la misma transacción.
async function update(id: number, input: UpdateUnprocessedRawMaterialInput, userId: number) {
    const recalculatedTransformations = await sequelize.transaction(async transaction => {
        await acquireTransformationWriteLock(transaction)
        const source = await UnprocessedRawMaterial.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
        if (!source) throw new NotFoundError("UnprocessedRawMaterial", id)
        if ((source.updatedAt as Date).getTime() !== new Date(input.expectedUpdatedAt).getTime()) {
            throw new AppError(409, "errors.unprocessed_raw_material_version_conflict")
        }
        return (await updateInTransaction(source, input, userId, transaction)).length
    })
    return { ...(await get(id)), recalculatedTransformations }
}

export type SourceValues = Pick<UpdateUnprocessedRawMaterialInput, "displayName" | "costPerPound" | "yieldPercentage" | "ingredientType">

// Núcleo de editar un origen ya bloqueado (con el lock de transformaciones tomado), también para la actualización
// masiva: guarda, propaga el tipo y, si cambió el costo o la recuperación, recalcula sus transformaciones.
export async function updateInTransaction(source: UnprocessedRawMaterial, input: SourceValues, userId: number, transaction: Transaction) {
    const previousCostPerPound = source.costPerPound
    const previousYieldPercentage = source.yieldPercentage
    // El formulario reenvía el costo que leyó como Number: si es el mismo número que el guardado se conserva el
    // DECIMAL guardado con todas sus cifras (editar solo el nombre no altera el costo ni recalcula).
    const costPerPound = keepStoredWhenUnchanged(input.costPerPound, previousCostPerPound)
    const yieldPercentage = keepStoredWhenUnchanged(input.yieldPercentage, previousYieldPercentage)
    const costChanged = !toDecimal(previousCostPerPound).equals(toDecimal(costPerPound))
    const yieldChanged = previousYieldPercentage == null || !toDecimal(previousYieldPercentage).equals(toDecimal(yieldPercentage))
    const typeChanged = source.ingredientType !== input.ingredientType
    const id = source.id as number
    await source.update({ displayName: input.displayName, costPerPound, yieldPercentage, ingredientType: input.ingredientType }, { transaction })
    // Las materias primas procesadas de este origen heredan su tipo (no cambia ningún costo).
    if (typeChanged) await RawMaterial.update({ ingredientType: input.ingredientType }, {
        where: { id: { [Op.in]: literal(`(SELECT "processedRawMaterialId" FROM "rawMaterialTransformations" WHERE "unprocessedRawMaterialId" = ${Number(id)})`) } }, transaction })
    if (!costChanged && !yieldChanged) return []
    return recalculateAffectedTransformations({ kind: "source_cost", sourceId: id, previousCostPerPound, previousYieldPercentage }, { userId, transaction })
}

export const unprocessedRawMaterialService = { list, get, create, update }
