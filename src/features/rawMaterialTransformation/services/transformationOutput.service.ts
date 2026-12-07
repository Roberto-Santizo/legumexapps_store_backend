import { Op, col, fn, where as sqlWhere } from "sequelize"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTranslation from "../../rawMaterial/models/RawMaterialTranslation.model"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import { configurationDto } from "./transformationConfiguration.service"

// Salidas disponibles para un origen: una por código de salida, a partir de las configuraciones
// ACTIVAS de parámetros de producción de ese origen. Cada salida indica si ya existe en el catálogo
// rawMaterials (sus datos se toman de ahí) y si ya tiene transformación (máximo una por salida).
async function outputsForSource(sourceCode: string) {
    const normalized = sourceCode.trim().toLowerCase()
    const configurations = (await TransformationConfiguration.findAll({
        where: { isActive: true, [Op.and]: [sqlWhere(fn("lower", col("sourceCode")), normalized)] },
        order: [["targetCode", "ASC"], ["displayName", "ASC"], ["id", "ASC"]],
    })).map(configurationDto)
    if (!configurations.length) return []

    const groups = new Map<string, typeof configurations>()
    for (const configuration of configurations) {
        const key = configuration.targetCode.toLowerCase()
        groups.set(key, [...(groups.get(key) ?? []), configuration])
    }
    const catalog = await RawMaterial.findAll({
        where: sqlWhere(fn("lower", col("RawMaterial.code")), { [Op.in]: [...groups.keys()] }),
        include: [
            { model: RawMaterialTranslation, as: "translations", required: false },
            { model: RawMaterialTransformation, as: "transformation", attributes: ["id"], required: false },
        ],
    })
    const byCode = new Map(catalog.map(row => [row.code.toLowerCase(), row]))

    return [...groups.entries()].map(([key, rows]) => {
        const existing = byCode.get(key)
        return {
            targetCode: rows[0].targetCode,
            targetName: rows[0].targetName,
            targetStates: [...new Set(rows.map(row => row.targetState))],
            configurations: rows.map(row => ({ id: row.id, displayName: row.displayName, targetState: row.targetState, stageCount: row.stages.length })),
            catalog: existing ? {
                rawMaterialId: existing.id as number,
                code: existing.code,
                displayName: existing.displayName,
                displayNameEn: existing.translations?.find(translation => translation.language === "en")?.displayName ?? null,
                ingredientType: existing.ingredientType,
                isActive: existing.isActive,
            } : null,
            transformationId: (existing?.transformation?.id as number | undefined) ?? null,
        }
    })
}


export const transformationOutputService = { outputsForSource }
