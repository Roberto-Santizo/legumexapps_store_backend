// Productos: una fila por producto con su ÚNICO SKU (un producto = un SKU con su fórmula, 2026-12-10).
export type ProductImportField =
    | "skuCode"
    | "presentationLabel"
    | "boxesPerPallet"
    | "bagsPerBox"
    | "unitsPerIntermediatePackage"
    | "subCategory"
    | "category"
    | "client"
    | "displayName"
    | "displayNameEn"
    | "additionalCostPerUnit"

interface ImportColumnDef {
    header: string
    aliases: string[]
}

// Aliases ya normalizados con normalizeImportText (minúsculas, sin acentos).
export const PRODUCT_IMPORT_COLUMNS: Record<ProductImportField, ImportColumnDef> = {
    skuCode: { header: "SKU / Número de artículo", aliases: ["sku / numero de articulo", "sku", "sku code", "codigo sku"] },
    presentationLabel: { header: "Presentación", aliases: ["presentacion", "presentation"] },
    boxesPerPallet: { header: "Cajas por palet", aliases: ["cajas por palet", "cajas por pallet"] },
    bagsPerBox: { header: "Unidades por caja", aliases: ["unidades por caja", "bolsas por caja"] },
    unitsPerIntermediatePackage: { header: "Unidades por empaque intermedio", aliases: ["unidades por empaque intermedio"] },
    category: { header: "Categoría", aliases: ["categoria", "category"] },
    subCategory: { header: "Subcategoría", aliases: ["subcategoria", "sub categoria", "subcategory"] },
    client: { header: "Cliente", aliases: ["cliente", "client"] },
    displayName: { header: "Nombre del producto", aliases: ["nombre del producto", "nombre", "product name"] },
    displayNameEn: { header: "Nombre del producto (inglés)", aliases: ["nombre del producto (ingles)", "nombre (ingles)", "product name (english)"] },
    additionalCostPerUnit: { header: "Costo adicional por unidad", aliases: ["costo adicional por unidad", "costo adicional", "additional cost per unit"] },
}

export const REQUIRED_PRODUCT_IMPORT_FIELDS: ProductImportField[] = [
    "skuCode",
    "presentationLabel",
    "boxesPerPallet",
    "bagsPerBox",
    "category",
    "subCategory",
    "client",
    "displayName",
]

export const MAX_PRODUCT_IMPORT_ROWS = 5000
