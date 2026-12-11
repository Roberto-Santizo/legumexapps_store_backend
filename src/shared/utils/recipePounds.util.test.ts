import Decimal from "decimal.js"
import { boxWeightPounds, recipePoundsCheck, recipeRowPercentage } from "./recipePounds.util"

// PTC1240170 (fórmula real): caja de 6 bolsas de 3 lb = 18 lb; 1.44 + 3.6 + 5.4 + 7.56 = 18.
const bag3lbGrams = "1360.77711"
const formula = [1.44, 3.6, 5.4, 7.56].map(poundsPerBox => ({ poundsPerBox }))

test("el peso de la caja sale de unidades por caja × peso neto, en libras exactas", () => {
    expect(boxWeightPounds(6, bag3lbGrams)!.toNumber()).toBe(18)
    expect(boxWeightPounds(0, bag3lbGrams)).toBeNull()
    expect(boxWeightPounds(6, null)).toBeNull()
})

test("el % del peso neto se deriva sin redondear y la fórmula suma 100 %", () => {
    const percentages = formula.map(row => recipeRowPercentage(row, 6, bag3lbGrams)!)
    expect(percentages.map(value => value.toNumber())).toEqual([8, 20, 30, 42])
    expect(percentages.reduce((sum, value) => sum.plus(value), new Decimal(0)).toNumber()).toBe(100)
})

test("las libras por unidad cotizadas dan exactamente las de la fórmula: % × peso neto × unidades por caja", () => {
    const percentage = recipeRowPercentage({ poundsPerBox: 1.44 }, 6, bag3lbGrams)!
    const gramsPerUnit = percentage.dividedBy(100).times(bag3lbGrams)
    expect(gramsPerUnit.times(6).dividedBy("453.59237").toNumber()).toBe(1.44)
})

test("una fila anterior sin libras conserva su % guardado", () => {
    expect(recipeRowPercentage({ poundsPerBox: null, percentage: "40.00" }, 6, bag3lbGrams)!.toNumber()).toBe(40)
})

test("receta en libras sin peso de caja no da % (no se inventa)", () => {
    expect(recipeRowPercentage({ poundsPerBox: 1 }, 6, 0)).toBeNull()
})

test("revisión de la suma contra el peso de la caja, con tolerancia de 0.5 %", () => {
    expect(recipePoundsCheck(formula, 6, bag3lbGrams)).toMatchObject({ matches: true })
    const short = recipePoundsCheck(formula.slice(1), 6, bag3lbGrams)
    expect(short.matches).toBe(false)
    expect(short.totalPounds.toNumber()).toBe(16.56)
    expect(recipePoundsCheck([{ poundsPerBox: 17.92 }], 6, bag3lbGrams).matches).toBe(true)
    expect(recipePoundsCheck([{ poundsPerBox: 17.9 }], 6, bag3lbGrams).matches).toBe(false)
})
