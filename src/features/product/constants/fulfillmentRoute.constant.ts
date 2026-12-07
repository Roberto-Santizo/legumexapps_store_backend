// Forma de surtido de un producto (cómo sale al contenedor):
// - direct: PCT, producto congelado terminado. Se procesa y sale de la línea directo al contenedor; sin reempaque.
// - warehouse: desde bodega. PCS (semielaborado guardado), PCI (importado) o una mezcla: se saca de bodega y pasa
//   UNA vez por la plantilla de reempaque, sobre el total de libras.
export const FULFILLMENT_ROUTES = ["direct", "warehouse"] as const
export type FulfillmentRoute = (typeof FULFILLMENT_ROUTES)[number]
