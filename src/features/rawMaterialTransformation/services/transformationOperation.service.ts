import type { Transaction } from "sequelize"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import TransformationExchangeRate from "../models/TransformationExchangeRate.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import { conversionIsDerived } from "../schemas/transformationOperation.schema"
import type { OperationSnapshot, TransformationOperationInput } from "../schemas/transformationOperation.schema"
import { calculateOperationSnapshot } from "./transformationOperationCalculation"
import { configurationDto, lockOperationLabor, lockOperationSettings, operationConflict } from "./transformationConfiguration.service"
import { capacitiesForSku, requireCapacity } from "./lineCapacityLookup"
import type { LineCapacityValue } from "./lineCapacityLookup"
import { withTemplateEquipment } from "./templateEquipment"

// Datos de la etapa que vienen del catálogo de rendimientos por línea.
const capacityFields = (capacity: LineCapacityValue) => ({ inputState: capacity.inputState, capacityLbPerHour: capacity.capacityLbPerHour,
    baseCapacityLbPerHour: capacity.capacityLbPerHour, capacityId: capacity.id, capacityRevision: capacity.revision })

function assertIdentity(operation: TransformationOperationInput, snapshot: OperationSnapshot) {
    if (operation.configurationId !== snapshot.configuration.id || operation.configurationRevision !== snapshot.configuration.revision
        || operation.rateRevision !== snapshot.rate.revision) throw operationConflict()
    if (operation.sourceCode.trim().toLowerCase() !== snapshot.configuration.sourceCode.toLowerCase()
        || operation.targetCode.trim().toLowerCase() !== snapshot.configuration.targetCode.toLowerCase()) {
        throw new AppError(422, "errors.transformation_configuration_mismatch")
    }
}
// El rendimiento es el de la transformación: fija la conversión de las etapas medidas en materia prima.
function applyOperationOverrides(snapshot: OperationSnapshot, operation: TransformationOperationInput, yieldPercentage: number | string): OperationSnapshot {
    assertIdentity(operation, snapshot)
    if (operation.mode !== "saved" && operation.stages.length !== snapshot.stages.length) throw operationConflict()
    const keys = operation.stages.map(row => `${row.configurationId ?? snapshot.configuration.id}:${row.stage}`)
    if (new Set(keys).size !== keys.length) throw operationConflict()
    return calculateOperationSnapshot({ ...snapshot, stages: operation.stages.map(override => {
        const stage = snapshot.stages.find(row => row.stage === override.stage
            && (row.configurationId ?? snapshot.configuration.id) === (override.configurationId ?? snapshot.configuration.id))
        if (!stage || override.templateRevision !== stage.templateRevision
            || (override.templateId != null && override.templateId !== stage.templateId)
            || (override.configurationRevision != null && override.configurationRevision !== (stage.configurationRevision ?? snapshot.configuration.revision))) throw operationConflict()
        // Las lb/h son siempre las del catálogo (o las guardadas en el snapshot, que el catálogo mantiene
        // al día): un valor distinto es una versión vieja o un ajuste manual, y se rechaza.
        if (override.capacityLbPerHour !== stage.capacityLbPerHour) throw operationConflict()
        // En etapas con conversión derivada (materia prima o estado de salida) el % enviado se ignora.
        return { ...stage, conversionPercentage: override.conversionPercentage ?? stage.conversionPercentage }
    }) }, yieldPercentage)
}
export async function resolveTransformationOperation(operation: TransformationOperationInput, transaction: Transaction, yieldPercentage: number | string): Promise<OperationSnapshot> {
    if (operation.mode === "saved") {
        const saved = await RawMaterialTransformation.findByPk(operation.savedTransformationId!, { transaction })
        if (!saved?.operationSnapshot) throw new AppError(422, "errors.transformation_operation_invalid")
        return applyOperationOverrides(saved.operationSnapshot, operation, yieldPercentage)
    }
    await lockOperationSettings(transaction)
    await lockOperationLabor(transaction)
    const record = await TransformationConfiguration.findByPk(operation.configurationId, { transaction })
    if (!record) throw new NotFoundError("TransformationConfiguration", operation.configurationId)
    if (!record.isActive) throw new AppError(422, "errors.transformation_configuration_inactive")
    const configuration = configurationDto(record)
    const rate = await TransformationExchangeRate.findByPk(1, { transaction })
    if (!rate) throw new AppError(422, "errors.transformation_rate_required")
    if (configuration.revision !== operation.configurationRevision || rate.revision !== operation.rateRevision) throw operationConflict()
    const capacities = await capacitiesForSku(configuration.targetCode, configuration.targetState, transaction)
    if (operation.stages.some(row => row.configurationId != null)) {
        if (!operation.stages.every(row => row.configurationId != null && row.configurationRevision != null && row.templateId != null)
            || operation.stages[0].configurationId !== configuration.id) throw operationConflict()
        const stages: OperationSnapshot["stages"] = []
        const configurations = new Map([[configuration.id, configuration]])
        const usedTemplates = new Set<string>()
        for (const selected of operation.stages) {
            let current = configurations.get(selected.configurationId!)
            if (!current) {
                const record = await TransformationConfiguration.findByPk(selected.configurationId!, { transaction })
                if (!record?.isActive) throw new AppError(422, "errors.transformation_configuration_inactive")
                current = configurationDto(record)
                configurations.set(current.id, current)
            }
            if (current.sourceCode.toLowerCase() !== operation.sourceCode.toLowerCase()
                || current.targetCode.toLowerCase() !== operation.targetCode.toLowerCase()
                || current.targetState !== configuration.targetState) throw new AppError(422, "errors.transformation_configuration_mismatch")
            if (current.revision !== selected.configurationRevision) throw operationConflict()
            const parameter = current.stages.find(row => row.stage === selected.stage && row.templateId === selected.templateId)
            if (!parameter || usedTemplates.has(`${parameter.stage}:${parameter.templateId}`)) throw operationConflict()
            usedTemplates.add(`${parameter.stage}:${parameter.templateId}`)
            const template = await LaborTemplate.findByPk(parameter.templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
            if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
            const capacity = requireCapacity(capacities, parameter.templateId, parameter.stage, { template: template.code, sku: configuration.targetCode })
            const ownConversion = !conversionIsDerived(capacity.inputState, current.targetState)
            if (capacity.capacityLbPerHour !== selected.capacityLbPerHour || (ownConversion && parameter.conversionPercentage !== selected.conversionPercentage)) throw operationConflict()
            if (template.revision !== selected.templateRevision) throw operationConflict()
            const revision = await LaborTemplateRevision.findOne({ where: { templateId: template.id, revision: template.revision }, transaction })
            if (!revision) throw new AppError(422, "errors.transformation_template_unavailable")
            stages.push(withTemplateEquipment({ ...parameter, selectionKey: `${current.id}:${parameter.stage}`, configurationId: current.id,
                configurationRevision: current.revision, configurationName: current.displayName,
                templateRevision: template.revision, templateCode: template.code, templateName: template.displayName,
                lineName: revision.snapshot.line.displayName, shift: revision.snapshot.line.shift, hourlyCostGtq: String(template.hourlyCostGtq),
                ...capacityFields(capacity), conversionPercentage: parameter.conversionPercentage ?? 0, baseConversionPercentage: parameter.conversionPercentage ?? 0,
                equivalentLbPerHour: 0, costGtqPerPound: 0, costUsdPerProcessedPound: 0 }, template))
        }
        const snapshot: OperationSnapshot = { formulaVersion: 1,
            configuration: { id: configuration.id, revision: configuration.revision, displayName: configuration.displayName,
                sourceCode: configuration.sourceCode, targetCode: configuration.targetCode, targetState: configuration.targetState },
            rate: { revision: rate.revision, gtqPerUsd: String(rate.gtqPerUsd), rateDate: rate.rateDate, source: rate.source }, stages }
        assertIdentity(operation, snapshot)
        return calculateOperationSnapshot(snapshot, yieldPercentage)
    }
    const stages: OperationSnapshot["stages"] = []
    for (const stage of configuration.stages) {
        const template = await LaborTemplate.findByPk(stage.templateId, { include: [{ model: LaborTemplateLine, as: "line" }], transaction })
        if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.transformation_template_unavailable")
        const capacity = requireCapacity(capacities, stage.templateId, stage.stage, { template: template.code, sku: configuration.targetCode })
        const revision = await LaborTemplateRevision.findOne({ where: { templateId: template.id, revision: template.revision }, transaction })
        if (!revision) throw new AppError(422, "errors.transformation_template_unavailable")
        stages.push(withTemplateEquipment({ ...stage, ...capacityFields(capacity), templateRevision: template.revision, templateCode: template.code, templateName: template.displayName,
            lineName: revision.snapshot.line.displayName, shift: revision.snapshot.line.shift,
            hourlyCostGtq: String(template.hourlyCostGtq), conversionPercentage: stage.conversionPercentage ?? 0,
            baseConversionPercentage: stage.conversionPercentage ?? 0, equivalentLbPerHour: 0, costGtqPerPound: 0, costUsdPerProcessedPound: 0 }, template))
    }
    return applyOperationOverrides({ formulaVersion: 1,
        configuration: { id: configuration.id, revision: configuration.revision, displayName: configuration.displayName,
            sourceCode: configuration.sourceCode, targetCode: configuration.targetCode, targetState: configuration.targetState },
        rate: { revision: rate.revision, gtqPerUsd: String(rate.gtqPerUsd), rateDate: rate.rateDate, source: rate.source }, stages }, operation, yieldPercentage)
}
