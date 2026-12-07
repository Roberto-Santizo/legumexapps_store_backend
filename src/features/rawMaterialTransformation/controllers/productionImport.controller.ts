import type { Request, Response, NextFunction } from "express"
import { AppError } from "../../../shared/errors/AppError"
import { PRODUCTION_IMPORT_FILENAME } from "../constants/productionImport.constant"
import { productionImportService } from "../services/productionImport.service"
import { summarize } from "../services/productionImportPlan"

const handle = (operation: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
    try { await operation(req, res) }
    catch (error) { next(error) }
}

function file(req: Request) {
    if (!req.file) throw new AppError(422, "errors.bulk_import_missing_file")
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
    return req.file.buffer
}

export const productionImportController = {
    template: handle(async (_req, res) => {
        res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").attachment(PRODUCTION_IMPORT_FILENAME).send(await productionImportService.template())
    }),
    preview: handle(async (req, res) => {
        const result = await productionImportService.plan(file(req), req.user!.id)
        res.json({ data: {
            previewHash: result.previewHash, summary: summarize(result),
            issues: result.issues.map(issue => ({ sheet: issue.sheet, row: issue.row, field: issue.field, message: req.t(issue.key, issue.params) })),
            sources: result.sources, capacities: result.capacities, routes: result.routes,
        } })
    }),
    confirm: handle(async (req, res) => {
        const previewHash = typeof req.body?.previewHash === "string" ? req.body.previewHash : ""
        res.status(201).json({ message: req.t("success.production_import_completed"), data: await productionImportService.confirm(file(req), previewHash, req.user!.id) })
    }),
}
