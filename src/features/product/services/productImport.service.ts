import { addImportValidation } from "../../../shared/utils/excelImport.util"
import { parseExactNumber, zodIssueKey } from "../../../shared/utils/exactNumber.util"
import type { ParsedWorkbook, ParsedRow, ParsedWorksheet } from "../../../shared/utils/parsedWorkbook"
import { createHash } from "node:crypto"
import { Transaction } from "sequelize"
import { buildPackagingAssociationPlan, writePackagingAssociationPlan } from "./productPackagingImport.service"
import { buildFormulaPlan, readFormulaSheet, FormulaSku } from "./productFormulaImport"
import PackagingGroup from "../../packagingGroup/models/PackagingGroup.model"
import { PRODUCT_SHEET, FORMULA_SHEET, FORMULA_COLUMNS, MAX_FORMULA_ROWS } from "../constants/productFormulaImport.constant"
import ProductRawMaterial from "../models/ProductRawMaterial.model"
import ExcelJS from "exceljs"
import sequelize from "../../../database/connection"
import Product from "../models/Product.model"
import ProductVariant from "../models/ProductVariant.model"
import Presentation from "../../presentation/models/Presentation.model"
import { createProductVariantSchema, CreateProductVariantInput } from "../schemas/productVariant.schema"
import { skuCodeKey } from "./productSkuReference"
import ProductTranslation from "../models/ProductTranslation.model"
import SubCategory from "../../category/models/SubCategory.model"
import Category from "../../category/models/Category.model"
import Client from "../../client/models/Client.model"
import { AppError, BulkImportError, RowIssue } from "../../../shared/errors/AppError"
import { CreateProductInput, createProductSchema } from "../schemas/product.schema"
import { generateUniqueSlug } from "../../../shared/utils/slug.util"
import {
    ImportCellValue,
    isImportRowBlank,
    loadWorkbookFromBuffer,
    mapImportHeaders,
    normalizeImportText,
    readImportCell,
    writeWorkbookToBuffer,
} from "../../../shared/utils/excelImport.util"
import {
    MAX_PRODUCT_IMPORT_ROWS,
    PRODUCT_IMPORT_COLUMNS,
    ProductImportField,
    REQUIRED_PRODUCT_IMPORT_FIELDS,
} from "../constants/productImport.constant"

// Importación de productos: una fila por producto con su único SKU; su fórmula va en la hoja "Fórmula".
type RowValidation = {
    rowNumber: number
    rowIssues: RowIssue[]
    manuallyValidatedFields: Set<string>
}

interface ProductImportCandidate {
    rowNumber: number
    input: CreateProductInput
    categoryId: number | null
    variant: Omit<CreateProductVariantInput, "productId">
}

interface NamedCatalogs {
    subCategoriesByNormalizedName: Map<string, SubCategory[]>
    categoriesByNormalizedName: Map<string, Category[]>
    clientsByNormalizedName: Map<string, Client[]>
}

// Resolución por buckets de nombres: el
// nombre no es único a nivel de columna (Subcategoría solo es única por (categoryId, urlSlug);
// Cliente no tiene ninguna restricción), así que cada nombre normalizado apunta a una LISTA -- 0
// coincidencias = no encontrado, >1 = ambiguo, cada uno como error de fila.
function bucketByNormalizedText<T>(rows: T[], getText: (row: T) => string): Map<string, T[]> {
    const byText = new Map<string, T[]>()
    for (const row of rows) {
        const key = normalizeImportText(getText(row))
        const bucket = byText.get(key) ?? []
        bucket.push(row)
        byText.set(key, bucket)
    }
    return byText
}

function isBlankCell(value: ImportCellValue): boolean {
    return value === null || String(value).trim() === ""
}

// La categoría es obligatoria y limita la resolución a sus propias subcategorías.
function resolveCategoryField(rawCategory: ImportCellValue, catalogs: NamedCatalogs, ctx: RowValidation): number | null | undefined {
    if (isBlankCell(rawCategory)) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "category", key: "errors.bulk_import_category_required" })
        return undefined
    }
    const value = String(rawCategory).trim()
    const matches = catalogs.categoriesByNormalizedName.get(normalizeImportText(value)) ?? []
    if (matches.length === 0) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "category", key: "errors.bulk_import_category_not_found", params: { value } })
        return undefined
    }
    if (matches.length > 1) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "category", key: "errors.bulk_import_category_ambiguous", params: { value } })
        return undefined
    }
    return matches[0].id
}

function resolveSubCategoryField(
    rawSubCategory: ImportCellValue,
    categoryId: number | null | undefined,
    categoryLabel: string,
    catalogs: NamedCatalogs,
    ctx: RowValidation
): number | undefined {
    if (isBlankCell(rawSubCategory)) return undefined
    ctx.manuallyValidatedFields.add("subCategoryId")
    if (categoryId === undefined) return undefined

    const value = String(rawSubCategory).trim()
    const allMatches = catalogs.subCategoriesByNormalizedName.get(normalizeImportText(value)) ?? []
    const matches = categoryId === null ? allMatches : allMatches.filter(subCategory => subCategory.categoryId === categoryId)
    if (matches.length === 0) {
        const key = categoryId === null ? "errors.bulk_import_subcategory_not_found" : "errors.bulk_import_subcategory_not_found_in_category"
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "subCategory", key, params: { value, category: categoryLabel } })
        return undefined
    }
    if (matches.length > 1) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "subCategory", key: "errors.bulk_import_subcategory_ambiguous", params: { value } })
        return undefined
    }
    return matches[0].id
}

// Cliente = catálogo real de clientes (features/client/), NO salesperson/. Solo activos, mismo
// criterio que product.service.ts::assertClientExists.
function resolveClientField(rawClient: ImportCellValue, catalogs: NamedCatalogs, ctx: RowValidation): number | undefined {
    if (isBlankCell(rawClient)) return undefined
    ctx.manuallyValidatedFields.add("clientId")
    const value = String(rawClient).trim()
    const matches = catalogs.clientsByNormalizedName.get(normalizeImportText(value)) ?? []
    if (matches.length === 0) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "client", key: "errors.bulk_import_client_not_found", params: { value } })
        return undefined
    }
    if (matches.length > 1) {
        ctx.rowIssues.push({ row: ctx.rowNumber, field: "client", key: "errors.bulk_import_client_ambiguous", params: { value } })
        return undefined
    }
    return matches[0].id
}

function collectRowZodIssues(
    candidate: unknown,
    manuallyValidatedFields: Set<string>,
    rowNumber: number
): { validated?: CreateProductInput; issues: RowIssue[] } {
    const result = createProductSchema.safeParse(candidate)
    if (result.success) return { validated: result.data, issues: [] }

    const issues: RowIssue[] = []
    for (const issue of result.error.issues) {
        const field = issue.path.join(".") || "row"
        if (manuallyValidatedFields.has(field)) continue
        issues.push({ row: rowNumber, field, ...zodIssueKey(issue) })
    }
    return { issues }
}

function readTrimmedText(value: ImportCellValue): string | undefined {
    if (isBlankCell(value)) return undefined
    return String(value).trim()
}

function processProductImportRow(
    row: ParsedRow, rowNumber: number, columns: Map<ProductImportField, number>,
    catalogs: NamedCatalogs, presentations: Map<string, Presentation[]>,
    existingSkus: Set<string>, firstSkuRows: Map<string, number>, rowIssues: RowIssue[]
): ProductImportCandidate | null {
    const read = (field: ProductImportField) => readImportCell(row, columns.get(field))
    const ctx: RowValidation = { rowNumber, rowIssues: [], manuallyValidatedFields: new Set() }
    const category = readTrimmedText(read("category")) ?? ""
    const categoryId = resolveCategoryField(read("category"), catalogs, ctx)
    const subCategoryId = resolveSubCategoryField(read("subCategory"), categoryId, category, catalogs, ctx)
    const clientId = resolveClientField(read("client"), catalogs, ctx)
    const en = readTrimmedText(read("displayNameEn"))
    const { validated, issues } = collectRowZodIssues({
        subCategoryId, clientId, displayName: readTrimmedText(read("displayName")), isOrganic: false,
        additionalCostPerUnit: isBlankCell(read("additionalCostPerUnit")) ? null : parseExactNumber(read("additionalCostPerUnit")),
        ...(en ? { translations: { en: { displayName: en } } } : {}),
    }, ctx.manuallyValidatedFields, rowNumber)
    ctx.rowIssues.push(...issues)
    const label = readTrimmedText(read("presentationLabel")) ?? ""
    const matches = presentations.get(normalizeImportText(label)) ?? []
    if (matches.length !== 1) ctx.rowIssues.push({ row: rowNumber, field: "presentationLabel",
        key: matches.length ? "errors.bulk_import_presentation_ambiguous" : "errors.bulk_import_presentation_not_found", params: { value: label } })
    const number = (field: ProductImportField) => isBlankCell(read(field)) ? undefined : Number(read(field))
    const parsed = createProductVariantSchema.omit({ productId: true }).safeParse({
        skuCode: readTrimmedText(read("skuCode")), presentationId: matches[0]?.id,
        boxesPerPallet: number("boxesPerPallet"), bagsPerBox: number("bagsPerBox"),
        unitsPerIntermediatePackage: number("unitsPerIntermediatePackage"),
    })
    if (!parsed.success) for (const issue of parsed.error.issues) {
        if (issue.path[0] === "presentationId" && matches.length !== 1) continue
        ctx.rowIssues.push({ row: rowNumber, field: issue.path.join("."), ...zodIssueKey(issue) })
    }
    const sku = readTrimmedText(read("skuCode"))
    if (sku) {
        const key = skuCodeKey(sku)
        if (existingSkus.has(key)) ctx.rowIssues.push({ row: rowNumber, field: "skuCode", key: "errors.product_variant_skucode_already_exists", params: { skuCode: sku } })
        const firstRow = firstSkuRows.get(key)
        if (firstRow !== undefined) ctx.rowIssues.push({ row: rowNumber, field: "skuCode", key: "errors.bulk_import_duplicate_code_in_file", params: { code: sku, firstRow } })
        else firstSkuRows.set(key, rowNumber)
    }
    rowIssues.push(...ctx.rowIssues)
    if (!validated || !parsed.success || ctx.rowIssues.length) return null
    return { rowNumber, input: validated, categoryId: categoryId ?? null, variant: parsed.data }
}

async function loadNamedCatalogs(transaction?: Transaction): Promise<NamedCatalogs> {
    const options = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}
    const [subCategories, categories, clients] = await Promise.all([
        SubCategory.findAll({ ...options, where: { isActive: true } }),
        Category.findAll({ ...options, where: { isActive: true } }),
        Client.findAll({ ...options, where: { isActive: true } }),
    ])
    return {
        subCategoriesByNormalizedName: bucketByNormalizedText(subCategories, subCategory => subCategory.displayName),
        categoriesByNormalizedName: bucketByNormalizedText(categories, category => category.displayName),
        clientsByNormalizedName: bucketByNormalizedText(clients, client => client.name),
    }
}

function validateProductImportHeaders(sheet: ParsedWorksheet): Map<ProductImportField, number> {
    const columnIndexByField = mapImportHeaders(sheet.getRow(1), PRODUCT_IMPORT_COLUMNS)
    const missingFields = REQUIRED_PRODUCT_IMPORT_FIELDS.filter(field => !columnIndexByField.has(field))
    if (missingFields.length > 0) {
        throw new AppError(422, "errors.bulk_import_missing_columns", {
            columns: missingFields.map(field => PRODUCT_IMPORT_COLUMNS[field].header).join(", ")
        })
    }
    return columnIndexByField
}

async function buildProductImportPlan(buffer: Buffer, transaction?: Transaction) {
    if (!buffer.length) throw new AppError(422, "errors.bulk_import_empty_file")
    if (buffer.length > 5 * 1024 * 1024) throw new AppError(422, "errors.packaging_association_import.file_size")
    const workbook: ParsedWorkbook = await loadWorkbookFromBuffer(buffer)
    const sheet = workbook.worksheets.find(row => normalizeImportText(row.name) === normalizeImportText(PRODUCT_SHEET)) ?? workbook.worksheets[0]
    const formulaSheet = workbook.worksheets.find(row => normalizeImportText(row.name) === normalizeImportText(FORMULA_SHEET))
    if (!sheet || sheet.rowCount <= 1) throw new AppError(422, "errors.bulk_import_empty_file")
    const columns = validateProductImportHeaders(sheet)
    if (sheet.rowCount - 1 > MAX_PRODUCT_IMPORT_ROWS) throw new AppError(422, "errors.bulk_import_too_many_rows", { max: MAX_PRODUCT_IMPORT_ROWS })
    const formulaLines = formulaSheet ? readFormulaSheet(formulaSheet) : []
    const options = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {}
    const [catalogs, variants, products, presentationRows] = await Promise.all([
        loadNamedCatalogs(transaction), ProductVariant.findAll({ ...options, attributes: ["skuCode"] }),
        Product.findAll({ ...options, attributes: ["urlSlug"] }), Presentation.findAll({ ...options, where: { isActive: true } }),
    ])
    const presentations = bucketByNormalizedText(presentationRows, p => p.displayLabel)
    const existingSkus = new Set(variants.map(v => skuCodeKey(v.skuCode)))
    const firstSkuRows = new Map<string, number>()
    const candidates: ProductImportCandidate[] = []
    const rowIssues: RowIssue[] = []
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
        const row = sheet.getRow(rowNumber)
        let formula = false
        row.eachCell(cell => {
            if (typeof cell.value === "object" && cell.value && ("formula" in cell.value || "sharedFormula" in cell.value)) formula = true
        })
        if (formula) { rowIssues.push({ row: rowNumber, field: "row", key: "errors.packaging_association_import.formula" }); continue }
        if (isImportRowBlank(row, columns)) continue
        const candidate = processProductImportRow(row, rowNumber, columns, catalogs, presentations, existingSkus, firstSkuRows, rowIssues)
        if (candidate) candidates.push(candidate)
    }
    if (!candidates.length && !rowIssues.length) throw new AppError(422, "errors.bulk_import_empty_file")
    const takenSlugs = new Set(products.map(p => p.urlSlug))
    const slugs = new Map<number, string>()
    for (const candidate of candidates) {
        const slug = await generateUniqueSlug(candidate.input.displayName, async value => takenSlugs.has(value))
        takenSlugs.add(slug)
        slugs.set(candidate.rowNumber, slug)
    }
    const presentationOf = (id: number) => presentationRows.find(presentation => presentation.id === id)
    // La fórmula solo se cruza con SKU que se crean en este libro (y válidos); un SKU con error ya se informa en Productos.
    const formulaSkus = new Map<string, FormulaSku>()
    for (const candidate of candidates) {
        const weight = presentationOf(candidate.variant.presentationId)?.netWeightGrams
        formulaSkus.set(skuCodeKey(candidate.variant.skuCode), { row: candidate.rowNumber, skuCode: candidate.variant.skuCode,
            bagsPerBox: candidate.variant.bagsPerBox, netWeightGrams: weight == null ? null : Number(weight) })
    }
    const skusWithErrors = new Set([...firstSkuRows.entries()].filter(([, row]) => rowIssues.some(issue => issue.row === row)).map(([key]) => key))
    const formula = await buildFormulaPlan(formulaLines.filter(line => !skusWithErrors.has(skuCodeKey(line.skuCode))), formulaSkus, transaction)
    const initialVariants = candidates.map(row => ({ ...row.variant, id: row.rowNumber, productId: row.rowNumber, isActive: true }))
    const materials = formula.packagingRows.length ? await buildPackagingAssociationPlan(formula.packagingRows, transaction, {
        variants: initialVariants,
        products: initialVariants.map(row => ({ id: row.productId, isActive: true })),
    }) : null
    const materialIssues = materials?.plan.flatMap(row => row.preview.issues) ?? []
    const warnings = [...formula.warnings]
    if (formulaSheet) for (const candidate of candidates) {
        if (!formulaLines.some(line => skuCodeKey(line.skuCode) === skuCodeKey(candidate.variant.skuCode))) warnings.push({ sheet: PRODUCT_SHEET, row: candidate.rowNumber,
            field: "skuCode", key: "errors.product_formula_import.formula_missing", params: { sku: candidate.variant.skuCode } })
    }
    const issues = [...rowIssues.map(issue => ({ ...issue, sheet: PRODUCT_SHEET })), ...formula.issues,
        ...materialIssues.map(issue => ({ ...issue, sheet: FORMULA_SHEET }))]
    const recipeRows = [...formula.recipes.values()].flat()
    const summary = {
        products: candidates.length, variants: candidates.length, recipes: recipeRows.length,
        unit: materials?.plan.filter(row => row.preview.level === "unit").length ?? 0,
        intermediate: materials?.plan.filter(row => row.preview.level === "intermediate").length ?? 0,
        pallet: materials?.plan.filter(row => row.preview.level === "pallet").length ?? 0,
        errors: issues.length, warnings: warnings.length + (materials?.plan.reduce((total, row) => total + row.preview.warnings.length, 0) ?? 0),
    }
    const productRows = candidates.map(row => ({ row: row.rowNumber,
        skuCode: row.variant.skuCode, displayName: row.input.displayName, presentationId: row.variant.presentationId,
        presentation: presentationOf(row.variant.presentationId)?.displayLabel ?? "",
        boxesPerPallet: row.variant.boxesPerPallet, bagsPerBox: row.variant.bagsPerBox, unitsPerIntermediatePackage: row.variant.unitsPerIntermediatePackage ?? null }))
    const previewHash = createHash("sha256").update(JSON.stringify({ file: createHash("sha256").update(buffer).digest("hex"), productRows,
        inputs: candidates, slugs: [...slugs.entries()], existingSkus: [...existingSkus].sort(), takenSlugs: [...takenSlugs].sort(),
        catalogs: Object.fromEntries(Object.entries(catalogs).map(([key, value]) => [key, [...value.entries()]])),
        presentations: presentationRows, recipes: recipeRows, formulaIssues: formula.issues, formulaWarnings: formula.warnings,
        packagingHash: materials?.previewHash ?? null,
    })).digest("hex")
    return { candidates, slugs, recipes: formula.recipes, recipeRows, materials, issues, warnings, summary, productRows, previewHash }
}

type ProductImportPlan = Awaited<ReturnType<typeof buildProductImportPlan>>
async function writeProductImportPlan(plan: ProductImportPlan, transaction: Transaction) {
    if (plan.issues.length) throw new BulkImportError(plan.issues)
    const variantIds = new Map<number, number>()
    for (const row of plan.candidates) {
        const { translations, ...input } = row.input
        const product = await Product.create({ ...input, urlSlug: plan.slugs.get(row.rowNumber), imageUrl: null }, { transaction })
        if (translations?.en?.displayName) await ProductTranslation.create({ productId: product.id, language: "en", displayName: translations.en.displayName }, { transaction })
        const variant = await ProductVariant.create({ ...row.variant, productId: product.id, unitsPerIntermediatePackage: row.variant.unitsPerIntermediatePackage ?? null }, { transaction })
        variantIds.set(row.rowNumber, variant.id)
        // Receta por caja en libras, en el orden de la fórmula; el % se deriva con este SKU al cotizar.
        const recipe = plan.recipes.get(skuCodeKey(row.variant.skuCode)) ?? []
        if (recipe.length) await ProductRawMaterial.bulkCreate(recipe.map((line, index) => ({ productId: product.id, rawMaterialId: line.rawMaterialId,
            poundsPerBox: line.poundsPerBox, percentage: null, displayOrder: index, isActive: true })), { transaction })
    }
    if (plan.materials) await writePackagingAssociationPlan(plan.materials.plan, transaction, variantIds)
    return { products: plan.summary.products, variants: plan.summary.variants }
}

async function bulkImportProducts(buffer: Buffer): Promise<{ products: number; variants: number }> {
    const plan = await buildProductImportPlan(buffer)
    if (plan.issues.length) throw new BulkImportError(plan.issues)
    return sequelize.transaction(transaction => writeProductImportPlan(plan, transaction))
}

async function previewProductImport(buffer: Buffer) {
    const plan = await buildProductImportPlan(buffer)
    return { previewHash: plan.previewHash, summary: plan.summary, products: plan.productRows, recipes: plan.recipeRows,
        materials: plan.materials?.plan.map(row => row.preview) ?? [], issues: plan.issues, warnings: plan.warnings }
}

async function confirmProductImport(buffer: Buffer, previewHash: string) {
    if (!/^[a-f0-9]{64}$/.test(previewHash)) throw new AppError(422, "errors.packaging_association_import.preview_required")
    return sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.SERIALIZABLE }, async transaction => {
        const plan = await buildProductImportPlan(buffer, transaction)
        if (plan.issues.length) throw new BulkImportError(plan.issues)
        if (plan.previewHash !== previewHash) throw new AppError(409, "errors.packaging_association_import.stale_preview")
        await writeProductImportPlan(plan, transaction)
        return plan.summary
    })
}

async function buildProductImportTemplate(instructions: string[] = []): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(PRODUCT_SHEET)
    sheet.columns = Object.entries(PRODUCT_IMPORT_COLUMNS).map(([key, column]) => ({ header: column.header.toUpperCase(), key, width: 28 }))
    sheet.getColumn("skuCode").numFmt = "@"
    const materials = workbook.addWorksheet(FORMULA_SHEET)
    materials.columns = Object.entries(FORMULA_COLUMNS).map(([key, column]) => ({ header: column.header.toUpperCase(), key, width: key === "description" ? 48 : 24 }))
    materials.getColumn("skuCode").numFmt = "@"; materials.getColumn("code").numFmt = "@"
    for (const tab of [sheet, materials]) {
        tab.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }
        tab.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF24543B" } }
        tab.getRow(1).height = 32
        tab.views = [{ state: "frozen", ySplit: 1 }]
        tab.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: tab.columnCount } }
    }
    const help = workbook.addWorksheet("INSTRUCCIONES")
    help.columns = [{ header: "Instrucciones / Instructions", key: "help", width: 130 }]
    help.getRow(1).font = { bold: true }
    for (const line of instructions) help.addRow({ help: line })
    help.addRow({ help: "Productos: PTC1240170 | Bolsa 3 lb | 10 | 6 | [vacío] | Frutas | Mezclas | Cliente | Mezcla tropical | Tropical mix | [vacío]" })
    help.addRow({ help: "Fórmula, ejemplo (copie la de su sistema, una fila por línea; Cantidad por caja = la Cantidad de su fórmula cuando Por serie es el tamaño de la caja):" })
    help.addRow({ help: "    PTC1240170 | PCI1030101 | MANGO CHUNKS | 1.44   → materia prima: libras por caja" })
    help.addRow({ help: "    PTC1240170 | PCS1010102 | PIÑA CHUNKS | 16.56  → la receta debe sumar el peso de la caja (6 × 3 lb = 18 lb)" })
    help.addRow({ help: "    PTC1240170 | ME-BW0059 | Bolsa 3 lb | 6        → bolsa: unidades por caja (6 en caja de 6 = 1 por unidad)" })
    help.addRow({ help: "    PTC1240170 | ME-CW0049 | Caja 6 x 3 lb | 1     → caja: siempre 1" })
    help.addRow({ help: "    PTC1240170 | ME-EG0001 | Etiqueta | 2          → etiqueta (OTRO): su cantidad por caja" })
    help.addRow({ help: "Tarima, esquinero y stretch los pone el kit de paletizado: si vienen en la fórmula se omiten con aviso. Energía y otros códigos que no son materia prima ni empaque: quítelos (dan error)." })
    const [categories, subCategories] = await Promise.all([
        Category.findAll({ where: { isActive: true }, order: [["displayName", "ASC"]] }),
        SubCategory.findAll({ where: { isActive: true }, order: [["displayName", "ASC"]] }),
    ])
    const catalogs = workbook.addWorksheet("CATALOGOS")
    catalogs.state = "hidden"
    catalogs.addRow(["Categoría", "Lista de subcategorías"])
    // Rangos por ID: los nombres con espacios o acentos no se usan como nombres de Excel.
    categories.forEach((category, index) => {
        catalogs.getCell(index + 2, 1).value = category.displayName
        catalogs.getCell(index + 2, 2).value = `ProductSubCategories_${category.id}`
        const column = index + 3
        const children = subCategories.filter(row => row.categoryId === category.id)
        children.forEach((child, offset) => { catalogs.getCell(offset + 2, column).value = child.displayName })
        const letter = catalogs.getColumn(column).letter
        workbook.definedNames.add(`'CATALOGOS'!$${letter}$2:$${letter}$${Math.max(2, children.length + 1)}`, `ProductSubCategories_${category.id}`)
    })
    workbook.definedNames.add(`'CATALOGOS'!$A$2:$A$${Math.max(2, categories.length + 1)}`, "ProductCategories")
    workbook.definedNames.add(`'CATALOGOS'!$A$2:$B$${Math.max(2, categories.length + 1)}`, "ProductCategoryLookup")
    const categoryColumn = sheet.getColumn("category").letter
    for (let row = 2; row <= MAX_PRODUCT_IMPORT_ROWS + 1; row++) {
        sheet.getCell(row, sheet.getColumn("category").number).dataValidation = {
            type: "list", allowBlank: false, formulae: ["ProductCategories"], showErrorMessage: true, errorStyle: "stop",
            error: "Seleccione una categoría de la lista / Select a category from the list.",
        }
        sheet.getCell(row, sheet.getColumn("subCategory").number).dataValidation = {
            type: "list", allowBlank: false, showErrorMessage: true, errorStyle: "stop",
            formulae: [`INDIRECT(IFERROR(VLOOKUP($${categoryColumn}${row},ProductCategoryLookup,2,FALSE),""))`],
            error: "Seleccione una subcategoría de esa categoría / Select a subcategory of that category.",
        }
    }
    const groups = await PackagingGroup.findAll({ where: { isActive: true }, order: [["displayName", "ASC"]] })
    const firstGroupRow = help.rowCount + 2
    help.addRow({ help: "PackagingGroup" })
    for (const group of groups) help.addRow({ help: group.displayName })
    if (groups.length) workbook.definedNames.add(`'INSTRUCCIONES'!$A$${firstGroupRow}:$A$${firstGroupRow + groups.length - 1}`, "InitialPackagingGroups")
    const lastMaterialRow = MAX_FORMULA_ROWS + 1
    const letter = (key: keyof typeof FORMULA_COLUMNS) => materials.getColumn(key).letter
    addImportValidation(materials, `${letter("isDefault")}2:${letter("isDefault")}${lastMaterialRow}`, { type: "list", allowBlank: true, formulae: ['"SI,NO"'] })
    if (groups.length) addImportValidation(materials, `${letter("group")}2:${letter("group")}${lastMaterialRow}`, { type: "list", allowBlank: true, formulae: ["InitialPackagingGroups"] })
    return writeWorkbookToBuffer(workbook)
}

export const productImportService = { bulkImportProducts, previewProductImport, confirmProductImport, buildProductImportTemplate }
