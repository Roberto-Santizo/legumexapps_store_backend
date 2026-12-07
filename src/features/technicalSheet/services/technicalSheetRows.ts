import Decimal from "decimal.js"
import type { QuoteCalculation } from "../../pricing/services/quoteCalculation"
import type { OperationSnapshot } from "../../rawMaterialTransformation/schemas/transformationOperation.schema"

// Filas de la HOJA TÉCNICA COSTOS (mismas columnas que la hoja que usa el equipo de costos). Función pura: recibe
// el cálculo de la cotización y los datos de detalle ya cargados, para poder probarla sin base de datos.
//
// Convención de cada fila (igual que el Excel original):
//   Costo = Cantidad × Costo unitario · Costo por unidad terminada = Costo ÷ Unidades terminadas
// Las unidades terminadas son libras de PRODUCTO, así que la suma de "USD por lb terminada" es el costo por libra
// del producto. Las filas por hora (mano de obra, energía) usan Cantidad 1 HH y lb de producto por hora.

export const GTQ = "GTQ" as const
export const USD = "USD" as const

export interface SheetRow {
    rubro: string
    code: string
    name: string
    resourceType: string
    quantity: number
    unit: string
    currency: typeof GTQ | typeof USD
    unitCost: number
    finishedUnits: number
    finishedUnit: string
    // Tipo de cambio de la fila (solo GTQ): el mismo con que el sistema la convirtió.
    rate: number | null
    // Negrita en la hoja (como las filas de mano de obra del Excel original).
    emphasis?: boolean
}

export interface TransformationDetail {
    yieldPercentage: number
    inputCostUsdPerPound: number
    freightUsdPerPound: number
    sourceCode: string
    sourceName: string
    operationSnapshot: OperationSnapshot | null
    costs: { category: string; conceptName: string; costUsdPerProcessedPound: number }[]
}

export interface RawMaterialDetail {
    id: number
    code: string
    displayName: string
    origin: "plant" | "imported"
    costPerUnit: number
    // Gramos por unidad de costeo (lb = 453.59237). Convierte el costo a USD por libra.
    costUnitBaseFactor: number
    transformation: TransformationDetail | null
}

export interface TemplateDetail { id: number; resourceType: "labor" | "equipment" | "energy" }

export interface SheetInput {
    calculation: QuoteCalculation
    totalPounds: number
    gramsPerPound: number
    rawMaterials: Map<number, RawMaterialDetail>
    templates: Map<number, TemplateDetail>
}

const RESOURCE = {
    materials: "Lista de Materiales",
    labor: "Recurso Humano",
    energy: "Recurso Energético",
    equipment: "Equipo",
    manufacturing: "Costo Fabricación",
    distribution: "Costo Distribución",
    sales: "Costo de Ventas",
    other: "Otro costo",
} as const

const TYPE_PREFIX = /^costo\s+(de\s+)?(fabricaci[oó]n|distribuci[oó]n|ventas)\s+/i
// "Costo Fabricación Mano De Obra Indirecta" → "Mano De Obra Indirecta" (columna Rubro de Costo del Excel).
export function rubroFromName(name: string): string {
    const stripped = name.replace(TYPE_PREFIX, "").trim()
    return stripped || name
}

const n = (value: Decimal | number) => new Decimal(value).toNumber()
const TOLERANCE = new Decimal("0.000000001")

function transformationRows(raw: RawMaterialDetail, detail: TransformationDetail, processedPounds: Decimal, share: Decimal, totalPounds: Decimal, templates: Map<number, TemplateDetail>): { rows: SheetRow[]; perProcessedPound: Decimal } {
    const rows: SheetRow[] = []
    const yieldFraction = new Decimal(detail.yieldPercentage).div(100)
    const inputPounds = processedPounds.div(yieldFraction)
    let perProcessed = new Decimal(detail.inputCostUsdPerPound).plus(detail.freightUsdPerPound).div(yieldFraction)
    rows.push({ rubro: "Materia Prima", code: detail.sourceCode, name: detail.sourceName, resourceType: RESOURCE.materials, quantity: n(inputPounds), unit: "LBS",
        currency: USD, unitCost: detail.inputCostUsdPerPound, finishedUnits: n(totalPounds), finishedUnit: "LBS", rate: null })
    if (detail.freightUsdPerPound) rows.push({ rubro: "Flete Materia Prima", code: detail.sourceCode, name: `Flete ${detail.sourceName}`, resourceType: RESOURCE.materials,
        quantity: n(inputPounds), unit: "LBS", currency: USD, unitCost: detail.freightUsdPerPound, finishedUnits: n(totalPounds), finishedUnit: "LBS", rate: null })

    const snapshot = detail.operationSnapshot
    if (snapshot) {
        const rate = Number(snapshot.rate.gtqPerUsd)
        for (const stage of snapshot.stages) {
            // lb de PRODUCTO por hora: la etapa procesa equivalentLbPerHour de esta materia prima, que es share del producto.
            const productPerHour = n(new Decimal(stage.equivalentLbPerHour).div(share))
            const kind = templates.get(stage.templateId)?.resourceType ?? "labor"
            const hourly = new Decimal(stage.hourlyCostGtq)
            perProcessed = perProcessed.plus(hourly.div(stage.equivalentLbPerHour).div(rate))
            // Equipo / energía sin costo propio por hora (el túnel): solo se muestran sus filas de energía y depreciación.
            if (kind === "labor" || !hourly.isZero()) rows.push({ rubro: kind === "labor" ? "Mano De Obra Directa" : kind === "energy" ? "Energía Eléctrica" : "Equipo", code: stage.templateCode, name: stage.templateName,
                resourceType: kind === "labor" ? RESOURCE.labor : kind === "energy" ? RESOURCE.energy : RESOURCE.equipment,
                quantity: 1, unit: "HH", currency: GTQ, unitCost: n(hourly), finishedUnits: productPerHour, finishedUnit: "LBS", rate, emphasis: kind === "labor" })
            if (stage.energy) {
                perProcessed = perProcessed.plus(new Decimal(stage.energy.hourlyCostGtq).div(stage.equivalentLbPerHour).div(rate))
                rows.push({ rubro: "Energía Eléctrica", code: stage.templateCode, name: `Energía ${stage.templateName}`, resourceType: RESOURCE.energy,
                    quantity: stage.energy.powerKw, unit: "KW", currency: GTQ, unitCost: Number(stage.energy.energyRateGtqPerKwh), finishedUnits: productPerHour, finishedUnit: "LBS", rate })
            }
            if (stage.depreciation) {
                perProcessed = perProcessed.plus(new Decimal(stage.depreciation.hourlyCostGtq).div(stage.equivalentLbPerHour).div(rate))
                rows.push({ rubro: "Depreciación", code: stage.templateCode, name: `Depreciación ${stage.templateName}`, resourceType: RESOURCE.equipment,
                    quantity: 1, unit: "HH", currency: GTQ, unitCost: Number(stage.depreciation.hourlyCostGtq), finishedUnits: productPerHour, finishedUnit: "LBS", rate })
            }
        }
    }
    for (const cost of detail.costs) {
        perProcessed = perProcessed.plus(cost.costUsdPerProcessedPound)
        rows.push({ rubro: cost.category === "packaging" ? "Empaque de transformación" : cost.category === "direct_labor" ? "Mano De Obra Directa" : "Otros costos de transformación",
            code: raw.code, name: cost.conceptName, resourceType: RESOURCE.materials, quantity: n(processedPounds), unit: "LBS", currency: USD,
            unitCost: cost.costUsdPerProcessedPound, finishedUnits: n(totalPounds), finishedUnit: "LBS", rate: null })
    }
    return { rows, perProcessedPound: perProcessed }
}

function rawMaterialRows(line: QuoteCalculation["breakdown"]["rawMaterials"][number], input: SheetInput, totalPounds: Decimal): SheetRow[] {
    const raw = input.rawMaterials.get(line.rawMaterialId)
    const quantity = new Decimal(line.quantityPerUnit).times(line.totalUnits)
    const plain: SheetRow = { rubro: "Materia Prima", code: line.code ?? raw?.code ?? "", name: line.displayName, resourceType: RESOURCE.materials,
        quantity: n(quantity), unit: (line.quantityUnit ?? "LBS").toUpperCase(), currency: USD, unitCost: line.unitCost, finishedUnits: n(totalPounds), finishedUnit: "LBS", rate: null }
    if (!raw) return [plain]
    const pounds = quantity.times(raw.costUnitBaseFactor).div(input.gramsPerPound)
    const share = totalPounds.isZero() ? new Decimal(1) : pounds.div(totalPounds)
    const catalogPerPound = new Decimal(line.unitCost).div(raw.costUnitBaseFactor).times(input.gramsPerPound)
    let rows: SheetRow[]
    let decomposed: Decimal
    if (raw.transformation && !share.isZero()) {
        const result = transformationRows(raw, raw.transformation, pounds, share, totalPounds, input.templates)
        rows = result.rows
        decomposed = result.perProcessedPound
    } else {
        // De planta sin transformación o importada (PCI): una sola fila con su costo por libra.
        return [{ ...plain, rubro: raw.origin === "imported" ? "Materia Prima importada (PCI)" : plain.rubro }]
    }
    // Si el desglose no da exactamente el costo de catálogo que usó la cotización, se muestra la diferencia
    // (así la hoja siempre cuadra con la cotización y el encargado ve dónde está el descuadre).
    const gap = catalogPerPound.minus(decomposed)
    if (gap.abs().gt(TOLERANCE)) rows.push({ rubro: "Diferencia con costo de catálogo", code: raw.code, name: `Ajuste ${line.displayName}`, resourceType: RESOURCE.materials,
        quantity: n(pounds), unit: "LBS", currency: USD, unitCost: n(gap), finishedUnits: n(totalPounds), finishedUnit: "LBS", rate: null })
    return rows
}

const typeResource = (costType?: string | null) => costType === "distribution" ? RESOURCE.distribution : costType === "sales" ? RESOURCE.sales
    : costType === "other" ? RESOURCE.other : RESOURCE.manufacturing

export function buildTechnicalSheetRows(input: SheetInput): SheetRow[] {
    const { calculation } = input
    const breakdown = calculation.breakdown
    const totalPounds = new Decimal(input.totalPounds)
    const W = n(totalPounds)
    const rows: SheetRow[] = []
    // Los snapshots viejos pueden no traer todas las listas: lo que falte cuenta como vacío.
    for (const line of breakdown.rawMaterials ?? []) rows.push(...rawMaterialRows(line, input, totalPounds))
    for (const line of breakdown.ingredients ?? []) rows.push({ rubro: "Ingredientes", code: line.code ?? "", name: line.displayName, resourceType: RESOURCE.materials,
        quantity: n(new Decimal(line.quantityPerUnit).times(line.totalUnits)), unit: (line.quantityUnit ?? "").toUpperCase(), currency: USD, unitCost: line.unitCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    for (const line of breakdown.unitMaterials ?? []) rows.push({ rubro: "Bolsa", code: line.code ?? "", name: line.displayName, resourceType: RESOURCE.materials,
        quantity: n(new Decimal(line.quantityPerUnit).times(line.totalUnits)), unit: "UN", currency: USD, unitCost: line.unitCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    for (const line of breakdown.intermediateMaterials ?? []) rows.push({ rubro: "Empaque intermedio", code: line.code ?? "", name: line.displayName, resourceType: RESOURCE.materials,
        quantity: line.packagesNeeded, unit: "UN", currency: USD, unitCost: line.unitCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    for (const line of breakdown.palletMaterials ?? []) rows.push({ rubro: "Paletizado (Caja, Tarima, Film, Esquineros)", code: line.code ?? "", name: line.displayName, resourceType: RESOURCE.materials,
        quantity: n(new Decimal(line.quantityPerPallet).times(line.requestedPallets)), unit: "UN", currency: USD, unitCost: line.unitCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    const repacking = breakdown.repacking
    if (repacking) rows.push({ rubro: "Reempaque", code: repacking.templateCode, name: repacking.templateName, resourceType: RESOURCE.labor, quantity: 1, unit: "HH",
        currency: GTQ, unitCost: repacking.hourlyCostGtq, finishedUnits: repacking.capacityLbPerHour, finishedUnit: "LBS", rate: repacking.gtqPerUsd, emphasis: true })
    for (const line of breakdown.processingCosts ?? []) {
        const gtq = line.currency === "GTQ" && line.valueGtq != null && line.gtqPerUsd
        rows.push({ rubro: rubroFromName(line.displayName), code: line.code ?? "", name: line.displayName, resourceType: typeResource(line.costType),
            quantity: line.totalWeightPounds, unit: "LBS", currency: gtq ? GTQ : USD, unitCost: gtq ? line.valueGtq! : line.value, finishedUnits: W, finishedUnit: "LBS", rate: gtq ? line.gtqPerUsd! : null })
    }
    for (const line of breakdown.palletCosts ?? []) {
        const gtq = line.currency === "GTQ" && line.valueGtq != null && line.gtqPerUsd
        rows.push({ rubro: rubroFromName(line.displayName), code: line.code ?? "", name: line.displayName, resourceType: typeResource(line.costType),
            quantity: line.pallets, unit: "Pallet", currency: gtq ? GTQ : USD, unitCost: gtq ? line.valueGtq! : line.value, finishedUnits: W, finishedUnit: "LBS", rate: gtq ? line.gtqPerUsd! : null })
    }
    if (calculation.transportCost) rows.push({ rubro: "Transporte", code: "", name: breakdown.transport?.displayName || "Transporte", resourceType: RESOURCE.distribution,
        quantity: 1, unit: "Envío", currency: USD, unitCost: calculation.transportCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    if (breakdown.adjustment) rows.push({ rubro: "Ajuste por unidad", code: "", name: "Ajuste manual del producto", resourceType: RESOURCE.other,
        quantity: breakdown.adjustment.totalUnits, unit: "UN", currency: USD, unitCost: breakdown.adjustment.unitCost, finishedUnits: W, finishedUnit: "LBS", rate: null })
    for (const line of breakdown.percentageCosts ?? []) rows.push({ rubro: rubroFromName(line.displayName), code: line.code ?? "", name: `${line.displayName} (${line.value} %)`,
        resourceType: typeResource(line.costType), quantity: line.baseAmount, unit: "USD base", currency: USD, unitCost: n(new Decimal(line.value).div(100)), finishedUnits: W, finishedUnit: "LBS", rate: null })
    return rows
}

// USD por libra terminada de una fila (lo mismo que calcula la fórmula de la hoja).
export function rowUsdPerPound(row: SheetRow): number {
    if (!row.finishedUnits) return 0
    const perUnit = new Decimal(row.quantity).times(row.unitCost).div(row.finishedUnits)
    return n(row.currency === GTQ && row.rate ? perUnit.div(row.rate) : perUnit)
}
