import { Op, WhereOptions, literal, Transaction } from "sequelize"
import ProcessingCost from "../models/ProcessingCost.model"
import ProcessingCostRevision, { ProcessingCostSnapshot } from "../models/ProcessingCostRevision.model"
import User from "../../accessControl/user/models/User.model"
import ProcessingCostTranslation from "../models/ProcessingCostTranslation.model"
import Decimal from "decimal.js"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { CreateProcessingCostInput, UpdateProcessingCostInput, ProcessingCostTranslationInput } from "../schemas/processingCost.schema"
import { paginate, PaginatedResult, PaginationParams } from "../../../shared/utils/pagination.util"

async function listProcessingCosts(pagination?: PaginationParams, search?: string, includeInactive = false): Promise<PaginatedResult<ProcessingCost>> {
    const pattern = `%${search}%`
    const where: WhereOptions = {
        ...(!includeInactive ? { isActive: true } : {}),
        ...(search ? { [Op.or]: [{ displayName: { [Op.iLike]: pattern } }, { code: { [Op.iLike]: pattern } }] } : {}),
    }
    // Orden de la hoja técnica: Fabricación, Distribución, Ventas, otros; dentro, por código.
    const typeOrder = literal(`CASE "ProcessingCost"."costType" WHEN 'manufacturing' THEN 1 WHEN 'distribution' THEN 2 WHEN 'sales' THEN 3 ELSE 4 END`)
    return paginate(
        ProcessingCost,
        {
            where,
            order: [[typeOrder, "ASC"], [literal(`"ProcessingCost"."code" IS NULL`), "ASC"], ["code", "ASC"], ["displayName", "ASC"], ["id", "ASC"]],
            include: [{ model: ProcessingCostTranslation, as: "translations" }],
        },
        pagination
    )
}

async function getProcessingCostById(id: number, transaction?: Transaction, lock = false): Promise<ProcessingCost> {
    const processingCost = await ProcessingCost.findOne({
        where: { id },
        include: [{ model: ProcessingCostTranslation, as: "translations" }],
        transaction,
        ...(lock && transaction ? { lock: { level: transaction.LOCK.UPDATE, of: ProcessingCost } } : {}),
    })
    if (!processingCost) throw new NotFoundError("ProcessingCost", id)
    return processingCost
}

// El español vive siempre en displayName; la tabla *Translation solo guarda overrides para otros
// idiomas.
async function syncEnglishTranslation(processingCostId: number, en: ProcessingCostTranslationInput | undefined, transaction: Transaction): Promise<void> {
    if (!en?.displayName) return
    const [translation] = await ProcessingCostTranslation.findOrCreate({
        where: { processingCostId, language: "en" },
        defaults: { processingCostId, language: "en", displayName: en.displayName },
        transaction,
    })
    await translation.update({ displayName: en.displayName }, { transaction })
}

// En GTQ el valor capturado es Q por libra o pallet: valueGtq lo conserva exacto (el esquema ya limitó los
// decimales a los que guarda la columna) y "value" guarda el mismo número a 4 decimales solo para lectores
// antiguos; el CHECK processingCosts_currency_check lo exige. La cotización usa valueGtq, nunca el espejo.
function currencyFields(value: number | string, currency: "USD" | "GTQ") {
    // Un valor guardado que se conserva llega como texto exacto; PostgreSQL lo recibe tal cual en el DECIMAL.
    if (currency === "USD") return { currency, valueGtq: null, value: value as number }
    const valueGtq = new Decimal(value)
    return { currency, valueGtq: valueGtq.toFixed(), value: valueGtq.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber() }
}

// Un costo por pallet solo existe como Costo Distribución (decisión del dueño, 2026-11-30): se cobra únicamente
// si la venta no es Ex Works, así que clasificarlo de otra forma haría creer que aplica siempre.
function assertPerPalletIsDistribution(calculationType: string, costType: string | null | undefined): void {
    if (calculationType === "per_pallet" && costType !== "distribution") throw new AppError(422, "errors.processing_cost_per_pallet_distribution_only")
}

// El código identifica la fila como en la hoja técnica: no se repite entre costos activos.
async function assertCodeAvailable(code: string | null | undefined, transaction: Transaction, exceptId?: number): Promise<void> {
    if (!code) return
    const duplicate = await ProcessingCost.findOne({ where: { code, isActive: true, ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}) }, transaction })
    if (duplicate) throw new AppError(409, "errors.processing_cost_duplicate_code")
}

// Decimal strings preserve the persisted precision instead of input formatting.
function snapshot(cost: Pick<ProcessingCost, "value" | "valueGtq" | "currency" | "calculationType" | "isActive" | "displayName" | "code" | "costType"> & { translations?: { language: string; displayName: string }[] }): ProcessingCostSnapshot {
    return {
        value: new Decimal(cost.value).toFixed(12),
        valueGtq: cost.valueGtq == null ? null : new Decimal(cost.valueGtq).toFixed(12),
        currency: cost.currency,
        calculationType: cost.calculationType,
        isActive: cost.isActive,
        displayName: cost.displayName,
        code: cost.code,
        costType: cost.costType,
        translations: (cost.translations ?? []).map(({ language, displayName }) => ({ language, displayName })).sort((a, b) => a.language.localeCompare(b.language)),
    }
}

async function writeRevision(cost: ProcessingCost, before: ProcessingCostSnapshot | null, actorId: number, reason: string | undefined, transaction: Transaction): Promise<void> {
    // Edits lock the parent before reading the next version, including legacy rows with no history.
    const revision = (await ProcessingCostRevision.max<number, ProcessingCostRevision>("revision", { where: { processingCostId: cost.id }, transaction }) ?? 0) + 1
    await ProcessingCostRevision.create({ processingCostId: cost.id, revision, before, after: snapshot(cost), createdById: actorId, reason: reason?.trim() || null }, { transaction })
}

async function createProcessingCost(input: CreateProcessingCostInput, actorId: number): Promise<ProcessingCost> {
    return ProcessingCost.sequelize!.transaction(async transaction => {
        const { translations, currency, code, costType, reason, ...rest } = input
        await assertCodeAvailable(code, transaction)
        const resolvedType = costType ?? (rest.calculationType === "percentage" ? "other" : rest.calculationType === "per_pallet" ? "distribution" : "manufacturing")
        assertPerPalletIsDistribution(rest.calculationType, resolvedType)
        const cost = await ProcessingCost.create({
            ...rest, ...currencyFields(rest.value, currency ?? "USD"),
            code: code ?? null,
            costType: resolvedType,
        }, { transaction })
        await syncEnglishTranslation(cost.id, translations?.en, transaction)
        const saved = await getProcessingCostById(cost.id, transaction)
        await writeRevision(saved, null, actorId, reason, transaction)
        return saved
    })
}

async function updateProcessingCost(id: number, input: UpdateProcessingCostInput, actorId: number): Promise<ProcessingCost> {
    return ProcessingCost.sequelize!.transaction(async transaction => {
        const cost = await getProcessingCostById(id, transaction, true)
        const before = snapshot(cost)
        const { translations, currency, code, costType, reason, ...rest } = input
        const nextCurrency = rest.calculationType === "percentage" ? "USD" : currency ?? cost.currency
        // El formulario reenvía el valor leído como Number: si es el mismo número guardado, se conserva el guardado
        // exacto (puede tener más cifras de las que un Number conserva) en lugar de reescribirlo acortado.
        const storedSource = nextCurrency === "GTQ" && cost.currency === "GTQ" ? cost.valueGtq : nextCurrency === "USD" && cost.currency === "USD" ? cost.value : null
        const value: number | string = storedSource != null && Number(storedSource) === rest.value ? String(storedSource) : rest.value
        const changes = {
            ...rest, ...currencyFields(value, nextCurrency),
            ...(code !== undefined ? { code } : {}),
            ...(costType !== undefined ? { costType } : {}),
        }
        const next = { ...before, ...changes, translations: [...before.translations] }
        if (translations?.en?.displayName) {
            next.translations = [...next.translations.filter(item => item.language !== "en"), { language: "en", displayName: translations.en.displayName }]
        }
        assertPerPalletIsDistribution(next.calculationType, next.costType)
        if (JSON.stringify(before) === JSON.stringify(snapshot(next))) return cost
        if (next.isActive) await assertCodeAvailable(next.code, transaction, id)
        await cost.update(changes, { transaction })
        await syncEnglishTranslation(id, translations?.en, transaction)
        const saved = await getProcessingCostById(id, transaction)
        await writeRevision(saved, before, actorId, reason, transaction)
        return saved
    })
}

async function setProcessingCostStatus(id: number, isActive: boolean, actorId: number, reason?: string): Promise<ProcessingCost> {
    return ProcessingCost.sequelize!.transaction(async transaction => {
        const cost = await getProcessingCostById(id, transaction, true)
        if (cost.isActive === isActive) return cost
        const before = snapshot(cost)
        if (isActive) await assertCodeAvailable(cost.code, transaction, id)
        await cost.update({ isActive }, { transaction })
        await writeRevision(cost, before, actorId, reason, transaction)
        return cost
    })
}

async function deleteProcessingCost(id: number, actorId: number, reason?: string): Promise<void> {
    await setProcessingCostStatus(id, false, actorId, reason)
}

async function getProcessingCostRevisions(id: number): Promise<ProcessingCostRevision[]> {
    await getProcessingCostById(id)
    return ProcessingCostRevision.findAll({
        where: { processingCostId: id }, order: [["revision", "DESC"]],
        include: [{ model: User, as: "createdBy", attributes: ["id", "name"] }],
    })
}

export const processingCostService = { listProcessingCosts, getProcessingCostById, createProcessingCost, updateProcessingCost, deleteProcessingCost, setProcessingCostStatus, getProcessingCostRevisions }
