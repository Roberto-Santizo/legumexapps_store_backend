// Prueba de contrato HTTP del RBAC: verifica que el permiso quedó cableado en la ruta real (un test
// unitario del middleware no detecta un permiso equivocado o una ruta sin proteger).
jest.mock("../../../config/env", () => ({
    env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" }
}))
jest.mock("../services/processingCost.service", () => ({
    processingCostService: {
        listProcessingCosts: jest.fn(),
        getProcessingCostById: jest.fn(),
        createProcessingCost: jest.fn(),
        updateProcessingCost: jest.fn(),
        deleteProcessingCost: jest.fn(),
        getProcessingCostRevisions: jest.fn(),
        setProcessingCostStatus: jest.fn(),
    }
}))

import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import processingCostRouter from "./processingCost.routes"
import { processingCostService } from "../services/processingCost.service"

const app = buildTestApp("/api/processing-costs", processingCostRouter)

function staffToken(permissions: string[]): string {
    return jwt.sign({ sub: 1, type: "staff", roleId: 1, roleName: "Admin", permissions }, "test-secret")
}

describe("processingCostRouter (HTTP) — RBAC cableado en la ruta real", () => {
    it("GET / sin token -> 401", async () => {
        const res = await request(app).get("/api/processing-costs")
        expect(res.status).toBe(401)
    })

    it("GET / con token de cliente (tipo incorrecto) -> 401, no 403", async () => {
        const salespersonToken = jwt.sign({ sub: 1, type: "customer" }, "test-secret")
        const res = await request(app).get("/api/processing-costs").set("Authorization", `Bearer ${salespersonToken}`)
        expect(res.status).toBe(401)
    })

    it("GET / con staff autenticado pero SIN 'processingCosts:view' -> 403", async () => {
        const res = await request(app).get("/api/processing-costs").set("Authorization", `Bearer ${staffToken(["products:view"])}`)
        expect(res.status).toBe(403)
        expect(processingCostService.listProcessingCosts).not.toHaveBeenCalled()
    })

    it("GET / con 'processingCosts:view' -> 200", async () => {
        (processingCostService.listProcessingCosts as jest.Mock).mockResolvedValue({ data: [] })

        const res = await request(app).get("/api/processing-costs").set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`)

        expect(res.status).toBe(200)
    })

    it("POST / con 'processingCosts:view' (no 'processingCosts:create') -> 403, ver != crear", async () => {
        const res = await request(app)
            .post("/api/processing-costs")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`)
            .send({ displayName: "Energía", value: 0.15, calculationType: "per_weight" })

        expect(res.status).toBe(403)
        expect(processingCostService.createProcessingCost).not.toHaveBeenCalled()
    })

    it("POST / con 'processingCosts:create' pero body inválido -> 400 antes de llegar al service", async () => {
        const res = await request(app)
            .post("/api/processing-costs")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:create"])}`)
            .send({ value: -5 }) // falta displayName/calculationType, value negativo

        expect(res.status).toBe(400)
        expect(processingCostService.createProcessingCost).not.toHaveBeenCalled()
    })

    it("POST / con calculationType desconocido -> 400 (solo per_weight/percentage son válidos)", async () => {
        const res = await request(app)
            .post("/api/processing-costs")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:create"])}`)
            .send({ displayName: "Energía", value: 0.15, calculationType: "por_hora" })

        expect(res.status).toBe(400)
        expect(processingCostService.createProcessingCost).not.toHaveBeenCalled()
    })

    it("POST / con 'processingCosts:create' y body válido -> 201", async () => {
        (processingCostService.createProcessingCost as jest.Mock).mockResolvedValue({
            id: 1,
            displayName: "Energía",
            value: 0.15,
            calculationType: "per_weight",
        })

        const res = await request(app)
            .post("/api/processing-costs")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:create"])}`)
            .send({ displayName: "Energía", value: 0.15, calculationType: "per_weight" })

        expect(res.status).toBe(201)
        expect(processingCostService.createProcessingCost).toHaveBeenCalledWith({
            displayName: "Energía",
            value: 0.15,
            calculationType: "per_weight",
        }, 1)
    })

    it("PUT /:id sin 'processingCosts:edit' -> 403", async () => {
        const res = await request(app)
            .put("/api/processing-costs/1")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`)
            .send({ value: 0.2, calculationType: "per_weight" })

        expect(res.status).toBe(403)
        expect(processingCostService.updateProcessingCost).not.toHaveBeenCalled()
    })

    it("DELETE /:id con un id no numérico -> 400 (falla la validación de params antes del permiso de negocio)", async () => {
        const res = await request(app)
            .delete("/api/processing-costs/abc")
            .set("Authorization", `Bearer ${staffToken(["processingCosts:delete"])}`)

        expect(res.status).toBe(400)
        expect(processingCostService.deleteProcessingCost).not.toHaveBeenCalled()
    })
})

describe("processing cost revisions and status HTTP contracts", () => {
    test("inactive admin listing is opt-in and rejects invalid flags", async () => {
        const auth = { Authorization: `Bearer ${staffToken(["processingCosts:view"])}` }
        expect((await request(app).get("/api/processing-costs?includeInactive=true").set(auth)).status).toBe(200)
        expect(processingCostService.listProcessingCosts).toHaveBeenLastCalledWith(expect.any(Object), undefined, true)
        expect((await request(app).get("/api/processing-costs?includeInactive=anything").set(auth)).status).toBe(400)
    })
    test.each([{ permissions: [] }, { permissions: ["processingCosts:edit"] }, { permissions: ["products:view"] }])("history requires view permission: %o", async ({ permissions }) => {
        const res = await request(app).get("/api/processing-costs/1/revisions").set("Authorization", `Bearer ${staffToken(permissions)}`)
        expect(res.status).toBe(403)
    })
    test("history is authenticated and protected by processingCosts:view", async () => {
        expect((await request(app).get("/api/processing-costs/1/revisions")).status).toBe(401)
        ;(processingCostService.getProcessingCostRevisions as jest.Mock).mockResolvedValue([])
        const res = await request(app).get("/api/processing-costs/1/revisions").set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`)
        expect(res.status).toBe(200)
        expect(res.body.data).toEqual([])
        expect(processingCostService.getProcessingCostRevisions).toHaveBeenCalledWith(1)
    })
    test.each(["0", "-1", "abc", "1.5"])("history rejects invalid parent %s", async id => {
        expect((await request(app).get(`/api/processing-costs/${id}/revisions`).set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`)).status).toBe(400)
    })
    test("create takes actor from authentication and validates the optional reason", async () => {
        const input = { displayName: "Synthetic cost", value: 0.18521076, calculationType: "per_weight", currency: "GTQ", reason: " New rate " }
        const auth = { Authorization: `Bearer ${staffToken(["processingCosts:create"])}` }
        expect((await request(app).post("/api/processing-costs").set(auth).send({ ...input, createdById: 999 })).status).toBe(201)
        expect(processingCostService.createProcessingCost).toHaveBeenLastCalledWith({ ...input, reason: "New rate" }, 1)
        expect((await request(app).post("/api/processing-costs").set(auth).send({ ...input, reason: "x".repeat(501) })).status).toBe(400)
    })
    test("status requires edit and passes the trusted actor and reason", async () => {
        const path = "/api/processing-costs/1/status"
        expect((await request(app).patch(path).set("Authorization", `Bearer ${staffToken(["processingCosts:view"])}`).send({ isActive: false })).status).toBe(403)
        ;(processingCostService.setProcessingCostStatus as jest.Mock).mockResolvedValue({ id: 1, isActive: false })
        const res = await request(app).patch(path).set("Authorization", `Bearer ${staffToken(["processingCosts:edit"])}`).send({ isActive: false, reason: "Retired" })
        expect(res.status).toBe(200)
        expect(processingCostService.setProcessingCostStatus).toHaveBeenCalledWith(1, false, 1, "Retired")
    })
})
