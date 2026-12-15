import type { Transaction } from "sequelize"
import { AppError } from "../../../shared/errors/AppError"
import LineSkuCapacity from "../models/LineSkuCapacity.model"
import { PRODUCT_STATES } from "../schemas/transformationOperation.schema"

export type ProductState = typeof PRODUCT_STATES[number]
// inputState: el rendimiento de planta se mide en libras del SKU que sale, así que el estado es siempre el
// de salida de la ruta (conversión 100 %). Se conserva en el valor para no cambiar el snapshot ni la fórmula.
export interface LineCapacityValue { id: number; revision: number; inputState: ProductState; capacityLbPerHour: number; isActive: boolean }
export type LineCapacityMap = Map<string, LineCapacityValue>

// Los códigos de SKU se guardan y se comparan en mayúsculas y sin espacios a los lados.
export const normalizeSkuCode = (code: string) => code.trim().toUpperCase()

// La etapa ya no forma parte de la llave: una plantilla tiene un solo rendimiento por SKU.
export const capacityKey = (templateId: number, _stage?: string) => String(templateId)

// Rendimientos de un SKU (el de salida de una ruta) por plantilla.
export async function capacitiesForSku(skuCode: string, targetState: ProductState, transaction?: Transaction): Promise<LineCapacityMap> {
    const rows = await LineSkuCapacity.findAll({ where: { skuCode: normalizeSkuCode(skuCode) }, transaction })
    const map: LineCapacityMap = new Map()
    for (const row of rows) {
        map.set(capacityKey(row.templateId), {
            id: row.id as number, revision: row.revision, inputState: targetState, capacityLbPerHour: Number(row.capacityLbPerHour), isActive: row.isActive,
        })
    }
    return map
}

// Rendimiento vigente obligatorio: si falta o está inactivo no se inventa ninguno.
export function requireCapacity(map: LineCapacityMap, templateId: number, stage: string, labels: { template: string; sku: string }): LineCapacityValue {
    const capacity = map.get(capacityKey(templateId))
    if (!capacity?.isActive) throw new AppError(422, "errors.transformation_line_capacity_missing", { template: labels.template, sku: labels.sku, stage })
    return capacity
}
