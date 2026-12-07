jest.mock("../../../database/connection", () => ({ __esModule: true, default: { transaction: jest.fn(), query: jest.fn() } }))
jest.mock("../models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findOne: jest.fn(), findByPk: jest.fn(), create: jest.fn() } }))
jest.mock("./transformationHistory", () => ({ acquireTransformationWriteLock: jest.fn() }))
jest.mock("../../rawMaterial/models/RawMaterial.model", () => ({ __esModule: true, default: { update: jest.fn() } }))
jest.mock("./transformationRecalculation.service", () => ({ recalculateAffectedTransformations: jest.fn() }))

import sequelize from "../../../database/connection"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { acquireTransformationWriteLock } from "./transformationHistory"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import { unprocessedRawMaterialService as service } from "./unprocessedRawMaterial.service"

const m = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx", LOCK: { UPDATE: "UPDATE" } }
const savedAt = new Date("2026-11-23T15:00:00.000Z")

function row(values: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { id: 3, code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: "0.300000000000", yieldPercentage: "50.0000", ingredientType: "fruit", updatedAt: savedAt, transformationCount: 2, ...values }
    return { ...data, get: (key: string) => data[key], update: jest.fn() }
}

beforeEach(() => {
    jest.resetAllMocks()
    m(sequelize.transaction).mockImplementation(async (operation: (tx: unknown) => unknown) => operation(transaction))
})

test("changing the cost recalculates every transformation of the source inside the locked transaction", async () => {
    const source = row()
    m(UnprocessedRawMaterial.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => options?.transaction ? source : row({ costPerPound: "0.360000000000" }))
    m(recalculateAffectedTransformations).mockResolvedValue([{ transformationId: 1 }, { transformationId: 2 }])
    const result = await service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.36, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1)
    expect(acquireTransformationWriteLock).toHaveBeenCalledWith(transaction)
    expect(UnprocessedRawMaterial.findByPk).toHaveBeenCalledWith(3, { transaction, lock: "UPDATE" })
    expect(source.update).toHaveBeenCalledWith({ displayName: "PIÑA MD2", costPerPound: 0.36, yieldPercentage: "50.0000", ingredientType: "fruit" }, { transaction })
    // El motor compartido recibe el costo anterior para registrar el motivo y el autor.
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith({ kind: "source_cost", sourceId: 3, previousCostPerPound: "0.300000000000", previousYieldPercentage: "50.0000" }, { userId: 1, transaction })
    expect(result).toMatchObject({ code: "PIN-MD2", costPerPound: 0.36, transformationCount: 2, recalculatedTransformations: 2 })
})

test("changing only the recovery yield recalculates every transformation of the source", async () => {
    const source = row()
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(source)
    m(recalculateAffectedTransformations).mockResolvedValue([{ transformationId: 1 }])
    const result = await service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.3, ingredientType: "fruit", yieldPercentage: 45, expectedUpdatedAt: savedAt.toISOString() }, 1)
    expect(source.update).toHaveBeenCalledWith({ displayName: "PIÑA MD2", costPerPound: "0.300000000000", yieldPercentage: 45, ingredientType: "fruit" }, { transaction })
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith({ kind: "source_cost", sourceId: 3, previousCostPerPound: "0.300000000000", previousYieldPercentage: "50.0000" }, { userId: 1, transaction })
    expect(result.recalculatedTransformations).toBe(1)
})
test("a legacy source without recovery yield recalculates when the yield is first entered", async () => {
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(row({ yieldPercentage: null }))
    m(recalculateAffectedTransformations).mockResolvedValue([])
    await service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.3, ingredientType: "fruit", yieldPercentage: 45, expectedUpdatedAt: savedAt.toISOString() }, 1)
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith(expect.objectContaining({ previousYieldPercentage: null }), { userId: 1, transaction })
})
test("renaming without changing the cost or the yield does not recalculate anything", async () => {
    const source = row()
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(source)
    const result = await service.update(3, { displayName: "PIÑA MD2 FRESCA", costPerPound: 0.3, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1)
    expect(source.update).toHaveBeenCalledWith({ displayName: "PIÑA MD2 FRESCA", costPerPound: "0.300000000000", yieldPercentage: "50.0000", ingredientType: "fruit" }, { transaction })
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
    expect(result.recalculatedTransformations).toBe(0)
})

test("R5: renaming keeps every digit of a stored cost the form read back as a shortened Number, and recalculates nothing", async () => {
    for (const stored of ["33333.333333333333", "99999.123456789012"]) {
        const source = row({ costPerPound: stored, yieldPercentage: "100.0000" })
        m(UnprocessedRawMaterial.findByPk).mockResolvedValue(source)
        await service.update(3, { displayName: "NUEVO NOMBRE", costPerPound: Number(stored), ingredientType: "fruit", yieldPercentage: 100, expectedUpdatedAt: savedAt.toISOString() }, 1)
        expect(source.update).toHaveBeenCalledWith({ displayName: "NUEVO NOMBRE", costPerPound: stored, yieldPercentage: "100.0000", ingredientType: "fruit" }, { transaction })
    }
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
})

test("a stale form (someone saved after it was opened) gets 409 and writes nothing", async () => {
    const source = row({ updatedAt: new Date("2026-11-23T16:00:00.000Z") })
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(source)
    await expect(service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.36, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1))
        .rejects.toMatchObject({ statusCode: 409, key: "errors.unprocessed_raw_material_version_conflict" })
    expect(source.update).not.toHaveBeenCalled()
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
})

test("a failed recalculation propagates so the transaction rolls back the source cost too", async () => {
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(row())
    m(recalculateAffectedTransformations).mockRejectedValue(new Error("synthetic failure"))
    await expect(service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.36, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1)).rejects.toThrow("synthetic failure")
})

test("404 for an unknown source", async () => {
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(null)
    await expect(service.update(9, { displayName: "X", costPerPound: 1, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1)).rejects.toMatchObject({ statusCode: 404 })
    await expect(service.get(9)).rejects.toMatchObject({ statusCode: 404 })
})

test("codes are unique without distinguishing case", async () => {
    m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 1 })
    await expect(service.create({ code: "pin-md2", displayName: "PIÑA", costPerPound: 0.3, ingredientType: "fruit", yieldPercentage: 50 })).rejects.toMatchObject({ statusCode: 409, key: "errors.unprocessed_raw_material_code_exists" })
    expect(UnprocessedRawMaterial.create).not.toHaveBeenCalled()
    m(UnprocessedRawMaterial.findOne).mockResolvedValue(null)
    m(UnprocessedRawMaterial.create).mockResolvedValue({ id: 4 })
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(row({ id: 4, code: "MAN-001", transformationCount: 0 }))
    expect(await service.create({ code: "MAN-001", displayName: "MANGO", costPerPound: 1, ingredientType: "fruit", yieldPercentage: 60 })).toMatchObject({ id: 4, transformationCount: 0 })
    expect(UnprocessedRawMaterial.create).toHaveBeenCalledWith({ code: "MAN-001", displayName: "MANGO", costPerPound: 1, ingredientType: "fruit", yieldPercentage: 60 }, { transaction })
})

test("changing the type updates the processed raw materials of the source and recalculates nothing (2026-12-03)", async () => {
    const source = row()
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue(source)
    const RawMaterial = jest.requireMock("../../rawMaterial/models/RawMaterial.model").default
    const result = await service.update(3, { displayName: "PIÑA MD2", costPerPound: 0.3, ingredientType: "pulp", yieldPercentage: 50, expectedUpdatedAt: savedAt.toISOString() }, 1)
    expect(source.update).toHaveBeenCalledWith(expect.objectContaining({ ingredientType: "pulp" }), { transaction })
    expect(RawMaterial.update).toHaveBeenCalledWith({ ingredientType: "pulp" }, expect.objectContaining({ transaction }))
    expect(recalculateAffectedTransformations).not.toHaveBeenCalled()
    expect(result).toMatchObject({ recalculatedTransformations: 0 })
})
