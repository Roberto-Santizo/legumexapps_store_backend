jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/productionImport.service", () => ({ productionImportService: { template: jest.fn(), plan: jest.fn(), confirm: jest.fn() } }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./productionImport.routes"
import { productionImportService as service } from "../services/productionImport.service"

const base = "/api/production-import"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const full = () => token(["transformationSettings:create", "rawMaterialTransformations:create", "rawMaterialTransformations:edit"])
beforeEach(() => jest.resetAllMocks())

test("requires every permission of saving a route with its cost, and rejects non-staff", async () => {
    for (const path of ["/template", "/preview", "/confirm"]) {
        const method = path === "/template" ? "get" : "post"
        expect((await request(app)[method](`${base}${path}`)).status).toBe(401)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["transformationSettings:create", "rawMaterialTransformations:create"]))).status).toBe(403)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["rawMaterialTransformations:create", "rawMaterialTransformations:edit"]))).status).toBe(403)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["transformationSettings:create", "rawMaterialTransformations:create", "rawMaterialTransformations:edit"], "customer"))).status).toBe(401)
    }
    expect(service.plan).not.toHaveBeenCalled()
    expect(service.confirm).not.toHaveBeenCalled()
})

test("downloads the workbook and rejects a missing or non-xlsx file", async () => {
    ;(service.template as jest.Mock).mockResolvedValue(Buffer.from("synthetic workbook"))
    const response = await request(app).get(`${base}/template`).set("Authorization", full())
    expect(response.status).toBe(200)
    expect(response.headers["content-disposition"]).toContain("carga-produccion.xlsx")
    expect((await request(app).post(`${base}/preview`).set("Authorization", full())).status).toBe(422)
    expect((await request(app).post(`${base}/preview`).set("Authorization", full()).attach("file", Buffer.from("x"), "data.csv")).status).toBe(422)
    expect(service.plan).not.toHaveBeenCalled()
})

test("preview translates each row issue and summarizes created and existing rows", async () => {
    ;(service.plan as jest.Mock).mockResolvedValue({
        previewHash: "b".repeat(64),
        issues: [{ sheet: "Rutas", row: 4, field: "Código de plantilla", key: "errors.production_import_templateNotFound", params: { field: "Código de plantilla", code: "MOD-X" } }],
        sources: [{ row: 2, code: "PINA", displayName: "Piña", status: "created" }, { row: 3, code: "MANGO", displayName: "Mango", status: "existing" }],
        capacities: [], routes: [{ row: 2, outputCode: "PINA-C", outputName: "Cubos", sourceCode: "PINA", stages: 2, costs: 1, linked: true, costPerPound: 0.5 }],
    })
    const response = await request(app).post(`${base}/preview`).set("Authorization", full()).attach("file", Buffer.from("synthetic"), "carga.xlsx")
    expect(response.status).toBe(200)
    expect(service.plan).toHaveBeenCalledWith(Buffer.from("synthetic"), 1)
    expect(response.body.data.issues).toEqual([{ sheet: "Rutas", row: 4, field: "Código de plantilla", message: expect.stringContaining("MOD-X") }])
    expect(response.body.data.summary).toEqual({ sourcesCreated: 1, sourcesExisting: 1, capacitiesCreated: 0, capacitiesExisting: 0, routes: 1, linked: 1, errors: 1 })
})

test("confirmation passes the preview hash and takes the author from the session", async () => {
    ;(service.confirm as jest.Mock).mockResolvedValue({ routes: 1 })
    const hash = "c".repeat(64)
    const response = await request(app).post(`${base}/confirm`).set("Authorization", full()).field("previewHash", hash).attach("file", Buffer.from("synthetic"), "carga.xlsx")
    expect(response.status).toBe(201)
    expect(service.confirm).toHaveBeenCalledWith(Buffer.from("synthetic"), hash, 1)
})
