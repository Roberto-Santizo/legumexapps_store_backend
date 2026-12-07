import { Op } from "sequelize"
import type { Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import Presentation from "../../presentation/models/Presentation.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import RepackingCapacity from "../models/RepackingCapacity.model"
import type { CreateRepackingCapacityInput, UpdateRepackingCapacityInput } from "../schemas/repackingCapacity.schema"
import { lockOperationSettings, operationConflict } from "./transformationConfiguration.service"
import { templateHourlyCostGtq } from "./templateEquipment"

// Rendimientos de reempaque (lb/h por presentación). Son parámetros de producción: mismos permisos y el
// mismo bloqueo que los rendimientos por línea. No recalculan nada guardado: las cotizaciones son snapshots.

const INCLUDE = [
    { model: LaborTemplate, as: "template", include: [{ model: LaborTemplateLine, as: "line", attributes: ["displayName", "shift"] }] },
    { model: Presentation, as: "presentation", attributes: ["id", "displayLabel", "netWeightGrams"] },
]

function dto(row: RepackingCapacity) {
    return {
        id: row.id as number,
        template: {
            id: row.template.id as number, code: row.template.code, displayName: row.template.displayName, isActive: row.template.isActive,
            lineName: row.template.line?.displayName ?? "", hourlyCostGtq: templateHourlyCostGtq(row.template).toFixed(),
        },
        presentation: row.presentation ? { id: row.presentation.id as number, displayLabel: row.presentation.displayLabel } : null,
        capacityLbPerHour: Number(row.capacityLbPerHour),
        isProvisional: row.isProvisional, isActive: row.isActive, revision: row.revision, updatedAt: row.updatedAt as Date,
    }
}

async function list() {
    const rows = await RepackingCapacity.findAll({ include: INCLUDE, order: [[sequelize.literal(`"RepackingCapacity"."presentationId" IS NOT NULL`), "ASC"], [sequelize.col("presentation.displayLabel"), "ASC"], ["id", "ASC"]] })
    return rows.map(dto)
}

async function get(id: number, transaction?: Transaction) {
    const row = await RepackingCapacity.findByPk(id, { include: INCLUDE, transaction })
    if (!row) throw new NotFoundError("RepackingCapacity", id)
    return dto(row)
}

// Plantilla activa en una línea activa, y presentación activa si se indica. Una presentación (o el valor
// general, presentationId null) tiene un único rendimiento: el índice único no cubre NULL, por eso se
// revisa aquí bajo el bloqueo de parámetros.
async function assertReferences(input: CreateRepackingCapacityInput, excludeId: number | null, transaction: Transaction) {
    const template = await LaborTemplate.findByPk(input.templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
    if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
    if (input.presentationId !== null) {
        const presentation = await Presentation.findOne({ where: { id: input.presentationId, isActive: true }, attributes: ["id"], transaction })
        if (!presentation) throw new AppError(422, "errors.repacking_presentation_unavailable")
    }
    const duplicate = await RepackingCapacity.findOne({
        where: { presentationId: input.presentationId, ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) }, attributes: ["id"], transaction,
    })
    if (duplicate) throw new AppError(409, "errors.repacking_capacity_exists")
}

async function create(input: CreateRepackingCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        await lockOperationSettings(transaction)
        await assertReferences(input, null, transaction)
        const row = await RepackingCapacity.create({ ...input, revision: 1, updatedByUserId: userId }, { transaction })
        return get(row.id as number, transaction)
    })
}

async function update(id: number, input: UpdateRepackingCapacityInput, userId: number) {
    return sequelize.transaction(async transaction => {
        await lockOperationSettings(transaction)
        const row = await RepackingCapacity.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
        if (!row) throw new NotFoundError("RepackingCapacity", id)
        if (row.revision !== input.expectedVersion) throw operationConflict()
        const { expectedVersion, ...fields } = input
        await assertReferences(fields, id, transaction)
        await row.update({ ...fields, revision: expectedVersion + 1, updatedByUserId: userId }, { transaction })
        return get(id, transaction)
    })
}

export const repackingCapacityService = { list, get: (id: number) => get(id), create, update }
