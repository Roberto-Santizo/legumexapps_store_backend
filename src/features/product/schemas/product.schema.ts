import {z} from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { costAmountSchema } from "../../../shared/schemas/decimalInput.schema"
import { FULFILLMENT_ROUTES } from "../constants/fulfillmentRoute.constant"


const imageInputSchema = z.string().nullable().optional()

const productTranslationInputSchema = z.object({
    displayName: z.string().trim().min(1).max(120).optional(),
})

export const createProductSchema = z.object({
    subCategoryId: z.number().int().positive(),
    // Requerido: cada Producto pertenece a exactamente un Cliente real (ver
    // features/client/ -- no confundir con salesperson/, la cuenta que cotiza).
    clientId: z.number().int().positive(),
    displayName: z.string().trim().min(1).max(120),
    isOrganic: z.boolean().optional(),
    // Ajuste USD por unidad: hasta 12 decimales (lo que guarda la columna); más se rechaza, no se redondea.
    additionalCostPerUnit: costAmountSchema.nullable().optional(),
    image: imageInputSchema,
    translations: z.object({ en: productTranslationInputSchema.optional() }).optional(),
    // Recorrido guiado: cómo se obtiene el producto (PCT o desde bodega). Si llega al crear, el producto
    // nace en borrador hasta completar el recorrido (POST /products/:id/setup/complete).
    supplyRoute: z.enum(FULFILLMENT_ROUTES).optional(),
})


export const updateProductSchema = createProductSchema.partial().extend({
    clientId: createProductSchema.shape.clientId,
})

export const productIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const productDetailsIdParamSchema = productIdParamSchema.refine(({ id }) => Number(id) > 0 && Number(id) <= 2147483647)

export const updateProductStatusSchema = z.object({
    isActive: z.boolean(),
})

export const productQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
})

export type CreateProductInput = z.infer<typeof createProductSchema>
export type UpdateProductInput = z.infer<typeof updateProductSchema>
export type ProductTranslationInput = z.infer<typeof productTranslationInputSchema>
export type ProductQuery = z.infer<typeof productQuerySchema>
