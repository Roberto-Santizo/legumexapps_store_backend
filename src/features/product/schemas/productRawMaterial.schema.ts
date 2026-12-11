import z from "zod"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"

// Recetas de productos definidos por CAJA y en LIBRAS (2026-12-10): ya no se captura el %, se deriva con el SKU.
// DECIMAL(14,6): más de 6 decimales se rechaza en lugar de redondearse en silencio.
export const poundsPerBoxInput = decimalInput({ scale: 6, max: 99_999, positive: true })

const productRawMaterialShape = {
    productId: z.number().int().positive(),
    rawMaterialId: z.number().int().positive(),
    poundsPerBox: poundsPerBoxInput,
    displayOrder: z.number().int().optional(),
}

export const createProductRawMaterialSchema = z.object(productRawMaterialShape)

export const productRawMaterialIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const updateProductRawMaterialSchema = z.object(productRawMaterialShape).partial()

export type CreateProductRawMaterialInput = z.infer<typeof createProductRawMaterialSchema>
export type UpdateProductRawMaterialInput = z.infer<typeof updateProductRawMaterialSchema>
