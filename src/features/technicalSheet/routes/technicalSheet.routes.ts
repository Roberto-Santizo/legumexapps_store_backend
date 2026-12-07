import { Router } from "express"
import { z } from "zod"
import { authenticate } from "../../../shared/middlewares/authenticate"
import { authorize } from "../../../shared/middlewares/authorize"
import { validate } from "../../../shared/middlewares/validate"
import { calculateQuoteSchema } from "../../quote/schemas/quote.schema"
import { quoteOrderIdParamSchema } from "../../quoteReview/schemas/quoteReview.schema"
import { technicalSheetController } from "../controllers/technicalSheet.controller"

// Hoja técnica de costos: costos internos de la empresa. Exige el permiso propio quotes:technicalSheet (administración
// y gerencia) además de poder usar el cotizador interno.
const technicalSheetRouter = Router()
technicalSheetRouter.use(authenticate)
technicalSheetRouter.post("/", authorize("quotes:calculate"), authorize("quotes:technicalSheet"), validate(calculateQuoteSchema), technicalSheetController.download)

// Tabla detallada de la revisión gerencial (mismo permiso que la revisión).
technicalSheetRouter.get("/reviews/:orderId", authorize("quotes:review"), validate(quoteOrderIdParamSchema, "params"), technicalSheetController.review)

// Tabla de costos de una cotización ya calculada (vista previa o guardada) en las pantallas del admin: mismo permiso
// que ver esos costos en el cotizador interno. Solo se exige la forma mínima; lo demás lo lee el desglose con cuidado.
const calculationRowsSchema = z.object({ calculation: z.looseObject({
    totalUnits: z.number().nonnegative(), totalCost: z.number(), breakdown: z.looseObject({}),
    productVariantId: z.number().int().positive().optional(),
}) })
technicalSheetRouter.post("/rows", authorize("quotes:calculate"), validate(calculationRowsSchema), technicalSheetController.rows)

export default technicalSheetRouter
