// Orden fijo de los pasos del recorrido guiado del producto. "product" incluye la pregunta inicial
// (¿cómo se obtiene?: PCT o desde bodega). Debe coincidir con el frontend (schema/productSetup.schema.ts).
export const PRODUCT_SETUP_STEPS = ["product", "rawMaterials", "ingredients", "presentation", "packaging", "repacking", "summary"] as const
export type ProductSetupStep = (typeof PRODUCT_SETUP_STEPS)[number]
