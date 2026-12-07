jest.mock("../../../database/connection", () => ({ __esModule: true, default: { transaction: jest.fn(), query: jest.fn() } }))
jest.mock("../../rawMaterial/models/RawMaterial.model", () => ({ __esModule: true, default: { findOne: jest.fn(), findByPk: jest.fn(), create: jest.fn(), update: jest.fn() } }))
jest.mock("../../rawMaterial/models/RawMaterialTranslation.model", () => ({ __esModule: true, default: { findOne: jest.fn(), create: jest.fn() } }))
jest.mock("../models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findOne: jest.fn(), findByPk: jest.fn(), create: jest.fn(), destroy: jest.fn(), findAll: jest.fn() } }))
jest.mock("../models/RawMaterialTransformation.model", () => ({ __esModule: true, default: { findByPk: jest.fn(), findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), count: jest.fn() } }))
jest.mock("../models/RawMaterialTransformationCost.model", () => ({ __esModule: true, default: { bulkCreate: jest.fn(), destroy: jest.fn(), findAll: jest.fn() } }))
jest.mock("../models/RawMaterialTransformationRevision.model", () => ({ __esModule: true, default: { create: jest.fn() } }))
jest.mock("./transformationRecalculation.service", () => ({ recalculateAffectedTransformations: jest.fn() }))
jest.mock("../../unit/services/unit.service", () => ({ __esModule: true, unitService: { findOrCreatePoundUnit: jest.fn() } }))

import { Op } from "sequelize"
import sequelize from "../../../database/connection"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTranslation from "../../rawMaterial/models/RawMaterialTranslation.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import { unitService } from "../../unit/services/unit.service"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"
import { rawMaterialTransformationService as service } from "./rawMaterialTransformation.service"
import type { SaveRawMaterialTransformationInput } from "../schemas/rawMaterialTransformation.schema"

const m = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx", LOCK: { UPDATE: "UPDATE" } }

const input: SaveRawMaterialTransformationInput = {
    unprocessedCode: "BAN-001", unprocessedName: "BANANO", processedCode: "BAN-P-001", processedName: "BANANO PROCESADO",
    processedNameEn: "PROCESSED BANANA", ingredientType: "fruit",
    inputCostPerPound: 0.06797385620915032, freightPerPound: 0, yieldPercentage: 45,
    costs: [
        { category: "direct_labor", conceptName: "LAVADO", amount: 0.0051201704489003295, costBasis: "per_processed_pound" },
        { category: "packaging", conceptName: "BOLSA", amount: 0.1085, costBasis: "per_unit", poundsPerUnit: 20 },
    ],
}

function detailRow(overrides: Record<string, unknown> = {}) {
    return {
        id: 5, unprocessedRawMaterialId: 3, processedRawMaterialId: 9,
        unprocessedRawMaterial: { id: 3, code: "BAN-001", displayName: "BANANO", costPerPound: "0.067973856209" },
        processedRawMaterial: { id: 9, code: "BAN-P-001", displayName: "BANANO PROCESADO", isActive: true, costPerUnit: "0.1616", ingredientType: "fruit", translations: [{ language: "en", displayName: "PROCESSED BANANA" }] },
        freightPerPound: "0", yieldPercentage: "45.0000",
        inputCostUsdPerPound: "0.067973856209", freightUsdPerPound: "0", rawMaterialCostUsd: "0.151053013798",
        directLaborCostUsd: "0.005120170449", packagingCostUsd: "0.005425", otherCostUsd: "0", processedCostUsd: "0.161598184247",
        costs: [
            { id: 2, category: "packaging", conceptName: "BOLSA", amount: "0.1085", costBasis: "per_unit", poundsPerUnit: "20.0000", costUsdPerProcessedPound: "0.005425", sortOrder: 1 },
            { id: 1, category: "direct_labor", conceptName: "LAVADO", amount: "0.0051201704489", costBasis: "per_processed_pound", poundsPerUnit: null, costUsdPerProcessedPound: "0.005120170449", sortOrder: 0 },
        ],
        createdAt: new Date("2026-10-14T00:00:00Z"), updatedAt: new Date("2026-10-14T00:00:00Z"),
        ...overrides,
    }
}

beforeEach(() => {
    jest.resetAllMocks()
    m(sequelize.transaction).mockImplementation(async (operation: (tx: unknown) => unknown) => operation(transaction))
    m(unitService.findOrCreatePoundUnit).mockResolvedValue({ id: 4 })
    m(RawMaterial.findOne).mockResolvedValue(null)
    m(RawMaterial.create).mockResolvedValue({ id: 9 })
    m(RawMaterialTranslation.findOne).mockResolvedValue(null)
    // El origen ya existe en su catálogo con el mismo costo que envía el formulario.
    m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, code: "BAN-001", costPerPound: "0.067973856209", yieldPercentage: "45.0000", update: jest.fn() })
    m(RawMaterialTransformation.create).mockResolvedValue({ id: 5, revision: 0, update: jest.fn() })
    m(RawMaterialTransformation.count).mockResolvedValue(0)
    // findByPk sin transacción = lectura final del detalle.
    m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => (options?.transaction ? null : detailRow()))
})

test("manual recalculation delegates to the shared recalculation engine with its author", async () => {
    m(recalculateAffectedTransformations).mockResolvedValue([{ transformationId: 5 }])
    await service.recalculateTransformation(5, 1)
    expect(recalculateAffectedTransformations).toHaveBeenCalledWith({ kind: "manual", transformationId: 5 }, { userId: 1, transaction })
    m(recalculateAffectedTransformations).mockResolvedValue([])
    await expect(service.recalculateTransformation(9, 1)).rejects.toMatchObject({ statusCode: 404 })
})

test("legacy detail retains a null quantity instead of inventing an input weight", async () => {
    expect((await service.getTransformationById(5)).quantitySnapshot).toBeNull()
})

describe("createTransformation", () => {
    test("saves the same quantity estimate returned by preview and reads the saved snapshot", async () => {
        const values = { ...input, inputQuantityPounds: 10000 }
        const preview = await service.previewTransformation(values)
        m(RawMaterialTransformation.findByPk).mockResolvedValue(detailRow({ quantitySnapshot: preview.quantitySnapshot }))
        const result = await service.createTransformation(values, 1)
        expect(RawMaterialTransformation.create).toHaveBeenCalledWith(expect.objectContaining({ quantitySnapshot: preview.quantitySnapshot }), { transaction })
        expect(result.quantitySnapshot).toEqual(preview.quantitySnapshot)
        expect(result.quantitySnapshot?.inputQuantityPounds).toBe(10000)
    })
    test("one transaction: write lock, existing source, catalog raw material with the exact 12-decimal cost, transformation and its cost lines", async () => {
        const result = await service.createTransformation(input, 1)

        expect(sequelize.transaction).toHaveBeenCalledTimes(1)
        expect(sequelize.query).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(:namespace, :key)", expect.objectContaining({ transaction }))
        expect(UnprocessedRawMaterial.create).not.toHaveBeenCalled()
        expect(RawMaterial.create).toHaveBeenCalledWith(expect.objectContaining({
            code: "BAN-P-001", displayName: "BANANO PROCESADO", ingredientType: "fruit", costPerUnit: "0.161598184247", costUnitId: 4, urlSlug: expect.any(String),
        }), { transaction })
        expect(RawMaterialTranslation.create).toHaveBeenCalledWith({ rawMaterialId: 9, language: "en", displayName: "PROCESSED BANANA" }, { transaction })
        expect(RawMaterialTransformation.create).toHaveBeenCalledWith(expect.objectContaining({
            unprocessedRawMaterialId: 3, processedRawMaterialId: 9, yieldPercentage: "45.0000", freightPerPound: 0,
            rawMaterialCostUsd: "0.151053013798", packagingCostUsd: "0.005425", processedCostUsd: "0.161598184247",
        }), { transaction })
        expect(RawMaterialTransformationCost.bulkCreate).toHaveBeenCalledWith([
            expect.objectContaining({ transformationId: 5, conceptName: "LAVADO", sortOrder: 0, poundsPerUnit: null }),
            expect.objectContaining({ transformationId: 5, conceptName: "BOLSA", sortOrder: 1, poundsPerUnit: 20, costUsdPerProcessedPound: "0.005425" }),
        ], { transaction })
        expect(RawMaterialTransformation.findAll).not.toHaveBeenCalled()
        // Historial: revisión 1 con su autor, motivo y desglose completo.
        expect(RawMaterialTransformationRevision.create).toHaveBeenCalledWith(expect.objectContaining({
            transformationId: 5, revision: 1, trigger: "create", createdByUserId: 1, previousCatalogCostPerPound: null, catalogCostPerPound: "0.161598184247",
            snapshot: expect.objectContaining({ source: expect.objectContaining({ code: "BAN-001" }), costs: expect.arrayContaining([expect.objectContaining({ conceptName: "BOLSA" })]) }),
        }), { transaction })
        // Detalle con DECIMAL convertidos a número y costos ordenados por categoría.
        expect(result.processedCostUsd).toBe(0.161598184247)
        expect(result.processedNameEn).toBe("PROCESSED BANANA")
        expect(result.costs.map(cost => cost.conceptName)).toEqual(["LAVADO", "BOLSA"])
        expect(result.costs[1].poundsPerUnit).toBe(20)
    })

    test("an existing catalog raw material without transformation is linked only when the form confirms it", async () => {
        const rawMaterialUpdate = jest.fn()
        m(RawMaterial.findOne).mockResolvedValue({ id: 9, code: "BAN-P-001", update: rawMaterialUpdate })
        m(RawMaterialTransformation.findOne).mockResolvedValue(null)
        await service.createTransformation({ ...input, processedCode: "ban-p-001", linkExistingRawMaterial: true }, 1)
        expect(RawMaterial.create).not.toHaveBeenCalled()
        // Conserva el código del catálogo tal como está escrito y toma el costo calculado.
        expect(rawMaterialUpdate).toHaveBeenCalledWith(expect.objectContaining({ code: "BAN-P-001", costPerUnit: "0.161598184247", costUnitId: 4 }), { transaction })
        expect(RawMaterialTransformation.create).toHaveBeenCalledWith(expect.objectContaining({ processedRawMaterialId: 9 }), { transaction })
    })

    test("a catalog raw material that already has a transformation is never linked twice (409)", async () => {
        m(RawMaterial.findOne).mockResolvedValue({ id: 9, code: "BAN-P-001", update: jest.fn() })
        m(RawMaterialTransformation.findOne).mockResolvedValue({ id: 4 })
        await expect(service.createTransformation({ ...input, linkExistingRawMaterial: true }, 1)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_transformation_exists" })
        expect(RawMaterialTransformation.create).not.toHaveBeenCalled()
    })

    test("duplicate processed code -> 409 and nothing is created", async () => {
        m(RawMaterial.findOne).mockResolvedValue({ id: 1 })
        m(RawMaterialTransformation.findOne).mockResolvedValue(null)
        // Sin la confirmación de vincular, un código existente sigue siendo un duplicado.
        await expect(service.createTransformation(input, 1)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_code_already_exists" })
        expect(UnprocessedRawMaterial.create).not.toHaveBeenCalled()
        expect(RawMaterial.create).not.toHaveBeenCalled()
        expect(RawMaterialTransformation.create).not.toHaveBeenCalled()
    })

    test("equal unprocessed and processed codes (any case) -> 422 before opening a transaction", async () => {
        await expect(service.createTransformation({ ...input, processedCode: "ban-001" }, 1)).rejects.toMatchObject({ statusCode: 422, key: "errors.raw_material_transformation_codes_must_differ" })
        expect(sequelize.transaction).not.toHaveBeenCalled()
    })

    test("invalid calculation input never opens a transaction", async () => {
        await expect(service.createTransformation({ ...input, costs: [{ ...input.costs[1], poundsPerUnit: null }] }, 1)).rejects.toMatchObject({ statusCode: 422 })
        expect(sequelize.transaction).not.toHaveBeenCalled()
    })

    test("the form never edits the source: a stale cost is rejected (409) and nothing is written", async () => {
        const update = jest.fn()
        m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, code: "BAN-001", costPerPound: "0.040000000000", yieldPercentage: "45.0000", update })
        await expect(service.createTransformation(input, 1)).rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_source_cost_changed" })
        expect(update).not.toHaveBeenCalled()
        expect(RawMaterial.create).not.toHaveBeenCalled()
        expect(RawMaterialTransformation.create).not.toHaveBeenCalled()
    })

    test("R5: the source cost read back as a Number (last digit lost) is current, and the stored DECIMAL is what gets calculated", async () => {
        // 33333.333333333333 guardado; el DTO lo entrega como 33333.333333333336.
        m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, code: "BAN-001", costPerPound: "33333.333333333333", yieldPercentage: "100.0000", update: jest.fn() })
        await service.createTransformation({ ...input, inputCostPerPound: Number("33333.333333333333"), yieldPercentage: 100, costs: [] }, 1)
        expect(RawMaterial.create).toHaveBeenCalledWith(expect.objectContaining({ costPerUnit: "33333.333333333333" }), { transaction })
        expect(RawMaterialTransformation.create).toHaveBeenCalledWith(expect.objectContaining({ inputCostUsdPerPound: "33333.333333333333", processedCostUsd: "33333.333333333333" }), { transaction })
    })

    test("R5: a really different cost is still a conflict even if it rounds close to the stored one", async () => {
        m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, code: "BAN-001", costPerPound: "33333.333333333333", yieldPercentage: "100.0000", update: jest.fn() })
        await expect(service.createTransformation({ ...input, inputCostPerPound: 33333.33333333, yieldPercentage: 100, costs: [] }, 1))
            .rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_source_cost_changed" })
        expect(RawMaterialTransformation.create).not.toHaveBeenCalled()
    })

    test("an unknown source is rejected (422): the transformation no longer creates sources", async () => {
        m(UnprocessedRawMaterial.findOne).mockResolvedValue(null)
        await expect(service.createTransformation(input, 1)).rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_source_not_found" })
        expect(UnprocessedRawMaterial.create).not.toHaveBeenCalled()
        expect(RawMaterialTransformation.create).not.toHaveBeenCalled()
    })

    test("saving with the current source cost does not touch other transformations nor the source", async () => {
        const update = jest.fn()
        m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, costPerPound: "0.067973856209", yieldPercentage: "45.0000", update })
        await service.createTransformation({ ...input, unprocessedName: "OTRO NOMBRE" }, 1)
        expect(update).not.toHaveBeenCalled()
        expect(RawMaterialTransformation.findAll).not.toHaveBeenCalled()
        expect(RawMaterial.update).not.toHaveBeenCalled()
    })

    test("a processed raw material without English name gets no translation", async () => {
        await service.createTransformation({ ...input, processedNameEn: "" }, 1)
        expect(RawMaterialTranslation.create).not.toHaveBeenCalled()
    })
})

describe("updateTransformation", () => {
    function stored(overrides: Record<string, unknown> = {}) {
        return { id: 5, unprocessedRawMaterialId: 3, processedRawMaterialId: 9, update: jest.fn(), ...overrides }
    }

    test("changing quantity recalculates the estimate while retaining the catalog unit cost", async () => {
        const transformation = stored()
        m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => options?.transaction ? transformation : detailRow())
        m(RawMaterial.findByPk).mockResolvedValue({ id: 9, update: jest.fn() })
        await service.updateTransformation(5, { ...input, expectedRevision: 0, inputQuantityPounds: 20000 }, 1)
        expect(transformation.update).toHaveBeenCalledWith(expect.objectContaining({ quantitySnapshot: expect.objectContaining({ inputQuantityPounds: 20000, expectedOutputPounds: 9000 }), processedCostUsd: "0.161598184247" }), { transaction })
    })

    test("a stale form (revision changed by another save or an automatic recalculation) gets 409 and writes nothing", async () => {
        m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => options?.transaction ? stored({ revision: 3 }) : detailRow())
        await expect(service.updateTransformation(5, { ...input, expectedRevision: 2 }, 1)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_transformation_version_conflict" })
        expect(RawMaterialTransformationCost.destroy).not.toHaveBeenCalled()
        expect(RawMaterialTransformationRevision.create).not.toHaveBeenCalled()
    })

    test("404 when the transformation does not exist; nothing written", async () => {
        await expect(service.updateTransformation(5, { ...input, expectedRevision: 0 }, 1)).rejects.toMatchObject({ statusCode: 404 })
        expect(RawMaterialTransformationCost.destroy).not.toHaveBeenCalled()
    })

    test("updates the same catalog row (no duplicate), replaces the cost lines and excludes itself from the code check", async () => {
        const transformation = stored()
        const rawMaterialUpdate = jest.fn()
        m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => (options?.transaction ? transformation : detailRow()))
        m(RawMaterial.findByPk).mockResolvedValue({ id: 9, update: rawMaterialUpdate })
        // La recuperación de la transformación es la de su origen (aquí 50 %).
        m(UnprocessedRawMaterial.findOne).mockResolvedValue({ id: 3, costPerPound: "0.067973856209", yieldPercentage: "50.0000", update: jest.fn() })
        const translationUpdate = jest.fn()
        m(RawMaterialTranslation.findOne).mockResolvedValue({ update: translationUpdate, destroy: jest.fn() })

        await service.updateTransformation(5, { ...input, expectedRevision: 0, yieldPercentage: 50 }, 1)

        expect(RawMaterial.create).not.toHaveBeenCalled()
        expect(rawMaterialUpdate).toHaveBeenCalledWith(expect.objectContaining({ code: "BAN-P-001", costPerUnit: "0.146492882867", costUnitId: 4 }), { transaction })
        expect(translationUpdate).toHaveBeenCalledWith({ displayName: "PROCESSED BANANA" }, { transaction })
        expect(transformation.update).toHaveBeenCalledWith(expect.objectContaining({ unprocessedRawMaterialId: 3, yieldPercentage: "50.0000" }), { transaction })
        expect(RawMaterialTransformationCost.destroy).toHaveBeenCalledWith({ where: { transformationId: 5 }, transaction })
        expect(RawMaterialTransformationCost.bulkCreate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ transformationId: 5 })]), { transaction })
        const codeCheck = m(RawMaterial.findOne).mock.calls[0][0]
        expect(codeCheck.where[Op.and][1]).toEqual({ id: { [Op.ne]: 9 } })
        expect(UnprocessedRawMaterial.destroy).not.toHaveBeenCalled()
    })

    test("moving to another source never deletes the previous one: sources live in their own catalog", async () => {
        const transformation = stored({ unprocessedRawMaterialId: 2 })
        m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => (options?.transaction ? transformation : detailRow()))
        m(RawMaterial.findByPk).mockResolvedValue({ id: 9, update: jest.fn() })
        await service.updateTransformation(5, { ...input, expectedRevision: 0 }, 1)
        expect(transformation.update).toHaveBeenCalledWith(expect.objectContaining({ unprocessedRawMaterialId: 3 }), { transaction })
        expect(UnprocessedRawMaterial.destroy).not.toHaveBeenCalled()
    })

    test("clearing the English name removes the translation", async () => {
        m(RawMaterialTransformation.findByPk).mockImplementation(async (_id: number, options?: { transaction?: unknown }) => (options?.transaction ? stored() : detailRow()))
        m(RawMaterial.findByPk).mockResolvedValue({ id: 9, update: jest.fn() })
        const destroy = jest.fn()
        m(RawMaterialTranslation.findOne).mockResolvedValue({ update: jest.fn(), destroy })
        await service.updateTransformation(5, { ...input, expectedRevision: 0, processedNameEn: undefined }, 1)
        expect(destroy).toHaveBeenCalledWith({ transaction })
    })
})

describe("previewTransformation", () => {
    test("manual inputs only calculate; never open a transaction or write", async () => {
        const result = await service.previewTransformation(input)
        expect(result.processedCostUsd).toBe(0.161598184247)
        expect(sequelize.transaction).not.toHaveBeenCalled()
        expect(RawMaterial.create).not.toHaveBeenCalled()
    })
})
