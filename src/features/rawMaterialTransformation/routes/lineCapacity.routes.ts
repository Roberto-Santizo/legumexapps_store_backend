import { Router } from "express"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { lineCapacityController as controller } from "../controllers/lineCapacity.controller"
import { createLineCapacitySchema, lineCapacityQuerySchema, updateLineCapacitySchema } from "../schemas/transformationOperation.schema"
import { rawMaterialTransformationIdParamSchema } from "../schemas/rawMaterialTransformation.schema"

// Rendimientos por línea (lb/h por plantilla + materia prima de origen + etapa). Son parámetros de
// producción: mismos permisos que su mantenimiento. Editar un rendimiento recalcula transformaciones.
const router = Router()
router.use(authenticate)
router.get("/", authorize("transformationSettings:view"), validate(lineCapacityQuerySchema, "query"), controller.index)
router.get("/:id", authorize("transformationSettings:view"), validate(rawMaterialTransformationIdParamSchema, "params"), controller.show)
router.post("/", authorize("transformationSettings:create"), validate(createLineCapacitySchema), controller.store)
router.put("/:id", authorize("transformationSettings:edit"), validate(rawMaterialTransformationIdParamSchema, "params"), validate(updateLineCapacitySchema), controller.update)
export default router
