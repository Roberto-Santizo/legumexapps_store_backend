import { AppError } from "../../../shared/errors/AppError"
import { typePalletConsumption } from "../constants/packagingMaterialType.constant"

export type PalletConsumptionRule = { quantityBasis: "per_box" | "per_pallet"; quantityValue: number }
type CatalogRule = { code?: string; materialType?: string | null }

// Explicit overrides, persisted association, then the rule of the material type (OTRO has none). Never infer from labels.
export function resolvePalletConsumptionRule(packaging: CatalogRule, explicit?: { quantityBasis?: string; quantityValue?: number | null }, existing?: PalletConsumptionRule): PalletConsumptionRule {
    const hasExplicit = explicit?.quantityBasis != null || explicit?.quantityValue != null
    const byType = typePalletConsumption(packaging.materialType)
    const basis = hasExplicit ? explicit?.quantityBasis : existing ? existing.quantityBasis : byType?.quantityBasis
    const value = hasExplicit ? explicit?.quantityValue : existing ? existing.quantityValue : byType?.quantityValue
    if ((basis !== "per_box" && basis !== "per_pallet") || value == null || !(Number(value) > 0) || !Number.isFinite(Number(value)) || Number(value) > 99999999.99 || Math.abs(Number(value) * 100 - Math.round(Number(value) * 100)) > 0.000001) {
        throw new AppError(422, hasExplicit ? "errors.pallet_consumption_invalid" : "errors.packaging_consumption_missing", { code: packaging.code })
    }
    return { quantityBasis: basis, quantityValue: Number(value) }
}
