import type { Request, Response, NextFunction } from "express"
import { resolveContentLanguage } from "../../../shared/utils/translation.util"
import { technicalSheetService } from "../services/technicalSheet.service"

// Descarga la hoja técnica de costos (.xlsx) del cálculo del cotizador interno. No guarda nada.
async function download(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const { buffer, fileName } = await technicalSheetService.generate(req.body, resolveContentLanguage(req.language))
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`)
        res.setHeader("Cache-Control", "no-store")
        res.send(buffer)
    } catch (error) { next(error) }
}

// Revisión de gerencia: desglose de cada línea guardada del pedido, en JSON para la tabla de la pantalla.
async function review(req: Request, res: Response, next: NextFunction): Promise<void> {
    try { res.json({ data: await technicalSheetService.reviewRows(String(req.params.orderId)) }) }
    catch (error) { next(error) }
}

// Desglose en filas de una cotización ya calculada (cualquier pantalla del admin que muestre costos).
async function rows(req: Request, res: Response, next: NextFunction): Promise<void> {
    try { res.json({ data: await technicalSheetService.calculationRows(req.body.calculation) }) }
    catch (error) { next(error) }
}

export const technicalSheetController = { download, review, rows }
