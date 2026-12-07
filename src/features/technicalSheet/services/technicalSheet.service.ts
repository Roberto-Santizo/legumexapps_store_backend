import Decimal from "decimal.js"
import { Op } from "sequelize"
import { AppError } from "../../../shared/errors/AppError"
import type { ContentLanguage } from "../../../shared/utils/translation.util"
import Client from "../../client/models/Client.model"
import Presentation from "../../presentation/models/Presentation.model"
import Product from "../../product/models/Product.model"
import ProductVariant from "../../product/models/ProductVariant.model"
import { fixedQuoteService } from "../../quote/services/fixedQuote.service"
import type { CalculateQuoteInput } from "../../quote/schemas/quote.schema"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import LaborTemplate from "../../rawMaterialTransformation/models/LaborTemplate.model"
import LaborTemplateLine from "../../rawMaterialTransformation/models/LaborTemplateLine.model"
import LaborTemplatePosition from "../../rawMaterialTransformation/models/LaborTemplatePosition.model"
import RawMaterialTransformation from "../../rawMaterialTransformation/models/RawMaterialTransformation.model"
import RawMaterialTransformationCost from "../../rawMaterialTransformation/models/RawMaterialTransformationCost.model"
import TransformationExchangeRate from "../../rawMaterialTransformation/models/TransformationExchangeRate.model"
import UnprocessedRawMaterial from "../../rawMaterialTransformation/models/UnprocessedRawMaterial.model"
import { templateDepreciation, templateEnergy } from "../../rawMaterialTransformation/services/templateEquipment"
import Unit from "../../unit/models/Unit.model"
import { getUnitCatalogEntry } from "../../unit/constants/unitCatalog"
import { buildTechnicalSheetRows, rowUsdPerPound } from "./technicalSheetRows"
import type { RawMaterialDetail, SheetRow, TemplateDetail } from "./technicalSheetRows"
import type { QuoteCalculation } from "../../pricing/services/quoteCalculation"
import QuoteOrderReview from "../../quoteReview/models/QuoteOrderReview.model"
import { loadQuoteOrderLines } from "../../quoteReview/services/quoteOrderLines"
import { buildTechnicalSheetWorkbook } from "./technicalSheetWorkbook"
import type { TemplateSheet } from "./technicalSheetWorkbook"

// Hoja técnica de costos de una cotización del cotizador interno: el MISMO cálculo que la vista previa del admin
// (fixedQuoteService.calculateQuote, sin guardar nada) más el detalle de dónde sale cada costo (transformación,
// plantillas, importación). Solo administración y gerencia (permiso quotes:technicalSheet).

const GRAMS_PER_POUND = getUnitCatalogEntry("pound")!.baseFactor
const FULFILLMENT_LABEL = { direct: "PCT · Directo a contenedor (sin reempaque)", warehouse: "Desde bodega · PCS / PCI (con reempaque)" } as const
const TERM_LABEL = { exw: "Puesto en planta (EXW)", delivered: "Entregado (con distribución)" } as const

function templateSheet(template: LaborTemplate): TemplateSheet {
    const benefits = (template.benefits ?? []).filter(benefit => benefit.isActive)
    const positions = [...(template.positions ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map(position => {
        const salary = new Decimal(position.salaryMonthlyGtq)
        const bonus = new Decimal(position.bonusMonthlyGtq)
        const positionBenefits = benefits.filter(benefit => (position.applicableBenefitCodes ?? []).includes(benefit.code))
            .reduce((sum, benefit) => sum.plus((benefit.basis === "salary_plus_bonus" ? salary.plus(bonus) : salary).times(benefit.percentage).div(100)), new Decimal(0))
        return { code: position.code, jobTitle: position.jobTitle, salary: salary.toNumber(), benefits: positionBenefits.toNumber(), bonus: bonus.toNumber() }
    })
    const energy = templateEnergy(template)
    const depreciation = templateDepreciation(template)
    return {
        code: template.code, displayName: template.displayName, lineName: template.line?.displayName ?? "", shift: template.line?.shift ?? "",
        resourceType: template.resourceType, daysPerYear: template.daysPerYear, weeklyHours: Number(template.weeklyHours), storedHourlyGtq: Number(template.hourlyCostGtq),
        energy: energy ? { powerKw: energy.powerKw, rateGtqPerKwh: Number(energy.energyRateGtqPerKwh), hourlyGtq: Number(energy.hourlyCostGtq) } : null,
        depreciationHourlyGtq: depreciation ? Number(depreciation.hourlyCostGtq) : null,
        positions, benefits: benefits.map(benefit => ({ displayName: benefit.displayName, percentage: benefit.percentage, basis: benefit.basis })),
    }
}

// Detalle que el desglose necesita además del cálculo: transformación / importación de cada materia prima y las
// plantillas usadas (etapas y reempaque). Lo comparten el Excel y la tabla de la revisión de gerencia.
async function loadDetails(calculation: QuoteCalculation) {
    const rawIds = [...new Set((calculation.breakdown.rawMaterials ?? []).map(line => line.rawMaterialId))]
    const raws = rawIds.length ? await RawMaterial.findAll({ where: { id: { [Op.in]: rawIds } }, include: [
        { model: Unit, as: "costUnit" },
        { model: RawMaterialTransformation, as: "transformation", required: false, include: [
            { model: RawMaterialTransformationCost, as: "costs" },
            { model: UnprocessedRawMaterial, as: "unprocessedRawMaterial", attributes: ["id", "code", "displayName"] },
        ] },
    ] }) : []
    const rawMaterials = new Map<number, RawMaterialDetail>(raws.map(raw => {
        const transformation = raw.transformation
        return [raw.id as number, {
            id: raw.id as number, code: raw.code, displayName: raw.displayName, origin: raw.origin, costPerUnit: Number(raw.costPerUnit),
            costUnitBaseFactor: Number(raw.costUnit?.baseFactor ?? GRAMS_PER_POUND),
            transformation: transformation ? {
                yieldPercentage: Number(transformation.yieldPercentage), inputCostUsdPerPound: Number(transformation.inputCostUsdPerPound),
                freightUsdPerPound: Number(transformation.freightUsdPerPound),
                sourceCode: transformation.unprocessedRawMaterial?.code ?? raw.code, sourceName: transformation.unprocessedRawMaterial?.displayName ?? raw.displayName,
                operationSnapshot: transformation.operationSnapshot,
                costs: [...(transformation.costs ?? [])].sort((a, b) => a.sortOrder - b.sortOrder)
                    .map(cost => ({ category: cost.category, conceptName: cost.conceptName, costUsdPerProcessedPound: Number(cost.costUsdPerProcessedPound) })),
            } : null,
        }]
    }))
    const templateIds = new Set<number>()
    for (const raw of rawMaterials.values()) for (const stage of raw.transformation?.operationSnapshot?.stages ?? []) templateIds.add(stage.templateId)
    if (calculation.breakdown.repacking) templateIds.add(calculation.breakdown.repacking.templateId)
    const templates = templateIds.size ? await LaborTemplate.findAll({ where: { id: { [Op.in]: [...templateIds] } }, include: [
        { model: LaborTemplatePosition, as: "positions" }, { model: LaborTemplateLine, as: "line" },
    ], order: [["code", "ASC"]] }) : []
    const templateDetails = new Map<number, TemplateDetail>(templates.map(template => [template.id as number, { id: template.id as number, resourceType: template.resourceType }]))
    return { rawMaterials, templates, templateDetails }
}

const poundsOf = (totalUnits: number, netWeightGrams: number) => new Decimal(totalUnits).times(netWeightGrams).div(GRAMS_PER_POUND).toNumber()

async function generate(input: CalculateQuoteInput, language: ContentLanguage): Promise<{ buffer: Buffer; fileName: string }> {
    const calculation = await fixedQuoteService.calculateQuote(input, language)
    const variant = await ProductVariant.findOne({ where: { id: calculation.productVariantId }, include: [
        { model: Product, as: "parentProduct", include: [{ model: Client, as: "client", attributes: ["id", "name"] }] },
        { model: Presentation, as: "sizePresentation" },
    ] })
    const netWeightGrams = Number(calculation.breakdown.production?.netWeightGrams ?? variant?.sizePresentation?.netWeightGrams ?? 0)
    if (!netWeightGrams) throw new AppError(422, "errors.presentation_missing_net_weight")
    const totalPounds = poundsOf(calculation.totalUnits, netWeightGrams)
    const { rawMaterials, templates, templateDetails } = await loadDetails(calculation)
    const rows = buildTechnicalSheetRows({ calculation, totalPounds, gramsPerPound: GRAMS_PER_POUND, rawMaterials, templates: templateDetails })
    const rate = await TransformationExchangeRate.findByPk(1)
    const skuCode = calculation.breakdown.production?.skuCode ?? variant?.skuCode ?? ""
    const route = calculation.breakdown.fulfillment?.route
    const term = calculation.breakdown.deliveryTerm
    const generatedAt = new Date()
    const buffer = await buildTechnicalSheetWorkbook({
        clientName: variant?.parentProduct?.client?.name ?? "", skuCode, productName: calculation.productDisplayName,
        presentation: calculation.variantLabel ?? variant?.sizePresentation?.displayLabel ?? "",
        fulfillment: route ? FULFILLMENT_LABEL[route] : "", deliveryTerm: term ? TERM_LABEL[term] : "",
        pallets: calculation.requestedPallets, totalUnits: calculation.totalUnits, totalPounds,
        rate: rate ? { gtqPerUsd: Number(rate.gtqPerUsd), rateDate: rate.rateDate } : null,
        generatedAt, quoteTotalUsd: calculation.totalCost,
    }, rows, templates.map(templateSheet))
    const safe = (skuCode || "producto").replace(/[^A-Za-z0-9_-]+/g, "-")
    return { buffer, fileName: `hoja-tecnica-costos-${safe}-${generatedAt.toISOString().slice(0, 10)}.xlsx` }
}

// Peso neto de una cotización calculada o guardada (fija, producto nuevo o snapshot viejo): el del snapshot o, si
// falta, el de la presentación del SKU.
async function netWeightOf(record: Record<string, any>): Promise<number> {
    const fromSnapshot = Number(record.breakdown?.production?.netWeightGrams ?? record.configuration?.snapshot?.presentation?.netWeightGrams ?? 0)
    if (fromSnapshot) return fromSnapshot
    if (!record.productVariantId) return 0
    const variant = await ProductVariant.findByPk(record.productVariantId, { include: [{ model: Presentation, as: "sizePresentation" }] })
    return Number(variant?.sizePresentation?.netWeightGrams ?? 0)
}

async function rowsOf(record: QuoteCalculation, netWeightGrams: number) {
    const totalPounds = netWeightGrams ? poundsOf(record.totalUnits, netWeightGrams) : 0
    if (!totalPounds || !record.breakdown) return { totalPounds, rows: null }
    try {
        const { rawMaterials, templateDetails } = await loadDetails(record)
        const rows = buildTechnicalSheetRows({ calculation: record, totalPounds, gramsPerPound: GRAMS_PER_POUND, rawMaterials, templates: templateDetails })
            .map(row => ({ ...row, usdPerPound: rowUsdPerPound(row) }))
        return { totalPounds, rows }
    } catch {
        return { totalPounds, rows: null }
    }
}

// Cualquier cotización ya calculada (vista previa del cotizador interno o una guardada): su desglose en filas de la
// hoja técnica, para mostrarlo en tabla. Solo lee; no recalcula ni guarda nada.
async function calculationRows(record: QuoteCalculation & { productVariantId?: number }) {
    const { totalPounds, rows } = await rowsOf(record, await netWeightOf(record))
    return { totalPounds, totalCost: Number(record.totalCost), rows }
}

// Revisión de gerencia: el mismo desglose para cada línea GUARDADA del pedido (su snapshot, nunca un recálculo).
// Si una línea antigua no se puede desglosar, rows = null y la pantalla muestra su resumen de siempre.
async function reviewRows(orderId: string) {
    const review = await QuoteOrderReview.findOne({ where: { orderId }, attributes: ["orderId", "salespersonId"] })
    if (!review) throw new AppError(404, "errors.quote_review_order_not_found")
    const lines = await loadQuoteOrderLines(orderId, review.salespersonId != null ? { salespersonId: review.salespersonId } : { staff: true })
    const result = []
    for (const line of lines) {
        const record = line.record as QuoteCalculation & { productVariantId?: number }
        const { totalPounds, rows } = await rowsOf(record, Number(line.netWeightGrams ?? 0) || await netWeightOf(record))
        result.push({ kind: line.kind, quoteId: line.quoteId, totalPounds, totalCost: Number(line.totalCost), rows })
    }
    return { lines: result }
}

export const technicalSheetService = { generate, reviewRows, calculationRows }
