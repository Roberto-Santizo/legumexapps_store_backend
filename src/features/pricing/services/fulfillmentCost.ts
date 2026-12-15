import type { Transaction } from "sequelize"
import { AppError } from "../../../shared/errors/AppError"
import { roundMoney, toDecimal } from "../../../shared/utils/money.util"
import { getUnitCatalogEntry } from "../../unit/constants/unitCatalog"
import type { FulfillmentRoute } from "../../product/constants/fulfillmentRoute.constant"
import LaborTemplate from "../../rawMaterialTransformation/models/LaborTemplate.model"
import LaborTemplateLine from "../../rawMaterialTransformation/models/LaborTemplateLine.model"
import LineSkuCapacity from "../../rawMaterialTransformation/models/LineSkuCapacity.model"
import RepackingCapacity from "../../rawMaterialTransformation/models/RepackingCapacity.model"
import { normalizeSkuCode } from "../../rawMaterialTransformation/services/lineCapacityLookup"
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
    // sku: rendimiento por línea del SKU (Rendimientos por línea) · presentation / general: Reempaque.
    // Falta en snapshots anteriores al 2026-12-14 (eran presentation o general).
    capacitySource?: "sku" | "presentation" | "general"
    skuCode?: string | null
    capacityId: number
    capacityRevision: number
    // null = rendimiento general o del SKU (la presentación no tiene uno propio).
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

const TEMPLATE_INCLUDE = [{ model: LaborTemplate, as: "template", include: [{ model: LaborTemplateLine, as: "line" }] }]

// Rendimiento del SKU en Rendimientos por línea: el de su línea principal o, si tiene una sola línea, esa. Con
// varias líneas y ninguna principal no se adivina cuál reempaca.
async function findSkuCapacity(skuCode: string, transaction?: Transaction) {
    const rows = await LineSkuCapacity.findAll({ where: { skuCode: normalizeSkuCode(skuCode), isActive: true }, include: TEMPLATE_INCLUDE, order: [["id", "ASC"]], transaction })
    if (!rows.length) return null
    const primary = rows.find(row => row.isPrimary)
    if (primary) return primary
    if (rows.length === 1) return rows[0]
    throw new AppError(422, "errors.repacking_line_ambiguous", { sku: normalizeSkuCode(skuCode), templates: rows.map(row => row.template?.code ?? "").join(", ") })
}

type CapacityChoice = {
    source: "sku" | "presentation" | "general"; id: number; revision: number; presentationId: number | null; isProvisional: boolean
    capacityLbPerHour: number | string; template: LaborTemplate
}

// Orden: rendimiento del SKU → el de la presentación → el general (presentationId null).
async function findCapacity(presentationId: number, skuCode: string | null | undefined, transaction?: Transaction): Promise<CapacityChoice | null> {
    const bySku = skuCode?.trim() ? await findSkuCapacity(skuCode, transaction) : null
    if (bySku) return { source: "sku", id: bySku.id as number, revision: bySku.revision, presentationId: null, isProvisional: false, capacityLbPerHour: bySku.capacityLbPerHour, template: bySku.template }
    const own = await RepackingCapacity.findOne({ where: { presentationId, isActive: true }, include: TEMPLATE_INCLUDE, transaction })
    const row = own ?? await RepackingCapacity.findOne({ where: { presentationId: null, isActive: true }, include: TEMPLATE_INCLUDE, transaction })
    if (!row) return null
    return { source: own ? "presentation" : "general", id: row.id as number, revision: row.revision, presentationId: row.presentationId,
        isProvisional: row.isProvisional, capacityLbPerHour: row.capacityLbPerHour, template: row.template }
}

// Costo del reempaque para un producto que sale desde bodega. Sin rendimiento, con la plantilla inactiva o
// sin tipo de cambio no se cotiza con un valor inventado. skuCode: el del producto (los productos nuevos no tienen).
export async function buildRepackingLine(presentationId: number, netWeightGrams: number, totalUnits: number, transaction?: Transaction, skuCode?: string | null): Promise<RepackingLine> {
    if (!netWeightGrams || netWeightGrams <= 0) throw new AppError(422, "errors.presentation_missing_net_weight")
    const capacity = await findCapacity(presentationId, skuCode, transaction)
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
        capacitySource: capacity.source, skuCode: capacity.source === "sku" ? normalizeSkuCode(skuCode!) : null,
        capacityId: capacity.id, capacityRevision: capacity.revision, presentationId: capacity.presentationId,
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
    presentationId: number; netWeightGrams: number; totalUnits: number; transaction?: Transaction; skuCode?: string | null
}): Promise<{ fulfillment: FulfillmentLine; repacking: RepackingLine | null; repackingCost: number }> {
    const fulfillment = resolveFulfillment(input)
    if (fulfillment.route === "direct") return { fulfillment, repacking: null, repackingCost: 0 }
    const repacking = await buildRepackingLine(input.presentationId, input.netWeightGrams, input.totalUnits, input.transaction, input.skuCode)
    return { fulfillment, repacking, repackingCost: repacking.lineTotal }
}
