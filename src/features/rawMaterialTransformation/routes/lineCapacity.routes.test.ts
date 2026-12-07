jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/lineCapacity.service", () => ({ lineCapacityService: { list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn() } }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./lineCapacity.routes"
import { lineCapacityService as service } from "../services/lineCapacity.service"

const base = "/api/line-capacities"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const body = { unprocessedRawMaterialId: 3, templateId: 1, stage: "trimming", inputState: "washed", capacityLbPerHour: 350, isActive: true }
const edit = { inputState: "washed", capacityLbPerHour: 400, isActive: true, expectedVersion: 1 }
beforeEach(() => jest.resetAllMocks())

test("uses production-parameter permissions and rejects non-staff", async () => {
    expect((await request(app).get(base)).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["rawMaterialTransformations:view"]))).status).toBe(403)
    expect((await request(app).get(base).set("Authorization", token(["transformationSettings:view"], "client"))).status).toBe(401)
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:view"])).send(body)).status).toBe(403)
    expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:create"])).send(edit)).status).toBe(403)
})
test("lists with search and source filter, and derives the author from the JWT", async () => {
    ;(service.list as jest.Mock).mockResolvedValue({ data: [] })
    expect((await request(app).get(base).query({ page: 1, search: "piña", sourceCode: "MP1" }).set("Authorization", token(["transformationSettings:view"]))).status).toBe(200)
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, search: "piña", sourceCode: "MP1" }))
    ;(service.create as jest.Mock).mockResolvedValue({ id: 1, recalculatedTransformations: 0 })
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send(body)).status).toBe(201)
    expect(service.create).toHaveBeenCalledWith(body, 1)
    ;(service.update as jest.Mock).mockResolvedValue({ id: 1, recalculatedTransformations: 2 })
    const response = await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:edit"])).send(edit)
    expect(response.status).toBe(200)
    expect(service.update).toHaveBeenCalledWith(1, edit, 1)
})
test("rejects invalid throughput, unknown stages and identity changes on edit", async () => {
    for (const value of [{ ...body, capacityLbPerHour: 0 }, { ...body, stage: "repacking" }, { ...body, inputState: "cooked" }, { ...body, revision: 3 }]) {
        expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send(value)).status).toBe(400)
    }
    for (const value of [{ ...edit, templateId: 2 }, { ...edit, stage: "washing" }, { ...edit, expectedVersion: 0 }]) {
        expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:edit"])).send(value)).status).toBe(400)
    }
    expect(service.create).not.toHaveBeenCalled()
    expect(service.update).not.toHaveBeenCalled()
})
