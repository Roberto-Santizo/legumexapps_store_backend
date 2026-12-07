import ExcelJS from "exceljs"
import { buildLaborImportTemplate } from "./laborImportTemplate"
import { planLaborWorkbook } from "./laborImportPlan"
import { getLaborReference } from "./laborTemplateReference"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { LABOR_IMPORT_COLUMNS } from "../constants/laborImport.constant"

const reference = getLaborReference()
const lines = reference.lines.slice(0, 2).map(line => ({ ...line, positions: line.positions.slice(0, 2) }))
const now = new Date("2026-11-16T12:00:00Z")
// Columnas (1-based): LÍNEA, TURNO, PLANTILLA, NO. POSICION, PUESTO, Salario Mensual, Bono Decreto.
const COL = { line: 1, shift: 2, template: 3, position: 4, job: 5, salary: 6, bonus: 7 }

async function completedWorkbook(selected = [0], salary = 1000, bonus = 100) {
    const workbook = await loadWorkbookFromBuffer(await buildLaborImportTemplate(lines))
    const codes = new Set(selected.map(index => lines[index].code))
    workbook.getWorksheet("Sueldos")!.eachRow((row, index) => {
        if (index > 1 && codes.has(row.getCell(COL.line).text)) {
            row.getCell(COL.salary).value = salary
            row.getCell(COL.bonus).value = bonus
        }
    })
    return workbook
}

function rowsOf(workbook: ExcelJS.Workbook) {
    const sheet = workbook.getWorksheet("Sueldos")!
    return { sheet, add: (values: unknown[]) => sheet.addRow(values) }
}

test("the downloadable format has only two example lines, seven columns and no sheet protection", async () => {
    const workbook = await loadWorkbookFromBuffer(await buildLaborImportTemplate(reference.lines))
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(["Sueldos"])
    const sheet = workbook.getWorksheet("Sueldos")!
    expect(sheet.getRow(1).values).toEqual([undefined, ...LABOR_IMPORT_COLUMNS])
    const exampleLines = new Set<string>()
    sheet.eachRow((row, index) => {
        if (index === 1) return
        exampleLines.add(row.getCell(COL.line).text)
        expect(row.getCell(COL.salary).value).toBeNull()
        expect(row.getCell(COL.bonus).value).toBeNull()
    })
    expect(exampleLines.size).toBe(2)
    expect(sheet.rowCount).toBeLessThan(30)
    expect((sheet as ExcelJS.Worksheet & { sheetProtection?: { sheet?: boolean } }).sheetProtection?.sheet).toBeFalsy()
    // An untouched downloaded file creates nothing.
    expect(planLaborWorkbook(workbook, reference.lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_selection")
})

test("salary and bonus alone generate full template inputs and automatic benefits while blank lines wait", async () => {
    const result = planLaborWorkbook(await completedWorkbook(), lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.summary).toEqual({ selected: 1, templates: 1, newLines: 0, positions: 2, includedPositions: 2, errors: 0 })
    expect(result.plans[0].newLine).toBeUndefined()
    expect(result.plans[0].input).toMatchObject({ expectedVersion: 0, calendarMode: "current_year", daysPerYear: 365, weeklyHours: reference.settings.weeklyHours, effectiveFrom: "2026-11-16", benefits: reference.settings.benefits })
    expect(result.plans[0].calculation.total.monthlyGtq).toBeCloseTo(3064.511111111111, 8)
    expect(result.plans[0].input.positions.every(position => position.isActive && position.applicableBenefitCodes.length === 5)).toBe(true)
})

test("the example salary keeps the precise configured benefit rate instead of multiplying by a rounded 43.23%", async () => {
    const result = planLaborWorkbook(await completedWorkbook([0], 2921.9, 250), lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.plans[0].calculation.positions[0].benefitsMonthlyGtq).toBeCloseTo(1263.007507777778, 6)
    expect(result.plans[0].calculation.positions[0].benefitsMonthlyGtq.toFixed(2)).toBe("1263.01")
})

test.each([COL.salary, COL.bonus])("a missing amount in column %i cannot silently become zero", async column => {
    const workbook = await completedWorkbook()
    workbook.getWorksheet("Sueldos")!.getRow(2).getCell(column).value = null
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.plans).toHaveLength(0)
    expect(result.issues.some(issue => issue.sheet === "Sueldos" && issue.row === 2 && issue.key === "errors.labor_import_amount")).toBe(true)
})

test("explicit zero amounts select a line and remain valid inputs instead of being mistaken for blanks", async () => {
    const result = planLaborWorkbook(await completedWorkbook([0], 0, 0), lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.summary.selected).toBe(1)
    expect(result.plans[0].calculation.total.monthlyGtq).toBe(0)
    expect(result.summary.includedPositions).toBe(2)
})

test("a LÍNEA code that does not exist creates that line with the file's positions, name and shift", async () => {
    const workbook = await completedWorkbook([])
    const { add } = rowsOf(workbook)
    add(["9NUEVA", "PM", "LINEA NUEVA DE PRUEBA", "9NUEVA001", "SUPERVISOR", 4000, 250])
    add(["9nueva", "pm", "LINEA NUEVA DE PRUEBA", "9NUEVA002", "OPERARIO", 3500, 250])
    const result = planLaborWorkbook(workbook, lines, [], now, reference.settings, "Planta 1 / Tejar")
    expect(result.issues).toEqual([])
    expect(result.summary).toMatchObject({ templates: 1, newLines: 1, positions: 2 })
    expect(result.plans[0].newLine).toEqual({ code: "9NUEVA", displayName: "LINEA NUEVA DE PRUEBA", plantName: "Planta 1 / Tejar", shift: "PM", isActive: true, expectedVersion: 0,
        positions: [{ code: "9NUEVA001", jobTitle: "SUPERVISOR" }, { code: "9NUEVA002", jobTitle: "OPERARIO" }] })
    expect(result.plans[0].input).toMatchObject({ code: "MOD-9NUEVA", lineCode: "9NUEVA", displayName: "LINEA NUEVA DE PRUEBA" })
})

test.each([["", "missing"], ["XX", "invalid"]])("a new line requires AM or PM (%s → %s)", async shift => {
    const workbook = await completedWorkbook([])
    rowsOf(workbook).add(["9NUEVA", shift, "LINEA NUEVA", "9NUEVA001", "OPERARIO", 3500, 250])
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.plans).toHaveLength(0)
    expect(result.issues.map(issue => issue.key)).toContain("errors.labor_import_newLineShift")
})

test("an existing line rejects a different shift and an inactive line is not reused", async () => {
    const wrongShift = await completedWorkbook()
    wrongShift.getWorksheet("Sueldos")!.getRow(2).getCell(COL.shift).value = lines[0].shift === "AM" ? "PM" : "AM"
    expect(planLaborWorkbook(wrongShift, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_shift")
    const inactive = lines.map((line, index) => index === 0 ? { ...line, isActive: false } : line)
    expect(planLaborWorkbook(await completedWorkbook(), inactive, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_inactiveLine")
})

test("only the line is validated: positions, job titles and the template name come from the file", async () => {
    const workbook = await completedWorkbook()
    const sheet = workbook.getWorksheet("Sueldos")!
    sheet.getRow(2).getCell(COL.template).value = "LINEA RECORTE DIRECTA IQF 1"
    sheet.getRow(3).getCell(COL.template).value = "LINEA RECORTE DIRECTA IQF 1"
    sheet.getRow(3).getCell(COL.job).value = "RECORTADOR"
    sheet.getRow(3).getCell(COL.position).value = `${lines[0].code}099`
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.plans[0].input).toMatchObject({ code: `MOD-${lines[0].code}`, lineCode: lines[0].code, displayName: "LINEA RECORTE DIRECTA IQF 1" })
    expect(result.plans[0].input.positions.map(position => [position.code, position.jobTitle]))
        .toEqual([[lines[0].positions[0].code, lines[0].positions[0].jobTitle], [`${lines[0].code}099`, "RECORTADOR"]])
})

test("a line may be imported with fewer positions than its catalog line", async () => {
    const workbook = await completedWorkbook()
    workbook.getWorksheet("Sueldos")!.spliceRows(3, 1)
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.summary).toMatchObject({ templates: 1, positions: 1 })
})

test("the previous five-column format still resolves the line from the position code", async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("Sueldos")
    sheet.addRow(["NO. POSICION", "PLANTILLA", "PUESTO", "Salario Mensual", "Bono Decreto"])
    for (const position of lines[0].positions) sheet.addRow([position.code, "NOMBRE DEL ARCHIVO", position.jobTitle, 1000, 100])
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.plans[0].input).toMatchObject({ lineCode: lines[0].code, displayName: "NOMBRE DEL ARCHIVO" })
    sheet.addRow(["UNKNOWN", "X", "Y", 1, 1])
    expect(planLaborWorkbook(workbook, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_reference")
})

test.each(["duplicate", "other-line", "template", "blank-position"])("rejects %s identities instead of assigning a salary to a different line", async change => {
    const workbook = await completedWorkbook()
    const sheet = workbook.getWorksheet("Sueldos")!
    const row = sheet.getRow(2)
    if (change === "duplicate") row.getCell(COL.position).value = sheet.getRow(3).getCell(COL.position).value
    if (change === "other-line") row.getCell(COL.line).value = lines[1].code
    if (change === "template") row.getCell(COL.template).value = "Otra plantilla"
    if (change === "blank-position") row.getCell(COL.position).value = null
    // Any issue blocks the whole batch at confirmation (laborImport.service confirm).
    expect(planLaborWorkbook(workbook, lines, [], now).issues.length).toBeGreaterThan(0)
})

test.each([-1, 1000001, 100.001, "texto", "4,50", "1,00,000", "Q-100", "100.001"])("rejects invalid monetary input %s", async value => {
    const workbook = await completedWorkbook()
    workbook.getWorksheet("Sueldos")!.getRow(2).getCell(COL.salary).value = value
    expect(planLaborWorkbook(workbook, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_amount")
})

test.each([["Q100.00", 100], ["Q 4,500.00", 4500], ["4,500", 4500], [" 2921.9 ", 2921.9], ["q1,234,567.5", Number.NaN]])("accepts amounts pasted as text %s", async (value, expected) => {
    const workbook = await completedWorkbook()
    workbook.getWorksheet("Sueldos")!.getRow(2).getCell(COL.salary).value = value
    const result = planLaborWorkbook(workbook, lines, [], now)
    // 1,234,567.5 is exact but above the 1,000,000 cap: still rejected by the schema.
    if (Number.isNaN(expected)) return expect(result.issues.map(issue => issue.key)).toContain("errors.labor_import_amount")
    expect(result.issues).toEqual([])
    expect(result.plans[0].input.positions[0].salaryMonthlyGtq).toBe(expected)
})

test("a LÍNEA code that belongs to a manual template's own line is rejected in the preview, not at confirmation", async () => {
    const workbook = await completedWorkbook([])
    rowsOf(workbook).add(["ENSAMBLE-AM", "AM", "ENSAMBLE", "ENS001", "OPERARIO", 3500, 250])
    const result = planLaborWorkbook(workbook, lines, ["ENSAMBLE-AM"], now)
    expect(result.plans).toHaveLength(0)
    expect(result.issues).toContainEqual(expect.objectContaining({ field: "LÍNEA", key: "errors.labor_import_lineTaken" }))
})

test.each(["1LM PRA", "LÍNEA1", "X".repeat(57)])("an invalid LÍNEA code %s gets a specific message", async code => {
    const workbook = await completedWorkbook([])
    rowsOf(workbook).add([code, "AM", "NUEVA", "N001", "OPERARIO", 3500, 250])
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.plans).toHaveLength(0)
    expect(result.issues.map(issue => issue.key)).toContain("errors.labor_import_lineCode")
})

test("a single renamed sheet is accepted and empty formatted rows do not count toward the row limit", async () => {
    const workbook = await completedWorkbook()
    const sheet = workbook.getWorksheet("Sueldos")!
    sheet.name = "Hoja1"
    // Formatted but empty rows far below the data (as Excel writes when a whole range is formatted).
    for (let index = 20; index < 12_050; index++) sheet.getRow(index).getCell(COL.salary).numFmt = '"Q"#,##0.00'
    const result = planLaborWorkbook(workbook, lines, [], now)
    expect(result.issues).toEqual([])
    expect(result.summary.templates).toBe(1)
    workbook.addWorksheet("Otra")
    expect(planLaborWorkbook(workbook, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_sheet")
})

test("cached formulas, duplicate imports and percentage-formatted amounts block the batch", async () => {
    const workbook = await completedWorkbook()
    const sheet = workbook.getWorksheet("Sueldos")!
    sheet.getRow(2).getCell(COL.salary).value = { formula: "500+500", result: 1000 }
    sheet.getRow(2).getCell(COL.bonus).numFmt = "0.00%"
    const result = planLaborWorkbook(workbook, lines, [`MOD-${lines[0].code}`], now)
    expect(result.issues.map(issue => issue.key)).toEqual(expect.arrayContaining(["errors.labor_import_formula", "errors.labor_import_exists", "errors.labor_import_amount"]))
})

test("leap years, effective date and parameters are resolved by the system without HR filling extra fields", async () => {
    const workbook = await completedWorkbook()
    const settings = { weeklyHours: 40, benefits: [{ code: "CUSTOM", displayName: "Configured benefit", percentage: 10, basis: "salary_plus_bonus" as const, isActive: true }] }
    const result = planLaborWorkbook(workbook, lines, [], new Date("2028-07-01T12:00:00Z"), settings)
    expect(result.issues).toEqual([])
    expect(result.plans[0].input.effectiveFrom).toBe("2028-07-01")
    expect(result.plans[0].calculation).toMatchObject({ calendarYear: 2028, daysPerYear: 366 })
    expect(result.plans[0].calculation.total.monthlyGtq).toBe(2420)
    expect(result.plans[0].input.weeklyHours).toBe(40)
})

test("missing required columns and sheets require downloading the format again", async () => {
    const workbook = await loadWorkbookFromBuffer(await buildLaborImportTemplate(lines))
    workbook.getWorksheet("Sueldos")!.getCell("D1").value = "Old position header"
    expect(planLaborWorkbook(workbook, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_column")
    workbook.removeWorksheet("Sueldos")
    expect(planLaborWorkbook(workbook, lines, [], now).issues.map(issue => issue.key)).toContain("errors.labor_import_sheet")
})
