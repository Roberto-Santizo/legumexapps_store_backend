import { createDestinationSchema } from "./destination.schema"
import { createProductSchema } from "../../product/schemas/product.schema"

// Montos que antes la base redondeaba en silencio (decisión del dueño, 2026-11-30).
test("destination transport cost: four decimals and the column maximum, more is rejected", () => {
    const base = { displayName: "Vaughan", country: "US" as const }
    expect(createDestinationSchema.safeParse({ ...base, baseCost: 1590.1399 }).success).toBe(true)
    expect(createDestinationSchema.safeParse({ ...base, baseCost: 1590.13987 }).success).toBe(false)
    expect(createDestinationSchema.safeParse({ ...base, baseCost: 1_000_000 }).success).toBe(false)
})

test("product per-unit adjustment keeps up to 12 decimals", () => {
    const base = { subCategoryId: 1, clientId: 1, displayName: "Synthetic" }
    expect(createProductSchema.safeParse({ ...base, additionalCostPerUnit: 0.00004 }).success).toBe(true)
    expect(createProductSchema.safeParse({ ...base, additionalCostPerUnit: 0.0000000000001 }).success).toBe(false)
})
