import type { Request, Response, NextFunction } from "express"
import { repackingCapacityService as service } from "../services/repackingCapacity.service"

export const repackingCapacityController = {
    index: async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ data: await service.list() }) } catch (error) { next(error) }
    },
    show: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ data: await service.get(Number(req.params.id)) }) } catch (error) { next(error) }
    },
    store: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.status(201).json({ message: req.t("success.repacking_capacity_saved"), data: await service.create(req.body, req.user!.id) }) } catch (error) { next(error) }
    },
    update: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ message: req.t("success.repacking_capacity_saved"), data: await service.update(Number(req.params.id), req.body, req.user!.id) }) } catch (error) { next(error) }
    },
}
