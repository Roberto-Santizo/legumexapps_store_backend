import { Request, Response, NextFunction } from "express"
import { unprocessedRawMaterialService as service } from "../services/unprocessedRawMaterial.service"
import type { UnprocessedRawMaterialQuery } from "../schemas/unprocessedRawMaterial.schema"

async function index(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const { page, limit, search } = req.query as unknown as UnprocessedRawMaterialQuery
        res.json(await service.list({ page, limit }, search))
    } catch (error) {
        next(error)
    }
}

async function show(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        res.json({ data: await service.get(Number(req.params.id)) })
    } catch (error) {
        next(error)
    }
}

async function store(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const data = await service.create(req.body)
        res.status(201).json({ message: req.t("success.unprocessed_raw_material_created", { code: data.code }), data })
    } catch (error) {
        next(error)
    }
}

async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const data = await service.update(Number(req.params.id), req.body, req.user!.id)
        res.json({ message: req.t("success.unprocessed_raw_material_updated", { code: data.code, count: data.recalculatedTransformations }), data })
    } catch (error) {
        next(error)
    }
}

export const unprocessedRawMaterialController = { index, show, store, update }
