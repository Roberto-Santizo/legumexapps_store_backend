import { laborCalculationSchema, saveLaborTemplateSchema } from "./laborTemplate.schema"
import { templateDepreciation, templateHourlyCostGtq } from "../services/templateEquipment"

const position = { code: "1PIQ1A001", jobTitle: "EMPAREJADOR", salaryMonthlyGtq: 2921.9, bonusMonthlyGtq: 250, isActive: true, applicableBenefitCodes: [] }
const base = { daysPerYear: 365, weeklyHours: 44, benefits: [], code: "CONG-IQ1", displayName: "Plantilla Línea Directa 1 Túnel", lineCode: "1PIQ1A",
    isActive: true, effectiveFrom: "2026-11-26", changeReason: "Túnel como equipo", expectedVersion: 0 }
const depreciation = { category: "machinery_vehicles", assetCostGtq: 500000, residualValueGtq: 50000, annualRatePercent: 20, hoursPerYear: 4400 }

test("labor templates (default) still need an included position", () => {
    expect(saveLaborTemplateSchema.safeParse({ ...base, positions: [position] }).success).toBe(true)
    expect(saveLaborTemplateSchema.safeParse({ ...base, positions: [] }).success).toBe(false)
    expect(saveLaborTemplateSchema.safeParse({ ...base, positions: [{ ...position, isActive: false }] }).success).toBe(false)
})

test("equipment templates have no positions and may carry energy and depreciation", () => {
    const equipment = { ...base, resourceType: "equipment", positions: [], energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 }, depreciation }
    expect(saveLaborTemplateSchema.safeParse(equipment).success).toBe(true)
    expect(saveLaborTemplateSchema.safeParse({ ...equipment, positions: [position] }).success).toBe(false)
    expect(saveLaborTemplateSchema.safeParse({ ...equipment, depreciation: null, energy: null }).success).toBe(true)
})

test("energy templates (Recurso Energético) need no shift and no positions", () => {
    const { shift: _shift, lineCode: _lineCode, ...noShift } = base as typeof base & { shift?: string, lineCode?: string }
    const energy = { ...noShift, resourceType: "energy", positions: [], energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 } }
    expect(saveLaborTemplateSchema.safeParse(energy).success).toBe(true)
    expect(saveLaborTemplateSchema.safeParse({ ...energy, positions: [position] }).success).toBe(false)
    expect(saveLaborTemplateSchema.safeParse({ ...energy, resourceType: "equipment" }).success).toBe(false)
})

test("depreciation needs a known category, residual ≤ cost, rate in (0,100] and hours within a year", () => {
    const save = (patch: object) => saveLaborTemplateSchema.safeParse({ ...base, resourceType: "equipment", positions: [], depreciation: { ...depreciation, ...patch } }).success
    expect(save({ residualValueGtq: 500000 })).toBe(true)
    for (const patch of [{ residualValueGtq: 500000.01 }, { category: "vehicles" }, { annualRatePercent: 0 }, { annualRatePercent: 100.5 },
        { hoursPerYear: 8785 }, { assetCostGtq: 0 }, { assetCostGtq: 10.001 }]) expect(save(patch)).toBe(false)
})

test("labor preview keeps requiring an included position", () => {
    expect(laborCalculationSchema.safeParse({ daysPerYear: 365, weeklyHours: 44, benefits: [], positions: [] }).success).toBe(false)
})

describe("CONG-IQ1: depreciación 'No aplica' vs completa (2026-12-02)", () => {
    const tunnel = { ...base, resourceType: "equipment", positions: [], energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 } }
    const hourly = (parsed: ReturnType<typeof saveLaborTemplateSchema.parse>) => templateHourlyCostGtq({
        hourlyCostGtq: 0, energyPowerKw: parsed.energy?.powerKw, energyRateGtqPerKwh: parsed.energy?.energyRateGtqPerKwh,
        depreciationCategory: parsed.depreciation?.category, depreciationAssetCostGtq: parsed.depreciation?.assetCostGtq,
        depreciationResidualValueGtq: parsed.depreciation?.residualValueGtq, depreciationAnnualRatePercent: parsed.depreciation?.annualRatePercent,
        depreciationHoursPerYear: parsed.depreciation?.hoursPerYear })
    const issues = (value: object) => { const result = saveLaborTemplateSchema.safeParse(value); return result.success ? [] : result.error.issues.map(issue => `${issue.path.join(".")}:${issue.message}`) }

    test("'No aplica' con todo vacío (y horas/año en 0 por defecto) guarda sin depreciación: Q526.70349616/h", () => {
        for (const depreciation of [null, undefined, { category: "", hoursPerYear: 0 }, { category: null, assetCostGtq: null, residualValueGtq: null, annualRatePercent: null, hoursPerYear: 0 }]) {
            const parsed = saveLaborTemplateSchema.parse({ ...tunnel, depreciation })
            expect(parsed.depreciation ?? null).toBeNull()
            expect(templateDepreciation({ depreciationCategory: parsed.depreciation?.category })).toBeNull()
            expect(hourly(parsed).toFixed(10)).toBe("526.7034961600")
        }
    })

    test("depreciación completa: Q67.50/h y total Q594.20349616/h", () => {
        const parsed = saveLaborTemplateSchema.parse({ ...tunnel, depreciation: { category: "machinery_vehicles", assetCostGtq: 1_500_000, residualValueGtq: 150_000, annualRatePercent: 20, hoursPerYear: 4000 } })
        expect(templateDepreciation({ depreciationCategory: parsed.depreciation!.category, depreciationAssetCostGtq: 1_500_000, depreciationResidualValueGtq: 150_000, depreciationAnnualRatePercent: 20, depreciationHoursPerYear: 4000 })?.hourlyCostGtq).toBe("67.5")
        expect(hourly(parsed).toFixed()).toBe("594.20349616")
    })

    test("categoría elegida con campos faltantes: rechaza y nombra cada faltante", () => {
        expect(issues({ ...tunnel, depreciation: { category: "machinery_vehicles", assetCostGtq: 1_500_000, hoursPerYear: 0 } }).sort()).toEqual([
            "depreciation.annualRatePercent:errors.labor_template_depreciation_field_required",
            "depreciation.hoursPerYear:Too small: expected number to be >0",
            "depreciation.residualValueGtq:errors.labor_template_depreciation_field_required",
        ])
    })

    test("'No aplica' con costo de adquisición capturado: rechaza pidiendo categoría", () => {
        expect(issues({ ...tunnel, depreciation: { category: "", assetCostGtq: 1_500_000 } })).toEqual(["depreciation.category:errors.labor_template_depreciation_category_required"])
    })

    test("con depreciación se conservan residual ≤ costo, tasa (0,100] y horas ≤ 8,784", () => {
        const full = { category: "machinery_vehicles", assetCostGtq: 1_500_000, residualValueGtq: 150_000, annualRatePercent: 20, hoursPerYear: 4000 }
        expect(issues({ ...tunnel, depreciation: { ...full, residualValueGtq: 1_600_000 } })).toEqual(["depreciation.residualValueGtq:Residual value cannot exceed asset cost"])
        expect(issues({ ...tunnel, depreciation: { ...full, annualRatePercent: 100.5 } })).toHaveLength(1)
        expect(issues({ ...tunnel, depreciation: { ...full, hoursPerYear: 8785 } })).toHaveLength(1)
    })
})
