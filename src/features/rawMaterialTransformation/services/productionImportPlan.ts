import type ExcelJS from "exceljs"
import Decimal from "decimal.js"
import type { RowIssue } from "../../../shared/errors/AppError"
import { normalizeImportText } from "../../../shared/utils/excelImport.util"
import { parseExactNumber, zodIssueKey } from "../../../shared/utils/exactNumber.util"
import { rawMaterialFieldSchemas } from "../../rawMaterial/schemas/rawMaterial.schema"
import {
    CAPACITY_COLUMNS, COST_BASIS_LABELS, COST_CATEGORY_LABELS, COST_COLUMNS, INGREDIENT_TYPE_LABELS, PRODUCTION_IMPORT_MAX_ROWS,
    PRODUCTION_SHEETS, ROUTE_COLUMNS, SOURCE_COLUMNS, STAGE_LABELS, STATE_LABELS,
} from "../constants/productionImport.constant"
import type { ProductionColumn } from "../constants/productionImport.constant"
import { COST_BASES_REQUIRING_POUNDS, MAX_TRANSFORMATION_COST_LINES } from "../constants/rawMaterialTransformation.constant"
import type { TransformationCostBasis } from "../constants/rawMaterialTransformation.constant"
import { productionRouteOutputSchema } from "../schemas/productionRouteOutput.schema"
import { createLineCapacitySchema } from "../schemas/transformationOperation.schema"
import type { OPERATION_STAGES, PRODUCT_STATES } from "../schemas/transformationOperation.schema"
import { createUnprocessedRawMaterialSchema } from "../schemas/unprocessedRawMaterial.schema"
import type { CreateUnprocessedRawMaterialInput } from "../schemas/unprocessedRawMaterial.schema"

type Stage = typeof OPERATION_STAGES[number]
type State = typeof PRODUCT_STATES[number]
type Sheet = typeof PRODUCTION_SHEETS[keyof typeof PRODUCTION_SHEETS]
type Row<K extends string> = { row: number; cells: Map<K, ExcelJS.Cell> }
export type AddProductionIssue = (sheet: Sheet, row: number, field: string, key: string, params?: Record<string, unknown>) => void

export interface ParsedSource { row: number; input: CreateUnprocessedRawMaterialInput }
export interface ParsedCapacity { row: number; sourceCode: string; templateCode: string; stage: Stage; inputState: State; capacityLbPerHour: number }
export interface ParsedRouteStage { row: number; stage: Stage; templateCode: string; conversionPercentage?: number }
export interface ParsedCost { row: number; category: "packaging" | "other"; conceptName: string; costBasis: TransformationCostBasis; amount: number; poundsPerUnit: number | null }
export interface ParsedRoute {
    row: number; outputCode: string; outputName: string; outputNameEn?: string; routeName: string; sourceCode: string; targetState: State
    stages: ParsedRouteStage[]; costRow: number; freightPerPound: number; inputQuantityPounds: number | null; costs: ParsedCost[]
}
export interface ProductionWorkbookPlan { sources: ParsedSource[]; capacities: ParsedCapacity[]; routes: ParsedRoute[]; issues: RowIssue[] }

const ISSUE_PREFIX = "errors.production_import_"
const hasFormula = (cell: ExcelJS.Cell) => !!cell.value && typeof cell.value === "object" && ("formula" in cell.value || "sharedFormula" in cell.value)
const text = <K extends string>(row: Row<K>, key: K) => row.cells.get(key)?.text.trim() ?? ""
// Encabezado de una columna. Una clave que no es columna (por ejemplo, un error de zod sobre la lista completa o sin
// ruta) cae en la primera columna de la hoja: el error se reporta en su fila en lugar de romper la carga.
const header = (columns: ProductionColumn[], key: string) => (columns.find(column => column.key === key) ?? columns[0]).header
export const codeKey = (code: string) => code.trim().toUpperCase()

// Valor de una lista ("Fruta", "Túnel"...): sin distinguir mayúsculas ni acentos; acepta también la clave interna.
function resolveLabel<T extends string>(labels: Record<T, readonly string[]>, value: string): T | undefined {
    const normalized = normalizeImportText(value)
    return (Object.keys(labels) as T[]).find(key => normalizeImportText(key) === normalized || labels[key].some(label => normalizeImportText(label) === normalized))
}
const listText = (labels: Record<string, readonly string[]>) => Object.values(labels).map(values => values[0]).join(", ")

// Número de una celda: vacío → undefined; texto no numérico → NaN (los esquemas lo rechazan). Acepta "$1,250.50",
// "US$ 0.35" y, en columnas de porcentaje, "45%" o una celda con formato de porcentaje (0.45 → 45). Exacto.
export function readNumber(cell: ExcelJS.Cell | undefined, percent = false): number | undefined {
    const value = cell?.value
    if (value === null || value === undefined) return undefined
    if (typeof value === "number") return percent && /%/.test(cell!.numFmt ?? "") ? new Decimal(value).times(100).toNumber() : value
    let raw = (typeof value === "string" ? value : cell!.text).replace(/\s+/g, "")
    if (!raw) return undefined
    raw = raw.replace(/^(US\$|USD|\$)/i, "")
    if (percent) raw = raw.replace(/%$/, "")
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, "")
    return /^-?\d+(\.\d+)?$/.test(raw) ? parseExactNumber(raw) : Number.NaN
}

// Un porcentaje mayor que 0 y menor que 1 escrito SIN "%" casi siempre es una fracción (0.45 pensando en 45 %) y
// multiplicaría el costo por 100: se pide escribirlo como 45 o 45 %. Con el símbolo o el formato de porcentaje
// explícitos ("0.45%") se respeta tal cual.
export function isAmbiguousPercentFraction(cell: ExcelJS.Cell | undefined): boolean {
    if (!cell) return false
    const percentage = readNumber(cell, true)
    if (percentage === undefined || !(percentage > 0 && percentage < 1)) return false
    const writtenAsPercent = /%/.test(cell.numFmt ?? "") || cell.text.includes("%")
    return !writtenAsPercent
}

// ignoredHeaders: columnas solo de consulta (ya normalizadas) que trae un archivo exportado; no se leen.
function readSheet<K extends string>(workbook: ExcelJS.Workbook, name: Sheet, columns: ProductionColumn<K>[], issue: AddProductionIssue, ignoredHeaders: string[] = []): Row<K>[] {
    const sheet = workbook.getWorksheet(name)
    if (!sheet) return []
    let dataRows = 0
    sheet.eachRow(row => { if (row.number > 1) dataRows++ })
    if (dataRows > PRODUCTION_IMPORT_MAX_ROWS) { issue(name, 1, name, "limit", { max: PRODUCTION_IMPORT_MAX_ROWS }); return [] }
    const indexes = new Map<K, number>()
    sheet.getRow(1).eachCell((cell, index) => {
        const label = normalizeImportText(cell.text)
        if (!label || ignoredHeaders.includes(label)) return
        const column = columns.find(entry => normalizeImportText(entry.header) === label || entry.aliases?.includes(label))
        if (!column) { issue(name, 1, cell.text, "column"); return }
        if (indexes.has(column.key)) issue(name, 1, cell.text, "duplicateColumn")
        indexes.set(column.key, index)
    })
    const missing = columns.filter(column => column.required && !indexes.has(column.key))
    for (const column of missing) issue(name, 1, column.header, "column")
    if (missing.length) return []
    const rows: Row<K>[] = []
    sheet.eachRow((row, number) => {
        if (number === 1) return
        const cells = new Map<K, ExcelJS.Cell>()
        for (const [key, index] of indexes) cells.set(key, row.getCell(index))
        if ([...cells.values()].every(cell => !cell.text.trim() && (cell.value === null || cell.value === undefined))) return
        for (const [key, cell] of cells) if (hasFormula(cell)) issue(name, number, header(columns, key), "formula")
        rows.push({ row: number, cells })
    })
    return rows
}

// Errores de un esquema zod en la columna de la fila que los causó.
function zodIssues(sheet: Sheet, row: number, field: string, error: { issues: Parameters<typeof zodIssueKey>[0][] }, issue: AddProductionIssue) {
    const first = error.issues[0]
    if (!first) return
    const { key, params } = zodIssueKey(first)
    issue(sheet, row, field, key, params)
}

// También la usa la actualización masiva de Materias primas de origen (misma hoja, mismas columnas).
export function parseSources(workbook: ExcelJS.Workbook, issue: AddProductionIssue, ignoredHeaders: string[] = []): ParsedSource[] {
    const sheet = PRODUCTION_SHEETS.sources
    const label = (key: string) => header(SOURCE_COLUMNS, key)
    const seen = new Set<string>()
    const sources: ParsedSource[] = []
    for (const row of readSheet(workbook, sheet, SOURCE_COLUMNS, issue, ignoredHeaders)) {
        const line = row.row
        let valid = true
        const typeText = text(row, "ingredientType")
        const ingredientType = resolveLabel(INGREDIENT_TYPE_LABELS, typeText)
        if (!ingredientType) { issue(sheet, line, label("ingredientType"), typeText ? "list" : "required", { values: listText(INGREDIENT_TYPE_LABELS) }); valid = false }
        const values = {
            code: text(row, "code"), displayName: text(row, "displayName"), ingredientType,
            costPerPound: readNumber(row.cells.get("costPerPound")), yieldPercentage: readNumber(row.cells.get("yieldPercentage"), true),
        }
        for (const key of ["code", "displayName", "costPerPound", "yieldPercentage"] as const) {
            if (values[key] === "" || values[key] === undefined) { issue(sheet, line, label(key), "required"); valid = false }
        }
        const code = codeKey(values.code)
        if (code && seen.has(code)) { issue(sheet, line, label("code"), "duplicate", { value: values.code }); valid = false }
        if (code) seen.add(code)
        if (isAmbiguousPercentFraction(row.cells.get("yieldPercentage"))) { issue(sheet, line, label("yieldPercentage"), "percentFraction", { value: values.yieldPercentage }); valid = false }
        if (!valid) continue
        const parsed = createUnprocessedRawMaterialSchema.safeParse(values)
        if (!parsed.success) {
            for (const error of parsed.error.issues) zodIssues(sheet, line, label(String(error.path[0])), { issues: [error] }, issue)
            continue
        }
        sources.push({ row: line, input: parsed.data })
    }
    return sources
}

function parseCapacities(workbook: ExcelJS.Workbook, issue: AddProductionIssue): ParsedCapacity[] {
    const sheet = PRODUCTION_SHEETS.capacities
    const label = (key: string) => header(CAPACITY_COLUMNS, key)
    const seen = new Set<string>()
    const capacities: ParsedCapacity[] = []
    for (const row of readSheet(workbook, sheet, CAPACITY_COLUMNS, issue)) {
        let valid = true
        const sourceCode = text(row, "sourceCode"), templateCode = text(row, "templateCode")
        for (const [key, value] of [["sourceCode", sourceCode], ["templateCode", templateCode]] as const) if (!value) { issue(sheet, row.row, label(key), "required"); valid = false }
        const stageText = text(row, "stage"), stateText = text(row, "inputState")
        const stage = resolveLabel(STAGE_LABELS, stageText)
        const inputState = resolveLabel(STATE_LABELS, stateText)
        if (!stage) { issue(sheet, row.row, label("stage"), stageText ? "list" : "required", { values: listText(STAGE_LABELS) }); valid = false }
        if (!inputState) { issue(sheet, row.row, label("inputState"), stateText ? "list" : "required", { values: listText(STATE_LABELS) }); valid = false }
        const capacity = readNumber(row.cells.get("capacityLbPerHour"))
        if (capacity === undefined) { issue(sheet, row.row, label("capacityLbPerHour"), "required"); valid = false }
        else {
            const parsed = createLineCapacitySchema.shape.capacityLbPerHour.safeParse(capacity)
            if (!parsed.success) { zodIssues(sheet, row.row, label("capacityLbPerHour"), parsed.error, issue); valid = false }
        }
        if (!valid) continue
        const key = `${codeKey(sourceCode)}|${codeKey(templateCode)}|${stage}`
        if (seen.has(key)) { issue(sheet, row.row, label("stage"), "duplicateCapacity", { source: sourceCode, template: templateCode }); continue }
        seen.add(key)
        capacities.push({ row: row.row, sourceCode, templateCode, stage: stage!, inputState: inputState!, capacityLbPerHour: capacity! })
    }
    return capacities
}

// Campo de cabecera que se repite en las filas de un grupo (ruta o costos): basta en la primera fila; las demás pueden
// dejarlo vacío o repetirlo igual. Un valor distinto es un error en esa fila.
function groupValue<K extends string>(sheet: Sheet, rows: Row<K>[], key: K, label: string, issue: AddProductionIssue, read: (row: Row<K>) => string = row => text(row, key)) {
    let value = ""
    for (const row of rows) {
        const current = read(row)
        if (!current) continue
        if (!value) value = current
        else if (normalizeImportText(current) !== normalizeImportText(value)) issue(sheet, row.row, label, "groupMismatch", { value })
    }
    return value
}

function groupBy<K extends string>(rows: Row<K>[], key: K) {
    const groups = new Map<string, Row<K>[]>()
    for (const row of rows) {
        const code = codeKey(text(row, key))
        groups.set(code, [...groups.get(code) ?? [], row])
    }
    return groups
}

type RouteDraft = Omit<ParsedRoute, "costRow" | "freightPerPound" | "inputQuantityPounds" | "costs">
function parseRoutes(workbook: ExcelJS.Workbook, issue: AddProductionIssue, issues: RowIssue[]): Map<string, RouteDraft> {
    const sheet = PRODUCTION_SHEETS.routes
    const label = (key: string) => header(ROUTE_COLUMNS, key)
    const routes = new Map<string, RouteDraft>()
    for (const [code, rows] of groupBy(readSheet(workbook, sheet, ROUTE_COLUMNS, issue), "outputCode")) {
        const first = rows[0].row
        if (!code) { for (const row of rows) issue(sheet, row.row, label("outputCode"), "required"); continue }
        const issuesBefore = issues.length
        const outputCode = text(rows[0], "outputCode")
        const outputName = groupValue(sheet, rows, "outputName", label("outputName"), issue)
        const outputNameEn = groupValue(sheet, rows, "outputNameEn", label("outputNameEn"), issue)
        const routeName = groupValue(sheet, rows, "routeName", label("routeName"), issue)
        const sourceCode = groupValue(sheet, rows, "sourceCode", label("sourceCode"), issue)
        const stateText = groupValue(sheet, rows, "targetState", label("targetState"), issue)
        if (!rawMaterialFieldSchemas.code.safeParse(outputCode).success) issue(sheet, first, label("outputCode"), "code", { value: outputCode })
        for (const [key, value] of [["outputName", outputName], ["sourceCode", sourceCode], ["targetState", stateText]] as const) if (!value) issue(sheet, first, label(key), "routeRequired", { output: outputCode })
        if (sourceCode && codeKey(sourceCode) === code) issue(sheet, first, label("sourceCode"), "sameCode")
        const targetState = stateText ? resolveLabel(STATE_LABELS, stateText) : undefined
        if (stateText && !targetState) issue(sheet, first, label("targetState"), "list", { values: listText(STATE_LABELS) })
        const stages: ParsedRouteStage[] = []
        const seenStages = new Set<string>()
        for (const row of rows) {
            const stageText = text(row, "stage"), templateCode = text(row, "templateCode")
            const stage = resolveLabel(STAGE_LABELS, stageText)
            if (!stage) { issue(sheet, row.row, label("stage"), stageText ? "list" : "required", { values: listText(STAGE_LABELS) }); continue }
            if (seenStages.has(stage)) { issue(sheet, row.row, label("stage"), "duplicateStage", { output: outputCode }); continue }
            seenStages.add(stage)
            if (!templateCode) { issue(sheet, row.row, label("templateCode"), "required"); continue }
            const conversionPercentage = readNumber(row.cells.get("conversionPercentage"), true)
            if (isAmbiguousPercentFraction(row.cells.get("conversionPercentage"))) { issue(sheet, row.row, label("conversionPercentage"), "percentFraction", { value: conversionPercentage }); continue }
            if (conversionPercentage !== undefined && !(conversionPercentage > 0 && conversionPercentage <= 100)) { issue(sheet, row.row, label("conversionPercentage"), "conversion"); continue }
            stages.push({ row: row.row, stage, templateCode, ...(conversionPercentage === undefined ? {} : { conversionPercentage }) })
        }
        if (issues.length !== issuesBefore || !targetState) continue
        routes.set(code, { row: first, outputCode, outputName, ...(outputNameEn ? { outputNameEn } : {}), routeName: routeName || outputName, sourceCode, targetState, stages })
    }
    return routes
}

type CostGroup = { row: number; freightPerPound?: number; inputQuantityPounds?: number; costs: ParsedCost[]; rows: Map<number, number> }
function parseCosts(workbook: ExcelJS.Workbook, issue: AddProductionIssue, issues: RowIssue[]): Map<string, CostGroup> {
    const sheet = PRODUCTION_SHEETS.costs
    const label = (key: string) => header(COST_COLUMNS, key)
    const groups = new Map<string, CostGroup>()
    for (const [code, rows] of groupBy(readSheet(workbook, sheet, COST_COLUMNS, issue), "outputCode")) {
        if (!code) { for (const row of rows) issue(sheet, row.row, label("outputCode"), "required"); continue }
        const issuesBefore = issues.length
        const first = rows[0].row
        const numberText = (key: "freightPerPound" | "inputQuantityPounds") => (row: Row<typeof COST_COLUMNS[number]["key"]>) => {
            const value = readNumber(row.cells.get(key))
            return value === undefined ? "" : String(value)
        }
        const freight = groupValue(sheet, rows, "freightPerPound", label("freightPerPound"), issue, numberText("freightPerPound"))
        const quantity = groupValue(sheet, rows, "inputQuantityPounds", label("inputQuantityPounds"), issue, numberText("inputQuantityPounds"))
        if (!freight) issue(sheet, first, label("freightPerPound"), "freightRequired")
        const costs: ParsedCost[] = []
        const costRows = new Map<number, number>()
        for (const row of rows) {
            const keys = ["category", "conceptName", "costBasis", "amount", "poundsPerUnit"] as const
            if (keys.every(key => !text(row, key))) continue
            let valid = true
            for (const key of ["category", "conceptName", "costBasis", "amount"] as const) if (!text(row, key)) { issue(sheet, row.row, label(key), "required"); valid = false }
            const category = resolveLabel(COST_CATEGORY_LABELS, text(row, "category"))
            const costBasis = resolveLabel(COST_BASIS_LABELS, text(row, "costBasis"))
            if (text(row, "category") && !category) { issue(sheet, row.row, label("category"), "list", { values: listText(COST_CATEGORY_LABELS) }); valid = false }
            if (text(row, "costBasis") && !costBasis) { issue(sheet, row.row, label("costBasis"), "list", { values: listText(COST_BASIS_LABELS) }); valid = false }
            const pounds = readNumber(row.cells.get("poundsPerUnit"))
            if (costBasis && COST_BASES_REQUIRING_POUNDS.includes(costBasis) && pounds === undefined) { issue(sheet, row.row, label("poundsPerUnit"), "poundsRequired"); valid = false }
            if (costBasis && !COST_BASES_REQUIRING_POUNDS.includes(costBasis) && pounds !== undefined) { issue(sheet, row.row, label("poundsPerUnit"), "poundsNotApplicable"); valid = false }
            if (!valid) continue
            costRows.set(costs.length, row.row)
            costs.push({ row: row.row, category: category!, conceptName: text(row, "conceptName"), costBasis: costBasis!, amount: readNumber(row.cells.get("amount"))!, poundsPerUnit: pounds ?? null })
        }
        if (issues.length !== issuesBefore) continue
        groups.set(code, { row: first, freightPerPound: Number(freight), inputQuantityPounds: quantity ? Number(quantity) : undefined, costs, rows: costRows })
    }
    return groups
}

// Une cada ruta con sus costos y valida el conjunto con el mismo esquema de "Guardar ruta y actualizar costo".
function joinRoutes(routes: Map<string, RouteDraft>, costs: Map<string, CostGroup>, issue: AddProductionIssue): ParsedRoute[] {
    const result: ParsedRoute[] = []
    const routeLabel = (key: string) => header(ROUTE_COLUMNS, key)
    const costLabel = (key: string) => header(COST_COLUMNS, key)
    for (const [code, group] of costs) if (!routes.has(code)) issue(PRODUCTION_SHEETS.costs, group.row, costLabel("outputCode"), "costsWithoutRoute")
    for (const [code, route] of routes) {
        const group = costs.get(code)
        if (!group) { issue(PRODUCTION_SHEETS.routes, route.row, routeLabel("outputCode"), "costsMissing", { output: route.outputCode }); continue }
        const parsed = productionRouteOutputSchema.shape.output.safeParse({
            processedName: route.outputName, processedNameEn: route.outputNameEn, inputQuantityPounds: group.inputQuantityPounds ?? null,
            freightPerPound: group.freightPerPound, costs: group.costs.map(({ row: _row, ...cost }) => cost),
        })
        if (!parsed.success) {
            for (const error of parsed.error.issues) {
                const [section, index, field] = error.path
                // Error sobre la lista completa de costos (por ejemplo, más conceptos que el máximo): va en la primera fila.
                if (section === "costs" && typeof index !== "number") issue(PRODUCTION_SHEETS.costs, group.row, costLabel("conceptName"), "tooManyCosts", { output: route.outputCode, max: MAX_TRANSFORMATION_COST_LINES })
                else if (section === "costs" && typeof index === "number") zodIssues(PRODUCTION_SHEETS.costs, group.rows.get(index) ?? group.row, costLabel(String(field ?? "conceptName")), { issues: [error] }, issue)
                else if (section === "processedName" || section === "processedNameEn") zodIssues(PRODUCTION_SHEETS.routes, route.row, routeLabel(section === "processedName" ? "outputName" : "outputNameEn"), { issues: [error] }, issue)
                else zodIssues(PRODUCTION_SHEETS.costs, group.row, costLabel(String(section)), { issues: [error] }, issue)
            }
            continue
        }
        result.push({ ...route, costRow: group.row, freightPerPound: group.freightPerPound!, inputQuantityPounds: group.inputQuantityPounds ?? null, costs: group.costs })
    }
    return result
}

export function createIssueCollector(issues: RowIssue[] = []) {
    const issue: AddProductionIssue = (sheet, row, field, key, params) => {
        // Las claves propias van sin prefijo; las de los esquemas compartidos ya traen "errors.".
        const fullKey = key.startsWith("errors.") ? key : `${ISSUE_PREFIX}${key}`
        if (!issues.some(entry => entry.sheet === sheet && entry.row === row && entry.field === field && entry.key === fullKey)) issues.push({ sheet, row, field, key: fullKey, params: { field, ...params } })
    }
    return { issues, issue }
}

export function planProductionWorkbook(workbook: ExcelJS.Workbook): ProductionWorkbookPlan {
    const { issues, issue } = createIssueCollector()
    const sources = parseSources(workbook, issue)
    const capacities = parseCapacities(workbook, issue)
    const routes = joinRoutes(parseRoutes(workbook, issue, issues), parseCosts(workbook, issue, issues), issue)
    const dataSheets = [PRODUCTION_SHEETS.sources, PRODUCTION_SHEETS.capacities, PRODUCTION_SHEETS.routes, PRODUCTION_SHEETS.costs]
    if (!dataSheets.some(name => workbook.getWorksheet(name))) issue(PRODUCTION_SHEETS.sources, 1, PRODUCTION_SHEETS.sources, "sheets", { sheets: dataSheets.join(", ") })
    else if (!issues.length && !sources.length && !capacities.length && !routes.length) issue(PRODUCTION_SHEETS.sources, 2, PRODUCTION_SHEETS.sources, "empty")
    return { sources, capacities, routes, issues }
}

// Resultado de validar o cargar el libro (vista previa y confirmación) y su resumen para la pantalla.
type ImportStatus = "created" | "existing"
export interface ProductionImportOutcome {
    issues: RowIssue[]
    sources: { row: number; code: string; displayName: string; status: ImportStatus }[]
    capacities: { row: number; sourceCode: string; templateCode: string; stage: string; capacityLbPerHour: number; status: ImportStatus }[]
    routes: { row: number; outputCode: string; outputName: string; sourceCode: string; stages: number; costs: number; linked: boolean; costPerPound: number }[]
}

export function summarize(outcome: ProductionImportOutcome) {
    const count = (rows: { status: ImportStatus }[], status: ImportStatus) => rows.filter(row => row.status === status).length
    return {
        sourcesCreated: count(outcome.sources, "created"), sourcesExisting: count(outcome.sources, "existing"),
        capacitiesCreated: count(outcome.capacities, "created"), capacitiesExisting: count(outcome.capacities, "existing"),
        routes: outcome.routes.length, linked: outcome.routes.filter(route => route.linked).length, errors: outcome.issues.length,
    }
}
