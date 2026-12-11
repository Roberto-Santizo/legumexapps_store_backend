import { Router } from "express"
import { productRawMaterialController } from "../controllers/productRawMaterial.controller"
import { validate } from "../../../shared/middlewares/validate"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { createProductRawMaterialSchema, updateProductRawMaterialSchema, productRawMaterialIdParamSchema } from "../schemas/productRawMaterial.schema"

const productRawMaterialRouter = Router()

productRawMaterialRouter.use(authenticate)

productRawMaterialRouter.get("/", authorize("products:view"), productRawMaterialController.index)
// Las recetas se cargan en la hoja "Fórmula" del libro de productos (libras por caja, 2026-12-10).

productRawMaterialRouter.get("/:id", authorize("products:view"), validate(productRawMaterialIdParamSchema, "params"), productRawMaterialController.show)
productRawMaterialRouter.post("/", authorize("products:edit"), validate(createProductRawMaterialSchema), productRawMaterialController.store)
productRawMaterialRouter.put("/:id", authorize("products:edit"), validate(productRawMaterialIdParamSchema, "params"), validate(updateProductRawMaterialSchema), productRawMaterialController.update)
productRawMaterialRouter.delete("/:id", authorize("products:edit"), validate(productRawMaterialIdParamSchema, "params"), productRawMaterialController.destroy)

export default productRawMaterialRouter
