jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/sourceBulkUpdate.service", () => ({ sourceBulkUpdateService: { exportWorkbook: jest.fn(), preview: jest.fn(), confirm: jest.fn() } }))
jest.mock("../services/unprocessedRawMaterial.service", () => ({ unprocessedRawMaterialService: { list: jest.fn(), get: jest.fn(), create: jest.fn(), update: jest.fn() } }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./unprocessedRawMaterial.routes"
import { sourceBulkUpdateService as service } from "../services/sourceBulkUpdate.service"

const base = "/api/unprocessed-raw-materials"
const app = buildTestApp(base, router)
const token = (permissions: string[], type = "staff") => `Bearer ${jwt.sign({ sub: 1, type, roleId: 1, roleName: "Admin", permissions }, "test-secret")}`
const full = () => token(["rawMaterialTransformations:create", "rawMaterialTransformations:edit"])
beforeEach(() => jest.resetAllMocks())

test("requires create and edit, and rejects non-staff", async () => {
    for (const path of ["/bulk/export", "/bulk/preview", "/bulk/confirm"]) {
        const method = path === "/bulk/export" ? "get" : "post"
        expect((await request(app)[method](`${base}${path}`)).status).toBe(401)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["rawMaterialTransformations:view", "rawMaterialTransformations:edit"]))).status).toBe(403)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["rawMaterialTransformations:view", "rawMaterialTransformations:create"]))).status).toBe(403)
        expect((await request(app)[method](`${base}${path}`).set("Authorization", token(["rawMaterialTransformations:create", "rawMaterialTransformations:edit"], "customer"))).status).toBe(401)
    }
    expect(service.preview).not.toHaveBeenCalled()
    expect(service.confirm).not.toHaveBeenCalled()
})

test("downloads the workbook and rejects a missing or non-xlsx file", async () => {
    ;(service.exportWorkbook as jest.Mock).mockResolvedValue(Buffer.from("synthetic workbook"))
    const response = await request(app).get(`${base}/bulk/export`).set("Authorization", full())
    expect(response.status).toBe(200)
    expect(response.headers["content-disposition"]).toContain("materias-primas-origen.xlsx")
    expect((await request(app).post(`${base}/bulk/preview`).set("Authorization", full())).status).toBe(422)
    expect((await request(app).post(`${base}/bulk/preview`).set("Authorization", full()).attach("file", Buffer.from("x"), "data.csv")).status).toBe(422)
    expect(service.preview).not.toHaveBeenCalled()
})

test("preview summarizes, translates issues and hides the hash when there are issues", async () => {
    const updated = { row: 3, code: "PINA", displayName: "Piña", fields: [{ field: "costPerPound", before: "0.12", after: "0.15", percent: 25, warning: "large_change" }],
        transformations: [{ code: "PINA-CUB", before: 0.5, after: 0.56 }, { code: "PINA-JUGO", before: 0.4, after: 0.44 }] }
    ;(service.preview as jest.Mock).mockResolvedValue({
        previewHash: "b".repeat(64), rows: 3, unchanged: 1, created: [{ row: 2, code: "FRESA", displayName: "Fresa", ingredientType: "fruit", costPerPound: 0.4, yieldPercentage: 62 }], updated: [updated],
        issues: [{ sheet: "Orígenes", row: 4, field: "Recuperación (%)", key: "errors.production_import_required", params: { field: "Recuperación (%)" } }],
    })
    const response = await request(app).post(`${base}/bulk/preview`).set("Authorization", full()).attach("file", Buffer.from("synthetic"), "origenes.xlsx")
    expect(response.status).toBe(200)
    expect(service.preview).toHaveBeenCalledWith(Buffer.from("synthetic"), 1)
    expect(response.body.data.previewHash).toBeNull()
    expect(response.body.data.summary).toEqual({ rows: 3, created: 1, updated: 1, unchanged: 1, recalculated: 2, warnings: 1 })
    expect(response.body.data.issues).toEqual([{ row: 4, field: "Recuperación (%)", message: expect.stringContaining("Recuperación (%)") }])
    expect(response.body.data.updated).toEqual([updated])
})

test("confirmation passes the preview hash and takes the author from the session", async () => {
    ;(service.confirm as jest.Mock).mockResolvedValue({ created: 1, updated: 2, unchanged: 0, recalculated: 5 })
    const hash = "c".repeat(64)
    const response = await request(app).post(`${base}/bulk/confirm`).set("Authorization", full()).field("previewHash", hash).attach("file", Buffer.from("synthetic"), "origenes.xlsx")
    expect(response.status).toBe(200)
    expect(service.confirm).toHaveBeenCalledWith(Buffer.from("synthetic"), hash, 1)
    expect(response.body.message).toContain("5")
})
