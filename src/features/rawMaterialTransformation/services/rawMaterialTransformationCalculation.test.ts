import { calculateTransformation, TransformationCalculationInput, TransformationCostInput } from "./rawMaterialTransformationCalculation"
import { previewRawMaterialTransformationSchema } from "../schemas/rawMaterialTransformation.schema"

// Valores esperados calculados de forma independiente con Python decimal (precisión 50), no con el
// motor bajo prueba. Todos los importes están en USD.
const perLb = (category: TransformationCostInput["category"], conceptName: string, amount: number): TransformationCostInput =>
    ({ category, conceptName, amount, costBasis: "per_processed_pound" })

// Banano, hoja PCS.xlsx: materia prima en USD = celda E3 (Q0.52 / 7.65), flete 0, rendimiento 45 %.
const bananaBase: Omit<TransformationCalculationInput, "costs"> = {
    inputCostPerPound: 0.06797385620915032, freightPerPound: 0, yieldPercentage: 45,
}

describe("transformation quantity estimates", () => {
    const input = { inputCostPerPound: 1.5, freightPerPound: 0, yieldPercentage: 45, costs: [] }
    test("Excel example: 10,000 input pounds produce 4,500 expected pounds and 5,500 loss", () => {
        const result = calculateTransformation({ ...input, inputQuantityPounds: 10000 })
        expect(result.quantitySnapshot).toEqual({ formulaVersion: 1, inputQuantityPounds: 10000, expectedOutputPounds: 4500, expectedLossPounds: 5500, totalCostUsd: 15000, stages: [] })
        expect(result.processedCostUsd).toBe(3.333333333333)
        // El total usa el costo completo, no 3.3333 del catálogo ni 3.333333333333 del DTO.
        expect(result.catalogCostPerPound).toBe(3.333333333333)
    })
    test("scaling quantity scales totals without changing unit cost or concept denominators", () => {
        const costs: TransformationCostInput[] = [
            { category: "packaging", conceptName: "Box", amount: 10, costBasis: "per_unit", poundsPerUnit: 20 },
            { category: "other", conceptName: "Reference batch", amount: 100, costBasis: "per_batch", poundsPerUnit: 500 },
        ]
        const first = calculateTransformation({ ...input, costs, inputQuantityPounds: 10000 })
        const double = calculateTransformation({ ...input, costs, inputQuantityPounds: 20000 })
        expect(first.quantitySnapshot?.totalCostUsd).toBe(18150)
        expect(double.quantitySnapshot?.totalCostUsd).toBe(36300)
        expect(double.processedCostUsd).toBe(first.processedCostUsd)
        expect(double.lines).toEqual(first.lines)
    })
    test("pineapple MD2 square cut: 1,000 and 5,000 lb share the cost per pound, not the total", () => {
        const pineapple = { inputCostPerPound: 0.3, freightPerPound: 0, yieldPercentage: 50, costs: [] }
        const small = calculateTransformation({ ...pineapple, inputQuantityPounds: 1000 })
        const large = calculateTransformation({ ...pineapple, inputQuantityPounds: 5000 })
        expect(small.processedCostUsd).toBe(0.6)
        expect(large.processedCostUsd).toBe(small.processedCostUsd)
        expect(large.catalogCostPerPound).toBe(small.catalogCostPerPound)
        expect(small.quantitySnapshot).toMatchObject({ expectedOutputPounds: 500, expectedLossPounds: 500, totalCostUsd: 300 })
        expect(large.quantitySnapshot).toMatchObject({ expectedOutputPounds: 2500, expectedLossPounds: 2500, totalCostUsd: 1500 })
    })
    test("fractional quantities and 100% yield have no invented loss", () => {
        expect(calculateTransformation({ ...input, yieldPercentage: 100, inputQuantityPounds: 12.5 }).quantitySnapshot)
            .toMatchObject({ inputQuantityPounds: 12.5, expectedOutputPounds: 12.5, expectedLossPounds: 0, totalCostUsd: 18.75 })
    })
    test("legacy calculations have no quantity estimate or default", () => {
        expect(calculateTransformation(input).quantitySnapshot).toBeNull()
        expect(calculateTransformation({ ...input, inputQuantityPounds: null }).quantitySnapshot).toBeNull()
        expect(previewRawMaterialTransformationSchema.safeParse(input).success).toBe(true)
    })
    test.each([0, -1, NaN, Infinity, 10_000_000_000])("rejects invalid input quantity %s", inputQuantityPounds => {
        expect(previewRawMaterialTransformationSchema.safeParse({ ...input, inputQuantityPounds }).success).toBe(false)
        expect(() => calculateTransformation({ ...input, inputQuantityPounds })).toThrow(expect.objectContaining({ key: "errors.raw_material_transformation_invalid_quantity" }))
    })
    test("clients cannot supply a calculated quantity snapshot", () => {
        expect(previewRawMaterialTransformationSchema.safeParse({ ...input, quantitySnapshot: { totalCostUsd: 0 } }).success).toBe(false)
    })
})

describe("calculateTransformation (USD)", () => {
    test("reproduces PCS.xlsx exactly with its per-pound USD values (E19 = 0.22668685164944655)", () => {
        const result = calculateTransformation({
            ...bananaBase,
            costs: [
                perLb("direct_labor", "LAVADO", 0.0051201704489003295),
                perLb("direct_labor", "RECORTE", 0.04829557732917848),
                perLb("direct_labor", "PROCESO", 0.009125984810098001),
                perLb("packaging", "BOLSA", 0.005460526315789474),
                perLb("packaging", "STICKER", 0.0026315789473684214),
                perLb("other", "ELECTRICIDAD", 0),
                perLb("other", "BUNKER O DIESEL", 0),
                perLb("other", "SANITIZACIÓN", 0.005),
            ],
        })
        expect(result.inputCostUsdPerPound).toBe(0.067973856209)
        expect(result.rawMaterialCostUsd).toBe(0.151053013798)
        expect(result.processedCostUsd).toBe(0.226686851649)
        expect(result.catalogCostPerPound).toBe(0.226686851649)
        expect(result.lines).toHaveLength(8)
        expect(result.lines[5].costUsdPerProcessedPound).toBe(0)
    })

    test("banana with the rounded values from the specification -> 0.226688333333 (the catalog keeps all 12 decimals)", () => {
        const result = calculateTransformation({
            ...bananaBase,
            inputCostPerPound: 0.067974,
            costs: [
                perLb("direct_labor", "Lavado", 0.00512), perLb("direct_labor", "Recorte", 0.048296), perLb("direct_labor", "Proceso", 0.009126),
                perLb("packaging", "Bolsa", 0.005461), perLb("packaging", "Sticker", 0.002632),
                perLb("other", "Sanitización", 0.005),
            ],
        })
        expect(result.directLaborCostUsd).toBe(0.062542)
        expect(result.packagingCostUsd).toBe(0.008093)
        expect(result.otherCostUsd).toBe(0.005)
        expect(result.processedCostUsd).toBe(0.226688333333)
        expect(result.catalogCostPerPound).toBe(0.226688333333)
    })

    test("bag and sticker entered per unit are divided by the processed pounds each one covers", () => {
        const result = calculateTransformation({
            ...bananaBase,
            costs: [
                perLb("direct_labor", "LAVADO", 0.0051201704489003295),
                perLb("direct_labor", "RECORTE", 0.04829557732917848),
                perLb("direct_labor", "PROCESO", 0.009125984810098001),
                // Bolsa $0.1092 para 20 lb; sticker $0.0263, dos por bolsa = 10 lb por sticker.
                { category: "packaging", conceptName: "BOLSA", amount: 0.1092, costBasis: "per_unit", poundsPerUnit: 20 },
                { category: "packaging", conceptName: "STICKER", amount: 0.0263, costBasis: "per_unit", poundsPerUnit: 10 },
                perLb("other", "SANITIZACIÓN", 0.005),
            ],
        })
        expect(result.lines[3].costUsdPerProcessedPound).toBe(0.00546)
        expect(result.lines[4].costUsdPerProcessedPound).toBe(0.00263)
        expect(result.processedCostUsd).toBe(0.226684746386)
        expect(result.catalogCostPerPound).toBe(0.226684746386)
    })

    test("yield scales raw material and freight; per-input-pound costs are divided by the yield", () => {
        const result = calculateTransformation({
            inputCostPerPound: 2, freightPerPound: 0.1, yieldPercentage: 90,
            costs: [{ category: "other", conceptName: "Electricidad", amount: 0.09, costBasis: "per_input_pound" }],
        })
        expect(result.rawMaterialCostUsd).toBe(2.333333333333)
        expect(result.otherCostUsd).toBe(0.1)
        expect(result.processedCostUsd).toBe(2.433333333333)
    })

    test("100 % yield keeps input cost plus freight", () => {
        const result = calculateTransformation({ inputCostPerPound: 1, freightPerPound: 0.1, yieldPercentage: 100, costs: [] })
        expect(result.inputCostUsdPerPound).toBe(1)
        expect(result.freightUsdPerPound).toBe(0.1)
        expect(result.processedCostUsd).toBe(1.1)
    })

    test("a lower yield always raises the processed cost", () => {
        const at = (yieldPercentage: number) => calculateTransformation({ ...bananaBase, yieldPercentage, costs: [] }).processedCostUsd
        expect(at(30)).toBeGreaterThan(at(45))
        expect(at(45)).toBeGreaterThan(at(80))
    })

    test("all-zero additional costs and no costs give the same result", () => {
        const zeros = calculateTransformation({ ...bananaBase, costs: [perLb("direct_labor", "Lavado", 0), perLb("packaging", "Bolsa", 0), perLb("other", "Diésel", 0)] })
        const none = calculateTransformation({ ...bananaBase, costs: [] })
        expect(zeros.processedCostUsd).toBe(none.processedCostUsd)
        expect(zeros.directLaborCostUsd).toBe(0)
    })

    test("many concepts per category are summed exactly (no float drift)", () => {
        const costs = Array.from({ length: 60 }, (_, index) => perLb(["direct_labor", "packaging", "other"][index % 3] as TransformationCostInput["category"], `C${index}`, 0.1))
        const result = calculateTransformation({ ...bananaBase, inputCostPerPound: 0, costs })
        expect(result.directLaborCostUsd).toBe(2)
        expect(result.packagingCostUsd).toBe(2)
        expect(result.otherCostUsd).toBe(2)
        expect(result.processedCostUsd).toBe(6)
    })

    test("per-batch cost is divided by the processed pounds of the batch", () => {
        const result = calculateTransformation({
            ...bananaBase, inputCostPerPound: 0,
            costs: [{ category: "other", conceptName: "Diésel", amount: 100, costBasis: "per_batch", poundsPerUnit: 1000 }],
        })
        expect(result.otherCostUsd).toBe(0.1)
    })

    test.each([0, -5, 100.01])("rejects yield %p", yieldPercentage => {
        expect(() => calculateTransformation({ ...bananaBase, yieldPercentage, costs: [] }))
            .toThrow(expect.objectContaining({ statusCode: 422, key: "errors.raw_material_transformation_invalid_yield" }))
    })

    test("per-unit cost without pounds per unit is rejected naming the concept", () => {
        expect(() => calculateTransformation({ ...bananaBase, costs: [{ category: "packaging", conceptName: "Bolsa", amount: 1, costBasis: "per_unit" }] }))
            .toThrow(expect.objectContaining({ key: "errors.raw_material_transformation_pounds_per_unit_required", params: { concept: "Bolsa" } }))
    })

    test("per-pound cost with pounds per unit is rejected", () => {
        expect(() => calculateTransformation({ ...bananaBase, costs: [{ ...perLb("other", "Luz", 1), poundsPerUnit: 5 }] }))
            .toThrow(expect.objectContaining({ key: "errors.raw_material_transformation_pounds_per_unit_not_allowed" }))
    })
})

// Re-auditoría de Codex (2026-11-30).
describe("values that could not be stored are rejected before they are offered", () => {
    test("R1: a processed cost above 999,999 USD/lb (1,000,000,000 ÷ 0.0001 lb) is rejected, not saved into an overflow", () => {
        const costs: TransformationCostInput[] = [{ category: "packaging", conceptName: "Huge", amount: 1_000_000_000, costBasis: "per_unit", poundsPerUnit: 0.0001 }]
        expect(() => calculateTransformation({ inputCostPerPound: 0, freightPerPound: 0, yieldPercentage: 100, costs }))
            .toThrow(expect.objectContaining({ statusCode: 422, key: "errors.raw_material_transformation_cost_too_large" }))
        expect(calculateTransformation({ inputCostPerPound: 999_999, freightPerPound: 0, yieldPercentage: 100, costs: [] }).processedCostUsd).toBe(999_999)
    })
    test("A3: a yield with more than four decimals (80.00001) is rejected so the next recalculation cannot drift", () => {
        const base = { inputCostPerPound: 1, freightPerPound: 0, costs: [] }
        expect(previewRawMaterialTransformationSchema.safeParse({ ...base, yieldPercentage: 80.00001 }).success).toBe(false)
        expect(previewRawMaterialTransformationSchema.safeParse({ ...base, yieldPercentage: 80.0001 }).success).toBe(true)
    })
})

// Re-auditoría 2 (A4.3): el costo calculado se GUARDA exacto a 12 decimales; el Number solo es para mostrar.
test("1000 USD/lb at 3 % yield is stored as 33333.333333333333, not the Number 33333.333333333336", () => {
    const result = calculateTransformation({ inputCostPerPound: 1000, freightPerPound: 0, yieldPercentage: 3, costs: [] })
    expect(result.exact.processedCostUsd).toBe("33333.333333333333")
    expect(result.exact.rawMaterialCostUsd).toBe("33333.333333333333")
    expect(result.processedCostUsd).toBe(33333.333333333336) // el mismo valor como Number (solo pantalla)
})

// Reauditoría 3 (R4): cada entrada se calcula con la escala de su columna, así crear (Number recibido) y recalcular
// (texto leído de PostgreSQL) dan exactamente el mismo costo.
test("creating with a Number and recalculating with the stored text give the same cost", () => {
    const created = calculateTransformation({ inputCostPerPound: 0, freightPerPound: 1000 + 0.1 + 0.2, yieldPercentage: 5, costs: [] })
    const recalculated = calculateTransformation({ inputCostPerPound: "0.000000000000", freightPerPound: "1000.300000000000", yieldPercentage: "5.0000", costs: [] })
    expect(created.exact.processedCostUsd).toBe("20006")
    expect(recalculated.exact.processedCostUsd).toBe(created.exact.processedCostUsd)
    const fromNumber = calculateTransformation({ inputCostPerPound: Number("1234.123456789012"), freightPerPound: 0, yieldPercentage: 3, costs: [] })
    const fromText = calculateTransformation({ inputCostPerPound: "1234.123456789012", freightPerPound: "0", yieldPercentage: "3.0000", costs: [] })
    expect(fromNumber.exact.processedCostUsd).toBe(fromText.exact.processedCostUsd)
})

test("the revision snapshot inputs for the history are exact text (A4, reauditoría 3)", () => {
    const result = calculateTransformation({ inputCostPerPound: 1000, freightPerPound: 0, yieldPercentage: 3,
        costs: [{ category: "packaging", conceptName: "Caja", amount: 100000, costBasis: "per_unit", poundsPerUnit: 3 }] })
    expect(result.exact.processedCostUsd).toBe("66666.666666666667")
    expect(result.exact.lines).toEqual(["33333.333333333333"])
})
