import { Op, Transaction, WhereOptions, col, fn, where as sqlWhere } from "sequelize"
import sequelize from "../../../database/connection"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTranslation from "../../rawMaterial/models/RawMaterialTranslation.model"
import { unitService } from "../../unit/services/unit.service"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import User from "../../accessControl/user/models/User.model"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { generateUniqueSlug } from "../../../shared/utils/slug.util"
import { keepStoredWhenUnchanged } from "../../../shared/utils/exactNumber.util"
import { toDecimal } from "../../../shared/utils/money.util"
import { paginate, PaginatedResult, PaginationParams } from "../../../shared/utils/pagination.util"
import Decimal from "decimal.js"
import { TRANSFORMATION_COST_CATEGORIES, TRANSFORMATION_STORAGE_DECIMALS } from "../constants/rawMaterialTransformation.constant"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"
import { resolveTransformationOperation } from "./transformationOperation.service"
import { acquireTransformationWriteLock, calculationColumns, recordTransformationRevision } from "./transformationHistory"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import type { PreviewRawMaterialTransformationInput, SaveRawMaterialTransformationInput } from "../schemas/rawMaterialTransformation.schema"
import {
    calculateTransformation,
    TransformationCalculationInput,
    TransformationCalculationResult,
} from "./rawMaterialTransformationCalculation"

const SOURCE_INCLUDE = { model: UnprocessedRawMaterial, as: "unprocessedRawMaterial" }
const PROCESSED_INCLUDE = {
    model: RawMaterial,
    as: "processedRawMaterial",
    include: [{ model: RawMaterialTranslation, as: "translations" }],
}

const num = (value: unknown): number => Number(value)
const nullableNum = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value))
const categoryOrder = (category: string) => TRANSFORMATION_COST_CATEGORIES.indexOf(category as never)

const acquireWriteLock = acquireTransformationWriteLock

function lowerEquals(column: string, value: string) {
    return sqlWhere(fn("lower", col(column)), value.toLowerCase())
}

function assertDistinctCodes(input: SaveRawMaterialTransformationInput): void {
    if (input.unprocessedCode.toLowerCase() === input.processedCode.toLowerCase()) {
        throw new AppError(422, "errors.raw_material_transformation_codes_must_differ")
    }
}

// Mismo criterio que el CRUD de Materias Primas (código único) pero sin distinguir mayúsculas, para
// que "ban-p" y "BAN-P" no puedan coexistir.
async function assertProcessedCodeAvailable(code: string, excludeId: number | undefined, transaction: Transaction): Promise<void> {
    const conditions: WhereOptions[] = [lowerEquals("code", code)]
    if (excludeId) conditions.push({ id: { [Op.ne]: excludeId } })
    const existing = await RawMaterial.findOne({ where: { [Op.and]: conditions }, attributes: ["id"], transaction })
    if (existing) throw new AppError(409, "errors.raw_material_code_already_exists", { code })
}

// Al crear, la salida puede ser un registro del catálogo que todavía no tiene transformación (creado a
// mano o por Excel): se vincula solo si el formulario lo confirmó. Si ya tiene transformación, se
// rechaza: cada materia prima del catálogo tiene como máximo una.
async function resolveProcessedRawMaterial(input: SaveRawMaterialTransformationInput, catalogCostPerPound: number, transaction: Transaction): Promise<{ rawMaterial: RawMaterial; previousCatalogCostPerPound: number | string | null }> {
    const existing = await RawMaterial.findOne({ where: lowerEquals("code", input.processedCode), transaction, lock: transaction.LOCK.UPDATE })
    if (!existing) return { rawMaterial: await createProcessedRawMaterial(input, catalogCostPerPound, transaction), previousCatalogCostPerPound: null }
    const managed = await RawMaterialTransformation.findOne({ where: { processedRawMaterialId: existing.id }, attributes: ["id"], transaction })
    if (managed) throw new AppError(409, "errors.raw_material_transformation_exists", { code: existing.code })
    if (!input.linkExistingRawMaterial) throw new AppError(409, "errors.raw_material_code_already_exists", { code: input.processedCode })
    // Se conserva el código del catálogo tal como está escrito.
    // Costo anterior tal como está guardado (texto DECIMAL exacto): un Number alteraría la última cifra del historial.
    const previousCatalogCostPerPound = existing.costPerUnit ?? null
    await updateProcessedRawMaterial(existing, { ...input, processedCode: existing.code }, catalogCostPerPound, transaction)
    return { rawMaterial: existing, previousCatalogCostPerPound }
}

function toCalculationInput(input: PreviewRawMaterialTransformationInput): TransformationCalculationInput {
    return {
        inputQuantityPounds: input.inputQuantityPounds,
        inputCostPerPound: input.inputCostPerPound,
        freightPerPound: input.freightPerPound,
        yieldPercentage: input.yieldPercentage,
        costs: input.costs,
    }
}

function transformationColumns(input: SaveRawMaterialTransformationInput, calculation: TransformationCalculationResult, operationSnapshot: OperationSnapshot | null) {
    return {
        operationSnapshot,
        freightPerPound: input.freightPerPound,
        yieldPercentage: input.yieldPercentage,
        ...calculationColumns(calculation),
    }
}

// El origen se elige del catálogo de materias primas de origen por su código (sin distinguir
// mayúsculas); la transformación nunca lo crea ni cambia su nombre o costo: eso se hace en su
// pantalla de mantenimiento. El costo enviado debe ser el vigente: si cambió después de la vista
// previa, el usuario vería un costo que no es el que se guardaría.
// El formulario envía el costo que leyó del origen como Number (puede perder la última cifra de un DECIMAL
// 24,12): ese mismo número cuenta como vigente, y el cálculo usa el DECIMAL guardado, no el Number acortado.
async function requireSource(input: SaveRawMaterialTransformationInput, transaction: Transaction): Promise<{ source: UnprocessedRawMaterial; input: SaveRawMaterialTransformationInput }> {
    const source = await UnprocessedRawMaterial.findOne({ where: lowerEquals("code", input.unprocessedCode), transaction })
    if (!source) throw new AppError(422, "errors.transformation_source_not_found", { code: input.unprocessedCode })
    const inputCostPerPound = keepStoredWhenUnchanged(input.inputCostPerPound, source.costPerPound)
    // Se compara a la escala guardada (DECIMAL 24,12): el formulario puede enviar más decimales.
    const sent = toDecimal(inputCostPerPound).toDecimalPlaces(TRANSFORMATION_STORAGE_DECIMALS, Decimal.ROUND_HALF_UP)
    if (!toDecimal(source.costPerPound).equals(sent)) {
        throw new AppError(409, "errors.transformation_source_cost_changed", { code: source.code })
    }
    // La recuperación es la del origen (única por fruta); se edita en Materias primas de origen.
    if (source.yieldPercentage == null) throw new AppError(422, "errors.transformation_source_yield_required", { code: source.code })
    const yieldPercentage = keepStoredWhenUnchanged(input.yieldPercentage, source.yieldPercentage)
    if (!toDecimal(source.yieldPercentage).equals(toDecimal(yieldPercentage).toDecimalPlaces(4, Decimal.ROUND_HALF_UP))) {
        throw new AppError(409, "errors.transformation_source_yield_changed", { code: source.code })
    }
    // Tipo de materia prima: el del origen (2026-12-03); un origen antiguo sin tipo acepta el que envía el formulario.
    const ingredientType = source.ingredientType ?? input.ingredientType
    if (!ingredientType) throw new AppError(422, "errors.transformation_source_type_required", { code: source.code })
    return { source, input: { ...input, inputCostPerPound, yieldPercentage, ingredientType } }
}

async function writeCosts(transformationId: number, input: SaveRawMaterialTransformationInput, calculation: TransformationCalculationResult, transaction: Transaction): Promise<void> {
    if (!input.costs.length) return
    await RawMaterialTransformationCost.bulkCreate(input.costs.map((cost, index) => ({
        transformationId,
        category: cost.category,
        conceptName: cost.conceptName,
        amount: cost.amount,
        costBasis: cost.costBasis,
        poundsPerUnit: cost.poundsPerUnit ?? null,
        costUsdPerProcessedPound: calculation.exact.lines[index] as unknown as number,
        sortOrder: index,
    })), { transaction })
}

async function syncEnglishName(rawMaterialId: number, displayNameEn: string | undefined, transaction: Transaction): Promise<void> {
    const existing = await RawMaterialTranslation.findOne({ where: { rawMaterialId, language: "en" }, transaction })
    if (!displayNameEn) {
        if (existing) await existing.destroy({ transaction })
        return
    }
    if (existing) await existing.update({ displayName: displayNameEn }, { transaction })
    else await RawMaterialTranslation.create({ rawMaterialId, language: "en", displayName: displayNameEn }, { transaction })
}

// Escribe en el catálogo oficial con las mismas reglas que el CRUD de Materias Primas: código único,
// slug generado, unidad de costo forzada a la libra y costo por libra con la escala del catálogo.
async function createProcessedRawMaterial(input: SaveRawMaterialTransformationInput, catalogCostPerPound: number, transaction: Transaction): Promise<RawMaterial> {
    const urlSlug = await generateUniqueSlug(input.processedName, async candidate => {
        return !!(await RawMaterial.findOne({ where: { urlSlug: candidate }, attributes: ["id"], transaction }))
    })
    const poundUnit = await unitService.findOrCreatePoundUnit(transaction)
    const rawMaterial = await RawMaterial.create({
        code: input.processedCode,
        displayName: input.processedName,
        ingredientType: input.ingredientType,
        costPerUnit: catalogCostPerPound,
        costUnitId: poundUnit.id,
        urlSlug,
    }, { transaction })
    await syncEnglishName(rawMaterial.id, input.processedNameEn, transaction)
    return rawMaterial
}

async function updateProcessedRawMaterial(rawMaterial: RawMaterial, input: SaveRawMaterialTransformationInput, catalogCostPerPound: number, transaction: Transaction): Promise<void> {
    const poundUnit = await unitService.findOrCreatePoundUnit(transaction)
    await rawMaterial.update({
        code: input.processedCode,
        displayName: input.processedName,
        ingredientType: input.ingredientType,
        costPerUnit: catalogCostPerPound,
        costUnitId: poundUnit.id,
    }, { transaction })
    await syncEnglishName(rawMaterial.id, input.processedNameEn, transaction)
}

function toListItem(transformation: RawMaterialTransformation) {
    const source = transformation.unprocessedRawMaterial
    const processed = transformation.processedRawMaterial
    return {
        id: transformation.id,
        unprocessedRawMaterialId: source.id,
        unprocessedCode: source.code,
        unprocessedName: source.displayName,
        inputCostPerPound: num(source.costPerPound),
        sourceUpdatedAt: source.updatedAt as Date,
        processedRawMaterialId: processed.id,
        processedCode: processed.code,
        processedName: processed.displayName,
        processedIsActive: processed.isActive,
        catalogCostPerPound: nullableNum(processed.costPerUnit),
        yieldPercentage: num(transformation.yieldPercentage),
        inputCostUsdPerPound: num(transformation.inputCostUsdPerPound),
        processedCostUsd: num(transformation.processedCostUsd),
        revision: transformation.revision ?? 0,
        createdAt: transformation.createdAt,
        updatedAt: transformation.updatedAt,
    }
}

type RawMaterialTransformationListItem = ReturnType<typeof toListItem>

async function listTransformations(pagination?: PaginationParams, search?: string): Promise<PaginatedResult<RawMaterialTransformationListItem>> {
    const pattern = search ? `%${search}%` : undefined
    const where: WhereOptions = pattern ? {
        [Op.or]: [
            { "$unprocessedRawMaterial.code$": { [Op.iLike]: pattern } },
            { "$unprocessedRawMaterial.displayName$": { [Op.iLike]: pattern } },
            { "$processedRawMaterial.code$": { [Op.iLike]: pattern } },
            { "$processedRawMaterial.displayName$": { [Op.iLike]: pattern } },
        ],
    } : {}
    const result = await paginate(RawMaterialTransformation, {
        where,
        include: [SOURCE_INCLUDE, { model: RawMaterial, as: "processedRawMaterial" }],
        order: [["updatedAt", "DESC"], ["id", "DESC"]],
    }, pagination)
    return { ...result, data: result.data.map(toListItem) }
}

async function getTransformationById(id: number) {
    const transformation = await RawMaterialTransformation.findByPk(id, {
        include: [SOURCE_INCLUDE, PROCESSED_INCLUDE, { model: RawMaterialTransformationCost, as: "costs" }],
    })
    if (!transformation) throw new NotFoundError("RawMaterialTransformation", id)
    const processed = transformation.processedRawMaterial
    const siblingCount = await RawMaterialTransformation.count({
        where: { unprocessedRawMaterialId: transformation.unprocessedRawMaterialId, id: { [Op.ne]: id } },
    })
    const costs = [...(transformation.costs ?? [])].sort((a, b) => categoryOrder(a.category) - categoryOrder(b.category) || a.sortOrder - b.sortOrder)
    return {
        ...toListItem(transformation),
        processedNameEn: processed.translations?.find(translation => translation.language === "en")?.displayName ?? null,
        ingredientType: processed.ingredientType,
        freightPerPound: num(transformation.freightPerPound),
        freightUsdPerPound: num(transformation.freightUsdPerPound),
        rawMaterialCostUsd: num(transformation.rawMaterialCostUsd),
        directLaborCostUsd: num(transformation.directLaborCostUsd),
        packagingCostUsd: num(transformation.packagingCostUsd),
        otherCostUsd: num(transformation.otherCostUsd),
        siblingCount,
        operationSnapshot: transformation.operationSnapshot ?? null,
        quantitySnapshot: transformation.quantitySnapshot ?? null,
        costs: costs.map(cost => ({
            id: cost.id,
            category: cost.category,
            conceptName: cost.conceptName,
            amount: num(cost.amount),
            costBasis: cost.costBasis,
            poundsPerUnit: nullableNum(cost.poundsPerUnit),
            costUsdPerProcessedPound: num(cost.costUsdPerProcessedPound),
        })),
    }
}

export type RawMaterialTransformationDetail = Awaited<ReturnType<typeof getTransformationById>>

// Solo calcula: nunca escribe. El frontend la usa para la vista previa del resumen.
// Mismo cálculo que guardar (operación resuelta con las versiones vigentes), dentro de una transacción abierta.
export async function calculateTransformationInTransaction(input: PreviewRawMaterialTransformationInput, transaction: Transaction): Promise<TransformationCalculationResult & { operationSnapshot?: OperationSnapshot }> {
    const operationSnapshot = input.operation ? await resolveTransformationOperation(input.operation, transaction, input.yieldPercentage) : null
    return { ...calculateTransformation({ ...toCalculationInput(input), operationSnapshot }), operationSnapshot: operationSnapshot ?? undefined }
}

async function previewTransformation(input: PreviewRawMaterialTransformationInput) {
    if (!input.operation) return calculateTransformation(toCalculationInput(input))
    return sequelize.transaction(async transaction => {
        const operationSnapshot = await resolveTransformationOperation(input.operation!, transaction, input.yieldPercentage)
        return { ...calculateTransformation({ ...toCalculationInput(input), operationSnapshot }), operationSnapshot }
    })
}

function assertOperationIdentity(input: SaveRawMaterialTransformationInput, id?: number) {
    const operation = input.operation
    if (!operation) return
    if (operation.sourceCode.toLowerCase() !== input.unprocessedCode.toLowerCase() || operation.targetCode.toLowerCase() !== input.processedCode.toLowerCase()) {
        throw new AppError(422, "errors.transformation_configuration_mismatch")
    }
    if (operation.mode === "saved" && operation.savedTransformationId !== id) {
        throw new AppError(422, "errors.transformation_operation_invalid")
    }
}

async function createTransformation(input: SaveRawMaterialTransformationInput, userId: number) {
    // Errores de datos antes de abrir la transacción (el núcleo los repite para quien lo llame directo).
    assertDistinctCodes(input)
    assertOperationIdentity(input)
    calculateTransformation(toCalculationInput(input))
    const id = await sequelize.transaction(transaction => createTransformationInTransaction(input, userId, transaction))
    return getTransformationById(id)
}

// Núcleos de crear/editar dentro de una transacción ya abierta: los usan estos endpoints y "Guardar ruta y
// actualizar costo" (productionRouteOutput.service), con el mismo cálculo, revisiones y costo de catálogo.
export async function createTransformationInTransaction(submitted: SaveRawMaterialTransformationInput, userId: number, transaction: Transaction, reason?: string): Promise<number> {
    assertDistinctCodes(submitted)
    assertOperationIdentity(submitted)
    calculateTransformation(toCalculationInput(submitted))
    await acquireWriteLock(transaction)
    const { source, input } = await requireSource(submitted, transaction)
    const operationSnapshot = input.operation ? await resolveTransformationOperation(input.operation, transaction, input.yieldPercentage) : null
    const calculation = calculateTransformation({ ...toCalculationInput(input), operationSnapshot })
    const { rawMaterial, previousCatalogCostPerPound } = await resolveProcessedRawMaterial(input, calculation.exact.processedCostUsd as unknown as number, transaction)
    const transformation = await RawMaterialTransformation.create({
        unprocessedRawMaterialId: source.id,
        processedRawMaterialId: rawMaterial.id,
        ...transformationColumns(input, calculation, operationSnapshot),
    }, { transaction })
    await writeCosts(transformation.id, input, calculation, transaction)
    await recordTransformationRevision({ transformation, source, costs: input.costs, calculation, operationSnapshot, userId, previousCatalogCostPerPound,
        trigger: "create", reason: reason ?? (previousCatalogCostPerPound == null ? "Creación de la transformación" : `Creación vinculando la materia prima existente ${rawMaterial.code}`) }, transaction)
    return transformation.id
}

async function updateTransformation(id: number, input: SaveRawMaterialTransformationInput, userId: number) {
    assertDistinctCodes(input)
    assertOperationIdentity(input, id)
    calculateTransformation(toCalculationInput(input))
    await sequelize.transaction(transaction => updateTransformationInTransaction(id, input, userId, transaction))
    return getTransformationById(id)
}

export async function updateTransformationInTransaction(id: number, submitted: SaveRawMaterialTransformationInput, userId: number, transaction: Transaction, reason?: string): Promise<void> {
    assertDistinctCodes(submitted)
    assertOperationIdentity(submitted, id)
    calculateTransformation(toCalculationInput(submitted))
    await acquireWriteLock(transaction)
    const transformation = await RawMaterialTransformation.findByPk(id, { transaction })
    if (!transformation) throw new NotFoundError("RawMaterialTransformation", id)
    // Si otra persona guardó, o un cambio de origen/plantilla la recalculó desde que se abrió el
    // formulario, se rechaza en vez de pisar ese costo.
    if ((transformation.revision ?? 0) !== submitted.expectedRevision) throw new AppError(409, "errors.raw_material_transformation_version_conflict")
    const rawMaterial = await RawMaterial.findByPk(transformation.processedRawMaterialId, { transaction })
    if (!rawMaterial) throw new NotFoundError("RawMaterial", transformation.processedRawMaterialId)
    await assertProcessedCodeAvailable(submitted.processedCode, rawMaterial.id, transaction)
    const { source, input } = await requireSource(submitted, transaction)
    const operationSnapshot = input.operation ? await resolveTransformationOperation(input.operation, transaction, input.yieldPercentage) : null
    const calculation = calculateTransformation({ ...toCalculationInput(input), operationSnapshot })
    const previousCatalogCostPerPound = rawMaterial.costPerUnit ?? null
    await updateProcessedRawMaterial(rawMaterial, input, calculation.exact.processedCostUsd as unknown as number, transaction)
    await transformation.update({ unprocessedRawMaterialId: source.id, ...transformationColumns(input, calculation, operationSnapshot) }, { transaction })
    await RawMaterialTransformationCost.destroy({ where: { transformationId: id }, transaction })
    await writeCosts(id, input, calculation, transaction)
    await recordTransformationRevision({ transformation, source, costs: input.costs, calculation, operationSnapshot, userId, previousCatalogCostPerPound,
        trigger: "update", reason: reason ?? "Edición de la transformación" }, transaction)
}

// Recalcula con los datos guardados y el costo actual del origen, con el mismo motor que los
// recálculos automáticos (y deja su revisión en el historial).
async function recalculateTransformation(id: number, userId: number) {
    await sequelize.transaction(async transaction => {
        await acquireWriteLock(transaction)
        const recalculated = await recalculateAffectedTransformations({ kind: "manual", transformationId: id }, { userId, transaction })
        if (!recalculated.length) throw new NotFoundError("RawMaterialTransformation", id)
    })
    return getTransformationById(id)
}

// Historial de costos (cada guardado o recálculo): motivo, autor y costo de catálogo anterior → nuevo.
async function listTransformationRevisions(id: number) {
    if (!await RawMaterialTransformation.findByPk(id, { attributes: ["id"] })) throw new NotFoundError("RawMaterialTransformation", id)
    const rows = await RawMaterialTransformationRevision.findAll({
        where: { transformationId: id }, order: [["revision", "DESC"]],
        attributes: ["revision", "trigger", "reason", "previousCatalogCostPerPound", "catalogCostPerPound", "processedCostUsd", "createdAt"],
        include: [{ model: User, as: "createdByUser", attributes: ["name"] }],
    })
    return rows.map(row => ({
        revision: row.revision, trigger: row.trigger, reason: row.reason, createdByName: row.createdByUser?.name ?? null,
        savedAt: row.createdAt as Date, previousCatalogCostPerPound: nullableNum(row.previousCatalogCostPerPound),
        catalogCostPerPound: num(row.catalogCostPerPound), processedCostUsd: num(row.processedCostUsd),
    }))
}

export const rawMaterialTransformationService = {
    listTransformationRevisions,
    listTransformations,
    getTransformationById,
    previewTransformation,
    createTransformation,
    updateTransformation,
    recalculateTransformation,
}
