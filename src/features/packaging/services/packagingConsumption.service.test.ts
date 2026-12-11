import { createPackagingSchema, updatePackagingSchema } from "../schemas/packaging.schema"
import { resolvePalletConsumptionRule } from "./packagingConsumption.service"

// El empaque no guarda consumo (2026-12-11): sin cantidad explícita ni asociación guardada, la regla sale del tipo
// (caja 1 por caja; tarima 1, esquinero 4, stretch 93.3 por pallet). OTRO (etiquetas) siempre la pide explícita.
const material = (materialType: string) => ({ code: "NO-SEMANTIC-CODE", materialType })

it.each([["CAJA", "per_box", 1], ["ESQUINERO", "per_pallet", 4], ["TARIMA", "per_pallet", 1], ["STRETCH", "per_pallet", 93.3]] as const)("%s without an explicit rule takes its type's consumption", (type, basis, quantity) => {
    expect(resolvePalletConsumptionRule(material(type))).toEqual({ quantityBasis: basis, quantityValue: quantity })
})
it("OTRO has no rule of its own: the association must bring it", () => {
    expect(() => resolvePalletConsumptionRule(material("OTRO"))).toThrow(expect.objectContaining({ key: "errors.packaging_consumption_missing", params: { code: "NO-SEMANTIC-CODE" } }))
    expect(resolvePalletConsumptionRule(material("OTRO"), { quantityBasis: "per_box", quantityValue: 2 })).toEqual({ quantityBasis: "per_box", quantityValue: 2 })
})
it("the packaging form no longer carries consumption: extra fields are dropped", () => {
    const input = { displayNameEn: "Material", classification: "specific", code: "LBL-1", displayName: "Label", packagingRole: "pallet", materialType: "OTRO", unitCost: 1, defaultQuantityBasis: "per_box", defaultQuantityValue: 2 }
    for (const schema of [createPackagingSchema, updatePackagingSchema]) {
        const parsed = schema.parse(input)
        expect(parsed).not.toHaveProperty("defaultQuantityBasis")
        expect(parsed).not.toHaveProperty("defaultQuantityValue")
    }
})
it("keeps a persisted association rule over the type's", () => {
    const existing = { quantityBasis: "per_pallet" as const, quantityValue: 7 }
    expect(resolvePalletConsumptionRule(material("ESQUINERO"), undefined, existing)).toEqual(existing)
    expect(existing.quantityValue).toBe(7)
})
it("an explicit rule takes precedence and a partial one cannot fall back to the type's", () => {
    expect(resolvePalletConsumptionRule(material("ESQUINERO"), { quantityBasis: "per_box", quantityValue: 1 })).toEqual({ quantityBasis: "per_box", quantityValue: 1 })
    expect(() => resolvePalletConsumptionRule(material("ESQUINERO"), { quantityBasis: "per_box" })).toThrow(expect.objectContaining({ key: "errors.pallet_consumption_invalid" }))
})
it("does not repair invalid persisted associations from the type", () => {
    expect(() => resolvePalletConsumptionRule(material("ESQUINERO"), undefined, { quantityBasis: undefined, quantityValue: 7 } as unknown as Parameters<typeof resolvePalletConsumptionRule>[2])).toThrow()
})
