import type { Request, Response, NextFunction } from "express"
import { AppError } from "../../../shared/errors/AppError"
import { LINE_CAPACITY_IMPORT_FILENAME } from "../constants/lineCapacityImport.constant"
import { lineCapacityImportService, summarize } from "../services/lineCapacityImport.service"

const handle = (operation: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
    try { await operation(req, res) }
    catch (error) { next(error) }
}

function file(req: Request) {
    if (!req.file) throw new AppError(422, "errors.bulk_import_missing_file")
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) throw new AppError(422, "errors.bulk_import_invalid_xlsx")
    return req.file.buffer
}

export const lineCapacityImportController = {
    export: handle(async (_req, res) => {
        res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").attachment(LINE_CAPACITY_IMPORT_FILENAME).send(await lineCapacityImportService.exportWorkbook())
    }),
    preview: handle(async (req, res) => {
        const result = await lineCapacityImportService.preview(file(req), req.user!.id)
        res.json({ data: {
            previewHash: result.issues.length ? null : result.previewHash,
            summary: summarize(result),
            created: result.created,
            updated: result.updated,
            unknownLines: result.unknownLines,
            issues: result.issues.map(issue => ({ row: issue.row, field: issue.field, message: req.t(issue.key, issue.params) })),
        } })
    }),
    confirm: handle(async (req, res) => {
        const previewHash = typeof req.body?.previewHash === "string" ? req.body.previewHash : ""
        const result = await lineCapacityImportService.confirm(file(req), previewHash, req.user!.id)
        res.json({ message: req.t("success.line_capacities_bulk_saved", result), data: result })
    }),
}
