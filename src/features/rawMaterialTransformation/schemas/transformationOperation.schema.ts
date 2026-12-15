import { fitsScale } from "../../../shared/schemas/decimalInput.schema"
import z from "zod"
import { businessDateSchema } from "../../../shared/schemas/businessDate.schema"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"
import { MAX_GTQ_PER_USD, MAX_GTQ_PER_USD_DECIMALS, MIN_GTQ_PER_USD } from "../constants/exchangeRate.constant"

// freezing = túnel de congelado: su plantilla trae las lb/h del túnel y su energía (kW × tarifa).
export const OPERATION_STAGES = ["reception", "washing", "trimming", "processing", "freezing"] as const
export const PRODUCT_STATES = ["raw_material", "washed", "trimmed", "frozen", "semi_processed"] as const
const positive = z.number().finite().positive().max(1_000_000_000)
// lb/h guardadas en DECIMAL(16,4): más decimales se rechazan (antes 0.12345 se guardaba 0.1235).
const capacityLbPerHour = decimalInput({ scale: 4, max: 1_000_000_000, positive: true })
const conversion = z.number().finite().gt(0).lte(100)
const code = z.string().trim().min(1).max(60)
const name = z.string().trim().min(1).max(120)
export const operationConfigurationQuerySchema = paginationQuerySchema.extend({ search: z.string().trim().max(120).optional() })
export const operationOptionsQuerySchema = z.strictObject({ sourceCode: code.optional(), targetCode: code.optional() })
    .refine(value => Boolean(value.sourceCode) === Boolean(value.targetCode))
export type OperationOptionsQuery = z.infer<typeof operationOptionsQuerySchema>
// Salidas disponibles de un origen (selector de producto de salida en la transformación).
export const operationOutputsQuerySchema = z.strictObject({ sourceCode: code })
// % Conversión de cada etapa. Si A se mide en materia prima, la conversión es el rendimiento de la
// transformación (no se guarda en la configuración); si A ya está en el estado de salida, es 100 %.
// Solo los estados intermedios (lavado, recortado…) guardan un % propio.
export function conversionFollowsYield(inputState: typeof PRODUCT_STATES[number]) {
    return inputState === "raw_material"
}
export function conversionIsDerived(inputState: typeof PRODUCT_STATES[number], targetState: typeof PRODUCT_STATES[number]) {
    return conversionFollowsYield(inputState) || inputState === targetState
}
// Etapa de una configuración: qué línea (plantilla) procesa ese producto en esa etapa. Las lb/h y el
// estado en que se miden NO se guardan aquí: salen del catálogo único "Rendimientos por línea"
// (plantilla + materia prima de origen + etapa). Solo el % de conversión de un estado intermedio es
// propio de la configuración (depende del producto de salida), y se exige según el catálogo al guardar.
const operationStageSchema = z.strictObject({
    stage: z.enum(OPERATION_STAGES), templateId: z.number().int().positive(), conversionPercentage: conversion.optional(),
})
// Lectura de filas ya guardadas: descarta campos de versiones anteriores (lb/h y estado escritos a mano).
export const storedOperationStageSchema = z.object({
    stage: z.enum(OPERATION_STAGES), templateId: z.number().int().positive(), conversionPercentage: conversion.optional(),
})
const uniqueStages = <T extends { stage: string }>(rows: T[]) => new Set(rows.map(row => row.stage)).size === rows.length
export const operationConfigurationSchema = z.strictObject({
    displayName: name, sourceCode: code, sourceName: name, targetCode: code, targetName: name,
    targetState: z.enum(PRODUCT_STATES), isActive: z.boolean(), expectedVersion: z.number().int().nonnegative(),
    stages: z.array(operationStageSchema).min(1).max(OPERATION_STAGES.length).refine(uniqueStages),
}).refine(value => value.sourceCode.toLowerCase() !== value.targetCode.toLowerCase(), { path: ["targetCode"] })
// Rendimiento por línea: lb/h que saca una plantilla (la línea) de un SKU, en libras de ese SKU, como el
// archivo de rendimientos de planta. Fuente única de las lb/h de rutas y reempaque.
export const SKU_CODE_MAX = 60
export const skuCodeSchema = z.string().trim().min(1).max(SKU_CODE_MAX).transform(value => value.toUpperCase())
export const lineCapacityQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().max(120).optional(), skuCode: z.string().trim().max(SKU_CODE_MAX).optional(),
})
export const createLineCapacitySchema = z.strictObject({
    templateId: z.number().int().positive(), skuCode: skuCodeSchema, capacityLbPerHour, isPrimary: z.boolean(), isActive: z.boolean(),
})
export const updateLineCapacitySchema = z.strictObject({
    capacityLbPerHour, isPrimary: z.boolean(), isActive: z.boolean(), expectedVersion: z.number().int().positive(),
})
export type LineCapacityQuery = z.infer<typeof lineCapacityQuerySchema>
export type CreateLineCapacityInput = z.infer<typeof createLineCapacitySchema>
export type UpdateLineCapacityInput = z.infer<typeof updateLineCapacitySchema>
// Rango y decimales en constants/exchangeRate.constant.ts. confirmLargeChange: el usuario ya confirmó un
// cambio mayor al umbral contra la tasa vigente (el servidor lo vuelve a comprobar).
export const operationRateSchema = z.strictObject({
    gtqPerUsd: z.number().finite().min(MIN_GTQ_PER_USD).max(MAX_GTQ_PER_USD).multipleOf(10 ** -MAX_GTQ_PER_USD_DECIMALS).refine(value => fitsScale(value, MAX_GTQ_PER_USD_DECIMALS), { message: "errors.decimal_too_many_digits" }),
    rateDate: businessDateSchema, source: z.string().trim().min(1).max(160),
    expectedVersion: z.number().int().nonnegative(),
    confirmLargeChange: z.boolean().optional(),
})
export const operationOverrideSchema = z.strictObject({
    stage: z.enum(OPERATION_STAGES), templateRevision: z.number().int().positive(),
    capacityLbPerHour, conversionPercentage: conversion.optional(),
    configurationId: z.number().int().positive().optional(),
    configurationRevision: z.number().int().positive().optional(),
    templateId: z.number().int().positive().optional(),
}).refine(row => [row.configurationId, row.configurationRevision, row.templateId].every(value => value === undefined)
    || [row.configurationId, row.configurationRevision, row.templateId].every(value => value !== undefined))
const MAX_OPERATION_LINES = 20
const uniqueLines = (rows: z.infer<typeof operationOverrideSchema>[]) => {
    const references = rows.map(row => row.configurationId == null ? row.stage : `${row.configurationId}:${row.stage}`)
    return new Set(references).size === rows.length
        && (rows.every(row => row.configurationId == null) || rows.every(row => row.configurationId != null))
}
export const transformationOperationSchema = z.strictObject({
    mode: z.enum(["current", "saved"]), configurationId: z.number().int().positive(),
    configurationRevision: z.number().int().positive(), rateRevision: z.number().int().positive(),
    sourceCode: code, targetCode: code, savedTransformationId: z.number().int().positive().optional(),
    stages: z.array(operationOverrideSchema).min(1).max(MAX_OPERATION_LINES).refine(uniqueLines),
}).superRefine((value, ctx) => {
    if ((value.mode === "saved") !== (value.savedTransformationId !== undefined)) {
        ctx.addIssue({ code: "custom", path: ["savedTransformationId"], message: "errors.transformation_operation_invalid" })
    }
})
export type OperationConfigurationInput = z.infer<typeof operationConfigurationSchema>
export type OperationStage = z.infer<typeof operationStageSchema>
export type OperationRateInput = z.infer<typeof operationRateSchema>
export type TransformationOperationInput = z.infer<typeof transformationOperationSchema>
export interface OperationSnapshot {
    formulaVersion: 1
    configuration: { id: number; revision: number; displayName: string; sourceCode: string; targetCode: string; targetState: typeof PRODUCT_STATES[number] }
    rate: { revision: number; gtqPerUsd: string; rateDate: string; source: string }
    stages: (Omit<OperationStage, "conversionPercentage"> & {
        conversionPercentage: number
        // Del catálogo de rendimientos por línea (capacityId/Revision faltan en snapshots anteriores).
        inputState: typeof PRODUCT_STATES[number]; capacityLbPerHour: number
        capacityId?: number; capacityRevision?: number
        templateRevision: number; templateCode: string; templateName: string; lineName: string; shift: string
        hourlyCostGtq: string; baseCapacityLbPerHour: number; baseConversionPercentage: number
        equivalentLbPerHour: number; costGtqPerPound: number; costUsdPerProcessedPound: number
        selectionKey?: string; configurationId?: number; configurationRevision?: number; configurationName?: string
        // Energía de la plantilla (túnel); falta en snapshots anteriores o plantillas sin energía = 0.
        energy?: OperationStageEnergy
        energyCostGtqPerPound?: number; energyCostUsdPerProcessedPound?: number
        // Depreciación del equipo de la plantilla; falta en snapshots anteriores o sin depreciación = 0.
        depreciation?: OperationStageDepreciation
        depreciationCostGtqPerPound?: number; depreciationCostUsdPerProcessedPound?: number
    })[]
}
export interface OperationStageEnergy { powerKw: number; energyRateGtqPerKwh: string; hourlyCostGtq: string }
export interface OperationStageDepreciation {
    category: string; assetCostGtq: string; residualValueGtq: string; annualRatePercent: string; hoursPerYear: string
    annualCostGtq: string; hourlyCostGtq: string
}
