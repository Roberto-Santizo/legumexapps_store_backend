// Orden fijo de los pasos del recorrido guiado del producto. "product" incluye la pregunta inicial
// (¿cómo se obtiene?: PCT o desde bodega). Debe coincidir con el frontend (schema/productSetup.schema.ts).
// Presentación va ANTES de la receta (2026-12-10): la receta se captura en libras por caja y necesita el SKU.
export const PRODUCT_SETUP_STEPS = ["product", "presentation", "rawMaterials", "ingredients", "packaging", "repacking", "summary"] as const
export type ProductSetupStep = (typeof PRODUCT_SETUP_STEPS)[number]
