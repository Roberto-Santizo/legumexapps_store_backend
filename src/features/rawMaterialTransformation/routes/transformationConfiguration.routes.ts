import { Router } from "express"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { transformationConfigurationController as controller } from "../controllers/transformationConfiguration.controller"
import { operationConfigurationSchema, operationRateSchema, operationConfigurationQuerySchema, operationOptionsQuerySchema, operationOutputsQuerySchema } from "../schemas/transformationOperation.schema"
import { rawMaterialTransformationIdParamSchema } from "../schemas/rawMaterialTransformation.schema"
import { productionRouteOutputSchema } from "../schemas/productionRouteOutput.schema"

const router = Router()
router.use(authenticate)
// Operational access exposes only the template cost/identity, never salary or employee details.
router.get("/options", authorize("rawMaterialTransformations:view"), validate(operationOptionsQuerySchema, "query"), controller.options)
router.get("/outputs", authorize("rawMaterialTransformations:view"), validate(operationOutputsQuerySchema, "query"), controller.outputs)
router.get("/maintenance-options", authorize("transformationSettings:view"), controller.maintenanceOptions)
router.get("/rate", authorize("transformationSettings:view"), controller.rate)
router.put("/rate", authorize("transformationSettings:edit"), validate(operationRateSchema), controller.saveRate)
router.get("/", authorize("transformationSettings:view"), validate(operationConfigurationQuerySchema, "query"), controller.list)
router.post("/", authorize("transformationSettings:create"), validate(operationConfigurationSchema), controller.save)
// Ruta + MP procesada: exige el permiso de la ruta Y el de la transformación (crear o editar según exista).
const withOutput = [validate(productionRouteOutputSchema)]
router.post("/with-output/preview", authorize("transformationSettings:view"), authorize("rawMaterialTransformations:view"), ...withOutput, controller.previewWithOutput)
router.post("/with-output", authorize("transformationSettings:create"), authorize("rawMaterialTransformations:create"), authorize("rawMaterialTransformations:edit"), ...withOutput, controller.saveWithOutput)
router.post("/:id/with-output/preview", authorize("transformationSettings:view"), authorize("rawMaterialTransformations:view"), validate(rawMaterialTransformationIdParamSchema, "params"), ...withOutput, controller.previewWithOutput)
router.put("/:id/with-output", authorize("transformationSettings:edit"), authorize("rawMaterialTransformations:create"), authorize("rawMaterialTransformations:edit"), validate(rawMaterialTransformationIdParamSchema, "params"), ...withOutput, controller.saveWithOutput)
router.get("/:id/revisions", authorize("transformationSettings:view"), validate(rawMaterialTransformationIdParamSchema, "params"), controller.revisions)
router.get("/:id", authorize("transformationSettings:view"), validate(rawMaterialTransformationIdParamSchema, "params"), controller.show)
router.put("/:id", authorize("transformationSettings:edit"), validate(rawMaterialTransformationIdParamSchema, "params"), validate(operationConfigurationSchema), controller.save)
export default router
