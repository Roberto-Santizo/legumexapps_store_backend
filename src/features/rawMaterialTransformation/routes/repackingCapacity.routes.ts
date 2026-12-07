import { Router } from "express"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { repackingCapacityController as controller } from "../controllers/repackingCapacity.controller"
import { createRepackingCapacitySchema, updateRepackingCapacitySchema } from "../schemas/repackingCapacity.schema"
import { rawMaterialTransformationIdParamSchema } from "../schemas/rawMaterialTransformation.schema"

// Rendimientos de reempaque (lb/h por presentación). Parámetros de producción: mismos permisos que los
// rendimientos por línea.
const router = Router()
router.use(authenticate)
router.get("/", authorize("transformationSettings:view"), controller.index)
router.get("/:id", authorize("transformationSettings:view"), validate(rawMaterialTransformationIdParamSchema, "params"), controller.show)
router.post("/", authorize("transformationSettings:create"), validate(createRepackingCapacitySchema), controller.store)
router.put("/:id", authorize("transformationSettings:edit"), validate(rawMaterialTransformationIdParamSchema, "params"), validate(updateRepackingCapacitySchema), controller.update)
export default router
