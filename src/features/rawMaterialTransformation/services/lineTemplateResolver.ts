import { col, fn, where as sqlWhere } from "sequelize"
import type { Transaction } from "sequelize"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"

export type TemplateResolution =
    | { status: "found"; template: LaborTemplate }
    | { status: "not_found" }
    | { status: "ambiguous"; codes: string[] }

const lowerEquals = (column: string, value: string) => sqlWhere(fn("lower", col(column)), value.trim().toLowerCase())

// Plantilla de un código de las cargas por Excel. Planta escribe el código de la LÍNEA (1REM2A); las pantallas usan
// el de la PLANTILLA (MOD-1REM2A). Se acepta cualquiera de los dos: primero como plantilla y, si no existe, como
// línea. Una línea con varias plantillas activas prefiere la de mano de obra; si aun así hay varias, es ambiguo.
export function templateResolver(transaction: Transaction) {
    const cache = new Map<string, TemplateResolution>()
    return async (code: string): Promise<TemplateResolution> => {
        const key = code.trim().toUpperCase()
        const cached = cache.get(key)
        if (cached) return cached
        const resolution = await resolve(code, transaction)
        cache.set(key, resolution)
        return resolution
    }
}

async function resolve(code: string, transaction: Transaction): Promise<TemplateResolution> {
    const include = [{ model: LaborTemplateLine, as: "line" }]
    const byCode = await LaborTemplate.findOne({ where: lowerEquals("LaborTemplate.code", code), include, transaction })
    if (byCode) return { status: "found", template: byCode }
    const line = await LaborTemplateLine.findOne({ where: lowerEquals("code", code), attributes: ["id"], transaction })
    if (!line) return { status: "not_found" }
    const templates = await LaborTemplate.findAll({ where: { lineId: line.id, isActive: true }, include, order: [["id", "ASC"]], transaction })
    const labor = templates.filter(template => template.resourceType === "labor")
    const candidates = labor.length ? labor : templates
    if (!candidates.length) return { status: "not_found" }
    if (candidates.length > 1) return { status: "ambiguous", codes: candidates.map(template => template.code) }
    return { status: "found", template: candidates[0] }
}
