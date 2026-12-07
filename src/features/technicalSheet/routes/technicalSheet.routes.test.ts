jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/technicalSheet.service", () => ({ technicalSheetService: { generate: jest.fn(), reviewRows: jest.fn(), calculationRows: jest.fn() } }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import router from "./technicalSheet.routes"
import { technicalSheetService } from "../services/technicalSheet.service"

const app = buildTestApp("/api/technical-sheets", router)
const token = (permissions: string[]) => `Bearer ${jwt.sign({ sub: 1, type: "staff", permissions }, "test-secret")}`
const body = { productVariantId: 1, requestedPallets: 20 }

it("internal costs: requires the quoter AND the technical-sheet permission (administración y gerencia)", async () => {
    expect((await request(app).post("/api/technical-sheets").send(body)).status).toBe(401)
    expect((await request(app).post("/api/technical-sheets").set("Authorization", token(["quotes:calculate"])).send(body)).status).toBe(403)
    expect((await request(app).post("/api/technical-sheets").set("Authorization", token(["quotes:technicalSheet"])).send(body)).status).toBe(403)
    expect(technicalSheetService.generate).not.toHaveBeenCalled()
})

it("downloads the xlsx without caching", async () => {
    (technicalSheetService.generate as jest.Mock).mockResolvedValue({ buffer: Buffer.from("xlsx"), fileName: "hoja-tecnica-costos-SKU-1-2026-12-04.xlsx" })
    const response = await request(app).post("/api/technical-sheets").set("Authorization", token(["quotes:calculate", "quotes:technicalSheet"])).send(body)
    expect(response.status).toBe(200)
    expect(response.headers["content-type"]).toContain("spreadsheetml.sheet")
    expect(response.headers["content-disposition"]).toBe('attachment; filename="hoja-tecnica-costos-SKU-1-2026-12-04.xlsx"')
    expect(response.headers["cache-control"]).toBe("no-store")
    expect(technicalSheetService.generate).toHaveBeenCalledWith(expect.objectContaining(body), expect.anything())
})

it("the management review table needs quotes:review and a valid order id", async () => {
    const orderId = "72db466a-e594-48b7-9864-128b4b305b08"
    expect((await request(app).get(`/api/technical-sheets/reviews/${orderId}`).set("Authorization", token(["quotes:calculate"]))).status).toBe(403)
    expect((await request(app).get("/api/technical-sheets/reviews/not-a-uuid").set("Authorization", token(["quotes:review"]))).status).toBe(400)
    ;(technicalSheetService.reviewRows as jest.Mock).mockResolvedValue({ lines: [] })
    const response = await request(app).get(`/api/technical-sheets/reviews/${orderId}`).set("Authorization", token(["quotes:review"]))
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: { lines: [] } })
    expect(technicalSheetService.reviewRows).toHaveBeenCalledWith(orderId)
})

it("cost rows of an already calculated quote need quotes:calculate and a calculation", async () => {
    const calculation = { totalUnits: 1000, totalCost: 650, productVariantId: 1, breakdown: { rawMaterials: [] } }
    expect((await request(app).post("/api/technical-sheets/rows").set("Authorization", token(["quotes:review"])).send({ calculation })).status).toBe(403)
    expect((await request(app).post("/api/technical-sheets/rows").set("Authorization", token(["quotes:calculate"])).send({})).status).toBe(400)
    ;(technicalSheetService.calculationRows as jest.Mock).mockResolvedValue({ totalPounds: 1000, totalCost: 650, rows: [] })
    const response = await request(app).post("/api/technical-sheets/rows").set("Authorization", token(["quotes:calculate"])).send({ calculation })
    expect(response.status).toBe(200)
    expect(response.body.data).toEqual({ totalPounds: 1000, totalCost: 650, rows: [] })
})
