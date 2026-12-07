import { templateDepreciation, templateEnergy, withTemplateEquipment } from "./templateEquipment"

const source = {
    energyPowerKw: "376.9600", energyRateGtqPerKwh: "1.39723975",
    depreciationCategory: "machinery_vehicles", depreciationAssetCostGtq: "500000.00", depreciationResidualValueGtq: "50000.00",
    depreciationAnnualRatePercent: "20.0000", depreciationHoursPerYear: "4400.00",
}

test("normalizes DECIMAL strings and preserves the existing twelve-decimal equipment costs", () => {
    expect(templateEnergy(source)).toEqual({ powerKw: 376.96, energyRateGtqPerKwh: "1.39723975", hourlyCostGtq: "526.70349616" })
    expect(templateDepreciation(source)).toEqual({ category: "machinery_vehicles", assetCostGtq: "500000", residualValueGtq: "50000",
        annualRatePercent: "20", hoursPerYear: "4400", annualCostGtq: "90000", hourlyCostGtq: "20.454545454545" })
})

test("zero energy tariffs and fully depreciated assets remain explicit zero costs", () => {
    expect(templateEnergy({ ...source, energyRateGtqPerKwh: "0" })?.hourlyCostGtq).toBe("0")
    expect(templateDepreciation({ ...source, depreciationResidualValueGtq: source.depreciationAssetCostGtq })?.hourlyCostGtq).toBe("0")
})

test("partial stored equipment data does not invent a cost", () => {
    expect(templateEnergy({ energyPowerKw: "100" })).toBeNull()
    expect(templateDepreciation({ ...source, depreciationHoursPerYear: null })).toBeNull()
})

test("refreshing or removing equipment leaves the input snapshot and its other parameters unchanged", () => {
    const stage = { templateId: 3, capacityLbPerHour: 2200, hourlyCostGtq: "0", energy: templateEnergy(source)!, depreciation: templateDepreciation(source)! }
    const before = structuredClone(stage)
    const withoutEquipment = withTemplateEquipment(stage, {})
    expect(withoutEquipment).toEqual({ templateId: 3, capacityLbPerHour: 2200, hourlyCostGtq: "0" })
    expect(withTemplateEquipment(stage, { ...source, energyPowerKw: "100" })).toMatchObject({ templateId: 3, capacityLbPerHour: 2200, hourlyCostGtq: "0", energy: { powerKw: 100 } })
    expect(stage).toEqual(before)
})
