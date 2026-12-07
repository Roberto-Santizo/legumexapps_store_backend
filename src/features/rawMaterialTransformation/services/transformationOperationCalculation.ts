import Decimal from "decimal.js"
import { AppError } from "../../../shared/errors/AppError"
import { conversionFollowsYield, conversionIsDerived } from "../schemas/transformationOperation.schema"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"

export function operationStageCost(stage: { hourlyCostGtq: string; capacityLbPerHour: number; conversionPercentage: number }, gtqPerUsd: string) {
    const capacity = new Decimal(stage.capacityLbPerHour)
    const conversion = new Decimal(stage.conversionPercentage)
    const rate = new Decimal(gtqPerUsd)
    const hourly = new Decimal(stage.hourlyCostGtq)
    if (!capacity.isFinite() || capacity.lte(0) || !conversion.isFinite() || conversion.lte(0)
        || conversion.gt(100) || !rate.isFinite() || rate.lte(0) || !hourly.isFinite() || hourly.isNegative()) {
        throw new AppError(422, "errors.transformation_operation_invalid")
    }
    const equivalent = capacity.times(conversion).div(100)
    const gtq = hourly.div(equivalent)
    return { equivalent, gtq, usd: gtq.div(rate) }
}

// Energía del equipo de la etapa (túnel): costo Q por hora = kW × tarifa, repartido entre las mismas
// lb/h equivalentes que la mano de obra. Equivale a kW × horas × tarifa ÷ libras, con horas = libras ÷ lb/h.
type CapacityStage = { capacityLbPerHour: number; conversionPercentage: number }

// Costo por hora del equipo (energía o depreciación) repartido entre las lb/h equivalentes de la etapa.
function stageHourlyCost(hourlyCostGtq: string | undefined, stage: CapacityStage, gtqPerUsd: string) {
    if (hourlyCostGtq === undefined) return { gtq: new Decimal(0), usd: new Decimal(0) }
    const hourly = new Decimal(hourlyCostGtq)
    if (!hourly.isFinite() || hourly.isNegative()) throw new AppError(422, "errors.transformation_operation_invalid")
    const { equivalent } = operationStageCost({ hourlyCostGtq: "0", capacityLbPerHour: stage.capacityLbPerHour, conversionPercentage: stage.conversionPercentage }, gtqPerUsd)
    const gtq = hourly.div(equivalent)
    return { gtq, usd: gtq.div(new Decimal(gtqPerUsd)) }
}

export function operationStageEnergyCost(stage: CapacityStage & { energy?: { hourlyCostGtq: string } }, gtqPerUsd: string) {
    return stageHourlyCost(stage.energy?.hourlyCostGtq, stage, gtqPerUsd)
}

// Depreciación del equipo: mismo reparto por hora que la energía (horas = libras ÷ lb/h).
export function operationStageDepreciationCost(stage: CapacityStage & { depreciation?: { hourlyCostGtq: string } }, gtqPerUsd: string) {
    return stageHourlyCost(stage.depreciation?.hourlyCostGtq, stage, gtqPerUsd)
}

// % Conversión efectivo de una etapa (regla única, ver conversionIsDerived): materia prima -> rendimiento
// de la transformación; estado de salida -> 100 %; estado intermedio -> su propio %.
export function stageConversion(stage: { inputState: OperationSnapshot["stages"][number]["inputState"]; conversionPercentage?: number },
    targetState: OperationSnapshot["configuration"]["targetState"], yieldPercentage: number | string): number {
    if (conversionFollowsYield(stage.inputState)) {
        const value = new Decimal(yieldPercentage)
        if (!value.isFinite() || value.lte(0) || value.gt(100)) throw new AppError(422, "errors.raw_material_transformation_invalid_yield")
        return value.toNumber()
    }
    if (conversionIsDerived(stage.inputState, targetState)) return 100
    if (stage.conversionPercentage === undefined) throw new AppError(422, "errors.transformation_operation_invalid")
    return stage.conversionPercentage
}

// Calcula C, B/C y USD por libra de cada etapa con la conversión efectiva del rendimiento indicado.
export function calculateOperationSnapshot(snapshot: OperationSnapshot, yieldPercentage: number | string): OperationSnapshot {
    const stored = (value: Decimal) => value.toDecimalPlaces(12, Decimal.ROUND_HALF_UP).toNumber()
    return { ...snapshot, stages: snapshot.stages.map(stage => {
        const derived = conversionIsDerived(stage.inputState, snapshot.configuration.targetState)
        const conversionPercentage = stageConversion(stage, snapshot.configuration.targetState, yieldPercentage)
        const bound = { ...stage, conversionPercentage, baseConversionPercentage: derived ? conversionPercentage : stage.baseConversionPercentage }
        const result = operationStageCost(bound, snapshot.rate.gtqPerUsd)
        const { energyCostGtqPerPound: _gtq, energyCostUsdPerProcessedPound: _usd,
            depreciationCostGtqPerPound: _depGtq, depreciationCostUsdPerProcessedPound: _depUsd, ...base } = bound
        const energy = bound.energy ? operationStageEnergyCost(bound, snapshot.rate.gtqPerUsd) : null
        const depreciation = bound.depreciation ? operationStageDepreciationCost(bound, snapshot.rate.gtqPerUsd) : null
        return { ...base, equivalentLbPerHour: stored(result.equivalent), costGtqPerPound: stored(result.gtq), costUsdPerProcessedPound: stored(result.usd),
            ...(energy ? { energyCostGtqPerPound: stored(energy.gtq), energyCostUsdPerProcessedPound: stored(energy.usd) } : {}),
            ...(depreciation ? { depreciationCostGtqPerPound: stored(depreciation.gtq), depreciationCostUsdPerProcessedPound: stored(depreciation.usd) } : {}) }
    }) }
}
