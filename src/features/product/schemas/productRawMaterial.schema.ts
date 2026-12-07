import z from "zod"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"

const productRawMaterialShape = {
    productId: z.number().int().positive(),
    rawMaterialId: z.number().int().positive(),
    // DECIMAL(5,2): 0.12345 % se guardaba 0.12 % (USD 3.45 menos cada 1,000 lb a USD 100/lb); ahora se rechaza.
    percentage: decimalInput({ scale: 2, max: 100, positive: true }),
    displayOrder: z.number().int().optional(),
}

export const createProductRawMaterialSchema = z.object(productRawMaterialShape)

export const productRawMaterialIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const updateProductRawMaterialSchema = z.object(productRawMaterialShape).partial()

export type CreateProductRawMaterialInput = z.infer<typeof createProductRawMaterialSchema>
export type UpdateProductRawMaterialInput = z.infer<typeof updateProductRawMaterialSchema>
