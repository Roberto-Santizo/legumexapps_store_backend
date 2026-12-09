import { normalizeImportText, type ImportColumnDef } from "../../../shared/utils/excelImport.util"
import { PACKAGING_IMPORT_COLUMNS } from "./packagingImport.constant"

// Actualización masiva de costos de empaques (2026-12-09): el sistema entrega un Excel con los costos y límites
// vigentes; el usuario cambia lo que necesita y lo sube. La llave es el Código; Nombre, Rol y Clasificación son
// solo de consulta (no se importan).
export const PACKAGING_COST_FIELDS = [
    "unitCost", "lowVolumeMaximumQuantity",
    "mediumVolumeUnitCost", "mediumVolumeMaximumQuantity",
    "highVolumeUnitCost", "highVolumeMaximumQuantity",
    "fourthVolumeUnitCost", "fourthVolumeMaximumQuantity",
] as const
export type PackagingCostField = typeof PACKAGING_COST_FIELDS[number]
export const PACKAGING_COST_AMOUNT_FIELDS: readonly PackagingCostField[] = ["unitCost", "mediumVolumeUnitCost", "highVolumeUnitCost", "fourthVolumeUnitCost"]

export type PackagingCostUpdateColumn = "code" | "displayName" | "packagingRole" | "classification" | PackagingCostField

const column = (header: string): ImportColumnDef => ({ header, aliases: [normalizeImportText(header)] })

// Los encabezados de costos y límites son los mismos de la carga masiva de empaques.
export const PACKAGING_COST_UPDATE_COLUMNS: Record<PackagingCostUpdateColumn, ImportColumnDef> = {
    code: column(PACKAGING_IMPORT_COLUMNS.code.header),
    displayName: column(PACKAGING_IMPORT_COLUMNS.displayName.header),
    packagingRole: column(PACKAGING_IMPORT_COLUMNS.packagingRole.header),
    classification: column(PACKAGING_IMPORT_COLUMNS.classification.header),
    ...Object.fromEntries(PACKAGING_COST_FIELDS.map(field => [field, column(PACKAGING_IMPORT_COLUMNS[field].header)])) as Record<PackagingCostField, ImportColumnDef>,
}

export const REQUIRED_PACKAGING_COST_UPDATE_COLUMNS: PackagingCostUpdateColumn[] = ["code", ...PACKAGING_COST_FIELDS]

export const PACKAGING_COST_UPDATE_SHEETS = { instructions: "Instrucciones", data: "Costos" } as const
export const PACKAGING_COST_UPDATE_FILENAME = "actualizar-costos-empaques.xlsx"
export const MAX_PACKAGING_COST_UPDATE_ROWS = 2000

// Un costo que sube o baja este porcentaje o más se marca en la vista previa para revisarlo (no bloquea).
export const PACKAGING_COST_WARNING_PERCENT = 20
