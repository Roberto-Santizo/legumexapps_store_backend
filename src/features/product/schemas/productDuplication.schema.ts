import { z } from "zod"
import { createProductSchema } from "./product.schema"
import { createProductVariantSchema } from "./productVariant.schema"

export const duplicateProductSchema = z.object({
    displayName: createProductSchema.shape.displayName,
    clientId: createProductSchema.shape.clientId.optional(),
    subCategoryId: createProductSchema.shape.subCategoryId.optional(),
    variants: z.array(z.object({
        fromVariantId: z.number().int().positive(),
        skuCode: createProductVariantSchema.shape.skuCode,
    }).strict()),
}).strict()

export const duplicateProductVariantSchema = z.object({
    skuCode: createProductVariantSchema.shape.skuCode,
    presentationId: createProductVariantSchema.shape.presentationId.optional(),
}).strict()

export type DuplicateProductInput = z.infer<typeof duplicateProductSchema>
export type DuplicateProductVariantInput = z.infer<typeof duplicateProductVariantSchema>
