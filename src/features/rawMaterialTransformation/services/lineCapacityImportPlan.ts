import type ExcelJS from "exceljs"
import Decimal from "decimal.js"
import type { RowIssue } from "../../../shared/errors/AppError"
import { normalizeImportText } from "../../../shared/utils/excelImport.util"
import {
    LINE_CAPACITY_COLUMNS, LINE_CAPACITY_IMPORT_MAX_ROWS, LINE_CAPACITY_SHEETS, LINE_CAPACITY_WARNING_PERCENT, PRIMARY_YES,
} from "../constants/lineCapacityImport.constant"
import type { LineCapacityColumnKey } from "../constants/lineCapacityImport.constant"
import { createLineCapacitySchema, skuCodeSchema } from "../schemas/transformationOperation.schema"
import { readNumber } from "./productionImportPlan"

export interface ParsedLineCapacity {
    row: number; lineCode: string; lineName: string; skuCode: string; productName: string
    // null = cero o vacío: la fila se omite.
    capacityLbPerHour: number | null
    // undefined = el archivo no trae la columna Principal (no se toca lo guardado).
    isPrimary: boolean | undefined
}
export interface LineCapacityPlan { sheet: string; rows: ParsedLineCapacity[]; hasPrimaryColumn: boolean; issues: RowIssue[] }
export type AddLineCapacityIssue = (row: number, field: string, key: string, params?: Record<string, unknown>) => void

const header = (key: LineCapacityColumnKey) => LINE_CAPACITY_COLUMNS.find(column => column.key === key)!.header
const hasFormula = (cell: ExcelJS.Cell) => !!cell.value && typeof cell.value === "object" && ("formula" in cell.value || "sharedFormula" in cell.value)

export function createLineCapacityIssues(sheet: string, issues: RowIssue[] = []) {
    const issue: AddLineCapacityIssue = (row, field, key, params) => {
        const fullKey = key.startsWith("errors.") ? key : `errors.line_capacity_import_${key}`
        if (!issues.some(entry => entry.row === row && entry.field === field && entry.key === fullKey)) issues.push({ sheet, row, field, key: fullKey, params: { field, ...params } })
    }
    return { issues, issue }
}

// La hoja "Rendimientos" de la plantilla o, en el archivo de planta, la primera hoja que no sea de instrucciones.
function dataSheet(workbook: ExcelJS.Workbook) {
    return workbook.getWorksheet(LINE_CAPACITY_SHEETS.data)
        ?? workbook.worksheets.find(sheet => normalizeImportText(sheet.name) !== normalizeImportText(LINE_CAPACITY_SHEETS.instructions))
}

// Lee el archivo tal como lo entrega planta. Las columnas que no reconoce se ignoran (el archivo puede traer más).
export function planLineCapacityWorkbook(workbook: ExcelJS.Workbook): LineCapacityPlan {
    const sheet = dataSheet(workbook)
    const name = sheet?.name ?? LINE_CAPACITY_SHEETS.data
    const { issues, issue } = createLineCapacityIssues(name)
    const plan: LineCapacityPlan = { sheet: name, rows: [], hasPrimaryColumn: false, issues }
    if (!sheet) { issue(1, name, "sheet"); return plan }
    let dataRows = 0
    sheet.eachRow(row => { if (row.number > 1) dataRows++ })
    if (dataRows > LINE_CAPACITY_IMPORT_MAX_ROWS) { issue(1, name, "limit", { max: LINE_CAPACITY_IMPORT_MAX_ROWS }); return plan }

    const indexes = new Map<LineCapacityColumnKey, number>()
    sheet.getRow(1).eachCell((cell, index) => {
        const label = normalizeImportText(cell.text)
        const column = LINE_CAPACITY_COLUMNS.find(entry => normalizeImportText(entry.header) === label || entry.aliases.includes(label))
        if (!column) return
        if (indexes.has(column.key)) { issue(1, cell.text, "duplicateColumn"); return }
        indexes.set(column.key, index)
    })
    const missing = LINE_CAPACITY_COLUMNS.filter(column => column.required && !indexes.has(column.key))
    for (const column of missing) issue(1, column.header, "column")
    if (missing.length) return plan
    plan.hasPrimaryColumn = indexes.has("isPrimary")

    const cell = (row: ExcelJS.Row, key: LineCapacityColumnKey) => indexes.has(key) ? row.getCell(indexes.get(key)!) : undefined
    const text = (row: ExcelJS.Row, key: LineCapacityColumnKey) => cell(row, key)?.text.trim() ?? ""
    const seen = new Map<string, { row: number; capacity: number | null }>()
    sheet.eachRow((row, number) => {
        if (number === 1) return
        const cells = [...indexes.values()].map(index => row.getCell(index))
        if (cells.every(entry => !entry.text.trim() && (entry.value === null || entry.value === undefined))) return
        let valid = true
        for (const [key, index] of indexes) if (hasFormula(row.getCell(index))) { issue(number, header(key), "formula"); valid = false }
        const lineCode = text(row, "lineCode"), skuText = text(row, "skuCode")
        if (!lineCode) { issue(number, header("lineCode"), "required"); valid = false }
        const sku = skuText ? skuCodeSchema.safeParse(skuText) : undefined
        if (!skuText) { issue(number, header("skuCode"), "required"); valid = false }
        else if (!sku!.success) { issue(number, header("skuCode"), "skuCode", { value: skuText }); valid = false }
        const raw = readNumber(cell(row, "capacityLbPerHour"))
        let capacityLbPerHour: number | null = null
        if (raw !== undefined && raw !== 0) {
            const parsed = createLineCapacitySchema.shape.capacityLbPerHour.safeParse(raw)
            if (!parsed.success) { issue(number, header("capacityLbPerHour"), "capacity", { value: cell(row, "capacityLbPerHour")?.text ?? "" }); valid = false }
            else capacityLbPerHour = raw
        }
        const primaryText = text(row, "isPrimary")
        const isPrimary = plan.hasPrimaryColumn ? PRIMARY_YES.includes(normalizeImportText(primaryText)) : undefined
        if (!valid) return
        const skuCode = sku!.success ? sku!.data : ""
        // La misma línea y el mismo SKU dos veces: igual se ignora; distinto es un error (no se adivina cuál vale).
        const key = `${lineCode.toUpperCase()}|${skuCode}`
        const previous = seen.get(key)
        if (previous) {
            if (previous.capacity !== capacityLbPerHour) issue(number, header("capacityLbPerHour"), "duplicate", { line: lineCode, sku: skuCode, row: previous.row })
            return
        }
        seen.set(key, { row: number, capacity: capacityLbPerHour })
        plan.rows.push({ row: number, lineCode, lineName: text(row, "lineName"), skuCode, productName: text(row, "productName"), capacityLbPerHour, isPrimary })
    })
    if (!issues.length && !plan.rows.length) issue(2, name, "empty")
    // Un SKU con más de una línea principal en el archivo.
    const primaries = new Map<string, number>()
    for (const entry of plan.rows) {
        if (!entry.isPrimary || entry.capacityLbPerHour === null) continue
        const first = primaries.get(entry.skuCode)
        if (first !== undefined) issue(entry.row, header("isPrimary"), "primaryDuplicate", { sku: entry.skuCode, row: first })
        else primaries.set(entry.skuCode, entry.row)
    }
    return plan
}

// Cambio de rendimiento para la vista previa: % respecto al guardado y aviso desde LINE_CAPACITY_WARNING_PERCENT.
export function capacityChange(before: number | string, after: number) {
    const previous = new Decimal(before)
    const percent = previous.isZero() ? null : new Decimal(after).minus(previous).dividedBy(previous).times(100).toDecimalPlaces(2).toNumber()
    return { before: previous.toNumber(), after, percent, warning: percent !== null && Math.abs(percent) >= LINE_CAPACITY_WARNING_PERCENT }
}
