import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { PACKAGING_MATERIAL_TYPES } from "../constants/packagingMaterialType.constant"
import { packagingUnitCostSchema, packagingVolumePricingFields, validatePackagingVolumePricing } from "./packagingVolumePricing.schema"

const packagingRoleEnum = z.enum(["unit", "intermediate", "pallet"])

const packagingFields = z.object({
    code: z.string().trim().min(1).max(60).optional(),
    displayName: z.string().trim().min(1).max(80),
    displayNameEn: z.string().trim().max(80).nullable().optional(),
    packagingRole: packagingRoleEnum,
    classification: z.enum(["specific", "generic"]),
    // Chosen for pallet materials; unit and intermediate ones get theirs from the level (packaging.service.ts).
    materialType: z.enum(PACKAGING_MATERIAL_TYPES).optional(),
    unitCost: packagingUnitCostSchema,
    ...packagingVolumePricingFields,
})

export const packagingIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

// Specific materials carry the code the client's packaging already has; generic ones get one from the system.
function validateCode(value: { classification?: string; code?: string }, ctx: z.RefinementCtx) {
    if (value.classification === "generic" && value.code) ctx.addIssue({ code: "custom", path: ["code"], message: "errors.packaging_generic_code_forbidden" })
    if (value.classification === "specific" && !value.code) ctx.addIssue({ code: "custom", path: ["code"], message: "errors.packaging_code_required" })
}
// El empaque solo guarda sus datos principales. Cuánto se consume lo dice la fórmula del SKU (o la asociación);
// la cantidad por pallet de tarima, esquinero y stretch se administra en el Kit de paletizado (2026-12-11).
const validatePackaging = (value: Parameters<typeof validateCode>[0] & Parameters<typeof validatePackagingVolumePricing>[0], ctx: z.RefinementCtx) => {
    validateCode(value, ctx)
    validatePackagingVolumePricing(value, ctx)
}

export const importLegacyPackagingSchema = packagingFields.superRefine(validatePackaging)

export const createPackagingSchema = packagingFields.extend({ displayNameEn: z.string().trim().min(1).max(80) }).superRefine(validatePackaging)
export const updatePackagingSchema = packagingFields.partial().extend({
    classification: packagingFields.shape.classification.optional(),
    isActive: z.boolean().optional(),
    packagingRole: packagingFields.shape.packagingRole,
    unitCost: packagingFields.shape.unitCost,
}).superRefine(validatePackagingVolumePricing)

export const packagingQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().optional(),
    classification: z.enum(["specific", "generic"]).optional(),
    packagingRole: packagingRoleEnum.optional(),
    status: z.enum(["active", "inactive", "all"]).default("active"),
})

export type PackagingImportInput = z.infer<typeof importLegacyPackagingSchema>
export type CreatePackagingInput = z.infer<typeof createPackagingSchema>
export type UpdatePackagingInput = z.infer<typeof updatePackagingSchema>
export type PackagingQuery = z.infer<typeof packagingQuerySchema>
