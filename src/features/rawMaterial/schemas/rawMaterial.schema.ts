import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { RAW_MATERIAL_ORIGINS } from "../constants/rawMaterialOrigin.constant"
import { costAmountSchema } from "../../../shared/schemas/decimalInput.schema"

const rawMaterialTranslationInputSchema = z.object({
    displayName: z.string().trim().min(1).max(120).optional(),
})

// costUnitId no es parte del input: la libra se fija en el servidor. costPerUnit (costo por libra) es obligatorio,
// también en una MP importada (PCI): por ahora es su único costo (2026-12-04).
const rawMaterialShape = {
    code: z.string().trim().min(1).max(60),
    displayName: z.string().trim().min(1).max(120),
    ingredientType: z.enum(["fruit", "vegetable", "pulp", "other"]),
    costPerUnit: costAmountSchema,
    // Sin origen = procesada en planta (el comportamiento de siempre).
    origin: z.enum(RAW_MATERIAL_ORIGINS).optional(),
    translations: z.object({ en: rawMaterialTranslationInputSchema.optional() }).optional(),
}

const createRawMaterialObject = z.object(rawMaterialShape)
// Campos sueltos que reutiliza Transformación al crear su materia prima procesada.
export const rawMaterialFieldSchemas = createRawMaterialObject.shape
export const createRawMaterialSchema = createRawMaterialObject

export const rawMaterialIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const updateRawMaterialSchema = createRawMaterialObject.partial().extend({
    code: createRawMaterialObject.shape.code,
    costPerUnit: createRawMaterialObject.shape.costPerUnit,
})

export const rawMaterialQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
})

export type CreateRawMaterialInput = z.infer<typeof createRawMaterialSchema>
export type UpdateRawMaterialInput = z.infer<typeof updateRawMaterialSchema>
export type RawMaterialTranslationInput = z.infer<typeof rawMaterialTranslationInputSchema>
export type RawMaterialQuery = z.infer<typeof rawMaterialQuerySchema>
