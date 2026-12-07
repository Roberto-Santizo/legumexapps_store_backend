import type { Transaction } from "sequelize"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import ProductRawMaterial from "../models/ProductRawMaterial.model"

// ¿La receta activa del producto tiene alguna materia prima importada (PCI)? Un producto así sale siempre
// desde bodega: nunca puede guardarse ni cotizarse como PCT (directo a contenedor).
export async function productHasImportedRawMaterial(productId: number, transaction?: Transaction): Promise<boolean> {
    const count = await ProductRawMaterial.count({
        where: { productId, isActive: true },
        include: [{ model: RawMaterial, as: "usedRawMaterial", required: true, where: { origin: "imported" }, attributes: [] }],
        transaction,
    })
    return count > 0
}
