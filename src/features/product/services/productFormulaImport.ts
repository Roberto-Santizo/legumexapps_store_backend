import Decimal from "decimal.js"
import { Op, col, fn, where } from "sequelize"
import type { Transaction } from "sequelize"
import type { ParsedWorksheet } from "../../../shared/utils/parsedWorkbook"
import { AppError, RowIssue } from "../../../shared/errors/AppError"
import { isImportRowBlank, mapImportHeaders, normalizeImportText, readImportCell } from "../../../shared/utils/excelImport.util"
import { parseExactNumber, zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { displayPounds, recipePoundsCheck, recipeRowPercentage } from "../../../shared/utils/recipePounds.util"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import UnprocessedRawMaterial from "../../rawMaterialTransformation/models/UnprocessedRawMaterial.model"
import Packaging from "../../packaging/models/Packaging.model"
import { isPalletKitType } from "../../packaging/constants/packagingMaterialType.constant"
import { poundsPerBoxInput } from "../schemas/productRawMaterial.schema"
import { createProductVariantUnitMaterialSchema } from "../schemas/productVariantUnitMaterial.schema"
import { FORMULA_COLUMNS, FORMULA_SHEET, FormulaField, MAX_FORMULA_ROWS, REQUIRED_FORMULA_FIELDS } from "../constants/productFormulaImport.constant"
import { skuCodeKey } from "./productSkuReference"
import type { ParsedPackagingRow } from "./productPackagingImport.service"

// Hoja "Fórmula" del libro de productos: se copia la fórmula del sistema de Legumex línea por línea y el código
// decide qué es cada una. Materia prima → libras por caja de la receta. Empaque → la misma asociación que la
// carga de empaques (unitario: cantidad por caja ÷ unidades por caja; caja: 1; OTRO: su cantidad por caja).
// Tarima, esquinero y stretch los pone el kit de paletizado: se omiten con aviso.

export interface FormulaLine {
    row: number; skuCode: string; code: string; quantity: number; quantityText: string
    group: string; isDefault: boolean; defaultSpecified: boolean; issues: RowIssue[]
}

// SKU que se crea en el mismo libro (hoja Productos).
export interface FormulaSku { row: number; skuCode: string; bagsPerBox: number; netWeightGrams: number | null }

export interface FormulaRecipeLine {
    row: number; skuCode: string; rawMaterialId: number; code: string; displayName: string
    poundsPerBox: number; percentage: number | null
}

export interface FormulaPlan {
    recipes: Map<string, FormulaRecipeLine[]>
    packagingRows: ParsedPackagingRow[]
    issues: RowIssue[]
    warnings: RowIssue[]
}

const issueKey = (key: string) => `errors.product_formula_import.${key}`
const hasFormula = (value: unknown) => typeof value === "object" && value !== null && ("formula" in value || "sharedFormula" in value)

export function readFormulaSheet(sheet: ParsedWorksheet): FormulaLine[] {
    const columns = mapImportHeaders(sheet.getRow(1), FORMULA_COLUMNS)
    const missing = REQUIRED_FORMULA_FIELDS.filter(field => !columns.has(field))
    if (missing.length) throw new AppError(422, "errors.bulk_import_missing_columns", { columns: missing.map(field => FORMULA_COLUMNS[field].header).join(", ") })
    if (sheet.rowCount - 1 > MAX_FORMULA_ROWS) throw new AppError(422, "errors.bulk_import_too_many_rows", { max: MAX_FORMULA_ROWS })
    const lines: FormulaLine[] = []
    for (let number = 2; number <= sheet.rowCount; number++) {
        const row = sheet.getRow(number)
        const issues: RowIssue[] = []
        const error = (field: string, key: string, params?: Record<string, unknown>) => issues.push({ row: number, field, key: issueKey(key), params })
        let formula = false
        row.eachCell(cell => { if (hasFormula(cell.value)) formula = true })
        if (!formula && isImportRowBlank(row, columns)) continue
        if (formula) error("row", "formula")
        const read = (field: FormulaField) => readImportCell(row, columns.get(field))
        const text = (field: FormulaField) => String(read(field) ?? "").trim()
        if (!text("skuCode")) error("skuCode", "sku_required")
        if (!text("code")) error("code", "code_required")
        const quantityText = text("quantity")
        const quantity = parseExactNumber(read("quantity"))
        if (!quantityText) error("quantity", "quantity_required")
        else if (!Number.isFinite(quantity) || quantity <= 0) error("quantity", "quantity_positive", { value: quantityText })
        const defaultText = normalizeImportText(text("isDefault"))
        if (defaultText && !["si", "yes", "no"].includes(defaultText)) error("isDefault", "boolean")
        lines.push({ row: number, skuCode: text("skuCode"), code: text("code"), quantity, quantityText, group: text("group"),
            isDefault: ["si", "yes"].includes(defaultText), defaultSpecified: defaultText !== "", issues })
    }
    return lines
}

const byCode = <T extends { code: string }>(rows: T[]) => {
    const map = new Map<string, T[]>()
    for (const row of rows) map.set(skuCodeKey(row.code), [...(map.get(skuCodeKey(row.code)) ?? []), row])
    return map
}

export async function buildFormulaPlan(lines: FormulaLine[], skus: Map<string, FormulaSku>, transaction?: Transaction): Promise<FormulaPlan> {
    if (!lines.length) return { recipes: new Map(), packagingRows: [], issues: [], warnings: [] }
    const codes = [...new Set(lines.map(line => skuCodeKey(line.code)).filter(Boolean))]
    const options = { transaction, ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) }
    const codeWhere = where(fn("lower", col("code")), { [Op.in]: codes.length ? codes : [""] })
    const [rawMaterials, packagings, sources] = await Promise.all([
        RawMaterial.findAll({ ...options, where: codeWhere, attributes: ["id", "code", "displayName", "isActive"] }),
        Packaging.findAll({ ...options, where: codeWhere }),
        UnprocessedRawMaterial.findAll({ ...options, where: codeWhere, attributes: ["id", "code"] }),
    ])
    const rawByCode = byCode(rawMaterials), packagingByCode = byCode(packagings), sourceByCode = byCode(sources)
    const plan: FormulaPlan = { recipes: new Map(), packagingRows: [], issues: [], warnings: [] }
    const seen = new Map<string, number>()

    for (const line of lines) {
        const issues = [...line.issues]
        const error = (field: string, key: string, params?: Record<string, unknown>) => issues.push({ row: line.row, field, key: issueKey(key), params })
        const warn = (field: string, key: string, params?: Record<string, unknown>) => plan.warnings.push({ sheet: FORMULA_SHEET, row: line.row, field, key: issueKey(key), params })
        const sku = skus.get(skuCodeKey(line.skuCode))
        if (line.skuCode && !sku) error("skuCode", "unknown_sku", { sku: line.skuCode })
        const key = JSON.stringify([skuCodeKey(line.skuCode), skuCodeKey(line.code)])
        if (line.code && seen.has(key)) error("code", "duplicate_code", { code: line.code, firstRow: seen.get(key) })
        else seen.set(key, line.row)

        const raw = rawByCode.get(skuCodeKey(line.code)) ?? []
        const packaging = packagingByCode.get(skuCodeKey(line.code)) ?? []
        if (line.code && raw.length + packaging.length > 1) error("code", "ambiguous_code", { code: line.code })
        else if (raw.length === 1) {
            const rawMaterial = raw[0]
            if (!rawMaterial.isActive) error("code", "inactive_raw_material", { code: rawMaterial.code })
            if (line.group || line.defaultSpecified) error("group", "raw_material_group")
            const pounds = poundsPerBoxInput.safeParse(line.quantity)
            if (!pounds.success && !issues.some(issue => issue.field === "quantity")) for (const issue of pounds.error.issues) issues.push({ row: line.row, field: "quantity", ...zodIssueKey(issue) })
            if (!issues.length && sku) {
                const percentage = recipeRowPercentage({ poundsPerBox: line.quantity }, sku.bagsPerBox, sku.netWeightGrams)
                const recipe = plan.recipes.get(skuCodeKey(sku.skuCode)) ?? []
                recipe.push({ row: line.row, skuCode: sku.skuCode, rawMaterialId: rawMaterial.id as number, code: rawMaterial.code, displayName: rawMaterial.displayName,
                    poundsPerBox: line.quantity, percentage: percentage ? percentage.toDecimalPlaces(2).toNumber() : null })
                plan.recipes.set(skuCodeKey(sku.skuCode), recipe)
            }
        } else if (packaging.length === 1) {
            const material = packaging[0]
            const base: ParsedPackagingRow = { row: line.row, skuCode: line.skuCode, packagingCode: line.code, group: line.group,
                isDefault: line.isDefault, defaultSpecified: line.defaultSpecified, legacyRule: false, quantityBasis: "", quantity: null,
                materialName: "", unitCost: null, issues }
            if (material.packagingRole === "pallet" && isPalletKitType(material.materialType)) {
                warn("code", "pallet_kit_skipped", { code: material.code })
                continue
            }
            if (material.packagingRole === "unit" && sku && Number.isFinite(line.quantity) && line.quantity > 0) {
                // Su fórmula cuenta bolsas por caja; el cotizador, por unidad: 6 bolsas en caja de 6 = 1 por unidad.
                const perUnit = new Decimal(line.quantity).dividedBy(sku.bagsPerBox)
                if (!createProductVariantUnitMaterialSchema.shape.quantityPerUnit.safeParse(perUnit.toNumber()).success || perUnit.decimalPlaces() > 2) {
                    error("quantity", "unit_quantity", { quantity: line.quantityText, units: sku.bagsPerBox })
                } else base.quantity = perUnit.toNumber()
            } else if (material.packagingRole === "pallet" && material.materialType === "CAJA") {
                if (line.quantity !== 1) error("quantity", "box_quantity", { code: material.code })
            } else if (material.packagingRole === "pallet" && material.materialType === "OTRO") {
                base.legacyRule = true; base.quantityBasis = "per_box"; base.quantity = line.quantity
                const catalog = material.defaultQuantityValue == null ? null : Number(material.defaultQuantityValue)
                if (catalog !== null && (material.defaultQuantityBasis !== "per_box" || catalog !== line.quantity)) {
                    warn("quantity", "catalog_difference", { code: material.code, quantity: line.quantityText,
                        catalog: catalog, basis: material.defaultQuantityBasis })
                }
            }
            plan.packagingRows.push(base)
            continue
        } else if (line.code) {
            error("code", sourceByCode.has(skuCodeKey(line.code)) ? "source_code" : "unknown_code", { code: line.code })
        }
        plan.issues.push(...issues.map(issue => ({ ...issue, sheet: FORMULA_SHEET })))
    }

    // Cada fórmula debe dar el peso de su caja (unidades por caja × peso neto), como en su sistema.
    const linesBySku = new Map<string, FormulaLine[]>()
    for (const line of lines) if (skus.has(skuCodeKey(line.skuCode))) linesBySku.set(skuCodeKey(line.skuCode), [...(linesBySku.get(skuCodeKey(line.skuCode)) ?? []), line])
    for (const [skuKey, skuLines] of linesBySku) {
        const sku = skus.get(skuKey)!
        const recipe = plan.recipes.get(skuKey) ?? []
        const failed = plan.issues.some(issue => skuLines.some(line => line.row === issue.row))
        if (failed) continue
        if (!recipe.length) { plan.issues.push({ sheet: FORMULA_SHEET, row: skuLines[0].row, field: "code", key: issueKey("no_raw_materials"), params: { sku: sku.skuCode } }); continue }
        const check = recipePoundsCheck(recipe, sku.bagsPerBox, sku.netWeightGrams)
        if (!check.matches) plan.issues.push({ sheet: FORMULA_SHEET, row: recipe[0].row, field: "quantity", key: issueKey("pounds_not_box_weight"),
            params: { sku: sku.skuCode, totalPounds: displayPounds(check.totalPounds), boxPounds: check.boxPounds ? displayPounds(check.boxPounds) : 0 } })
    }
    return plan
}
