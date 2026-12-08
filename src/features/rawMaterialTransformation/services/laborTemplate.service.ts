import { permanentlyDeleteCatalog } from "../../../shared/services/permanentCatalogDelete"
import { Op, type Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { businessDayKey } from "../../../shared/utils/businessTime.util"
import { NEWEST_FIRST, paginate, type PaginationParams, type PaginatedResult } from "../../../shared/utils/pagination.util"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LaborTemplatePosition from "../models/LaborTemplatePosition.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import RepackingCapacity from "../models/RepackingCapacity.model"
import type { LaborRevisionSnapshot } from "../models/LaborTemplateRevision.model"
import { saveLaborLineSchema, saveLaborTemplateSchema } from "../schemas/laborTemplate.schema"
import type { LaborCalculationInput, SaveLaborLineInput, SaveLaborTemplateInput } from "../schemas/laborTemplate.schema"
import { calculateLaborTemplate } from "./laborTemplateCalculation"
import { getLaborReference } from "./laborTemplateReference"
import { resolveLaborCalendar } from "./laborTemplateCalendar"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { templateDepreciation, templateEnergy } from "./templateEquipment"
import { countTransformationsUsingTemplate, recalculateAffectedTransformations } from "./transformationRecalculation.service"
import type { RecalculatedTransformation } from "./transformationRecalculation.service"
import { ENERGY_TEMPLATE_SHIFT, type TemplateResourceType } from "../constants/depreciation.constant"

const reference = getLaborReference()
const referenceLines = new Map(reference.lines.map(line => [line.code, line]))
const conflict = () => new AppError(409, "errors.labor_template_version_conflict")

async function lockWrites(transaction: Transaction) {
    await sequelize.query("SELECT pg_advisory_xact_lock(174226, 3)", { transaction })
}

function lineDto(line: LaborTemplateLine) {
    return {
        code: line.code, displayName: line.displayName, plantName: line.plantName,
        shift: line.shift, isActive: line.isActive, positions: line.positions, revision: line.revision,
    }
}

async function listLines(transaction?: Transaction) {
    // Lo último que se ingresó va primero: líneas guardadas (más reciente arriba) y luego las de referencia.
    const owned = await ownedLineCodes(transaction)
    const saved = (await LaborTemplateLine.findAll({ order: NEWEST_FIRST, transaction })).filter(line => !owned.has(line.code)).map(lineDto)
    const savedCodes = new Set(saved.map(line => line.code))
    return [...saved, ...reference.lines.filter(line => !savedCodes.has(line.code))]
}

async function saveLine(lineCode: string, values: SaveLaborLineInput) {
    const input = saveLaborLineSchema.parse(values)
    if (input.code !== lineCode.toUpperCase()) throw new AppError(422, "errors.labor_line_code_mismatch")
    return sequelize.transaction(async transaction => {
        await lockWrites(transaction)
        const line = await LaborTemplateLine.findOne({ where: { code: input.code }, transaction, lock: transaction.LOCK.UPDATE })
        if ((line?.revision ?? 0) !== input.expectedVersion) throw conflict()
        const { expectedVersion, ...fields } = input
        const record = line
            ? await line.update({ ...fields, revision: expectedVersion + 1 }, { transaction })
            : await LaborTemplateLine.create({ ...fields, revision: 1 }, { transaction })
        return lineDto(record)
    })
}

async function resolveLine(code: string, transaction: Transaction) {
    let line = await LaborTemplateLine.findOne({ where: { code }, transaction, lock: transaction.LOCK.UPDATE })
    if (!line) {
        const source = referenceLines.get(code)
        if (!source) throw new AppError(422, "errors.labor_line_unavailable")
        line = await LaborTemplateLine.create({ ...source, revision: 1 }, { transaction })
    }
    if (!line.isActive) throw new AppError(422, "errors.labor_line_unavailable")
    return line
}

// Línea propia de una plantilla del formulario manual: mismo código que la plantilla. No se ofrece en el catálogo
// de líneas; guarda el nombre, turno y puestos de la plantilla para las pantallas que muestran "línea · turno".
const isOwnLine = (line: LaborTemplateLine, templateCode: string) => line.code === templateCode

async function ownedLineCodes(transaction?: Transaction) {
    const templates = await LaborTemplate.findAll({ attributes: ["code"], include: [{ model: LaborTemplateLine, as: "line", attributes: ["code"] }], transaction })
    return new Set(templates.filter(template => template.line && isOwnLine(template.line, template.code)).map(template => template.code))
}

async function resolveTemplateLine(existing: LaborTemplate | null, input: SaveLaborTemplateInput, transaction: Transaction) {
    if (!input.shift) return resolveLine(input.lineCode!, transaction)
    if (input.lineCode && input.lineCode !== existing?.code) {
        const catalogLine = await LaborTemplateLine.findOne({ where: { code: input.lineCode }, transaction }) ?? referenceLines.get(input.lineCode)
        const ownedByOther = catalogLine && await LaborTemplate.findOne({ where: { code: input.lineCode }, transaction })
        if (catalogLine && !ownedByOther && catalogLine.shift === input.shift) return resolveLine(input.lineCode, transaction)
    }
    const current = existing ? await LaborTemplateLine.findByPk(existing.lineId, { transaction, lock: transaction.LOCK.UPDATE }) : null
    const own = current && isOwnLine(current, existing!.code) ? current : null
    const taken = await LaborTemplateLine.findOne({ where: { code: input.code }, transaction, lock: transaction.LOCK.UPDATE })
    if ((taken && taken.id !== own?.id) || (!taken && referenceLines.has(input.code))) throw new AppError(409, "errors.labor_template_line_code_taken")
    const fields = {
        code: input.code, displayName: input.displayName, plantName: own?.plantName ?? reference.plantName, shift: input.shift, isActive: true,
        positions: input.positions.map(({ code, jobTitle }) => ({ code, jobTitle })),
    }
    return own ? own.update({ ...fields, revision: own.revision + 1 }, { transaction }) : LaborTemplateLine.create({ ...fields, revision: 1 }, { transaction })
}

interface LaborTemplateListItem {
    id: number
    code: string
    displayName: string
    lineCode: string
    lineName: string
    shift: "AM" | "PM"
    isActive: boolean
    revision: number
    hourlyCostGtq: number
    energyHourlyCostGtq: number | null
    resourceType: TemplateResourceType
    depreciationHourlyCostGtq: number | null
    includedPositions: number
    effectiveFrom: string
    updatedAt: Date
}

const nullableNumber = (value: string | undefined) => value === undefined ? null : Number(value)

async function list(pagination: PaginationParams, search?: string): Promise<PaginatedResult<LaborTemplateListItem>> {
    const result = await paginate(LaborTemplate, {
        where: search ? { [Op.or]: [{ code: { [Op.iLike]: `%${search}%` } }, { displayName: { [Op.iLike]: `%${search}%` } }] } : undefined,
        include: [{ model: LaborTemplateLine, as: "line" }],
        order: NEWEST_FIRST,
    }, pagination)
    return { ...result, data: result.data.map(row => ({
        id: row.id as number, code: row.code, displayName: row.displayName, lineCode: row.line.code,
        lineName: row.line.displayName, shift: row.line.shift, isActive: row.isActive,
        revision: row.revision, hourlyCostGtq: Number(row.hourlyCostGtq), includedPositions: row.includedPositions,
        energyHourlyCostGtq: nullableNumber(templateEnergy(row)?.hourlyCostGtq),
        resourceType: row.resourceType, depreciationHourlyCostGtq: nullableNumber(templateDepreciation(row)?.hourlyCostGtq),
        effectiveFrom: row.effectiveFrom, updatedAt: row.updatedAt as Date,
    })) }
}

async function readTemplate(id: number) {
    const template = await LaborTemplate.findByPk(id)
    if (!template) throw new NotFoundError("LaborTemplate", id)
    return template
}

async function get(id: number, revision?: number) {
    const template = await readTemplate(id)
    const record = await LaborTemplateRevision.findOne({ where: { templateId: id, revision: revision ?? template.revision } })
    if (!record) throw new NotFoundError("LaborTemplateRevision", revision ?? template.revision)
    return {
        id, ...record.snapshot.input, shift: record.snapshot.line.shift, expectedVersion: record.revision, revision: record.revision,
        line: record.snapshot.line, calculation: record.snapshot.calculation,
        createdByUserId: record.createdByUserId, savedAt: record.createdAt as Date,
        // Transformaciones que la usan hoy: guardar una revisión nueva las recalcula.
        transformationCount: await countTransformationsUsingTemplate(id),
        // Rutas y rendimientos que la referencian por id: cambiarle el código o nombre se ve en todos ellos.
        ...await templateReferences(id),
    }
}

async function templateReferences(id: number) {
    const [routes, capacities, repacking] = await Promise.all([
        TransformationConfiguration.count({ where: { isActive: true, stages: { [Op.contains]: [{ templateId: id }] } } }),
        TransformationLineCapacity.count({ where: { templateId: id, isActive: true } }),
        RepackingCapacity.count({ where: { templateId: id, isActive: true } }),
    ])
    return { routeCount: routes, capacityCount: capacities + repacking }
}

async function revisions(id: number) {
    await readTemplate(id)
    return LaborTemplateRevision.findAll({
        where: { templateId: id }, attributes: ["revision", "effectiveFrom", "changeReason", "createdByUserId", "createdAt"],
        order: [["revision", "DESC"]],
    })
}

function preview(values: LaborCalculationInput, now = new Date()) {
    const calendar = resolveLaborCalendar(values.calendarMode, now)
    return calculateLaborTemplate({ ...values, calendarMode: calendar.calendarMode, daysPerYear: calendar.daysPerYear }, calendar.calendarYear)
}

function prepareSave(values: SaveLaborTemplateInput, now: Date) {
    const parsed = saveLaborTemplateSchema.parse(values)
    const calendar = resolveLaborCalendar(parsed.calendarMode, now)
    // Recurso Energético no pide turno: su línea propia usa el turno técnico.
    const shift = parsed.resourceType === "energy" && !parsed.lineCode ? parsed.shift ?? ENERGY_TEMPLATE_SHIFT : parsed.shift
    const input = { ...parsed, shift, calendarMode: calendar.calendarMode, daysPerYear: calendar.daysPerYear }
    if (input.effectiveFrom > businessDayKey(now)) throw new AppError(422, "errors.labor_template_future_date")
    const calculation = preview({ calendarMode: input.calendarMode, daysPerYear: input.daysPerYear, weeklyHours: input.weeklyHours, benefits: input.benefits, positions: input.positions }, now)
    return { input, calculation }
}

async function persistTemplate(id: number | undefined, prepared: ReturnType<typeof prepareSave>, userId: number, transaction: Transaction) {
    const { input, calculation } = prepared
    const existing = id ? await LaborTemplate.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE }) : null
    if (id && !existing) throw new NotFoundError("LaborTemplate", id)
    if ((existing?.revision ?? 0) !== input.expectedVersion) throw conflict()
    const duplicate = await LaborTemplate.findOne({ where: { code: input.code, ...(id ? { id: { [Op.ne]: id } } : {}) }, transaction })
    if (duplicate) throw new AppError(409, "errors.labor_template_duplicate_code")
    const line = await resolveTemplateLine(existing, input, transaction)
    const revision = input.expectedVersion + 1
    const fields = {
        code: input.code, displayName: input.displayName, lineId: line.id as number,
        daysPerYear: input.daysPerYear, weeklyHours: input.weeklyHours, benefits: input.benefits,
        effectiveFrom: input.effectiveFrom, isActive: input.isActive, revision,
        hourlyCostGtq: calculation.total.hourlyGtq, includedPositions: calculation.includedPositions,
        energyPowerKw: input.energy?.powerKw ?? null, energyRateGtqPerKwh: input.energy?.energyRateGtqPerKwh ?? null,
        resourceType: input.resourceType ?? "labor",
        depreciationCategory: input.depreciation?.category ?? null, depreciationAssetCostGtq: input.depreciation?.assetCostGtq ?? null,
        depreciationResidualValueGtq: input.depreciation?.residualValueGtq ?? null,
        depreciationAnnualRatePercent: input.depreciation?.annualRatePercent ?? null, depreciationHoursPerYear: input.depreciation?.hoursPerYear ?? null,
    }
    const template = existing ? await existing.update(fields, { transaction }) : await LaborTemplate.create(fields, { transaction })
    if (existing) await LaborTemplatePosition.destroy({ where: { templateId: template.id }, transaction })
    await LaborTemplatePosition.bulkCreate(input.positions.map((position, sortOrder) => ({ ...position, templateId: template.id, sortOrder })), { transaction })
    const snapshot: LaborRevisionSnapshot = { input: { ...input, expectedVersion: revision }, line: lineDto(line), calculation }
    await LaborTemplateRevision.create({ templateId: template.id, revision, createdByUserId: userId, effectiveFrom: input.effectiveFrom, changeReason: input.changeReason, snapshot }, { transaction })
    return template.id as number
}

// Guardar una revisión nueva de una plantilla ACTIVA recalcula, en la misma transacción, todas las
// transformaciones cuyas líneas la usan y su costo en el catálogo. Todo o nada: si una no se puede
// recalcular, no se guarda la plantilla. Lock de transformaciones (2) antes del laboral (3), el mismo
// orden que usa el guardado de una transformación, para que nunca se esperen mutuamente.
async function save(id: number | undefined, values: SaveLaborTemplateInput, userId: number) {
    const now = new Date()
    // Validate before opening the transaction, as in the individual form flow.
    const prepared = prepareSave(values, now)
    const { savedId, recalculatedTransformations } = await sequelize.transaction(async transaction => {
        if (id) await acquireTransformationWriteLock(transaction)
        await lockWrites(transaction)
        const savedId = await persistTemplate(id, prepared, userId, transaction)
        const recalculatedTransformations: RecalculatedTransformation[] = id && prepared.input.isActive
            ? await recalculateAffectedTransformations({ kind: "labor_template", templateId: savedId }, { userId, transaction })
            : []
        return { savedId, recalculatedTransformations }
    })
    return { ...(await get(savedId)), recalculatedTransformations }
}

// Línea nueva de la carga masiva de RR. HH. (dentro de su transacción y bloqueo laboral). Solo crea: si el código
// apareció entre la vista previa y la confirmación, se rechaza como conflicto en lugar de reemplazar esa línea.
async function createLineInTransaction(values: SaveLaborLineInput, transaction: Transaction) {
    const { expectedVersion: _expectedVersion, ...fields } = saveLaborLineSchema.parse(values)
    if (referenceLines.has(fields.code) || await LaborTemplateLine.findOne({ where: { code: fields.code }, transaction, lock: transaction.LOCK.UPDATE })) throw conflict()
    await LaborTemplateLine.create({ ...fields, revision: 1 }, { transaction })
}

async function createInTransaction(values: SaveLaborTemplateInput, userId: number, transaction: Transaction, now: Date) {
    if (values.expectedVersion !== 0) throw conflict()
    return persistTemplate(undefined, prepareSave(values, now), userId, transaction)
}

export const laborTemplateService = {
    permanentlyDelete, reference: getLaborReference, listLines, saveLine, list, get, revisions, save, preview, createInTransaction, createLineInTransaction }

async function permanentlyDelete(id: number): Promise<void> {
    await permanentlyDeleteCatalog({ model: LaborTemplate, id, resource: "LaborTemplate", owned: [{ model: LaborTemplatePosition, foreignKey: "templateId" }, { model: LaborTemplateRevision, foreignKey: "templateId" }],
        references: [{ model: LaborTemplate, idKeys: ["templateId", "laborTemplateId"], objectKeys: ["template", "laborTemplate"], codeKeys: ["templateCode"],
            codeValues: rows => [...(rows.get(LaborTemplate) ?? []).map(row => String(row.get("code"))), ...(rows.get(LaborTemplateRevision) as LaborTemplateRevision[] ?? []).map(row => row.snapshot.input.code)] }] })
}
