jest.mock("../../../database/connection", () => ({ __esModule: true, default: { transaction: jest.fn(), query: jest.fn(), escape: (value: string) => `'${value}'` } }))
jest.mock("../models/TransformationLineCapacity.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), findOne: jest.fn(), create: jest.fn(), findAndCountAll: jest.fn() } }))
jest.mock("../models/TransformationConfiguration.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../models/LaborTemplate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("./transformationHistory", () => ({ acquireTransformationWriteLock: jest.fn() }))
jest.mock("./transformationRecalculation.service", () => ({ recalculateAffectedTransformations: jest.fn() }))
import sequelize from "../../../database/connection"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import LaborTemplate from "../models/LaborTemplate.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import { lineCapacityService as service } from "./lineCapacity.service"

const m = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx" }
const stored = (values: Record<string, unknown> = {}) => ({
    id: 9, unprocessedRawMaterialId: 3, templateId: 1, stage: "trimming", inputState: "washed", capacityLbPerHour: "350.0000", isActive: true, revision: 1, updatedAt: new Date(0),
    source: { id: 3, code: "MP-PINA-G", displayName: "Piña grande" }, template: { id: 1, code: "REC-AM", displayName: "Recorte AM", isActive: true, line: { displayName: "Recorte", shift: "AM" } },
    get: () => 2, update: jest.fn(), ...values,
})
const input = { unprocessedRawMaterialId: 3, templateId: 1, stage: "trimming" as const, inputState: "washed" as const, capacityLbPerHour: 350, isActive: true }
beforeEach(() => {
    jest.resetAllMocks()
    m(sequelize.transaction).mockImplementation(async operation => operation(transaction))
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue({ id: 3, code: "MP-PINA-G" })
    m(LaborTemplate.findByPk).mockResolvedValue({ id: 1, code: "REC-AM", isActive: true, line: { isActive: true } })
    m(TransformationLineCapacity.findOne).mockResolvedValue(null)
    m(TransformationLineCapacity.create).mockResolvedValue({ ...stored(), id: 9 })
    m(TransformationLineCapacity.findByPk).mockResolvedValue(stored())
    m(TransformationConfiguration.findAll).mockResolvedValue([])
    m(recalculateAffectedTransformations).mockResolvedValue([{}, {}])
})

test("creates one row per source, template and stage, takes the transformation lock first and adopts it in existing transformations", async () => {
    const result = await service.create(input, 7)
    expect(acquireTransformationWriteLock).toHaveBeenCalledWith(transaction)
    expect(TransformationLineCapacity.create).toHaveBeenCalledWith({ ...input, revision: 1, updatedByUserId: 7 }, { transaction })
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith(expect.objectContaining({ kind: "line_capacity", capacityId: 9, sourceId: 3, templateId: 1, stage: "trimming", previousCapacityLbPerHour: null }), { userId: 7, transaction })
    expect(result).toMatchObject({ id: 9, capacityLbPerHour: 350, source: { code: "MP-PINA-G" }, template: { code: "REC-AM", lineName: "Recorte" }, transformationCount: 2, recalculatedTransformations: 2 })
})
test("rejects duplicates, unknown sources and unavailable templates", async () => {
    m(TransformationLineCapacity.findOne).mockResolvedValue({ id: 1 })
    await expect(service.create(input, 7)).rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_line_capacity_exists" })
    m(TransformationLineCapacity.findOne).mockResolvedValue(null)
    m(LaborTemplate.findByPk).mockResolvedValue({ isActive: true, line: { isActive: false } })
    await expect(service.create(input, 7)).rejects.toMatchObject({ key: "errors.transformation_template_unavailable" })
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(null)
    await expect(service.create(input, 7)).rejects.toMatchObject({ key: "errors.transformation_source_not_found" })
    expect(TransformationLineCapacity.create).not.toHaveBeenCalled()
})
test("editing the lb/h increments the revision and recalculates with the previous value in the history", async () => {
    const row = stored()
    m(TransformationLineCapacity.findByPk).mockResolvedValue(row)
    const result = await service.update(9, { inputState: "washed", capacityLbPerHour: 400, isActive: true, expectedVersion: 1 }, 7)
    expect(row.update).toHaveBeenCalledWith({ inputState: "washed", capacityLbPerHour: 400, isActive: true, revision: 2, updatedByUserId: 7 }, { transaction })
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith(expect.objectContaining({ previousCapacityLbPerHour: 350, previousInputState: "washed" }), { userId: 7, transaction })
    expect(result.recalculatedTransformations).toBe(2)
})
test("stale versions and unchanged values write nothing", async () => {
    const row = stored()
    m(TransformationLineCapacity.findByPk).mockResolvedValue(row)
    await expect(service.update(9, { inputState: "washed", capacityLbPerHour: 400, isActive: true, expectedVersion: 5 }, 7)).rejects.toMatchObject({ statusCode: 409 })
    expect((await service.update(9, { inputState: "washed", capacityLbPerHour: 350, isActive: true, expectedVersion: 1 }, 7)).recalculatedTransformations).toBe(0)
    expect(row.update).not.toHaveBeenCalled()
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
})
test("never leaves an active configuration without throughput or without the conversion its new measurement state needs", async () => {
    m(TransformationConfiguration.findAll).mockResolvedValue([
        { displayName: "Piña grande → cuadrado", targetState: "frozen", stages: [{ stage: "trimming", templateId: 1, conversionPercentage: 45 }] },
        { displayName: "Piña grande → rodaja", targetState: "frozen", stages: [{ stage: "trimming", templateId: 1 }] },
    ])
    await expect(service.update(9, { inputState: "washed", capacityLbPerHour: 350, isActive: false, expectedVersion: 1 }, 7))
        .rejects.toMatchObject({ key: "errors.transformation_line_capacity_in_use", params: { names: "Piña grande → cuadrado, Piña grande → rodaja" } })
    await expect(service.update(9, { inputState: "trimmed", capacityLbPerHour: 350, isActive: true, expectedVersion: 1 }, 7))
        .rejects.toMatchObject({ key: "errors.transformation_line_capacity_conversion_missing", params: { names: "Piña grande → rodaja" } })
    // Medida en el estado de salida: 100 %, ninguna necesita % propio.
    await expect(service.update(9, { inputState: "frozen", capacityLbPerHour: 350, isActive: true, expectedVersion: 1 }, 7)).resolves.toMatchObject({ recalculatedTransformations: 2 })
})
