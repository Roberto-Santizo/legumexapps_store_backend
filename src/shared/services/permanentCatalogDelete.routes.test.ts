jest.mock("../../config/env", () => ({ env: { jwtSecret: "test-secret", jwtExpiresIn: "1h" } }))
jest.mock("../../features/product/services/product.service", () => ({ productService: { permanentlyDelete: jest.fn() } }))
jest.mock("../../features/category/services/category.service", () => ({ categoryService: { permanentlyDelete: jest.fn() } }))
jest.mock("../../features/client/services/client.service", () => ({ clientService: { permanentlyDelete: jest.fn() } }))
jest.mock("../../features/rawMaterialTransformation/services/laborTemplate.service", () => ({ laborTemplateService: { permanentlyDelete: jest.fn() } }))
jest.mock("../../features/product/services/productImport.service", () => ({ productImportService: {} }))
jest.mock("../../features/rawMaterialTransformation/services/laborImport.service", () => ({ laborImportService: {} }))
import request from "supertest"
import jwt from "jsonwebtoken"
import { buildTestApp } from "../test-utils/testApp"
import productRouter from "../../features/product/routes/product.routes"
import categoryRouter from "../../features/category/routes/category.routes"
import clientRouter from "../../features/client/routes/client.routes"
import templateRouter from "../../features/rawMaterialTransformation/routes/laborTemplate.routes"
import { productService } from "../../features/product/services/product.service"
import { categoryService } from "../../features/category/services/category.service"
import { clientService } from "../../features/client/services/client.service"
import { laborTemplateService } from "../../features/rawMaterialTransformation/services/laborTemplate.service"
import { AppError } from "../errors/AppError"

for (const [router, path, permission, service] of [
    [productRouter, "/products", "products:delete", productService],
    [categoryRouter, "/categories", "categories:delete", categoryService],
    [clientRouter, "/clients", "clients:delete", clientService],
    [templateRouter, "/labor-templates", "laborTemplates:delete", laborTemplateService],
] as const) describe(path + "/:id/permanent", () => {
    const app = buildTestApp(path, router)
    const token = (permissions: string[]) => jwt.sign({ sub: 1, type: "staff", roleId: 1, roleName: "Admin", permissions }, "test-secret")
    beforeEach(() => jest.clearAllMocks())
    test("requires the delete permission; edit cannot permanently delete", async () => {
        expect((await request(app).delete(`${path}/1/permanent`)).status).toBe(401)
        expect((await request(app).delete(`${path}/1/permanent`).set("Authorization", `Bearer ${token([permission.replace(":delete", ":edit")])}`)).status).toBe(403)
        expect(service.permanentlyDelete).not.toHaveBeenCalled()
    })
    test("validates the ID and delegates to the guarded service", async () => {
        const auth = `Bearer ${token([permission])}`
        expect((await request(app).delete(`${path}/0/permanent`).set("Authorization", auth)).status).toBe(400)
        ;(service.permanentlyDelete as jest.Mock).mockResolvedValue(undefined)
        const response = await request(app).delete(`${path}/9/permanent`).set("Authorization", auth)
        expect(response.status).toBe(200)
        expect(response.body.message).not.toContain("success.")
        expect(service.permanentlyDelete).toHaveBeenCalledWith(9)
    })
    test("keeps inactive/reference conflicts translated", async () => {
        ;(service.permanentlyDelete as jest.Mock).mockRejectedValue(new AppError(409, "errors.permanent_delete_in_use"))
        const response = await request(app).delete(`${path}/9/permanent`).set("Authorization", `Bearer ${token([permission])}`)
        expect(response.status).toBe(409)
        expect(response.body.message).not.toContain("errors.")
    })
})
