import { Router } from "express"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { productDetailsIdParamSchema } from "../../product/schemas/product.schema"
import { productSetupController } from "../controllers/productSetup.controller"

// Recorrido guiado del producto, montado bajo /products: avance por pasos (solo lectura) y finalizar
// (sale del borrador y entra a los cotizadores).
const productSetupRouter = Router()
productSetupRouter.use(authenticate)
productSetupRouter.get("/:id/setup", authorize("products:view"), validate(productDetailsIdParamSchema, "params"), productSetupController.show)
productSetupRouter.post("/:id/setup/complete", authorize("products:edit"), validate(productDetailsIdParamSchema, "params"), productSetupController.complete)

export default productSetupRouter
