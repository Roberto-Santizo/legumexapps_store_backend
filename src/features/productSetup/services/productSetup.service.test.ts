jest.mock("../../../config/env", () => ({ env: { databaseUrl: "postgres://test:test@localhost:5432/test", nodeEnv: "test" } }))

import sequelize from "../../../database/connection"
import ProductVariant from "../../product/models/ProductVariant.model"
import { assertVariantQuotable, computeProductSetup } from "./productSetup.service"
import type { SetupInput, SetupRawMaterial, SetupVariant } from "./productSetup.service"

afterEach(() => jest.restoreAllMocks())
afterAll(async () => sequelize.close())

const plant: SetupRawMaterial = { id: 1, rawMaterialId: 10, code: "PCS-PIN", displayName: "Piña trozo congelada", poundsPerBox: null, percentage: 60, origin: "plant", isActive: true,
    transformation: { id: 5, revision: 3, sourceCode: "PIN-F", sourceName: "Piña fresca" } }
const imported: SetupRawMaterial = { id: 2, rawMaterialId: 11, code: "PCI-PIN", displayName: "Piña importada", poundsPerBox: null, percentage: 40, origin: "imported", isActive: true, transformation: null }

function variant(overrides: Partial<SetupVariant> = {}): SetupVariant {
    return { id: 1, skuCode: "SKU-1", presentation: { id: 3, displayLabel: "Bolsa 1 lb", netWeightGrams: 453.59 }, bagsPerBox: 10, defaultFulfillmentRoute: "warehouse",
        fulfillmentRoute: "warehouse", fulfillmentSource: "sku", packaging: { unit: 1, intermediate: 1, pallet: 0, usesPalletKit: true },
        repacking: { status: "ready", templateCode: "REEMP", templateName: "Reempaque", capacityLbPerHour: 1200, valueUsdPerPound: 0.01, isProvisional: true, general: true },
        ...overrides }
}

function input(overrides: Partial<SetupInput> = {}): SetupInput {
    return { productId: 1, displayName: "Bolsa Piña Mix", supplyRoute: "warehouse", setupStatus: "draft", isJuice: false,
        rawMaterials: [plant, imported], ingredientCount: 0, variants: [variant()], ...overrides }
}

const step = (setup: ReturnType<typeof computeProductSetup>, key: string) => setup.steps.find(row => row.key === key)!

test("a fresh draft points to the presentation step (it comes before the recipe) and is not complete", () => {
    const setup = computeProductSetup(input({ rawMaterials: [], variants: [] }))
    expect(setup.complete).toBe(false)
    expect(setup.currentStep).toBe("presentation")
    expect(setup.steps.map(row => row.key)).toEqual(["product", "presentation", "rawMaterials", "ingredients", "packaging", "repacking", "summary"])
    expect(step(setup, "rawMaterials").issues).toEqual([{ code: "no_raw_materials" }])
    expect(step(setup, "presentation").issues).toEqual([{ code: "no_sku" }])
    expect(step(setup, "packaging").status).toBe("pending")
    expect(step(setup, "repacking")).toMatchObject({ status: "pending", issues: [{ code: "no_sku" }] })
})

test("a warehouse mix PCS + PCI with packaging and repacking is complete; ingredients stay optional", () => {
    const setup = computeProductSetup(input())
    expect(setup.complete).toBe(true)
    expect(setup.currentStep).toBe("summary")
    expect(setup.hasImportedRawMaterial).toBe(true)
    expect(step(setup, "ingredients").status).toBe("optional")
    expect(step(setup, "repacking").status).toBe("done")
    expect(step(setup, "summary").status).toBe("pending")
})

test("a PCT product skips repacking and rejects imported raw materials", () => {
    const direct = variant({ defaultFulfillmentRoute: "direct", fulfillmentRoute: "direct", repacking: { status: "not_applicable" } })
    const ok = computeProductSetup(input({ supplyRoute: "direct", rawMaterials: [{ ...plant, percentage: 100 }], variants: [direct] }))
    expect(ok.complete).toBe(true)
    expect(step(ok, "repacking").status).toBe("not_applicable")
    const mixed = computeProductSetup(input({ supplyRoute: "direct", variants: [direct] }))
    expect(step(mixed, "rawMaterials").issues).toEqual([{ code: "imported_in_direct" }])
    expect(mixed.complete).toBe(false)
})

test("recipe must sum 100 % within the quote tolerance", () => {
    const setup = computeProductSetup(input({ rawMaterials: [{ ...plant, percentage: 60 }] }))
    expect(step(setup, "rawMaterials").issues).toEqual([{ code: "percentage_not_100", total: 60 }])
    expect(step(computeProductSetup(input({ rawMaterials: [{ ...plant, percentage: 99.6 }] })), "rawMaterials").status).toBe("done")
})

describe("receta por caja en libras", () => {
    // 10 unidades × 1 lb exacta = caja de 10 lb.
    const box = variant({ presentation: { id: 3, displayLabel: "Bolsa 1 lb", netWeightGrams: 453.59237 }, bagsPerBox: 10 })
    const pounds = (lb: number, row: SetupRawMaterial) => ({ ...row, poundsPerBox: lb, percentage: lb * 10 })

    test("cuadra cuando la suma de libras da el peso de la caja (mezcla orgánico y no orgánico se acepta)", () => {
        const setup = computeProductSetup(input({ rawMaterials: [pounds(6, plant), pounds(4, imported)], variants: [box] }))
        expect(step(setup, "rawMaterials")).toMatchObject({ status: "done", issues: [] })
    })

    test("dice cuántas libras suma y cuánto pesa la caja cuando no cuadra", () => {
        const setup = computeProductSetup(input({ rawMaterials: [pounds(6, plant), pounds(3.5, imported)], variants: [box] }))
        expect(step(setup, "rawMaterials").issues).toEqual([{ code: "pounds_not_box_weight", sku: "SKU-1", totalPounds: 9.5, boxPounds: 10 }])
    })

    test("acepta la misma tolerancia que la cotización (0.5 % del peso de la caja)", () => {
        const setup = computeProductSetup(input({ rawMaterials: [pounds(6, plant), pounds(3.96, imported)], variants: [box] }))
        expect(step(setup, "rawMaterials").status).toBe("done")
    })

    test("sin SKU pide primero la presentación", () => {
        const setup = computeProductSetup(input({ rawMaterials: [pounds(10, plant)], variants: [] }))
        expect(step(setup, "rawMaterials").issues).toEqual([{ code: "presentation_first" }])
    })
})

test("each SKU needs a bag and pallet material (intermediate packaging is optional); missing repacking names the SKU", () => {
    const bare = variant({ skuCode: "SKU-2", packaging: { unit: 0, intermediate: 0, pallet: 0, usesPalletKit: false }, repacking: { status: "missing", code: "repacking_capacity_missing" } })
    const setup = computeProductSetup(input({ variants: [bare] }))
    expect(step(setup, "packaging").issues.map(issue => issue.code)).toEqual(["missing_unit", "missing_pallet"])
    // Sin empaque intermedio, con bolsa y palet, el paso queda listo.
    const noIntermediate = computeProductSetup(input({ variants: [variant({ packaging: { unit: 1, intermediate: 0, pallet: 0, usesPalletKit: true } })] }))
    expect(step(noIntermediate, "packaging").status).toBe("done")
    expect(step(setup, "repacking").issues).toEqual([{ code: "repacking_capacity_missing", sku: "SKU-2" }])
    expect(setup.currentStep).toBe("packaging")
})

test("products created before the guided flow derive the route from their SKUs and count as finished", () => {
    const setup = computeProductSetup(input({ supplyRoute: null, setupStatus: null }))
    expect(setup.supplyRoute).toBe("warehouse")
    expect(step(setup, "summary").status).toBe("done")
})

test("drafts cannot be saved in a quote; legacy and complete products can", async () => {
    const find = jest.spyOn(ProductVariant, "findOne")
    find.mockResolvedValueOnce({ parentProduct: { setupStatus: "draft" } } as unknown as ProductVariant)
    await expect(assertVariantQuotable(1)).rejects.toMatchObject({ statusCode: 422, key: "errors.product_setup_draft" })
    find.mockResolvedValueOnce({ parentProduct: { setupStatus: null } } as unknown as ProductVariant)
    await expect(assertVariantQuotable(1)).resolves.toBeUndefined()
    find.mockResolvedValueOnce({ parentProduct: { setupStatus: "complete" } } as unknown as ProductVariant)
    await expect(assertVariantQuotable(1)).resolves.toBeUndefined()
})
