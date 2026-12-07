import { fitsScale } from "../../../shared/schemas/decimalInput.schema"
import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"

export const createPresentationSchema = z.object({
    displayLabel: z.string().trim().min(1).max(40),
    netVolumeMl: z.number().positive().max(99999999999.999).multipleOf(0.001).refine(value => fitsScale(value, 3), { message: "errors.decimal_too_many_digits" }).nullable().optional(),
    // DECIMAL(10,2): 0.00004 g se guardaba 0.00 y bloqueaba o distorsionaba la cotización; ahora se rechaza.
    netWeightGrams: decimalInput({ scale: 2, max: 99_999_999.99, positive: true }),
})

export const presentationIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})


export const updatePresentationSchema = createPresentationSchema.partial().extend({
    netWeightGrams: createPresentationSchema.shape.netWeightGrams,
})

export const presentationQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
})

export type CreatePresentationInput = z.infer<typeof createPresentationSchema>
export type UpdatePresentationInput = z.infer<typeof updatePresentationSchema>
export type PresentationQuery = z.infer<typeof presentationQuerySchema>
