import { NEWEST_FIRST } from "../../../shared/utils/pagination.util"
import Decimal from "decimal.js"
import ProductRawMaterial from "../models/ProductRawMaterial.model"
import ProductVariant from "../models/ProductVariant.model"
import Presentation from "../../presentation/models/Presentation.model"
import { AppError, NotFoundError } from "../../../shared/errors/AppError"
import { CreateProductRawMaterialInput, UpdateProductRawMaterialInput } from "../schemas/productRawMaterial.schema"
import { RECIPE_TOLERANCE_PERCENT, boxWeightPounds, displayPounds, hasPounds } from "../../../shared/utils/recipePounds.util"

async function listProductRawMaterials(): Promise<ProductRawMaterial[]> {
    return ProductRawMaterial.findAll({ where: { isActive: true }, order: NEWEST_FIRST })
}

async function getProductRawMaterialById(id: number): Promise<ProductRawMaterial> {
    const productRawMaterial = await ProductRawMaterial.findOne({ where: { id, isActive: true } })
    if (!productRawMaterial) throw new NotFoundError("ProductRawMaterial", id)
    return productRawMaterial
}

// Techo "blando" de escritura en LIBRAS: la receta se arma fila por fila (puede quedar incompleta), pero la suma
// de libras por caja nunca puede pasar el peso de la caja del SKU (+ tolerancia). Sin SKU todavía no hay peso
// de caja y no se limita; la revisión completa (que cuadre) vive en el recorrido guiado y en la cotización.
async function assertRecipePoundsCeiling(productId: number, excludeRowId: number | null, poundsPerBox: number): Promise<void> {
    const variant = await ProductVariant.findOne({ where: { productId, isActive: true }, order: [["id", "ASC"]],
        include: [{ model: Presentation, as: "sizePresentation", attributes: ["id", "netWeightGrams"] }] })
    const boxPounds = variant ? boxWeightPounds(variant.bagsPerBox, variant.sizePresentation?.netWeightGrams) : null
    if (!boxPounds) return
    const siblings = await ProductRawMaterial.findAll({ where: { productId, isActive: true } })
    const total = siblings.filter(row => row.id !== excludeRowId && hasPounds(row))
        .reduce((sum, row) => sum.plus(row.poundsPerBox as number), new Decimal(poundsPerBox))
    if (total.dividedBy(boxPounds).times(100).minus(100).gt(RECIPE_TOLERANCE_PERCENT)) {
        throw new AppError(422, "errors.product_raw_material_pounds_ceiling_exceeded", {
            totalPounds: displayPounds(total), boxPounds: displayPounds(boxPounds),
        })
    }
}

async function createProductRawMaterial(input: CreateProductRawMaterialInput): Promise<ProductRawMaterial> {
    await assertRecipePoundsCeiling(input.productId, null, input.poundsPerBox)
    return ProductRawMaterial.create({ ...input, percentage: null })
}

async function updateProductRawMaterial(id: number, input: UpdateProductRawMaterialInput): Promise<ProductRawMaterial> {
    const productRawMaterial = await getProductRawMaterialById(id)
    const effectiveProductId = input.productId ?? productRawMaterial.productId
    const poundsPerBox = input.poundsPerBox ?? (hasPounds(productRawMaterial) ? Number(productRawMaterial.poundsPerBox) : null)
    // Una fila anterior (solo %) se pasa a libras al editarla; sin libras no se puede dejar.
    if (poundsPerBox === null) throw new AppError(422, "errors.product_raw_material_pounds_required")
    await assertRecipePoundsCeiling(effectiveProductId, productRawMaterial.id, poundsPerBox)
    return productRawMaterial.update({ ...input, poundsPerBox, percentage: null })
}

async function deleteProductRawMaterial(id: number): Promise<void> {
    const productRawMaterial = await getProductRawMaterialById(id)
    await productRawMaterial.update({ isActive: false })
}

export const productRawMaterialService = {
    listProductRawMaterials,
    getProductRawMaterialById,
    createProductRawMaterial,
    updateProductRawMaterial,
    deleteProductRawMaterial,
}
