import z from "zod"

// Validador ÚNICO de números decimales capturados (auditoría de costos, 2026-11-30): un valor que la columna
// no puede guardar exacto se RECHAZA, nunca se redondea en silencio.
// - scale: decimales que guarda la columna DECIMAL(p, scale); más decimales se rechazan.
// - max: tope de la columna (o del negocio, si es menor).
// - NaN: el texto escrito no sobrevivía intacto la conversión a número (parseExactNumber, frontend y
//   importadores): se informa como "demasiados dígitos". Un número que sí es exacto se acepta aunque tenga
//   16 cifras (3333.333333333333, un costo calculado por una transformación).
// - Escala exacta (reauditoría 3): multipleOf tolera colas binarias (1000.3000000000001 = 1000.3 + 0.1 + 0.2 pasaba
//   con 13 decimales y PostgreSQL lo redondeaba). fitsScale exige que el número SEA el de un decimal con `scale`
//   decimales; así se rechaza también 0.30000000000000004 (fórmula de Excel: redondearla en la hoja).
export function fitsScale(value: number, scale: number): boolean {
    return !Number.isFinite(value) || Number(value.toFixed(scale)) === value
}

export function decimalInput(options: { scale: number; max: number; positive?: boolean }) {
    const base = z.number({ error: issue => Number.isNaN(issue.input) ? "errors.decimal_too_many_digits" : undefined }).finite()
    return (options.positive ? base.positive() : base.nonnegative())
        .max(options.max)
        .multipleOf(10 ** -options.scale)
        .refine(value => fitsScale(value, options.scale), { message: "errors.decimal_too_many_digits" })
}

// Costos del catálogo: columnas DECIMAL(24,12); tope de negocio 999,999 USD por unidad de costeo.
export const costAmountSchema = decimalInput({ scale: 12, max: 999_999 })
