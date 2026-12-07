import type { Request, Response, NextFunction } from "express"
import { productSetupService } from "../services/productSetup.service"

async function show(req: Request, res: Response, next: NextFunction): Promise<void> {
    try { res.json({ data: await productSetupService.getSetup(Number(req.params.id)) }) }
    catch (error) { next(error) }
}

async function complete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try { res.json({ message: req.t("success.product_setup_completed"), data: await productSetupService.completeSetup(Number(req.params.id)) }) }
    catch (error) { next(error) }
}

export const productSetupController = { show, complete }
