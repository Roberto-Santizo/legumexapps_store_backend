import ExcelJS from "exceljs"
import { loadWorkbookFromBuffer, normalizeImportText } from "../../../shared/utils/excelImport.util"
import { SOURCE_BULK_SHEETS, SOURCE_BULK_TRANSFORMATIONS_HEADER } from "../constants/sourceBulkUpdate.constant"
import { createIssueCollector, parseSources } from "./productionImportPlan"
import { compareSource } from "./sourceBulkUpdatePlan"
import { buildSourceBulkWorkbook } from "./sourceBulkUpdateTemplate"

const stored = { code: "PINA-MD2", displayName: "Piña MD2", ingredientType: "fruit", costPerPound: "0.120000000000", yieldPercentage: "45.0000" }
const input = { code: "PINA-MD2", displayName: "Piña MD2", ingredientType: "fruit" as const, costPerPound: 0.12, yieldPercentage: 45 }
const ignored = [normalizeImportText(SOURCE_BULK_TRANSFORMATIONS_HEADER)]

test("the same numbers stored with more digits are not a change", () => {
    expect(compareSource(stored, input)).toEqual([])
})

test("reports each changed field with before, after, percent and warnings", () => {
    const changes = compareSource(stored, { ...input, displayName: "Piña MD2 campo", costPerPound: 0.15, yieldPercentage: 46, ingredientType: "other" })
    expect(changes).toEqual([
        { field: "displayName", before: "Piña MD2", after: "Piña MD2 campo", percent: null, warning: null },
        { field: "ingredientType", before: "fruit", after: "other", percent: null, warning: null },
        { field: "costPerPound", before: "0.12", after: "0.15", percent: 25, warning: "large_change" },
        { field: "yieldPercentage", before: "45", after: "46", percent: 2.22, warning: null },
    ])
    expect(compareSource(stored, { ...input, costPerPound: 0 })).toEqual([{ field: "costPerPound", before: "0.12", after: "0", percent: -100, warning: "zero_cost" }])
})

test("a missing yield or type in an old source counts as a change", () => {
    expect(compareSource({ ...stored, yieldPercentage: null, ingredientType: null }, input)).toEqual([
        { field: "ingredientType", before: null, after: "fruit", percent: null, warning: null },
        { field: "yieldPercentage", before: null, after: "45", percent: null, warning: null },
    ])
})

test("the exported workbook reads back unchanged, ignoring the read-only column", async () => {
    const buffer = await buildSourceBulkWorkbook([
        { code: "PINA-MD2", displayName: "Piña MD2", ingredientType: "fruit", costPerPound: 0.123456789012, yieldPercentage: 45.5, transformationCount: 3 },
        { code: "MANGO", displayName: "Mango Tommy", ingredientType: null, costPerPound: 0.3, yieldPercentage: null, transformationCount: 0 },
    ])
    const { issues, issue } = createIssueCollector()
    const sources = parseSources(await loadWorkbookFromBuffer(buffer, { requireStyles: true }), issue, ignored)
    // El origen antiguo sin tipo ni recuperación debe completarse antes de subir.
    expect(issues.map(entry => [entry.row, entry.field, entry.key])).toEqual([
        [3, "Tipo de materia prima", "errors.production_import_required"],
        [3, "Recuperación (%)", "errors.production_import_required"],
    ])
    expect(sources).toEqual([{ row: 2, input: { code: "PINA-MD2", displayName: "Piña MD2", ingredientType: "fruit", costPerPound: 0.123456789012, yieldPercentage: 45.5 } }])
})

test("new rows are read with the same rules as the production workbook", async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet(SOURCE_BULK_SHEETS.data)
    sheet.addRow(["Código de origen", "Nombre", "Tipo de materia prima", "Costo por libra (USD)", "Recuperación (%)", SOURCE_BULK_TRANSFORMATIONS_HEADER])
    sheet.addRow(["FRESA", "Fresa", "Fruta", "$0.40", "62 %", ""])
    sheet.addRow(["fresa", "Fresa repetida", "Fruta", 0.4, 62, ""])
    sheet.addRow(["UVA", "Uva", "Fruta", 0.5, 0.45, ""])
    const { issues, issue } = createIssueCollector()
    const sources = parseSources(await loadWorkbookFromBuffer(Buffer.from(await workbook.xlsx.writeBuffer()), { requireStyles: true }), issue, ignored)
    expect(sources).toEqual([{ row: 2, input: { code: "FRESA", displayName: "Fresa", ingredientType: "fruit", costPerPound: 0.4, yieldPercentage: 62 } }])
    expect(issues.map(entry => [entry.row, entry.key])).toEqual([[3, "errors.production_import_duplicate"], [4, "errors.production_import_percentFraction"]])
})
