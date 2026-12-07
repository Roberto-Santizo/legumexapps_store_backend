import { col, fn, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import { AppError } from "../../../shared/errors/AppError"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { PRODUCT_STATES } from "../schemas/transformationOperation.schema"

export type ProductState = typeof PRODUCT_STATES[number]
export interface LineCapacityValue { id: number; revision: number; inputState: ProductState; capacityLbPerHour: number; isActive: boolean }
export type LineCapacityMap = Map<string, LineCapacityValue>

export const capacityKey = (templateId: number, stage: string) => `${templateId}:${stage}`
function capacityValue(row: TransformationLineCapacity): LineCapacityValue {
    return { id: row.id as number, revision: row.revision, inputState: row.inputState as ProductState, capacityLbPerHour: Number(row.capacityLbPerHour), isActive: row.isActive }
}

// Rendimientos de una materia prima de origen (por su código, fijo y único), por plantilla+etapa.
export async function capacitiesForSource(sourceCode: string, transaction?: Transaction): Promise<LineCapacityMap> {
    const source = await UnprocessedRawMaterial.findOne({ where: sqlWhere(fn("lower", col("code")), sourceCode.trim().toLowerCase()), attributes: ["id"], transaction })
    const map: LineCapacityMap = new Map()
    if (!source) return map
    const rows = await TransformationLineCapacity.findAll({ where: { unprocessedRawMaterialId: source.id }, transaction })
    for (const row of rows) map.set(capacityKey(row.templateId, row.stage), capacityValue(row))
    return map
}

// Rendimiento vigente obligatorio: si falta o está inactivo no se inventa ninguno.
export function requireCapacity(map: LineCapacityMap, templateId: number, stage: string, labels: { template: string; source: string }): LineCapacityValue {
    const capacity = map.get(capacityKey(templateId, stage))
    if (!capacity?.isActive) throw new AppError(422, "errors.transformation_line_capacity_missing", { template: labels.template, source: labels.source, stage })
    return capacity
}
