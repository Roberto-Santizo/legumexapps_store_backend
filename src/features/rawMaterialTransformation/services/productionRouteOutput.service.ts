import Decimal from "decimal.js"
import { col, fn, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError } from "../../../shared/errors/AppError"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTranslation from "../../rawMaterial/models/RawMaterialTranslation.model"
import { toDecimal } from "../../../shared/utils/money.util"
import { TRANSFORMATION_STORAGE_DECIMALS } from "../constants/rawMaterialTransformation.constant"
import LaborTemplate from "../models/LaborTemplate.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { OPERATION_STAGES, transformationOperationSchema } from "../schemas/transformationOperation.schema"
import type { TransformationOperationInput } from "../schemas/transformationOperation.schema"
import type { SaveRawMaterialTransformationInput } from "../schemas/rawMaterialTransformation.schema"
import type { TransformationCalculationResult } from "./rawMaterialTransformationCalculation"
import { productionRouteOutputSchema } from "../schemas/productionRouteOutput.schema"
import type { ProductionRouteOutputInput } from "../schemas/productionRouteOutput.schema"
import { acquireTransformationWriteLock, calculationColumns, orderedCosts } from "./transformationHistory"
import { saveConfigurationInTransaction } from "./transformationConfiguration.service"
import { calculateTransformationInTransaction, createTransformationInTransaction, rawMaterialTransformationService, updateTransformationInTransaction } from "./rawMaterialTransformation.service"

type SavedRoute = Awaited<ReturnType<typeof saveConfigurationInTransaction>>

const lowerEquals = (column: string, value: string) => sqlWhere(fn("lower", col(column)), value.toLowerCase())

// Operación "vigente" con TODAS las etapas de la ruta en orden de etapa: la misma que arma el formulario de
// transformación (operationFromLines(defaultOperationLines(...))) cuando el producto tiene una sola ruta.
async function routeOperation(route: SavedRoute, transaction: Transaction): Promise<TransformationOperationInput> {
    const rate = await TransformationExchangeRate.findByPk(1, { transaction })
    if (!rate) throw new AppError(422, "errors.transformation_rate_required")
    const ordered = [...route.stages].sort((a, b) => OPERATION_STAGES.indexOf(a.stage) - OPERATION_STAGES.indexOf(b.stage))
    // Una sola consulta para todas las plantillas de la ruta.
    const templates = new Map((await LaborTemplate.findAll({ where: { id: ordered.map(stage => stage.templateId) }, transaction })).map(row => [row.id as number, row]))
    const stages = []
    for (const stage of ordered) {
        const template = templates.get(stage.templateId)
        if (!template?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
        if (stage.capacityLbPerHour == null) throw new AppError(422, "errors.transformation_line_capacity_missing", { template: template.code, source: route.sourceCode })
        stages.push({ stage: stage.stage, templateRevision: template.revision, capacityLbPerHour: Number(stage.capacityLbPerHour),
            conversionPercentage: stage.conversionPercentage, configurationId: route.id, configurationRevision: route.revision, templateId: stage.templateId })
    }
    return transformationOperationSchema.parse({ mode: "current", configurationId: route.id, configurationRevision: route.revision, rateRevision: rate.revision,
        sourceCode: route.sourceCode, targetCode: route.targetCode, stages })
}

// Arma la entrada de la transformación desde la ruta guardada: el costo y la recuperación los pone el catálogo de
// origen; el código de salida es el de la ruta.
async function transformationInput(route: SavedRoute, output: ProductionRouteOutputInput["output"], transaction: Transaction) {
    const source = await UnprocessedRawMaterial.findOne({ where: lowerEquals("code", route.sourceCode), transaction })
    if (!source) throw new AppError(422, "errors.transformation_source_not_found", { code: route.sourceCode })
    if (source.yieldPercentage == null) throw new AppError(422, "errors.transformation_source_yield_required", { code: source.code })
    const processed = await RawMaterial.findOne({ where: lowerEquals("code", route.targetCode), transaction })
    const existing = processed ? await RawMaterialTransformation.findOne({ where: { processedRawMaterialId: processed.id }, transaction }) : null
    const input: SaveRawMaterialTransformationInput = {
        unprocessedCode: source.code, processedCode: route.targetCode,
        processedName: output.processedName, processedNameEn: output.processedNameEn, ingredientType: output.ingredientType,
        linkExistingRawMaterial: existing ? undefined : output.linkExistingRawMaterial,
        expectedRevision: existing ? output.expectedTransformationRevision : undefined,
        inputQuantityPounds: output.inputQuantityPounds ?? null, operation: await routeOperation(route, transaction),
        // R6: conservar el texto DECIMAL del origen hace que preview, comparación y guardado calculen con las mismas cifras.
        inputCostPerPound: source.costPerPound as unknown as number, freightPerPound: output.freightPerPound,
        yieldPercentage: source.yieldPercentage as unknown as number, costs: output.costs,
    }
    return { input, existing, processed, previousCatalogCostPerPound: processed?.costPerUnit == null ? null : Number(processed.costPerUnit) }
}

// JSON con llaves ordenadas: jsonb no conserva el orden de las llaves.
function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
    if (value && typeof value === "object") return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined)
        .map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`
    return JSON.stringify(value ?? null)
}
const sameAmount = (stored: unknown, next: unknown) => stored == null || next == null ? stored == null && next == null
    : toDecimal(stored as number).equals(toDecimal(next as number).toDecimalPlaces(TRANSFORMATION_STORAGE_DECIMALS, Decimal.ROUND_HALF_UP))

// ¿Guardar dejaría la transformación EXACTAMENTE igual? Compara datos de la MP procesada, entradas, operación, conceptos
// y cada resultado del cálculo a la escala guardada. Si todo es igual no se crea una revisión vacía en el historial.
async function transformationUnchanged(existing: RawMaterialTransformation, processed: RawMaterial, input: SaveRawMaterialTransformationInput,
    calculation: TransformationCalculationResult & { operationSnapshot?: unknown }, transaction: Transaction) {
    const english = await RawMaterialTranslation.findOne({ where: { rawMaterialId: processed.id, language: "en" }, transaction })
    if (processed.code !== input.processedCode || processed.displayName !== input.processedName || processed.ingredientType !== input.ingredientType
        || (english?.displayName ?? undefined) !== (input.processedNameEn || undefined)) return false
    if (!sameAmount(existing.freightPerPound, input.freightPerPound) || !sameAmount(existing.yieldPercentage, input.yieldPercentage)
        || !sameAmount(existing.quantitySnapshot?.inputQuantityPounds ?? null, input.inputQuantityPounds ?? null)) return false
    if (stable(existing.operationSnapshot) !== stable(calculation.operationSnapshot ?? null)) return false
    const columns = calculationColumns(calculation)
    for (const key of ["inputCostUsdPerPound", "freightUsdPerPound", "rawMaterialCostUsd", "directLaborCostUsd", "packagingCostUsd", "otherCostUsd", "processedCostUsd"] as const) {
        if (!sameAmount(existing[key], columns[key])) return false
    }
    const stored = orderedCosts(await RawMaterialTransformationCost.findAll({ where: { transformationId: existing.id }, transaction }))
    return stored.length === input.costs.length && stored.every((cost, index) => {
        const next = input.costs[index]
        return cost.category === next.category && cost.conceptName === next.conceptName && cost.costBasis === next.costBasis
            && sameAmount(cost.amount, next.amount) && sameAmount(cost.poundsPerUnit ?? null, next.poundsPerUnit ?? null)
    })
}

async function saveRoute(id: number | undefined, body: ProductionRouteOutputInput, userId: number, transaction: Transaction) {
    if (!body.route.isActive) throw new AppError(422, "errors.transformation_configuration_inactive")
    // Orden de bloqueos del módulo: transformaciones antes que parámetros.
    await acquireTransformationWriteLock(transaction)
    return saveConfigurationInTransaction(id, body.route, userId, transaction)
}

// Núcleo de "Guardar ruta y actualizar costo" dentro de una transacción ya abierta (también lo usa la carga
// masiva de Producción, que crea cada ruta con su transformación por este mismo camino).
export async function saveRouteOutputInTransaction(id: number | undefined, values: ProductionRouteOutputInput, userId: number, transaction: Transaction) {
    const body = productionRouteOutputSchema.parse(values)
    const previousRouteRevision = id ? (await TransformationConfiguration.findByPk(id, { transaction }))?.revision : undefined
    const route = await saveRoute(id, body, userId, transaction)
    const { input, existing, processed, previousCatalogCostPerPound } = await transformationInput(route, body.output, transaction)
    const reason = `Actualizada desde la ruta ${route.displayName}`
    if (existing && processed) {
        if ((existing.revision ?? 0) !== input.expectedRevision) throw new AppError(409, "errors.raw_material_transformation_version_conflict")
        const unchanged = await transformationUnchanged(existing, processed, input, await calculateTransformationInTransaction(input, transaction), transaction)
        if (!unchanged) await updateTransformationInTransaction(existing.id, input, userId, transaction, reason)
        return { route, transformationId: existing.id, previousCatalogCostPerPound,
            unchanged: unchanged && route.revision === previousRouteRevision }
    }
    return { route, transformationId: await createTransformationInTransaction(input, userId, transaction, reason), previousCatalogCostPerPound, unchanged: false }
}

// Guarda la ruta y crea o actualiza su MP procesada en UNA transacción: si algo falla, no queda nada a medias.
async function save(id: number | undefined, values: ProductionRouteOutputInput, userId: number) {
    const result = await sequelize.transaction(transaction => saveRouteOutputInTransaction(id, values, userId, transaction))
    return { route: result.route, transformation: await rawMaterialTransformationService.getTransformationById(result.transformationId),
        previousCatalogCostPerPound: result.previousCatalogCostPerPound, unchanged: result.unchanged }
}

class PreviewRollback extends Error {
    constructor(readonly result: unknown) { super("preview") }
}

// Vista previa con EXACTAMENTE el mismo camino que guardar (ruta guardada en la transacción, operación armada
// en el servidor, mismo cálculo) y luego se revierte todo: el número que se ve es el que se guardaría.
async function preview(id: number | undefined, values: ProductionRouteOutputInput, userId: number) {
    const body = productionRouteOutputSchema.parse(values)
    try {
        await sequelize.transaction(async transaction => {
            const route = await saveRoute(id, body, userId, transaction)
            const { input, existing, previousCatalogCostPerPound } = await transformationInput(route, body.output, transaction)
            const calculation = await calculateTransformationInTransaction(input, transaction)
            throw new PreviewRollback({ calculation, previousCatalogCostPerPound,
                existingTransformation: existing ? { id: existing.id, revision: existing.revision ?? 0 } : null })
        })
    } catch (error) {
        if (error instanceof PreviewRollback) return error.result
        throw error
    }
    throw new Error("Preview did not complete")
}

export const productionRouteOutputService = { save, preview }
