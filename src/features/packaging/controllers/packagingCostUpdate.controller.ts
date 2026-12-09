import type { Request, Response, NextFunction } from "express"
import { AppError } from "../../../shared/errors/AppError"
import { PACKAGING_COST_UPDATE_FILENAME } from "../constants/packagingCostUpdate.constant"
import { packagingCostUpdateService } from "../services/packagingCostUpdate.service"

const handle = (operation: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
    try { await operation(req, res) }
    catch (error) { next(error) }
}

function file(req: Request) {
    if (!req.file) throw new AppError(422, "errors.bulk_import_missing_file")
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
    return req.file.buffer
}

export const packagingCostUpdateController = {
    export: handle(async (_req, res) => {
        res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").attachment(PACKAGING_COST_UPDATE_FILENAME)
            .send(await packagingCostUpdateService.exportWorkbook())
    }),
    preview: handle(async (req, res) => {
        const result = await packagingCostUpdateService.preview(file(req))
        res.json({ data: {
            previewHash: result.issues.length ? null : result.previewHash,
            summary: { rows: result.rows, changed: result.changes.length, unchanged: result.unchanged, warnings: result.changes.reduce((total, change) => total + change.fields.filter(field => field.warning).length, 0) },
            changes: result.changes.map(({ next: _next, ...change }) => change),
            issues: result.issues.map(issue => ({ row: issue.row, field: issue.field, message: req.t(issue.key, issue.params) })),
        } })
    }),
    confirm: handle(async (req, res) => {
        const previewHash = typeof req.body?.previewHash === "string" ? req.body.previewHash : ""
        const result = await packagingCostUpdateService.confirm(file(req), previewHash)
        res.json({ message: req.t("success.packaging_costs_updated", { count: result.updated }), data: result })
    }),
}
