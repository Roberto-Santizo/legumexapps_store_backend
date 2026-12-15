jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/lineCapacity.service", () => ({ lineCapacityService: { list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn() } }))
jest.mock("../services/lineCapacityImport.service", () => ({ lineCapacityImportService: { preview: jest.fn(), confirm: jest.fn(), exportWorkbook: jest.fn() }, summarize: jest.fn(() => ({})) }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./lineCapacity.routes"
import { lineCapacityService as service } from "../services/lineCapacity.service"
import { lineCapacityImportService as bulk } from "../services/lineCapacityImport.service"

const base = "/api/line-capacities"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const body = { templateId: 1, skuCode: "PCS1020102", capacityLbPerHour: 2200, isPrimary: false, isActive: true }
const edit = { capacityLbPerHour: 2500, isPrimary: true, isActive: true, expectedVersion: 1 }
beforeEach(() => jest.resetAllMocks())

test("uses production-parameter permissions and rejects non-staff", async () => {
    expect((await request(app).get(base)).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["rawMaterialTransformations:view"]))).status).toBe(403)
    expect((await request(app).get(base).set("Authorization", token(["transformationSettings:view"], "client"))).status).toBe(401)
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:view"])).send(body)).status).toBe(403)
    expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:create"])).send(edit)).status).toBe(403)
})
test("lists with search and SKU filter, and derives the author from the JWT", async () => {
    ;(service.list as jest.Mock).mockResolvedValue({ data: [] })
    expect((await request(app).get(base).query({ page: 1, search: "piña", skuCode: "PCS1020102" }).set("Authorization", token(["transformationSettings:view"]))).status).toBe(200)
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, search: "piña", skuCode: "PCS1020102" }))
    ;(service.create as jest.Mock).mockResolvedValue({ id: 1, recalculatedTransformations: 0 })
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send({ ...body, skuCode: " pcs1020102 " })).status).toBe(201)
    // El SKU llega al servicio en mayúsculas y sin espacios.
    expect(service.create).toHaveBeenCalledWith(body, 1)
    ;(service.update as jest.Mock).mockResolvedValue({ id: 1, recalculatedTransformations: 2 })
    const response = await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:edit"])).send(edit)
    expect(response.status).toBe(200)
    expect(service.update).toHaveBeenCalledWith(1, edit, 1)
})
test("rejects invalid throughput, invalid SKU codes, old fields and identity changes on edit", async () => {
    for (const value of [{ ...body, capacityLbPerHour: 0 }, { ...body, skuCode: " " }, { ...body, skuCode: "X".repeat(61) }, { ...body, stage: "trimming" },
        { ...body, unprocessedRawMaterialId: 3 }, { ...body, revision: 3 }]) {
        expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send(value)).status).toBe(400)
    }
    for (const value of [{ ...edit, templateId: 2 }, { ...edit, skuCode: "OTHER" }, { ...edit, inputState: "frozen" }, { ...edit, expectedVersion: 0 }]) {
        expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:edit"])).send(value)).status).toBe(400)
    }
    expect(service.create).not.toHaveBeenCalled()
    expect(service.update).not.toHaveBeenCalled()
})
test("the plant file load needs create and edit, and a file", async () => {
    expect((await request(app).get(`${base}/bulk/export`).set("Authorization", token(["transformationSettings:create"]))).status).toBe(403)
    expect((await request(app).post(`${base}/bulk/preview`).set("Authorization", token(["transformationSettings:edit"]))).status).toBe(403)
    const both = token(["transformationSettings:create", "transformationSettings:edit"])
    expect((await request(app).post(`${base}/bulk/preview`).set("Authorization", both)).status).toBe(422)
    ;(bulk.preview as jest.Mock).mockResolvedValue({ issues: [], previewHash: "a".repeat(64), created: [], updated: [], unknownLines: [{ lineCode: "2REM8A", lineName: "REEMPAQUE 8", rows: 17 }] })
    const response = await request(app).post(`${base}/bulk/preview`).set("Authorization", both).attach("file", Buffer.from("x"), "rendimientos.xlsx")
    expect(response.status).toBe(200)
    expect(response.body.data).toMatchObject({ previewHash: "a".repeat(64), unknownLines: [{ lineCode: "2REM8A", rows: 17 }] })
    expect(bulk.preview).toHaveBeenCalledWith(expect.any(Buffer), 1)
})
