import { Router } from "express"
import multer from "multer"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { productionImportController as controller } from "../controllers/productionImport.controller"

// Libro "Producción": crea orígenes, rendimientos, rutas y transformaciones. Exige los mismos permisos que
// "Guardar ruta y actualizar costo" (la vista previa ejecuta la carga completa y la revierte).
const router = Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1 } })
const canImport = [authorize("transformationSettings:create"), authorize("rawMaterialTransformations:create"), authorize("rawMaterialTransformations:edit")]
router.use(authenticate)
router.get("/template", ...canImport, controller.template)
router.post("/preview", ...canImport, upload.single("file"), controller.preview)
router.post("/confirm", ...canImport, upload.single("file"), controller.confirm)

export default router
