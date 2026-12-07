jest.mock("../../../database/connection", () => ({ __esModule: true, default: { transaction: jest.fn(), query: jest.fn() } }))
jest.mock("../models/TransformationConfiguration.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), create: jest.fn(), findAll: jest.fn(), findAndCountAll: jest.fn() } }))
jest.mock("../models/TransformationConfigurationRevision.model", () => ({ __esModule: true, default: { create: jest.fn() } }))
jest.mock("../models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), create: jest.fn() } }))
jest.mock("../models/LaborTemplate.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), findAll: jest.fn() } }))
jest.mock("../models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("./lineCapacityLookup", () => ({ ...jest.requireActual("./lineCapacityLookup"), capacitiesForSource: jest.fn() }))
import sequelize from "../../../database/connection"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationConfigurationRevision from "../models/TransformationConfigurationRevision.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import LaborTemplate from "../models/LaborTemplate.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { transformationConfigurationService as service } from "./transformationConfiguration.service"
import type { OperationConfigurationInput } from "../schemas/transformationOperation.schema"
import { operationRateSchema } from "../schemas/transformationOperation.schema"
import { rateChangeNeedsConfirmation } from "../constants/exchangeRate.constant"
import { Op } from "sequelize"
import { capacitiesForSource } from "./lineCapacityLookup"

const mock = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx" }
const input: OperationConfigurationInput = { displayName: "Synthetic", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Output", targetState: "frozen", isActive: true, expectedVersion: 0,
    stages: [{ stage: "reception", templateId: 1, conversionPercentage: 45 }] }
// Catálogo de rendimientos por línea simulado: plantilla:etapa -> lb/h y estado de medida.
const capacity = (inputState: string, capacityLbPerHour: number, isActive = true) => ({ id: capacityLbPerHour, revision: 2, inputState, capacityLbPerHour, isActive })
let capacities = new Map<string, ReturnType<typeof capacity>>()
beforeEach(() => {
    jest.resetAllMocks()
    capacities = new Map([["1:reception", capacity("raw_material", 20000)], ["2:washing", capacity("washed", 12000)], ["3:trimming", capacity("frozen", 2000)]])
    mock(capacitiesForSource).mockImplementation(async () => capacities)
    mock(sequelize.transaction).mockImplementation(async operation => operation(transaction))
    mock(TransformationConfiguration.findByPk).mockResolvedValue(null)
    mock(TransformationConfiguration.create).mockImplementation(async values => ({ id: 1, ...values }))
    // Guardar lee todas las plantillas de la ruta en una sola consulta (where.id = [...]); options() no filtra por id.
    mock(LaborTemplate.findAll).mockImplementation(async (query?: { where?: { id?: number[] } }) => (query?.where?.id ?? []).map(id => ({ id, isActive: true, line: { isActive: true } })))
    mock(TransformationExchangeRate.findByPk).mockResolvedValue(null)
    mock(UnprocessedRawMaterial.findOne).mockResolvedValue({ code: "RAW", displayName: "Raw" })
})

test("operational options never load the catalog before both product codes are selected", async () => {
    expect((await service.options()).configurations).toEqual([])
    expect((await service.options({ sourceCode: "RAW" })).configurations).toEqual([])
    expect(TransformationConfiguration.findAll).not.toHaveBeenCalled()
})
test("product options query active configurations for the exact source and target without loading other products", async () => {
    mock(TransformationConfiguration.findAll).mockResolvedValue([{ ...input, id: 3, revision: 1 }])
    const result = await service.options({ sourceCode: " raw ", targetCode: " Out " })
    expect(result.configurations).toHaveLength(1)
    const where = mock(TransformationConfiguration.findAll).mock.calls[0][0].where
    expect(where.isActive).toBe(true)
    expect(where[Op.and].map((condition: { logic: string }) => condition.logic)).toEqual(["raw", "out"])
})
test("template options carry the full hourly cost (labor + energy) so the tunnel preview is not Q0", async () => {
    mock(LaborTemplate.findAll).mockResolvedValue([
        { id: 8, code: "CONG-IQ1", displayName: "Túnel", revision: 1, hourlyCostGtq: "0", energyPowerKw: "376.96", energyRateGtqPerKwh: "1.39723975", line: { displayName: "1PIQ1A", shift: "AM" } },
        { id: 2, code: "T-LD1-PRO", displayName: "Proceso", revision: 2, hourlyCostGtq: "208.7665", energyPowerKw: null, energyRateGtqPerKwh: null, line: { displayName: "1PIQ1A", shift: "AM" } },
    ])
    const { templates } = await service.options()
    expect(templates.map(template => [template.code, template.hourlyCostGtq, template.totalHourlyCostGtq])).toEqual([
        ["CONG-IQ1", 0, 526.70349616], ["T-LD1-PRO", 208.7665, 208.7665]])
})
test("maintenance search is paginated in the database and covers product codes and names", async () => {
    mock(TransformationConfiguration.findAndCountAll).mockResolvedValue({ rows: [{ ...input, id: 3, revision: 1 }], count: 23 })
    const result = await service.paginatedList({ page: 2, limit: 10 }, "banana")
    expect(result.meta).toEqual({ page: 2, limit: 10, total: 23, totalPages: 3 })
    const query = mock(TransformationConfiguration.findAndCountAll).mock.calls[0][0]
    expect(query.offset).toBe(10)
    expect(query.limit).toBe(10)
    expect(query.where[Op.or]).toEqual(["displayName", "sourceCode", "sourceName", "targetCode", "targetName"].map(field => ({ [field]: { [Op.iLike]: "%banana%" } })))
    expect(TransformationConfiguration.findAll).not.toHaveBeenCalled()
})
test("an individual configuration can be opened directly without a transformation", async () => {
    mock(TransformationConfiguration.findByPk).mockResolvedValue({ ...input, id: 3, revision: 4 })
    // Cada etapa se devuelve con el rendimiento vigente del catálogo, para mostrarlo y verificarlo.
    expect(await service.get(3)).toMatchObject({ id: 3, revision: 4, stages: [{ stage: "reception", templateId: 1, capacityLbPerHour: 20000, inputState: "raw_material", capacityId: 20000, capacityRevision: 2 }] })
    capacities.clear()
    expect((await service.get(3)).stages[0]).toMatchObject({ capacityLbPerHour: null, inputState: null, capacityId: null })
    mock(TransformationConfiguration.findByPk).mockResolvedValue(null)
    await expect(service.get(99)).rejects.toMatchObject({ statusCode: 404 })
})
test("writes configuration and immutable revision together, with an authoritative author", async () => {
    const result = await service.save(undefined, input, 7)
    // Recepción se mide en materia prima: su % no se guarda, lo pone el rendimiento de cada transformación.
    // Las lb/h no se guardan en la configuración: solo la referencia a la plantilla.
    const stored = { ...input, stages: [{ stage: "reception", templateId: 1 }] }
    expect(result).toMatchObject({ id: 1, revision: 1, stages: [{ stage: "reception", templateId: 1, capacityLbPerHour: 20000 }] })
    expect(result.stages[0]).not.toHaveProperty("conversionPercentage")
    expect(TransformationConfiguration.create).toHaveBeenCalledWith(expect.objectContaining({ updatedByUserId: 7, revision: 1 }), { transaction })
    expect(TransformationConfigurationRevision.create).toHaveBeenCalledWith({ configurationId: 1, revision: 1, snapshot: stored, createdByUserId: 7 }, { transaction })
})
test("only intermediate stages keep their own conversion; output-state stages are always 100%", async () => {
    const stages = [
        { stage: "reception" as const, templateId: 1, conversionPercentage: 45 },
        { stage: "washing" as const, templateId: 2, conversionPercentage: 60 },
        { stage: "trimming" as const, templateId: 3, conversionPercentage: 80 },
    ]
    const result = await service.save(undefined, { ...input, stages }, 7)
    expect(result.stages.map(stage => stage.conversionPercentage)).toEqual([undefined, 60, undefined])
    // El estado de medida del catálogo decide si el % propio es obligatorio.
    await expect(service.save(undefined, { ...input, stages: [{ stage: "washing", templateId: 2 }] }, 7))
        .rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_conversion_required" })
})
test("an active configuration requires an active throughput in the line capacity catalog for every stage", async () => {
    capacities.set("1:reception", capacity("raw_material", 20000, false))
    await expect(service.save(undefined, input, 7)).rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_line_capacity_missing", params: { source: "RAW" } })
    capacities.clear()
    await expect(service.save(undefined, input, 7)).rejects.toMatchObject({ key: "errors.transformation_line_capacity_missing" })
    expect(TransformationConfiguration.create).not.toHaveBeenCalled()
    // Desactivar no exige rendimiento: conserva sus referencias.
    await expect(service.save(undefined, { ...input, isActive: false }, 7)).resolves.toMatchObject({ isActive: false })
})
test("the source comes from the source raw material catalog: unknown codes are rejected and code and name are canonical", async () => {
    mock(UnprocessedRawMaterial.findOne).mockResolvedValue({ code: "MP11101", displayName: "PIÑA MD2" })
    const result = await service.save(undefined, { ...input, sourceCode: "mp11101", sourceName: "typed by hand" }, 7)
    expect(result).toMatchObject({ sourceCode: "MP11101", sourceName: "PIÑA MD2" })
    expect(mock(UnprocessedRawMaterial.findOne).mock.calls[0][0].where.logic).toBe("mp11101")
    expect(TransformationConfigurationRevision.create).toHaveBeenCalledWith(expect.objectContaining({ snapshot: expect.objectContaining({ sourceCode: "MP11101", sourceName: "PIÑA MD2" }) }), { transaction })
    jest.clearAllMocks()
    mock(UnprocessedRawMaterial.findOne).mockResolvedValue(null)
    await expect(service.save(undefined, { ...input, sourceCode: "MP1101" }, 7)).rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_source_not_found", params: { code: "MP1101" } })
    expect(TransformationConfiguration.create).not.toHaveBeenCalled()
    expect(TransformationConfigurationRevision.create).not.toHaveBeenCalled()
})
test("a legacy configuration whose source is not in the catalog can only be deactivated without changing its code", async () => {
    mock(UnprocessedRawMaterial.findOne).mockResolvedValue(null)
    const update = jest.fn(async values => ({ id: 1, ...values }))
    mock(TransformationConfiguration.findByPk).mockResolvedValue({ id: 1, revision: 1, sourceCode: "OLD", update })
    await expect(service.save(1, { ...input, sourceCode: "OLD", expectedVersion: 1 }, 7)).rejects.toMatchObject({ key: "errors.transformation_source_not_found" })
    await expect(service.save(1, { ...input, sourceCode: "OTHER", isActive: false, expectedVersion: 1 }, 7)).rejects.toMatchObject({ key: "errors.transformation_source_not_found" })
    await service.save(1, { ...input, sourceCode: "OLD", isActive: false, expectedVersion: 1 }, 7)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ sourceCode: "OLD", isActive: false }), { transaction })
})
test("stale maintenance revisions reject before changing values or history", async () => {
    const update = jest.fn()
    mock(TransformationConfiguration.findByPk).mockResolvedValue({ id: 1, revision: 2, update })
    await expect(service.save(1, { ...input, expectedVersion: 1 }, 7)).rejects.toMatchObject({ statusCode: 409 })
    expect(update).not.toHaveBeenCalled()
    expect(TransformationConfigurationRevision.create).not.toHaveBeenCalled()
})
test("unavailable template cannot be saved as an active configuration", async () => {
    mock(LaborTemplate.findAll).mockResolvedValue([{ id: 1, isActive: false, line: { isActive: true } }])
    await expect(service.save(undefined, input, 7)).rejects.toMatchObject({ key: "errors.transformation_template_unavailable" })
    expect(TransformationConfiguration.create).not.toHaveBeenCalled()
})
test("rate updates require the expected revision and reject future dates", async () => {
    const rate = { gtqPerUsd: 8, source: "Synthetic", rateDate: "2020-01-01", expectedVersion: 0 }
    mock(TransformationExchangeRate.findByPk).mockResolvedValue({ revision: 1 })
    await expect(service.saveRate(rate, 7)).rejects.toMatchObject({ statusCode: 409 })
    await expect(service.saveRate({ ...rate, rateDate: "2999-01-01" }, 7)).rejects.toMatchObject({ key: "errors.transformation_rate_future" })
    expect(TransformationExchangeRate.create).not.toHaveBeenCalled()
})

// Tipo de cambio (decisión del dueño, 2026-11-30): 7–9 GTQ por USD y confirmación si cambia más de 3 %.
describe("exchange rate typo guards", () => {
    const base = { source: "Banguat", rateDate: "2026-11-30", expectedVersion: 1 }
    test.each([78, 0.78, 780, 6.99, 9.01, 0, -7.8])("rejects %p outside 7–9 before touching the database", gtqPerUsd => {
        expect(operationRateSchema.safeParse({ ...base, gtqPerUsd }).success).toBe(false)
    })
    test.each([7, 7.65, 7.8, 8, 9, 7.123456])("accepts %p", gtqPerUsd => {
        expect(operationRateSchema.safeParse({ ...base, gtqPerUsd }).success).toBe(true)
    })
    test("rejects more than six decimals instead of rounding them", () => {
        expect(operationRateSchema.safeParse({ ...base, gtqPerUsd: 7.1234567 }).success).toBe(false)
    })
    test("a jump above 3% (7.80 -> 7.08) needs explicit confirmation and saves nothing without it", async () => {
        const existing = { revision: 1, gtqPerUsd: "7.800000000000", update: jest.fn(async (values: object) => ({ ...values })) }
        mock(TransformationExchangeRate.findByPk).mockResolvedValue(existing)
        await expect(service.saveRate({ ...base, gtqPerUsd: 7.08 }, 7)).rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_rate_large_change",
            params: { previous: 7.8, next: 7.08, changePercent: 9.23, threshold: 3 } })
        expect(existing.update).not.toHaveBeenCalled()
        await service.saveRate({ ...base, gtqPerUsd: 7.08, confirmLargeChange: true }, 7)
        expect(existing.update).toHaveBeenCalledWith(expect.objectContaining({ gtqPerUsd: 7.08, revision: 2 }), { transaction })
        expect(existing.update.mock.calls[0][0]).not.toHaveProperty("confirmLargeChange")
    })
    test("a normal daily move (7.80 -> 7.70, 1.28%) and the first rate ever need no confirmation", async () => {
        const existing = { revision: 1, gtqPerUsd: "7.8", update: jest.fn(async (values: object) => ({ ...values })) }
        mock(TransformationExchangeRate.findByPk).mockResolvedValue(existing)
        await service.saveRate({ ...base, gtqPerUsd: 7.7 }, 7)
        expect(existing.update).toHaveBeenCalled()
        mock(TransformationExchangeRate.findByPk).mockResolvedValue(null)
        mock(TransformationExchangeRate.create).mockImplementation(async values => values)
        await service.saveRate({ ...base, gtqPerUsd: 7.7, expectedVersion: 0 }, 7)
        expect(TransformationExchangeRate.create).toHaveBeenCalled()
    })
    test("exactly 3% is still allowed without confirmation", () => {
        expect(rateChangeNeedsConfirmation(7.8, 8.034)).toBe(false)
        expect(rateChangeNeedsConfirmation(7.8, 8.0341)).toBe(true)
    })
})
