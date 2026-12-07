import { Op, literal } from "sequelize"
import type { Transaction, WhereOptions } from "sequelize"
import sequelize from "../../../database/connection"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { toDecimal } from "../../../shared/utils/money.util"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import TransformationLineCapacity from "../models/TransformationLineCapacity.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import type { TransformationRevisionTrigger } from "../models/RawMaterialTransformationRevision.model"
import type { OperationSnapshot } from "../schemas/transformationOperation.schema"
import { calculateTransformation } from "./rawMaterialTransformationCalculation"
import type { TransformationCalculationResult } from "./rawMaterialTransformationCalculation"
import { calculateOperationSnapshot } from "./transformationOperationCalculation"
import { configurationDto } from "./transformationConfiguration.service"
import { templateDepreciation, templateEnergy, withTemplateEquipment } from "./templateEquipment"
import { calculationColumns, costInputs, effectiveYield, orderedCosts, recordTransformationRevision, storedCalculationInput } from "./transformationHistory"

// Qué cambió. Cada disparador sabe qué transformaciones afecta y qué parte de su snapshot reemplaza;
// el cálculo es siempre el mismo (calculateOperationSnapshot + calculateTransformation).
//   - source_cost / labor_template / line_capacity / manual: conectados.
//   - exchange_rate / configuration: PREPARADOS, sin conectar a ningún guardado (decisión pendiente).
//     Para activarlos, el guardado de la tasa o de la configuración debe tomar el lock de
//     transformaciones (2) antes del suyo (4) y llamar a recalculateAffectedTransformations.
export type RecalculationTrigger =
    | { kind: "source_cost"; sourceId: number; previousCostPerPound: number | string; previousYieldPercentage?: number | string | null }
    | { kind: "labor_template"; templateId: number }
    | { kind: "manual"; transformationId: number }
    | { kind: "exchange_rate" }
    | { kind: "configuration"; configurationId: number }
    | { kind: "line_capacity"; capacityId: number; sourceId: number; templateId: number; stage: string; previousCapacityLbPerHour: number | null; previousInputState: string | null }

export interface RecalculatedTransformation {
    transformationId: number
    processedCode: string
    revision: number
    previousCatalogCostPerPound: number | null
    catalogCostPerPound: number
}

interface Context {
    trigger: RecalculationTrigger
    revisionTrigger: TransformationRevisionTrigger
    reason: string
    reference: Record<string, unknown> | null
    adjust: (snapshot: OperationSnapshot) => OperationSnapshot
}

const AFFECTED_INCLUDE = [
    { model: RawMaterialTransformationCost, as: "costs" },
    { model: UnprocessedRawMaterial, as: "unprocessedRawMaterial" },
    { model: RawMaterial, as: "processedRawMaterial", attributes: ["id", "code", "costPerUnit"] },
]

const unchanged = (snapshot: OperationSnapshot) => snapshot
const containsStage = (fragment: Record<string, unknown>) =>
    literal(`"RawMaterialTransformation"."operationSnapshot"->'stages' @> ${sequelize.escape(JSON.stringify([fragment]))}::jsonb`)

async function context(trigger: RecalculationTrigger, transaction: Transaction): Promise<Context> {
    switch (trigger.kind) {
        case "source_cost": {
            const source = await UnprocessedRawMaterial.findByPk(trigger.sourceId, { transaction })
            if (!source) throw new NotFoundError("UnprocessedRawMaterial", trigger.sourceId)
            const changes: string[] = []
            if (!toDecimal(trigger.previousCostPerPound).equals(toDecimal(source.costPerPound))) {
                changes.push(`costo USD ${toDecimal(trigger.previousCostPerPound).toFixed()} → ${toDecimal(source.costPerPound).toFixed()} por libra`)
            }
            const previousYield = trigger.previousYieldPercentage
            if (source.yieldPercentage != null && (previousYield == null || !toDecimal(previousYield).equals(toDecimal(source.yieldPercentage)))) {
                changes.push(`recuperación ${previousYield == null ? "sin dato" : `${toDecimal(previousYield).toFixed()} %`} → ${toDecimal(source.yieldPercentage).toFixed()} %`)
            }
            const reason = `Cambio en la materia prima de origen ${source.code}: ${changes.join("; ") || "sin cambios de costo ni recuperación"}`
            return { trigger, revisionTrigger: "source_cost", reason, adjust: unchanged,
                reference: { sourceId: source.id, sourceCode: source.code, previousCostPerPound: String(trigger.previousCostPerPound), costPerPound: String(source.costPerPound),
                    previousYieldPercentage: previousYield == null ? null : String(previousYield), yieldPercentage: source.yieldPercentage == null ? null : String(source.yieldPercentage) } }
        }
        case "labor_template": {
            const template = await LaborTemplate.findByPk(trigger.templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
            if (!template) throw new NotFoundError("LaborTemplate", trigger.templateId)
            const revision = await LaborTemplateRevision.findOne({ where: { templateId: template.id, revision: template.revision }, transaction })
            if (!revision) throw new AppError(422, "errors.transformation_template_unavailable")
            // Solo cambia lo que viene de la plantilla (costo Q/h, energía, depreciación, revisión y nombres); capacidad,
            // conversión, tasa guardada y demás datos de la línea se conservan.
            const adjust = (snapshot: OperationSnapshot): OperationSnapshot => ({ ...snapshot, stages: snapshot.stages.map(stage => stage.templateId !== template.id ? stage : withTemplateEquipment({
                ...stage, templateRevision: template.revision, templateCode: template.code, templateName: template.displayName,
                lineName: revision.snapshot.line.displayName, shift: revision.snapshot.line.shift, hourlyCostGtq: String(template.hourlyCostGtq),
            }, template)) })
            return { trigger, revisionTrigger: "labor_template", adjust,
                reason: `Cambio en plantilla ${template.code} (${template.displayName}), revisión ${template.revision}`,
                reference: { templateId: template.id, templateCode: template.code, templateRevision: template.revision, hourlyCostGtq: String(template.hourlyCostGtq),
                    energyHourlyCostGtq: templateEnergy(template)?.hourlyCostGtq ?? null,
                    depreciationHourlyCostGtq: templateDepreciation(template)?.hourlyCostGtq ?? null } }
        }
        case "line_capacity": {
            const capacity = await TransformationLineCapacity.findByPk(trigger.capacityId, { include: [{ model: UnprocessedRawMaterial, as: "source" }, { model: LaborTemplate, as: "template" }], transaction })
            if (!capacity) throw new NotFoundError("TransformationLineCapacity", trigger.capacityId)
            const value = Number(capacity.capacityLbPerHour)
            const inputState = capacity.inputState as OperationSnapshot["stages"][number]["inputState"]
            // Reemplaza las lb/h (y el estado en que se miden) de las etapas de esa plantilla y etapa;
            // costo de plantilla, conversión propia y tasa guardados se conservan.
            const adjust = (snapshot: OperationSnapshot): OperationSnapshot => ({ ...snapshot, stages: snapshot.stages.map(stage =>
                stage.templateId !== capacity.templateId || stage.stage !== capacity.stage ? stage : {
                    ...stage, inputState, capacityLbPerHour: value, baseCapacityLbPerHour: value, capacityId: capacity.id as number, capacityRevision: capacity.revision,
                }) })
            const previous = trigger.previousCapacityLbPerHour == null ? "sin dato" : `${toDecimal(trigger.previousCapacityLbPerHour).toFixed()} lb/h`
            return { trigger, revisionTrigger: "line_capacity", adjust,
                reason: `Cambio de rendimiento de ${capacity.template.code} (${capacity.stage}) con ${capacity.source.code}: ${previous} → ${toDecimal(value).toFixed()} lb/h`,
                reference: { capacityId: capacity.id, capacityRevision: capacity.revision, templateId: capacity.templateId, sourceCode: capacity.source.code, stage: capacity.stage,
                    previousCapacityLbPerHour: trigger.previousCapacityLbPerHour, capacityLbPerHour: value, previousInputState: trigger.previousInputState, inputState } }
        }
        case "manual":
            return { trigger, revisionTrigger: "manual_recalculation", reason: "Recálculo manual con los datos guardados", reference: null, adjust: unchanged }
        case "exchange_rate": {
            const rate = await TransformationExchangeRate.findByPk(1, { transaction })
            if (!rate) throw new AppError(422, "errors.transformation_rate_required")
            const current = { revision: rate.revision, gtqPerUsd: String(rate.gtqPerUsd), rateDate: rate.rateDate, source: rate.source }
            return { trigger, revisionTrigger: "exchange_rate", reason: `Cambio de tasa de cambio, revisión ${rate.revision}`,
                reference: { rateRevision: rate.revision, gtqPerUsd: current.gtqPerUsd }, adjust: snapshot => ({ ...snapshot, rate: current }) }
        }
        case "configuration": {
            const record = await TransformationConfiguration.findByPk(trigger.configurationId, { transaction })
            if (!record) throw new NotFoundError("TransformationConfiguration", trigger.configurationId)
            const configuration = configurationDto(record)
            const adjust = (snapshot: OperationSnapshot): OperationSnapshot => ({ ...snapshot, stages: snapshot.stages.map(stage => {
                if ((stage.configurationId ?? snapshot.configuration.id) !== configuration.id) return stage
                const parameter = configuration.stages.find(row => row.stage === stage.stage && row.templateId === stage.templateId)
                if (!parameter) throw new AppError(422, "errors.transformation_operation_conflict")
                // Las lb/h no vienen de la configuración sino del catálogo (disparador line_capacity).
                return { ...stage, configurationRevision: configuration.revision, conversionPercentage: parameter.conversionPercentage ?? stage.conversionPercentage,
                    baseConversionPercentage: parameter.conversionPercentage ?? stage.baseConversionPercentage }
            }) })
            return { trigger, revisionTrigger: "configuration", adjust,
                reason: `Cambio en parámetros ${configuration.displayName}, revisión ${configuration.revision}`,
                reference: { configurationId: configuration.id, configurationRevision: configuration.revision } }
        }
    }
}

function affectedWhere(trigger: RecalculationTrigger): WhereOptions {
    switch (trigger.kind) {
        case "source_cost": return { unprocessedRawMaterialId: trigger.sourceId }
        case "labor_template": return { [Op.and]: [containsStage({ templateId: trigger.templateId })] }
        case "manual": return { id: trigger.transformationId }
        case "line_capacity": return { [Op.and]: [{ unprocessedRawMaterialId: trigger.sourceId }, containsStage({ templateId: trigger.templateId, stage: trigger.stage })] }
        case "exchange_rate": return { operationSnapshot: { [Op.ne]: null } }
        case "configuration": return { [Op.or]: [
            containsStage({ configurationId: trigger.configurationId }),
            literal(`("RawMaterialTransformation"."operationSnapshot"->'configuration'->>'id')::int = ${Number(trigger.configurationId)}`),
        ] }
    }
}

// Cuántas transformaciones usan una plantilla en sus líneas de operación (se recalcularán al guardarla).
export async function countTransformationsUsingTemplate(templateId: number): Promise<number> {
    return RawMaterialTransformation.count({ where: affectedWhere({ kind: "labor_template", templateId }) })
}

interface Plan {
    transformation: RawMaterialTransformation
    operationSnapshot: OperationSnapshot | null
    calculation: TransformationCalculationResult
}

// Recalcula, en la transacción de quien llama (que ya tiene el lock de transformaciones), todas las
// transformaciones afectadas por un disparador, con la ÚNICA fórmula del servidor, y actualiza su
// costo en el catálogo. Todo o nada: primero se calculan todas (sin escribir) y, si alguna falla, se
// rechaza con la lista de códigos para que no quede el catálogo mezclado entre costos nuevos y viejos.
export async function recalculateAffectedTransformations(trigger: RecalculationTrigger, options: { userId: number; transaction: Transaction }): Promise<RecalculatedTransformation[]> {
    const { transaction } = options
    const current = await context(trigger, transaction)
    const affected = await RawMaterialTransformation.findAll({ where: affectedWhere(trigger), include: AFFECTED_INCLUDE, order: [["id", "ASC"]], transaction })

    const plans: Plan[] = []
    const failures: string[] = []
    for (const transformation of affected) {
        try {
            const yieldPercentage = effectiveYield(transformation, transformation.unprocessedRawMaterial)
            const operationSnapshot = transformation.operationSnapshot ? calculateOperationSnapshot(current.adjust(transformation.operationSnapshot), yieldPercentage) : null
            const calculation = calculateTransformation(storedCalculationInput(transformation, transformation.unprocessedRawMaterial, transformation.costs ?? [], operationSnapshot))
            plans.push({ transformation, operationSnapshot, calculation })
        } catch (error) {
            if (!(error instanceof AppError)) throw error
            failures.push(transformation.processedRawMaterial?.code ?? `#${transformation.id}`)
        }
    }
    if (failures.length) throw new AppError(422, "errors.transformation_recalculation_failed", { codes: failures.join(", "), count: failures.length })

    const results: RecalculatedTransformation[] = []
    for (const { transformation, operationSnapshot, calculation } of plans) {
        const costs = orderedCosts(transformation.costs ?? [])
        const previous = transformation.processedRawMaterial?.costPerUnit ?? null
        await transformation.update({ ...calculationColumns(calculation), yieldPercentage: effectiveYield(transformation, transformation.unprocessedRawMaterial), operationSnapshot }, { transaction })
        for (const [index, cost] of costs.entries()) {
            // Texto exacto a 12 decimales: un Number podría alterar la última cifra.
            const value = calculation.exact.lines[index]
            if (!toDecimal(cost.costUsdPerProcessedPound).equals(value)) await cost.update({ costUsdPerProcessedPound: value as unknown as number }, { transaction })
        }
        await RawMaterial.update({ costPerUnit: calculation.exact.processedCostUsd as unknown as number }, { where: { id: transformation.processedRawMaterialId }, transaction })
        const revision = await recordTransformationRevision({
            transformation, source: transformation.unprocessedRawMaterial, costs: costInputs(costs), calculation, operationSnapshot,
            trigger: current.revisionTrigger, reason: current.reason, triggerReference: current.reference,
            previousCatalogCostPerPound: previous, userId: options.userId,
        }, transaction)
        results.push({
            transformationId: transformation.id as number, processedCode: transformation.processedRawMaterial?.code ?? "", revision,
            previousCatalogCostPerPound: previous == null ? null : Number(previous), catalogCostPerPound: calculation.catalogCostPerPound,
        })
    }
    return results
}
