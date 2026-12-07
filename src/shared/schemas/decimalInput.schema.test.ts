import { costAmountSchema, decimalInput } from "./decimalInput.schema"

// Casos de la auditoría de Codex (2026-11-30): nada se redondea en silencio.
test("rejects the decimal each column would drop (A1-A3)", () => {
    const cases: [number, number, number, number][] = [[2, 100, 0.12, 0.12345], [4, 100, 45.1234, 45.12345], [4, 9_999_999_999, 0.1235, 0.12345], [8, 1_000_000, 0.12345678, 0.123456789], [12, 999_999, 1e-12, 1e-13]]
    for (const [scale, max, ok, tooPrecise] of cases) {
        const schema = decimalInput({ scale, max, positive: true })
        expect(schema.safeParse(ok).success).toBe(true)
        expect(schema.safeParse(tooPrecise).success).toBe(false)
    }
})

test("rejects values above the column/business maximum", () => {
    expect(costAmountSchema.safeParse(999_999).success).toBe(true)
    expect(costAmountSchema.safeParse(1_000_000_000_000).success).toBe(false)
    expect(decimalInput({ scale: 2, max: 99_999_999.99, positive: true }).safeParse(100_000_000).success).toBe(false)
})

test("an exact number is accepted even with 16 significant digits; NaN (lossy text) gets a clear message", () => {
    // 3333.333333333333 es el costo que una transformación guarda (100 ÷ 3 %): editar su nombre no debe rechazarse.
    expect(costAmountSchema.safeParse(3333.333333333333).success).toBe(true)
    // Reauditoría 3 (R4): un número que NO es el de un decimal de 12 cifras se rechaza aunque multipleOf lo tolere;
    // PostgreSQL lo redondearía en silencio. Incluye la fórmula de Excel 0.1+0.2 (se redondea en la hoja).
    expect(costAmountSchema.safeParse(0.30000000000000004).success).toBe(false)
    expect(costAmountSchema.safeParse(1000 + 0.1 + 0.2).success).toBe(false)
    expect(costAmountSchema.safeParse(0.12345678901200001).success).toBe(false)
    // Un costo guardado con 12 decimales que, leído como Number, se escribe con 13 cifras sigue siendo válido.
    expect(costAmountSchema.safeParse(Number("1234.123456789012")).success).toBe(true)
    expect(costAmountSchema.safeParse(Number("0.000000000001")).success).toBe(true)
    expect(costAmountSchema.safeParse(0.1234567890123).success).toBe(false)
    const result = costAmountSchema.safeParse(Number.NaN)
    expect(result.success).toBe(false)
    expect(result.error?.issues[0].message).toBe("errors.decimal_too_many_digits")
})
