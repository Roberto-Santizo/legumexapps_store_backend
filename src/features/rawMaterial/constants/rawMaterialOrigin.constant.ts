// Origen de una materia prima del catálogo:
// - plant: procesada en planta (su costo sale de Transformación o se captura a mano).
// - imported: PCI, producto congelado importado. Llega listo: costo = precio + flete + aduana (USD/lb) y
//   no pasa por etapas de transformación. Un producto con PCI nunca puede salir como PCT (directo).
export const RAW_MATERIAL_ORIGINS = ["plant", "imported"] as const
export type RawMaterialOrigin = (typeof RAW_MATERIAL_ORIGINS)[number]
