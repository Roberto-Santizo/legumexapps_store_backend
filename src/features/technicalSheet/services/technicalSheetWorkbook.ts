import ExcelJS from "exceljs"
import Decimal from "decimal.js"
import { GTQ, rowUsdPerPound } from "./technicalSheetRows"
import type { SheetRow } from "./technicalSheetRows"

// Libro "Hoja técnica de costos" con la misma estructura que la plantilla del equipo de costos:
//   HOJA TÉCNICA COSTOS (detalle con fórmulas) · RECETA (resumen por rubro) · PLANTILLAS (costo por hora de cada cuadrilla).
// Cada celda calculada lleva su fórmula Y su resultado, para que se vea bien aunque Excel no recalcule al abrir.

export interface SheetHeader {
    clientName: string
    skuCode: string
    productName: string
    presentation: string
    fulfillment: string
    deliveryTerm: string
    pallets: number
    totalUnits: number
    totalPounds: number
    rate: { gtqPerUsd: number; rateDate: string } | null
    generatedAt: Date
    quoteTotalUsd: number
}

export interface TemplateSheet {
    code: string
    displayName: string
    lineName: string
    shift: string
    resourceType: "labor" | "equipment" | "energy"
    daysPerYear: number
    weeklyHours: number
    storedHourlyGtq: number
    energy: { powerKw: number; rateGtqPerKwh: number; hourlyGtq: number } | null
    depreciationHourlyGtq: number | null
    positions: { code: string; jobTitle: string; salary: number; benefits: number; bonus: number }[]
    benefits: { displayName: string; percentage: number; basis: string }[]
}

const SHEET = "HOJA TÉCNICA COSTOS"
const DARK = "FF1F4E3D", LIGHT = "FFE8F1EC", BAND = "FFF6FAF7", TITLE = "FF14532D"
const thin = { style: "thin" as const, color: { argb: "FFB7C9BE" } }
const border = { top: thin, left: thin, bottom: thin, right: thin }
const money = "#,##0.00########"
const qty = "#,##0.00####"
const r = (value: Decimal | number) => new Decimal(value).toNumber()

function headerCell(cell: ExcelJS.Cell, text: string) {
    cell.value = text
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } }
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK } }
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }
    cell.border = border
}

function infoBlock(ws: ExcelJS.Worksheet, header: SheetHeader) {
    ws.getCell("B1").value = "HOJA TÉCNICA DE COSTOS"
    ws.getCell("B1").font = { bold: true, size: 16, color: { argb: TITLE } }
    const items: [string, string | number][] = [
        ["Nombre de cliente", header.clientName], ["Código de artículo", header.skuCode], ["Nombre del producto", header.productName],
        ["Presentación", header.presentation], ["Forma de surtido", header.fulfillment], ["Término de entrega", header.deliveryTerm],
        ["Palets", header.pallets], ["Unidades", header.totalUnits], ["Peso total del pedido (lb)", header.totalPounds],
        ["Tipo de cambio GTQ por USD", header.rate ? `${header.rate.gtqPerUsd} (${header.rate.rateDate})` : "Sin tipo de cambio"],
        ["Generado", header.generatedAt.toLocaleString("es-GT", { timeZone: "America/Guatemala" })],
    ]
    items.forEach(([label, value], index) => {
        const row = 3 + index
        ws.getCell(`B${row}`).value = label
        ws.getCell(`B${row}`).font = { bold: true }
        ws.getCell(`C${row}`).value = value
        if (typeof value === "number") ws.getCell(`C${row}`).numFmt = qty
    })
    return 3 + items.findIndex(([label]) => label.startsWith("Peso total"))
}

const COLUMNS = [
    ["B", "Rubro de Costo", 30], ["C", "Código de artículo", 18], ["D", "Nombre del producto", 42], ["E", "Tipo de Recurso", 20],
    ["F", "Cantidad", 14], ["G", "Unidad Medida", 11], ["H", "Moneda", 9], ["I", "Costo Unitario", 16], ["J", "Costo", 16],
    ["K", "Unidades Terminadas", 15], ["L", "Unidad Medida (Terminado)", 12], ["M", "Costo Unitario Unidad (Terminado)", 18],
    ["N", "Tipo de cambio", 11], ["O", "USD por lb terminada", 18], ["P", "USD total del pedido", 22],
] as const

function detailSheet(wb: ExcelJS.Workbook, header: SheetHeader, rows: SheetRow[]) {
    // Sin paneles congelados: el dueño quiere desplazar toda la hoja libremente (2026-12-04).
    const ws = wb.addWorksheet(SHEET)
    ws.getColumn("A").width = 2
    for (const [col, , width] of COLUMNS) ws.getColumn(col).width = width
    const weightRow = infoBlock(ws, header)
    const weight = `$C$${weightRow}`

    // Bandas como en la plantilla original.
    ws.mergeCells("F16:J16"); headerCell(ws.getCell("F16"), "INGREDIENTES RECETA")
    ws.mergeCells("K16:M16"); headerCell(ws.getCell("K16"), "CONVERSIÓN PRODUCTO TERMINADO")
    ws.mergeCells("N16:P16"); headerCell(ws.getCell("N16"), "CONVERSIÓN A USD")
    for (const [col, title] of COLUMNS) headerCell(ws.getCell(`${col}17`), title)
    ws.getRow(17).height = 32

    const first = 18
    rows.forEach((row, index) => {
        const at = first + index
        const cost = new Decimal(row.quantity).times(row.unitCost)
        const perFinished = row.finishedUnits ? cost.div(row.finishedUnits) : new Decimal(0)
        const usd = rowUsdPerPound(row)
        const values: Record<string, ExcelJS.CellValue> = {
            B: row.rubro, C: row.code, D: row.name, E: row.resourceType, F: row.quantity, G: row.unit, H: row.currency, I: row.unitCost,
            J: { formula: `F${at}*I${at}`, result: r(cost) },
            K: row.finishedUnits, L: row.finishedUnit,
            M: { formula: `IF(K${at}=0,0,J${at}/K${at})`, result: r(perFinished) },
            N: row.rate ?? null,
            O: { formula: `IF(H${at}="${GTQ}",IF(N${at}=0,0,M${at}/N${at}),M${at})`, result: usd },
            P: { formula: `O${at}*${weight}`, result: r(new Decimal(usd).times(header.totalPounds)) },
        }
        for (const [col] of COLUMNS) {
            const cell = ws.getCell(`${col}${at}`)
            cell.value = values[col]
            cell.border = border
            if (index % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } }
            if (row.emphasis) cell.font = { bold: true }
        }
        for (const col of ["F", "K"]) ws.getCell(`${col}${at}`).numFmt = qty
        for (const col of ["I", "J", "M", "O", "P"]) ws.getCell(`${col}${at}`).numFmt = money
        ws.getCell(`N${at}`).numFmt = "0.000000"
    })
    const last = first + rows.length - 1
    const totalRow = last + 1
    const sumUsd = rows.reduce((sum, row) => sum.plus(rowUsdPerPound(row)), new Decimal(0))
    ws.getCell(`B${totalRow}`).value = "Total"
    ws.getCell(`O${totalRow}`).value = { formula: rows.length ? `SUM(O${first}:O${last})` : "0", result: r(sumUsd) }
    ws.getCell(`P${totalRow}`).value = { formula: rows.length ? `SUM(P${first}:P${last})` : "0", result: r(sumUsd.times(header.totalPounds)) }
    for (const col of ["B", "O", "P"]) {
        const cell = ws.getCell(`${col}${totalRow}`)
        cell.font = { bold: true }
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } }
        cell.border = border
        if (col !== "B") cell.numFmt = money
    }

    // Cuadre con la cotización del sistema.
    const check = totalRow + 2
    const systemPerPound = header.totalPounds ? new Decimal(header.quoteTotalUsd).div(header.totalPounds) : new Decimal(0)
    const lines: [string, ExcelJS.CellValue, ExcelJS.CellValue][] = [
        ["Costo total según la cotización del sistema", { formula: `${header.totalPounds ? `${r(header.quoteTotalUsd)}/${weight}` : "0"}`, result: r(systemPerPound) }, r(header.quoteTotalUsd)],
        ["Diferencia hoja − sistema (redondeos a 4 decimales)", { formula: `O${totalRow}-O${check}`, result: r(sumUsd.minus(systemPerPound)) },
            { formula: `P${totalRow}-P${check}`, result: r(sumUsd.times(header.totalPounds).minus(header.quoteTotalUsd)) }],
    ]
    lines.forEach(([label, perPound, total], index) => {
        const at = check + index
        ws.getCell(`B${at}`).value = label
        ws.getCell(`B${at}`).font = { bold: true }
        ws.getCell(`O${at}`).value = perPound
        ws.getCell(`P${at}`).value = total
        ws.getCell(`O${at}`).numFmt = money
        ws.getCell(`P${at}`).numFmt = money
    })

    const notes = check + lines.length + 1
    ws.getCell(`B${notes}`).value = "NOTAS ACLARATORIAS"
    ws.getCell(`B${notes}`).font = { bold: true }
    const texts = [
        "Mano de obra, energía y equipo se expresan por hora (Cantidad 1 HH) y se reparten entre las libras de producto que la línea procesa por hora.",
        "Las unidades terminadas son libras del producto final; la suma de \"USD por lb terminada\" es el costo por libra del producto.",
        "Los costos en quetzales se convierten con el tipo de cambio de su fila (el mismo con que el sistema los calculó).",
        "HH = Hora hombre (a razón de la plantilla) · LBS = Libras · UN = Unidad · KW = Kilovatio.",
    ]
    texts.forEach((text, index) => { ws.getCell(`B${notes + 1 + index}`).value = text })
    return { first, last }
}

function recipeSheet(wb: ExcelJS.Workbook, header: SheetHeader, rows: SheetRow[], range: { first: number; last: number }) {
    const ws = wb.addWorksheet("RECETA")
    ws.getColumn("A").width = 2; ws.getColumn("B").width = 42; ws.getColumn("C").width = 20; ws.getColumn("D").width = 20
    ws.getCell("B1").value = "RESUMEN POR RUBRO DE COSTO"
    ws.getCell("B1").font = { bold: true, size: 14, color: { argb: TITLE } }
    ws.getCell("B2").value = `${header.skuCode} · ${header.productName}`
    headerCell(ws.getCell("B4"), "Rubro de Costo"); headerCell(ws.getCell("C4"), "USD por lb terminada"); headerCell(ws.getCell("D4"), "USD total del pedido")
    const rubros = [...new Set(rows.map(row => row.rubro))]
    const ref = (col: string) => `'${SHEET}'!$${col}$${range.first}:$${col}$${range.last}`
    rubros.forEach((rubro, index) => {
        const at = 5 + index
        const perPound = rows.filter(row => row.rubro === rubro).reduce((sum, row) => sum.plus(rowUsdPerPound(row)), new Decimal(0))
        ws.getCell(`B${at}`).value = rubro
        ws.getCell(`C${at}`).value = { formula: `SUMIF(${ref("B")},B${at},${ref("O")})`, result: r(perPound) }
        ws.getCell(`D${at}`).value = { formula: `SUMIF(${ref("B")},B${at},${ref("P")})`, result: r(perPound.times(header.totalPounds)) }
        for (const col of ["B", "C", "D"]) ws.getCell(`${col}${at}`).border = border
        ws.getCell(`C${at}`).numFmt = money; ws.getCell(`D${at}`).numFmt = money
    })
    const total = 5 + rubros.length
    const sum = rows.reduce((acc, row) => acc.plus(rowUsdPerPound(row)), new Decimal(0))
    ws.getCell(`B${total}`).value = "Total general"
    ws.getCell(`C${total}`).value = { formula: rubros.length ? `SUM(C5:C${total - 1})` : "0", result: r(sum) }
    ws.getCell(`D${total}`).value = { formula: rubros.length ? `SUM(D5:D${total - 1})` : "0", result: r(sum.times(header.totalPounds)) }
    for (const col of ["B", "C", "D"]) {
        const cell = ws.getCell(`${col}${total}`)
        cell.font = { bold: true }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } }; cell.border = border
        if (col !== "B") cell.numFmt = money
    }
}

function templatesSheet(wb: ExcelJS.Workbook, templates: TemplateSheet[]) {
    const ws = wb.addWorksheet("PLANTILLAS")
    const widths: Record<string, number> = { A: 2, B: 14, C: 34, D: 18, E: 20, F: 18, G: 18 }
    for (const [col, width] of Object.entries(widths)) ws.getColumn(col).width = width
    ws.getCell("B1").value = "CÁLCULO DE COSTO POR HORA DE LAS PLANTILLAS"
    ws.getCell("B1").font = { bold: true, size: 14, color: { argb: TITLE } }
    if (!templates.length) { ws.getCell("B3").value = "Este producto no usa plantillas de mano de obra."; return }
    let at = 3
    for (const template of templates) {
        ws.getCell(`B${at}`).value = `${template.code} — ${template.displayName}`
        ws.getCell(`B${at}`).font = { bold: true, size: 12 }
        ws.getCell(`B${at + 1}`).value = `${template.lineName}${template.shift ? ` · Turno ${template.shift}` : ""} · ${template.resourceType === "labor" ? "Recurso Humano" : template.resourceType === "energy" ? "Recurso Energético" : "Equipo"}`
        at += 3
        if (template.positions.length) {
            ["NO. POSICIÓN", "PUESTO", "Salario Mensual", "Prestaciones laborales", "Bono Decreto", "Total mensual"].forEach((title, index) => headerCell(ws.getCell(at, 2 + index), title))
            const start = at + 1
            template.positions.forEach((position, index) => {
                const row = start + index
                ws.getCell(`B${row}`).value = position.code
                ws.getCell(`C${row}`).value = position.jobTitle
                ws.getCell(`D${row}`).value = position.salary
                ws.getCell(`E${row}`).value = position.benefits
                ws.getCell(`F${row}`).value = position.bonus
                ws.getCell(`G${row}`).value = { formula: `SUM(D${row}:F${row})`, result: r(new Decimal(position.salary).plus(position.benefits).plus(position.bonus)) }
                for (const col of ["B", "C", "D", "E", "F", "G"]) ws.getCell(`${col}${row}`).border = border
                for (const col of ["D", "E", "F", "G"]) ws.getCell(`${col}${row}`).numFmt = money
            })
            const end = start + template.positions.length - 1
            const totals = end + 1
            const sum = (key: "salary" | "benefits" | "bonus") => template.positions.reduce((acc, position) => acc.plus(position[key]), new Decimal(0))
            ws.getCell(`B${totals}`).value = "Total"
            ws.getCell(`C${totals}`).value = `${template.positions.length} puestos`
            const columns = [["D", sum("salary")], ["E", sum("benefits")], ["F", sum("bonus")]] as const
            for (const [col, value] of columns) ws.getCell(`${col}${totals}`).value = { formula: `SUM(${col}${start}:${col}${end})`, result: r(value) }
            for (const col of ["B", "C", "D", "E", "F"]) { ws.getCell(`${col}${totals}`).font = { bold: true }; ws.getCell(`${col}${totals}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } } }
            for (const [col] of columns) ws.getCell(`${col}${totals}`).numFmt = money

            // Mismo bloque que "EJEMPLO PLANTILLA": anual → semanas → semanal → horas → factor hora → costo hora.
            const calc = totals + 2
            ws.getCell(`C${calc}`).value = "CÁLCULO DE COSTO X HORA PLANTILLA"
            ws.getCell(`C${calc}`).font = { bold: true }
            const weeks = new Decimal(template.daysPerYear).div(7)
            const labels = ["ANUAL", `# Semanas del año ${template.daysPerYear}/7`, "SEMANAL", "Horas Jornada", "FACTOR HORA SEMANAL"]
            labels.forEach((label, index) => { ws.getCell(`C${calc + 1 + index}`).value = label })
            let hourTotal = new Decimal(0)
            for (const [col, value] of columns) {
                const annual = value.times(12)
                const weekly = annual.div(weeks)
                const hourly = weekly.div(template.weeklyHours)
                hourTotal = hourTotal.plus(hourly)
                ws.getCell(`${col}${calc + 1}`).value = { formula: `${col}${totals}*12`, result: r(annual) }
                ws.getCell(`${col}${calc + 2}`).value = { formula: `${template.daysPerYear}/7`, result: r(weeks) }
                ws.getCell(`${col}${calc + 3}`).value = { formula: `${col}${calc + 1}/${col}${calc + 2}`, result: r(weekly) }
                ws.getCell(`${col}${calc + 4}`).value = template.weeklyHours
                ws.getCell(`${col}${calc + 5}`).value = { formula: `${col}${calc + 3}/${col}${calc + 4}`, result: r(hourly) }
                for (let offset = 1; offset <= 5; offset++) ws.getCell(`${col}${calc + offset}`).numFmt = offset === 4 ? "0.##" : money
            }
            ws.getCell(`C${calc + 6}`).value = "COSTO TOTAL HORA"
            ws.getCell(`C${calc + 6}`).font = { bold: true }
            ws.getCell(`D${calc + 6}`).value = { formula: `SUM(D${calc + 5}:F${calc + 5})`, result: r(hourTotal) }
            ws.getCell(`D${calc + 6}`).numFmt = money
            ws.getCell(`D${calc + 6}`).font = { bold: true }
            at = calc + 8
        }
        const summary: [string, number][] = [["Costo hora de mano de obra guardado en el sistema (Q)", template.storedHourlyGtq]]
        if (template.energy) summary.push([`Energía: ${template.energy.powerKw} kW × Q${template.energy.rateGtqPerKwh}/kWh (Q por hora)`, template.energy.hourlyGtq])
        if (template.depreciationHourlyGtq != null) summary.push(["Depreciación del equipo (Q por hora)", template.depreciationHourlyGtq])
        summary.forEach(([label, value], index) => {
            ws.getCell(`C${at + index}`).value = label
            ws.getCell(`D${at + index}`).value = value
            ws.getCell(`D${at + index}`).numFmt = money
        })
        at += summary.length
        if (template.benefits.length) {
            ws.getCell(`C${at + 1}`).value = "Prestaciones aplicadas"
            ws.getCell(`C${at + 1}`).font = { bold: true }
            template.benefits.forEach((benefit, index) => {
                ws.getCell(`C${at + 2 + index}`).value = benefit.displayName
                ws.getCell(`D${at + 2 + index}`).value = benefit.percentage / 100
                ws.getCell(`D${at + 2 + index}`).numFmt = "0.00%"
                ws.getCell(`E${at + 2 + index}`).value = benefit.basis === "salary_plus_bonus" ? "sobre salario + bono" : "sobre salario"
            })
            at += 2 + template.benefits.length
        }
        at += 2
    }
}

export async function buildTechnicalSheetWorkbook(header: SheetHeader, rows: SheetRow[], templates: TemplateSheet[]): Promise<Buffer> {
    const wb = new ExcelJS.Workbook()
    wb.creator = "LegumexStore"
    wb.created = header.generatedAt
    // Excel recalcula todas las fórmulas al abrir (los resultados guardados son solo para vistas previas).
    wb.calcProperties.fullCalcOnLoad = true
    const range = detailSheet(wb, header, rows)
    recipeSheet(wb, header, rows, range)
    templatesSheet(wb, templates)
    return Buffer.from(await wb.xlsx.writeBuffer())
}
