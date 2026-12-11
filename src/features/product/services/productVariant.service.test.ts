import "reflect-metadata"
import { Op } from "sequelize"


jest.mock("../models/ProductVariant.model", () => ({
    __esModule: true,
    default: { findOne: jest.fn(), create: jest.fn() }
}))

jest.mock("../models/ProductVariantPalletMaterial.model", () => ({ __esModule: true, default: { count: jest.fn().mockResolvedValue(0) } }))
jest.mock("./productFulfillment", () => ({ productHasImportedRawMaterial: jest.fn().mockResolvedValue(false) }))
// Producto anterior al recorrido guiado por defecto (supplyRoute null): cada SKU conserva su forma de surtido.
jest.mock("../models/Product.model", () => ({ __esModule: true, default: { findOne: jest.fn().mockResolvedValue(null) } }))

import ProductVariant from "../models/ProductVariant.model"
import Product from "../models/Product.model"
import { productHasImportedRawMaterial } from "./productFulfillment"
import ProductVariantPalletMaterial from "../models/ProductVariantPalletMaterial.model"
import { productVariantService } from "./productVariant.service"

const mockVariantFindOne = ProductVariant.findOne as unknown as jest.Mock
const mockVariantCreate = ProductVariant.create as unknown as jest.Mock

const BASE_CREATE_INPUT = {
    skuCode: "SKU-001",
    productId: 1,
    presentationId: 3,
    boxesPerPallet: 385,
    bagsPerBox: 6,
}

// ProductVariant.findOne se llama con dos formas de `where` dentro de un create/update ((productId,
// presentationId) único y getProductVariantById): se distingue por la clave presente.
function stubVariantFindOne(responses: {
    presentation?: unknown
    existing?: unknown
}): void {
    mockVariantFindOne.mockImplementation(({ where }: { where: Record<string, unknown> }) => {
        if ("presentationId" in where) return Promise.resolve(responses.presentation ?? null)
        if ("isActive" in where) return Promise.resolve(responses.existing ?? null)
        return Promise.resolve(null)
    })
}

describe("productVariantService.createProductVariant", () => {
    beforeEach(() => {
        mockVariantFindOne.mockReset()
        mockVariantCreate.mockReset()
    })

    it("crea la variante cuando la Presentación está libre en ese producto", async () => {
        mockVariantFindOne.mockResolvedValue(null)
        mockVariantCreate.mockResolvedValue({ id: 1, ...BASE_CREATE_INPUT })

        const result = await productVariantService.createProductVariant(BASE_CREATE_INPUT)

        expect(mockVariantCreate).toHaveBeenCalledWith(expect.objectContaining({ productId: 1, presentationId: 3 }))
        expect(result.presentationId).toBe(3)
    })

    describe("un SKU por (producto, Presentación) -- 2026-09-16, enforced a nivel de aplicación (identidad completa del SKU desde 2026-09-17)", () => {
        it("rechaza crear un SKU si el producto ya tiene OTRO SKU para la misma Presentación", async () => {
            stubVariantFindOne({ presentation: { id: 9, productId: 1, presentationId: 3 } })

            await expect(productVariantService.createProductVariant(BASE_CREATE_INPUT)).rejects.toMatchObject({
                statusCode: 409,
                key: "errors.product_variant_presentation_already_used",
            })
            expect(mockVariantCreate).not.toHaveBeenCalled()
        })

        it("la búsqueda de duplicado está acotada al producto (productId + presentationId, no global)", async () => {
            mockVariantFindOne.mockResolvedValue(null)
            mockVariantCreate.mockResolvedValue({ id: 1, ...BASE_CREATE_INPUT })

            await productVariantService.createProductVariant(BASE_CREATE_INPUT)

            expect(mockVariantFindOne).toHaveBeenCalledWith(
                expect.objectContaining({ where: { productId: 1, presentationId: 3 } })
            )
        })
    })
})

describe("productVariantService.updateProductVariant", () => {
    beforeEach(() => {
        mockVariantFindOne.mockReset()
    })

    it("permite guardar sin cambiar de presentationId (la unicidad no se compara consigo misma)", async () => {
        const mockUpdate = jest.fn().mockResolvedValue(undefined)
        stubVariantFindOne({
            existing: { id: 1, productId: 1, presentationId: 3, update: mockUpdate },
        })

        await productVariantService.updateProductVariant(1, BASE_CREATE_INPUT)

        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ presentationId: 3 }))
    })

    describe("Presentación inmutable una vez creado el SKU (Opción B, 2026-09-16)", () => {
        it("rechaza cambiar la Presentación de un SKU ya guardado", async () => {
            const mockUpdate = jest.fn()
            stubVariantFindOne({
                existing: { id: 1, productId: 1, presentationId: 3, update: mockUpdate },
            })

            await expect(
                productVariantService.updateProductVariant(1, { ...BASE_CREATE_INPUT, presentationId: 9 })
            ).rejects.toMatchObject({ statusCode: 422, key: "errors.product_variant_presentation_immutable" })
            expect(mockUpdate).not.toHaveBeenCalled()
        })

        it("no rechaza si el update ni siquiera toca presentationId (permanece igual al guardado)", async () => {
            const mockUpdate = jest.fn().mockResolvedValue(undefined)
            stubVariantFindOne({
                existing: { id: 1, productId: 1, presentationId: 3, update: mockUpdate },
            })

            await productVariantService.updateProductVariant(1, { skuCode: "SKU-001", boxesPerPallet: 385, bagsPerBox: 6, presentationId: 3 })

            expect(mockUpdate).toHaveBeenCalledTimes(1)
        })
    })

    describe("un SKU por (producto, Presentación) también aplica si se reasigna la variante a otro Producto", () => {
        it("al mover la variante a OTRO producto, rechaza si ese producto ya tiene un SKU para la misma Presentación", async () => {
            const mockUpdate = jest.fn()
            stubVariantFindOne({
                presentation: { id: 9, productId: 2, presentationId: 3 }, // el producto destino ya tiene un SKU en esa Presentación
                existing: { id: 1, productId: 1, presentationId: 3, update: mockUpdate },
            })

            await expect(
                productVariantService.updateProductVariant(1, { ...BASE_CREATE_INPUT, productId: 2 })
            ).rejects.toMatchObject({
                statusCode: 409,
                key: "errors.product_variant_presentation_already_used",
            })

            expect(mockVariantFindOne).toHaveBeenCalledWith(
                expect.objectContaining({ where: expect.objectContaining({ productId: 2, presentationId: 3, id: { [Op.ne]: 1 } }) })
            )
            expect(mockUpdate).not.toHaveBeenCalled()
        })
    })
})

describe("SKU global", () => {
    beforeEach(() => { mockVariantFindOne.mockReset(); mockVariantCreate.mockReset() })
    it("rechaza SKU de otra variante incluso inactiva", async () => {
        // 1.ª consulta: el producto aún no tiene SKU; 2.ª: el código ya existe en otra variante inactiva.
        mockVariantFindOne.mockResolvedValueOnce(null).mockResolvedValue({ id: 99, isActive: false })
        await expect(productVariantService.createProductVariant(BASE_CREATE_INPUT)).rejects.toMatchObject({ statusCode: 409, key: "errors.product_variant_skucode_already_exists" })
        expect(mockVariantCreate).not.toHaveBeenCalled()
        expect(mockVariantFindOne.mock.calls[1][0].where).not.toHaveProperty("isActive")
    })
    it("un producto = un SKU: rechaza un segundo SKU activo del mismo producto", async () => {
        mockVariantFindOne.mockResolvedValue({ id: 7, skuCode: "PTC1240170" })
        await expect(productVariantService.createProductVariant(BASE_CREATE_INPUT)).rejects.toMatchObject({ statusCode: 409, key: "errors.product_single_sku", params: { skuCode: "PTC1240170" } })
        expect(mockVariantFindOne.mock.calls[0][0].where).toEqual({ productId: BASE_CREATE_INPUT.productId, isActive: true })
        expect(mockVariantCreate).not.toHaveBeenCalled()
    })
    it("excluye la variante editada del chequeo global", async () => {
        const update = jest.fn()
        stubVariantFindOne({ existing: { id: 1, productId: 1, presentationId: 3, update } })
        await productVariantService.updateProductVariant(1, BASE_CREATE_INPUT)
        const checks = mockVariantFindOne.mock.calls.map(([arg]) => arg.where)
        expect(checks.some(check => check[Op.and] && check.id[Op.ne] === 1)).toBe(true)
    })
    it("rechaza cambiar el SKU a uno ocupado", async () => {
        const update = jest.fn()
        mockVariantFindOne.mockImplementation(({ where }) => Promise.resolve(where.isActive ? { id: 1, productId: 1, presentationId: 3, update } : where[Op.and] ? { id: 99 } : null))
        await expect(productVariantService.updateProductVariant(1, BASE_CREATE_INPUT)).rejects.toMatchObject({ key: "errors.product_variant_skucode_already_exists" })
        expect(update).not.toHaveBeenCalled()
    })
})

describe("pallet kit switch on a SKU", () => {
    beforeEach(() => mockVariantFindOne.mockReset())
    it("turning the kit on requires removing its own tarima, esquinero and stretch rows first", async () => {
        const mockUpdate = jest.fn().mockResolvedValue(undefined)
        stubVariantFindOne({ existing: { id: 1, productId: 1, presentationId: 3, usesPalletKit: false, update: mockUpdate } })
        jest.mocked(ProductVariantPalletMaterial.count).mockResolvedValueOnce(2)
        await expect(productVariantService.updateProductVariant(1, { ...BASE_CREATE_INPUT, usesPalletKit: true })).rejects.toMatchObject({ statusCode: 422, key: "errors.product_variant_pallet_kit_conflict" })
        expect(mockUpdate).not.toHaveBeenCalled()
        jest.mocked(ProductVariantPalletMaterial.count).mockResolvedValueOnce(0)
        await productVariantService.updateProductVariant(1, { ...BASE_CREATE_INPUT, usesPalletKit: true })
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ usesPalletKit: true }))
    })
    it("turning it off never needs the check", async () => {
        const mockUpdate = jest.fn().mockResolvedValue(undefined)
        stubVariantFindOne({ existing: { id: 1, productId: 1, presentationId: 3, usesPalletKit: true, update: mockUpdate } })
        await productVariantService.updateProductVariant(1, { ...BASE_CREATE_INPUT, usesPalletKit: false })
        expect(ProductVariantPalletMaterial.count).not.toHaveBeenCalledWith(expect.anything())
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ usesPalletKit: false }))
    })
})

describe("productVariantService forma de surtido (PCT / desde bodega)", () => {
    const mockHasImported = productHasImportedRawMaterial as unknown as jest.Mock

    beforeEach(() => {
        mockVariantFindOne.mockReset()
        mockVariantCreate.mockReset().mockResolvedValue({ id: 10 })
        mockHasImported.mockReset().mockResolvedValue(false)
    })

    it("rechaza un SKU PCT (directo) cuando la receta tiene materia prima importada", async () => {
        stubVariantFindOne({})
        mockHasImported.mockResolvedValue(true)

        await expect(productVariantService.createProductVariant({ ...BASE_CREATE_INPUT, defaultFulfillmentRoute: "direct" }))
            .rejects.toMatchObject({ statusCode: 422, message: "errors.fulfillment_direct_with_imported" })
        expect(mockVariantCreate).not.toHaveBeenCalled()
    })

    it("acepta 'desde bodega' aunque la receta tenga PCI, sin consultar la receta", async () => {
        stubVariantFindOne({})
        mockHasImported.mockResolvedValue(true)

        await productVariantService.createProductVariant({ ...BASE_CREATE_INPUT, defaultFulfillmentRoute: "warehouse" })

        expect(mockHasImported).not.toHaveBeenCalled()
        expect(mockVariantCreate).toHaveBeenCalledWith(expect.objectContaining({ defaultFulfillmentRoute: "warehouse" }))
    })
})


describe("recorrido guiado: la forma de surtido sale del producto", () => {
    const mockProductFindOne = Product.findOne as unknown as jest.Mock
    afterEach(() => mockProductFindOne.mockReset().mockResolvedValue(null))

    it("un SKU nuevo toma la forma de surtido elegida al inicio, aunque el formulario mande otra", async () => {
        mockVariantFindOne.mockReset().mockResolvedValue(null)
        mockVariantCreate.mockReset().mockImplementation(input => Promise.resolve(input))
        mockProductFindOne.mockResolvedValue({ id: 1, supplyRoute: "warehouse" })
        await productVariantService.createProductVariant({ ...BASE_CREATE_INPUT, defaultFulfillmentRoute: "direct" } as never)
        expect(mockVariantCreate).toHaveBeenCalledWith(expect.objectContaining({ defaultFulfillmentRoute: "warehouse" }))
    })

    it("editar un SKU no puede separarlo de la forma de surtido del producto", async () => {
        const update = jest.fn().mockImplementation(input => Promise.resolve(input))
        mockVariantFindOne.mockReset().mockImplementation(({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve("isActive" in where ? { id: 9, productId: 1, presentationId: 3, defaultFulfillmentRoute: "direct", usesPalletKit: true, update } : null))
        mockProductFindOne.mockResolvedValue({ id: 1, supplyRoute: "direct" })
        await productVariantService.updateProductVariant(9, { ...BASE_CREATE_INPUT, defaultFulfillmentRoute: "warehouse" } as never)
        expect(update).toHaveBeenCalledWith(expect.objectContaining({ defaultFulfillmentRoute: "direct" }))
    })
})
