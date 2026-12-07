// Recorrido guiado para crear un producto (2026-12-03). El producto nace en borrador y solo se ofrece en
// los cotizadores cuando se completa. null = producto anterior al recorrido (importado, duplicado, jugo):
// se trata como completo para no sacar del cotizador lo que ya funcionaba.
export const PRODUCT_SETUP_STATUSES = ["draft", "complete"] as const
export type ProductSetupStatus = (typeof PRODUCT_SETUP_STATUSES)[number]
