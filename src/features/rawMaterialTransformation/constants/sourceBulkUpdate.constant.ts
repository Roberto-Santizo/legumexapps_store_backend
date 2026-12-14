import { PRODUCTION_SHEETS } from "./productionImport.constant"

// Carga y actualización masiva de Materias primas de origen (2026-12-14): el sistema entrega un Excel con los orígenes
// vigentes; el usuario agrega filas (crea) o cambia nombre, tipo, costo o recuperación (actualiza) y lo sube. La llave es
// el código. Una fila igual a lo guardado se omite; un origen que no está en el archivo no se toca (nunca se borra).
// La hoja y sus columnas son las mismas que la hoja Orígenes del libro Producción.
export const SOURCE_BULK_FILENAME = "materias-primas-origen.xlsx"
export const SOURCE_BULK_SHEETS = { instructions: "Instrucciones", data: PRODUCTION_SHEETS.sources } as const

// Columna solo de consulta que trae el archivo exportado: no se importa.
export const SOURCE_BULK_TRANSFORMATIONS_HEADER = "Transformaciones (consulta)"

// Un costo o una recuperación que sube o baja este porcentaje o más se marca en la vista previa (no bloquea).
export const SOURCE_BULK_WARNING_PERCENT = 20
