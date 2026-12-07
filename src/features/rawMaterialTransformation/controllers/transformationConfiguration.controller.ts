import type { Request, Response, NextFunction } from "express"
import { transformationConfigurationService as service } from "../services/transformationConfiguration.service"
import { transformationOutputService } from "../services/transformationOutput.service"
import { productionRouteOutputService } from "../services/productionRouteOutput.service"

function read(operation: (req: Request) => unknown) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ data: await operation(req) }) } catch (error) { next(error) }
    }
}
export const transformationConfigurationController = {
    list: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json(await service.paginatedList({ page: req.query.page ? Number(req.query.page) : undefined, limit: req.query.limit ? Number(req.query.limit) : undefined }, req.query.search as string | undefined)) }
        catch (error) { next(error) }
    },
    show: read(req => service.get(Number(req.params.id))),
    options: read(req => service.options({ sourceCode: req.query.sourceCode as string | undefined, targetCode: req.query.targetCode as string | undefined })),
    outputs: read(req => transformationOutputService.outputsForSource(req.query.sourceCode as string)),
    maintenanceOptions: read(() => service.options()), rate: read(() => service.rate()),
    revisions: read(req => service.revisions(Number(req.params.id))),
    save: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const id = req.params.id ? Number(req.params.id) : undefined
            res.status(id ? 200 : 201).json({ message: req.t("success.transformation_configuration_saved"), data: await service.save(id, req.body, req.user!.id) })
        } catch (error) { next(error) }
    },
    // "Guardar ruta y actualizar costo": ruta + MP procesada en una transacción; la vista previa usa el mismo camino.
    saveWithOutput: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const id = req.params.id ? Number(req.params.id) : undefined
            const data = await productionRouteOutputService.save(id, req.body, req.user!.id)
            res.status(id ? 200 : 201).json({ message: req.t(data.unchanged ? "success.production_route_output_unchanged" : "success.production_route_output_saved"), data })
        } catch (error) { next(error) }
    },
    previewWithOutput: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ data: await productionRouteOutputService.preview(req.params.id ? Number(req.params.id) : undefined, req.body, req.user!.id) }) }
        catch (error) { next(error) }
    },
    saveRate: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try { res.json({ message: req.t("success.transformation_rate_saved"), data: await service.saveRate(req.body, req.user!.id) }) }
        catch (error) { next(error) }
    },
}
