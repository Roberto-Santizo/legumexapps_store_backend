jest.mock("../../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../services/product.service", () => ({ productService: { duplicate: jest.fn() } }))
jest.mock("../services/productVariant.service", () => ({ productVariantService: { duplicate: jest.fn() } }))
jest.mock("../services/productImport.service", () => ({ productImportService: {} }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../../../shared/test-utils/testApp"
import productRouter from "./product.routes"
import variantRouter from "./productVariant.routes"
import { productService } from "../services/product.service"
import { productVariantService } from "../services/productVariant.service"
import { AppError } from "../../../shared/errors/AppError"

const productApp = buildTestApp("/api/products", productRouter)
const variantApp = buildTestApp("/api/product-variants", variantRouter)
const token = (permissions: string[]) => jwt.sign({ sub: 1, type: "staff", roleId: 1, roleName: "Admin", permissions }, "test-secret")
beforeEach(() => jest.clearAllMocks())
for (const [app, path, permission, service, body] of [
    [productApp, "/api/products", "products:create", productService, { displayName: " Copy ", variants: [] }],
    [variantApp, "/api/product-variants", "products:edit", productVariantService, { skuCode: " NEW ", presentationId: 2 }],
] as const) describe(path + "/:id/duplicate", () => {
    test("requires authentication and the intended permission", async () => {
        expect((await request(app).post(`${path}/1/duplicate`).send(body)).status).toBe(401)
        expect((await request(app).post(`${path}/1/duplicate`).set("Authorization", `Bearer ${token([permission === "products:create" ? "products:edit" : "products:create"])}`).send(body)).status).toBe(403)
        expect(service.duplicate).not.toHaveBeenCalled()
    })
    test("validates positive IDs, strict body, trims strings and returns 201", async () => {
        const auth = `Bearer ${token([permission])}`
        for (const id of ["0", "-1", "x"]) expect((await request(app).post(`${path}/${id}/duplicate`).set("Authorization", auth).send(body)).status).toBe(400)
        expect((await request(app).post(`${path}/1/duplicate`).set("Authorization", auth).send({ ...body, imageUrl: "unsafe" })).status).toBe(400)
        ;(service.duplicate as jest.Mock).mockResolvedValue({ id: 10 })
        const response = await request(app).post(`${path}/1/duplicate`).set("Authorization", auth).send(body)
        expect(response.status).toBe(201)
        expect(response.body.data.id).toBe(10)
        expect(service.duplicate).toHaveBeenCalledWith(1, expect.objectContaining("displayName" in body ? { displayName: "Copy" } : { skuCode: "NEW" }))
    })
    test("propagates service conflicts with translated error", async () => {
        ;(service.duplicate as jest.Mock).mockRejectedValue(new AppError(409, "errors.product_variant_skucode_already_exists", { skuCode: "NEW" }))
        const response = await request(app).post(`${path}/1/duplicate`).set("Authorization", `Bearer ${token([permission])}`).send(body)
        expect(response.status).toBe(409)
        expect(response.body.message).not.toContain("errors.")
    })
})
