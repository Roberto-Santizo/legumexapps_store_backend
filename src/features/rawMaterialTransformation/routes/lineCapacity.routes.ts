import { Router } from "express"
import multer from "multer"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { lineCapacityController as controller } from "../controllers/lineCapacity.controller"
import { lineCapacityImportController as bulk } from "../controllers/lineCapacityImport.controller"
import { createLineCapacitySchema, lineCapacityQuerySchema, updateLineCapacitySchema } from "../schemas/transformationOperation.schema"
import { rawMaterialTransformationIdParamSchema } from "../schemas/rawMaterialTransformation.schema"

// Rendimientos por línea (lb/h por línea + SKU). Son parámetros de producción: mismos permisos que su
// mantenimiento. Editar un rendimiento recalcula transformaciones.
const router = Router()
router.use(authenticate)
// Carga por Excel (el archivo de planta tal cual): crear y editar. Va antes de /:id.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1 } })
const canBulk = [authorize("transformationSettings:create"), authorize("transformationSettings:edit")]
router.get("/bulk/export", ...canBulk, bulk.export)
router.post("/bulk/preview", ...canBulk, upload.single("file"), bulk.preview)
router.post("/bulk/confirm", ...canBulk, upload.single("file"), bulk.confirm)
router.get("/", authorize("transformationSettings:view"), validate(lineCapacityQuerySchema, "query"), controller.index)
router.get("/:id", authorize("transformationSettings:view"), validate(rawMaterialTransformationIdParamSchema, "params"), controller.show)
router.post("/", authorize("transformationSettings:create"), validate(createLineCapacitySchema), controller.store)
router.put("/:id", authorize("transformationSettings:edit"), validate(rawMaterialTransformationIdParamSchema, "params"), validate(updateLineCapacitySchema), controller.update)
export default router
