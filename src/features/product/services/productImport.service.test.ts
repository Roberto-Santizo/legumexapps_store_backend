import "reflect-metadata"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import request from "supertest"
import jwt from "jsonwebtoken"
import { readFile, writeFile, mkdtemp, unlink, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import productRouter from "../routes/product.routes"
import { loadWorkbookFromBuffer, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { prefixSpreadsheetNamespaces } from "../../../shared/test-utils/xlsxCompatibility.fixture"

jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("./product.service", () => ({ productService: {} }))

// Modelos mockeados, archivos .xlsx reales
// armados en memoria, y sequelize.transaction invocando el callback con una transacción falsa.
jest.mock("../../../database/connection", () => ({
    __esModule: true,
    default: { transaction: jest.fn((callback: (t: unknown) => unknown) => callback({ __fakeTransaction: true })) }
}))
jest.mock("../models/Product.model", () => ({ __esModule: true, default: { findAll: jest.fn(), create: jest.fn() } }))
jest.mock("../models/ProductTranslation.model", () => ({ __esModule: true, default: { create: jest.fn() } }))
jest.mock("../../category/models/SubCategory.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../category/models/Category.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../client/models/Client.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))

jest.mock("../../packaging/models/Packaging.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../packagingGroup/models/PackagingGroup.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../models/ProductVariantUnitMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), create: jest.fn() } }))
jest.mock("../models/ProductVariantIntermediateMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), create: jest.fn() } }))
jest.mock("../models/ProductVariantPalletMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), create: jest.fn() } }))
import Packaging from "../../packaging/models/Packaging.model"
import PackagingGroup from "../../packagingGroup/models/PackagingGroup.model"
import UnitMaterial from "../models/ProductVariantUnitMaterial.model"
import IntermediateMaterial from "../models/ProductVariantIntermediateMaterial.model"
import PalletMaterial from "../models/ProductVariantPalletMaterial.model"
import { FORMULA_COLUMNS, FORMULA_SHEET, PRODUCT_SHEET } from "../constants/productFormulaImport.constant"
jest.mock("../../rawMaterial/models/RawMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../rawMaterialTransformation/models/UnprocessedRawMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../models/ProductRawMaterial.model", () => ({ __esModule: true, default: { bulkCreate: jest.fn() } }))
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import UnprocessedRawMaterial from "../../rawMaterialTransformation/models/UnprocessedRawMaterial.model"
import ProductRawMaterial from "../models/ProductRawMaterial.model"
import sequelize from "../../../database/connection"
jest.mock("../models/ProductVariant.model", () => ({ __esModule: true, default: { findAll: jest.fn(), create: jest.fn() } }))
jest.mock("../../presentation/models/Presentation.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
import ProductVariant from "../models/ProductVariant.model"
import Presentation from "../../presentation/models/Presentation.model"
import { PRODUCT_IMPORT_COLUMNS } from "../constants/productImport.constant"
import Product from "../models/Product.model"
import ProductTranslation from "../models/ProductTranslation.model"
import SubCategory from "../../category/models/SubCategory.model"
import Category from "../../category/models/Category.model"
import Client from "../../client/models/Client.model"
import { productImportService } from "./productImport.service"
import { BulkImportError } from "../../../shared/errors/AppError"

const mockTransaction = sequelize.transaction as unknown as jest.Mock
const mockProductFindAll = Product.findAll as unknown as jest.Mock
const mockProductCreate = Product.create as unknown as jest.Mock
const mockTranslationCreate = ProductTranslation.create as unknown as jest.Mock
const mockSubCategoryFindAll = SubCategory.findAll as unknown as jest.Mock
const mockCategoryFindAll = Category.findAll as unknown as jest.Mock
const mockClientFindAll = Client.findAll as unknown as jest.Mock

type SheetRow = Record<string, string | number | undefined>

const HEADERS = Object.values(PRODUCT_IMPORT_COLUMNS).map(column => column.header)

async function buildWorkbookBuffer(rows: SheetRow[], headers: string[] = HEADERS): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("Productos")
    sheet.addRow(headers)
    for (const row of rows) {
        sheet.addRow(headers.map(header => row[header]))
    }
    const arrayBuffer = await workbook.xlsx.writeBuffer()
    return arrayBuffer as unknown as Buffer
}

const FRUTAS = { id: 1, displayName: "Frutas" }
const VEGETALES = { id: 2, displayName: "Vegetales" }
const JUGOS = { id: 10, displayName: "Jugos", categoryId: FRUTAS.id }
const CONGELADOS_FRUTAS = { id: 11, displayName: "Congelados", categoryId: FRUTAS.id }
const CONGELADOS_VEGETALES = { id: 12, displayName: "Congelados", categoryId: VEGETALES.id }
const WALMART = { id: 20, name: "Walmart" }

function baseRow(overrides: Partial<SheetRow> = {}): SheetRow {
    return {
        "SKU / Número de artículo": "JUGO-PINA",
        "Presentación": "Bolsa 500 g",
        "Cajas por palet": 40,
        "Unidades por caja": 12,
        "Categoría": "Frutas",
        "Subcategoría": "Jugos",
        "Cliente": "Walmart",
        "Nombre del producto": "Jugo de piña",
        ...overrides,
    }
}

async function expectRowIssues(buffer: Buffer, expected: object[]): Promise<void> {
    const error = await productImportService.bulkImportProducts(buffer).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BulkImportError)
    expect((error as BulkImportError).rowIssues).toEqual(expect.arrayContaining(expected.map(issue => expect.objectContaining(issue))))
    expect(mockTransaction).not.toHaveBeenCalled()
    expect(mockProductCreate).not.toHaveBeenCalled()
}

describe("productImportService.bulkImportProducts", () => {
    let nextProductId = 100

    beforeEach(() => {
        (ProductVariant.findAll as jest.Mock).mockReset().mockResolvedValue([])
        ;(ProductVariant.create as jest.Mock).mockReset().mockImplementation(async data => ({ id: 200, ...data }))
        ;(Presentation.findAll as jest.Mock).mockReset().mockResolvedValue([{ id: 30, displayLabel: "Bolsa 500 g" }, { id: 31, displayLabel: "Bolsa 2 kg" }])
        nextProductId = 100
        mockTransaction.mockClear()
        mockProductFindAll.mockReset().mockResolvedValue([])
        mockProductCreate.mockReset().mockImplementation((data: object) => Promise.resolve({ id: nextProductId++, ...data }))
        mockTranslationCreate.mockReset().mockResolvedValue({})
        mockSubCategoryFindAll.mockReset().mockResolvedValue([JUGOS, CONGELADOS_FRUTAS, CONGELADOS_VEGETALES])
        mockCategoryFindAll.mockReset().mockResolvedValue([FRUTAS, VEGETALES])
        mockClientFindAll.mockReset().mockResolvedValue([WALMART])
    })

    it("crea un producto sin imagen dentro de UNA transacción, con su traducción al inglés", async () => {
        const buffer = await buildWorkbookBuffer([
            baseRow({ "Nombre del producto (inglés)": "Pineapple juice", "Costo adicional por unidad": 0.05 }),
        ])

        const result = await productImportService.bulkImportProducts(buffer)

        expect(result).toEqual({ products: 1, variants: 1 })
        expect(mockTransaction).toHaveBeenCalledTimes(1)
        expect(mockProductCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                subCategoryId: JUGOS.id,
                clientId: WALMART.id,
                displayName: "Jugo de piña",
                isOrganic: false,
                additionalCostPerUnit: 0.05,
                urlSlug: "jugo-de-pina",
                imageUrl: null,
            }),
            { transaction: { __fakeTransaction: true } }
        )
        expect(mockProductCreate.mock.calls[0][0]).not.toHaveProperty("isCustomizable")
        expect(mockTranslationCreate).toHaveBeenCalledWith(
            { productId: 100, language: "en", displayName: "Pineapple juice" },
            { transaction: { __fakeTransaction: true } }
        )
    })

    it("Sin columna Orgánico = No, y sin nombre en inglés no crea traducción", async () => {
        const buffer = await buildWorkbookBuffer([baseRow()])

        await productImportService.bulkImportProducts(buffer)

        expect(mockProductCreate).toHaveBeenCalledWith(expect.objectContaining({ isOrganic: false }), expect.anything())
        expect(mockTranslationCreate).not.toHaveBeenCalled()
    })

    it.each(["Sí", "No", "", "tal vez"])("ignora Orgánico=%s en plantillas anteriores y crea false", async value => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Orgánico": value })], [...HEADERS, "Orgánico"])
        await productImportService.bulkImportProducts(buffer)
        expect(mockProductCreate).toHaveBeenCalledWith(expect.objectContaining({ isOrganic: false }), expect.anything())
    })

    it("rechaza fórmulas incluso en la columna Orgánico ignorada de una plantilla antigua", async () => {
        const workbook = new ExcelJS.Workbook()
        const sheet = workbook.addWorksheet("Productos")
        const headers = [...HEADERS, "Orgánico"]
        sheet.addRow(headers)
        const row = baseRow()
        sheet.addRow(headers.map(header => row[header]))
        sheet.getCell(2, headers.length).value = { formula: "1=1", result: true }
        const buffer = await writeWorkbookToBuffer(workbook)
        await expectRowIssues(buffer, [{ row: 2, field: "row", key: "errors.packaging_association_import.formula" }])
    })

    it("todos los productos nuevos reciben false sin columna Orgánico", async () => {
        const buffer = await buildWorkbookBuffer([baseRow(), baseRow({
            "SKU / Número de artículo": "SECOND", "Grupo de producto": "G-2", "Nombre del producto": "Otro producto",
        })])
        await productImportService.bulkImportProducts(buffer)
        expect(mockProductCreate).toHaveBeenCalledTimes(2)
        for (const [input] of mockProductCreate.mock.calls) expect(input.isOrganic).toBe(false)
    })

    it.each([true, false])("rechaza SKU existente con isOrganic=%s antes de cualquier escritura", async isOrganic => {
        const existing = { id: 5, isOrganic }
        mockProductFindAll.mockResolvedValue([{ ...existing, urlSlug: "jugo-de-pina" }])
        ;(ProductVariant.findAll as jest.Mock).mockResolvedValue([{ skuCode: "JUGO-PINA" }])
        const buffer = await buildWorkbookBuffer([baseRow({ "Orgánico": "No" })], [...HEADERS, "Orgánico"])
        await expectRowIssues(buffer, [{ field: "skuCode", key: "errors.product_variant_skucode_already_exists" }])
    })

    it("rechaza una Subcategoría inexistente", async () => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Subcategoría": "Snacks" })])

        await expectRowIssues(buffer, [{ row: 2, field: "subCategory", key: "errors.bulk_import_subcategory_not_found_in_category" }])
    })

    it("rechaza una Subcategoría ambigua (mismo nombre en dos Categorías) si no se indica Categoría", async () => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Subcategoría": "Congelados", "Categoría": "" })])

        await expectRowIssues(buffer, [{ row: 2, field: "category", key: "errors.bulk_import_category_required" }])
    })

    it("la columna Categoría desambigua la Subcategoría (sin importar mayúsculas/acentos)", async () => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Subcategoría": "congelados", "Categoría": "VEGETALES" })])

        await productImportService.bulkImportProducts(buffer)

        expect(mockProductCreate).toHaveBeenCalledWith(expect.objectContaining({ subCategoryId: CONGELADOS_VEGETALES.id }), expect.anything())
    })

    it("rechaza una Subcategoría que no existe dentro de la Categoría indicada", async () => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Subcategoría": "Jugos", "Categoría": "Vegetales" })])

        await expectRowIssues(buffer, [{ row: 2, field: "subCategory", key: "errors.bulk_import_subcategory_not_found_in_category" }])
    })

    it("rechaza una Categoría inexistente o ambigua", async () => {
        mockCategoryFindAll.mockResolvedValue([FRUTAS, VEGETALES, { id: 3, displayName: "Vegetales" }])
        const buffer = await buildWorkbookBuffer([
            baseRow({ "SKU / Número de artículo": "A", "Categoría": "Lácteos" }),
            baseRow({ "SKU / Número de artículo": "B", "Categoría": "Vegetales" }),
        ])

        await expectRowIssues(buffer, [
            { row: 2, field: "category", key: "errors.bulk_import_category_not_found" },
            { row: 3, field: "category", key: "errors.bulk_import_category_ambiguous" },
        ])
    })

    it("rechaza un Cliente inexistente", async () => {
        const buffer = await buildWorkbookBuffer([baseRow({ "Cliente": "Costco" })])

        await expectRowIssues(buffer, [{ row: 2, field: "client", key: "errors.bulk_import_client_not_found" }])
    })

    it("rechaza un Cliente ambiguo (dos clientes activos con el mismo nombre)", async () => {
        mockClientFindAll.mockResolvedValue([WALMART, { id: 21, name: "walmart " }])
        const buffer = await buildWorkbookBuffer([baseRow()])

        await expectRowIssues(buffer, [{ row: 2, field: "client", key: "errors.bulk_import_client_ambiguous" }])
    })

    it("solo busca Subcategorías, Categorías y Clientes activos", async () => {
        const buffer = await buildWorkbookBuffer([baseRow()])

        await productImportService.bulkImportProducts(buffer)

        expect(mockSubCategoryFindAll).toHaveBeenCalledWith({ where: { isActive: true } })
        expect(mockCategoryFindAll).toHaveBeenCalledWith({ where: { isActive: true } })
        expect(mockClientFindAll).toHaveBeenCalledWith({ where: { isActive: true } })
    })

    it("rechaza un código que ya existe en el catálogo (sin importar mayúsculas)", async () => {
        (ProductVariant.findAll as jest.Mock).mockResolvedValue([{ skuCode: "jugo-pina", isActive: false }])
        const buffer = await buildWorkbookBuffer([baseRow()])

        await expectRowIssues(buffer, [{ row: 2, field: "skuCode", key: "errors.product_variant_skucode_already_exists" }])
    })

    it("rechaza un código repetido dentro del mismo archivo", async () => {
        const buffer = await buildWorkbookBuffer([
            baseRow({ "SKU / Número de artículo": "JUGO-PINA" }),
            baseRow({ "SKU / Número de artículo": "jugo-pina" }),
        ])

        await expectRowIssues(buffer, [
            { row: 3, field: "skuCode", key: "errors.bulk_import_duplicate_code_in_file", params: { code: "jugo-pina", firstRow: 2 } },
        ])
    })

    it("valida con createProductSchema: nombre vacío y costo adicional negativo son errores de fila", async () => {
        const buffer = await buildWorkbookBuffer([
            baseRow({ "SKU / Número de artículo": "A", "Nombre del producto": undefined }),
            baseRow({ "SKU / Número de artículo": "B", "Costo adicional por unidad": -1 }),
        ])

        await expectRowIssues(buffer, [
            { row: 2, field: "displayName" },
            { row: 3, field: "additionalCostPerUnit" },
        ])
    })

    it("dos productos con el mismo nombre (y uno ya en la BD) reciben slugs distintos", async () => {
        mockProductFindAll.mockResolvedValue([{ codigo: "OTRO", urlSlug: "jugo-de-pina" }])
        const buffer = await buildWorkbookBuffer([
            baseRow({ "SKU / Número de artículo": "A" }),
            baseRow({ "SKU / Número de artículo": "B" }),
        ])

        await productImportService.bulkImportProducts(buffer)

        const slugs = mockProductCreate.mock.calls.map(([data]) => (data as { urlSlug: string }).urlSlug)
        expect(slugs).toEqual(["jugo-de-pina-2", "jugo-de-pina-3"])
    })

    it("todo-o-nada: una fila mala junto a una buena no crea ningún producto, y reporta todos los errores", async () => {
        const buffer = await buildWorkbookBuffer([
            baseRow({ "SKU / Número de artículo": "BUENO" }),
            baseRow({ "SKU / Número de artículo": "MALO", "Cliente": "Costco", "Subcategoría": "Snacks" }),
        ])

        await expectRowIssues(buffer, [
            { row: 3, field: "client", key: "errors.bulk_import_client_not_found" },
            { row: 3, field: "subCategory", key: "errors.bulk_import_subcategory_not_found_in_category" },
        ])
    })

    it("un producto = un SKU: cada fila crea su propio producto, aunque compartan nombre", async () => {
        const result = await productImportService.bulkImportProducts(await buildWorkbookBuffer([
            baseRow(), baseRow({ "SKU / Número de artículo": "SECOND", "Presentación": "Bolsa 2 kg", "Unidades por empaque intermedio": 6 }),
        ]))
        expect(result).toEqual({ products: 2, variants: 2 })
        expect(mockProductCreate).toHaveBeenCalledTimes(2)
        expect(ProductVariant.create).toHaveBeenCalledTimes(2)
        expect(ProductVariant.create).toHaveBeenLastCalledWith(expect.objectContaining({ productId: 101, skuCode: "SECOND", unitsPerIntermediatePackage: 6 }), expect.anything())
        expect(mockProductCreate.mock.calls.map(([data]) => data.urlSlug)).toEqual(["jugo-de-pina", "jugo-de-pina-2"])
    })

    it("la columna Grupo de producto ya no existe: la plantilla no la trae y se ignora si llega", async () => {
        expect(HEADERS).not.toContain("Grupo de producto")
        const buffer = await buildWorkbookBuffer([{ ...baseRow(), "Grupo de producto": "G-1" }], ["Grupo de producto", ...HEADERS])
        expect(await productImportService.bulkImportProducts(buffer)).toEqual({ products: 1, variants: 1 })
    })

    it("rechaza conteos inválidos sin escribir", async () => {
        await expectRowIssues(await buildWorkbookBuffer([baseRow({ "Cajas por palet": 0 })]), [{ field: "boxesPerPallet" }])
    })

    it("rechaza presentación inexistente o ambigua", async () => {
        (Presentation.findAll as jest.Mock).mockResolvedValue([{ id: 30, displayLabel: "Duplicada" }, { id: 31, displayLabel: "Duplicada" }])
        await expectRowIssues(await buildWorkbookBuffer([baseRow({ "Presentación": "Duplicada" })]), [{ key: "errors.bulk_import_presentation_ambiguous" }])
        await expectRowIssues(await buildWorkbookBuffer([baseRow({ "Presentación": "Nada" })]), [{ key: "errors.bulk_import_presentation_not_found" }])
    })

    it("propaga un fallo de escritura desde la única transacción", async () => {
        (ProductVariant.create as jest.Mock).mockRejectedValueOnce(new Error("write failed"))
        await expect(productImportService.bulkImportProducts(await buildWorkbookBuffer([baseRow()]))).rejects.toThrow("write failed")
        expect(mockTransaction).toHaveBeenCalledTimes(1)
        expect(ProductVariant.create).toHaveBeenCalledWith(expect.anything(), { transaction: { __fakeTransaction: true } })
    })

    it("rechaza un archivo sin las columnas obligatorias", async () => {
        const buffer = await buildWorkbookBuffer([{ "SKU / Número de artículo": "A" }], ["SKU / Número de artículo"])

        await expect(productImportService.bulkImportProducts(buffer)).rejects.toMatchObject({
            key: "errors.bulk_import_missing_columns",
        })
    })

    it("rechaza una plantilla anterior sin la columna Categoría", async () => {
        const headers = HEADERS.filter(header => header !== "Categoría")
        await expect(productImportService.bulkImportProducts(await buildWorkbookBuffer([baseRow()], headers)))
            .rejects.toMatchObject({ key: "errors.bulk_import_missing_columns", params: { columns: "Categoría" } })
        expect(mockProductCreate).not.toHaveBeenCalled()
    })

    it("acepta un archivo sin las columnas opcionales (inglés, Orgánico, Costo adicional)", async () => {
        const headers = ["SKU / Número de artículo", "Presentación", "Cajas por palet", "Unidades por caja", "Categoría", "Subcategoría", "Cliente", "Nombre del producto"]
        const buffer = await buildWorkbookBuffer([baseRow()], headers)

        const result = await productImportService.bulkImportProducts(buffer)

        expect(result).toEqual({ products: 1, variants: 1 })
    })

    // "Unidades por caja" sirve para bolsas y botellas; los archivos con el encabezado anterior siguen entrando.
    it("acepta el encabezado anterior Bolsas por caja", async () => {
        expect(PRODUCT_IMPORT_COLUMNS.bagsPerBox.header).toBe("Unidades por caja")
        const headers = HEADERS.map(header => header === "Unidades por caja" ? "Bolsas por caja" : header)
        const { "Unidades por caja": units, ...row } = baseRow()
        const buffer = await buildWorkbookBuffer([{ ...row, "Bolsas por caja": units } as SheetRow], headers)

        expect(await productImportService.bulkImportProducts(buffer)).toEqual({ products: 1, variants: 1 })
        expect(ProductVariant.create).toHaveBeenCalledWith(expect.objectContaining({ bagsPerBox: 12 }), expect.anything())
    })
})

describe("productImportService.buildProductImportTemplate", () => {
    // HTTP, disk I/O and repeated XLSX/ZIP processing need extra time on slower test runners.
    it("downloads the real template and reuploads identical bytes through the real preview endpoint", async () => {
        (PackagingGroup.findAll as jest.Mock).mockResolvedValue([{ displayName: "Opciones reales" }])
        const app = buildTestApp("/api/products", productRouter)
        const token = jwt.sign({ sub: 1, type: "staff", permissions: ["products:create"] }, "test-secret")
        const download = await request(app).get("/api/products/bulk-import/template").set("Authorization", `Bearer ${token}`)
            .buffer(true).parse((response, callback) => {
                const chunks: Buffer[] = []
                response.on("data", chunk => chunks.push(Buffer.from(chunk)))
                response.on("end", () => callback(null, Buffer.concat(chunks)))
                response.on("error", callback)
            })
        expect(download.status).toBe(200)
        expect(Buffer.isBuffer(download.body)).toBe(true)
        const directory = await mkdtemp(join(tmpdir(), "legumex-xlsx-"))
        const path = join(directory, "downloaded.xlsx")
        try {
            await writeFile(path, download.body)
            const buffer = await readFile(path)
            const workbook = await loadWorkbookFromBuffer(buffer)
            expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([PRODUCT_SHEET, FORMULA_SHEET, "INSTRUCCIONES", "CATALOGOS"])
            const original = productImportService.previewProductImport
            const received = jest.spyOn(productImportService, "previewProductImport").mockImplementation(async uploaded => {
                expect(Buffer.isBuffer(uploaded)).toBe(true)
                expect(uploaded.equals(buffer)).toBe(true)
                return original(uploaded)
            })
            try {
                const response = await request(app).post("/api/products/bulk-import/preview")
                    .set("Authorization", `Bearer ${token}`)
                    .attach("file", buffer, { filename: "downloaded.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
                expect(received).toHaveBeenCalledTimes(1)
                expect(response.status).toBe(422)
                expect(response.body.message).not.toMatch(/sheets|TypeError|internal/i)
                const zip = await JSZip.loadAsync(buffer)
                for (const entry of ["[Content_Types].xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml"]) {
                    expect(await zip.file(entry)?.async("string")).toMatch(/^<\?xml/)
                }
                zip.file("xl/workbook.xml", "")
                const corrupt = await zip.generateAsync({ type: "nodebuffer" })
                received.mockImplementation(original)
                const logged = jest.spyOn(console, "error").mockImplementation(() => undefined)
                try {
                    const failed = await request(app).post("/api/products/bulk-import/preview")
                        .set("Authorization", `Bearer ${token}`)
                        .attach("file", corrupt, { filename: "corrupt.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
                    expect(failed.status).toBe(422)
                    expect(failed.body.message).toContain(".xlsx")
                    expect(JSON.stringify(failed.body)).not.toMatch(/TypeError|sheets|stack|XLSX.load/)
                    expect(logged).not.toHaveBeenCalled()
                } finally { logged.mockRestore() }
            } finally { received.mockRestore() }
        } finally {
            await unlink(path)
            await rmdir(directory)
        }
    }, 15_000)
    it("la plantilla descargable trae los encabezados que el importador reconoce", async () => {
        (PackagingGroup.findAll as jest.Mock).mockResolvedValue([{ displayName: "Opciones reales" }])
        const buffer = await productImportService.buildProductImportTemplate()
        const workbook = new ExcelJS.Workbook()
        await workbook.xlsx.load(buffer as any)
        const headerRow = workbook.worksheets[0].getRow(1).values as unknown[]

        expect(headerRow.filter(Boolean)).toEqual(HEADERS.map(header => header.toUpperCase()))
        expect(headerRow.filter(Boolean)).not.toContain("ORGÁNICO")
        expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([PRODUCT_SHEET, FORMULA_SHEET, "INSTRUCCIONES", "CATALOGOS"])
        expect(workbook.getWorksheet("CATALOGOS")!.state).toBe("hidden")
        const products = workbook.worksheets[0]
        expect(products.getColumn("F").values[1]).toBe("CATEGORÍA")
        expect(products.getCell("F2").dataValidation.formulae).toEqual(["ProductCategories"])
        expect(products.getCell("G2").dataValidation.formulae?.[0]).toContain("VLOOKUP($F2")
        expect(workbook.definedNames.getRanges("ProductSubCategories_1").ranges).toHaveLength(1)
        const materials = workbook.worksheets[1]
        expect(materials.getRow(1).values).toEqual([undefined, "SKU", "CÓDIGO", "DESCRIPCIÓN", "CANTIDAD POR CAJA", "GRUPO DE OPCIONES", "PREDETERMINADO"])
        expect(materials.getCell("E2").dataValidation.formulae).toEqual(["InitialPackagingGroups"])
        expect(materials.getCell("F2").dataValidation.formulae).toEqual(['"SI,NO"'])
        expect(materials.views[0]).toMatchObject({ state: "frozen", ySplit: 1 })
        expect(materials.autoFilter).toBeDefined()
        expect(workbook.worksheets[2].getColumn(1).values).toContain("Opciones reales")
    })
})


type FormulaRow = Partial<Record<keyof typeof FORMULA_COLUMNS, ExcelJS.CellValue>>
// PTC1240170: 6 bolsas de 3 lb (1360.77711 g) = caja de 18 lb, 10 cajas por palet.
const formulaProduct = (overrides: Partial<SheetRow> = {}): SheetRow => baseRow({ "SKU / Número de artículo": "PTC1240170", "Presentación": "Bolsa 3 lb",
    "Cajas por palet": 10, "Unidades por caja": 6, "Nombre del producto": "Mezcla tropical", ...overrides })
async function formulaExcel(lines: FormulaRow[], products: SheetRow[] = [formulaProduct()]) {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(PRODUCT_SHEET)
    sheet.addRow(HEADERS)
    products.forEach(row => sheet.addRow(HEADERS.map(header => row[header])))
    const formula = workbook.addWorksheet(FORMULA_SHEET)
    const keys = Object.keys(FORMULA_COLUMNS) as (keyof typeof FORMULA_COLUMNS)[]
    formula.addRow(keys.map(key => FORMULA_COLUMNS[key].header))
    lines.forEach(row => formula.addRow(keys.map(key => row[key] ?? null)))
    return await workbook.xlsx.writeBuffer() as unknown as Buffer
}
const line = (code: string, quantity: ExcelJS.CellValue, overrides: FormulaRow = {}): FormulaRow => ({ skuCode: "PTC1240170", code, quantity, ...overrides })
const realFormula = () => [line("PCI-MAN", 1.44, { description: "MANGO CHUNKS" }), line("PCS-PIN", 16.56), line("ME-BAG", 6), line("ME-BOX", 1), line("ME-LBL", 2), line("ME-TAR", 1)]

describe("hoja Fórmula: la fórmula del sistema de Legumex por caja", () => {
    let packagings: Record<string, unknown>[]
    let rawMaterials: Record<string, unknown>[]
    let groups: Record<string, unknown>[]
    const transaction = { LOCK: { UPDATE: "UPDATE" }, staged: [] as unknown[], commit: jest.fn(), rollback: jest.fn() }
    beforeEach(() => {
        jest.resetAllMocks()
        transaction.staged = []
        packagings = [
            { id: 1, code: "ME-BAG", displayName: "Bolsa 3 lb", packagingRole: "unit", materialType: "INDIVIDUAL", unitCost: 0.1 },
            { id: 2, code: "ME-BAG2", displayName: "Bolsa alterna", packagingRole: "unit", materialType: "INDIVIDUAL", unitCost: 0.2 },
            { id: 3, code: "ME-BOX", displayName: "Caja 6 x 3 lb", packagingRole: "pallet", materialType: "CAJA", defaultQuantityBasis: "per_box", defaultQuantityValue: 1, unitCost: 1 },
            { id: 4, code: "ME-LBL", displayName: "Etiqueta", packagingRole: "pallet", materialType: "OTRO", defaultQuantityBasis: "per_box", defaultQuantityValue: 2, unitCost: 0.01 },
            { id: 5, code: "ME-TAR", displayName: "Tarima", packagingRole: "pallet", materialType: "TARIMA", unitCost: 5 },
        ].map(packaging => ({ ...packaging, classification: "specific", isActive: true }))
        rawMaterials = [
            { id: 50, code: "PCS-PIN", displayName: "PIÑA CHUNKS", isActive: true },
            { id: 51, code: "PCI-MAN", displayName: "MANGO CHUNKS", isActive: true },
        ]
        groups = [{ id: 10, nameKey: "bolsas", displayName: "Bolsas", isActive: true }]
        ;(Packaging.findAll as jest.Mock).mockImplementation(async () => packagings)
        ;(RawMaterial.findAll as jest.Mock).mockImplementation(async () => rawMaterials)
        ;(UnprocessedRawMaterial.findAll as jest.Mock).mockResolvedValue([{ id: 7, code: "MP10101" }])
        ;(PackagingGroup.findAll as jest.Mock).mockImplementation(async () => groups)
        ;(Product.findAll as jest.Mock).mockResolvedValue([])
        ;(ProductVariant.findAll as jest.Mock).mockResolvedValue([])
        ;(Presentation.findAll as jest.Mock).mockResolvedValue([{ id: 30, displayLabel: "Bolsa 3 lb", netWeightGrams: "1360.77711" }, { id: 31, displayLabel: "Bolsa 500 g", netWeightGrams: "500" }])
        ;(SubCategory.findAll as jest.Mock).mockResolvedValue([JUGOS])
        ;(Category.findAll as jest.Mock).mockResolvedValue([FRUTAS])
        ;(Client.findAll as jest.Mock).mockResolvedValue([WALMART])
        let id = 100
        for (const model of [Product, ProductVariant, ProductTranslation, UnitMaterial, IntermediateMaterial, PalletMaterial]) {
            (model.create as jest.Mock).mockImplementation(async (data, options) => {
                expect(options.transaction).toBe(transaction)
                transaction.staged.push(data)
                return { ...data, id: id++ }
            })
        }
        ;(ProductRawMaterial.bulkCreate as jest.Mock).mockImplementation(async (rows, options) => {
            expect(options.transaction).toBe(transaction)
            transaction.staged.push(...rows)
            return rows
        })
        mockTransaction.mockImplementation(async (options, callback) => {
            const run = typeof options === "function" ? options : callback
            try { const result = await run(transaction); transaction.commit(); return result }
            catch (error) { transaction.staged = []; transaction.rollback(); throw error }
        })
    })
    const noWrites = () => {
        for (const model of [Product, ProductTranslation, ProductVariant, UnitMaterial, IntermediateMaterial, PalletMaterial]) expect(model.create).not.toHaveBeenCalled()
        expect(ProductRawMaterial.bulkCreate).not.toHaveBeenCalled()
    }
    async function formulaIssue(lines: FormulaRow[], key: string, params?: Record<string, unknown>, products?: SheetRow[]) {
        const buffer = await formulaExcel(lines, products)
        const preview = await productImportService.previewProductImport(buffer)
        expect(preview.issues).toEqual(expect.arrayContaining([expect.objectContaining({ sheet: FORMULA_SHEET, key, ...(params ? { params: expect.objectContaining(params) } : {}) })]))
        await expect(productImportService.bulkImportProducts(buffer)).rejects.toBeInstanceOf(BulkImportError)
        noWrites()
    }

    it("carga una fórmula real: receta en libras por caja, bolsa por unidad, caja, etiqueta y omite la tarima del kit", async () => {
        const buffer = await formulaExcel(realFormula())
        const preview = await productImportService.previewProductImport(buffer)
        expect(preview.issues).toEqual([])
        expect(preview.summary).toEqual({ products: 1, variants: 1, recipes: 2, unit: 1, intermediate: 0, pallet: 2, errors: 0, warnings: 1 })
        expect(preview.recipes).toEqual([
            expect.objectContaining({ row: 2, code: "PCI-MAN", poundsPerBox: 1.44, percentage: 8 }),
            expect.objectContaining({ row: 3, code: "PCS-PIN", poundsPerBox: 16.56, percentage: 92 }),
        ])
        expect(preview.materials.map(row => [row.packagingCode, row.quantityBasis, row.quantity, row.quantityPerPallet])).toEqual([
            ["ME-BAG", "per_unit", 1, null], ["ME-BOX", "per_box", 1, 10], ["ME-LBL", "per_box", 2, 20],
        ])
        expect(preview.warnings).toEqual([expect.objectContaining({ sheet: FORMULA_SHEET, row: 7, key: "errors.product_formula_import.pallet_kit_skipped" })])
        noWrites()

        await productImportService.confirmProductImport(buffer, preview.previewHash)
        expect(Product.create).toHaveBeenCalledTimes(1)
        expect(ProductRawMaterial.bulkCreate).toHaveBeenCalledWith([
            { productId: 100, rawMaterialId: 51, poundsPerBox: 1.44, percentage: null, displayOrder: 0, isActive: true },
            { productId: 100, rawMaterialId: 50, poundsPerBox: 16.56, percentage: null, displayOrder: 1, isActive: true },
        ], { transaction })
        expect(UnitMaterial.create).toHaveBeenCalledWith(expect.objectContaining({ packagingId: 1, quantityPerUnit: 1 }), { transaction })
        expect(PalletMaterial.create).toHaveBeenCalledWith(expect.objectContaining({ packagingId: 4, quantityBasis: "per_box", quantityValue: 2 }), { transaction })
        expect(PalletMaterial.create).toHaveBeenCalledTimes(2)
        expect(transaction.commit).toHaveBeenCalledTimes(1)
    })

    it("acepta materias primas orgánicas y no orgánicas mezcladas y el código sin importar mayúsculas", async () => {
        const preview = await productImportService.previewProductImport(await formulaExcel([line("pci-man", 9), line("PCS-PIN", 9), line("me-bag", 6)]))
        expect(preview.issues).toEqual([])
        expect(preview.recipes.map(row => row.percentage)).toEqual([50, 50])
    })

    it("bolsas alternativas con grupo de opciones y un solo predeterminado", async () => {
        const preview = await productImportService.previewProductImport(await formulaExcel([line("PCS-PIN", 18),
            line("ME-BAG", 6, { group: "Bolsas", isDefault: "SI" }), line("ME-BAG2", 6, { group: "Bolsas", isDefault: "NO" })]))
        expect(preview.issues).toEqual([])
        expect(preview.materials.map(row => [row.group, row.isDefault])).toEqual([["Bolsas", true], ["Bolsas", false]])
    })

    it("la receta debe sumar el peso de la caja y el error lo dice en libras", async () => {
        await formulaIssue([line("PCI-MAN", 1.5), line("PCS-PIN", 16)], "errors.product_formula_import.pounds_not_box_weight", { sku: "PTC1240170", totalPounds: 17.5, boxPounds: 18 })
    })

    it("una fórmula sin materia prima se rechaza", async () => {
        await formulaIssue([line("ME-BAG", 6)], "errors.product_formula_import.no_raw_materials")
    })

    it.each([
        [[line("CF-ENERGIA", 503), line("PCS-PIN", 18)], "unknown_code"],
        [[line("MP10101", 40)], "source_code"],
        [[line("PCS-PIN", 18), line("ME-BAG", 4)], "unit_quantity"],
        [[line("PCS-PIN", 18), line("ME-BOX", 2)], "box_quantity"],
        [[line("PCS-PIN", 18, { group: "Bolsas", isDefault: "SI" })], "raw_material_group"],
        [[line("PCS-PIN", 18, { skuCode: "OTRO-SKU" })], "unknown_sku"],
        [[line("PCS-PIN", 9), line("pcs-pin", 9)], "duplicate_code"],
        [[line("PCS-PIN", 0)], "quantity_positive"],
        [[line("PCS-PIN", null)], "quantity_required"],
        [[line("PCS-PIN", 18, { isDefault: "TAL VEZ" })], "boolean"],
    ])("rechaza la línea inválida %# antes de crear productos", async (lines, key) => {
        await formulaIssue(lines, `errors.product_formula_import.${key}`)
    })

    it("rechaza una materia prima inactiva", async () => {
        rawMaterials[0].isActive = false
        await formulaIssue([line("PCS-PIN", 18)], "errors.product_formula_import.inactive_raw_material")
    })

    it("un empaque mal configurado sigue las reglas de la carga de empaques (fila de la hoja Fórmula)", async () => {
        packagings[0].classification = "generic"
        await formulaIssue([line("PCS-PIN", 18), line("ME-BAG", 6)], "errors.packaging_association_import.specific_packaging_required")
    })

    it("etiqueta con otra cantidad que el catálogo: manda la fórmula y se avisa", async () => {
        const buffer = await formulaExcel([line("PCS-PIN", 18), line("ME-LBL", 3)])
        const preview = await productImportService.previewProductImport(buffer)
        expect(preview.issues).toEqual([])
        expect(preview.materials[0]).toMatchObject({ quantityBasis: "per_box", quantity: 3 })
        expect(preview.warnings).toEqual([expect.objectContaining({ key: "errors.product_formula_import.catalog_difference", params: expect.objectContaining({ code: "ME-LBL", catalog: 2 }) })])
    })

    it("un SKU sin fórmula se crea igual y queda avisado", async () => {
        const preview = await productImportService.previewProductImport(await formulaExcel([line("PCS-PIN", 18)],
            [formulaProduct(), formulaProduct({ "SKU / Número de artículo": "PTC-SIN", "Presentación": "Bolsa 500 g" })]))
        expect(preview.issues).toEqual([])
        expect(preview.warnings).toEqual([expect.objectContaining({ sheet: PRODUCT_SHEET, row: 3, key: "errors.product_formula_import.formula_missing" })])
    })

    it("un SKU con error en Productos no repite errores en su fórmula", async () => {
        const preview = await productImportService.previewProductImport(await formulaExcel([line("PCS-PIN", 18)], [formulaProduct({ "Cliente": "Faltante" })]))
        expect(preview.issues).toEqual([expect.objectContaining({ sheet: PRODUCT_SHEET, key: "errors.bulk_import_client_not_found" })])
    })

    it("la hoja Fórmula exige SKU, Código y Cantidad por caja", async () => {
        const workbook = await loadWorkbookFromBuffer(await formulaExcel([]))
        workbook.getWorksheet(FORMULA_SHEET)!.getCell("D1").value = "Otra"
        await expect(productImportService.previewProductImport(await writeWorkbookToBuffer(workbook)))
            .rejects.toMatchObject({ key: "errors.bulk_import_missing_columns", params: { columns: "Cantidad por caja" } })
    })

    it("propaga un fallo tardío y revierte productos, receta y empaques", async () => {
        (PalletMaterial.create as jest.Mock).mockRejectedValueOnce(new Error("fallo de material"))
        const buffer = await formulaExcel(realFormula())
        const preview = await productImportService.previewProductImport(buffer)
        await expect(productImportService.confirmProductImport(buffer, preview.previewHash)).rejects.toThrow("fallo de material")
        expect(transaction.rollback).toHaveBeenCalledTimes(1)
        expect(transaction.staged).toEqual([])
    })

    it("exige nueva vista previa si cambia el catálogo", async () => {
        const buffer = await formulaExcel(realFormula())
        const preview = await productImportService.previewProductImport(buffer)
        packagings[0].unitCost = 100
        await expect(productImportService.confirmProductImport(buffer, preview.previewHash)).rejects.toMatchObject({ statusCode: 409 })
        noWrites()
    })

    // Real template generation plus HTTP upload and XLSX parsing exceed the default timeout under coverage.
    it.each([false, true])("llena la plantilla real y la previsualiza por HTTP (fallback=%s)", async fallback => {
        const workbook = await loadWorkbookFromBuffer(await productImportService.buildProductImportTemplate())
        const products = workbook.getWorksheet(PRODUCT_SHEET)!
        products.getRow(2).values = Object.values(PRODUCT_IMPORT_COLUMNS).map(column => formulaProduct()[column.header] ?? null)
        const formula = workbook.getWorksheet(FORMULA_SHEET)!
        realFormula().forEach((row, index) => { formula.getRow(index + 2).values = (Object.keys(FORMULA_COLUMNS) as (keyof typeof FORMULA_COLUMNS)[]).map(key => row[key] ?? null) })
        const saved = await writeWorkbookToBuffer(workbook)
        const buffer = fallback ? await prefixSpreadsheetNamespaces(saved) : saved
        const app = buildTestApp("/api/products", productRouter)
        const token = jwt.sign({ sub: 1, type: "staff", permissions: ["products:create"] }, "test-secret")
        const response = await request(app).post("/api/products/bulk-import/preview")
            .set("Authorization", `Bearer ${token}`)
            .attach("file", buffer, { filename: "filled.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
        expect(response.status).toBe(200)
        expect(response.body.data.summary).toMatchObject({ products: 1, variants: 1, recipes: 2, pallet: 2, errors: 0 })
        expect(response.body.data.warnings).toHaveLength(1)
        noWrites()
    }, 15_000)

    it("fallback mantiene visibles las fórmulas de Excel en ambas hojas", async () => {
        const workbook = await loadWorkbookFromBuffer(await formulaExcel([line("PCS-PIN", 18)]))
        workbook.getWorksheet(PRODUCT_SHEET)!.getCell("C2").value = { formula: "5+5", result: 10 }
        workbook.getWorksheet(FORMULA_SHEET)!.getCell("D2").value = { formula: "9+9", result: 18 }
        const preview = await productImportService.previewProductImport(await prefixSpreadsheetNamespaces(await writeWorkbookToBuffer(workbook)))
        expect(preview.issues).toEqual(expect.arrayContaining([
            expect.objectContaining({ sheet: PRODUCT_SHEET, key: "errors.packaging_association_import.formula" }),
        ]))
        noWrites()
    })

    it("fallback llega a la validación de encabezados en lugar de 'Excel ilegible'", async () => {
        const buffer = await prefixSpreadsheetNamespaces(await buildWorkbookBuffer([{ SKU: "BAD" }], ["SKU"]))
        await expect(productImportService.previewProductImport(buffer)).rejects.toMatchObject({ statusCode: 422, key: "errors.bulk_import_missing_columns" })
        noWrites()
    })

    it("the independent openpyxl fixture reaches business header validation over HTTP", async () => {
        const buffer = await readFile(join(__dirname, "../../../shared/test-utils/fixtures/openpyxl-namespaced.xlsx"))
        const app = buildTestApp("/api/products", productRouter)
        const token = jwt.sign({ sub: 1, type: "staff", permissions: ["products:create"] }, "test-secret")
        const response = await request(app).post("/api/products/bulk-import/preview")
            .set("Authorization", `Bearer ${token}`).set("Accept-Language", "en")
            .attach("file", buffer, { filename: "openpyxl-namespaced.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
        expect(response.status).toBe(422)
        expect(response.body.message).toMatch(/missing.*columns/i)
        expect(response.body.message).not.toMatch(/could not be read/i)
        noWrites()
    })

    it("the synthetic regression file reaches preview data/catalog validation over HTTP", async () => {
        const buffer = await readFile(join(__dirname, "../../../shared/test-utils/fixtures/synthetic-product-packaging.xlsx"))
        const app = buildTestApp("/api/products", productRouter)
        const token = jwt.sign({ sub: 1, type: "staff", permissions: ["products:create"] }, "test-secret")
        const response = await request(app).post("/api/products/bulk-import/preview")
            .set("Authorization", `Bearer ${token}`).set("Accept-Language", "en")
            .attach("file", buffer, { filename: "synthetic-product-packaging.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
        expect(response.status).toBe(200)
        expect(response.body.data.summary.errors).toBeGreaterThan(0)
        expect(response.body.data.issues.every((issue: { sheet: string }) => [PRODUCT_SHEET, FORMULA_SHEET].includes(issue.sheet))).toBe(true)
        expect(JSON.stringify(response.body)).not.toMatch(/could not be read|TypeError|XLSX.load/)
        noWrites()
    })

    it("fallback conserva la primera hoja cuando no se llama Productos", async () => {
        (Presentation.findAll as jest.Mock).mockResolvedValue([{ id: 30, displayLabel: "Bolsa 500 g", netWeightGrams: "500" }])
        const preview = await productImportService.previewProductImport(await prefixSpreadsheetNamespaces(await buildWorkbookBuffer([baseRow()])))
        expect(preview.summary).toMatchObject({ products: 1, variants: 1, errors: 0 })
        noWrites()
    })

    it("fallback conserva el límite de filas", async () => {
        const workbook = await loadWorkbookFromBuffer(await formulaExcel([line("PCS-PIN", 18)]))
        workbook.getWorksheet(PRODUCT_SHEET)!.getCell("A5002").value = "TOO MANY"
        await expect(productImportService.previewProductImport(await prefixSpreadsheetNamespaces(await writeWorkbookToBuffer(workbook)))).rejects.toMatchObject({ key: "errors.bulk_import_too_many_rows" })
        noWrites()
    })
})
