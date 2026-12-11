import { z } from "zod"
import { createProductSchema } from "./product.schema"
import { createProductVariantSchema } from "./productVariant.schema"

export const duplicateProductSchema = z.object({
    displayName: createProductSchema.shape.displayName,
    clientId: createProductSchema.shape.clientId.optional(),
    subCategoryId: createProductSchema.shape.subCategoryId.optional(),
    // Un producto = un SKU (2026-12-10): la copia lleva a lo sumo el SKU del original, con código nuevo.
    variants: z.array(z.object({
        fromVariantId: z.number().int().positive(),
        skuCode: createProductVariantSchema.shape.skuCode,
    }).strict()).max(1),
}).strict()

export const duplicateProductVariantSchema = z.object({
    skuCode: createProductVariantSchema.shape.skuCode,
    presentationId: createProductVariantSchema.shape.presentationId.optional(),
}).strict()

export type DuplicateProductInput = z.infer<typeof duplicateProductSchema>
export type DuplicateProductVariantInput = z.infer<typeof duplicateProductVariantSchema>
