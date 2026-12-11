// Libro de carga de productos (2026-12-10): un producto = un SKU con su propia fórmula, como el sistema de Legumex.
// Hoja "Productos": una fila por producto con su único SKU. Hoja "Fórmula": una fila por línea de la fórmula
// (materia prima en libras por caja, empaque en unidades por caja), copiada de su sistema.
export const PRODUCT_SHEET = "Productos"
export const FORMULA_SHEET = "Fórmula"

// Aliases ya normalizados con normalizeImportText (minúsculas, sin acentos).
export const FORMULA_COLUMNS = {
    skuCode: { header: "SKU", aliases: ["sku", "sku / numero de articulo", "codigo sku"] },
    code: { header: "Código", aliases: ["codigo", "codigo mp", "code"] },
    description: { header: "Descripción", aliases: ["descripcion", "description"] },
    quantity: { header: "Cantidad por caja", aliases: ["cantidad por caja", "cantidad", "quantity per box"] },
    group: { header: "Grupo de opciones", aliases: ["grupo de opciones", "option group"] },
    isDefault: { header: "Predeterminado", aliases: ["predeterminado", "default"] },
}
export type FormulaField = keyof typeof FORMULA_COLUMNS
export const REQUIRED_FORMULA_FIELDS: FormulaField[] = ["skuCode", "code", "quantity"]

export const MAX_FORMULA_ROWS = 10000
