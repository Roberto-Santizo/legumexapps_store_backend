import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { costAmountSchema, decimalInput } from "../../../shared/schemas/decimalInput.schema"

// Catálogo de materias primas de origen (tal como se compran). El código es fijo: se captura al
// crear y nunca se edita, porque es la llave con la que se seleccionan en cada transformación.
const displayName = z.string().trim().min(1).max(120)
const costPerPound = costAmountSchema
// Recuperación (rendimiento) de la fruta: % de libras de producto por libra que entra.
const yieldPercentage = decimalInput({ scale: 4, max: 100, positive: true })
// Tipo de materia prima: se define aquí una vez y lo heredan sus materias primas procesadas.
const ingredientType = z.enum(["fruit", "vegetable", "pulp", "other"])

export const createUnprocessedRawMaterialSchema = z.strictObject({
    code: z.string().trim().min(1).max(60),
    displayName,
    costPerPound,
    yieldPercentage,
    ingredientType,
})

// expectedUpdatedAt = updatedAt leído al abrir el formulario: si otra persona guardó antes, 409.
export const updateUnprocessedRawMaterialSchema = z.strictObject({
    displayName,
    costPerPound,
    yieldPercentage,
    ingredientType,
    expectedUpdatedAt: z.iso.datetime(),
})

export const unprocessedRawMaterialIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const unprocessedRawMaterialQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().max(120).optional(),
})

export type CreateUnprocessedRawMaterialInput = z.infer<typeof createUnprocessedRawMaterialSchema>
export type UpdateUnprocessedRawMaterialInput = z.infer<typeof updateUnprocessedRawMaterialSchema>
export type UnprocessedRawMaterialQuery = z.infer<typeof unprocessedRawMaterialQuerySchema>
