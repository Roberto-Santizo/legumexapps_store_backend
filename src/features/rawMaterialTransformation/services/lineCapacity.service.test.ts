jest.mock("../../../database/connection", () => ({ __esModule: true, default: { transaction: jest.fn(), query: jest.fn(), escape: (value: string) => `'${value}'` } }))
jest.mock("../models/LineSkuCapacity.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), findOne: jest.fn(), findAll: jest.fn(), create: jest.fn(), findAndCountAll: jest.fn() } }))
jest.mock("../models/TransformationConfiguration.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../models/LaborTemplate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))
jest.mock("./transformationHistory", () => ({ acquireTransformationWriteLock: jest.fn() }))
jest.mock("./transformationRecalculation.service", () => ({ recalculateAffectedTransformations: jest.fn() }))
import sequelize from "../../../database/connection"
import LineSkuCapacity from "../models/LineSkuCapacity.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import LaborTemplate from "../models/LaborTemplate.model"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import { lineCapacityService as service } from "./lineCapacity.service"

const m = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx" }
const extras: Record<string, unknown> = { skuName: "PIÑA MD2 CONGELADA CHUNKS", skuKind: "processed", transformationCount: 2 }
const stored = (values: Record<string, unknown> = {}) => ({
    id: 9, templateId: 1, skuCode: "PCS1020102", capacityLbPerHour: "2200.0000", isPrimary: false, isActive: true, revision: 1, updatedAt: new Date(0),
    template: { id: 1, code: "MOD-1PIQ1A", displayName: "LINEA DIRECTA IQF1 AM PROCESO", isActive: true, line: { code: "1PIQ1A", displayName: "LINEA DIRECTA IQF1 AM PROCESO", shift: "AM" } },
    get: (key: string) => extras[key], update: jest.fn(async function (this: Record<string, unknown>, values: Record<string, unknown>) { Object.assign(this, values) }), ...values,
})
const input = { templateId: 1, skuCode: "PCS1020102", capacityLbPerHour: 2200, isPrimary: false, isActive: true }
beforeEach(() => {
    jest.resetAllMocks()
    m(sequelize.transaction).mockImplementation(async operation => operation(transaction))
    m(LaborTemplate.findByPk).mockResolvedValue({ id: 1, code: "MOD-1PIQ1A", isActive: true, line: { isActive: true } })
    m(LineSkuCapacity.findOne).mockResolvedValue(null)
    m(LineSkuCapacity.findAll).mockResolvedValue([])
    m(LineSkuCapacity.create).mockResolvedValue({ ...stored(), id: 9 })
    m(LineSkuCapacity.findByPk).mockResolvedValue(stored())
    m(TransformationConfiguration.findAll).mockResolvedValue([])
    m(recalculateAffectedTransformations).mockResolvedValue([{}, {}])
})

test("creates one row per line (template) and SKU, takes the transformation lock first and adopts it in existing transformations", async () => {
    const result = await service.create({ ...input, skuCode: " pcs1020102 " }, 7)
    expect(acquireTransformationWriteLock).toHaveBeenCalledWith(transaction)
    // El código de SKU se guarda en mayúsculas y sin espacios.
    expect(LineSkuCapacity.create).toHaveBeenCalledWith({ ...input, revision: 1, updatedByUserId: 7 }, { transaction })
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith({ kind: "line_capacity", capacityId: 9, templateId: 1, skuCode: "PCS1020102", previousCapacityLbPerHour: null }, { userId: 7, transaction })
    expect(result).toMatchObject({ id: 9, skuCode: "PCS1020102", skuName: "PIÑA MD2 CONGELADA CHUNKS", skuKind: "processed", capacityLbPerHour: 2200,
        template: { code: "MOD-1PIQ1A", lineCode: "1PIQ1A" }, transformationCount: 2, recalculatedTransformations: 2 })
})
test("rejects duplicates and unavailable templates", async () => {
    m(LineSkuCapacity.findOne).mockResolvedValue({ id: 1 })
    await expect(service.create(input, 7)).rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_line_capacity_exists", params: { template: "MOD-1PIQ1A", sku: "PCS1020102" } })
    m(LineSkuCapacity.findOne).mockResolvedValue(null)
    m(LaborTemplate.findByPk).mockResolvedValue({ isActive: true, line: { isActive: false } })
    await expect(service.create(input, 7)).rejects.toMatchObject({ key: "errors.transformation_template_unavailable" })
    expect(LineSkuCapacity.create).not.toHaveBeenCalled()
})
test("editing the lb/h increments the revision and recalculates with the previous value in the history", async () => {
    const row = stored()
    m(LineSkuCapacity.findByPk).mockResolvedValue(row)
    const result = await service.update(9, { capacityLbPerHour: 2500, isPrimary: false, isActive: true, expectedVersion: 1 }, 7)
    expect(row.update).toHaveBeenCalledWith({ capacityLbPerHour: 2500, isPrimary: false, isActive: true, revision: 2, updatedByUserId: 7 }, { transaction })
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith(expect.objectContaining({ previousCapacityLbPerHour: 2200, skuCode: "PCS1020102" }), { userId: 7, transaction })
    expect(result.recalculatedTransformations).toBe(2)
})
test("stale versions and unchanged values write nothing", async () => {
    const row = stored()
    m(LineSkuCapacity.findByPk).mockResolvedValue(row)
    await expect(service.update(9, { capacityLbPerHour: 2500, isPrimary: false, isActive: true, expectedVersion: 5 }, 7)).rejects.toMatchObject({ statusCode: 409 })
    expect((await service.update(9, { capacityLbPerHour: 2200, isPrimary: false, isActive: true, expectedVersion: 1 }, 7)).recalculatedTransformations).toBe(0)
    expect(row.update).not.toHaveBeenCalled()
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
})
test("marking the primary line clears it on the other lines of the same SKU without recalculating", async () => {
    const row = stored(), other = stored({ id: 10, templateId: 2, isPrimary: true, revision: 4 })
    m(LineSkuCapacity.findByPk).mockResolvedValue(row)
    m(LineSkuCapacity.findAll).mockResolvedValue([other])
    await service.update(9, { capacityLbPerHour: 2200, isPrimary: true, isActive: true, expectedVersion: 1 }, 7)
    expect(row.update).toHaveBeenCalledWith(expect.objectContaining({ isPrimary: true, revision: 2 }), { transaction })
    expect(m(LineSkuCapacity.findAll).mock.calls[0][0].where).toMatchObject({ skuCode: "PCS1020102", isPrimary: true })
    expect(other.update).toHaveBeenCalledWith({ isPrimary: false, revision: 5, updatedByUserId: 7 }, { transaction })
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
})
test("never leaves an active route without throughput", async () => {
    m(TransformationConfiguration.findAll).mockResolvedValue([{ displayName: "Piña MD2 → chunks" }, { displayName: "Piña MD2 → chunks IQF3" }])
    await expect(service.update(9, { capacityLbPerHour: 2200, isPrimary: false, isActive: false, expectedVersion: 1 }, 7))
        .rejects.toMatchObject({ key: "errors.transformation_line_capacity_in_use", params: { names: "Piña MD2 → chunks, Piña MD2 → chunks IQF3" } })
    // Busca las rutas por su SKU de salida y la plantilla.
    const query = m(TransformationConfiguration.findAll).mock.calls[0][0].where
    const where = JSON.stringify(Object.getOwnPropertySymbols(query).map(symbol => query[symbol]))
    expect(where).toContain("targetCode")
    expect(where).toContain("'PCS1020102'")
})
