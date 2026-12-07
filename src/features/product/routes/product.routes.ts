import { catalogIdParamSchema } from "../../../shared/schemas/catalogId.schema"
import { Router } from "express"
import multer from "multer"
import { productController } from "../controllers/product.controller"
import { showFixedProductDetails } from "../controllers/productDetails.controller"
import { exportProductCatalog } from "../controllers/productExport.controller"
import { validate } from "../../../shared/middlewares/validate"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { createProductSchema, updateProductSchema, updateProductStatusSchema, productIdParamSchema, productQuerySchema, productDetailsIdParamSchema } from "../schemas/product.schema"
import { duplicateProductSchema } from "../schemas/productDuplication.schema"

const productRouter = Router()

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
})

productRouter.use(authenticate)

productRouter.get("/", authorize("products:view"), validate(productQuerySchema, "query"), productController.index)
productRouter.get("/export", authorize("products:view"), exportProductCatalog)
// Carga masiva de Productos base -- ANTES de /:id para que "bulk-import" no se lea
// como un id. Mismo permiso que el formulario de crear producto (products:create).
productRouter.get("/bulk-import/template", authorize("products:create"), productController.downloadTemplate)
productRouter.post("/bulk-import/preview", authorize("products:create"), upload.single("file"), productController.previewImport)
productRouter.post("/bulk-import/confirm", authorize("products:create"), upload.single("file"), productController.confirmImport)
productRouter.post("/bulk-import", authorize("products:create"), upload.single("file"), productController.bulkImport)

productRouter.get("/:id", authorize("products:view"), validate(productIdParamSchema, "params"), productController.show)
productRouter.get("/:id/details", authorize("products:view"),
    validate(productDetailsIdParamSchema, "params"), showFixedProductDetails)
productRouter.post("/", authorize("products:create"), validate(createProductSchema), productController.store)
productRouter.post("/:id/duplicate", authorize("products:create"), validate(productDetailsIdParamSchema, "params"), validate(duplicateProductSchema), productController.duplicate)
productRouter.put("/:id", authorize("products:edit"), validate(productIdParamSchema, "params"), validate(updateProductSchema), productController.update)
productRouter.patch("/:id/status", authorize("products:edit"), validate(productIdParamSchema, "params"), validate(updateProductStatusSchema), productController.updateStatus)
productRouter.delete("/:id", authorize("products:delete"), validate(productIdParamSchema, "params"), productController.destroy)

productRouter.delete("/:id/permanent", authorize("products:delete"), validate(catalogIdParamSchema, "params"), productController.permanentlyDelete)

export default productRouter
