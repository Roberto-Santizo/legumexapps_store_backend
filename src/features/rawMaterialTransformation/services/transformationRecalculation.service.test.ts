jest.mock("../../../database/connection", () => ({ __esModule: true, default: { query: jest.fn(), escape: (value: string) => `'${value}'` } }))
jest.mock("../../rawMaterial/models/RawMaterial.model", () => ({ __esModule: true, default: { update: jest.fn() } }))
jest.mock("../models/LaborTemplate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/LaborTemplateLine.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/LaborTemplateRevision.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("../models/RawMaterialTransformation.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../models/RawMaterialTransformationCost.model", () => ({ __esModule: true, default: {} }))
jest.mock("../models/RawMaterialTransformationRevision.model", () => ({ __esModule: true, default: { create: jest.fn() } }))
jest.mock("../models/TransformationConfiguration.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/TransformationExchangeRate.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))
jest.mock("../models/TransformationLineCapacity.model", () => ({ __esModule: true, default: { findByPk: jest.fn() } }))

import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"
import { recalculateAffectedTransformations } from "./transformationRecalculation.service"

const m = (fn: unknown) => fn as jest.Mock
const transaction = { id: "tx" } as never
const options = { userId: 4, transaction }

// Dos líneas: recepción con la plantilla 1 (Q1,454/h) y lavado con la plantilla 2. Tasa 8 Q/USD.
function snapshot(): OperationSnapshot {
    const stage = (stageName: "reception" | "washing", templateId: number, hourlyCostGtq: string) => ({
        stage: stageName, templateId, inputState: "raw_material" as const, capacityLbPerHour: 20000, conversionPercentage: 45,
        templateRevision: 1, templateCode: `T${templateId}`, templateName: `Plantilla ${templateId}`, lineName: "Línea", shift: "AM",
        hourlyCostGtq, baseCapacityLbPerHour: 20000, baseConversionPercentage: 45, equivalentLbPerHour: 9000, costGtqPerPound: 0, costUsdPerProcessedPound: 0,
        configurationId: 7, configurationRevision: 1, selectionKey: `7:${stageName}`,
    })
    return { formulaVersion: 1, configuration: { id: 7, revision: 1, displayName: "Piña", sourceCode: "PIN-MD2", targetCode: "PCS", targetState: "trimmed" },
        rate: { revision: 1, gtqPerUsd: "8", rateDate: "2026-11-01", source: "Banguat" }, stages: [stage("reception", 1, "1454"), stage("washing", 2, "800")] }
}

function transformation(id: number, code: string, values: Record<string, unknown> = {}) {
    return {
        id, revision: 1, processedRawMaterialId: id + 100, freightPerPound: "0", yieldPercentage: "45", quantitySnapshot: { inputQuantityPounds: 1000 },
        operationSnapshot: snapshot(), costs: [], unprocessedRawMaterial: { id: 3, code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: "0.3" },
        processedRawMaterial: { id: id + 100, code, costPerUnit: "0.6400" }, update: jest.fn(), ...values,
    }
}

beforeEach(() => {
    jest.resetAllMocks()
    m(LaborTemplate.findByPk).mockResolvedValue({ id: 1, code: "T1", displayName: "Plantilla 1 nueva", revision: 2, hourlyCostGtq: "1800" })
    m(LaborTemplateRevision.findOne).mockResolvedValue({ snapshot: { line: { displayName: "Línea 2", shift: "PM" } } })
})

test("a template change replaces only that template's hourly cost and revision; capacity, conversion, rate and other lines stay", async () => {
    const row = transformation(5, "PCS-CUADRADO")
    m(RawMaterialTransformation.findAll).mockResolvedValue([row])
    const [result] = await recalculateAffectedTransformations({ kind: "labor_template", templateId: 1 }, options)
    const written = row.update.mock.calls[0][0] as { operationSnapshot: OperationSnapshot; directLaborCostUsd: number; quantitySnapshot: { inputQuantityPounds: number } }
    const [reception, washing] = written.operationSnapshot.stages
    expect([reception.templateRevision, reception.hourlyCostGtq, reception.templateName, reception.lineName, reception.capacityLbPerHour, reception.conversionPercentage])
        .toEqual([2, "1800", "Plantilla 1 nueva", "Línea 2", 20000, 45])
    expect([washing.templateRevision, washing.hourlyCostGtq]).toEqual([1, "800"])
    expect(written.operationSnapshot.rate.gtqPerUsd).toBe("8")
    // 1800/9000/8 + 800/9000/8 = 0.0361111...
    // Se guarda como texto exacto a 12 decimales (un Number podría alterar la última cifra).
    expect(written.directLaborCostUsd).toBe("0.036111111111")
    // La cantidad capturada se conserva: solo cambia el total estimado, no las libras.
    expect(written.quantitySnapshot.inputQuantityPounds).toBe(1000)
    expect(RawMaterial.update).toHaveBeenCalledWith({ costPerUnit: "0.702777777778" }, { where: { id: 105 }, transaction })
    expect(RawMaterialTransformationRevision.create).toHaveBeenCalledWith(expect.objectContaining({
        transformationId: 5, revision: 2, trigger: "labor_template", createdByUserId: 4, previousCatalogCostPerPound: "0.6400",
        reason: "Cambio en plantilla T1 (Plantilla 1 nueva), revisión 2", triggerReference: expect.objectContaining({ templateId: 1, templateRevision: 2 }),
    }), { transaction })
    expect(result).toMatchObject({ transformationId: 5, processedCode: "PCS-CUADRADO", revision: 2, previousCatalogCostPerPound: 0.64 })
})

test("all or nothing: if one affected transformation cannot be recalculated, none is written and the codes are reported", async () => {
    const good = transformation(5, "PCS-CUADRADO")
    const broken = transformation(6, "PCS-TRIANGULO", { yieldPercentage: "0" })
    m(RawMaterialTransformation.findAll).mockResolvedValue([good, broken])
    await expect(recalculateAffectedTransformations({ kind: "labor_template", templateId: 1 }, options))
        .rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_recalculation_failed", params: { codes: "PCS-TRIANGULO", count: 1 } })
    expect(good.update).not.toHaveBeenCalled()
    expect(RawMaterial.update).not.toHaveBeenCalled()
    expect(RawMaterialTransformationRevision.create).not.toHaveBeenCalled()
})

test("a source cost change keeps every stored labor value and records the old and new source cost", async () => {
    m(UnprocessedRawMaterial.findByPk).mockResolvedValue({ id: 3, code: "PIN-MD2", costPerPound: "0.36" })
    const row = transformation(5, "PCS-CUADRADO", { yieldPercentage: "50", operationSnapshot: null, unprocessedRawMaterial: { id: 3, code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: "0.36" } })
    m(RawMaterialTransformation.findAll).mockResolvedValue([row])
    const [result] = await recalculateAffectedTransformations({ kind: "source_cost", sourceId: 3, previousCostPerPound: "0.3" }, options)
    expect(result.catalogCostPerPound).toBe(0.72)
    expect(RawMaterialTransformationRevision.create).toHaveBeenCalledWith(expect.objectContaining({
        trigger: "source_cost", reason: "Cambio en la materia prima de origen PIN-MD2: costo USD 0.3 → 0.36 por libra",
    }), { transaction })
})

describe("prepared triggers (not connected to any save yet)", () => {
    test("exchange rate: replaces only the stored rate; without a configured rate nothing is written", async () => {
        const row = transformation(5, "PCS-CUADRADO")
        m(RawMaterialTransformation.findAll).mockResolvedValue([row])
        m(TransformationExchangeRate.findByPk).mockResolvedValue({ revision: 2, gtqPerUsd: "9", rateDate: "2026-11-20", source: "Banguat" })
        await recalculateAffectedTransformations({ kind: "exchange_rate" }, options)
        const written = row.update.mock.calls[0][0] as { operationSnapshot: OperationSnapshot }
        expect(written.operationSnapshot.rate).toEqual({ revision: 2, gtqPerUsd: "9", rateDate: "2026-11-20", source: "Banguat" })
        expect(written.operationSnapshot.stages.map(stage => stage.hourlyCostGtq)).toEqual(["1454", "800"])
        jest.clearAllMocks()
        m(TransformationExchangeRate.findByPk).mockResolvedValue(null)
        await expect(recalculateAffectedTransformations({ kind: "exchange_rate" }, options)).rejects.toMatchObject({ key: "errors.transformation_rate_required" })
        expect(RawMaterial.update).not.toHaveBeenCalled()
    })

    test("production parameters: updates only the own conversion; lb/h stay those of the line capacity catalog", async () => {
        const row = transformation(5, "PCS-CUADRADO")
        m(RawMaterialTransformation.findAll).mockResolvedValue([row])
        m(TransformationConfiguration.findByPk).mockResolvedValue({ id: 7, displayName: "Piña", sourceCode: "PIN-MD2", sourceName: "Piña", targetCode: "PCS", targetName: "PCS",
            targetState: "trimmed", isActive: true, revision: 2, stages: [
                { stage: "reception", templateId: 1, conversionPercentage: 50 },
                { stage: "washing", templateId: 2 }] })
        await recalculateAffectedTransformations({ kind: "configuration", configurationId: 7 }, options)
        const written = row.update.mock.calls[0][0] as { operationSnapshot: OperationSnapshot }
        expect(written.operationSnapshot.stages.map(stage => [stage.capacityLbPerHour, stage.conversionPercentage, stage.equivalentLbPerHour, stage.hourlyCostGtq]))
            .toEqual([[20000, 45, 9000, "1454"], [20000, 45, 9000, "800"]])
    })
})

describe("line capacity trigger", () => {
    const trigger = { kind: "line_capacity" as const, capacityId: 9, sourceId: 3, templateId: 1, stage: "reception", previousCapacityLbPerHour: 20000, previousInputState: "raw_material" }
    const capacity = (values: Record<string, unknown> = {}) => ({ id: 9, revision: 3, templateId: 1, stage: "reception", inputState: "raw_material", capacityLbPerHour: "10000.0000",
        source: { code: "PIN-MD2" }, template: { code: "T1" }, ...values })

    test("replaces lb/h only in the stages of that template and stage; cost, conversion and other lines stay", async () => {
        const row = transformation(5, "PCS-CUADRADO")
        m(RawMaterialTransformation.findAll).mockResolvedValue([row])
        m(TransformationLineCapacity.findByPk).mockResolvedValue(capacity())
        await recalculateAffectedTransformations(trigger, options)
        const written = row.update.mock.calls[0][0] as { operationSnapshot: OperationSnapshot; directLaborCostUsd: number }
        const [reception, washing] = written.operationSnapshot.stages
        expect([reception.capacityLbPerHour, reception.baseCapacityLbPerHour, reception.equivalentLbPerHour, reception.hourlyCostGtq, reception.capacityId, reception.capacityRevision])
            .toEqual([10000, 10000, 4500, "1454", 9, 3])
        expect([washing.capacityLbPerHour, washing.equivalentLbPerHour]).toEqual([20000, 9000])
        // 1454/4500/8 + 800/9000/8
        expect(written.directLaborCostUsd).toBe("0.0515")
        expect(RawMaterialTransformationRevision.create).toHaveBeenCalledWith(expect.objectContaining({
            trigger: "line_capacity", reason: "Cambio de rendimiento de T1 (reception) con PIN-MD2: 20000 lb/h → 10000 lb/h",
            triggerReference: expect.objectContaining({ capacityId: 9, previousCapacityLbPerHour: 20000, capacityLbPerHour: 10000 }),
        }), { transaction })
        // Solo transformaciones del mismo origen que usan esa plantilla en esa etapa.
        const where = m(RawMaterialTransformation.findAll).mock.calls[0][0].where
        expect(JSON.stringify(where[Object.getOwnPropertySymbols(where)[0]][0])).toBe(JSON.stringify({ unprocessedRawMaterialId: 3 }))
    })

    test("a measurement state that needs an own conversion the snapshot lacks rejects the whole change", async () => {
        const row = transformation(5, "PCS-CUADRADO")
        row.operationSnapshot.stages[0] = { ...row.operationSnapshot.stages[0], conversionPercentage: undefined as never }
        m(RawMaterialTransformation.findAll).mockResolvedValue([row])
        m(TransformationLineCapacity.findByPk).mockResolvedValue(capacity({ inputState: "washed" }))
        await expect(recalculateAffectedTransformations(trigger, options)).rejects.toMatchObject({ key: "errors.transformation_recalculation_failed", params: { codes: "PCS-CUADRADO" } })
        expect(row.update).not.toHaveBeenCalled()
    })
})
