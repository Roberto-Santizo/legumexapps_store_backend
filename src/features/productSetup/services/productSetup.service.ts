import Decimal from "decimal.js"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import Juice from "../../juice/models/Juice.model"
import Presentation from "../../presentation/models/Presentation.model"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTransformation from "../../rawMaterialTransformation/models/RawMaterialTransformation.model"
import UnprocessedRawMaterial from "../../rawMaterialTransformation/models/UnprocessedRawMaterial.model"
import { buildRepackingLine, resolveFulfillment } from "../../pricing/services/fulfillmentCost"
import { MIX_PERCENTAGE_TOLERANCE } from "../../pricing/services/quoteCostLines"
import { displayPounds, hasPounds, recipePoundsCheck, recipeRowPercentage } from "../../../shared/utils/recipePounds.util"
import type { FulfillmentRoute } from "../../product/constants/fulfillmentRoute.constant"
import { PRODUCT_SETUP_STEPS } from "../constants/productSetupSteps.constant"
import type { ProductSetupStep } from "../constants/productSetupSteps.constant"
import type { ProductSetupStatus } from "../../product/constants/productSetup.constant"
import Product from "../../product/models/Product.model"
import ProductIngredient from "../../product/models/ProductIngredient.model"
import ProductRawMaterial from "../../product/models/ProductRawMaterial.model"
import ProductVariant from "../../product/models/ProductVariant.model"
import ProductVariantIntermediateMaterial from "../../product/models/ProductVariantIntermediateMaterial.model"
import ProductVariantPalletMaterial from "../../product/models/ProductVariantPalletMaterial.model"
import ProductVariantUnitMaterial from "../../product/models/ProductVariantUnitMaterial.model"
import type { Transaction } from "sequelize"

// Recorrido guiado del producto: calcula, con lo que ya está guardado, qué pasos están hechos y qué falta.
// No guarda nada propio salvo products.setupStatus al finalizar; cada paso reutiliza las tablas de siempre.

export type StepStatus = "done" | "pending" | "optional" | "not_applicable"
export interface SetupIssue { code: string; sku?: string; total?: number; totalPounds?: number; boxPounds?: number }

export interface SetupRawMaterial {
    id: number
    rawMaterialId: number
    code: string
    displayName: string
    // Libras por caja (receta nueva) o null en filas anteriores; percentage = % del peso neto derivado con el SKU.
    poundsPerBox: number | null
    percentage: number
    origin: "plant" | "imported"
    isActive: boolean
    // Trazabilidad PCS: de qué materia prima de origen sale y con qué revisión de la transformación.
    transformation: { id: number; revision: number; sourceCode: string; sourceName: string } | null
}

export type SetupRepacking =
    | { status: "not_applicable" }
    | { status: "ready"; templateCode: string; templateName: string; capacityLbPerHour: number; valueUsdPerPound: number; isProvisional: boolean; general: boolean }
    | { status: "missing"; code: string }

export interface SetupVariant {
    id: number
    skuCode: string
    presentation: { id: number; displayLabel: string; netWeightGrams: number } | null
    bagsPerBox: number
    defaultFulfillmentRoute: FulfillmentRoute
    fulfillmentRoute: FulfillmentRoute
    fulfillmentSource: "sku" | "imported"
    packaging: { unit: number; intermediate: number; pallet: number; usesPalletKit: boolean }
    repacking: SetupRepacking
}

export interface ProductSetup {
    productId: number
    displayName: string
    supplyRoute: FulfillmentRoute | null
    setupStatus: ProductSetupStatus | null
    isJuice: boolean
    hasImportedRawMaterial: boolean
    complete: boolean
    currentStep: ProductSetupStep
    steps: { key: ProductSetupStep; status: StepStatus; issues: SetupIssue[] }[]
    rawMaterials: SetupRawMaterial[]
    ingredientCount: number
    variants: SetupVariant[]
}

// Datos ya cargados que necesita el cálculo (separado de la consulta para probarlo sin base de datos).
export interface SetupInput {
    productId: number
    displayName: string
    supplyRoute: FulfillmentRoute | null
    setupStatus: ProductSetupStatus | null
    isJuice: boolean
    rawMaterials: SetupRawMaterial[]
    ingredientCount: number
    variants: SetupVariant[]
}

const REQUIRED_STEPS: ProductSetupStep[] = ["product", "rawMaterials", "presentation", "packaging", "repacking"]

// Forma de surtido efectiva: la elegida al inicio; en productos anteriores al recorrido, la de sus SKU.
export function effectiveSupplyRoute(supplyRoute: FulfillmentRoute | null, variants: Pick<SetupVariant, "defaultFulfillmentRoute">[]): FulfillmentRoute | null {
    if (supplyRoute) return supplyRoute
    if (!variants.length) return null
    return variants.some(variant => variant.defaultFulfillmentRoute === "warehouse") ? "warehouse" : "direct"
}

export function computeProductSetup(input: SetupInput): ProductSetup {
    const supplyRoute = effectiveSupplyRoute(input.supplyRoute, input.variants)
    const active = input.rawMaterials.filter(row => row.isActive)
    const hasImportedRawMaterial = active.some(row => row.origin === "imported")

    const rawIssues: SetupIssue[] = []
    if (!input.isJuice) {
        if (!active.length) rawIssues.push({ code: "no_raw_materials" })
        else if (active.some(row => hasPounds(row))) {
            // Receta por caja: la suma de libras debe dar el peso de la caja del SKU (unidades × peso neto).
            if (!input.variants.length) rawIssues.push({ code: "presentation_first" })
            for (const variant of input.variants) {
                const check = recipePoundsCheck(active, variant.bagsPerBox, variant.presentation?.netWeightGrams)
                if (!check.matches) rawIssues.push({ code: "pounds_not_box_weight", sku: variant.skuCode,
                    totalPounds: displayPounds(check.totalPounds), boxPounds: check.boxPounds ? displayPounds(check.boxPounds) : 0 })
            }
        } else {
            const total = active.reduce((sum, row) => sum.plus(row.percentage), new Decimal(0))
            if (total.minus(100).abs().gt(MIX_PERCENTAGE_TOLERANCE)) rawIssues.push({ code: "percentage_not_100", total: total.toNumber() })
        }
        if (supplyRoute === "direct" && hasImportedRawMaterial) rawIssues.push({ code: "imported_in_direct" })
    }

    const presentationIssues: SetupIssue[] = input.variants.length ? [] : [{ code: "no_sku" }]

    const packagingIssues: SetupIssue[] = []
    for (const variant of input.variants) {
        if (!variant.packaging.unit) packagingIssues.push({ code: "missing_unit", sku: variant.skuCode })
        // El empaque intermedio es opcional: muchos productos no lo usan (2026-12-03, decisión del dueño).
        if (!variant.packaging.pallet && !variant.packaging.usesPalletKit) packagingIssues.push({ code: "missing_pallet", sku: variant.skuCode })
    }

    const repackingIssues: SetupIssue[] = input.variants.flatMap(variant =>
        variant.repacking.status === "missing" ? [{ code: variant.repacking.code, sku: variant.skuCode }] : [])
    const repackingApplies = !input.isJuice && (input.variants.length
        ? input.variants.some(variant => variant.repacking.status !== "not_applicable")
        : supplyRoute === "warehouse")
    if (repackingApplies && !input.variants.length) repackingIssues.push({ code: "no_sku" })

    const status = (issues: SetupIssue[], empty: boolean): StepStatus => issues.length || empty ? "pending" : "done"
    const byStep: Record<ProductSetupStep, { status: StepStatus; issues: SetupIssue[] }> = {
        product: { status: supplyRoute ? "done" : "pending", issues: supplyRoute ? [] : [{ code: "no_supply_route" }] },
        rawMaterials: input.isJuice ? { status: "not_applicable", issues: [] } : { status: status(rawIssues, false), issues: rawIssues },
        ingredients: { status: input.isJuice ? "not_applicable" : input.ingredientCount ? "done" : "optional", issues: [] },
        presentation: { status: status(presentationIssues, false), issues: presentationIssues },
        packaging: { status: status(packagingIssues, !input.variants.length), issues: packagingIssues },
        repacking: repackingApplies ? { status: status(repackingIssues, false), issues: repackingIssues } : { status: "not_applicable", issues: [] },
        summary: { status: input.setupStatus === "draft" ? "pending" : "done", issues: [] },
    }
    const complete = REQUIRED_STEPS.every(step => byStep[step].status !== "pending")
    const currentStep = PRODUCT_SETUP_STEPS.find(step => step !== "summary" && byStep[step].status === "pending") ?? "summary"
    return {
        productId: input.productId, displayName: input.displayName, supplyRoute, setupStatus: input.setupStatus, isJuice: input.isJuice,
        hasImportedRawMaterial, complete, currentStep,
        steps: PRODUCT_SETUP_STEPS.map(key => ({ key, ...byStep[key] })),
        rawMaterials: input.rawMaterials, ingredientCount: input.ingredientCount, variants: input.variants,
    }
}

// Reempaque de un SKU que sale desde bodega: el mismo cálculo del cotizador (por libra), sin inventar valores.
async function variantRepacking(variant: ProductVariant, route: FulfillmentRoute, transaction?: Transaction): Promise<SetupRepacking> {
    if (route === "direct") return { status: "not_applicable" }
    try {
        const line = await buildRepackingLine(variant.presentationId, Number(variant.sizePresentation?.netWeightGrams ?? 0), 1, transaction)
        return { status: "ready", templateCode: line.templateCode, templateName: line.templateName, capacityLbPerHour: line.capacityLbPerHour,
            valueUsdPerPound: line.value, isProvisional: line.isProvisional, general: line.presentationId === null }
    } catch (error) {
        if (error instanceof AppError) return { status: "missing", code: error.message.replace(/^errors\./, "") }
        throw error
    }
}

async function loadProduct(productId: number, transaction?: Transaction) {
    const product = await Product.findOne({
        where: { id: productId, isActive: true }, transaction,
        include: [
            { model: Juice, as: "juice", attributes: ["id"], required: false },
            { model: ProductRawMaterial, as: "productRawMaterials", separate: true, order: [["displayOrder", "ASC"], ["id", "ASC"]], include: [{
                model: RawMaterial, as: "usedRawMaterial", attributes: ["id", "code", "displayName", "origin", "isActive"],
                include: [{ model: RawMaterialTransformation, as: "transformation", attributes: ["id", "revision", "unprocessedRawMaterialId"], required: false,
                    include: [{ model: UnprocessedRawMaterial, as: "unprocessedRawMaterial", attributes: ["id", "code", "displayName"] }] }],
            }] },
            { model: ProductIngredient, as: "productIngredients", separate: true, where: { isActive: true }, attributes: ["id", "productId"] },
            { model: ProductVariant, as: "productVariants", separate: true, where: { isActive: true }, order: [["id", "ASC"]], include: [
                { model: Presentation, as: "sizePresentation", attributes: ["id", "displayLabel", "netWeightGrams"] },
                { model: ProductVariantUnitMaterial, as: "unitMaterials", separate: true, where: { isActive: true }, attributes: ["id", "productVariantId"] },
                { model: ProductVariantIntermediateMaterial, as: "intermediateMaterials", separate: true, where: { isActive: true }, attributes: ["id", "productVariantId"] },
                { model: ProductVariantPalletMaterial, as: "palletMaterials", separate: true, where: { isActive: true }, attributes: ["id", "productVariantId"] },
            ] },
        ],
    })
    if (!product) throw new NotFoundError("Product", productId)
    return product
}

async function getSetup(productId: number, transaction?: Transaction): Promise<ProductSetup> {
    const product = await loadProduct(productId, transaction)
    const sku = product.productVariants?.[0]
    const rawMaterials: SetupRawMaterial[] = (product.productRawMaterials ?? []).filter(row => row.usedRawMaterial).map(row => {
        const raw = row.usedRawMaterial
        const transformation = raw.transformation
        const percentage = recipeRowPercentage(row, sku?.bagsPerBox, sku?.sizePresentation?.netWeightGrams)
        return {
            id: row.id as number, rawMaterialId: raw.id as number, code: raw.code, displayName: raw.displayName,
            poundsPerBox: hasPounds(row) ? Number(row.poundsPerBox) : null,
            percentage: percentage ? percentage.toDecimalPlaces(4).toNumber() : 0, origin: raw.origin, isActive: Boolean(row.isActive && raw.isActive),
            transformation: transformation ? { id: transformation.id as number, revision: transformation.revision,
                sourceCode: transformation.unprocessedRawMaterial?.code ?? "", sourceName: transformation.unprocessedRawMaterial?.displayName ?? "" } : null,
        }
    })
    const hasImported = rawMaterials.some(row => row.isActive && row.origin === "imported")
    const isJuice = Boolean(product.juice)
    const variants: SetupVariant[] = []
    for (const variant of product.productVariants ?? []) {
        const fulfillment = resolveFulfillment({ skuDefault: variant.defaultFulfillmentRoute, hasImportedRawMaterial: hasImported })
        variants.push({
            id: variant.id as number, skuCode: variant.skuCode,
            presentation: variant.sizePresentation ? { id: variant.sizePresentation.id as number, displayLabel: variant.sizePresentation.displayLabel,
                netWeightGrams: Number(variant.sizePresentation.netWeightGrams) } : null,
            bagsPerBox: Number(variant.bagsPerBox),
            defaultFulfillmentRoute: variant.defaultFulfillmentRoute, fulfillmentRoute: fulfillment.route,
            fulfillmentSource: fulfillment.source === "imported" ? "imported" : "sku",
            packaging: { unit: variant.unitMaterials?.length ?? 0, intermediate: variant.intermediateMaterials?.length ?? 0,
                pallet: variant.palletMaterials?.length ?? 0, usesPalletKit: variant.usesPalletKit },
            repacking: isJuice ? { status: "not_applicable" } : await variantRepacking(variant, fulfillment.route, transaction),
        })
    }
    return computeProductSetup({
        productId: product.id as number, displayName: product.displayName, supplyRoute: product.supplyRoute ?? null,
        setupStatus: product.setupStatus ?? null, isJuice, rawMaterials, ingredientCount: product.productIngredients?.length ?? 0, variants,
    })
}

// Finaliza el recorrido: solo si todos los pasos obligatorios están completos. Desde aquí sale en los cotizadores.
async function completeSetup(productId: number): Promise<ProductSetup> {
    return Product.sequelize!.transaction(async transaction => {
        await Product.findOne({ where: { id: productId, isActive: true }, attributes: ["id"], transaction, lock: transaction.LOCK.UPDATE })
        const setup = await getSetup(productId, transaction)
        if (!setup.complete) {
            const pending = setup.steps.filter(step => step.status === "pending" && step.key !== "summary").map(step => step.key)
            throw new AppError(422, "errors.product_setup_incomplete", { steps: pending.join(", ") })
        }
        await Product.update({ setupStatus: "complete" }, { where: { id: productId }, transaction })
        return { ...setup, setupStatus: "complete", steps: setup.steps.map(step => step.key === "summary" ? { ...step, status: "done" } : step) }
    })
}

// Un producto en borrador no se puede guardar en una cotización (sí calcular la vista previa del resumen).
export async function assertVariantQuotable(productVariantId: number, transaction?: Transaction): Promise<void> {
    const variant = await ProductVariant.findOne({ where: { id: productVariantId }, attributes: ["id", "productId"], transaction,
        include: [{ model: Product, as: "parentProduct", attributes: ["id", "setupStatus"] }] })
    if (variant?.parentProduct?.setupStatus === "draft") throw new AppError(422, "errors.product_setup_draft")
}

export const productSetupService = { getSetup: (productId: number) => getSetup(productId), completeSetup }
