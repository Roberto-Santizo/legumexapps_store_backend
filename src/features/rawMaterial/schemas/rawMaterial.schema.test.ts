import { createRawMaterialSchema, updateRawMaterialSchema } from "./rawMaterial.schema"

const base = { code: "PIN-IMP", displayName: "PIÑA IMPORTADA", ingredientType: "fruit" as const, costPerUnit: 1 }

describe("origen de la materia prima", () => {
    // 2026-12-04: una PCI solo lleva su costo por libra (precio, flete y aduana se eliminaron).
    it("acepta una PCI y una de planta solo con su costo por libra", () => {
        expect(createRawMaterialSchema.safeParse({ ...base, origin: "imported" }).success).toBe(true)
        expect(createRawMaterialSchema.safeParse({ ...base, origin: "plant" }).success).toBe(true)
        expect(createRawMaterialSchema.safeParse(base).success).toBe(true)
    })

    it("descarta los componentes de importación si llegan y rechaza un origen desconocido", () => {
        expect(createRawMaterialSchema.parse({ ...base, origin: "imported", importCost: { purchasePerPound: 1, freightPerPound: 0, customsPerPound: 0 } })).not.toHaveProperty("importCost")
        expect(createRawMaterialSchema.safeParse({ ...base, origin: "other" }).success).toBe(false)
    })
})

// Precisión (decisión del dueño, 2026-11-30): el costo por libra y los componentes de un PCI guardan 12 decimales.
describe("precisión del costo", () => {
    it.each([0.12345, 0.00004, 0.226686851649])("acepta %p sin redondearlo", costPerUnit => {
        expect(createRawMaterialSchema.safeParse({ ...base, costPerUnit }).success).toBe(true)
        expect(updateRawMaterialSchema.safeParse({ ...base, costPerUnit }).success).toBe(true)
    })
    it("rechaza más de 12 decimales en el costo por libra", () => {
        expect(createRawMaterialSchema.safeParse({ ...base, costPerUnit: 0.2266868516494 }).success).toBe(false)
        expect(createRawMaterialSchema.safeParse({ ...base, origin: "imported", costPerUnit: 0.2266868516494 }).success).toBe(false)
    })
})
