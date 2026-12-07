import { parseExactNumber, zodIssueKey } from "./exactNumber.util"
import { costAmountSchema } from "../schemas/decimalInput.schema"

// A4 de las re-auditorías: un texto que no sobrevive intacto la conversión se rechaza; uno exacto se acepta.
test("text that loses digits becomes NaN and is rejected with a clear message; exact text is kept", () => {
    expect(Number.isNaN(parseExactNumber("99999.123456789012"))).toBe(true)
    expect(Number.isNaN(parseExactNumber("1000.00000000000001"))).toBe(true)
    expect(parseExactNumber("3333.333333333333")).toBe(3333.333333333333)
    expect(parseExactNumber("0.226686851649")).toBe(0.226686851649)
    expect(parseExactNumber("7.80")).toBe(7.8)
    expect(parseExactNumber("1e-7")).toBe(1e-7)
    expect(parseExactNumber(12.5)).toBe(12.5)
    const result = costAmountSchema.safeParse(parseExactNumber("99999.123456789012"))
    expect(result.success).toBe(false)
    expect(zodIssueKey(result.error!.issues[0])).toEqual({ key: "errors.decimal_too_many_digits" })
})
