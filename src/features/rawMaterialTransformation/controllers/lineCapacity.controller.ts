import type { Request, Response, NextFunction } from "express"
import { lineCapacityService as service } from "../services/lineCapacity.service"
import type { LineCapacityQuery } from "../schemas/transformationOperation.schema"

export const lineCapacityController = {
    index: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json(await service.list(req.query as unknown as LineCapacityQuery)) } catch (error) { next(error) }
    },
    show: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ data: await service.get(Number(req.params.id)) }) } catch (error) { next(error) }
    },
    store: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const data = await service.create(req.body, req.user!.id)
            res.status(201).json({ message: req.t("success.transformation_line_capacity_saved", { count: data.recalculatedTransformations }), data })
        } catch (error) { next(error) }
    },
    update: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const data = await service.update(Number(req.params.id), req.body, req.user!.id)
            res.json({ message: req.t("success.transformation_line_capacity_saved", { count: data.recalculatedTransformations }), data })
        } catch (error) { next(error) }
    },
}
