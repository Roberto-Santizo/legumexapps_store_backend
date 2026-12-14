import type { Request, Response, NextFunction } from "express"
import { AppError } from "../../../shared/errors/AppError"
import { SOURCE_BULK_FILENAME } from "../constants/sourceBulkUpdate.constant"
import { sourceBulkUpdateService } from "../services/sourceBulkUpdate.service"

const handle = (operation: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
    try { await operation(req, res) }
    catch (error) { next(error) }
}

function file(req: Request) {
    if (!req.file) throw new AppError(422, "errors.bulk_import_missing_file")
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
    return req.file.buffer
}

export const sourceBulkUpdateController = {
    export: handle(async (_req, res) => {
        res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").attachment(SOURCE_BULK_FILENAME).send(await sourceBulkUpdateService.exportWorkbook())
    }),
    preview: handle(async (req, res) => {
        const result = await sourceBulkUpdateService.preview(file(req), req.user!.id)
        res.json({ data: {
            previewHash: result.issues.length ? null : result.previewHash,
            summary: {
                rows: result.rows, created: result.created.length, updated: result.updated.length, unchanged: result.unchanged,
                recalculated: result.updated.reduce((total, source) => total + source.transformations.length, 0),
                warnings: result.updated.reduce((total, source) => total + source.fields.filter(field => field.warning).length, 0),
            },
            created: result.created,
            updated: result.updated,
            issues: result.issues.map(issue => ({ row: issue.row, field: issue.field, message: req.t(issue.key, issue.params) })),
        } })
    }),
    confirm: handle(async (req, res) => {
        const previewHash = typeof req.body?.previewHash === "string" ? req.body.previewHash : ""
        const result = await sourceBulkUpdateService.confirm(file(req), previewHash, req.user!.id)
        res.json({ message: req.t("success.unprocessed_raw_materials_bulk_saved", result), data: result })
    }),
}
