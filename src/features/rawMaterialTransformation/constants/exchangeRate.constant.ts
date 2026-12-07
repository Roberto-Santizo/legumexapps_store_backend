import Decimal from "decimal.js"

// Tipo de cambio GTQ por USD (decisión del dueño, 2026-11-30): el dólar suele estar entre 7.65 y 8 y
// nunca pasa de 9. Fuera de 7–9 es un error de tecleo (78 en lugar de 7.8) y se rechaza; dentro del
// rango, un cambio mayor al 3 % contra la tasa vigente exige confirmación explícita (7.08 por 7.80).
// Si el quetzal llegara a salir de este rango, se cambia aquí y en el frontend (misma constante).
export const MIN_GTQ_PER_USD = 7
export const MAX_GTQ_PER_USD = 9
export const MAX_GTQ_PER_USD_DECIMALS = 6
export const RATE_CHANGE_CONFIRM_PERCENT = 3

// Variación porcentual absoluta entre la tasa vigente y la nueva (decimal.js, sin error binario).
export function rateChangePercent(previous: number | string, next: number | string): Decimal {
    return new Decimal(next).minus(previous).abs().dividedBy(previous).times(100)
}

export function rateChangeNeedsConfirmation(previous: number | string, next: number | string): boolean {
    return rateChangePercent(previous, next).greaterThan(RATE_CHANGE_CONFIRM_PERCENT)
}
