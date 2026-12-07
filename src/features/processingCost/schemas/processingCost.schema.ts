import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { costAmountSchema } from "../../../shared/schemas/decimalInput.schema"

const processingCostCalculationTypeEnum = z.enum(["per_weight", "percentage", "per_pallet"])
// GTQ para costos por libra o pallet: la hoja técnica los da en quetzales y la cotización
// los convierte con la tasa compartida GTQ por USD. Los porcentajes no tienen moneda.
const processingCostCurrencyEnum = z.enum(["USD", "GTQ"])

// "Tipo de Recurso" de la hoja técnica: Costo Fabricación (CF-xxx), Costo de Ventas (CV-xxx) u otro
// (p. ej. Contingencia en %). Sin tipo en la petición: por libra = fabricación, porcentaje = otro.
const processingCostTypeEnum = z.enum(["manufacturing", "distribution", "sales", "other"])

const MAX_PERCENTAGE_VALUE = 100

// Vacío = sin código. Se guarda en mayúsculas, como en la hoja técnica (CF-001).
const codeSchema = z.string().trim().toUpperCase().max(20)
    .regex(/^([A-Z0-9][A-Z0-9-]*)?$/, "Usa solo letras, números y guiones (p. ej. CF-001)")
    .transform(value => value || null)
    .nullable()

const processingCostTranslationInputSchema = z.object({
    displayName: z.string().trim().min(1).max(120).optional(),
})

const processingCostShape = {
    displayName: z.string().trim().min(1).max(120),
    // Hasta 12 decimales (lo que guarda la columna); más se rechaza en vez de redondearse en silencio.
    value: costAmountSchema,
    calculationType: processingCostCalculationTypeEnum,
    currency: processingCostCurrencyEnum.optional(),
    code: codeSchema.optional(),
    costType: processingCostTypeEnum.optional(),
    reason: z.string().trim().max(500).optional(),
    translations: z.object({ en: processingCostTranslationInputSchema.optional() }).optional(),
}

function refinePercentageBound(data: { value: number; calculationType: string }): boolean {
    return data.calculationType !== "percentage" || data.value <= MAX_PERCENTAGE_VALUE
}

function refineCurrency(data: { calculationType: string; currency?: string }): boolean {
    return data.currency !== "GTQ" || data.calculationType !== "percentage"
}

function refinePalletValue(data: { calculationType: string; value: number }): boolean {
    return data.calculationType !== "per_pallet" || data.value > 0
}

const currencyIssue = { message: "Solo los costos por libra o pallet pueden capturarse en quetzales", path: ["currency"] }

const createProcessingCostObject = z.object(processingCostShape)

export const createProcessingCostSchema = createProcessingCostObject.refine(refinePercentageBound, {
    message: `El valor de un costo tipo "Porcentaje" no puede superar ${MAX_PERCENTAGE_VALUE}`,
    path: ["value"],
}).refine(refineCurrency, currencyIssue).refine(refinePalletValue, { message: "El costo por pallet debe ser mayor que cero", path: ["value"] })

export const processingCostIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

const updateProcessingCostObject = createProcessingCostObject.partial().extend({
    isActive: z.boolean().optional(),
    value: createProcessingCostObject.shape.value,
    calculationType: createProcessingCostObject.shape.calculationType,
})

export const updateProcessingCostSchema = updateProcessingCostObject.refine(refinePercentageBound, {
    message: `El valor de un costo tipo "Porcentaje" no puede superar ${MAX_PERCENTAGE_VALUE}`,
    path: ["value"],
}).refine(refineCurrency, currencyIssue).refine(refinePalletValue, { message: "El costo por pallet debe ser mayor que cero", path: ["value"] })

export const processingCostQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
    includeInactive: z.enum(["true", "false"]).transform(value => value === "true").optional(),
})

export const processingCostStatusSchema = z.object({ isActive: z.boolean(), reason: processingCostShape.reason }).strict()
export const processingCostDeleteSchema = z.object({ reason: processingCostShape.reason }).optional()

export type CreateProcessingCostInput = z.infer<typeof createProcessingCostSchema>
export type UpdateProcessingCostInput = z.infer<typeof updateProcessingCostSchema>
export type ProcessingCostTranslationInput = z.infer<typeof processingCostTranslationInputSchema>
export type ProcessingCostQuery = z.infer<typeof processingCostQuerySchema>
