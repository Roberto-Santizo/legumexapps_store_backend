jest.mock("../../../config/env", () => ({
    env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" }
}))
jest.mock("../services/productRawMaterial.service", () => ({
    productRawMaterialService: {
        listProductRawMaterials: jest.fn(),
        getProductRawMaterialById: jest.fn(),
        createProductRawMaterial: jest.fn(),
        updateProductRawMaterial: jest.fn(),
        deleteProductRawMaterial: jest.fn(),
    }
}))

import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import productRawMaterialRouter from "./productRawMaterial.routes"
import { productRawMaterialService } from "../services/productRawMaterial.service"

const app = buildTestApp("/api/product-raw-materials", productRawMaterialRouter)

function staffToken(permissions: string[]): string {
    return jwt.sign({ sub: 1, type: "staff", roleId: 1, roleName: "Admin", permissions }, "test-secret")
}

describe("productRawMaterialRouter (HTTP) — receta en libras por caja (2026-12-10)", () => {
    beforeEach(() => jest.clearAllMocks())

    it("POST / guarda libras por caja con products:edit", async () => {
        ;(productRawMaterialService.createProductRawMaterial as jest.Mock).mockResolvedValue({ id: 1, poundsPerBox: "1.440000" })
        const res = await request(app).post("/api/product-raw-materials").set("Authorization", `Bearer ${staffToken(["products:edit"])}`)
            .send({ productId: 1, rawMaterialId: 2, poundsPerBox: 1.44 })
        expect(res.status).toBe(201)
        expect(productRawMaterialService.createProductRawMaterial).toHaveBeenCalledWith({ productId: 1, rawMaterialId: 2, poundsPerBox: 1.44 })
    })

    it("POST / ya no acepta el % (la receta de productos definidos es por caja)", async () => {
        const res = await request(app).post("/api/product-raw-materials").set("Authorization", `Bearer ${staffToken(["products:edit"])}`)
            .send({ productId: 1, rawMaterialId: 2, percentage: 50 })
        expect(res.status).toBe(400)
        expect(productRawMaterialService.createProductRawMaterial).not.toHaveBeenCalled()
    })

    it("POST / con solo products:view -> 403", async () => {
        const res = await request(app).post("/api/product-raw-materials").set("Authorization", `Bearer ${staffToken(["products:view"])}`)
            .send({ productId: 1, rawMaterialId: 2, poundsPerBox: 1.44 })
        expect(res.status).toBe(403)
    })

    it("la carga por porcentaje se retiró: las recetas van en la hoja Fórmula del libro de productos", async () => {
        const res = await request(app).post("/api/product-raw-materials/bulk-import").set("Authorization", `Bearer ${staffToken(["products:edit"])}`)
        expect(res.status).toBe(404)
    })
})
