import "reflect-metadata"
jest.mock("../../processingCost/models/ProcessingCost.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../processingCost/models/ProcessingCostTranslation.model", () => ({ __esModule: true, default: {} }))
jest.mock("../../rawMaterialTransformation/models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
import ProcessingCost from "../../processingCost/models/ProcessingCost.model"
import ExchangeRate from "../../rawMaterialTransformation/models/TransformationExchangeRate.model"
import { buildPerPalletCostLines, assembleQuoteTotals, buildPerWeightProcessingCostLines, assertQuoteUnitsFit } from "./quoteCostLines"
import { createProcessingCostSchema, updateProcessingCostSchema } from "../../processingCost/schemas/processingCost.schema"
import { calculateQuoteSchema, salespersonQuoteSchema } from "../../quote/schemas/quote.schema"
import { createProductVariantSchema } from "../../product/schemas/productVariant.schema"
import { representativeQuoteView } from "./representativeQuoteView"
import { buildOrderProfit } from "./quoteProfit"
import type { QuoteCalculation } from "./quoteCalculation"

const costs = [
    { id: 4, code: "CD-004", costItem: "In & Out", valueGtq: "831.88546000" },
    { id: 5, code: "CD-005", costItem: "Storage", valueGtq: "586.11000000" },
    { id: 6, code: "CD-006", costItem: "Distribution freight", valueGtq: "1590.13987440" },
].map(row => ({ ...row, displayName: row.costItem, costType: "distribution", currency: "GTQ", calculationType: "per_pallet", translations: [] }))
const findAll = ProcessingCost.findAll as jest.Mock
const rate = ExchangeRate.findByPk as jest.Mock
beforeEach(() => { jest.resetAllMocks(); findAll.mockResolvedValue(costs); rate.mockResolvedValue({ gtqPerUsd: "7.8", rateDate: "2026-11-30" }) })

test.each([
    [1, [106.652, 75.1423, 203.8641], 385.6584],
    [2, [213.304, 150.2846, 407.7282], 771.3168],
])("GTQ distribution freezes USD/pallet and each four-decimal line for %s pallets", async (pallets, amounts, expected) => {
    const lines = await buildPerPalletCostLines(pallets as number, "delivered", "en")
    expect(lines.map(line => line.value)).toEqual([106.65198205, 75.14230769, 203.86408646])
    expect(lines.map(line => line.lineTotal)).toEqual(amounts)
    expect(lines[0]).toMatchObject({ processingCostId: 4, code: "CD-004", costType: "distribution", currency: "GTQ", valueGtq: 831.88546, gtqPerUsd: 7.8, rateDate: "2026-11-30", pallets })
    const result = await assembleQuoteTotals({ rawMaterialCost: 0, ingredientCost: 0, unitPackagingCost: 0, intermediatePackagingCost: 0, processingCostTotal: 0, palletMaterialCost: 0, palletCostTotal: expected as number, transportCost: 0, adjustmentCost: 0 }, "en")
    expect(result.totalCost).toBe(expected)
})

test("EXW produces no lines and does not read the catalog or exchange rate", async () => {
    rate.mockResolvedValue(null)
    expect(await buildPerPalletCostLines(2, "exw", "es")).toEqual([])
    expect(findAll).not.toHaveBeenCalled(); expect(rate).not.toHaveBeenCalled()
})

test("USD/pallet needs no rate, translates names and applies by calculation type rather than classification", async () => {
    findAll.mockResolvedValue([{ ...costs[0], costType: "manufacturing", currency: "USD", valueGtq: null, value: "106.6520", translations: [{ language: "en", displayName: "Translated handling" }] }, { ...costs[1], calculationType: "percentage" }])
    const transaction = { marker: "synthetic" } as never
    const [line] = await buildPerPalletCostLines(2, "delivered", "en", transaction)
    expect(line).toEqual({ processingCostId: 4, code: "CD-004", costType: "manufacturing", displayName: "Translated handling", currency: "USD", value: 106.652, pallets: 2, lineTotal: 213.304 })
    expect(findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true, calculationType: "per_pallet" }, transaction }))
    expect(rate).not.toHaveBeenCalled()
})

test("GTQ without a rate rejects with the existing 422 and propagates the transaction", async () => {
    rate.mockResolvedValue(null)
    const transaction = { marker: "synthetic" } as never
    await expect(buildPerPalletCostLines(1, "delivered", "es", transaction)).rejects.toMatchObject({ statusCode: 422, key: "errors.processing_cost_rate_required" })
    expect(rate).toHaveBeenCalledWith(1, { transaction })
})

test("per-weight distribution classification remains a per-pound cost, including EXW", async () => {
    findAll.mockResolvedValue([{ ...costs[0], calculationType: "per_weight", currency: "USD", value: 0.1 }])
    expect((await buildPerWeightProcessingCostLines(453.592, 10, "es"))[0].lineTotal).toBe(1)
})

test("distribution stays outside percentages and inside totals and final prices exactly once", async () => {
    findAll.mockResolvedValue([{ id: 1, displayName: "Contingency", value: 5, calculationType: "percentage", translations: [] }])
    const base = { rawMaterialCost: 900, ingredientCost: 5, unitPackagingCost: 100, intermediatePackagingCost: 20, processingCostTotal: 78.0422, palletMaterialCost: 30, transportCost: 50, adjustmentCost: 2 }
    const exw = await assembleQuoteTotals(base, "es")
    const delivered = await assembleQuoteTotals({ ...base, palletCostTotal: 385.6584 }, "es")
    expect(exw.totalCost).toBe(1241.6943)
    expect(delivered.totalCost).toBe(1627.3527)
    expect(delivered.percentageCostTotal).toBe(56.6521)
    expect(delivered.percentageCosts).toEqual(exw.percentageCosts)
    const profit = buildOrderProfit([{ totalCost: delivered.totalCost, totalUnits: 1000, netWeightGrams: 453.592 }], 0.25)
    // 1627.3527 + 0.25 × 1000 lb = 1877.3527 -> 1877.36 al centavo (hacia arriba); la ganancia absorbe 0.0073.
    expect(profit.totalCost).toBe(1627.3527); expect(profit.profitTotal).toBe(250.0073); expect(profit.finalPrice).toBe(1877.36)
})

test.each([0, -1])("nonpositive pallet cost %s is rejected on create and edit", value => {
    const input = { displayName: "Distribution", value, calculationType: "per_pallet", currency: "GTQ", costType: "distribution" }
    expect(createProcessingCostSchema.safeParse(input).success).toBe(false)
    expect(updateProcessingCostSchema.safeParse(input).success).toBe(false)
})

test.each(["USD", "GTQ"])("per-pallet accepts %s while percentage still rejects GTQ", currency => {
    expect(createProcessingCostSchema.safeParse({ displayName: "Storage", value: 586.11, calculationType: "per_pallet", currency, costType: "distribution" }).success).toBe(true)
    expect(createProcessingCostSchema.safeParse({ displayName: "Percent", value: 5, calculationType: "percentage", currency: "GTQ" }).success).toBe(false)
})

test("staff may override delivery term, representative input strips it; nobody overrides the fulfillment route", () => {
    const input = { productVariantId: 1, requestedPallets: 1, deliveryTerm: "delivered", fulfillmentRoute: "warehouse" }
    expect(calculateQuoteSchema.parse(input).deliveryTerm).toBe("delivered")
    expect(calculateQuoteSchema.parse(input)).not.toHaveProperty("fulfillmentRoute")
    expect(salespersonQuoteSchema.parse(input)).toEqual({ productVariantId: 1, requestedPallets: 1 })
    expect(calculateQuoteSchema.safeParse({ ...input, deliveryTerm: "external" }).success).toBe(false)
    expect(createProductVariantSchema.safeParse({ skuCode: "D-1", productId: 1, presentationId: 1, boxesPerPallet: 1, bagsPerBox: 1, defaultDeliveryTerm: "delivered" }).success).toBe(true)
})

test("representative allowlist includes the commercial term and excludes every distribution cost field", async () => {
    const palletCosts = await buildPerPalletCostLines(1, "delivered", "en")
    const quote = { productVariantId: 1, destinationId: null, productDisplayName: "Synthetic", variantLabel: "1 lb", requestedPallets: 1, totalUnits: 1, boxesPerPallet: 1, totalCost: 385.6584, palletCostTotal: 385.6584,
        breakdown: { deliveryTerm: "delivered", palletCosts, rawMaterials: [], ingredients: [], unitMaterials: [], intermediateMaterials: [], palletMaterials: [], processingCosts: [], percentageCosts: [], language: "en" } } as unknown as QuoteCalculation
    const result = representativeQuoteView(quote)
    expect(result.breakdown.deliveryTerm).toBe("delivered")
    expect(JSON.stringify(result)).not.toMatch(/CD-00|distribution|palletCost|385\.6584|valueGtq|lineTotal/)
    const old = representativeQuoteView({ ...quote, breakdown: { ...quote.breakdown, deliveryTerm: undefined } })
    expect(old.breakdown).not.toHaveProperty("deliveryTerm")
})

// Un costo pequeño ya no desaparece: 0.00004 USD/lb sobre un contenedor de 33,333.552 lb.
test("a tiny per-pound cost survives (it used to be stored as 0.0000)", async () => {
    findAll.mockResolvedValue([{ id: 7, displayName: "Tiny", calculationType: "per_weight", currency: "USD", value: "0.000040000000", translations: [] }])
    const [line] = await buildPerWeightProcessingCostLines(453.592, 33333.552, "es")
    expect(line).toMatchObject({ value: 0.00004, lineTotal: 1.3333 })
})

// A8: una cotización que no cabe en DECIMAL(12,4) se rechaza antes de ofrecerse como válida.
test("a quote amount above 99,999,999.9999 is rejected with a business error instead of failing on save", async () => {
    findAll.mockResolvedValue([])
    const base = { rawMaterialCost: 999_999_000, ingredientCost: 0, unitPackagingCost: 0, intermediatePackagingCost: 0, processingCostTotal: 0, palletMaterialCost: 0, transportCost: 0, adjustmentCost: 0 }
    await expect(assembleQuoteTotals(base, "es")).rejects.toMatchObject({ statusCode: 422, key: "errors.quote_amount_too_large" })
    await expect(assembleQuoteTotals({ ...base, rawMaterialCost: 99_999_999.9999 }, "es")).resolves.toMatchObject({ totalCost: 99_999_999.9999 })
    await expect(assembleQuoteTotals({ ...base, rawMaterialCost: 99_999_999.9999, transportCost: 0.0001 }, "es")).rejects.toMatchObject({ key: "errors.quote_amount_too_large" })
})

// R2: Quote.totalUnits es INTEGER; 100,000 pallets × 150 × 150 = 2,250,000,000 unidades no cabe.
test("total units above the INTEGER column are rejected before the quote is offered", () => {
    expect(() => assertQuoteUnitsFit(2_250_000_000)).toThrow(expect.objectContaining({ statusCode: 422, key: "errors.quote_units_too_large" }))
    expect(() => assertQuoteUnitsFit(2_147_483_647)).not.toThrow()
})
