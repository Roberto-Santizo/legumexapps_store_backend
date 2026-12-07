import ExcelJS from "exceljs"
import { buildTechnicalSheetRows, rowUsdPerPound, rubroFromName } from "./technicalSheetRows"
import type { RawMaterialDetail, SheetInput } from "./technicalSheetRows"
import { buildTechnicalSheetWorkbook } from "./technicalSheetWorkbook"
import type { QuoteCalculation } from "../../pricing/services/quoteCalculation"

const LB = 453.59237
// 1000 bolsas de 1 lb: 1000 lb de producto.
function calculation(overrides: Partial<QuoteCalculation["breakdown"]> = {}, totalCost = 0): QuoteCalculation {
    return { productVariantId: 1, destinationId: null, productDisplayName: "Piña", variantLabel: "1 lb", requestedPallets: 1, totalUnits: 1000, boxesPerPallet: 100,
        rawMaterialCost: 0, ingredientCost: 0, unitPackagingCost: 0, intermediatePackagingCost: 0, processingCostTotal: 0, palletMaterialCost: 0, percentageCostTotal: 0,
        transportCost: 0, adjustmentCost: 0, totalCost,
        breakdown: { rawMaterials: [], ingredients: [], unitMaterials: [], intermediateMaterials: [], processingCosts: [], palletMaterials: [], percentageCosts: [],
            transport: { destinationId: null, displayName: "", baseCost: 0 }, adjustment: null, language: "es", ...overrides } } as QuoteCalculation
}
const transformed: RawMaterialDetail = { id: 10, code: "PCS-PIN", displayName: "Piña trozo", origin: "plant", costPerUnit: 0.6, costUnitBaseFactor: LB,
    transformation: { yieldPercentage: 50, inputCostUsdPerPound: 0.2, freightUsdPerPound: 0, sourceCode: "PIN-F", sourceName: "Piña fresca", costs: [],
        operationSnapshot: { formulaVersion: 1, configuration: {} as never, rate: { revision: 1, gtqPerUsd: "8", rateDate: "2026-12-01", source: "BANGUAT" },
            // 800 Q/h ÷ 1000 lb/h ÷ 8 = 0.10 USD/lb · energía 800 Q/h = 0.10 USD/lb
            stages: [{ templateId: 5, templateCode: "T-REC", templateName: "Recorte", hourlyCostGtq: "800", equivalentLbPerHour: 1000,
                energy: { powerKw: 400, energyRateGtqPerKwh: "2", hourlyCostGtq: "800" } } as never] } } }
const input = (calc: QuoteCalculation, raw = transformed): SheetInput => ({ calculation: calc, totalPounds: 1000, gramsPerPound: LB,
    rawMaterials: new Map([[raw.id, raw]]), templates: new Map([[5, { id: 5, resourceType: "labor" as const }]]) })
const rawLine = (percentage: number, unitCost: number) => ({ rawMaterialId: 10, code: "PCS-PIN", displayName: "Piña trozo", percentage, unitCost,
    quantityPerUnit: percentage / 100, quantityUnit: "lb", totalUnits: 1000, lineTotal: unitCost * percentage * 10 })
const usd = (rows: ReturnType<typeof buildTechnicalSheetRows>) => rows.reduce((sum, row) => sum + rowUsdPerPound(row), 0)

test("a transformed raw material is broken down like the cost sheet: raw material, labor per hour and energy", () => {
    const rows = buildTechnicalSheetRows(input(calculation({ rawMaterials: [rawLine(100, 0.6)] })))
    expect(rows.map(row => [row.rubro, row.unit, row.currency])).toEqual([["Materia Prima", "LBS", "USD"], ["Mano De Obra Directa", "HH", "GTQ"], ["Energía Eléctrica", "KW", "GTQ"]])
    expect(rows[0]).toMatchObject({ code: "PIN-F", quantity: 2000, unitCost: 0.2 }) // 1000 lb terminadas ÷ 50 %
    expect(rows[1]).toMatchObject({ quantity: 1, unitCost: 800, finishedUnits: 1000, rate: 8, emphasis: true })
    expect(usd(rows)).toBeCloseTo(0.6, 12) // = costo de catálogo: sin fila de diferencia
})

test("in a 50 % mix each line weighs by its share, and a catalog gap is shown instead of hidden", () => {
    const rows = buildTechnicalSheetRows(input(calculation({ rawMaterials: [rawLine(50, 0.65)] })))
    expect(rows[1].finishedUnits).toBe(2000) // 1000 lb/h de esta MP = 2000 lb/h de producto
    expect(rows.at(-1)).toMatchObject({ rubro: "Diferencia con costo de catálogo", quantity: 500 })
    expect(rows.at(-1)!.unitCost).toBeCloseTo(0.05, 12)
    expect(usd(rows)).toBeCloseTo(0.325, 12) // 0.65 × 50 %
})

test("packaging, repacking, GTQ costs and percentage costs reproduce the quote lines", () => {
    const calc = calculation({
        unitMaterials: [{ packagingId: 1, code: "BOL", displayName: "Bolsa", optionGroup: null, unitCost: 0.05, quantityPerUnit: 1, totalUnits: 1000, lineTotal: 50 }],
        repacking: { templateCode: "REEMP", templateName: "Reempaque", hourlyCostGtq: 400, capacityLbPerHour: 500, gtqPerUsd: 8, templateId: 7 } as never,
        processingCosts: [{ processingCostId: 1, code: "CF-001", costType: "manufacturing", displayName: "Costo Fabricación Mano De Obra Indirecta", currency: "GTQ", valueGtq: 0.24, gtqPerUsd: 8, value: 0.03, totalWeightPounds: 1000, lineTotal: 30 }],
        percentageCosts: [{ processingCostId: 2, code: "IMP", costType: "other", displayName: "Imprevistos", value: 2, baseAmount: 1000, lineTotal: 20 }],
    })
    const rows = buildTechnicalSheetRows(input(calc))
    expect(rows.map(row => rowUsdPerPound(row))).toEqual([0.05, 0.1, 0.03, 0.02])
    expect(rows[2]).toMatchObject({ rubro: "Mano De Obra Indirecta", resourceType: "Costo Fabricación", currency: "GTQ", rate: 8 })
    expect(rubroFromName("Costo De Ventas Comisión Vendedor")).toBe("Comisión Vendedor")
})

test("the workbook has the three sheets, live formulas and reconciles with the quote total", async () => {
    const rows = buildTechnicalSheetRows(input(calculation({ rawMaterials: [rawLine(100, 0.6)] })))
    const buffer = await buildTechnicalSheetWorkbook({ clientName: "Cliente", skuCode: "SKU-1", productName: "Piña", presentation: "1 lb", fulfillment: "PCT", deliveryTerm: "EXW",
        pallets: 1, totalUnits: 1000, totalPounds: 1000, rate: { gtqPerUsd: 8, rateDate: "2026-12-01" }, generatedAt: new Date("2026-12-04T12:00:00Z"), quoteTotalUsd: 600 }, rows,
        [{ code: "T-REC", displayName: "Recorte", lineName: "Línea 1", shift: "AM", resourceType: "labor", daysPerYear: 365, weeklyHours: 44, storedHourlyGtq: 800, energy: null, depreciationHourlyGtq: null,
            positions: [{ code: "P1", jobTitle: "Recortador", salary: 3000, benefits: 1296.77, bonus: 250 }], benefits: [{ displayName: "Bono 14", percentage: 8.3333, basis: "salary" }] }])
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer as never)
    expect(wb.worksheets.map(ws => ws.name)).toEqual(["HOJA TÉCNICA COSTOS", "RECETA", "PLANTILLAS"])
    const sheet = wb.getWorksheet("HOJA TÉCNICA COSTOS")!
    expect((sheet.views ?? []).some(view => view.state === "frozen")).toBe(false)
    expect(sheet.getCell("J18").value).toMatchObject({ formula: "F18*I18" })
    const total = sheet.getCell(`O${18 + rows.length}`).value as { formula: string; result: number }
    expect(total.formula).toBe(`SUM(O18:O${17 + rows.length})`)
    expect(total.result).toBeCloseTo(0.6, 10)
    // Cuadre con el sistema: fórmula viva (ExcelJS omite un resultado 0; Excel recalcula al abrir).
    const gap = sheet.getCell(`P${18 + rows.length + 3}`).value as { formula: string; result?: number }
    expect(gap.formula).toBe(`P${18 + rows.length}-P${18 + rows.length + 2}`)
    expect(gap.result ?? 0).toBeCloseTo(0, 6)
    expect(wb.getWorksheet("PLANTILLAS")!.getCell("B3").value).toBe("T-REC — Recorte")
})
