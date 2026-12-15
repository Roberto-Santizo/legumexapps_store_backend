jest.mock("../../../database/connection", () => ({ __esModule: true, default: { query: jest.fn(), transaction: jest.fn() } }))
jest.mock("../models/RawMaterialTransformation.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/TransformationConfiguration.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/TransformationConfigurationRevision.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/LaborTemplate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/LaborTemplateRevision.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("./lineCapacityLookup", () => ({ ...jest.requireActual("./lineCapacityLookup"), capacitiesForSku: jest.fn() }))

import type { Transaction } from "sequelize"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import { resolveTransformationOperation } from "./transformationOperation.service"
import { transformationOperationSchema, type TransformationOperationInput } from "../schemas/transformationOperation.schema"
import { calculateTransformation } from "./rawMaterialTransformationCalculation"
import { capacitiesForSku } from "./lineCapacityLookup"

const mock = (fn: unknown) => fn as jest.Mock
const transaction = {} as Transaction
const operation: TransformationOperationInput = { mode: "current", configurationId: 1, configurationRevision: 1, rateRevision: 1, sourceCode: "RAW", targetCode: "OUT",
    stages: [{ stage: "reception", templateRevision: 1, capacityLbPerHour: 18000, conversionPercentage: 45 }] }
type FixtureStage = { stage: string; templateId: number; inputState: string; capacityLbPerHour: number; conversionPercentage?: number }
type FixtureConfiguration = Omit<typeof configurationBase, "stages"> & { stages: FixtureStage[] }
const configurationBase = { id: 1, revision: 1, displayName: "Config", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Output", targetState: "frozen", isActive: true,
    stages: [{ stage: "reception", templateId: 10, inputState: "raw_material", capacityLbPerHour: 18000, conversionPercentage: 50 }] as FixtureStage[] }
// Las lb/h y el estado de medida viven en el catálogo de rendimientos por línea, no en la configuración:
// el fixture los declara juntos por legibilidad y aquí se separan.
let capacities = new Map<string, { id: number; revision: number; inputState: string; capacityLbPerHour: number; isActive: boolean }>()
function withCatalog<T extends FixtureConfiguration>(rows: T[]) {
    capacities = new Map()
    rows.forEach(row => row.stages.forEach(stage => capacities.set(`${stage.templateId}`,
        { id: 100 + stage.templateId, revision: 1, inputState: stage.inputState, capacityLbPerHour: stage.capacityLbPerHour, isActive: true })))
    return rows.map(row => ({ ...row, stages: row.stages.map(({ inputState: _state, capacityLbPerHour: _capacity, ...reference }) => reference) }))
}
let configuration = withCatalog([configurationBase])[0]
beforeEach(() => {
    jest.resetAllMocks()
    configuration = withCatalog([configurationBase])[0]
    mock(capacitiesForSku).mockImplementation(async () => capacities)
    mock(TransformationConfiguration.findByPk).mockResolvedValue(configuration)
    mock(TransformationExchangeRate.findByPk).mockResolvedValue({ revision: 1, gtqPerUsd: "8.000000000000", rateDate: "2026-01-01", source: "Synthetic" })
    mock(LaborTemplate.findByPk).mockResolvedValue({ id: 10, revision: 1, code: "RMP", displayName: "Reception", isActive: true, hourlyCostGtq: "1454.123456789012", line: { isActive: true } })
    mock(LaborTemplateRevision.findOne).mockResolvedValue({ snapshot: { line: { displayName: "Line", shift: "AM" } } })
})
test("resolves authoritative cost with the throughput of the line capacity catalog", async () => {
    const result = await resolveTransformationOperation(operation, transaction, 45)
    // El rendimiento se busca por plantilla y SKU de salida de la ruta, no por el origen.
    expect(capacitiesForSku).toHaveBeenCalledWith("OUT", "frozen", transaction)
    expect(result.stages[0]).toMatchObject({ hourlyCostGtq: "1454.123456789012", inputState: "raw_material", capacityLbPerHour: 18000, conversionPercentage: 45,
        baseCapacityLbPerHour: 18000, baseConversionPercentage: 45, equivalentLbPerHour: 8100, capacityId: 110, capacityRevision: 1 })
})
test("lb/h are never adjusted manually: a different value is a stale catalog version", async () => {
    await expect(resolveTransformationOperation({ ...operation, stages: [{ ...operation.stages[0], capacityLbPerHour: 20000 }] }, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
})
test("a stage without an active throughput in the catalog is rejected instead of inventing one", async () => {
    capacities.set("10", { ...capacities.get("10")!, isActive: false })
    await expect(resolveTransformationOperation(operation, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_line_capacity_missing", params: { template: "RMP", sku: "OUT" } })
    capacities.clear()
    await expect(resolveTransformationOperation(operation, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_line_capacity_missing" })
})
test.each([
    { configurationRevision: 2 }, { rateRevision: 2 }, { stages: [{ ...operation.stages[0], templateRevision: 2 }] }, { stages: [{ ...operation.stages[0], stage: "washing" as const }] },
])("rejects stale reference %o", async change => {
    await expect(resolveTransformationOperation({ ...operation, ...change }, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
})
test("rejects incompatible identities and unavailable or inactive references", async () => {
    await expect(resolveTransformationOperation({ ...operation, sourceCode: "OTHER" }, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_configuration_mismatch" })
    mock(TransformationConfiguration.findByPk).mockResolvedValue({ ...configuration, isActive: false })
    await expect(resolveTransformationOperation(operation, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_configuration_inactive" })
    mock(TransformationConfiguration.findByPk).mockResolvedValue(configuration)
    mock(LaborTemplate.findByPk).mockResolvedValue({ isActive: true, line: { isActive: false } })
    await expect(resolveTransformationOperation(operation, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_template_unavailable" })
})
test("saved calculations keep old costs and rates, even if all live references later change", async () => {
    const snapshot = await resolveTransformationOperation(operation, transaction, 45)
    mock(RawMaterialTransformation.findByPk).mockResolvedValue({ operationSnapshot: snapshot })
    mock(TransformationConfiguration.findByPk).mockRejectedValue(new Error("must not read live settings"))
    mock(TransformationExchangeRate.findByPk).mockRejectedValue(new Error("must not read live rate"))
    mock(LaborTemplate.findByPk).mockRejectedValue(new Error("must not read live wages"))
    const result = await resolveTransformationOperation({ ...operation, mode: "saved", savedTransformationId: 5 }, transaction, 45)
    expect(result.rate).toEqual(snapshot.rate)
    expect(result.stages[0].hourlyCostGtq).toBe(snapshot.stages[0].hourlyCostGtq)
    expect(result.stages[0].equivalentLbPerHour).toBe(8100)
    await expect(resolveTransformationOperation({ ...operation, mode: "saved", savedTransformationId: 5,
        stages: [{ ...operation.stages[0], capacityLbPerHour: 10000 }] }, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
})

function selectedFixture() {
    const raw: FixtureConfiguration[] = [
        { ...configurationBase, stages: [configurationBase.stages[0], { stage: "washing", templateId: 11, inputState: "washed", capacityLbPerHour: 12000, conversionPercentage: 40 },
            { stage: "trimming", templateId: 12, inputState: "frozen", capacityLbPerHour: 2000, conversionPercentage: 100 }] },
        { ...configurationBase, id: 2, displayName: "Second trimming line", stages: [{ stage: "trimming", templateId: 13, inputState: "trimmed", capacityLbPerHour: 1500, conversionPercentage: 80 }] },
        { ...configurationBase, id: 3, displayName: "Processing line", stages: [{ stage: "processing", templateId: 14, inputState: "frozen", capacityLbPerHour: 1000, conversionPercentage: 100 }] },
    ]
    const configurations = withCatalog(raw)
    mock(TransformationConfiguration.findByPk).mockImplementation(async (id: number) => configurations.find(row => row.id === id))
    mock(LaborTemplate.findByPk).mockImplementation(async (id: number) => ({ id, revision: 1, code: `LINE-${id}`, displayName: `Template ${id}`, isActive: true, hourlyCostGtq: "80", line: { isActive: true } }))
    const selected: TransformationOperationInput = { ...operation, stages: raw.flatMap(row => row.stages.map(stage => ({
        stage: stage.stage as TransformationOperationInput["stages"][number]["stage"], templateRevision: 1,
        capacityLbPerHour: stage.capacityLbPerHour, conversionPercentage: stage.conversionPercentage,
        configurationId: row.id, configurationRevision: row.revision, templateId: stage.templateId,
    }))) }
    return { configurations, selected }
}

test("selects more than four lines, including independent trimming lines, without writing maintenance", async () => {
    const { selected } = selectedFixture()
    expect(transformationOperationSchema.safeParse(selected).success).toBe(true)
    const snapshot = await resolveTransformationOperation(selected, transaction, 45)
    expect(snapshot.stages).toHaveLength(5)
    expect(snapshot.stages.filter(row => row.stage === "trimming")).toMatchObject([
        { templateId: 12, selectionKey: "1:trimming", equivalentLbPerHour: 2000 },
        { templateId: 13, selectionKey: "2:trimming", equivalentLbPerHour: 1200 },
    ])
    const result = calculateTransformation({ inputCostPerPound: 1, freightPerPound: 0, yieldPercentage: 45, inputQuantityPounds: 10000, costs: [], operationSnapshot: snapshot })
    expect(result.quantitySnapshot?.stages.filter(row => row.stage === "trimming")).toEqual([
        { stage: "trimming", selectionKey: "1:trimming", templateName: "Template 12", lineName: "Line", estimatedHours: 2.25 },
        { stage: "trimming", selectionKey: "2:trimming", templateName: "Template 13", lineName: "Line", estimatedHours: 3.75 },
    ])
})

test("removing saved lines preserves remaining hourly costs, parameters and exchange rate without live reads", async () => {
    const { selected } = selectedFixture()
    const snapshot = await resolveTransformationOperation(selected, transaction, 45)
    mock(RawMaterialTransformation.findByPk).mockResolvedValue({ operationSnapshot: snapshot })
    mock(TransformationConfiguration.findByPk).mockRejectedValue(Error("no live reads"))
    mock(TransformationExchangeRate.findByPk).mockRejectedValue(Error("no live reads"))
    mock(LaborTemplate.findByPk).mockRejectedValue(Error("no live reads"))
    const result = await resolveTransformationOperation({ ...selected, mode: "saved", savedTransformationId: 5, stages: [selected.stages[3], selected.stages[0]] }, transaction, 45)
    expect(result.stages).toEqual([snapshot.stages[3], snapshot.stages[0]])
    expect(result.rate).toEqual(snapshot.rate)
    await expect(resolveTransformationOperation({ ...selected, mode: "saved", savedTransformationId: 5,
        stages: [{ ...selected.stages[3], templateId: 999 }] }, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
})

test.each(["sourceCode", "targetCode", "targetState"] as const)("rejects mixing selected lines with a different %s", async field => {
    const { configurations, selected } = selectedFixture()
    configurations[1] = { ...configurations[1], [field]: field === "targetState" ? "trimmed" : "OTHER" }
    await expect(resolveTransformationOperation(selected, transaction, 45)).rejects.toMatchObject({ key: "errors.transformation_configuration_mismatch" })
})

test("selected parameters and template revisions must match their authoritative product configuration", async () => {
    const { selected } = selectedFixture()
    for (const change of [{ configurationRevision: 99 }, { templateRevision: 99 }, { capacityLbPerHour: 123 }, { conversionPercentage: 99 }, { templateId: 999 }]) {
        await expect(resolveTransformationOperation({ ...selected, stages: selected.stages.map((row, index) => index === 3 ? { ...row, ...change } : row) }, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
    }
})

test("rejects duplicate staffing templates for the same stage across alternative configurations", async () => {
    const { configurations, selected } = selectedFixture()
    configurations[1].stages[0].templateId = 12
    selected.stages[3].templateId = 12
    await expect(resolveTransformationOperation(selected, transaction, 45)).rejects.toMatchObject({ statusCode: 409 })
})

test("line schema requires complete references, unique selections and between one and twenty lines", () => {
    const { selected } = selectedFixture()
    for (const stages of [[], [selected.stages[0], selected.stages[0]], [selected.stages[0], operation.stages[0]],
        [{ ...selected.stages[0], configurationRevision: undefined }],
        Array.from({ length: 21 }, (_, index) => ({ ...selected.stages[0], configurationId: index + 1 }))]) {
        expect(transformationOperationSchema.safeParse({ ...selected, stages }).success).toBe(false)
    }
})

// Hoja técnica de costos, filas 16 y 21: la plantilla del túnel (cuadrilla que alimenta la máquina) rinde
// 2,200 lb/h y su equipo consume 376.96 kW por hora a Q 1.39723975/kWh. Energía = 376.96 × 1 h × 1.39723975
// = Q 526.70; por libra Q 0.2394. Si el túnel tardara 1.5 h para 2,200 lb la energía sube sola.
describe("tunnel template energy", () => {
    const tunnel = { stage: "freezing" as const, templateRevision: 1, capacityLbPerHour: 2200 }
    const tunnelTemplate = { id: 21, revision: 1, code: "MOD-1PIQ1A", displayName: "LINEA DIRECTA IQF1 AM PROCESO", isActive: true, hourlyCostGtq: "208.766505347447",
        energyPowerKw: "376.9600", energyRateGtqPerKwh: "1.39723975", line: { isActive: true } }
    beforeEach(() => {
        configuration = withCatalog([{ ...configurationBase, stages: [{ stage: "freezing", templateId: 21, inputState: "frozen", capacityLbPerHour: 2200 }] }])[0]
        mock(TransformationConfiguration.findByPk).mockResolvedValue(configuration)
        mock(LaborTemplate.findByPk).mockResolvedValue(tunnelTemplate)
    })
    test("adds kW × tariff per hour to the stage, spread over the same lb/h as the crew, and books it in Other", async () => {
        const snapshot = await resolveTransformationOperation({ ...operation, stages: [tunnel] }, transaction, 45)
        expect(snapshot.stages[0]).toMatchObject({ hourlyCostGtq: "208.766505347447", energy: { powerKw: 376.96, energyRateGtqPerKwh: "1.39723975", hourlyCostGtq: "526.70349616" } })
        expect(snapshot.stages[0].costGtqPerPound).toBeCloseTo(208.766505347447 / 2200, 12)
        expect(snapshot.stages[0].energyCostGtqPerPound).toBeCloseTo(0.23941068007272726, 12)
        const result = calculateTransformation({ operationSnapshot: snapshot, inputCostPerPound: 0, freightPerPound: 0, yieldPercentage: 45, costs: [], inputQuantityPounds: 2200 / 0.45 })
        expect(result.directLaborCostUsd).toBeCloseTo(208.766505347447 / 2200 / 8, 12)
        expect(result.otherCostUsd).toBeCloseTo(0.23941068007272726 / 8, 12)
        expect(result.quantitySnapshot?.stages[0].estimatedHours).toBeCloseTo(1, 10)
    })
    test("energy follows the tunnel hours: slower tunnel, same kW, higher cost per pound", async () => {
        capacities.set("21", { ...capacities.get("21")!, capacityLbPerHour: 2200 / 1.5 })
        const snapshot = await resolveTransformationOperation({ ...operation, stages: [{ ...tunnel, capacityLbPerHour: 2200 / 1.5 }] }, transaction, 45)
        // 376.96 kW × 1.5 h = 565.44 kWh × 1.39723975 = Q 790.06 ÷ 2,200 lb = Q 0.3591/lb
        expect(snapshot.stages[0].energyCostGtqPerPound).toBeCloseTo(790.05524424 / 2200, 10)
    })
    test("a template without energy carries none", async () => {
        mock(LaborTemplate.findByPk).mockResolvedValue({ ...tunnelTemplate, energyPowerKw: null, energyRateGtqPerKwh: null })
        const snapshot = await resolveTransformationOperation({ ...operation, stages: [tunnel] }, transaction, 45)
        expect(snapshot.stages[0].energy).toBeUndefined()
        expect(snapshot.stages[0].energyCostUsdPerProcessedPound).toBeUndefined()
    })
    test("equipment template (CONG-IQ1): no crew, energy plus straight-line depreciation, both in Other", async () => {
        // Q500,000 − Q50,000 residual × 20 % (tope art. 28 maquinaria) = Q90,000/año ÷ 4,400 h = Q20.4545/h.
        mock(LaborTemplate.findByPk).mockResolvedValue({ ...tunnelTemplate, code: "CONG-IQ1", resourceType: "equipment", hourlyCostGtq: "0.000000000000",
            depreciationCategory: "machinery_vehicles", depreciationAssetCostGtq: "500000.00", depreciationResidualValueGtq: "50000.00",
            depreciationAnnualRatePercent: "20.0000", depreciationHoursPerYear: "4400.00" })
        const snapshot = await resolveTransformationOperation({ ...operation, stages: [tunnel] }, transaction, 45)
        expect(snapshot.stages[0].depreciation).toEqual({ category: "machinery_vehicles", assetCostGtq: "500000", residualValueGtq: "50000",
            annualRatePercent: "20", hoursPerYear: "4400", annualCostGtq: "90000", hourlyCostGtq: "20.454545454545" })
        expect(snapshot.stages[0].costGtqPerPound).toBe(0)
        expect(snapshot.stages[0].depreciationCostGtqPerPound).toBeCloseTo(20.454545454545 / 2200, 12)
        const result = calculateTransformation({ operationSnapshot: snapshot, inputCostPerPound: 0, freightPerPound: 0, yieldPercentage: 45, costs: [], inputQuantityPounds: 2200 / 0.45 })
        expect(result.directLaborCostUsd).toBe(0)
        expect(result.otherCostUsd).toBeCloseTo((0.23941068007272726 + 20.454545454545 / 2200) / 8, 12)
    })
})
