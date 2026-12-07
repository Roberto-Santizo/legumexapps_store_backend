import "reflect-metadata"

jest.mock("../../processingCost/models/ProcessingCost.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../processingCost/models/ProcessingCostTranslation.model", () => ({ __esModule: true, default: {} }))
jest.mock("../../rawMaterialTransformation/models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))

import ProcessingCost from "../../processingCost/models/ProcessingCost.model"
import TransformationExchangeRate from "../../rawMaterialTransformation/models/TransformationExchangeRate.model"
import { buildPerWeightProcessingCostLines, assembleQuoteTotals } from "./quoteCostLines"
import { AppError } from "../../../shared/errors/AppError"

const findAll = ProcessingCost.findAll as unknown as jest.Mock
const findRate = TransformationExchangeRate.findByPk as unknown as jest.Mock
const GRAMS_PER_POUND = 453.592
// 1 unidad de 1,000 lb: los totales se leen directo por libra.
const grams = 1000 * GRAMS_PER_POUND

beforeEach(() => { findAll.mockReset(); findRate.mockReset() })

test("convierte un costo en quetzales (CF-001) con la tasa compartida y deja la conversión en el desglose", async () => {
    findAll.mockResolvedValue([
        { id: 1, displayName: "Mano de obra indirecta", currency: "GTQ", valueGtq: "0.23444400", value: "0.2344", calculationType: "per_weight", translations: [] },
        { id: 2, displayName: "Energía", currency: "USD", valueGtq: null, value: "0.0100", calculationType: "per_weight", translations: [] },
    ])
    findRate.mockResolvedValue({ gtqPerUsd: "7.8", rateDate: "2026-11-26" })

    const [gtq, usd] = await buildPerWeightProcessingCostLines(grams, 1, "es")

    // Q0.234444 × 1,000 lb ÷ 7.8 = $30.0569 (no $234.44 como si fueran dólares).
    expect(gtq).toMatchObject({ currency: "GTQ", valueGtq: 0.234444, gtqPerUsd: 7.8, rateDate: "2026-11-26", value: 0.03005692, lineTotal: 30.0569 })
    expect(usd).toEqual({ processingCostId: 2, displayName: "Energía", totalWeightPounds: 1000, value: 0.01, lineTotal: 10 })
})

test("sin tasa configurada no cotiza costos en quetzales; sin costos GTQ ni la consulta", async () => {
    findAll.mockResolvedValue([{ id: 1, displayName: "Laboratorio", currency: "GTQ", valueGtq: "0.039074", value: "0.0391", calculationType: "per_weight", translations: [] }])
    findRate.mockResolvedValue(null)
    await expect(buildPerWeightProcessingCostLines(grams, 1, "es")).rejects.toEqual(new AppError(422, "errors.processing_cost_rate_required"))

    findAll.mockResolvedValue([{ id: 2, displayName: "Energía", currency: "USD", valueGtq: null, value: "0.01", calculationType: "per_weight", translations: [] }])
    findRate.mockClear()
    await buildPerWeightProcessingCostLines(grams, 1, "es")
    expect(findRate).not.toHaveBeenCalled()
})

test("CF-001/002/003 plus CV-002 freezes the quote total and preserves classification for both builders", async () => {
    const costs = [
        { id: 1, code: "CF-001", costItem: "Indirect labor", valueGtq: "0.23444400", costType: "manufacturing" },
        { id: 2, code: "CF-002", costItem: "Energy", valueGtq: "0.15000000", costType: "manufacturing" },
        { id: 3, code: "CF-003", costItem: "Laboratory", valueGtq: "0.03907400", costType: "manufacturing" },
        { id: 4, code: "CV-002", costItem: "Comisión Vendedor", valueGtq: "0.18521076", costType: "sales" },
    ].map(cost => ({ ...cost, currency: "GTQ", calculationType: "per_weight", displayName: cost.costItem, translations: [] }))
    const contingency = { id: 5, code: "OTHER-1", costItem: "Contingency", costType: "other", calculationType: "percentage", value: "5.0000", displayName: "Contingency", translations: [] }
    findAll.mockImplementation(async ({ where }) => where.calculationType === "per_weight" ? costs : [contingency])
    findRate.mockResolvedValue({ gtqPerUsd: "7.8", rateDate: "2026-11-30" })
    const lines = await buildPerWeightProcessingCostLines(grams, 1, "es")
    expect(lines.map(line => line.lineTotal)).toEqual([30.0569, 19.2308, 5.0095, 23.745])
    expect(lines[3]).toMatchObject({ code: "CV-002", costType: "sales", valueGtq: 0.18521076 })
    const totals = await assembleQuoteTotals({ rawMaterialCost: 900, ingredientCost: 5, unitPackagingCost: 100, intermediatePackagingCost: 20, processingCostTotal: 78.0422, palletMaterialCost: 30, transportCost: 50, adjustmentCost: 2 }, "es")
    expect(totals).toEqual({ totalCost: 1241.6943, percentageCostTotal: 56.6521, percentageCosts: [{ processingCostId: 5, code: "OTHER-1", costType: "other", displayName: "Contingency", value: 5, baseAmount: 1133.0422, lineTotal: 56.6521 }] })
    // Metadata never changes the amounts, even when catalog rows have not been classified.
    findAll.mockImplementation(async ({ where }) => where.calculationType === "per_weight" ? costs.map(({ code: _code, costItem: _costItem, costType: _costType, ...row }) => row) : [contingency])
    expect((await buildPerWeightProcessingCostLines(grams, 1, "es")).map(line => line.lineTotal)).toEqual(lines.map(line => line.lineTotal))
})
