import type { ParsedWorkbook, ParsedRow, ParsedWorksheet } from "../../../shared/utils/parsedWorkbook"
import { keepStoredWhenUnchanged, parseExactNumber, zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { Op, WhereOptions } from "sequelize"
import ExcelJS from "exceljs"
import RawMaterial from "../models/RawMaterial.model"
import RawMaterialTranslation from "../models/RawMaterialTranslation.model"
import RawMaterialTransformation from "../../rawMaterialTransformation/models/RawMaterialTransformation.model"
import { toDecimal } from "../../../shared/utils/money.util"
import type { RawMaterialOrigin } from "../constants/rawMaterialOrigin.constant"
import { unitService } from "../../unit/services/unit.service"
import { AppError, BulkImportError, NotFoundError, RowIssue } from "../../../shared/errors/AppError"
import { CreateRawMaterialInput, UpdateRawMaterialInput, RawMaterialTranslationInput, createRawMaterialSchema } from "../schemas/rawMaterial.schema"
import { generateUniqueSlug } from "../../../shared/utils/slug.util"
import { NEWEST_FIRST, paginate, PaginatedResult, PaginationParams } from "../../../shared/utils/pagination.util"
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
    RAW_MATERIAL_IMPORT_COLUMNS,
    RAW_MATERIAL_TYPE_LABELS,
    RAW_MATERIAL_TYPE_LABEL_TO_KEY,
    RawMaterialImportField,
    MAX_RAW_MATERIAL_IMPORT_ROWS,
    REQUIRED_RAW_MATERIAL_IMPORT_FIELDS,
} from "../constants/rawMaterialImport.constant"

// Solo el id: le indica al admin que el costo de esta materia prima lo calcula el módulo de
// Transformación de Materia Prima (y por eso no se edita aquí).
const TRANSFORMATION_INCLUDE = { model: RawMaterialTransformation, as: "transformation", attributes: ["id"], required: false }

async function listRawMaterials(pagination?: PaginationParams, search?: string): Promise<PaginatedResult<RawMaterial>> {
    const where: WhereOptions = {
        isActive: true,
        ...(search ? {
            [Op.or]: [
                { displayName: { [Op.iLike]: `%${search}%` } },
                { code: { [Op.iLike]: `%${search}%` } },
            ],
        } : {}),
    }
    return paginate(
        RawMaterial,
        { where, order: NEWEST_FIRST, include: [{ model: RawMaterialTranslation, as: "translations" }, TRANSFORMATION_INCLUDE] },
        pagination
    )
}

async function getRawMaterialById(id: number): Promise<RawMaterial> {
    const rawMaterial = await RawMaterial.findOne({
        where: { id, isActive: true },
        include: [{ model: RawMaterialTranslation, as: "translations" }, TRANSFORMATION_INCLUDE]
    })
    if (!rawMaterial) throw new NotFoundError("RawMaterial", id)
    return rawMaterial
}

async function syncEnglishTranslation(rawMaterialId: number, en: RawMaterialTranslationInput | undefined): Promise<void> {
    if (!en?.displayName) return
    const [translation] = await RawMaterialTranslation.findOrCreate({
        where: { rawMaterialId, language: "en" },
        defaults: { rawMaterialId, language: "en", displayName: en.displayName }
    })
    await translation.update({ displayName: en.displayName })
}

// El código es manual (nunca se autogenera, a diferencia de urlSlug) y único -- se rechaza con
// un error de negocio claro ANTES de llegar al unique constraint de la columna (que daría el
// 409 genérico "errors.unique_constraint" vía errorHandler, menos útil para el admin).
async function assertCodeIsUnique(code: string, excludeId?: number): Promise<void> {
    const where: WhereOptions = excludeId ? { code, id: { [Op.ne]: excludeId } } : { code }
    const existing = await RawMaterial.findOne({ where })
    if (existing) throw new AppError(409, "errors.raw_material_code_already_exists", { code })
}

// Origen y costo. PCI (importada) captura solo su costo por libra, igual que una de planta (2026-12-04: precio,
// flete y aduana de importación se eliminaron por decisión del dueño).
function originFields(origin: RawMaterialOrigin, costPerUnit: number | undefined) {
    return { origin, ...(costPerUnit !== undefined ? { costPerUnit } : {}) }
}

async function createRawMaterial(input: CreateRawMaterialInput): Promise<RawMaterial> {
    const { translations, origin, ...fields } = input
    const rest = { ...fields, ...originFields(origin ?? "plant", fields.costPerUnit) }
    await assertCodeIsUnique(rest.code)
    const urlSlug = await generateUniqueSlug(rest.displayName, async (candidate) => {
        const existing = await RawMaterial.findOne({ where: { urlSlug: candidate } })
        return !!existing
    })
    const poundUnit = await unitService.findOrCreatePoundUnit()
    const rawMaterial = await RawMaterial.create({ ...rest, urlSlug, costUnitId: poundUnit.id })
    await syncEnglishTranslation(rawMaterial.id, translations?.en)
    return getRawMaterialById(rawMaterial.id)
}

// Una materia prima creada por una transformación tiene un único dueño de su costo: el módulo de
// Transformación. Aquí se pueden editar los demás campos, pero no cambiar el costo por libra.
async function assertCostNotManagedByTransformation(rawMaterial: RawMaterial, costPerUnit: number | undefined): Promise<void> {
    if (costPerUnit === undefined || toDecimal(costPerUnit).equals(toDecimal(rawMaterial.costPerUnit))) return
    const managed = await RawMaterialTransformation.findOne({ where: { processedRawMaterialId: rawMaterial.id }, attributes: ["id"] })
    if (managed) throw new AppError(409, "errors.raw_material_cost_managed_by_transformation", { code: rawMaterial.code })
}

async function updateRawMaterial(id: number, input: UpdateRawMaterialInput): Promise<RawMaterial> {
    const rawMaterial = await getRawMaterialById(id)
    const { translations, origin, ...fields } = input
    // Sin origen en la petición se conserva el actual.
    const nextOrigin = origin ?? rawMaterial.origin ?? "plant"
    if (nextOrigin === "imported" && rawMaterial.transformation) {
        throw new AppError(409, "errors.raw_material_imported_managed_by_transformation", { code: rawMaterial.code })
    }
    const costPerUnit = keepStoredWhenUnchanged(fields.costPerUnit, rawMaterial.costPerUnit)
    const rest = { ...fields, ...originFields(nextOrigin, costPerUnit) }
    await assertCostNotManagedByTransformation(rawMaterial, rest.costPerUnit)
    if (rest.code) await assertCodeIsUnique(rest.code, id)
    const poundUnit = await unitService.findOrCreatePoundUnit()
    await rawMaterial.update({ ...rest, costUnitId: poundUnit.id })
    await syncEnglishTranslation(id, translations?.en)
    return getRawMaterialById(id)
}

async function deleteRawMaterial(id: number): Promise<void> {
    const rawMaterial = await getRawMaterialById(id)
    await rawMaterial.update({ isActive: false })
}


type RawMaterialRowValidation = {
    rowNumber: number
    rowIssues: RowIssue[]
    manuallyValidatedFields: Set<string>
}


type RawMaterialImportAccumulators = {
    firstRowByNormalizedName: Map<string, number>
    firstRowByNormalizedCode: Map<string, number>
    existingCodesByNormalized: Set<string>
    assignedSlugs: Set<string>
    rowIssues: RowIssue[]
}

function resolveRawMaterialTypeField(rawType: ImportCellValue, ctx: RawMaterialRowValidation): string | undefined {
    if (rawType === null) return undefined
    const resolvedType = RAW_MATERIAL_TYPE_LABEL_TO_KEY[normalizeImportText(rawType)]
    if (resolvedType) return resolvedType

    ctx.manuallyValidatedFields.add("ingredientType")
    ctx.rowIssues.push({
        row: ctx.rowNumber,
        field: "ingredientType",
        key: "errors.bulk_import_unknown_raw_material_type",
        params: { value: rawType, validValues: Object.values(RAW_MATERIAL_TYPE_LABELS).join(", ") }
    })
    return undefined
}


function buildRawMaterialImportCandidate(fields: {
    rawCode: ImportCellValue
    rawDisplayName: ImportCellValue
    resolvedType: string | undefined
    rawCostPerUnit: ImportCellValue
    rawDisplayNameEn: ImportCellValue
}) {
    const displayNameEn = typeof fields.rawDisplayNameEn === "string" ? fields.rawDisplayNameEn.trim() : ""
    return {
        // String(...) y no el mismo trim condicional que displayName: un código como "007" o
        // "12345" entrado sin formato de texto en Excel llega como number -- hay que forzarlo a
        // string siempre para no perder ceros a la izquierda ni romper el schema (code es string).
        code: fields.rawCode === null ? fields.rawCode : String(fields.rawCode).trim(),
        displayName: typeof fields.rawDisplayName === "string" ? fields.rawDisplayName.trim() : fields.rawDisplayName,
        ingredientType: fields.resolvedType,
        costPerUnit: fields.rawCostPerUnit === null || fields.rawCostPerUnit === "" ? undefined : parseExactNumber(fields.rawCostPerUnit),
        translations: displayNameEn ? { en: { displayName: displayNameEn } } : undefined,
    }
}


function collectZodIssues(
    candidate: unknown,
    manuallyValidatedFields: Set<string>,
    rowNumber: number
): { validated?: CreateRawMaterialInput; issues: RowIssue[] } {
    const result = createRawMaterialSchema.safeParse(candidate)
    if (result.success) return { validated: result.data, issues: [] }

    const issues: RowIssue[] = []
    for (const issue of result.error.issues) {
        const field = issue.path.join(".") || "row"
        if (manuallyValidatedFields.has(field)) continue
        issues.push({ row: rowNumber, field, ...zodIssueKey(issue) })
    }
    return { issues }
}

async function finalizeRawMaterialImportCandidate(
    validated: CreateRawMaterialInput,
    rowNumber: number,
    accumulators: RawMaterialImportAccumulators
): Promise<(CreateRawMaterialInput & { urlSlug: string }) | null> {
    const { firstRowByNormalizedName, firstRowByNormalizedCode, existingCodesByNormalized, assignedSlugs, rowIssues } = accumulators

    // A diferencia de displayName (no es único a nivel de columna, solo se revisa dentro del
    // archivo), code SÍ es único en la BD -- se reportan ambos problemas si aplican, en vez de
    // cortar en el primero, para que el admin vea todos los errores de la fila de una vez.
    let hasIssue = false

    const normalizedName = normalizeImportText(validated.displayName)
    const firstNameRow = firstRowByNormalizedName.get(normalizedName)
    if (firstNameRow) {
        rowIssues.push({
            row: rowNumber,
            field: "displayName",
            key: "errors.bulk_import_duplicate_name_in_file",
            params: { displayName: validated.displayName, firstRow: firstNameRow }
        })
        hasIssue = true
    }

    const normalizedCode = normalizeImportText(validated.code)
    const firstCodeRow = firstRowByNormalizedCode.get(normalizedCode)
    if (firstCodeRow) {
        rowIssues.push({
            row: rowNumber,
            field: "code",
            key: "errors.bulk_import_duplicate_code_in_file",
            params: { code: validated.code, firstRow: firstCodeRow }
        })
        hasIssue = true
    } else if (existingCodesByNormalized.has(normalizedCode)) {
        rowIssues.push({
            row: rowNumber,
            field: "code",
            key: "errors.raw_material_code_already_exists",
            params: { code: validated.code }
        })
        hasIssue = true
    }

    if (hasIssue) return null

    firstRowByNormalizedName.set(normalizedName, rowNumber)
    firstRowByNormalizedCode.set(normalizedCode, rowNumber)

    const urlSlug = await generateUniqueSlug(validated.displayName, async (candidateSlug) => {
        if (assignedSlugs.has(candidateSlug)) return true
        const existing = await RawMaterial.findOne({ where: { urlSlug: candidateSlug } })
        return !!existing
    })
    assignedSlugs.add(urlSlug)

    return { ...validated, urlSlug }
}


async function processRawMaterialImportRow(
    row: ParsedRow,
    rowNumber: number,
    columnIndexByField: Map<RawMaterialImportField, number>,
    accumulators: RawMaterialImportAccumulators
): Promise<(CreateRawMaterialInput & { urlSlug: string }) | null> {
    const rawCode = readImportCell(row, columnIndexByField.get("code"))
    const rawDisplayName = readImportCell(row, columnIndexByField.get("displayName"))
    const rawType = readImportCell(row, columnIndexByField.get("ingredientType"))
    const rawCostPerUnit = readImportCell(row, columnIndexByField.get("costPerUnit"))
    const rawDisplayNameEn = readImportCell(row, columnIndexByField.get("displayNameEn"))

    const ctx: RawMaterialRowValidation = { rowNumber, rowIssues: [], manuallyValidatedFields: new Set<string>() }

    const resolvedType = resolveRawMaterialTypeField(rawType, ctx)

    const candidate = buildRawMaterialImportCandidate({
        rawCode, rawDisplayName, resolvedType, rawCostPerUnit, rawDisplayNameEn
    })

    const { validated, issues: zodIssues } = collectZodIssues(candidate, ctx.manuallyValidatedFields, rowNumber)
    ctx.rowIssues.push(...zodIssues)

    if (ctx.rowIssues.length > 0) {
        accumulators.rowIssues.push(...ctx.rowIssues)
        return null
    }

    return finalizeRawMaterialImportCandidate(validated!, rowNumber, accumulators)
}


// Precarga de todos los códigos existentes (activos o no) para rechazar duplicados contra la BD con
// un RowIssue claro antes del bulkCreate, en vez de que Postgres rechace el batch completo.
async function loadExistingRawMaterialCodes(): Promise<Set<string>> {
    const existingRawMaterials = await RawMaterial.findAll({ attributes: ["code"] })
    return new Set(existingRawMaterials.map(rawMaterial => normalizeImportText(rawMaterial.code)))
}

function validateRawMaterialImportHeaders(sheet: ParsedWorksheet): Map<RawMaterialImportField, number> {
    const columnIndexByField = mapImportHeaders(sheet.getRow(1), RAW_MATERIAL_IMPORT_COLUMNS)
    const missingFields = REQUIRED_RAW_MATERIAL_IMPORT_FIELDS.filter(field => !columnIndexByField.has(field))
    if (missingFields.length > 0) {
        throw new AppError(422, "errors.bulk_import_missing_columns", {
            columns: missingFields.map(field => RAW_MATERIAL_IMPORT_COLUMNS[field].header).join(", ")
        })
    }
    return columnIndexByField
}


async function persistImportedRawMaterials(candidates: (CreateRawMaterialInput & { urlSlug: string })[]): Promise<RawMaterial[]> {
    return RawMaterial.sequelize!.transaction(async transaction => {
        // Libra forzada para el archivo completo, una sola resolución (no por fila).
        const poundUnit = await unitService.findOrCreatePoundUnit(transaction)
        const rawMaterialRecords = candidates.map(({ translations: _translations, urlSlug, ...rest }) => ({ ...rest, urlSlug, costUnitId: poundUnit.id }))
        const createdRawMaterials = await RawMaterial.bulkCreate(rawMaterialRecords, { returning: true, transaction })

        const translationRecords = createdRawMaterials
            .map((rawMaterial, index) => {
                const englishName = candidates[index]?.translations?.en?.displayName
                return englishName ? { rawMaterialId: rawMaterial.id, language: "en", displayName: englishName } : null
            })
            .filter((record): record is { rawMaterialId: number; language: string; displayName: string } => record !== null)

        if (translationRecords.length > 0) {
            await RawMaterialTranslation.bulkCreate(translationRecords, { transaction })
        }

        return createdRawMaterials
    })
}


async function bulkImportRawMaterials(buffer: Buffer): Promise<RawMaterial[]> {
    const workbook: ParsedWorkbook = await loadWorkbookFromBuffer(buffer)
    const sheet = workbook.worksheets[0]
    if (!sheet || sheet.rowCount <= 1) {
        throw new AppError(422, "errors.bulk_import_empty_file")
    }
    if (sheet.rowCount - 1 > MAX_RAW_MATERIAL_IMPORT_ROWS) {
        throw new AppError(422, "errors.bulk_import_too_many_rows", { max: MAX_RAW_MATERIAL_IMPORT_ROWS })
    }

    const columnIndexByField = validateRawMaterialImportHeaders(sheet)
    const existingCodesByNormalized = await loadExistingRawMaterialCodes()

    const accumulators: RawMaterialImportAccumulators = {
        firstRowByNormalizedName: new Map<string, number>(),
        firstRowByNormalizedCode: new Map<string, number>(),
        existingCodesByNormalized,
        assignedSlugs: new Set<string>(),
        rowIssues: [],
    }

    const candidates: (CreateRawMaterialInput & { urlSlug: string })[] = []

    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
        const row = sheet.getRow(rowNumber)
        if (isImportRowBlank(row, columnIndexByField)) continue

        const candidate = await processRawMaterialImportRow(row, rowNumber, columnIndexByField, accumulators)
        if (candidate) candidates.push(candidate)
    }

    if (accumulators.rowIssues.length > 0) {
        throw new BulkImportError(accumulators.rowIssues)
    }
    if (candidates.length === 0) {
        throw new AppError(422, "errors.bulk_import_empty_file")
    }

    return persistImportedRawMaterials(candidates)
}


async function buildRawMaterialImportTemplate(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()

    const sheet = workbook.addWorksheet("Materias Primas")
    sheet.columns = [
        // "Código" va primero en la plantilla; el parser mapea por nombre de encabezado, no por posición.
        { header: RAW_MATERIAL_IMPORT_COLUMNS.code.header, key: "code", width: 16 },
        { header: RAW_MATERIAL_IMPORT_COLUMNS.displayName.header, key: "displayName", width: 28 },
        { header: RAW_MATERIAL_IMPORT_COLUMNS.ingredientType.header, key: "ingredientType", width: 20 },
        { header: RAW_MATERIAL_IMPORT_COLUMNS.costPerUnit.header, key: "costPerUnit", width: 18 },
        { header: RAW_MATERIAL_IMPORT_COLUMNS.displayNameEn.header, key: "displayNameEn", width: 24 },
    ]
    sheet.getRow(1).font = { bold: true }
    sheet.addRow({
        code: "PIN-001",
        displayName: "Piña",
        ingredientType: RAW_MATERIAL_TYPE_LABELS.fruit,
        costPerUnit: 9.5,
        displayNameEn: "Pineapple"
    })
    sheet.addRow({
        code: "PIN-002",
        displayName: "Piña Orgánica",
        ingredientType: RAW_MATERIAL_TYPE_LABELS.fruit,
        costPerUnit: 12.25,
        displayNameEn: "Organic Pineapple"
    })
    sheet.addRow({
        code: "PUL-001",
        displayName: "Pulpa de fruta",
        ingredientType: RAW_MATERIAL_TYPE_LABELS.pulp,
        costPerUnit: 20.5,
        displayNameEn: ""
    })

    const helpSheet = workbook.addWorksheet("Valores permitidos")
    helpSheet.columns = [{ header: `${RAW_MATERIAL_IMPORT_COLUMNS.ingredientType.header} (valores permitidos)`, key: "type", width: 42 }]
    helpSheet.getRow(1).font = { bold: true }
    Object.values(RAW_MATERIAL_TYPE_LABELS).forEach(label => helpSheet.addRow({ type: label }))
    helpSheet.addRow({})
    helpSheet.addRow({ type: `"${RAW_MATERIAL_IMPORT_COLUMNS.code.header}" es un texto libre (letras, números y símbolos) que tú defines -- debe ser único, no puede repetirse entre materias primas ni dentro del mismo archivo.` })
    helpSheet.addRow({ type: `"${RAW_MATERIAL_IMPORT_COLUMNS.costPerUnit.header}" siempre es el costo POR LIBRA -- la unidad de costeo ya no se elige, todas las materias primas se costean en libras.` })

    return writeWorkbookToBuffer(workbook)
}

export const rawMaterialService = {
    listRawMaterials,
    getRawMaterialById,
    createRawMaterial,
    updateRawMaterial,
    deleteRawMaterial,
    bulkImportRawMaterials,
    buildRawMaterialImportTemplate,
}
