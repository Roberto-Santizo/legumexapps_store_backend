import { NEWEST_FIRST } from "../../../shared/utils/pagination.util"
import { Op, WhereOptions, col, fn, where, UniqueConstraintError } from "sequelize"
import type { Transaction } from "sequelize"
import ProductVariant from "../models/ProductVariant.model"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { CreateProductVariantInput, UpdateProductVariantInput } from "../schemas/productVariant.schema"
import ProductVariantPalletMaterial from "../models/ProductVariantPalletMaterial.model"
import Packaging from "../../packaging/models/Packaging.model"
import { PALLET_KIT_TYPES } from "../../packaging/constants/packagingMaterialType.constant"
import type { FulfillmentRoute } from "../constants/fulfillmentRoute.constant"
import { productHasImportedRawMaterial } from "./productFulfillment"
import Product from "../models/Product.model"
import ProductVariantUnitMaterial from "../models/ProductVariantUnitMaterial.model"
import ProductVariantIntermediateMaterial from "../models/ProductVariantIntermediateMaterial.model"
import type { DuplicateProductVariantInput } from "../schemas/productDuplication.schema"
import { withMaterialWriteTransaction } from "./materialWriteTransaction"

async function listProductVariants(): Promise<ProductVariant[]> {
    return ProductVariant.findAll({ where: { isActive: true }, order: NEWEST_FIRST })
}

async function getProductVariantById(id: number): Promise<ProductVariant> {
    const productVariant = await ProductVariant.findOne({ where: { id, isActive: true } })
    if (!productVariant) throw new NotFoundError("ProductVariant", id)
    return productVariant
}

// Se conserva una variante por producto/presentación, además del SKU global.
async function assertPresentationNotAlreadyUsed(productId: number, presentationId: number, excludeId?: number, transaction?: Transaction): Promise<void> {
    const where: WhereOptions = excludeId
        ? { productId, presentationId, id: { [Op.ne]: excludeId } }
        : { productId, presentationId }
    const existing = await ProductVariant.findOne({ where, ...(transaction ? { transaction } : {}) })
    if (existing) {
        throw new AppError(409, "errors.product_variant_presentation_already_used")
    }
}

// La Presentación de un SKU queda fija una vez creada (decisión de negocio): para cotizar el mismo
// producto en otra presentación se crea un SKU nuevo. Las cotizaciones ya guardadas no se afectan.
function assertPresentationNotChanged(existingPresentationId: number, incomingPresentationId: number): void {
    if (incomingPresentationId !== existingPresentationId) {
        throw new AppError(422, "errors.product_variant_presentation_immutable")
    }
}

async function assertSkuCodeIsUnique(skuCode: string, excludeId?: number, transaction?: Transaction): Promise<void> {
    const existing = await ProductVariant.findOne({ where: {
        [Op.and]: [where(fn("lower", col("skuCode")), skuCode.toLowerCase())],
        ...(excludeId !== undefined ? { id: { [Op.ne]: excludeId } } : {}),
    }, ...(transaction ? { transaction } : {}) })
    if (existing) throw new AppError(409, "errors.product_variant_skucode_already_exists", { skuCode })
}

async function writeVariant<T>(skuCode: string, write: () => Promise<T>): Promise<T> {
    try { return await write() } catch (error) {
        if (error instanceof UniqueConstraintError) {
            throw new AppError(409, "errors.product_variant_skucode_already_exists", { skuCode })
        }
        throw error
    }
}

// PCT (directo a contenedor) solo si toda la receta se procesa en planta: un producto con PCI siempre sale de bodega.
async function assertDirectRouteAllowed(productId: number, route: FulfillmentRoute | undefined, transaction?: Transaction): Promise<void> {
    if (route !== "direct") return
    const imported = transaction ? await productHasImportedRawMaterial(productId, transaction) : await productHasImportedRawMaterial(productId)
    if (imported) throw new AppError(422, "errors.fulfillment_direct_with_imported")
}

// Recorrido guiado: la forma de surtido se elige UNA vez en el producto (supplyRoute) y todos sus SKU la usan;
// el formulario del SKU ya no la pide. Productos anteriores (supplyRoute null) conservan la de cada SKU.
async function productSupplyRoute(productId: number, transaction?: Transaction): Promise<FulfillmentRoute | null> {
    const product = await Product.findOne({ where: { id: productId }, attributes: ["id", "supplyRoute"], ...(transaction ? { transaction } : {}) })
    return product?.supplyRoute ?? null
}

async function createProductVariant(rawInput: CreateProductVariantInput, transaction?: Transaction): Promise<ProductVariant> {
    const supplyRoute = await productSupplyRoute(rawInput.productId, transaction)
    const input = supplyRoute ? { ...rawInput, defaultFulfillmentRoute: supplyRoute } : rawInput
    await assertSkuCodeIsUnique(input.skuCode, undefined, transaction)
    await assertPresentationNotAlreadyUsed(input.productId, input.presentationId, undefined, transaction)
    await assertDirectRouteAllowed(input.productId, input.defaultFulfillmentRoute ?? "direct", transaction)
    return writeVariant(input.skuCode, () => transaction ? ProductVariant.create(input, { transaction }) : ProductVariant.create(input))
}

// Used by both duplication endpoints inside their existing transaction. Copy inputs, never IDs or timestamps.
export async function copyProductVariant(source: ProductVariant, productId: number, input: DuplicateProductVariantInput, transaction: Transaction): Promise<ProductVariant> {
    const copy = await createProductVariant({
        productId, skuCode: input.skuCode.trim(), presentationId: input.presentationId ?? source.presentationId,
        boxesPerPallet: source.boxesPerPallet, bagsPerBox: source.bagsPerBox,
        unitsPerIntermediatePackage: source.unitsPerIntermediatePackage,
        usesPalletKit: source.usesPalletKit, defaultFulfillmentRoute: source.defaultFulfillmentRoute, defaultDeliveryTerm: source.defaultDeliveryTerm,
    }, transaction)
    const options = { where: { productVariantId: source.id, isActive: true }, transaction, lock: transaction.LOCK.SHARE }
    const [unitRows, intermediateRows, palletRows] = await Promise.all([
        ProductVariantUnitMaterial.findAll(options), ProductVariantIntermediateMaterial.findAll(options), ProductVariantPalletMaterial.findAll(options),
    ])
    const unit = unitRows.filter(row => row.isActive).map(row => ({ productVariantId: copy.id, packagingId: row.packagingId,
        quantityPerUnit: row.quantityPerUnit, optionGroup: row.optionGroup, optionGroupId: row.optionGroupId, isDefault: row.isDefault, isActive: true }))
    const intermediate = intermediateRows.filter(row => row.isActive).map(row => ({ productVariantId: copy.id, packagingId: row.packagingId,
        optionGroup: row.optionGroup, isDefault: row.isDefault, isActive: true }))
    const pallet = palletRows.filter(row => row.isActive).map(row => ({ productVariantId: copy.id, packagingId: row.packagingId,
        quantityValue: row.quantityValue, quantityBasis: row.quantityBasis, optionGroupId: row.optionGroupId,
        optionGroup: row.optionGroup, isDefault: row.isDefault, isActive: true }))
    if (unit.length) await ProductVariantUnitMaterial.bulkCreate(unit, { transaction })
    if (intermediate.length) await ProductVariantIntermediateMaterial.bulkCreate(intermediate, { transaction })
    if (pallet.length) await ProductVariantPalletMaterial.bulkCreate(pallet, { transaction })
    return copy
}

async function duplicate(id: number, input: DuplicateProductVariantInput): Promise<ProductVariant> {
    return withMaterialWriteTransaction(async transaction => {
        const source = await ProductVariant.findOne({ where: { id, isActive: true }, transaction, lock: transaction.LOCK.SHARE })
        if (!source) throw new NotFoundError("ProductVariant", id)
        const product = await Product.findOne({ where: { id: source.productId, isActive: true }, transaction, lock: transaction.LOCK.SHARE })
        if (!product) throw new NotFoundError("Product", source.productId)
        return copyProductVariant(source, source.productId, input, transaction)
    })
}

async function updateProductVariant(id: number, rawInput: UpdateProductVariantInput): Promise<ProductVariant> {
    const productVariant = await getProductVariantById(id)
    const supplyRoute = await productSupplyRoute(rawInput.productId ?? productVariant.productId)
    const input = supplyRoute ? { ...rawInput, defaultFulfillmentRoute: supplyRoute } : rawInput

    // presentationId es requerido en updateProductVariantSchema, así que en la práctica siempre
    // llega -- el `if` es defensivo, por si algún caller llama al service directo sin pasar por
    // el schema HTTP.
    if (input.presentationId) assertPresentationNotChanged(productVariant.presentationId, input.presentationId)

    // productId SÍ puede cambiar en un update (no se recupera como requerido en el schema, y el
    // form del admin lo omite, pero la API no lo prohíbe) -- si eso pasa, el chequeo de
    // duplicado corre contra el Producto NUEVO. presentationId es siempre el ya guardado (recién
    // se confirmó arriba que no cambió), excluyendo esta misma fila de la búsqueda.
    const effectiveProductId = input.productId !== undefined ? input.productId : productVariant.productId
    await assertPresentationNotAlreadyUsed(effectiveProductId, productVariant.presentationId, id)

    await assertSkuCodeIsUnique(input.skuCode, id)
    if (input.defaultFulfillmentRoute !== undefined && input.defaultFulfillmentRoute !== productVariant.defaultFulfillmentRoute) {
        await assertDirectRouteAllowed(effectiveProductId, input.defaultFulfillmentRoute)
    }
    if (input.usesPalletKit === true && !productVariant.usesPalletKit) await assertNoOwnPalletKitRows(id)
    return writeVariant(input.skuCode, () => productVariant.update(input))
}

// Turning the pallet kit on requires removing the SKU's own tarima, esquinero and stretch rows first.
async function assertNoOwnPalletKitRows(productVariantId: number): Promise<void> {
    const own = await ProductVariantPalletMaterial.count({ where: { productVariantId, isActive: true },
        include: [{ model: Packaging, as: "usedPalletMaterial", required: true, where: { materialType: [...PALLET_KIT_TYPES] } }] })
    if (own > 0) throw new AppError(422, "errors.product_variant_pallet_kit_conflict")
}

async function deleteProductVariant(id: number): Promise<void> {
    const productVariant = await getProductVariantById(id)
    await productVariant.update({ isActive: false })
}

export const productVariantService = {
    listProductVariants,
    getProductVariantById,
    createProductVariant,
    updateProductVariant,
    deleteProductVariant,
    duplicate,
}
