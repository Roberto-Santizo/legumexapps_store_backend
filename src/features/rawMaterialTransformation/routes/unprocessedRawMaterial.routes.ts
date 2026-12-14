import { Router } from "express"
import multer from "multer"
import { unprocessedRawMaterialController as controller } from "../controllers/unprocessedRawMaterial.controller"
import { sourceBulkUpdateController as bulk } from "../controllers/sourceBulkUpdate.controller"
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
// Carga masiva (crear y actualizar por Excel): exige crear y editar. Va antes de /:id.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1 } })
const canBulk = [authorize("rawMaterialTransformations:create"), authorize("rawMaterialTransformations:edit")]
router.get("/bulk/export", ...canBulk, bulk.export)
router.post("/bulk/preview", ...canBulk, upload.single("file"), bulk.preview)
router.post("/bulk/confirm", ...canBulk, upload.single("file"), bulk.confirm)
router.get("/", authorize("rawMaterialTransformations:view"), validate(unprocessedRawMaterialQuerySchema, "query"), controller.index)
router.get("/:id", authorize("rawMaterialTransformations:view"), validate(unprocessedRawMaterialIdParamSchema, "params"), controller.show)
router.post("/", authorize("rawMaterialTransformations:create"), validate(createUnprocessedRawMaterialSchema), controller.store)
router.put("/:id", authorize("rawMaterialTransformations:edit"), validate(unprocessedRawMaterialIdParamSchema, "params"), validate(updateUnprocessedRawMaterialSchema), controller.update)

export default router
