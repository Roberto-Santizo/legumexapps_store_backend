import "reflect-metadata"
import { Op } from "sequelize"
jest.mock("../models/Product.model", () => ({ __esModule: true, default: { findOne: jest.fn(), create: jest.fn() } }))
jest.mock("../models/ProductVariant.model", () => ({ __esModule: true, default: { findOne: jest.fn(), create: jest.fn(), sequelize: { transaction: jest.fn(), query: jest.fn() } } }))
jest.mock("../models/ProductTranslation.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../models/ProductRawMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../models/ProductIngredient.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../models/ProductVariantUnitMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../models/ProductVariantIntermediateMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../models/ProductVariantPalletMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), bulkCreate: jest.fn() } }))
jest.mock("../../client/models/Client.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("../../category/models/SubCategory.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
jest.mock("./productFulfillment", () => ({ productHasImportedRawMaterial: jest.fn() }))
import Product from "../models/Product.model"
import Variant from "../models/ProductVariant.model"
import Translation from "../models/ProductTranslation.model"
import Recipe from "../models/ProductRawMaterial.model"
import Ingredient from "../models/ProductIngredient.model"
import Unit from "../models/ProductVariantUnitMaterial.model"
import Intermediate from "../models/ProductVariantIntermediateMaterial.model"
import Pallet from "../models/ProductVariantPalletMaterial.model"
import Client from "../../client/models/Client.model"
import SubCategory from "../../category/models/SubCategory.model"
import { duplicateProduct } from "./productDuplication.service"
import { productVariantService } from "./productVariant.service"
import { productHasImportedRawMaterial } from "./productFulfillment"
import { duplicateProductSchema, duplicateProductVariantSchema } from "../schemas/productDuplication.schema"

const source = { id: 1, clientId: 2, subCategoryId: 3, displayName: "Original", isOrganic: true, additionalCostPerUnit: "0.1257", imageUrl: "https://example.invalid/original.png", isActive: true }
const sku = { id: 4, productId: 1, presentationId: 5, skuCode: "OLD", boxesPerPallet: 125, bagsPerBox: 6, unitsPerIntermediatePackage: 3, usesPalletKit: false, defaultFulfillmentRoute: "direct", isActive: true }
const tx = { LOCK: { SHARE: "SHARE" } }
const input = { displayName: "Copy", variants: [{ fromVariantId: 4, skuCode: "NEW" }] }
const mock = (fn: unknown) => fn as jest.Mock
const materials = [Unit, Intermediate, Pallet]
let written: unknown[], committed: unknown[], collision: boolean, foreign: boolean
beforeEach(() => {
    jest.clearAllMocks(); written = []; committed = []; collision = false; foreign = false
    mock(Variant.sequelize!.transaction).mockImplementation(async work => {
        try { const result = await work(tx); committed = [...written]; return result }
        catch (error) { written = []; throw error }
    })
    mock(Product.findOne).mockImplementation(async ({ where }) => where.urlSlug ? null : where.id === 1 ? source : { ...source, id: 10, imageUrl: null })
    mock(Product.create).mockImplementation(async data => { written.push(data); return { ...data, id: 10 } })
    mock(Client.findOne).mockResolvedValue({ id: 2 }); mock(SubCategory.findOne).mockResolvedValue({ id: 3 })
    mock(Variant.findOne).mockImplementation(async ({ where }) => {
        if (where[Op.and]) return collision ? sku : null
        if (where.presentationId) return where.productId === 1 && where.presentationId === 5 ? sku : null
        return foreign ? null : sku
    })
    mock(Variant.create).mockImplementation(async data => { written.push(data); return { ...data, id: 20 } })
    mock(productHasImportedRawMaterial).mockResolvedValue(false)
    mock(Translation.findAll).mockResolvedValue([{ productId: 1, language: "en", displayName: "English" }])
    mock(Recipe.findAll).mockResolvedValue([{ isActive: true, rawMaterialId: 8, percentage: "100.00", displayOrder: 2 }, { isActive: false, rawMaterialId: 99 }])
    mock(Ingredient.findAll).mockResolvedValue([{ isActive: true, ingredientId: 9, grams: "1.234", referenceNetWeightGrams: "500.00", displayOrder: 3 }, { isActive: false, ingredientId: 99 }])
    mock(Unit.findAll).mockResolvedValue([{ isActive: true, packagingId: 11, quantityPerUnit: "2.5000", optionGroup: "bag", optionGroupId: 9, isDefault: true }, { isActive: false, packagingId: 99 }])
    mock(Intermediate.findAll).mockResolvedValue([{ isActive: true, packagingId: 12, optionGroup: "box", isDefault: false }, { isActive: false, packagingId: 99 }])
    mock(Pallet.findAll).mockResolvedValue([{ isActive: true, packagingId: 13, quantityValue: "4.2500", quantityBasis: "per_pallet", optionGroup: "pallet", optionGroupId: 10, isDefault: true }, { isActive: false, packagingId: 99 }])
    for (const model of [Translation, Recipe, Ingredient, ...materials]) mock(model.bulkCreate).mockImplementation(async rows => { written.push(...rows); return rows })
})

test("copies product values exactly, clears image, copies translations and ONLY active recipes/materials in one transaction", async () => {
    await duplicateProduct(1, input)
    expect(Product.create).toHaveBeenCalledWith({ displayName: "Copy", clientId: 2, subCategoryId: 3, urlSlug: "copy", isOrganic: true, additionalCostPerUnit: "0.1257", imageUrl: null, isActive: true }, { transaction: tx })
    expect(source.imageUrl).toBe("https://example.invalid/original.png")
    expect(Variant.create).toHaveBeenCalledWith({ productId: 10, skuCode: "NEW", presentationId: 5, boxesPerPallet: 125, bagsPerBox: 6, unitsPerIntermediatePackage: 3, usesPalletKit: false, defaultFulfillmentRoute: "direct" }, { transaction: tx })
}, 10000)

test("preserves every association field and uses the transaction for reads and writes", async () => {
    await duplicateProduct(1, input)
    expect(Translation.bulkCreate).toHaveBeenCalledWith([{ productId: 10, language: "en", displayName: "English" }], { transaction: tx })
    expect(Recipe.bulkCreate).toHaveBeenCalledWith([{ productId: 10, rawMaterialId: 8, percentage: "100.00", displayOrder: 2, isActive: true }], { transaction: tx })
    expect(Ingredient.bulkCreate).toHaveBeenCalledWith([{ productId: 10, ingredientId: 9, grams: "1.234", referenceNetWeightGrams: "500.00", displayOrder: 3, isActive: true }], { transaction: tx })
    for (const model of materials) {
        const original = mock(model.findAll).mock.results[0].value
        const active = (await original)[0]
        expect(model.bulkCreate).toHaveBeenCalledWith([{ ...active, productVariantId: 20 }], { transaction: tx })
        expect(model.findAll).toHaveBeenCalledWith({ where: { productVariantId: 4, isActive: true }, transaction: tx, lock: "SHARE" })
    }
    expect(Variant.sequelize!.transaction).toHaveBeenCalledTimes(1)
    expect(committed).toHaveLength(8)
    expect(Product.findOne).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 10, isActive: true }, transaction: tx, include: expect.any(Array) }))
})

test("allows an empty selection, overrides client/category and preserves null additional cost / false organic", async () => {
    mock(Product.findOne).mockImplementation(async ({ where }) => where.urlSlug ? null : { ...source, additionalCostPerUnit: null, isOrganic: false })
    await duplicateProduct(1, { displayName: "Base", clientId: 22, subCategoryId: 33, variants: [] })
    expect(Product.create).toHaveBeenCalledWith(expect.objectContaining({ clientId: 22, subCategoryId: 33, imageUrl: null, additionalCostPerUnit: null, isOrganic: false }), { transaction: tx })
    expect(Variant.create).not.toHaveBeenCalled()
})
test("rejects repeated trimmed case-insensitive SKUs before writing", async () => {
    await expect(duplicateProduct(1, { ...input, variants: [...input.variants, { fromVariantId: 4, skuCode: " new " }] })).rejects.toMatchObject({ statusCode: 422, key: "errors.product_duplicate_repeated_sku" })
    expect(Product.create).not.toHaveBeenCalled()
})
test("rejects a foreign/inactive variant", async () => {
    foreign = true
    await expect(duplicateProduct(1, input)).rejects.toMatchObject({ statusCode: 422, key: "errors.product_duplicate_variant_not_owned" })
    expect(Variant.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 4, productId: 1, isActive: true } }))
    expect(Product.create).not.toHaveBeenCalled()
})
test("global SKU collision reuses 409 and rolls back the already-created product and recipe", async () => {
    collision = true
    await expect(duplicateProduct(1, input)).rejects.toMatchObject({ statusCode: 409, key: "errors.product_variant_skucode_already_exists" })
    expect(Product.create).toHaveBeenCalled(); expect(committed).toEqual([]); expect(written).toEqual([])
})
test("PCI/PCT validation reads the copied recipe in the same transaction and rolls back", async () => {
    mock(productHasImportedRawMaterial).mockResolvedValue(true)
    await expect(duplicateProduct(1, input)).rejects.toMatchObject({ statusCode: 422, key: "errors.fulfillment_direct_with_imported" })
    expect(productHasImportedRawMaterial).toHaveBeenCalledWith(10, tx)
    expect(Variant.create).not.toHaveBeenCalled(); expect(committed).toEqual([])
})
test.each([Translation, Recipe, Ingredient, ...materials])("any child write failure rejects the transaction", async model => {
    mock(model.bulkCreate).mockRejectedValueOnce(new Error("child failure"))
    await expect(duplicateProduct(1, input)).rejects.toThrow("child failure")
    expect(committed).toEqual([]); expect(written).toEqual([])
})
test("B4 copies logistics and active materials into another presentation without touching the product/image", async () => {
    await productVariantService.duplicate(4, { skuCode: "OTHER", presentationId: 6 })
    expect(Variant.create).toHaveBeenCalledWith({ productId: 1, skuCode: "OTHER", presentationId: 6, boxesPerPallet: 125, bagsPerBox: 6, unitsPerIntermediatePackage: 3, usesPalletKit: false, defaultFulfillmentRoute: "direct" }, { transaction: tx })
    expect(Product.create).not.toHaveBeenCalled(); expect(source.imageUrl).toContain("original.png")
    for (const model of materials) expect(model.bulkCreate).toHaveBeenCalledTimes(1)
})
test.each([{}, { presentationId: 5 }])("B4 preserves one SKU per product/presentation", async changes => {
    await expect(productVariantService.duplicate(4, { skuCode: "OTHER", ...changes })).rejects.toMatchObject({ statusCode: 409, key: "errors.product_variant_presentation_already_used" })
    expect(Variant.create).not.toHaveBeenCalled()
})
test("B4 rolls back material errors", async () => {
    mock(Pallet.bulkCreate).mockRejectedValueOnce(new Error("last write"))
    await expect(productVariantService.duplicate(4, { skuCode: "OTHER", presentationId: 6 })).rejects.toThrow("last write")
    expect(committed).toEqual([])
})
test("strict request contracts reject injected product/image/material fields and keep the 120 character limit", () => {
    expect(duplicateProductSchema.parse(input)).toEqual(input)
    expect(duplicateProductSchema.safeParse({ ...input, imageUrl: source.imageUrl }).success).toBe(false)
    expect(duplicateProductSchema.safeParse({ ...input, displayName: "x".repeat(121) }).success).toBe(false)
    expect(duplicateProductVariantSchema.safeParse({ skuCode: "NEW", productId: 9 }).success).toBe(false)
    expect(duplicateProductVariantSchema.safeParse({ skuCode: "NEW" }).success).toBe(true)
})
