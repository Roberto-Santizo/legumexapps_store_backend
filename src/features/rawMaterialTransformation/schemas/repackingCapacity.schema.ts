import z from "zod"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"

// Rendimiento de reempaque: plantilla + presentación (null = general) -> lb/h. Mismo tope que los
// rendimientos por línea. isProvisional = valor de prueba, todavía no es dato real de planta.
const capacityFields = {
    templateId: z.number().int().positive(),
    presentationId: z.number().int().positive().nullable(),
    capacityLbPerHour: decimalInput({ scale: 4, max: 1_000_000_000, positive: true }),
    isProvisional: z.boolean(),
    isActive: z.boolean(),
}

export const createRepackingCapacitySchema = z.strictObject(capacityFields)
export const updateRepackingCapacitySchema = z.strictObject({ ...capacityFields, expectedVersion: z.number().int().positive() })

export type CreateRepackingCapacityInput = z.infer<typeof createRepackingCapacitySchema>
export type UpdateRepackingCapacityInput = z.infer<typeof updateRepackingCapacitySchema>
