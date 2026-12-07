import { Op } from "sequelize"
import Decimal from "decimal.js"
import Quote from "../../quote/models/Quote.model"
import Salesperson from "../../salesperson/models/Salesperson.model"
import User from "../../accessControl/user/models/User.model"
import ProductVariant from "../../product/models/ProductVariant.model"
import Product from "../../product/models/Product.model"
import ProductTranslation from "../../product/models/ProductTranslation.model"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import RawMaterialTranslation from "../../rawMaterial/models/RawMaterialTranslation.model"
import { toDecimal, roundMoney, sumMoney } from "../../../shared/utils/money.util"
import { approvedQuoteProfits, type ApprovedQuoteProfit } from "../../quoteReview/services/approvedQuoteProfits"
import { ContentLanguage, DEFAULT_CONTENT_LANGUAGE, pickTranslatedName } from "../../../shared/utils/translation.util"
import {
    businessDayKey,
    businessDayRangeFilter,
    businessWeekKey,
    inclusiveDaySpan,
} from "../../../shared/utils/businessTime.util"

const MAX_DAILY_BUCKETS = 62
const TOP_LIST_LIMIT = 8
interface RawMaterialSnapshotLine {
    rawMaterialId: number
    displayName: string
    lineTotal: number
}
interface QuoteBreakdownSnapshot {
    rawMaterials?: RawMaterialSnapshotLine[]
}

// Valores (decisión del dueño, 2026-11-30): "revenue" = PRECIO FINAL aprobado al cliente (ganancia incluida,
// en centavos); "cost" = costo interno de todas las cotizaciones guardadas. Una cotización aún no aprobada
// suma costo y cantidad, pero no precio (no lo tiene).
interface DashboardOverview {
    totalQuotes: number
    approvedQuotes: number
    pendingQuotes: number
    totalRevenue: number
    totalCost: number
    totalProfit: number
    totalPallets: number
    totalUnits: number
    uniqueSalespeople: number
    averageQuoteValue: number
}

interface DashboardTrendPoint {
    bucketStart: string
    count: number
    revenue: number
    cost: number
}

interface DashboardTopProduct {
    productId: number | null
    productDisplayName: string
    quoteCount: number
    totalUnits: number
    totalPallets: number
    totalRevenue: number
    totalCost: number
}

// Autor de las cotizaciones: un representante o, si la guardó el cotizador del admin, el usuario staff
// (salespersonId null, userId con valor, isAdmin true).
interface DashboardTopSalesperson {
    salespersonId: number | null
    userId: number | null
    isAdmin: boolean
    name: string
    companyName: string | null
    email: string | null
    quoteCount: number
    totalPallets: number
    totalRevenue: number
    totalCost: number
}

interface DashboardTopRawMaterial {
    rawMaterialId: number
    displayName: string
    quoteCount: number
    totalCost: number
}

interface DashboardSummary {
    // Días "YYYY-MM-DD" en hora de Guatemala, tal como llegaron en el query.
    range: { startDate: string | null; endDate: string | null }
    overview: DashboardOverview
    trend: DashboardTrendPoint[]
    trendGranularity: "day" | "week"
    // Ordenado por precio final aprobado y luego por costo cotizado, NO por unidades: sumar bolsas de
    // presentaciones distintas (500 g vs 2 kg) no es comparable. Alimenta la lista y la dona.
    topProducts: DashboardTopProduct[]
    topSalespeople: DashboardTopSalesperson[]
    topRawMaterials: DashboardTopRawMaterial[]
}

// Precio final aprobado de cada cotización por id (sin aprobación = no está en el mapa).
type ApprovedPrices = Map<number, ApprovedQuoteProfit>
const finalPriceOf = (quote: Quote, approved: ApprovedPrices) => approved.get(quote.id)?.finalPrice ?? 0

function buildOverview(quotes: Quote[], approved: ApprovedPrices): DashboardOverview {
    const totalQuotes = quotes.length
    const approvedInRange = quotes.filter(quote => approved.has(quote.id))
    const totalRevenue = sumMoney(approvedInRange.map(quote => finalPriceOf(quote, approved)))
    const totalCost = sumMoney(quotes.map(quote => Number(quote.totalCost)))
    const totalProfit = sumMoney(approvedInRange.map(quote => approved.get(quote.id)!.profitTotal))
    const totalPallets = quotes.reduce((sum, quote) => sum + Number(quote.requestedPallets), 0)
    const totalUnits = quotes.reduce((sum, quote) => sum + Number(quote.totalUnits), 0)
    // Solo representantes: las cotizaciones guardadas por el admin suman al total, no a este conteo.
    const uniqueSalespeople = new Set(quotes.flatMap(quote => quote.salespersonId == null ? [] : [quote.salespersonId])).size

    return {
        totalQuotes,
        approvedQuotes: approvedInRange.length,
        pendingQuotes: totalQuotes - approvedInRange.length,
        totalRevenue,
        totalCost,
        totalProfit,
        totalPallets,
        totalUnits,
        uniqueSalespeople,
        // Promedio del precio final de las cotizaciones aprobadas (las pendientes no tienen precio).
        averageQuoteValue: approvedInRange.length > 0 ? roundMoney(toDecimal(totalRevenue).dividedBy(approvedInRange.length)) : 0,
    }
}

// `quotes` es el MISMO conjunto ya filtrado por rango que usa el resto del resumen. El largo del
// rango (y con él la granularidad) sale de los días pedidos; un extremo abierto se completa con la
// cotización más antigua/reciente. Días y semanas se cuentan en hora de Guatemala.
function buildTrend(
    quotes: Quote[],
    approved: ApprovedPrices,
    startDate?: string,
    endDate?: string
): { granularity: "day" | "week"; points: DashboardTrendPoint[] } {
    if (quotes.length === 0) return { granularity: "day", points: [] }

    const createdAts = quotes.map(quote => new Date(quote.get("createdAt") as Date))
    const timestamps = createdAts.map(createdAt => createdAt.getTime())
    const firstDay = startDate ?? businessDayKey(new Date(Math.min(...timestamps)))
    const lastDay = endDate ?? businessDayKey(new Date(Math.max(...timestamps)))
    const spanDays = Math.max(1, inclusiveDaySpan(firstDay, lastDay))
    const granularity: "day" | "week" = spanDays > MAX_DAILY_BUCKETS ? "week" : "day"
    const buckets = new Map<string, { count: number; revenue: Decimal; cost: Decimal }>()
    quotes.forEach((quote, index) => {
        const createdAt = createdAts[index]
        const key = granularity === "week" ? businessWeekKey(createdAt) : businessDayKey(createdAt)
        const bucket = buckets.get(key) ?? { count: 0, revenue: new Decimal(0), cost: new Decimal(0) }
        bucket.count += 1
        bucket.revenue = bucket.revenue.plus(finalPriceOf(quote, approved))
        bucket.cost = bucket.cost.plus(quote.totalCost)
        buckets.set(key, bucket)
    })

    const points = Array.from(buckets.entries())
        .map(([bucketStart, value]) => ({ bucketStart, count: value.count, revenue: roundMoney(value.revenue), cost: roundMoney(value.cost) }))
        .sort((a, b) => a.bucketStart.localeCompare(b.bucketStart))

    return { granularity, points }
}

type ProductAccumulator = Omit<DashboardTopProduct, "totalRevenue" | "totalCost"> & { totalRevenue: Decimal; totalCost: Decimal }
// Ranking: primero precio final aprobado y, a igualdad (p. ej. todo pendiente), costo cotizado.
const byValue = (a: { totalRevenue: number; totalCost: number }, b: { totalRevenue: number; totalCost: number }) => b.totalRevenue - a.totalRevenue || b.totalCost - a.totalCost

// El nombre que queda aquí es el del snapshot más reciente -- solo el respaldo si el producto ya no se
// encuentra; applyLiveProductNames lo reemplaza por el nombre vivo del catálogo.
function groupProductsByRealId(quotes: Quote[], approved: ApprovedPrices): DashboardTopProduct[] {
    const byProduct = new Map<number | string, ProductAccumulator>()

    for (const quote of quotes) {
        const productId = quote.quotedVariant?.parentProduct?.id ?? null
        const key = productId ?? `name:${quote.productDisplayName}`
        const entry = byProduct.get(key) ?? {
            productId,
            productDisplayName: quote.productDisplayName,
            quoteCount: 0,
            totalUnits: 0,
            totalPallets: 0,
            totalRevenue: new Decimal(0),
            totalCost: new Decimal(0),
        }
        entry.productDisplayName = quote.productDisplayName
        entry.quoteCount += 1
        entry.totalUnits += Number(quote.totalUnits)
        entry.totalPallets += Number(quote.requestedPallets)
        entry.totalRevenue = entry.totalRevenue.plus(finalPriceOf(quote, approved))
        entry.totalCost = entry.totalCost.plus(quote.totalCost)
        byProduct.set(key, entry)
    }

    return Array.from(byProduct.values()).map(entry => ({ ...entry, totalRevenue: roundMoney(entry.totalRevenue), totalCost: roundMoney(entry.totalCost) }))
}

function buildTopProducts(quotes: Quote[], approved: ApprovedPrices): DashboardTopProduct[] {
    return groupProductsByRealId(quotes, approved)
        .sort(byValue)
        .slice(0, TOP_LIST_LIMIT)
}

type SalespersonAccumulator = Omit<DashboardTopSalesperson, "totalRevenue" | "totalCost"> & { totalRevenue: Decimal; totalCost: Decimal }

function authorEntry(quote: Quote): { key: string; entry: SalespersonAccumulator } | null {
    const base = { quoteCount: 0, totalPallets: 0, totalRevenue: new Decimal(0), totalCost: new Decimal(0) }
    const salesperson = quote.quotingSalesperson
    if (salesperson) {
        return {
            key: `salesperson:${salesperson.id}`,
            entry: { salespersonId: salesperson.id, userId: null, isAdmin: false, name: salesperson.name, companyName: salesperson.companyName ?? null, email: salesperson.email, ...base },
        }
    }
    const user = quote.quotingUser
    if (user) {
        return {
            key: `user:${user.id}`,
            entry: { salespersonId: null, userId: user.id, isAdmin: true, name: user.name, companyName: null, email: null, ...base },
        }
    }
    return null
}

function buildTopSalespeople(quotes: Quote[], approved: ApprovedPrices): DashboardTopSalesperson[] {
    const bySalesperson = new Map<string, SalespersonAccumulator>()

    for (const quote of quotes) {
        const author = authorEntry(quote)
        if (!author) continue

        const entry = bySalesperson.get(author.key) ?? author.entry
        entry.quoteCount += 1
        entry.totalPallets += Number(quote.requestedPallets)
        entry.totalRevenue = entry.totalRevenue.plus(finalPriceOf(quote, approved))
        entry.totalCost = entry.totalCost.plus(quote.totalCost)
        bySalesperson.set(author.key, entry)
    }

    return Array.from(bySalesperson.values())
        .map(entry => ({ ...entry, totalRevenue: roundMoney(entry.totalRevenue), totalCost: roundMoney(entry.totalCost) }))
        .sort(byValue)
        .slice(0, TOP_LIST_LIMIT)
}


type RawMaterialAccumulator = Omit<DashboardTopRawMaterial, "totalCost"> & { totalCost: Decimal }

function buildTopRawMaterials(quotes: Quote[]): DashboardTopRawMaterial[] {
    const byRawMaterial = new Map<number, RawMaterialAccumulator>()

    for (const quote of quotes) {
        const breakdown = quote.breakdown as unknown as QuoteBreakdownSnapshot
        for (const line of breakdown?.rawMaterials ?? []) {
            const entry = byRawMaterial.get(line.rawMaterialId) ?? {
                rawMaterialId: line.rawMaterialId,
                displayName: line.displayName,
                quoteCount: 0,
                totalCost: new Decimal(0),
            }
            entry.displayName = line.displayName
            entry.quoteCount += 1
            entry.totalCost = entry.totalCost.plus(line.lineTotal)
            byRawMaterial.set(line.rawMaterialId, entry)
        }
    }

    return Array.from(byRawMaterial.values())
        .map(entry => ({ ...entry, totalCost: roundMoney(entry.totalCost) }))
        .sort((a, b) => b.totalCost - a.totalCost)
        .slice(0, TOP_LIST_LIMIT)
}

// Nombres VIVOS del catálogo, en el idioma del admin, para las filas ya rankeadas. El snapshot guarda el
// nombre en el idioma de quien cotizó (un panel en español podía mostrar "Pineapple chunks"). Una
// consulta por id, solo de los ids del ranking (máximo TOP_LIST_LIMIT), sin filtrar por isActive (un
// producto desactivado sigue teniendo nombre). Solo cambia nombres: nunca montos ni el orden.
async function applyLiveProductNames(
    products: DashboardTopProduct[],
    language: ContentLanguage
): Promise<DashboardTopProduct[]> {
    const ids = products.map(product => product.productId).filter((id): id is number => id !== null)
    if (ids.length === 0) return products

    const rows = await Product.findAll({
        where: { id: { [Op.in]: ids } },
        attributes: ["id", "displayName"],
        include: [{ model: ProductTranslation, as: "translations", attributes: ["language", "displayName"] }],
    })
    const liveNames = new Map(rows.map(row => [row.id, pickTranslatedName(row.displayName, row.translations, language)]))

    return products.map(product => {
        const liveName = product.productId !== null ? liveNames.get(product.productId) : undefined
        return liveName ? { ...product, productDisplayName: liveName } : product
    })
}

// Mismo criterio que applyLiveProductNames, por rawMaterialId.
async function applyLiveRawMaterialNames(
    rawMaterials: DashboardTopRawMaterial[],
    language: ContentLanguage
): Promise<DashboardTopRawMaterial[]> {
    if (rawMaterials.length === 0) return rawMaterials

    const rows = await RawMaterial.findAll({
        where: { id: { [Op.in]: rawMaterials.map(rawMaterial => rawMaterial.rawMaterialId) } },
        attributes: ["id", "displayName"],
        include: [{ model: RawMaterialTranslation, as: "translations", attributes: ["language", "displayName"] }],
    })
    const liveNames = new Map(rows.map(row => [row.id, pickTranslatedName(row.displayName, row.translations, language)]))

    return rawMaterials.map(rawMaterial => {
        const liveName = liveNames.get(rawMaterial.rawMaterialId)
        return liveName ? { ...rawMaterial, displayName: liveName } : rawMaterial
    })
}

// startDate/endDate: días "YYYY-MM-DD" en hora de Guatemala (ver dashboard.schema.ts). `language`: el
// del admin (Accept-Language), solo para los nombres de productos y materias primas.
async function getSummary(
    startDate?: string,
    endDate?: string,
    language: ContentLanguage = DEFAULT_CONTENT_LANGUAGE
): Promise<DashboardSummary> {
    const createdAtFilter = businessDayRangeFilter(startDate, endDate)

    const quotes = await Quote.findAll({
        where: createdAtFilter ? { createdAt: createdAtFilter } : {},
        include: [
            { model: Salesperson, as: "quotingSalesperson", attributes: ["id", "name", "companyName", "email"] },
            { model: User, as: "quotingUser", attributes: ["id", "name"] },
            {
                model: ProductVariant,
                as: "quotedVariant",
                attributes: ["id"],
                include: [{ model: Product, as: "parentProduct", attributes: ["id"] }],
            },
        ],
        order: [["createdAt", "ASC"]],
    })

    const approved = await approvedQuoteProfits("fixed")
    const trend = buildTrend(quotes, approved, startDate, endDate)
    const [topProducts, topRawMaterials] = await Promise.all([
        applyLiveProductNames(buildTopProducts(quotes, approved), language),
        applyLiveRawMaterialNames(buildTopRawMaterials(quotes), language),
    ])

    return {
        range: { startDate: startDate ?? null, endDate: endDate ?? null },
        overview: buildOverview(quotes, approved),
        trend: trend.points,
        trendGranularity: trend.granularity,
        topProducts,
        topSalespeople: buildTopSalespeople(quotes, approved),
        topRawMaterials,
    }
}

export const dashboardService = {
    getSummary,
}
