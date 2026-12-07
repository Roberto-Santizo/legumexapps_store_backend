import type { Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import type { TransformationRevisionSnapshot, TransformationRevisionTrigger } from "../models/RawMaterialTransformationRevision.model"
import type UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"
import type { TransformationCalculationInput, TransformationCalculationResult, TransformationCostInput } from "./rawMaterialTransformationCalculation"

// Todas las escrituras de transformaciones (guardar, recalcular por origen o por plantilla) se
// serializan con este lock. Orden fijo de locks para no trabarse: transformaciones (2) → parámetros
// y tasa (4) → laboral (3). Quien guarda una plantilla toma el 2 ANTES del 3.
const WRITE_LOCK_KEYS = { namespace: 174226, key: 2 }

export async function acquireTransformationWriteLock(transaction: Transaction): Promise<void> {
    await sequelize.query("SELECT pg_advisory_xact_lock(:namespace, :key)", { replacements: WRITE_LOCK_KEYS, transaction })
}

export function orderedCosts(costs: RawMaterialTransformationCost[]): RawMaterialTransformationCost[] {
    return [...costs].sort((a, b) => a.sortOrder - b.sortOrder)
}

export function costInputs(costs: RawMaterialTransformationCost[]): TransformationCostInput[] {
    return orderedCosts(costs).map(cost => ({
        category: cost.category,
        conceptName: cost.conceptName,
        amount: cost.amount,
        costBasis: cost.costBasis,
        poundsPerUnit: cost.poundsPerUnit,
    }) as TransformationCostInput)
}

// Recuperación vigente: la del origen; si el origen aún no la tiene (anterior a este campo), la que
// guardó la transformación.
export function effectiveYield(transformation: RawMaterialTransformation, source: UnprocessedRawMaterial): number | string {
    return source.yieldPercentage ?? transformation.yieldPercentage
}

// Entradas guardadas de una transformación, con el costo y la recuperación ACTUALES del origen y el snapshot de
// operación indicado (el guardado o uno ajustado por un disparador de recálculo).
export function storedCalculationInput(transformation: RawMaterialTransformation, source: UnprocessedRawMaterial, costs: RawMaterialTransformationCost[],
    operationSnapshot: OperationSnapshot | null = transformation.operationSnapshot): TransformationCalculationInput {
    return {
        inputQuantityPounds: transformation.quantitySnapshot?.inputQuantityPounds,
        operationSnapshot,
        inputCostPerPound: source.costPerPound,
        freightPerPound: transformation.freightPerPound,
        yieldPercentage: effectiveYield(transformation, source),
        costs: costInputs(costs),
    }
}

export function calculationColumns(calculation: TransformationCalculationResult) {
    return {
        quantitySnapshot: calculation.quantitySnapshot,
        // Texto exacto a 12 decimales (ver TransformationCalculationResult.exact).
        inputCostUsdPerPound: calculation.exact.inputCostUsdPerPound as unknown as number,
        freightUsdPerPound: calculation.exact.freightUsdPerPound as unknown as number,
        rawMaterialCostUsd: calculation.exact.rawMaterialCostUsd as unknown as number,
        directLaborCostUsd: calculation.exact.directLaborCostUsd as unknown as number,
        packagingCostUsd: calculation.exact.packagingCostUsd as unknown as number,
        otherCostUsd: calculation.exact.otherCostUsd as unknown as number,
        processedCostUsd: calculation.exact.processedCostUsd as unknown as number,
    }
}

export interface TransformationRevisionInput {
    transformation: RawMaterialTransformation
    source: UnprocessedRawMaterial
    costs: TransformationCostInput[]
    calculation: TransformationCalculationResult
    operationSnapshot: OperationSnapshot | null
    trigger: TransformationRevisionTrigger
    reason: string
    triggerReference?: Record<string, unknown> | null
    previousCatalogCostPerPound: number | string | null
    userId: number
}

const text = (value: unknown) => String(value)

// Registra una revisión del costo y sube transformation.revision. Debe ejecutarse en la misma
// transacción que escribió el costo: si algo falla, no queda ni el costo nuevo ni su registro.
export async function recordTransformationRevision(input: TransformationRevisionInput, transaction: Transaction): Promise<number> {
    const { transformation, source, calculation } = input
    const revision = (transformation.revision ?? 0) + 1
    const snapshot: TransformationRevisionSnapshot = {
        formulaVersion: 1,
        source: { id: source.id as number, code: source.code, displayName: source.displayName, costPerPound: text(source.costPerPound),
            yieldPercentage: source.yieldPercentage == null ? null : text(source.yieldPercentage) },
        freightPerPound: text(transformation.freightPerPound),
        yieldPercentage: text(transformation.yieldPercentage),
        inputQuantityPounds: calculation.quantitySnapshot?.inputQuantityPounds ?? null,
        operation: input.operationSnapshot,
        costs: input.costs.map((cost, index) => ({
            category: cost.category, conceptName: cost.conceptName, amount: text(cost.amount), costBasis: cost.costBasis,
            poundsPerUnit: cost.poundsPerUnit == null ? null : text(cost.poundsPerUnit),
            costUsdPerProcessedPound: calculation.exact.lines[index],
        })),
        // Texto exacto a 12 decimales, igual a lo guardado en el catálogo (un Number alteraba la última cifra).
        results: {
            inputCostUsdPerPound: calculation.exact.inputCostUsdPerPound, freightUsdPerPound: calculation.exact.freightUsdPerPound,
            rawMaterialCostUsd: calculation.exact.rawMaterialCostUsd, directLaborCostUsd: calculation.exact.directLaborCostUsd,
            packagingCostUsd: calculation.exact.packagingCostUsd, otherCostUsd: calculation.exact.otherCostUsd,
            processedCostUsd: calculation.exact.processedCostUsd, catalogCostPerPound: calculation.exact.processedCostUsd,
        },
        quantity: calculation.quantitySnapshot,
    }
    await transformation.update({ revision }, { transaction })
    await RawMaterialTransformationRevision.create({
        transformationId: transformation.id,
        revision,
        trigger: input.trigger,
        reason: input.reason,
        triggerReference: input.triggerReference ?? null,
        createdByUserId: input.userId,
        previousCatalogCostPerPound: input.previousCatalogCostPerPound == null ? null : input.previousCatalogCostPerPound as unknown as number,
        catalogCostPerPound: calculation.exact.processedCostUsd as unknown as number,
        processedCostUsd: calculation.exact.processedCostUsd as unknown as number,
        snapshot,
    }, { transaction })
    return revision
}
