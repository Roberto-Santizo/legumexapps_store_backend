import ExcelJS from "exceljs"
import Packaging from "../models/Packaging.model"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { PACKAGING_COST_UPDATE_COLUMNS, PACKAGING_COST_UPDATE_SHEETS } from "../constants/packagingCostUpdate.constant"
import { packagingCostUpdateValues, planPackagingCostUpdate, type StoredPackagingCosts } from "./packagingCostUpdatePlan"
import { packagingCostUpdateService } from "./packagingCostUpdate.service"

const empty = { lowVolumeMaximumQuantity: null, mediumVolumeMaximumQuantity: null, mediumVolumeMinimumQuantity: null, mediumVolumeUnitCost: null,
    highVolumeUnitCost: null, highVolumeMaximumQuantity: null, fourthVolumeMaximumQuantity: null, fourthVolumeUnitCost: null }
const bag: StoredPackagingCosts = { id: 1, code: "BOL-001", displayName: "Bolsa 2kg", classification: "specific", packagingRole: "unit", isActive: true, ...empty,
    unitCost: "1.250000000000", lowVolumeMaximumQuantity: "5000.00", mediumVolumeUnitCost: "1.000000000000", mediumVolumeMaximumQuantity: "10000.00",
    highVolumeUnitCost: "0.800000000000", highVolumeMaximumQuantity: "15000.00", fourthVolumeUnitCost: "0.600000000000", fourthVolumeMaximumQuantity: "20000.00" }
const box: StoredPackagingCosts = { id: 2, code: "CAJ-001", displayName: "Caja", classification: "specific", packagingRole: "pallet", isActive: true, ...empty, unitCost: "2.000000000000" }
const generic: StoredPackagingCosts = { id: 3, code: "GEN-IND-0001", displayName: "Bolsa genérica", classification: "generic", packagingRole: "unit", isActive: true, ...empty, unitCost: "0.100000000000" }
const old: StoredPackagingCosts = { ...box, id: 4, code: "OLD-1", isActive: false }
const catalog = [bag, box, generic, old]

const HEADERS = Object.values(PACKAGING_COST_UPDATE_COLUMNS).map(column => column.header)
function sheet(rows: unknown[][], headers = HEADERS) {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet(PACKAGING_COST_UPDATE_SHEETS.data)
    worksheet.addRow(headers)
    for (const row of rows) worksheet.addRow(row)
    return worksheet
}
// code, name, role, classification, cost1, limit1, cost2, limit2, cost3, limit3, cost4, limit4
const bagRow = (overrides: Record<number, unknown> = {}) => Object.assign(["BOL-001", "", "", "", 1.25, 5000, 1, 10000, 0.8, 15000, 0.6, 20000], overrides)
const keys = (plan: ReturnType<typeof planPackagingCostUpdate>) => plan.issues.map(issue => `${issue.row}:${issue.key}`)

test("a row identical to what is stored is unchanged and produces no update", () => {
    const plan = planPackagingCostUpdate(sheet([bagRow(), ["CAJ-001", "", "", "", 2, 5000, null, 25000, null, null, null, null]]), catalog)
    expect(plan.issues).toEqual([])
    expect(plan).toMatchObject({ rows: 2, unchanged: 2, changes: [] })
})

test("changed costs and limits are listed with before, after, percent and warnings", () => {
    const plan = planPackagingCostUpdate(sheet([bagRow({ 4: 1.3, 6: 0.7, 9: 16000, 10: null })]), catalog)
    expect(plan.issues).toEqual([])
    expect(plan.changes[0].fields).toEqual([
        { field: "unitCost", before: "1.25", after: "1.3", percent: 4, warning: null },
        { field: "mediumVolumeUnitCost", before: "1", after: "0.7", percent: -30, warning: "large_change" },
        { field: "highVolumeMaximumQuantity", before: "15000", after: "16000", percent: 6.67, warning: null },
        { field: "fourthVolumeUnitCost", before: "0.6", after: null, percent: null, warning: "removed" },
    ])
    expect(plan.previewHash).toMatch(/^[a-f0-9]{64}$/)
})

test("setting a third limit writes every limit explicitly so the second one does not move by itself", () => {
    // The box had no limits: tier 2 ended at 25,000 (open third tier). Adding a third limit keeps 25,000.
    const plan = planPackagingCostUpdate(sheet([["CAJ-001", "", "", "", 2, 5000, null, 25000, 1.5, 40000, null, 50000]]), catalog)
    expect(plan.issues).toEqual([])
    expect(packagingCostUpdateValues(plan.changes[0])).toEqual({
        highVolumeUnitCost: "1.5", lowVolumeMaximumQuantity: "5000", mediumVolumeMaximumQuantity: "25000",
        highVolumeMaximumQuantity: "40000", fourthVolumeMaximumQuantity: "50000", mediumVolumeMinimumQuantity: null,
    })
})

test("a cost that drops to zero is flagged but allowed", () => {
    const plan = planPackagingCostUpdate(sheet([["CAJ-001", "", "", "", 0, 5000, null, 25000, null, null, null, null]]), catalog)
    expect(plan.issues).toEqual([])
    expect(plan.changes[0].fields).toEqual([{ field: "unitCost", before: "2", after: "0", percent: -100, warning: "zero_cost" }])
})

test("unknown, inactive, duplicated or costless rows are rejected with their row", () => {
    const plan = planPackagingCostUpdate(sheet([
        ["NOPE", "", "", "", 1],
        ["OLD-1", "", "", "", 1],
        bagRow(),
        bagRow({ 4: 2 }),
        ["CAJ-001", "", "", "", null],
        [null, "Sin código", "", "", 1],
    ]), catalog)
    expect(keys(plan)).toEqual([
        "2:errors.packaging_cost_update_unknown_code",
        "3:errors.packaging_cost_update_inactive",
        "5:errors.bulk_import_duplicate_code_in_file",
        "6:errors.packaging_cost_update_unit_cost_required",
        "7:errors.packaging_cost_update_code_required",
    ])
    expect(plan.previewHash).toBe("")
})

test("limits out of order, extra decimals and tiers on a generic material are rejected", () => {
    const plan = planPackagingCostUpdate(sheet([
        bagRow({ 7: 4000 }),
        ["CAJ-001", "", "", "", "1.1234567890123"],
        ["GEN-IND-0001", "", "", "", 0.2, null, 0.1],
    ]), catalog)
    expect(keys(plan)).toEqual([
        "2:errors.packaging_volume_pricing_order",
        "3:errors.decimal_too_many_digits",
        "4:errors.packaging_volume_pricing_specific",
    ])
})

test("a third limit above the default fourth one asks for the fourth limit", () => {
    const plan = planPackagingCostUpdate(sheet([["CAJ-001", "", "", "", 2, 5000, null, 25000, 1.5, 40000, null, null]]), catalog)
    expect(plan.issues).toEqual([expect.objectContaining({ row: 2, field: "Límite tramo 4", key: "errors.packaging_volume_pricing_order" })])
})

test("missing cost columns or an empty sheet are reported", () => {
    expect(keys(planPackagingCostUpdate(sheet([], HEADERS.slice(0, 5)), catalog))).toEqual(["1:errors.bulk_import_missing_columns"])
    expect(keys(planPackagingCostUpdate(sheet([]), catalog))).toEqual(["2:errors.bulk_import_empty_file"])
})

test("the downloaded workbook round-trips without changes", async () => {
    const rows = catalog.filter(packaging => packaging.isActive).map(packaging => ({ getDataValue: (field: keyof StoredPackagingCosts) => packaging[field] }))
    jest.spyOn(Packaging, "findAll").mockResolvedValue(rows as unknown as Packaging[])
    const workbook = await loadWorkbookFromBuffer(await packagingCostUpdateService.exportWorkbook())
    expect(workbook.worksheets.map(worksheet => worksheet.name)).toEqual([PACKAGING_COST_UPDATE_SHEETS.instructions, PACKAGING_COST_UPDATE_SHEETS.data])
    const plan = planPackagingCostUpdate(workbook.getWorksheet(PACKAGING_COST_UPDATE_SHEETS.data)!, catalog)
    expect(plan.issues).toEqual([])
    expect(plan).toMatchObject({ rows: 3, unchanged: 3, changes: [] })
})
