import "reflect-metadata"

jest.mock("../../rawMaterialTransformation/models/RepackingCapacity.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("../../rawMaterialTransformation/models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../../rawMaterialTransformation/models/LaborTemplate.model", () => ({ __esModule: true, default: {} }))
jest.mock("../../rawMaterialTransformation/models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))

import RepackingCapacity from "../../rawMaterialTransformation/models/RepackingCapacity.model"
import TransformationExchangeRate from "../../rawMaterialTransformation/models/TransformationExchangeRate.model"
import { buildFulfillmentCost, buildRepackingLine, resolveFulfillment } from "./fulfillmentCost"

const mockCapacity = RepackingCapacity.findOne as unknown as jest.Mock
const mockRate = TransformationExchangeRate.findByPk as unknown as jest.Mock

// Plantilla Reempaque de prueba: Q150/h de mano de obra + Q50/h de energía = Q200/h; 1,000 lb/h; Q7.70 por USD.
const template = { id: 7, code: "REEMPAQUE", displayName: "Plantilla Reempaque", revision: 2, isActive: true, line: { isActive: true },
    hourlyCostGtq: "150", energyPowerKw: "50", energyRateGtqPerKwh: "1" }
const capacity = (overrides: Record<string, unknown> = {}) => ({ id: 3, revision: 1, presentationId: 5, isProvisional: true, capacityLbPerHour: "1000", template, ...overrides })

describe("resolveFulfillment", () => {
    it("usa el default del SKU si el admin no eligió", () => {
        expect(resolveFulfillment({ skuDefault: "direct", hasImportedRawMaterial: false })).toEqual({ route: "direct", source: "sku", hasImportedRawMaterial: false })
        expect(resolveFulfillment({ skuDefault: "warehouse", hasImportedRawMaterial: false })).toMatchObject({ route: "warehouse", source: "sku" })
    })

    it("la elección del admin gana sobre el SKU", () => {
        expect(resolveFulfillment({ requested: "warehouse", skuDefault: "direct", hasImportedRawMaterial: false })).toMatchObject({ route: "warehouse", source: "quote" })
    })

    it("un SKU PCT con PCI en la receta sale desde bodega (el PCI nunca es PCT)", () => {
        expect(resolveFulfillment({ skuDefault: "direct", hasImportedRawMaterial: true })).toMatchObject({ route: "warehouse", source: "imported" })
    })

    it("rechaza que el admin pida PCT con PCI en la receta", () => {
        expect(() => resolveFulfillment({ requested: "direct", skuDefault: "warehouse", hasImportedRawMaterial: true }))
            .toThrow(expect.objectContaining({ statusCode: 422, message: "errors.fulfillment_direct_with_imported" }))
    })

    it("sin SKU (producto nuevo) decide por la receta", () => {
        expect(resolveFulfillment({ hasImportedRawMaterial: false })).toMatchObject({ route: "direct", source: "automatic" })
        expect(resolveFulfillment({ hasImportedRawMaterial: true })).toMatchObject({ route: "warehouse", source: "automatic" })
    })
})

describe("buildRepackingLine", () => {
    beforeEach(() => {
        mockCapacity.mockReset()
        mockRate.mockReset().mockResolvedValue({ gtqPerUsd: "7.7", rateDate: "2026-11-27" })
    })

    it("costo/lb = Q/h de la plantilla (mano de obra + energía) ÷ lb/h ÷ tasa, sobre el total de libras", async () => {
        mockCapacity.mockResolvedValueOnce(capacity())
        // 1,000 unidades de 453.592 g = 1,000 lb -> 1 h de reempaque = Q200 -> USD 25.974 (dinero a 3 decimales)
        const line = await buildRepackingLine(5, 453.592, 1000)

        expect(line).toMatchObject({ capacityId: 3, presentationId: 5, isProvisional: true, templateCode: "REEMPAQUE", templateRevision: 2,
            hourlyCostGtq: 200, capacityLbPerHour: 1000, gtqPerUsd: 7.7, rateDate: "2026-11-27", totalWeightPounds: 1000, lineTotal: 25.974 })
        expect(line.value).toBeCloseTo(0.02597403, 8)
    })

    it("sin rendimiento propio de la presentación usa el general (presentationId null)", async () => {
        mockCapacity.mockResolvedValueOnce(null).mockResolvedValueOnce(capacity({ presentationId: null }))

        const line = await buildRepackingLine(5, 453.592, 1000)

        expect(mockCapacity).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { presentationId: null, isActive: true } }))
        expect(line.presentationId).toBeNull()
    })

    it("sin ningún rendimiento no inventa el costo", async () => {
        mockCapacity.mockResolvedValue(null)
        await expect(buildRepackingLine(5, 453.592, 1000)).rejects.toMatchObject({ statusCode: 422, message: "errors.repacking_capacity_missing" })
    })

    it("rechaza una plantilla inactiva y la falta de tipo de cambio", async () => {
        mockCapacity.mockResolvedValueOnce(capacity({ template: { ...template, isActive: false } }))
        await expect(buildRepackingLine(5, 453.592, 1000)).rejects.toMatchObject({ message: "errors.repacking_template_unavailable" })

        mockCapacity.mockResolvedValueOnce(capacity())
        mockRate.mockResolvedValueOnce(null)
        await expect(buildRepackingLine(5, 453.592, 1000)).rejects.toMatchObject({ message: "errors.repacking_rate_required" })
    })
})

describe("buildFulfillmentCost", () => {
    it("PCT no busca rendimiento ni suma reempaque", async () => {
        mockCapacity.mockReset()
        const result = await buildFulfillmentCost({ skuDefault: "direct", hasImportedRawMaterial: false, presentationId: 5, netWeightGrams: 453.592, totalUnits: 1000 })

        expect(result).toEqual({ fulfillment: { route: "direct", source: "sku", hasImportedRawMaterial: false }, repacking: null, repackingCost: 0 })
        expect(mockCapacity).not.toHaveBeenCalled()
    })

    it("desde bodega suma el reempaque una sola vez", async () => {
        mockCapacity.mockReset().mockResolvedValueOnce(capacity())
        mockRate.mockResolvedValue({ gtqPerUsd: "7.7", rateDate: "2026-11-27" })
        const result = await buildFulfillmentCost({ requested: "warehouse", skuDefault: "direct", hasImportedRawMaterial: false, presentationId: 5, netWeightGrams: 453.592, totalUnits: 1000 })

        expect(result.repackingCost).toBe(25.974)
        expect(result.repacking?.lineTotal).toBe(25.974)
    })
})

describe("quién elige la forma de surtido", () => {
    // Import tardío: el schema no depende de los mocks de modelos de arriba.
    const { calculateQuoteSchema, salespersonQuoteSchema } = jest.requireActual("../../quote/schemas/quote.schema")
    const base = { productVariantId: 1, requestedPallets: 2 }

    it("el cotizador del admin ya no la elige (2026-12-03): se descarta y se cotiza con la del SKU", () => {
        expect(calculateQuoteSchema.parse({ ...base, fulfillmentRoute: "warehouse" })).not.toHaveProperty("fulfillmentRoute")
    })

    it("el representante no: se descarta y se cotiza con la del SKU", () => {
        expect(salespersonQuoteSchema.parse({ ...base, fulfillmentRoute: "direct" })).not.toHaveProperty("fulfillmentRoute")
    })
})
