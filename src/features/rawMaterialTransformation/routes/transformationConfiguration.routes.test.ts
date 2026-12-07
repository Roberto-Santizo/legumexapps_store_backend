jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/transformationConfiguration.service", () => ({ transformationConfigurationService: {
    list: jest.fn(), get: jest.fn(), paginatedList: jest.fn(), options: jest.fn(), rate: jest.fn(), save: jest.fn(), saveRate: jest.fn(), revisions: jest.fn(),
} }))
jest.mock("../services/transformationOutput.service", () => ({ transformationOutputService: { outputsForSource: jest.fn() } }))
jest.mock("../services/productionRouteOutput.service", () => ({ productionRouteOutputService: { save: jest.fn(), preview: jest.fn() } }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./transformationConfiguration.routes"
import { transformationConfigurationService as service } from "../services/transformationConfiguration.service"
import { transformationOutputService } from "../services/transformationOutput.service"
import { productionRouteOutputService } from "../services/productionRouteOutput.service"

const base = "/api/transformation-configurations"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const body = { displayName: "Synthetic", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Output", targetState: "frozen", isActive: true, expectedVersion: 0,
    stages: [{ stage: "reception", templateId: 1, conversionPercentage: 45 }] }
beforeEach(() => jest.resetAllMocks())
test("separates maintenance permissions from operational read access and rejects non-staff", async () => {
    expect((await request(app).get(base)).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["transformationSettings:view"], "customer"))).status).toBe(401)
    expect((await request(app).get(base).set("Authorization", token(["rawMaterialTransformations:view"]))).status).toBe(403)
    expect((await request(app).get(`${base}/options`).set("Authorization", token(["rawMaterialTransformations:view"]))).status).toBe(200)
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:view"])).send(body)).status).toBe(403)
    expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:create"])).send(body)).status).toBe(403)
    expect(service.save).not.toHaveBeenCalled()
})
test("derives the author from JWT and enforces create versus edit", async () => {
    ;(service.save as jest.Mock).mockResolvedValue({ id: 1 })
    expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send(body)).status).toBe(201)
    expect(service.save).toHaveBeenLastCalledWith(undefined, body, 1)
    expect((await request(app).put(`${base}/1`).set("Authorization", token(["transformationSettings:edit"])).send({ ...body, expectedVersion: 1 })).status).toBe(200)
    expect(service.save).toHaveBeenLastCalledWith(1, { ...body, expectedVersion: 1 }, 1)
})
test("rejects guessed costs, authors, invalid stages, hand-typed lb/h and shared conversion shortcuts", async () => {
    for (const value of [{ ...body, createdByUserId: 8 }, { ...body, hourlyCostGtq: 1 }, { ...body, stages: [body.stages[0], body.stages[0]] },
        { ...body, stages: [{ ...body.stages[0], capacityLbPerHour: 20000 }] }, { ...body, stages: [{ ...body.stages[0], conversionPercentage: 0 }] }]) {
        expect((await request(app).post(base).set("Authorization", token(["transformationSettings:create"])).send(value)).status).toBe(400)
    }
    expect(service.save).not.toHaveBeenCalled()
})
test("exchange rate is maintained independently with explicit units, source, date and expected revision", async () => {
    const rate = { gtqPerUsd: 8, source: "Synthetic", rateDate: "2026-01-01", expectedVersion: 0 }
    expect((await request(app).put(`${base}/rate`).set("Authorization", token(["transformationSettings:view"])).send(rate)).status).toBe(403)
    expect((await request(app).put(`${base}/rate`).set("Authorization", token(["transformationSettings:edit"])).send({ ...rate, gtqPerUsd: 0 })).status).toBe(400)
    expect((await request(app).put(`${base}/rate`).set("Authorization", token(["transformationSettings:edit"])).send(rate)).status).toBe(200)
    expect(service.saveRate).toHaveBeenCalledWith(rate, 1)
})
test("standalone maintenance supports paginated search and direct configuration reads with view permission", async () => {
    ;(service.paginatedList as jest.Mock).mockResolvedValue({ data: [], meta: { page: 2, totalPages: 4 } })
    const view = token(["transformationSettings:view"])
    expect((await request(app).get(`${base}?page=2&search=banana`).set("Authorization", view)).status).toBe(200)
    expect(service.paginatedList).toHaveBeenCalledWith({ page: 2, limit: undefined }, "banana")
    expect((await request(app).get(`${base}/3`).set("Authorization", view)).status).toBe(200)
    expect(service.get).toHaveBeenCalledWith(3)
    expect((await request(app).get(`${base}?page=0`).set("Authorization", view)).status).toBe(400)
    expect((await request(app).get(`${base}?limit=101`).set("Authorization", view)).status).toBe(400)
    expect((await request(app).get(`${base}/3`).set("Authorization", token(["rawMaterialTransformations:view"]))).status).toBe(403)
})
test("operational product filters require both codes while maintenance metadata needs no transformation", async () => {
    const view = token(["rawMaterialTransformations:view"])
    expect((await request(app).get(`${base}/options?sourceCode=RAW&targetCode=OUT`).set("Authorization", view)).status).toBe(200)
    expect(service.options).toHaveBeenLastCalledWith({ sourceCode: "RAW", targetCode: "OUT" })
    expect((await request(app).get(`${base}/options?sourceCode=RAW`).set("Authorization", view)).status).toBe(400)
    expect((await request(app).get(`${base}/maintenance-options`).set("Authorization", token(["transformationSettings:view"]))).status).toBe(200)
    expect(service.options).toHaveBeenLastCalledWith()
})
test("output selector lists the outputs of one source for operational users only", async () => {
    ;(transformationOutputService.outputsForSource as jest.Mock).mockResolvedValue([])
    const view = token(["rawMaterialTransformations:view"])
    expect((await request(app).get(`${base}/outputs?sourceCode=PIN-MD2`).set("Authorization", view)).status).toBe(200)
    expect(transformationOutputService.outputsForSource).toHaveBeenCalledWith("PIN-MD2")
    expect((await request(app).get(`${base}/outputs`).set("Authorization", view)).status).toBe(400)
    expect((await request(app).get(`${base}/outputs?sourceCode=PIN-MD2&targetCode=X`).set("Authorization", view)).status).toBe(400)
    expect((await request(app).get(`${base}/outputs?sourceCode=PIN-MD2`).set("Authorization", token(["rawMaterials:view"]))).status).toBe(403)
    expect(transformationOutputService.outputsForSource).toHaveBeenCalledTimes(1)
})

test("route + processed raw material needs the route permission AND the transformation permissions", async () => {
    ;(productionRouteOutputService.save as jest.Mock).mockResolvedValue({ route: {}, transformation: {}, previousCatalogCostPerPound: null })
    ;(productionRouteOutputService.preview as jest.Mock).mockResolvedValue({ calculation: {}, previousCatalogCostPerPound: null, existingTransformation: null })
    const withOutput = { route: { displayName: "Route", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Out", targetState: "frozen", isActive: true, expectedVersion: 1,
        stages: [{ stage: "reception", templateId: 1 }] }, output: { processedName: "Out", ingredientType: "fruit", freightPerPound: 0, costs: [] } }
    const edit = ["transformationSettings:edit", "rawMaterialTransformations:create", "rawMaterialTransformations:edit"]
    expect((await request(app).put(`${base}/1/with-output`).set("Authorization", token(["transformationSettings:edit"])).send(withOutput)).status).toBe(403)
    expect((await request(app).put(`${base}/1/with-output`).set("Authorization", token(["transformationSettings:edit", "rawMaterialTransformations:edit"])).send(withOutput)).status).toBe(403)
    expect((await request(app).put(`${base}/1/with-output`).set("Authorization", token(edit)).send(withOutput)).status).toBe(200)
    expect(productionRouteOutputService.save).toHaveBeenCalledWith(1, withOutput, 1)
    // Guardar sin cambios responde con su propio mensaje (no se creó versión nueva).
    ;(productionRouteOutputService.save as jest.Mock).mockResolvedValueOnce({ route: {}, transformation: {}, previousCatalogCostPerPound: null, unchanged: true })
    const unchanged = await request(app).put(`${base}/1/with-output`).set("Authorization", token(edit)).send(withOutput)
    expect([unchanged.status, unchanged.body.data.unchanged]).toEqual([200, true])
    expect(unchanged.body.message).toMatch(/Sin cambios|No changes/)
    expect((await request(app).post(`${base}/with-output`).set("Authorization", token(edit)).send({ ...withOutput, route: { ...withOutput.route, expectedVersion: 0 } })).status).toBe(403)
    // El cliente no puede mandar costo ni recuperación del origen: el contrato estricto lo rechaza.
    expect((await request(app).put(`${base}/1/with-output`).set("Authorization", token(edit)).send({ ...withOutput, output: { ...withOutput.output, inputCostPerPound: 1 } })).status).toBe(400)
    expect((await request(app).post(`${base}/1/with-output/preview`).set("Authorization", token(["transformationSettings:view"])).send(withOutput)).status).toBe(403)
    expect((await request(app).post(`${base}/1/with-output/preview`).set("Authorization", token(["transformationSettings:view", "rawMaterialTransformations:view"])).send(withOutput)).status).toBe(200)
})
