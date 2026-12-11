import Product from "../models/Product.model"
import ProductTranslation from "../models/ProductTranslation.model"
import ProductRawMaterial from "../models/ProductRawMaterial.model"
import ProductIngredient from "../models/ProductIngredient.model"
import ProductVariant from "../models/ProductVariant.model"
import Client from "../../client/models/Client.model"
import SubCategory from "../../category/models/SubCategory.model"
import Juice from "../../juice/models/Juice.model"
import type { DuplicateProductInput } from "../schemas/productDuplication.schema"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { generateUniqueSlug } from "../../../shared/utils/slug.util"
import { skuCodeKey } from "./productSkuReference"
import { copyProductVariant } from "./productVariant.service"
import { withMaterialWriteTransaction } from "./materialWriteTransaction"

export async function duplicateProduct(id: number, input: DuplicateProductInput): Promise<Product> {
    const keys = input.variants.map(variant => skuCodeKey(variant.skuCode))
    if (new Set(keys).size !== keys.length) throw new AppError(422, "errors.product_duplicate_repeated_sku")
    return withMaterialWriteTransaction(async transaction => {
        const source = await Product.findOne({ where: { id, isActive: true }, transaction, lock: transaction.LOCK.SHARE })
        if (!source) throw new NotFoundError("Product", id)
        const clientId = input.clientId ?? source.clientId, subCategoryId = input.subCategoryId ?? source.subCategoryId
        if (!await Client.findOne({ where: { id: clientId, isActive: true }, transaction, lock: transaction.LOCK.SHARE })) throw new NotFoundError("Client", clientId)
        if (!await SubCategory.findOne({ where: { id: subCategoryId, isActive: true }, transaction, lock: transaction.LOCK.SHARE })) throw new NotFoundError("SubCategory", subCategoryId)
        const variants: ProductVariant[] = []
        for (const requested of input.variants) {
            const variant = await ProductVariant.findOne({ where: { id: requested.fromVariantId, productId: id, isActive: true }, transaction, lock: transaction.LOCK.SHARE })
            if (!variant) throw new AppError(422, "errors.product_duplicate_variant_not_owned")
            variants.push(variant)
        }
        const urlSlug = await generateUniqueSlug(input.displayName, async candidate =>
            !!await Product.findOne({ where: { urlSlug: candidate }, transaction }), 120)
        // Sharing imageUrl would let replacing the copy's image delete the original object in S3.
        const copy = await Product.create({ displayName: input.displayName.trim(), clientId, subCategoryId, urlSlug,
            isOrganic: source.isOrganic, additionalCostPerUnit: source.additionalCostPerUnit, imageUrl: null, isActive: true }, { transaction })
        const options = { where: { productId: id, isActive: true }, transaction, lock: transaction.LOCK.SHARE }
        const [translations, rawMaterials, ingredients] = await Promise.all([
            ProductTranslation.findAll({ where: { productId: id }, transaction, lock: transaction.LOCK.SHARE }),
            ProductRawMaterial.findAll(options), ProductIngredient.findAll(options),
        ])
        if (translations.length) await ProductTranslation.bulkCreate(translations.map(row => ({ productId: copy.id, language: row.language, displayName: row.displayName })), { transaction })
        const recipe = rawMaterials.filter(row => row.isActive).map(row => ({ productId: copy.id, rawMaterialId: row.rawMaterialId, percentage: row.percentage, poundsPerBox: row.poundsPerBox, displayOrder: row.displayOrder, isActive: true }))
        const additions = ingredients.filter(row => row.isActive).map(row => ({ productId: copy.id, ingredientId: row.ingredientId, grams: row.grams, referenceNetWeightGrams: row.referenceNetWeightGrams, displayOrder: row.displayOrder, isActive: true }))
        if (recipe.length) await ProductRawMaterial.bulkCreate(recipe, { transaction })
        if (additions.length) await ProductIngredient.bulkCreate(additions, { transaction })
        for (const [index, requested] of input.variants.entries()) await copyProductVariant(variants[index], copy.id, { skuCode: requested.skuCode }, transaction)
        const result = await Product.findOne({ where: { id: copy.id, isActive: true }, transaction, include: [
            { model: ProductTranslation, as: "translations" }, { model: Client, as: "client", attributes: ["id", "name"] },
            { model: Juice, as: "juice", attributes: ["id"], required: false },
        ] })
        if (!result) throw new NotFoundError("Product", copy.id)
        return result
    })
}
