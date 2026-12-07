import { createProcessingCostSchema, updateProcessingCostSchema } from "./processingCost.schema"

// Tests puros de forma de dato con safeParse(...).success, sin mocks.

function validCreateInput() {
    return {
        displayName: "Energía",
        value: 0.15,
        calculationType: "per_weight" as const,
    }
}

describe("createProcessingCostSchema", () => {
    it("acepta un input válido mínimo", () => {
        expect(createProcessingCostSchema.safeParse(validCreateInput()).success).toBe(true)
    })

    it("acepta translations.en.displayName opcional", () => {
        const result = createProcessingCostSchema.safeParse({
            ...validCreateInput(),
            translations: { en: { displayName: "Energy" } },
        })
        expect(result.success).toBe(true)
    })

    describe("displayName", () => {
        it("rechaza si falta displayName", () => {
            const { displayName: _displayName, ...rest } = validCreateInput()
            expect(createProcessingCostSchema.safeParse(rest).success).toBe(false)
        })

        it("rechaza displayName vacío", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), displayName: "" }).success).toBe(false)
        })

        it("rechaza displayName de solo espacios en blanco (trim lo deja vacío)", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), displayName: "   " }).success).toBe(false)
        })
    })

    // "value" alimenta directamente el cálculo: debe rechazarse explícitamente si no es un número válido
    // y no negativo, nunca quedar con un fallback silencioso.
    describe("value -- campo crítico para el cálculo, no puede colar un valor inválido en silencio", () => {
        it("rechaza un value negativo", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: -0.01 }).success).toBe(false)
        })

        it("acepta 0 como value -- mismo criterio que costPerUnit/baseCost/unitCost en el resto del repo (.nonnegative(), no .positive()); un costo adicional en USD 0 es una fila desactivable, no un error de captura", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: 0 }).success).toBe(true)
        })

        it("rechaza value null", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: null }).success).toBe(false)
        })

        it("rechaza si falta value por completo", () => {
            const { value: _value, ...rest } = validCreateInput()
            expect(createProcessingCostSchema.safeParse(rest).success).toBe(false)
        })

        it("rechaza value como texto (\"0.15\") -- debe ser number, no string, a nivel de schema", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: "0.15" }).success).toBe(false)
        })

        it("rechaza value = NaN", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: Number.NaN }).success).toBe(false)
        })

        it("rechaza value = Infinity (no es un costo real)", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value: Number.POSITIVE_INFINITY }).success).toBe(false)
        })
    })

    describe("calculationType -- enum cerrado, ambos valores ('per_weight' y 'percentage') tienen lógica implementada en quote.service.ts", () => {
        it("acepta 'per_weight'", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "per_weight" }).success).toBe(true)
        })

        it("acepta 'percentage'", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "percentage" }).success).toBe(true)
        })

        it("rechaza un calculationType desconocido", () => {
            expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "per_hour" }).success).toBe(false)
        })

        it("rechaza si falta calculationType", () => {
            const { calculationType: _calculationType, ...rest } = validCreateInput()
            expect(createProcessingCostSchema.safeParse(rest).success).toBe(false)
        })
    })

    // Tope de cordura SOLO para calculationType "percentage" (ver MAX_PERCENTAGE_VALUE en
    // processingCost.schema.ts) -- "value" es un campo compartido con "per_weight" (USD/libra, sin
    // techo natural), así que el límite es condicional al tipo, no del campo en general.
    describe("value -- tope de 100 SOLO aplica a calculationType 'percentage', per_weight no tiene techo", () => {
        it("rechaza un value de 'percentage' por encima de 100", () => {
            const result = createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "percentage", value: 100.01 })
            expect(result.success).toBe(false)
        })

        it("acepta un value de 'percentage' de exactamente 100 (borde inclusivo)", () => {
            const result = createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "percentage", value: 100 })
            expect(result.success).toBe(true)
        })

        it("acepta un value de 'percentage' típico (2, para \"Imprevistos\")", () => {
            const result = createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "percentage", value: 2 })
            expect(result.success).toBe(true)
        })

        it("un value de 'per_weight' por encima de 100 SÍ se acepta -- el tope no aplica a ese tipo (es un monto en USD/libra, no un porcentaje)", () => {
            const result = createProcessingCostSchema.safeParse({ ...validCreateInput(), calculationType: "per_weight", value: 500 })
            expect(result.success).toBe(true)
        })

        it("aplica el mismo tope también en el update (partial + refine)", () => {
            const result = updateProcessingCostSchema.safeParse({ value: 150, calculationType: "percentage" })
            expect(result.success).toBe(false)
        })
    })
})

describe("updateProcessingCostSchema -- value/calculationType deben seguir siendo requeridos también al editar", () => {
    // updateXSchema = createXSchema.partial().extend({ campoCritico }): este test falla si
    // updateProcessingCostSchema vuelve a ser un simple .partial() y "value" deja de ser requerido.
    it("rechaza un update que solo trae displayName (sin value ni calculationType)", () => {
        const result = updateProcessingCostSchema.safeParse({ displayName: "Nuevo nombre" })
        expect(result.success).toBe(false)
    })

    it("rechaza un update sin calculationType aunque sí traiga value", () => {
        const result = updateProcessingCostSchema.safeParse({ value: 0.2 })
        expect(result.success).toBe(false)
    })

    it("rechaza un update sin value aunque sí traiga calculationType", () => {
        const result = updateProcessingCostSchema.safeParse({ calculationType: "per_weight" })
        expect(result.success).toBe(false)
    })

    it("acepta un update con solo value + calculationType (displayName es opcional al editar)", () => {
        const result = updateProcessingCostSchema.safeParse({ value: 0.2, calculationType: "per_weight" })
        expect(result.success).toBe(true)
    })

    it("rechaza value negativo también en el update", () => {
        const result = updateProcessingCostSchema.safeParse({ value: -1, calculationType: "per_weight" })
        expect(result.success).toBe(false)
    })
})

describe("columnas de la hoja técnica (código, rubro, tipo de recurso)", () => {
    const base = { displayName: "Costo Fabricación Mano De Obra Indirecta", value: 0.234444, calculationType: "per_weight" as const }

    it("normaliza el código a mayúsculas y acepta rubro y tipo", () => {
        const result = createProcessingCostSchema.parse({ ...base, code: " cf-001 ", costItem: "Mano De Obra Indirecta", costType: "manufacturing" })
        expect(result).toMatchObject({ code: "CF-001", costType: "manufacturing" })
        // "Rubro de costo" se eliminó (2026-12-03): si llega, se descarta.
        expect(result).not.toHaveProperty("costItem")
    })

    it("un código o rubro vacío se guarda como null", () => {
        expect(createProcessingCostSchema.parse({ ...base, code: "" })).toMatchObject({ code: null })
    })

    it("rechaza códigos con espacios o símbolos", () => {
        expect(createProcessingCostSchema.safeParse({ ...base, code: "CF 001" }).success).toBe(false)
        expect(createProcessingCostSchema.safeParse({ ...base, code: "CF_001" }).success).toBe(false)
    })

    it("rechaza un tipo de recurso desconocido", () => {
        expect(createProcessingCostSchema.safeParse({ ...base, costType: "unrecognized" }).success).toBe(false)
    })
})

// Precisión (decisión del dueño, 2026-11-30): hasta 12 decimales, más se rechaza; nunca se redondea en silencio.
describe("cost precision", () => {
    it.each([0.00004, 0.000000000001, 0.18521076, 1590.1398744, 0.123456789012])("accepts %p (fits the 12-decimal column)", value => {
        expect(createProcessingCostSchema.safeParse({ ...validCreateInput(), value }).success).toBe(true)
        expect(updateProcessingCostSchema.safeParse({ ...validCreateInput(), value }).success).toBe(true)
    })
    it.each([0.0000000000001, 0.1234567890123])("rejects %p instead of rounding it", value => {
        const result = createProcessingCostSchema.safeParse({ ...validCreateInput(), value })
        expect(result.success).toBe(false)
        expect(result.error?.issues[0]).toMatchObject({ code: "not_multiple_of", path: ["value"] })
    })
})
