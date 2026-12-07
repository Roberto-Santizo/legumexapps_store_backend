import type { Transaction } from "sequelize"
import { AppError } from "../../../shared/errors/AppError"
import { roundMoney, toDecimal } from "../../../shared/utils/money.util"
import { getUnitCatalogEntry } from "../../unit/constants/unitCatalog"
import type { FulfillmentRoute } from "../../product/constants/fulfillmentRoute.constant"
import LaborTemplate from "../../rawMaterialTransformation/models/LaborTemplate.model"
import LaborTemplateLine from "../../rawMaterialTransformation/models/LaborTemplateLine.model"
import RepackingCapacity from "../../rawMaterialTransformation/models/RepackingCapacity.model"
import TransformationExchangeRate from "../../rawMaterialTransformation/models/TransformationExchangeRate.model"
import { templateHourlyCostGtq } from "../../rawMaterialTransformation/services/templateEquipment"

// Forma de surtido de la cotización (PCT / PCS / PCI). El costo base de cada materia prima es el mismo en
// los tres casos (costo vigente del catálogo); la ÚNICA diferencia es el reempaque: un producto que sale
// desde bodega pasa UNA vez por la plantilla de reempaque, sobre el total de libras.

const GRAMS_PER_POUND = getUnitCatalogEntry("pound")!.baseFactor

// sku: el default del SKU · quote: lo eligió el admin en esta cotización · imported: el SKU decía PCT pero la
// receta tiene PCI, que solo puede salir de bodega · automatic: motores sin SKU (productos nuevos), por la receta.
type FulfillmentSource = "sku" | "quote" | "imported" | "automatic"

export interface FulfillmentLine {
    route: FulfillmentRoute
    source: FulfillmentSource
    hasImportedRawMaterial: boolean
}

// Mano de obra de reempaque, congelada en el snapshot con todo lo que la produjo.
export interface RepackingLine {
    capacityId: number
    capacityRevision: number
    // null = rendimiento general (la presentación no tiene uno propio).
    presentationId: number | null
    isProvisional: boolean
    templateId: number
    templateCode: string
    templateName: string
    templateRevision: number
    hourlyCostGtq: number
    capacityLbPerHour: number
    gtqPerUsd: number
    rateDate: string
    // USD por libra (Q/h ÷ lb/h ÷ tasa).
    value: number
    totalWeightPounds: number
    lineTotal: number
}

export function resolveFulfillment(input: { requested?: FulfillmentRoute; skuDefault?: FulfillmentRoute; hasImportedRawMaterial: boolean }): FulfillmentLine {
    const { requested, skuDefault, hasImportedRawMaterial } = input
    if (requested === "direct" && hasImportedRawMaterial) throw new AppError(422, "errors.fulfillment_direct_with_imported")
    if (requested) return { route: requested, source: "quote", hasImportedRawMaterial }
    if (skuDefault === undefined) return { route: hasImportedRawMaterial ? "warehouse" : "direct", source: "automatic", hasImportedRawMaterial }
    if (skuDefault === "direct" && hasImportedRawMaterial) return { route: "warehouse", source: "imported", hasImportedRawMaterial }
    return { route: skuDefault, source: "sku", hasImportedRawMaterial }
}

// Rendimiento de la presentación; si no tiene uno propio, el general (presentationId null).
async function findCapacity(presentationId: number, transaction?: Transaction) {
    const include = [{ model: LaborTemplate, as: "template", include: [{ model: LaborTemplateLine, as: "line" }] }]
    const own = await RepackingCapacity.findOne({ where: { presentationId, isActive: true }, include, transaction })
    return own ?? RepackingCapacity.findOne({ where: { presentationId: null, isActive: true }, include, transaction })
}

// Costo del reempaque para un producto que sale desde bodega. Sin rendimiento, con la plantilla inactiva o
// sin tipo de cambio no se cotiza con un valor inventado.
export async function buildRepackingLine(presentationId: number, netWeightGrams: number, totalUnits: number, transaction?: Transaction): Promise<RepackingLine> {
    if (!netWeightGrams || netWeightGrams <= 0) throw new AppError(422, "errors.presentation_missing_net_weight")
    const capacity = await findCapacity(presentationId, transaction)
    if (!capacity) throw new AppError(422, "errors.repacking_capacity_missing")
    const template = capacity.template
    if (!template?.isActive || !template.line?.isActive) throw new AppError(422, "errors.repacking_template_unavailable", { template: template?.code ?? "" })
    const rate = await TransformationExchangeRate.findByPk(1, { transaction })
    if (!rate) throw new AppError(422, "errors.repacking_rate_required")

    const hourly = templateHourlyCostGtq(template)
    const lbPerHour = toDecimal(capacity.capacityLbPerHour)
    const gtqPerUsd = toDecimal(rate.gtqPerUsd)
    const totalWeightPounds = toDecimal(netWeightGrams).times(totalUnits).dividedBy(GRAMS_PER_POUND)
    return {
        capacityId: capacity.id as number, capacityRevision: capacity.revision, presentationId: capacity.presentationId,
        isProvisional: capacity.isProvisional,
        templateId: template.id as number, templateCode: template.code, templateName: template.displayName, templateRevision: template.revision,
        hourlyCostGtq: hourly.toDecimalPlaces(8).toNumber(), capacityLbPerHour: lbPerHour.toNumber(),
        gtqPerUsd: gtqPerUsd.toNumber(), rateDate: rate.rateDate,
        value: hourly.dividedBy(lbPerHour).dividedBy(gtqPerUsd).toDecimalPlaces(8).toNumber(),
        totalWeightPounds: totalWeightPounds.toDecimalPlaces(6).toNumber(),
        // Se calcula desde Q/h para no arrastrar el redondeo del valor por libra.
        lineTotal: roundMoney(hourly.times(totalWeightPounds).dividedBy(lbPerHour).dividedBy(gtqPerUsd)),
    }
}

// Forma de surtido + reempaque (solo si sale desde bodega). repackingCost se suma a processingCostTotal:
// es un costo de fabricación por libra, como CF-001/002/003, y entra en la base de los costos %.
export async function buildFulfillmentCost(input: {
    requested?: FulfillmentRoute; skuDefault?: FulfillmentRoute; hasImportedRawMaterial: boolean
    presentationId: number; netWeightGrams: number; totalUnits: number; transaction?: Transaction
}): Promise<{ fulfillment: FulfillmentLine; repacking: RepackingLine | null; repackingCost: number }> {
    const fulfillment = resolveFulfillment(input)
    if (fulfillment.route === "direct") return { fulfillment, repacking: null, repackingCost: 0 }
    const repacking = await buildRepackingLine(input.presentationId, input.netWeightGrams, input.totalUnits, input.transaction)
    return { fulfillment, repacking, repackingCost: repacking.lineTotal }
}
