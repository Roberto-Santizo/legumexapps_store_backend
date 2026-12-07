import "reflect-metadata"
jest.mock("../models/ProcessingCost.model", () => ({ __esModule: true, default: { findOne: jest.fn(), create: jest.fn(), sequelize: { transaction: jest.fn() } } }))
jest.mock("../models/ProcessingCostTranslation.model", () => ({ __esModule: true, default: { findOrCreate: jest.fn() } }))
jest.mock("../models/ProcessingCostRevision.model", () => ({ __esModule: true, default: { max: jest.fn(), create: jest.fn(), findAll: jest.fn() } }))
jest.mock("../../accessControl/user/models/User.model", () => ({ __esModule: true, default: {} }))

import ProcessingCost from "../models/ProcessingCost.model"
import Translation from "../models/ProcessingCostTranslation.model"
import Revision from "../models/ProcessingCostRevision.model"
import { processingCostService as service } from "./processingCost.service"
import { NotFoundError } from "../../../shared/errors/AppError"
import { Op } from "sequelize"

const find = ProcessingCost.findOne as jest.Mock
const create = ProcessingCost.create as jest.Mock
const history = Revision.create as jest.Mock
const max = Revision.max as jest.Mock
const translate = Translation.findOrCreate as jest.Mock
const transaction = { LOCK: { UPDATE: "UPDATE" } }
const actor = 42
const input = { displayName: "Energía", value: 0.15, calculationType: "per_weight" as const }
let row: any
let duplicate: any

beforeEach(() => {
    jest.resetAllMocks()
    row = { id: 1, ...input, currency: "USD", valueGtq: null, isActive: true, code: null, costType: "manufacturing", translations: [] }
    duplicate = null
    row.update = jest.fn(async (changes: any) => Object.assign(row, changes))
    find.mockImplementation(async (options: any) => options.where.id === 1 ? row : options.where.code ? duplicate : null)
    create.mockImplementation(async (data: any) => { Object.assign(row, data); return row })
    ;(ProcessingCost.sequelize!.transaction as jest.Mock).mockImplementation(async work => work(transaction))
    max.mockResolvedValue(null)
    translate.mockImplementation(async () => [{ update: jest.fn(async (data: any) => { row.translations = [{ language: "en", ...data }] }) }])
})

test("creates a before=null revision with trusted actor, reason and the same transaction", async () => {
    const saved = await service.createProcessingCost({ ...input, currency: "GTQ", value: 0.18521076, code: "CV-002", costType: "sales", reason: "Initial rate" }, actor)
    expect(saved).toBe(row)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ code: "CV-002", costType: "sales", valueGtq: "0.18521076", value: 0.1852 }), { transaction })
    expect(history).toHaveBeenCalledWith(expect.objectContaining({ processingCostId: 1, revision: 1, before: null, createdById: actor, reason: "Initial rate", after: expect.objectContaining({ valueGtq: "0.185210760000", value: "0.185200000000" }) }), { transaction })
})

test("defaults percentage classification to other and per-weight classification to manufacturing", async () => {
    await service.createProcessingCost(input, actor)
    expect(row).toMatchObject({ costType: "manufacturing", code: null, currency: "USD", valueGtq: null })
    await service.createProcessingCost({ ...input, value: 2, calculationType: "percentage" }, actor)
    expect(row.costType).toBe("other")
})

test("rejects duplicate active codes before any write", async () => {
    duplicate = { id: 9 }
    await expect(service.createProcessingCost({ ...input, code: "CF-001" }, actor)).rejects.toMatchObject({ statusCode: 409, message: "errors.processing_cost_duplicate_code" })
    expect(create).not.toHaveBeenCalled()
    expect(history).not.toHaveBeenCalled()
})

test("preserves English translations and audits their changes within the transaction", async () => {
    await service.createProcessingCost({ ...input, translations: { en: { displayName: "Energy" } } }, actor)
    expect(translate).toHaveBeenCalledWith(expect.objectContaining({ defaults: { processingCostId: 1, language: "en", displayName: "Energy" }, transaction }))
    expect(history.mock.calls[0][0].after.translations).toEqual([{ language: "en", displayName: "Energy" }])
    history.mockClear()
    await service.updateProcessingCost(1, { ...input, translations: { en: { displayName: "Updated energy" } } }, actor)
    expect(history.mock.calls[0][0]).toMatchObject({ before: { translations: [{ language: "en", displayName: "Energy" }] }, after: { translations: [{ language: "en", displayName: "Updated energy" }] } })
})

test("does not touch translations when English is absent", async () => {
    await service.createProcessingCost(input, actor)
    expect(translate).not.toHaveBeenCalled()
})

// The GTQ source is stored exactly (the schema already limits it to 12 decimals); only the legacy mirror is rounded.
test.each([
    [0.000049995, "0.000049995", 0], [0.123449999, "0.123449999", 0.1234], [0.234444, "0.234444", 0.2344], [0.000000000001, "0.000000000001", 0],
])("keeps the exact GTQ source %s and only rounds the legacy four-decimal mirror", async (value, exact, mirror) => {
    await service.createProcessingCost({ ...input, value, currency: "GTQ" }, actor)
    // La fuente GTQ viaja como texto exacto al DECIMAL; el espejo de cuatro decimales es solo para lectores antiguos.
    expect(row).toMatchObject({ currency: "GTQ", valueGtq: exact, value: mirror })
    expect(history.mock.calls[0][0].after.valueGtq).toBe(value.toFixed(12))
})

test("an unchanged save or a reason alone creates no revision and does not touch updatedAt", async () => {
    row.value = "0.1500"
    await service.updateProcessingCost(1, { ...input, reason: "This is not a change" }, actor)
    expect(row.update).not.toHaveBeenCalled()
    expect(history).not.toHaveBeenCalled()
    expect(max).not.toHaveBeenCalled()
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ transaction, lock: { level: "UPDATE", of: ProcessingCost } }))
})

test("a change beyond the fourth decimal is a real change (it used to be rounded away silently)", async () => {
    await service.updateProcessingCost(1, { ...input, value: 0.150001 }, actor)
    expect(row.value).toBe(0.150001)
    expect(history.mock.calls[0][0]).toMatchObject({ before: { value: "0.150000000000" }, after: { value: "0.150001000000" } })
})

test("the same English translation is also a no-op", async () => {
    row.translations = [{ language: "en", displayName: "Energy" }]
    await service.updateProcessingCost(1, { ...input, translations: { en: { displayName: "Energy" } } }, actor)
    expect(history).not.toHaveBeenCalled()
})

test("preserves the exact GTQ source without requiring currency on edit; percentage clears GTQ", async () => {
    row.currency = "GTQ"; row.valueGtq = "0.18521076"; row.value = "0.1852"
    max.mockResolvedValue(3)
    await service.updateProcessingCost(1, { value: 0.17521076, calculationType: "per_weight", reason: "Lower commission" }, actor)
    expect(history.mock.calls[0][0]).toMatchObject({ revision: 4, reason: "Lower commission", before: { valueGtq: "0.185210760000" }, after: { valueGtq: "0.175210760000", currency: "GTQ" } })
    await service.updateProcessingCost(1, { value: 2, calculationType: "percentage" }, actor)
    expect(row).toMatchObject({ currency: "USD", valueGtq: null, value: 2 })
})

test("omitted classification is preserved, existing code is allowed, explicit null clears it", async () => {
    row.code = "CF-001"; row.costType = "sales"
    await service.updateProcessingCost(1, { value: 1, calculationType: "per_weight", code: "CF-001" }, actor)
    expect(find).toHaveBeenCalledWith({ where: { code: "CF-001", isActive: true, id: { [Op.ne]: 1 } }, transaction })
    expect(row).toMatchObject({ costType: "sales" })
    await service.updateProcessingCost(1, { value: 1, calculationType: "per_weight", code: null }, actor)
    expect(row).toMatchObject({ code: null, costType: "sales" })
})

test.each([
    { displayName: "Changed name" }, { code: "CF-003" }, { costType: "other" as const }, { isActive: false },
])("audits a real non-numeric change %o", async change => {
    await service.updateProcessingCost(1, { ...input, ...change }, actor)
    expect(history).toHaveBeenCalledTimes(1)
    expect(history.mock.calls[0][0].after).toMatchObject(change)
})

test("deactivation and activation are audited; repeated status writes are no-ops", async () => {
    await service.deleteProcessingCost(1, actor, "Retired")
    expect(history.mock.calls[0][0]).toMatchObject({ before: { isActive: true }, after: { isActive: false }, reason: "Retired" })
    await service.deleteProcessingCost(1, actor)
    expect(history).toHaveBeenCalledTimes(1)
    await service.setProcessingCostStatus(1, true, actor, "Restored")
    expect(history.mock.calls[1][0]).toMatchObject({ before: { isActive: false }, after: { isActive: true }, reason: "Restored" })
})

test("reactivation checks the code against active costs", async () => {
    row.isActive = false; row.code = "CF-001"; duplicate = { id: 9 }
    await expect(service.setProcessingCostStatus(1, true, actor)).rejects.toMatchObject({ statusCode: 409 })
    expect(row.update).not.toHaveBeenCalled()
})

test("revision failures propagate out of the managed transaction", async () => {
    history.mockRejectedValue(new Error("history failed"))
    await expect(service.createProcessingCost(input, actor)).rejects.toThrow("history failed")
    await expect(service.updateProcessingCost(1, { ...input, value: 2 }, actor)).rejects.toThrow("history failed")
    await expect(service.deleteProcessingCost(1, actor)).rejects.toThrow("history failed")
})

test("unknown costs reject reads, edits, status writes and history", async () => {
    await expect(service.getProcessingCostById(999)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.updateProcessingCost(999, input, actor)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.deleteProcessingCost(999, actor)).rejects.toBeInstanceOf(NotFoundError)
    await expect(service.getProcessingCostRevisions(999)).rejects.toBeInstanceOf(NotFoundError)
})

test("inactive costs retain readable history and expose only the author's id and name", async () => {
    row.isActive = false
    ;(Revision.findAll as jest.Mock).mockResolvedValue([])
    await service.getProcessingCostRevisions(1)
    expect(Revision.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { processingCostId: 1 }, order: [["revision", "DESC"]], include: [expect.objectContaining({ as: "createdBy", attributes: ["id", "name"] })] }))
})

// Por pallet = solo Costo Distribución (decisión del dueño, 2026-11-30): se cobra únicamente si no es Ex Works.
describe("per-pallet classification", () => {
    const pallet = { displayName: "In & Out", value: 831.88546, calculationType: "per_pallet" as const, currency: "GTQ" as const }
    test("defaults to distribution", async () => {
        await service.createProcessingCost(pallet, actor)
        expect(create).toHaveBeenCalledWith(expect.objectContaining({ costType: "distribution", valueGtq: "831.88546" }), { transaction })
    })
    test.each(["manufacturing", "sales", "other"] as const)("rejects %s on create before any write", async costType => {
        await expect(service.createProcessingCost({ ...pallet, costType }, actor)).rejects.toMatchObject({ statusCode: 422, key: "errors.processing_cost_per_pallet_distribution_only" })
        expect(create).not.toHaveBeenCalled()
        expect(history).not.toHaveBeenCalled()
    })
    test("turning a manufacturing per-pound cost into per-pallet without reclassifying it is rejected", async () => {
        await expect(service.updateProcessingCost(1, { value: 10, calculationType: "per_pallet" }, actor)).rejects.toMatchObject({ key: "errors.processing_cost_per_pallet_distribution_only" })
        expect(row.update).not.toHaveBeenCalled()
        await service.updateProcessingCost(1, { value: 10, calculationType: "per_pallet", costType: "distribution" }, actor)
        expect(row).toMatchObject({ calculationType: "per_pallet", costType: "distribution" })
    })
})
