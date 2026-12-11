import { INITIAL_MATERIAL_TYPES } from "./packagingImport.constant"

// Every packaging material keeps its type. Unit and intermediate materials have one type each (set by the
// system); pallet materials are chosen by the user. Fixed-consumption types carry their per-pallet rule.
export const PALLET_MATERIAL_TYPES = ["CAJA", "TARIMA", "ESQUINERO", "STRETCH", "OTRO"] as const
export const PACKAGING_MATERIAL_TYPES = ["INDIVIDUAL", "INTERMEDIO", ...PALLET_MATERIAL_TYPES] as const
export type PalletMaterialType = typeof PALLET_MATERIAL_TYPES[number]
export type PackagingMaterialType = typeof PACKAGING_MATERIAL_TYPES[number]

// The pallet kit covers these types for every pallet; nothing else may repeat them.
export const PALLET_KIT_TYPES = ["TARIMA", "ESQUINERO", "STRETCH"] as const
export type PalletKitType = typeof PALLET_KIT_TYPES[number]
export const isPalletKitType = (type: string | null | undefined): type is PalletKitType => PALLET_KIT_TYPES.includes(type as PalletKitType)

// Consumption that follows from the type alone (caja 1 por caja; tarima 1, esquinero 4, stretch 93.3 por pallet).
// OTRO has none: its quantity comes from the SKU formula or the association (2026-12-11).
export function typePalletConsumption(type: string | null | undefined): { quantityBasis: "per_box" | "per_pallet"; quantityValue: number } | null {
    if (!type || type === "OTRO" || !(PALLET_MATERIAL_TYPES as readonly string[]).includes(type)) return null
    const rule = INITIAL_MATERIAL_TYPES[type as Exclude<PalletMaterialType, "OTRO">]
    return { quantityBasis: rule.basis as "per_box" | "per_pallet", quantityValue: rule.quantity as number }
}
