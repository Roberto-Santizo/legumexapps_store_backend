jest.mock("../models/ProductRawMaterial.model", () => ({
    __esModule: true,
    default: { findOne: jest.fn(), findAll: jest.fn(), create: jest.fn() }
}))
jest.mock("../models/ProductVariant.model", () => ({
    __esModule: true,
    default: { findOne: jest.fn() }
}))
jest.mock("../../presentation/models/Presentation.model", () => ({ __esModule: true, default: {} }))

import ProductRawMaterial from "../models/ProductRawMaterial.model"
import ProductVariant from "../models/ProductVariant.model"
import { productRawMaterialService } from "./productRawMaterial.service"
import { createProductRawMaterialSchema } from "../schemas/productRawMaterial.schema"

const mockCreate = ProductRawMaterial.create as unknown as jest.Mock
const mockFindAll = ProductRawMaterial.findAll as unknown as jest.Mock
const mockFindOne = ProductRawMaterial.findOne as unknown as jest.Mock
const mockVariant = ProductVariant.findOne as unknown as jest.Mock

// SKU de 6 bolsas × 3 lb exactas (1360.77711 g) = caja de 18 lb, como PTC1240170.
const sku18lb = { id: 1, bagsPerBox: 6, sizePresentation: { netWeightGrams: "1360.77711" } }

beforeEach(() => {
    jest.clearAllMocks()
    mockFindAll.mockResolvedValue([])
    mockVariant.mockResolvedValue(sku18lb)
    mockCreate.mockImplementation(async data => ({ id: 99, ...data }))
})

describe("esquema: la receta se captura en libras por caja", () => {
    it("exige libras positivas y ya no acepta el %", () => {
        expect(createProductRawMaterialSchema.safeParse({ productId: 1, rawMaterialId: 9, poundsPerBox: 1.44 }).success).toBe(true)
        expect(createProductRawMaterialSchema.safeParse({ productId: 1, rawMaterialId: 9, poundsPerBox: 0 }).success).toBe(false)
        expect(createProductRawMaterialSchema.safeParse({ productId: 1, rawMaterialId: 9, percentage: 50 }).success).toBe(false)
    })

    it("rechaza más de 6 decimales en lugar de redondear", () => {
        expect(createProductRawMaterialSchema.safeParse({ productId: 1, rawMaterialId: 9, poundsPerBox: 0.1234567 }).success).toBe(false)
    })
})

describe("productRawMaterialService.createProductRawMaterial", () => {
    it("guarda las libras y deja el % vacío (se deriva con el SKU)", async () => {
        await productRawMaterialService.createProductRawMaterial({ productId: 1, rawMaterialId: 9, poundsPerBox: 1.44 })
        expect(mockCreate).toHaveBeenCalledWith({ productId: 1, rawMaterialId: 9, poundsPerBox: 1.44, percentage: null })
    })

    it("permite una receta incompleta mientras se arma fila por fila", async () => {
        mockFindAll.mockResolvedValue([{ id: 1, poundsPerBox: "3.6" }])
        await productRawMaterialService.createProductRawMaterial({ productId: 1, rawMaterialId: 9, poundsPerBox: 5.4 })
        expect(mockCreate).toHaveBeenCalledTimes(1)
    })

    it("rechaza si la receta pasaría el peso de la caja, con las libras en el mensaje", async () => {
        mockFindAll.mockResolvedValue([{ id: 1, poundsPerBox: "10" }, { id: 2, percentage: 40 }])
        await expect(productRawMaterialService.createProductRawMaterial({ productId: 1, rawMaterialId: 9, poundsPerBox: 8.2 }))
            .rejects.toMatchObject({ statusCode: 422, key: "errors.product_raw_material_pounds_ceiling_exceeded", params: { totalPounds: 18.2, boxPounds: 18 } })
        expect(mockCreate).not.toHaveBeenCalled()
    })

    it("sin SKU todavía no hay peso de caja y no limita", async () => {
        mockVariant.mockResolvedValue(null)
        await productRawMaterialService.createProductRawMaterial({ productId: 1, rawMaterialId: 9, poundsPerBox: 500 })
        expect(mockFindAll).not.toHaveBeenCalled()
        expect(mockCreate).toHaveBeenCalledTimes(1)
    })

    it("solo suma filas activas de ESE producto", async () => {
        await productRawMaterialService.createProductRawMaterial({ productId: 7, rawMaterialId: 9, poundsPerBox: 1 })
        expect(mockFindAll).toHaveBeenCalledWith({ where: { productId: 7, isActive: true } })
    })
})

describe("productRawMaterialService.updateProductRawMaterial", () => {
    const existing = (row: Record<string, unknown>) => {
        const value = { id: 5, productId: 1, rawMaterialId: 9, ...row, update: jest.fn().mockResolvedValue({ id: 5 }) }
        mockFindOne.mockResolvedValue(value)
        return value
    }

    it("una fila anterior (solo %) se pasa a libras al editarla y borra el %", async () => {
        const row = existing({ percentage: 50, poundsPerBox: null })
        await productRawMaterialService.updateProductRawMaterial(5, { poundsPerBox: 9 })
        expect(row.update).toHaveBeenCalledWith({ poundsPerBox: 9, percentage: null })
    })

    it("una fila anterior no se puede dejar sin libras", async () => {
        const row = existing({ percentage: 50, poundsPerBox: null })
        await expect(productRawMaterialService.updateProductRawMaterial(5, { displayOrder: 3 }))
            .rejects.toMatchObject({ key: "errors.product_raw_material_pounds_required" })
        expect(row.update).not.toHaveBeenCalled()
    })

    it("sin libras en el input revalida con las guardadas", async () => {
        const row = existing({ poundsPerBox: "4.5" })
        await productRawMaterialService.updateProductRawMaterial(5, { displayOrder: 3 })
        expect(row.update).toHaveBeenCalledWith({ displayOrder: 3, poundsPerBox: 4.5, percentage: null })
    })

    it("excluye la propia fila del total y revisa el producto efectivo", async () => {
        const row = existing({ poundsPerBox: "9" })
        mockFindAll.mockResolvedValue([{ id: 5, poundsPerBox: "9" }, { id: 6, poundsPerBox: "9" }])
        await productRawMaterialService.updateProductRawMaterial(5, { productId: 2, poundsPerBox: 9 })
        expect(mockFindAll).toHaveBeenCalledWith({ where: { productId: 2, isActive: true } })
        expect(row.update).toHaveBeenCalledTimes(1)
        await expect(productRawMaterialService.updateProductRawMaterial(5, { poundsPerBox: 9.5 }))
            .rejects.toMatchObject({ key: "errors.product_raw_material_pounds_ceiling_exceeded" })
    })
})
