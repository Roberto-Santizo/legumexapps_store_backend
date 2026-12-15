// Carga de Rendimientos por línea (2026-12-14): el mismo archivo que entrega planta (LINEA | CODIGO LINEA |
// CODIGO SKU | PRODUCTO | RENDIMIENTO), tal cual. Crea y actualiza; los rendimientos en cero y las líneas que no
// existen en el sistema se omiten (se listan en la vista previa), no detienen la carga.
export const LINE_CAPACITY_IMPORT_FILENAME = "rendimientos-por-linea.xlsx"
export const LINE_CAPACITY_IMPORT_MAX_ROWS = 5000
export const LINE_CAPACITY_SHEETS = { instructions: "Instrucciones", data: "Rendimientos" } as const
// Cambio de rendimiento desde el que la vista previa lo resalta.
export const LINE_CAPACITY_WARNING_PERCENT = 20

export type LineCapacityColumnKey = "lineName" | "lineCode" | "skuCode" | "productName" | "capacityLbPerHour" | "isPrimary"
export interface LineCapacityColumn { key: LineCapacityColumnKey; header: string; aliases: string[]; required: boolean; width: number; note: string }

// Alias ya normalizados (minúsculas, sin acentos). "rendimieto" viene así en el archivo de planta.
export const LINE_CAPACITY_COLUMNS: LineCapacityColumn[] = [
    { key: "lineName", header: "Línea", aliases: ["linea", "nombre de linea"], required: false, width: 34, note: "Solo consulta: nombre de la línea." },
    { key: "lineCode", header: "Código de línea", aliases: ["codigo linea", "codigo de linea", "codigo de plantilla", "codigo plantilla", "plantilla"], required: true, width: 18, note: "Código de la línea de planta (1REM2A) o de su plantilla (MOD-1REM2A)." },
    { key: "skuCode", header: "Código de SKU", aliases: ["codigo sku", "codigo de sku", "sku"], required: true, width: 20, note: "SKU que sale de la línea: materia prima procesada o producto. Puede cargarse antes de que exista." },
    { key: "productName", header: "Producto", aliases: ["producto", "nombre", "descripcion"], required: false, width: 46, note: "Solo consulta: nombre del SKU." },
    { key: "capacityLbPerHour", header: "Rendimiento (lb/h)", aliases: ["rendimiento", "rendimieto", "rendimiento (lb/h)", "libras por hora", "lb/h"], required: true, width: 18, note: "Libras de ese SKU por hora de línea. En cero o vacío la fila se omite." },
    { key: "isPrimary", header: "Principal", aliases: ["principal", "linea principal"], required: false, width: 12, note: "Opcional. Sí = línea principal del SKU (la que usa el reempaque cuando tiene varias líneas)." },
]
export const PRIMARY_YES = ["si", "s", "x", "1", "true", "yes", "principal"]
