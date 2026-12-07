import { fitsScale } from "../../../shared/schemas/decimalInput.schema"
import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"


const destinationCountryEnum = z.enum(["GT", "US"])

export const createDestinationSchema = z.object({
    displayName: z.string().trim().min(1).max(120),
    // Monto fijo en USD por cotización: la columna guarda 4 decimales y hasta 999,999.9999; más se rechaza.
    baseCost: z.number().finite().nonnegative().max(999_999.9999).multipleOf(0.0001).refine(value => fitsScale(value, 4), { message: "errors.decimal_too_many_digits" }),
    country: destinationCountryEnum,
})

export const destinationIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const updateDestinationSchema = createDestinationSchema.partial()

export const destinationQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
    country: destinationCountryEnum.optional(),
})

export type CreateDestinationInput = z.infer<typeof createDestinationSchema>
export type UpdateDestinationInput = z.infer<typeof updateDestinationSchema>
export type DestinationQuery = z.infer<typeof destinationQuerySchema>
