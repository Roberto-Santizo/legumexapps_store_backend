import { productHasImportedRawMaterial } from "./productFulfillment"
import ProductVariantPalletMaterial from "../models/ProductVariantPalletMaterial.model"
import ProductVariantIntermediateMaterial from "../models/ProductVariantIntermediateMaterial.model"
import ProductVariantUnitMaterial from "../models/ProductVariantUnitMaterial.model"
import ProductIngredient from "../models/ProductIngredient.model"
import ProductRawMaterial from "../models/ProductRawMaterial.model"
import { permanentlyDeleteCatalog } from "../../../shared/services/permanentCatalogDelete"
import Juice from "../../juice/models/Juice.model"
import { literal, Op, WhereOptions } from "sequelize"
import Product from "../models/Product.model"
import ProductVariant from "../models/ProductVariant.model"
import ProductTranslation from "../models/ProductTranslation.model"
import Client from "../../client/models/Client.model"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { CreateProductInput, UpdateProductInput, ProductTranslationInput } from "../schemas/product.schema"
import { generateUniqueSlug } from "../../../shared/utils/slug.util"
import { resolveCatalogImage } from "../../../shared/utils/catalogImage.util"
import { paginate, PaginatedResult, PaginationParams } from "../../../shared/utils/pagination.util"
import { duplicateProduct } from "./productDuplication.service"

const IMAGE_FOLDER = "products"

// Incluido donde se lee/devuelve un Product, para que el form de edición preseleccione el Cliente y
// los listados muestren su nombre sin un segundo round-trip.
const CLIENT_INCLUDE = { model: Client, as: "client" as const, attributes: ["id", "name"] }

async function findActiveProduct(id: number): Promise<Product> {
    const product = await Product.findOne({
        where: { id, isActive: true },
        include: [{ model: ProductTranslation, as: "translations" }, CLIENT_INCLUDE, { model: Juice, as: "juice", attributes: ["id"], required: false }]
    })
    if (!product) throw new NotFoundError("Product", id)
    return product
}

async function listProducts(pagination?: PaginationParams, search?: string): Promise<PaginatedResult<Product>> {
    // EXISTS filters parent rows before pagination without multiplying rows by matching SKUs.
    const where: WhereOptions = search ? {
        [Op.or]: [
            { displayName: { [Op.iLike]: `%${search}%` } },
            literal(`EXISTS (SELECT 1 FROM "productVariants" AS "skuVariant" WHERE "skuVariant"."productId" = "Product"."id" AND "skuVariant"."skuCode" ILIKE ${Product.sequelize!.escape(`%${search.replace(/[\\%_]/g, "\\$&")}%`)})`),
        ],
    } : {}
    return paginate(
        Product,
        {
            where,
            order: [["createdAt", "DESC"], ["id", "DESC"]],
            include: [
                { model: ProductTranslation, as: "translations" }, CLIENT_INCLUDE,
                // One batch for the page, including inactive SKUs; never a request per product.
                { model: ProductVariant, as: "productVariants", attributes: ["id", "productId", "skuCode"], separate: true, order: [["id", "ASC"]] },
            ]
        },
        pagination
    )
}

async function getProductById(id: number): Promise<Product> {
    return findActiveProduct(id)
}


async function syncEnglishTranslation(productId: number, en: ProductTranslationInput | undefined): Promise<void> {
    if (!en?.displayName) return
    const [translation] = await ProductTranslation.findOrCreate({
        where: { productId, language: "en" },
        defaults: { productId, language: "en", displayName: en.displayName }
    })
    await translation.update({ displayName: en.displayName })
}

// Un clientId que no resuelve a un Client activo se trata como "no encontrado": un Cliente
// desactivado no es una referencia válida para un Producto.
async function assertClientExists(clientId: number): Promise<void> {
    const client = await Client.findOne({ where: { id: clientId, isActive: true } })
    if (!client) throw new NotFoundError("Client", clientId)
}

async function createProduct(input: CreateProductInput): Promise<Product> {
    const { image, translations, ...rest } = input
    await assertClientExists(rest.clientId)
    const urlSlug = await generateUniqueSlug(rest.displayName, async (candidate) => {
        const existing = await Product.findOne({ where: { urlSlug: candidate } })
        return !!existing
    })
    const imageUrl = await resolveCatalogImage(null, image, IMAGE_FOLDER)
    // Con supplyRoute viene del recorrido guiado: nace en borrador y no se cotiza hasta completarlo.
    const product = await Product.create({ ...rest, urlSlug, imageUrl: imageUrl ?? null, ...(rest.supplyRoute ? { setupStatus: "draft" } : {}) })
    await syncEnglishTranslation(product.id, translations?.en)
    return findActiveProduct(product.id)
}

async function updateProduct(id: number, input: UpdateProductInput): Promise<Product> {
    const product = await findActiveProduct(id)
    const { image, translations, ...rest } = input
    if (rest.clientId) await assertClientExists(rest.clientId)
    // Cambiar cómo se obtiene el producto cambia la forma de surtido de todos sus SKU (una sola decisión).
    const routeChanged = rest.supplyRoute !== undefined && rest.supplyRoute !== product.supplyRoute
    if (routeChanged && rest.supplyRoute === "direct" && await productHasImportedRawMaterial(id)) throw new AppError(422, "errors.fulfillment_direct_with_imported")
    const imageUrl = await resolveCatalogImage(product.imageUrl, image, IMAGE_FOLDER)
    await product.update({ ...rest, ...(imageUrl !== undefined ? { imageUrl } : {}) })
    if (routeChanged) await ProductVariant.update({ defaultFulfillmentRoute: rest.supplyRoute }, { where: { productId: id } })
    await syncEnglishTranslation(id, translations?.en)
    return findActiveProduct(id)
}

async function deleteProduct(id: number): Promise<void> {
    const product = await findActiveProduct(id)
    await product.update({ isActive: false })
}


async function setProductStatus(id: number, isActive: boolean): Promise<Product> {
    const product = await Product.findOne({
        where: { id },
        include: [{ model: ProductTranslation, as: "translations" }, CLIENT_INCLUDE, { model: Juice, as: "juice", attributes: ["id"], required: false }]
    })
    if (!product) throw new NotFoundError("Product", id)
    await product.update({ isActive })
    return product
}

export const productService = {
    permanentlyDelete,
    duplicate: duplicateProduct,
    listProducts,
    getProductById,
    createProduct,
    updateProduct,
    deleteProduct,
    setProductStatus,
}

async function permanentlyDelete(id: number): Promise<void> {
    await permanentlyDeleteCatalog({ model: Product, id, resource: "Product", owned: [
            { model: ProductTranslation, foreignKey: "productId" }, { model: ProductRawMaterial, foreignKey: "productId" }, { model: ProductIngredient, foreignKey: "productId" },
            { model: ProductVariant, foreignKey: "productId", children: [
                { model: ProductVariantUnitMaterial, foreignKey: "productVariantId" }, { model: ProductVariantIntermediateMaterial, foreignKey: "productVariantId" }, { model: ProductVariantPalletMaterial, foreignKey: "productVariantId" },
            ] },
        ], references: [
            { model: Product, idKeys: ["productId"], objectKeys: ["product"] },
            { model: ProductVariant, idKeys: ["productVariantId", "sourceProductVariantId", "fromVariantId", "variantId"], objectKeys: ["productVariant", "variant"], codeAttribute: "skuCode", codeKeys: ["skuCode"] },
        ] })
}
