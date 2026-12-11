import z from "zod"

export const palletKitRulesSchema = z.strictObject({
    defaultPackagingId: z.number().int().positive(),
    overrides: z.array(z.strictObject({ clientId: z.number().int().positive(), packagingId: z.number().int().positive() })).max(1000),
}).refine(value => new Set(value.overrides.map(row => row.clientId)).size === value.overrides.length && value.overrides.every(row => row.packagingId !== value.defaultPackagingId))

// Cuánto lleva cada pallet: positivo, hasta 2 decimales (stretch 93.3 metros).
const quantityPerPallet = z.number().positive().max(99999999.99).refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001)

export const palletKitMaterialSchema = z.strictObject({
    packagingId: z.number().int().positive(),
    quantityPerPallet: quantityPerPallet.optional(),
})
export const palletKitQuantitySchema = z.strictObject({ quantityPerPallet })
export const palletKitPackagingIdParamSchema = z.object({
    packagingId: z.string().regex(/^\d+$/),
})
