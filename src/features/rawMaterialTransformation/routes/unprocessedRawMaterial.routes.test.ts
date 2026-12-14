jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/sourceBulkUpdate.service", () => ({ sourceBulkUpdateService: { exportWorkbook: jest.fn(), preview: jest.fn(), confirm: jest.fn() } }))
jest.mock("../services/unprocessedRawMaterial.service", () => ({ unprocessedRawMaterialService: {
    list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn(),
} }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./unprocessedRawMaterial.routes"
import { unprocessedRawMaterialService as service } from "../services/unprocessedRawMaterial.service"

const base = "/api/unprocessed-raw-materials"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const created = { id: 3, code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: 0.3, yieldPercentage: 50, transformationCount: 0, updatedAt: "2026-11-23T15:00:00.000Z" }
const update = { displayName: "PIÑA MD2", costPerPound: 0.36, yieldPercentage: 50, ingredientType: "fruit", expectedUpdatedAt: "2026-11-23T15:00:00.000Z" }
beforeEach(() => jest.resetAllMocks())

test("view searches by code or name with pagination and reads one source; it cannot create or edit", async () => {
    ;(service.list as jest.Mock).mockResolvedValue({ data: [] })
    ;(service.get as jest.Mock).mockResolvedValue(created)
    const view = token(["rawMaterialTransformations:view"])
    expect((await request(app).get(base)).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["rawMaterialTransformations:view"], "customer"))).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["rawMaterials:view"]))).status).toBe(403)
    expect((await request(app).get(`${base}?page=2&limit=5&search=piña`).set("Authorization", view)).status).toBe(200)
    expect(service.list).toHaveBeenCalledWith({ page: 2, limit: 5 }, "piña")
    expect((await request(app).get(`${base}/3`).set("Authorization", view)).status).toBe(200)
    expect((await request(app).post(base).set("Authorization", view).send({ code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: 0.3, yieldPercentage: 50, ingredientType: "fruit" })).status).toBe(403)
    expect((await request(app).put(`${base}/3`).set("Authorization", view).send(update)).status).toBe(403)
    expect(service.create).not.toHaveBeenCalled()
    expect(service.update).not.toHaveBeenCalled()
})

test("create requires the create permission; edit requires edit and reports how many transformations were recalculated", async () => {
    ;(service.create as jest.Mock).mockResolvedValue(created)
    ;(service.update as jest.Mock).mockResolvedValue({ ...created, costPerPound: 0.36, transformationCount: 2, recalculatedTransformations: 2 })
    const createRes = await request(app).post(base).set("Authorization", token(["rawMaterialTransformations:create"])).send({ code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: 0.3, yieldPercentage: 50, ingredientType: "fruit" })
    expect(createRes.status).toBe(201)
    expect(createRes.body.message).toContain("PIN-MD2")
    expect((await request(app).put(`${base}/3`).set("Authorization", token(["rawMaterialTransformations:create"])).send(update)).status).toBe(403)
    const updateRes = await request(app).put(`${base}/3`).set("Authorization", token(["rawMaterialTransformations:edit"])).send(update)
    expect(updateRes.status).toBe(200)
    expect(service.update).toHaveBeenCalledWith(3, update, 1)
    expect(updateRes.body.message).toContain("2")
})

test("the code is fixed: an update cannot carry a code, and invalid costs or versions are rejected before the service", async () => {
    const edit = token(["rawMaterialTransformations:edit"])
    for (const body of [{ ...update, code: "OTHER" }, { ...update, costPerPound: -1 }, { ...update, expectedUpdatedAt: "yesterday" }, { displayName: "X", costPerPound: 1 },
        { ...update, yieldPercentage: 0 }, { ...update, yieldPercentage: 101 }, { displayName: "X", costPerPound: 1, expectedUpdatedAt: update.expectedUpdatedAt }]) {
        expect((await request(app).put(`${base}/3`).set("Authorization", edit).send(body)).status).toBe(400)
    }
    expect(service.update).not.toHaveBeenCalled()
})
