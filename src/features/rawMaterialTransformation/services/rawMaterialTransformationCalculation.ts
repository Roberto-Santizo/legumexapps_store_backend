import Decimal from "decimal.js"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"
import type { TransformationQuantitySnapshot } from "../schemas/transformationQuantity.schema"
import { operationStageCost, operationStageDepreciationCost, operationStageEnergyCost, stageConversion } from "./transformationOperationCalculation"
import { AppError } from "../../../shared/errors/AppError"
import { toDecimal } from "../../../shared/utils/money.util"
import {
    COST_BASES_REQUIRING_POUNDS,
    TRANSFORMATION_STORAGE_DECIMALS,
    TransformationCostBasis,
    TransformationCostCategory,
} from "../constants/rawMaterialTransformation.constant"

// Todos los importes están en USD.
export interface TransformationCostInput {
    category: TransformationCostCategory
    conceptName: string
    amount: number | string
    costBasis: TransformationCostBasis
    poundsPerUnit?: number | string | null
}

export interface TransformationCalculationInput {
    inputQuantityPounds?: number | string | null
    operationSnapshot?: OperationSnapshot | null
    inputCostPerPound: number | string
    freightPerPound: number | string
    yieldPercentage: number | string
    costs: TransformationCostInput[]
}

interface TransformationCostLineResult {
    costUsdPerProcessedPound: number
}

export interface TransformationCalculationResult {
    quantitySnapshot: TransformationQuantitySnapshot | null
    inputCostUsdPerPound: number
    freightUsdPerPound: number
    rawMaterialCostUsd: number
    directLaborCostUsd: number
    packagingCostUsd: number
    otherCostUsd: number
    processedCostUsd: number
    // Valor que se escribe en rawMaterials.costPerUnit (escala del catálogo, 12 decimales).
    catalogCostPerPound: number
    lines: TransformationCostLineResult[]
    // Los mismos importes como TEXTO exacto a 12 decimales: es lo que se guarda en las columnas DECIMAL(24,12).
    // Los campos numéricos de arriba son para mostrar; un Number puede alterar la última cifra (33333.333333333333
    // se leería 33333.333333333336), por eso nunca se persisten (auditoría 2026-11-30).
    exact: {
        inputCostUsdPerPound: string
        freightUsdPerPound: string
        rawMaterialCostUsd: string
        directLaborCostUsd: string
        packagingCostUsd: string
        otherCostUsd: string
        processedCostUsd: string
        lines: string[]
    }
}

// Solo se redondea al guardar (12 decimales): los subtotales se calculan siempre con los valores
// completos, nunca con un intermedio ya redondeado.
const MAX_PROCESSED_COST_PER_POUND = 999_999
const toStored = (value: Decimal): number => value.toDecimalPlaces(TRANSFORMATION_STORAGE_DECIMALS, Decimal.ROUND_HALF_UP).toNumber()
const toExact = (value: Decimal): string => value.toDecimalPlaces(TRANSFORMATION_STORAGE_DECIMALS, Decimal.ROUND_HALF_UP).toFixed()
// Cada entrada se lleva a la escala de SU columna (costos 12 decimales; rendimiento y lb por unidad 4) antes de
// calcular, igual que PostgreSQL al guardarla: crear y recalcular con lo guardado dan el mismo costo
// (reauditoría 3: un flete 1000.3000000000001 daba 20006.000000000002 al crear y 20006 al recalcular).
const YIELD_AND_POUNDS_DECIMALS = 4
const asStored = (value: number | string | null | undefined, decimals: number): Decimal =>
    toDecimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP)

function costPerProcessedPound(cost: TransformationCostInput, yieldFraction: Decimal): Decimal {
    const amount = asStored(cost.amount, TRANSFORMATION_STORAGE_DECIMALS)
    if (cost.costBasis === "per_processed_pound") return amount
    if (cost.costBasis === "per_input_pound") return amount.dividedBy(yieldFraction)
    const pounds = asStored(cost.poundsPerUnit, YIELD_AND_POUNDS_DECIMALS)
    if (!pounds.isPositive() || pounds.isZero()) {
        throw new AppError(422, "errors.raw_material_transformation_pounds_per_unit_required", { concept: cost.conceptName })
    }
    return amount.dividedBy(pounds)
}

// Costo procesado (USD/lb) = ((costo MP + flete) / rendimiento) + mano de obra + empaques + otros
// (otros incluye la energía de los equipos de las etapas).
// Materia prima y flete son por libra de entrada; cada costo adicional se lleva a USD por libra
// procesada según su base. Es la única implementación de la fórmula: la vista previa, el guardado y
// el recálculo de transformaciones hermanas llaman a esta función.
export function calculateTransformation(input: TransformationCalculationInput): TransformationCalculationResult {
    const yieldPercentage = asStored(input.yieldPercentage, YIELD_AND_POUNDS_DECIMALS)
    if (yieldPercentage.lessThanOrEqualTo(0) || yieldPercentage.greaterThan(100)) throw new AppError(422, "errors.raw_material_transformation_invalid_yield")
    const yieldFraction = yieldPercentage.dividedBy(100)

    const inputCost = asStored(input.inputCostPerPound, TRANSFORMATION_STORAGE_DECIMALS)
    const freight = asStored(input.freightPerPound, TRANSFORMATION_STORAGE_DECIMALS)
    const rawMaterialCost = inputCost.plus(freight).dividedBy(yieldFraction)

    // Las etapas medidas en materia prima convierten con este mismo rendimiento (regla única de stageConversion).
    const boundStage = <T extends NonNullable<typeof input.operationSnapshot>["stages"][number]>(stage: T): T =>
        ({ ...stage, conversionPercentage: stageConversion(stage, input.operationSnapshot!.configuration.targetState, input.yieldPercentage) })
    const totals: Record<TransformationCostCategory, Decimal> = { direct_labor: new Decimal(0), packaging: new Decimal(0), other: new Decimal(0) }
    if (input.operationSnapshot) {
        if (input.costs.some(cost => cost.category === "direct_labor" && !toDecimal(cost.amount).isZero())) {
            throw new AppError(422, "errors.transformation_duplicate_labor")
        }
        for (const stage of input.operationSnapshot.stages) {
            const bound = boundStage(stage)
            totals.direct_labor = totals.direct_labor.plus(operationStageCost(bound, input.operationSnapshot.rate.gtqPerUsd).usd)
            // Energía y depreciación del equipo (túnel): costos indirectos de fabricación, no mano de obra.
            totals.other = totals.other.plus(operationStageEnergyCost(bound, input.operationSnapshot.rate.gtqPerUsd).usd)
                .plus(operationStageDepreciationCost(bound, input.operationSnapshot.rate.gtqPerUsd).usd)
        }
    }
    const lineValues: Decimal[] = []
    const lines = input.costs.map(cost => {
        if (!COST_BASES_REQUIRING_POUNDS.includes(cost.costBasis) && cost.poundsPerUnit != null) {
            throw new AppError(422, "errors.raw_material_transformation_pounds_per_unit_not_allowed", { concept: cost.conceptName })
        }
        const line = costPerProcessedPound(cost, yieldFraction)
        totals[cost.category] = totals[cost.category].plus(line)
        lineValues.push(line)
        return { costUsdPerProcessedPound: toStored(line) }
    })

    const processed = rawMaterialCost.plus(totals.direct_labor).plus(totals.packaging).plus(totals.other)
    // El costo procesado va al catálogo de materias primas (mismo tope que su captura: 999,999 USD/lb). Cada parte
    // por libra es ≤ al total, así que esto también asegura que quepan en sus columnas DECIMAL(24,12). Se rechaza
    // antes de mostrarse como válido (auditoría 2026-11-30: 1,000,000,000 ÷ 0.0001 lb fallaba al guardar).
    if (processed.greaterThan(MAX_PROCESSED_COST_PER_POUND)) {
        throw new AppError(422, "errors.raw_material_transformation_cost_too_large", { max: "999,999" })
    }
    let quantitySnapshot: TransformationQuantitySnapshot | null = null
    if (input.inputQuantityPounds != null) {
        const quantity = toDecimal(input.inputQuantityPounds)
        if (!quantity.isFinite() || quantity.lte(0) || quantity.gt(9_999_999_999)) {
            throw new AppError(422, "errors.raw_material_transformation_invalid_quantity")
        }
        const output = quantity.times(yieldFraction)
        quantitySnapshot = {
            formulaVersion: 1,
            inputQuantityPounds: quantity.toNumber(),
            expectedOutputPounds: toStored(output),
            expectedLossPounds: toStored(quantity.minus(output)),
            totalCostUsd: toStored(processed.times(output)),
            stages: (input.operationSnapshot?.stages ?? []).map(stage => ({
                stage: stage.stage,
                ...(stage.selectionKey ? { selectionKey: stage.selectionKey, templateName: stage.templateName, lineName: stage.lineName } : {}),
                // Cada conversión ya apunta a la misma salida; no volver a aplicar el rendimiento global.
                estimatedHours: toStored(output.div(operationStageCost(boundStage(stage), input.operationSnapshot!.rate.gtqPerUsd).equivalent)),
            })),
        }
    }
    return {
        quantitySnapshot,
        inputCostUsdPerPound: toStored(inputCost),
        freightUsdPerPound: toStored(freight),
        rawMaterialCostUsd: toStored(rawMaterialCost),
        directLaborCostUsd: toStored(totals.direct_labor),
        packagingCostUsd: toStored(totals.packaging),
        otherCostUsd: toStored(totals.other),
        processedCostUsd: toStored(processed),
        // Al catálogo va el mismo costo procesado (12 decimales): redondearlo a 4 alteraba costos pequeños.
        catalogCostPerPound: toStored(processed),
        lines,
        exact: {
            inputCostUsdPerPound: toExact(inputCost), freightUsdPerPound: toExact(freight), rawMaterialCostUsd: toExact(rawMaterialCost),
            directLaborCostUsd: toExact(totals.direct_labor), packagingCostUsd: toExact(totals.packaging), otherCostUsd: toExact(totals.other),
            processedCostUsd: toExact(processed), lines: lineValues.map(toExact),
        },
    }
}
