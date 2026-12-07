import Decimal from "decimal.js"
import type { OperationStageDepreciation, OperationStageEnergy } from "../schemas/transformationOperation.schema"

type Numeric = number | string | null | undefined
type EnergySource = { energyPowerKw?: Numeric; energyRateGtqPerKwh?: Numeric }
type DepreciationSource = {
    depreciationCategory?: string | null; depreciationAssetCostGtq?: Numeric; depreciationResidualValueGtq?: Numeric
    depreciationAnnualRatePercent?: Numeric; depreciationHoursPerYear?: Numeric
}
export type EquipmentSource = EnergySource & DepreciationSource

const stored = (value: Decimal) => value.toDecimalPlaces(12, Decimal.ROUND_HALF_UP).toFixed()

// Energía de una plantilla (túnel): costo Q por hora = kW por hora × tarifa Q/kWh. Sin kW = sin energía.
export function templateEnergy(template: EnergySource): OperationStageEnergy | null {
    if (template.energyPowerKw == null || template.energyRateGtqPerKwh == null) return null
    return { powerKw: Number(template.energyPowerKw), energyRateGtqPerKwh: new Decimal(template.energyRateGtqPerKwh).toFixed(),
        hourlyCostGtq: stored(new Decimal(template.energyPowerKw).times(template.energyRateGtqPerKwh)) }
}

// Depreciación en línea recta (Decreto 10-2012 art. 28 fija solo topes de tasa): costo Q por hora =
// (costo de adquisición − valor residual) × tasa anual % ÷ horas de operación al año. Sin datos = no aplica.
export function templateDepreciation(template: DepreciationSource): OperationStageDepreciation | null {
    const { depreciationCategory: category, depreciationAssetCostGtq: cost, depreciationResidualValueGtq: residual,
        depreciationAnnualRatePercent: rate, depreciationHoursPerYear: hours } = template
    if (category == null || cost == null || residual == null || rate == null || hours == null) return null
    const annual = new Decimal(cost).minus(residual).times(rate).div(100)
    return { category, assetCostGtq: new Decimal(cost).toFixed(), residualValueGtq: new Decimal(residual).toFixed(),
        annualRatePercent: new Decimal(rate).toFixed(), hoursPerYear: new Decimal(hours).toFixed(),
        annualCostGtq: stored(annual), hourlyCostGtq: stored(annual.div(hours)) }
}

// Costo Q por hora completo de una plantilla: mano de obra + energía + depreciación (las que tenga).
export function templateHourlyCostGtq(template: EquipmentSource & { hourlyCostGtq: Numeric }): Decimal {
    return new Decimal(template.hourlyCostGtq ?? 0)
        .plus(templateEnergy(template)?.hourlyCostGtq ?? 0)
        .plus(templateDepreciation(template)?.hourlyCostGtq ?? 0)
}

// Etapa con la energía y la depreciación vigentes de su plantilla (quita las que la plantilla ya no tiene).
export function withTemplateEquipment<T extends object>(stage: T, template: EquipmentSource): T & { energy?: OperationStageEnergy; depreciation?: OperationStageDepreciation } {
    const { energy: _energy, depreciation: _depreciation, ...rest } = stage as T & { energy?: unknown; depreciation?: unknown }
    const energy = templateEnergy(template)
    const depreciation = templateDepreciation(template)
    return { ...rest, ...(energy ? { energy } : {}), ...(depreciation ? { depreciation } : {}) } as T & { energy?: OperationStageEnergy; depreciation?: OperationStageDepreciation }
}
