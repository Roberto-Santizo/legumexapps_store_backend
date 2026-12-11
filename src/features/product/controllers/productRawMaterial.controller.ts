import { Request, Response, NextFunction } from "express"
import { productRawMaterialService } from "../services/productRawMaterial.service"

async function index(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const productRawMaterials = await productRawMaterialService.listProductRawMaterials()
        res.json({ data: productRawMaterials })
    } catch (error) {
        next(error)
    }
}

async function show(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const productRawMaterialId = Number(req.params.id)
        const productRawMaterial = await productRawMaterialService.getProductRawMaterialById(productRawMaterialId)
        res.json({ data: productRawMaterial })
    } catch (error) {
        next(error)
    }
}

async function store(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const productRawMaterial = await productRawMaterialService.createProductRawMaterial(req.body)
        res.status(201).json({
            message: req.t("success.created", { resource: req.t("resources.ProductRawMaterial") }),
            data: productRawMaterial
        })
    } catch (error) {
        next(error)
    }
}

async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const productRawMaterialId = Number(req.params.id)
        const productRawMaterial = await productRawMaterialService.updateProductRawMaterial(productRawMaterialId, req.body)
        res.json({
            message: req.t("success.updated", { resource: req.t("resources.ProductRawMaterial") }),
            data: productRawMaterial
        })
    } catch (error) {
        next(error)
    }
}

async function destroy(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
        const productRawMaterialId = Number(req.params.id)
        await productRawMaterialService.deleteProductRawMaterial(productRawMaterialId)
        res.json({ message: req.t("success.deleted", { resource: req.t("resources.ProductRawMaterial") }) })
    } catch (error) {
        next(error)
    }
}

export const productRawMaterialController = {
    index,
    show,
    store,
    update,
    destroy,
}
