import { fitsScale } from "../../../shared/schemas/decimalInput.schema"
import { z } from "zod"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"

const id = z.number().int().positive().max(2147483647)
const preciseCost = decimalInput({ scale: 6, max: 99999999.999999 })
// Source costs retain spreadsheet precision; quote amounts still round to 4 places.
const sourceCost = decimalInput({ scale: 12, max: 9999999999.9999 })
const name = z.string().trim().min(1).max(120)
const code = z.string().trim().min(1).max(60)

export const juiceIdParamSchema = z.object({ id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(id) })
export const juiceStatusSchema = z.strictObject({ isActive: z.boolean() })
export const juiceListQuerySchema = z.strictObject({ juiceId: z.coerce.number().pipe(id).optional() })

export const createJuiceRawMaterialSchema = z.strictObject({
    code,
    displayName: name,
    purchaseUnit: z.enum(["LIBRA", "LITRO", "GRAMO"]),
    yieldPoundsPerLiter: preciseCost.positive(),
    costPerUnit: sourceCost,
})
export const updateJuiceRawMaterialSchema = createJuiceRawMaterialSchema

export const createJuiceSchema = z.strictObject({
    code,
    displayName: name,
    clientId: id,
    image: z.string().nullable().optional(),
})
export const updateJuiceSchema = createJuiceSchema
export const createLinkedJuiceSchema = createJuiceSchema.extend({ subCategoryId: id })

export const createJuicePresentationSchema = z.strictObject({
    juiceId: id,
    displayLabel: name,
    mlPerBottle: z.number().positive().max(99999999999.999).multipleOf(0.001).refine(value => fitsScale(value, 3), { message: "errors.decimal_too_many_digits" }),
    bottlesPerCase: id,
    casesPerPallet: id,
    boxUnitCost: sourceCost,
    stickerUnitCost: sourceCost,
    stickerQuantityPerCase: preciseCost,
    secondStickerUnitCost: sourceCost,
    secondStickerQuantityPerCase: preciseCost,
    bottleUnitCost: sourceCost,
    capUnitCost: sourceCost,
})
export const updateJuicePresentationSchema = createJuicePresentationSchema.omit({ juiceId: true })

export const createJuiceMixSchema = z.strictObject({
    juiceId: id,
    rawMaterialId: id,
    percentage: z.number().positive().max(100).multipleOf(0.000001).refine(value => fitsScale(value, 6), { message: "errors.decimal_too_many_digits" }),
})
export const updateJuiceMixSchema = createJuiceMixSchema.pick({ percentage: true })

export const createJuiceSpiceMaterialSchema = z.strictObject({ code, displayName: name, costPerGram: sourceCost })
export const updateJuiceSpiceMaterialSchema = createJuiceSpiceMaterialSchema
export const createJuiceSpiceSchema = z.strictObject({ juiceId: id, ingredientId: id.optional(), spiceMaterialId: id.optional(), gramsPerLiter: preciseCost.positive() })
    .refine(value => Boolean(value.ingredientId) !== Boolean(value.spiceMaterialId), { path: ["ingredientId"], message: "Choose exactly one ingredient reference" })
export const updateJuiceSpiceSchema = z.strictObject({ ingredientId: id.optional(), gramsPerLiter: preciseCost.positive() })
export const linkJuiceProductSchema = z.strictObject({ subCategoryId: id })
