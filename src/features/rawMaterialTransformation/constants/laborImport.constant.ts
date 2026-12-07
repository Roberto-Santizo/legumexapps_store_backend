import type { LaborCalculationInput, SaveLaborLineInput } from "../schemas/laborTemplate.schema"

export type LaborImportLine = Omit<SaveLaborLineInput, "expectedVersion"> & { revision: number }
export type LaborImportSettings = Pick<LaborCalculationInput, "weeklyHours" | "benefits">

export const LABOR_IMPORT_FILENAME = "plantilla-rrhh-sueldos.xlsx"
export const LABOR_IMPORT_SHEET = "Sueldos"
// LÍNEA y TURNO (2026-12-02) permiten crear líneas nuevas desde el archivo. Son opcionales: el formato anterior
// de cinco columnas sigue válido y resuelve la línea por el código de la posición.
export const LABOR_IMPORT_COLUMNS = ["LÍNEA", "TURNO", "PLANTILLA", "NO. POSICION", "PUESTO", "Salario Mensual", "Bono Decreto"] as const
export const LABOR_IMPORT_OPTIONAL_COLUMNS: readonly string[] = ["LÍNEA", "TURNO"]
export const LABOR_IMPORT_COLUMN = { line: 0, shift: 1, template: 2, position: 3, jobTitle: 4, salary: 5, bonus: 6 } as const
// La plantilla descargable trae solo estas líneas como ejemplo de formato (no el catálogo completo).
export const LABOR_IMPORT_EXAMPLE_LINES = 2
export const LABOR_IMPORT_MAX_ROWS = 10000
