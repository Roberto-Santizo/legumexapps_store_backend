import type { OPERATION_STAGES, PRODUCT_STATES } from "../schemas/transformationOperation.schema"
import type { TransformationCostBasis, TransformationCostCategory } from "./rawMaterialTransformation.constant"

// Libro "Producción" (carga masiva, 2026-12-07): orígenes, rendimientos por línea, rutas y costos de transformación
// en hojas separadas y ordenadas como el flujo. Las llaves son siempre códigos, nunca nombres. Solo crea: una fila
// idéntica a lo que ya existe se omite; una distinta se rechaza (los cambios se hacen en cada pantalla).
export const PRODUCTION_IMPORT_FILENAME = "carga-produccion.xlsx"
export const PRODUCTION_IMPORT_MAX_ROWS = 5000

export const PRODUCTION_SHEETS = {
    instructions: "Instrucciones",
    catalog: "Catálogo",
    sources: "Orígenes",
    capacities: "Rendimientos por línea",
    routes: "Rutas",
    costs: "Costos de transformación",
} as const

export interface ProductionColumn<TKey extends string = string> {
    key: TKey
    header: string
    // Encabezados alternativos aceptados, ya normalizados (minúsculas, sin acentos).
    aliases?: string[]
    required?: boolean
    width: number
    note: string
}

export const SOURCE_COLUMNS: ProductionColumn<"code" | "displayName" | "ingredientType" | "costPerPound" | "yieldPercentage">[] = [
    { key: "code", header: "Código de origen", aliases: ["codigo", "codigo origen"], required: true, width: 20, note: "Código fijo y único de la materia prima tal como se compra (por ejemplo PINA-MD2). No se puede cambiar después." },
    { key: "displayName", header: "Nombre", required: true, width: 36, note: "Nombre de la materia prima de origen." },
    { key: "ingredientType", header: "Tipo de materia prima", aliases: ["tipo"], required: true, width: 20, note: "Fruta, Vegetal, Pulpa u Otro. Lo heredan todas las materias primas procesadas de este origen." },
    { key: "costPerPound", header: "Costo por libra (USD)", aliases: ["costo por libra", "costo por libra usd"], required: true, width: 20, note: "Precio de compra en dólares por libra, hasta 12 decimales." },
    { key: "yieldPercentage", header: "Recuperación (%)", aliases: ["recuperacion", "rendimiento (%)", "rendimiento"], required: true, width: 18, note: "Libras de producto por cada 100 lb que entran (por ejemplo 45 o 45 %). Es una sola por origen: si dos cortes rinden distinto, son dos orígenes." },
]

// Mismo formato que el archivo de rendimientos de planta: línea + SKU + libras por hora (en libras de ese SKU).
export const CAPACITY_COLUMNS: ProductionColumn<"templateCode" | "skuCode" | "capacityLbPerHour">[] = [
    { key: "templateCode", header: "Código de línea", aliases: ["codigo linea", "linea", "codigo de plantilla", "codigo plantilla", "plantilla"], required: true, width: 20, note: "Código de la línea de planta (por ejemplo 1REM2A) o de su plantilla (MOD-1REM2A). Vea la hoja Catálogo." },
    { key: "skuCode", header: "Código de SKU", aliases: ["codigo sku", "sku"], required: true, width: 22, note: "SKU que sale de la línea: el código de la materia prima procesada (salida de una ruta) o del producto. Puede cargarse antes de que exista." },
    { key: "capacityLbPerHour", header: "Libras por hora", aliases: ["lb/h", "lb por hora", "rendimiento", "rendimieto", "rendimiento (lb/h)"], required: true, width: 16, note: "Libras de ese SKU que saca la línea por hora, hasta 4 decimales." },
]

export const ROUTE_COLUMNS: ProductionColumn<"outputCode" | "outputName" | "outputNameEn" | "routeName" | "sourceCode" | "targetState" | "stage" | "templateCode">[] = [
    { key: "outputCode", header: "Código de salida", aliases: ["codigo mp procesada", "salida"], required: true, width: 20, note: "Código de la materia prima procesada que produce la ruta. Escriba una fila por etapa con el mismo código de salida." },
    { key: "outputName", header: "Nombre de salida", aliases: ["nombre mp procesada"], width: 34, note: "Nombre de la materia prima procesada. Basta en la primera fila de la ruta." },
    { key: "outputNameEn", header: "Nombre de salida (inglés)", aliases: ["nombre de salida (ingles)", "nombre ingles"], width: 30, note: "Opcional. Basta en la primera fila de la ruta." },
    { key: "routeName", header: "Nombre de la ruta", aliases: ["ruta"], width: 30, note: "Opcional. Si se deja vacío, la ruta se llama como la salida." },
    { key: "sourceCode", header: "Código de origen", aliases: ["origen"], width: 20, note: "Origen del que sale el producto. Basta en la primera fila de la ruta." },
    { key: "targetState", header: "Estado de salida", width: 18, note: "Estado del producto terminado: Lavado, Recortado, Congelado o Semielaborado. Basta en la primera fila." },
    { key: "stage", header: "Etapa", required: true, width: 22, note: "Una etapa por fila: Recepción, Lavado, Recorte, Proceso o Túnel. Cada etapa una sola vez por ruta." },
    { key: "templateCode", header: "Código de plantilla", aliases: ["plantilla", "codigo de linea", "codigo linea", "linea"], required: true, width: 22, note: "Plantilla (o código de línea) que hace esta etapa. Necesita su rendimiento para el Código de salida en la hoja Rendimientos por línea (o ya en el sistema)." },
]
// Columna de versiones anteriores del libro: se ignora (el rendimiento ya se mide en libras de la salida).
export const ROUTE_IGNORED_HEADERS = ["conversion (%)", "conversion", "% conversion"]

export const COST_COLUMNS: ProductionColumn<"outputCode" | "freightPerPound" | "inputQuantityPounds" | "category" | "conceptName" | "costBasis" | "amount" | "poundsPerUnit">[] = [
    { key: "outputCode", header: "Código de salida", aliases: ["salida"], required: true, width: 20, note: "El mismo código de salida de la hoja Rutas. Cada ruta necesita al menos una fila aquí (con el flete)." },
    { key: "freightPerPound", header: "Flete por libra (USD)", aliases: ["flete", "flete por libra"], width: 18, note: "Flete en dólares por libra de entrada. Escriba 0 si no aplica: un vacío no significa cero. Basta en la primera fila." },
    { key: "inputQuantityPounds", header: "Cantidad de entrada (lb)", aliases: ["cantidad (lb)", "cantidad"], width: 20, note: "Opcional. Libras de origen de la corrida, solo para la estimación; no cambia el costo por libra." },
    { key: "category", header: "Categoría", width: 16, note: "Empaques u Otros costos. La mano de obra no se captura aquí: sale de las plantillas de la ruta." },
    { key: "conceptName", header: "Concepto", width: 30, note: "Nombre del costo (bolsa, sticker, electricidad...). Deje vacías las columnas del concepto si la ruta no tiene costos adicionales." },
    { key: "costBasis", header: "Base del costo", aliases: ["base"], width: 22, note: "Por libra procesada, Por libra de entrada, Por unidad o Por lote." },
    { key: "amount", header: "Monto (USD)", aliases: ["monto"], width: 16, note: "Importe en dólares según la base. Cero es válido." },
    { key: "poundsPerUnit", header: "Libras por unidad", aliases: ["libras por lote", "libras por unidad o lote"], width: 18, note: "Solo para Por unidad o Por lote: libras procesadas que cubre una unidad o un lote." },
]

// Palabras que acepta cada lista (normalizadas). La primera de cada clave es la que muestra la plantilla.
export const INGREDIENT_TYPE_LABELS = {
    fruit: ["Fruta", "fruit"], vegetable: ["Vegetal", "vegetales", "vegetable"], pulp: ["Pulpa", "pulp"], other: ["Otro", "other"],
} as const
export const STAGE_LABELS: Record<typeof OPERATION_STAGES[number], string[]> = {
    reception: ["Recepción", "recepcion de materia prima", "reception"],
    washing: ["Lavado", "washing"],
    trimming: ["Recorte", "trimming"],
    processing: ["Proceso", "processing"],
    freezing: ["Túnel", "tunel (congelado)", "congelado", "tunel de congelado", "freezing"],
}
export const STATE_LABELS: Record<typeof PRODUCT_STATES[number], string[]> = {
    raw_material: ["Materia prima", "raw_material"],
    washed: ["Lavado", "washed"],
    trimmed: ["Recortado", "trimmed"],
    frozen: ["Congelado", "frozen"],
    semi_processed: ["Semielaborado", "semi_processed"],
}
// La mano de obra directa sale de las plantillas de la ruta (desde 2026-11-19 no se captura a mano).
export const COST_CATEGORY_LABELS: Record<Exclude<TransformationCostCategory, "direct_labor">, string[]> = {
    packaging: ["Empaques", "empaque", "packaging"],
    other: ["Otros costos", "otros", "otro", "other"],
}
export const COST_BASIS_LABELS: Record<TransformationCostBasis, string[]> = {
    per_processed_pound: ["Por libra procesada", "per_processed_pound"],
    per_input_pound: ["Por libra de entrada", "per_input_pound"],
    per_unit: ["Por unidad", "por unidad (bolsa, sticker...)", "per_unit"],
    per_batch: ["Por lote", "per_batch"],
}
