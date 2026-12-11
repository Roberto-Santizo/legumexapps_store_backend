import Decimal from "decimal.js"

// Recetas de productos definidos por CAJA y en LIBRAS, como la fórmula del sistema de Legumex (2026-12-10):
// cada materia prima guarda sus libras por caja y el % del peso neto se DERIVA sin redondear, con el SKU
// (unidades por caja × peso neto). Filas antiguas sin libras conservan su % guardado.

export const GRAMS_PER_POUND = new Decimal("453.59237")

// Diferencia aceptada entre la suma de la receta y el peso de la caja: la misma de los % (0.5 puntos).
export const RECIPE_TOLERANCE_PERCENT = new Decimal("0.5")

type Numeric = number | string | null | undefined

export interface RecipeRowAmount {
    poundsPerBox?: Numeric
    percentage?: Numeric
}

export function hasPounds(row: RecipeRowAmount): boolean {
    return row.poundsPerBox !== null && row.poundsPerBox !== undefined && row.poundsPerBox !== ""
}

// Peso neto de una caja en libras: unidades por caja × gramos por unidad ÷ 453.59237.
export function boxWeightPounds(bagsPerBox: Numeric, netWeightGrams: Numeric): Decimal | null {
    const units = new Decimal(bagsPerBox ?? 0), grams = new Decimal(netWeightGrams ?? 0)
    if (!units.isFinite() || !grams.isFinite() || units.lte(0) || grams.lte(0)) return null
    return units.times(grams).dividedBy(GRAMS_PER_POUND)
}

// % del peso neto de la fila. Libras: lb por caja ÷ peso de la caja × 100 (exacto). Sin libras: el % guardado.
// null si la fila está en libras y el SKU no tiene unidades por caja o peso neto.
export function recipeRowPercentage(row: RecipeRowAmount, bagsPerBox: Numeric, netWeightGrams: Numeric): Decimal | null {
    if (!hasPounds(row)) return new Decimal(row.percentage ?? 0)
    const box = boxWeightPounds(bagsPerBox, netWeightGrams)
    return box ? new Decimal(row.poundsPerBox as number | string).dividedBy(box).times(100) : null
}

// Suma de libras de la receta comparada con el peso de la caja, para mensajes claros ("17.5 de 18 lb").
export function recipePoundsCheck(rows: RecipeRowAmount[], bagsPerBox: Numeric, netWeightGrams: Numeric):
    { totalPounds: Decimal; boxPounds: Decimal | null; matches: boolean } {
    const totalPounds = rows.filter(hasPounds).reduce((sum, row) => sum.plus(row.poundsPerBox as number | string), new Decimal(0))
    const boxPounds = boxWeightPounds(bagsPerBox, netWeightGrams)
    const matches = boxPounds !== null && totalPounds.dividedBy(boxPounds).times(100).minus(100).abs().lte(RECIPE_TOLERANCE_PERCENT)
    return { totalPounds, boxPounds, matches }
}

// Libras para mostrar: hasta 4 decimales, sin ceros de más.
export function displayPounds(value: Decimal): number {
    return value.toDecimalPlaces(4).toNumber()
}
