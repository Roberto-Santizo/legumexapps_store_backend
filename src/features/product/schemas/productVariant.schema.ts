import z from "zod"
import { DELIVERY_TERMS } from "../constants/deliveryTerm.constant"
import { FULFILLMENT_ROUTES } from "../constants/fulfillmentRoute.constant"

export const createProductVariantSchema = z.object({
    skuCode: z.string().trim().min(1).max(60),
    productId: z.number().int().positive(),
    // Requerido: cada SKU es un producto en UNA presentación, inmutable una vez creada
    // (productVariant.service.ts::assertPresentationNotChanged).
    presentationId: z.number().int().positive(),
    boxesPerPallet: z.number().int().positive(),
    bagsPerBox: z.number().int().positive(),
    unitsPerIntermediatePackage: z.number().int().positive().optional(),
    usesPalletKit: z.boolean().optional(),
    // Forma de surtido por defecto; sin valor = direct (PCT) al crear y la actual al editar.
    defaultDeliveryTerm: z.enum(DELIVERY_TERMS).optional(),
    defaultFulfillmentRoute: z.enum(FULFILLMENT_ROUTES).optional(),
})

export const productVariantIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const updateProductVariantSchema = createProductVariantSchema.partial().extend({
    skuCode: createProductVariantSchema.shape.skuCode,
    boxesPerPallet: createProductVariantSchema.shape.boxesPerPallet,
    bagsPerBox: createProductVariantSchema.shape.bagsPerBox,
    presentationId: createProductVariantSchema.shape.presentationId,
})

export type CreateProductVariantInput = z.infer<typeof createProductVariantSchema>
export type UpdateProductVariantInput = z.infer<typeof updateProductVariantSchema>
