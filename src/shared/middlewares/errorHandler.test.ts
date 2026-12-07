import { z } from "zod"
import { ValidationError as SequelizeValidationError, UniqueConstraintError, DatabaseError } from "sequelize"
import { Request, Response, NextFunction } from "express"
import { errorHandler } from "./errorHandler"
import { AppError, ExcelImportParseError, NotFoundError } from "../errors/AppError"

function fakeRes(): Response {
    const res = {} as Response
    res.status = jest.fn().mockReturnValue(res)
    res.json = jest.fn().mockReturnValue(res)
    return res
}

function fakeReq(): Request {
    // req.t normalmente lo inyecta i18next-http-middleware -- acá devolvemos la key tal cual
    // para poder aseverar qué mensaje/params eligió errorHandler, sin depender de traducciones reales.
    return { t: jest.fn((key: string) => key) } as unknown as Request
}

const next = jest.fn() as unknown as NextFunction

describe("errorHandler", () => {
    let consoleErrorSpy: jest.SpiedFunction<typeof console.error>

    beforeEach(() => {
        consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {})
    })

    afterEach(() => {
        consoleErrorSpy.mockRestore()
    })

    it("mapea AppError a su statusCode y traduce la key con sus params", () => {
        const req = fakeReq()
        const res = fakeRes()

        errorHandler(new AppError(422, "errors.pallet_not_configured"), req, res, next)

        expect(res.status).toHaveBeenCalledWith(422)
        expect(res.json).toHaveBeenCalledWith({ message: "errors.pallet_not_configured" })
    })

    it("retains parser causes and returns only a controlled 422 message without an expected-error stack", () => {
        const cause = new TypeError("Cannot read properties of undefined (reading 'sheets')")
        const res = fakeRes()
        const error = new ExcelImportParseError(cause, new Error("Fallback failed"))
        errorHandler(error, fakeReq(), res, next)
        expect(error.cause).toBe(cause)
        expect(consoleErrorSpy).not.toHaveBeenCalled()
        expect(res.status).toHaveBeenCalledWith(422)
        expect(res.json).toHaveBeenCalledWith({ message: "errors.bulk_import_unreadable_xlsx" })
    })

    it("resuelve el nombre del recurso en NotFoundError antes de traducir el mensaje final", () => {
        const req = fakeReq()
        const res = fakeRes()

        errorHandler(new NotFoundError("Quote", 5), req, res, next)

        expect(res.status).toHaveBeenCalledWith(404)
        // req.t se llama primero para resolver "resources.Quote" y ese resultado se mete
        // como param al traducir "errors.not_found" -- confirma que no se manda el id crudo sin traducir el recurso.
        expect(req.t).toHaveBeenCalledWith("resources.Quote", { defaultValue: "Quote" })
        expect(req.t).toHaveBeenCalledWith("errors.not_found", expect.objectContaining({ resource: "resources.Quote", id: 5 }))
    })

    it("mapea ZodError a 400 con el detalle de cada issue", () => {
        const req = fakeReq()
        const res = fakeRes()
        const parseResult = z.object({ pallets: z.number() }).safeParse({ pallets: "not-a-number" })

        errorHandler(parseResult.error, req, res, next)

        expect(res.status).toHaveBeenCalledWith(400)
        const payload = (res.json as jest.Mock).mock.calls[0][0]
        expect(payload.message).toBe("errors.validation")
        expect(payload.details).toHaveLength(1)
        expect(payload.details[0].path).toBe("pallets")
    })

    it("mapea UniqueConstraintError a 409", () => {
        const req = fakeReq()
        const res = fakeRes()
        const error = new UniqueConstraintError({ errors: [{ message: "email must be unique" } as never] })

        errorHandler(error, req, res, next)

        expect(res.status).toHaveBeenCalledWith(409)
        const payload = (res.json as jest.Mock).mock.calls[0][0]
        expect(payload.message).toBe("errors.unique_constraint")
        expect(payload.details).toEqual(["errors.unique_constraint"])
        expect(JSON.stringify(payload)).not.toContain("email")
    })

    it("mapea SequelizeValidationError (no unique) a 400", () => {
        const req = fakeReq()
        const res = fakeRes()
        const error = new SequelizeValidationError("Validation error", [{ message: "netWeightGrams cannot be null" } as never])

        errorHandler(error, req, res, next)

        expect(res.status).toHaveBeenCalledWith(400)
        const payload = (res.json as jest.Mock).mock.calls[0][0]
        expect(payload.details).toEqual(["errors.validation"])
        expect(JSON.stringify(payload)).not.toContain("netWeightGrams")
    })

    it("cualquier error no reconocido cae a 500 genérico y se loguea server-side, sin filtrar detalles internos al cliente", () => {
        const req = fakeReq()
        const res = fakeRes()

        errorHandler(new Error("algo explotó con detalles internos sensibles"), req, res, next)

        expect(res.status).toHaveBeenCalledWith(500)
        expect(res.json).toHaveBeenCalledWith({ message: "errors.internal" })
        expect(consoleErrorSpy).toHaveBeenCalled()
        expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain("detalles internos sensibles")
    })
})

test.each(["development", "production"])("database diagnostics expose no SQL, secrets or row values in %s", mode => {
    const previous = process.env.NODE_ENV
    const log = jest.spyOn(console, "error").mockImplementation(() => {})
    process.env.NODE_ENV = mode
    try {
        const secret = "synthetic-sensitive-value"
        const parent = Object.assign(new Error(secret), { code: "23502", table: "juices", column: "pricePerPound", sql: secret, detail: secret, parameters: [secret] })
        const res = fakeRes()
        errorHandler(new DatabaseError(parent), fakeReq(), res, next)
        expect(res.status).toHaveBeenCalledWith(500)
        expect(res.json).toHaveBeenCalledWith({ message: "errors.internal" })
        if (mode === "development") expect(log).toHaveBeenCalledWith("Local database request failed", { code: "23502", table: "juices", column: "pricePerPound" })
        else expect(log).not.toHaveBeenCalledWith("Local database request failed", expect.anything())
        expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
    } finally {
        if (previous === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = previous
        log.mockRestore()
    }
})

test("unsafe database diagnostic identifiers are suppressed", () => {
    const previous = process.env.NODE_ENV
    const log = jest.spyOn(console, "error").mockImplementation(() => {})
    process.env.NODE_ENV = "development"
    try {
        const parent = Object.assign(new Error("suppressed"), { sql: "suppressed", code: "not-a-code-secret", table: "postgres://secret", column: "value with spaces" })
        errorHandler(new DatabaseError(parent), fakeReq(), fakeRes(), next)
        expect(log).toHaveBeenCalledWith("Local database request failed", { code: "unknown", table: undefined, column: undefined })
        expect(JSON.stringify(log.mock.calls)).not.toContain("secret")
    } finally {
        if (previous === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = previous
        log.mockRestore()
    }
})

test("a CHECK or foreign-key rejection names the rule (422/409) instead of a bare internal error, never values", () => {
    const secret = "synthetic-row-value"
    const check = Object.assign(new Error(secret), { sql: "", code: "23514", constraint: "transformationLineCapacities_values_check", detail: secret })
    const res = fakeRes()
    errorHandler(new DatabaseError(check), fakeReq(), res, next)
    expect(res.status).toHaveBeenCalledWith(422)
    expect(res.json).toHaveBeenCalledWith({ message: "errors.database_check_violation" })
    const reference = Object.assign(new Error(secret), { sql: "", code: "23503", constraint: "evil name; drop" })
    const conflict = fakeRes()
    errorHandler(new DatabaseError(reference), fakeReq(), conflict, next)
    expect(conflict.status).toHaveBeenCalledWith(409)
    expect(JSON.stringify((conflict.json as jest.Mock).mock.calls)).not.toContain(secret)
})
