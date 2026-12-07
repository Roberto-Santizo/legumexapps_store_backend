import { calculateOperationSnapshot, operationStageCost, stageConversion } from "./transformationOperationCalculation"
import { calculateTransformation } from "./rawMaterialTransformationCalculation"
import { operationConfigurationSchema, transformationOperationSchema } from "../schemas/transformationOperation.schema"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"

function fixture(): OperationSnapshot {
    return { formulaVersion: 1, configuration: { id: 1, revision: 1, displayName: "Synthetic operation", sourceCode: "RAW", targetCode: "OUT", targetState: "frozen" },
        rate: { revision: 1, gtqPerUsd: "8", rateDate: "2026-01-01", source: "Synthetic rate" },
        stages: [
            { stage: "reception", templateId: 1, templateRevision: 1, inputState: "raw_material", templateCode: "RMP", templateName: "RMP", lineName: "L1", shift: "AM",
                hourlyCostGtq: "1454", capacityLbPerHour: 20000, conversionPercentage: 45, baseCapacityLbPerHour: 20000, baseConversionPercentage: 45, equivalentLbPerHour: 0, costGtqPerPound: 0, costUsdPerProcessedPound: 0 },
            { stage: "washing", templateId: 1, templateRevision: 1, inputState: "washed", templateCode: "RMP", templateName: "RMP", lineName: "L1", shift: "AM",
                hourlyCostGtq: "100", capacityLbPerHour: 1000, conversionPercentage: 80, baseCapacityLbPerHour: 1000, baseConversionPercentage: 80, equivalentLbPerHour: 0, costGtqPerPound: 0, costUsdPerProcessedPound: 0 },
        ] }
}
test("RMP uses 20,000 lb/h and the transformation 45% yield, dividing the whole hourly template once", () => {
    const result = calculateOperationSnapshot(fixture(), 45)
    expect(result.stages[0]).toMatchObject({ equivalentLbPerHour: 9000, costGtqPerPound: 0.161555555556, costUsdPerProcessedPound: 0.020194444444 })
    expect(result.stages[1]).toMatchObject({ equivalentLbPerHour: 800, costGtqPerPound: 0.125, costUsdPerProcessedPound: 0.015625 })
})
test("each stage capacity and intermediate conversion is independent, even with the same labor template", () => {
    const original = fixture()
    const changed = structuredClone(original)
    changed.stages[0].capacityLbPerHour = 10000
    changed.stages[1].conversionPercentage = 25
    expect(calculateOperationSnapshot(changed, 45).stages[0].equivalentLbPerHour).toBe(4500)
    expect(calculateOperationSnapshot(changed, 45).stages[1].equivalentLbPerHour).toBe(250)
    expect(original.stages[0].capacityLbPerHour).toBe(20000)
})
test("conversion rule: raw material follows the transformation yield, output state is 100%, intermediate keeps its own", () => {
    // Pizarrón de piña: RMP y lavado en materia prima (rendimiento 45 %), recorte y proceso en producto terminado.
    expect(stageConversion({ inputState: "raw_material", conversionPercentage: 99 }, "frozen", 45)).toBe(45)
    expect(stageConversion({ inputState: "raw_material" }, "frozen", "40.5")).toBe(40.5)
    expect(stageConversion({ inputState: "frozen", conversionPercentage: 50 }, "frozen", 45)).toBe(100)
    expect(stageConversion({ inputState: "frozen" }, "frozen", 45)).toBe(100)
    expect(stageConversion({ inputState: "washed", conversionPercentage: 80 }, "frozen", 45)).toBe(80)
    expect(() => stageConversion({ inputState: "washed" }, "frozen", 45)).toThrow(expect.objectContaining({ key: "errors.transformation_operation_invalid" }))
    expect(() => stageConversion({ inputState: "raw_material" }, "frozen", 0)).toThrow(expect.objectContaining({ key: "errors.raw_material_transformation_invalid_yield" }))
    const pineapple = fixture()
    pineapple.stages = [
        { ...pineapple.stages[0], capacityLbPerHour: 20000, conversionPercentage: 0, hourlyCostGtq: "164.54" },
        { ...pineapple.stages[0], stage: "washing", capacityLbPerHour: 12000, conversionPercentage: 0, hourlyCostGtq: "138.79" },
        { ...pineapple.stages[0], stage: "trimming", inputState: "frozen", capacityLbPerHour: 2000, conversionPercentage: 0, hourlyCostGtq: "994.71" },
    ]
    const board = calculateOperationSnapshot(pineapple, 45).stages
    expect(board.map(stage => [stage.conversionPercentage, stage.equivalentLbPerHour])).toEqual([[45, 9000], [45, 5400], [100, 2000]])
    expect(board.map(stage => stage.baseConversionPercentage)).toEqual([45, 45, 100])
})

test("quantity hours use each independent equivalent capacity and keep total labor on the same output basis", () => {
    const operationSnapshot = fixture()
    const result = calculateTransformation({ inputCostPerPound: 1.5, freightPerPound: 0, yieldPercentage: 45, inputQuantityPounds: 10000, costs: [], operationSnapshot })
    expect(result.quantitySnapshot?.stages).toEqual([{ stage: "reception", estimatedHours: 0.5 }, { stage: "washing", estimatedHours: 5.625 }])
    // 15,000 MP + (0.5 h * Q1454 + 5.625 h * Q100) / Q8/USD.
    expect(result.quantitySnapshot?.totalCostUsd).toBe(15161.1875)
    const changed = structuredClone(operationSnapshot)
    changed.stages[1].conversionPercentage = 40
    const recalculated = calculateTransformation({ inputCostPerPound: 1.5, freightPerPound: 0, yieldPercentage: 45, inputQuantityPounds: 10000, costs: [], operationSnapshot: changed })
    expect(recalculated.quantitySnapshot?.stages).toEqual([{ stage: "reception", estimatedHours: 0.5 }, { stage: "washing", estimatedHours: 11.25 }])
    expect(operationSnapshot).toEqual(fixture())
})
test("one yield drives raw material and raw-material labor stages; intermediate stages keep their own %", () => {
    const operationSnapshot = fixture()
    const calculate = (yieldPercentage: number) => calculateTransformation({ inputCostPerPound: 1, freightPerPound: 0, yieldPercentage, costs: [], operationSnapshot })
    expect(calculate(45).directLaborCostUsd).toBe(0.035819444444)
    // Rendimiento 90 %: RMP 20,000 × 90 % = 18,000 lb/h -> Q1454 / 18,000 / 8; lavado (intermedio 80 %) no cambia.
    expect(calculate(90).directLaborCostUsd).toBe(0.025722222222)
    expect(calculate(80).rawMaterialCostUsd).toBe(1.25)
    const thirds = fixture()
    thirds.rate.gtqPerUsd = "1"
    thirds.stages = Array.from({ length: 3 }, () => ({ ...thirds.stages[0], hourlyCostGtq: "1", capacityLbPerHour: 3, conversionPercentage: 100 }))
    expect(calculateTransformation({ inputCostPerPound: 0, freightPerPound: 0, yieldPercentage: 100, costs: [], operationSnapshot: thirds }).directLaborCostUsd).toBe(1)
})
test("rejects simultaneous manual labor charges instead of double counting", () => {
    expect(() => calculateTransformation({ inputCostPerPound: 0, freightPerPound: 0, yieldPercentage: 45, operationSnapshot: fixture(),
        costs: [{ category: "direct_labor", conceptName: "Manual reception", amount: 1, costBasis: "per_processed_pound" }] })).toThrow(expect.objectContaining({ key: "errors.transformation_duplicate_labor" }))
})
test.each([{ capacityLbPerHour: 0 }, { conversionPercentage: 0 }, { conversionPercentage: 101 }, { hourlyCostGtq: "-1" }])("rejects invalid stage %o", change => {
    expect(() => operationStageCost({ ...fixture().stages[0], ...change }, "8")).toThrow()
})
test("operation schemas reject derived costs, duplicate stages and missing independent values", () => {
    const row = fixture().stages[0]
    // La configuración solo referencia etapa + plantilla (+ % propio): las lb/h y el estado de medida
    // vienen del catálogo de rendimientos por línea, y el servidor exige el % según ese catálogo.
    const stage = { stage: row.stage, templateId: row.templateId, conversionPercentage: row.conversionPercentage }
    const configuration = { displayName: "Test", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Output", targetState: "frozen", isActive: true, expectedVersion: 0, stages: [stage] }
    expect(operationConfigurationSchema.safeParse(configuration).success).toBe(true)
    expect(operationConfigurationSchema.safeParse({ ...configuration, stages: [{ ...stage, conversionPercentage: undefined }] }).success).toBe(true)
    expect(operationConfigurationSchema.safeParse({ ...configuration, stages: [stage, stage] }).success).toBe(false)
    expect(operationConfigurationSchema.safeParse({ ...configuration, stages: [{ ...stage, capacityLbPerHour: 20000 }] }).success).toBe(false)
    expect(operationConfigurationSchema.safeParse({ ...configuration, stages: [{ ...stage, inputState: "washed" }] }).success).toBe(false)
    const operation = { mode: "current", configurationId: 1, configurationRevision: 1, rateRevision: 1, sourceCode: "RAW", targetCode: "OUT", stages: [{ stage: row.stage, templateRevision: 1, capacityLbPerHour: 20000, conversionPercentage: 45 }] }
    expect(transformationOperationSchema.safeParse(operation).success).toBe(true)
    expect(transformationOperationSchema.safeParse({ ...operation, stages: [{ ...operation.stages[0], conversionPercentage: undefined }] }).success).toBe(true)
    expect(transformationOperationSchema.safeParse({ ...operation, hourlyCostGtq: 1 }).success).toBe(false)
    expect(transformationOperationSchema.safeParse({ ...operation, mode: "saved" }).success).toBe(false)
})
