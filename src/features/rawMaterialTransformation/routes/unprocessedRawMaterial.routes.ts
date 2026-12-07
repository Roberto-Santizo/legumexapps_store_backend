import { Router } from "express"
import { unprocessedRawMaterialController as controller } from "../controllers/unprocessedRawMaterial.controller"
import { validate } from "../../../shared/middlewares/validate"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import {
    createUnprocessedRawMaterialSchema,
    unprocessedRawMaterialIdParamSchema,
    unprocessedRawMaterialQuerySchema,
    updateUnprocessedRawMaterialSchema,
} from "../schemas/unprocessedRawMaterial.schema"

// Catálogo de materias primas de origen. Usa los permisos del módulo de transformación: ver para
// buscar y seleccionar; crear y editar para mantenerlo (editar el costo recalcula transformaciones).
const router = Router()
router.use(authenticate)
router.get("/", authorize("rawMaterialTransformations:view"), validate(unprocessedRawMaterialQuerySchema, "query"), controller.index)
router.get("/:id", authorize("rawMaterialTransformations:view"), validate(unprocessedRawMaterialIdParamSchema, "params"), controller.show)
router.post("/", authorize("rawMaterialTransformations:create"), validate(createUnprocessedRawMaterialSchema), controller.store)
router.put("/:id", authorize("rawMaterialTransformations:edit"), validate(unprocessedRawMaterialIdParamSchema, "params"), validate(updateUnprocessedRawMaterialSchema), controller.update)

export default router
