
import { normalizeImportText } from "../../../shared/utils/excelImport.util"

export type PackagingImportField = "classification" | "code" | "displayName" | "displayNameEn" | "packagingRole" | "materialType" | "defaultQuantityBasis" | "defaultQuantityValue"
    | "unitCost" | "lowVolumeMaximumQuantity" | "mediumVolumeUnitCost" | "mediumVolumeMaximumQuantity" | "highVolumeUnitCost" | "highVolumeMaximumQuantity" | "fourthVolumeUnitCost" | "fourthVolumeMaximumQuantity"

interface ImportColumnDef {
    header: string
    aliases: string[]
}

// Solo se acepta el encabezado de la plantilla actual (sin alias de formatos anteriores). El mapeo es por nombre.
const column = (header: string): ImportColumnDef => ({ header, aliases: [normalizeImportText(header)] })

export const PACKAGING_IMPORT_COLUMNS: Record<PackagingImportField, ImportColumnDef> = {
    classification: column("Clasificación"),
    code: column("Código"),
    displayName: column("Nombre"),
    displayNameEn: column("Nombre (Inglés)"),
    packagingRole: column("Rol del material"),
    materialType: column("Tipo de material"),
    defaultQuantityBasis: column("Base de consumo"),
    defaultQuantityValue: column("Cantidad de consumo"),
    unitCost: column("Costo tramo 1 (USD)"),
    lowVolumeMaximumQuantity: column("Límite tramo 1"),
    mediumVolumeUnitCost: column("Costo tramo 2 (USD)"),
    mediumVolumeMaximumQuantity: column("Límite tramo 2"),
    highVolumeUnitCost: column("Costo tramo 3 (USD)"),
    highVolumeMaximumQuantity: column("Límite tramo 3"),
    fourthVolumeUnitCost: column("Costo tramo 4 (USD)"),
    fourthVolumeMaximumQuantity: column("Límite tramo 4"),
}

// Columnas de precio por volumen que trae la plantilla (los campos "mínimo" anteriores ya no se importan).
export const PACKAGING_IMPORT_VOLUME_FIELDS = [
    "lowVolumeMaximumQuantity", "mediumVolumeUnitCost", "mediumVolumeMaximumQuantity", "highVolumeUnitCost", "highVolumeMaximumQuantity", "fourthVolumeUnitCost", "fourthVolumeMaximumQuantity",
] as const satisfies readonly PackagingImportField[]

// Todas las columnas de la plantilla deben estar (pueden ir vacías las opcionales). "Código" se exige por fila solo
// en materiales Específicos; los Genéricos reciben código del sistema.
export const REQUIRED_PACKAGING_IMPORT_FIELDS = Object.keys(PACKAGING_IMPORT_COLUMNS) as PackagingImportField[]

export const PACKAGING_ROLE_LABELS: Record<string, string> = {
    unit: "Empaque individual",
    intermediate: "Empaque intermedio (bolsa grande)",
    pallet: "Material de paletización",
}


// Solo las etiquetas de la lista desplegable de la plantilla.
export const PACKAGING_ROLE_LABEL_TO_KEY: Record<string, string> = Object.fromEntries(
    Object.entries(PACKAGING_ROLE_LABELS).map(([key, label]) => [normalizeImportText(label), key])
)

export const CLASSIFICATION_LABELS = { specific: "Específico de cliente", generic: "Genérico" } as const
export const QUANTITY_BASIS_LABELS = { per_box: "Por caja", per_pallet: "Por pallet" } as const

export const MAX_PACKAGING_IMPORT_ROWS = 1000

// Explicit import classifications, never inferred from Packaging labels/codes.
export const INITIAL_MATERIAL_TYPES = {
    INDIVIDUAL: { role: "unit", basis: "", quantity: 1 },
    INTERMEDIO: { role: "intermediate", basis: "", quantity: null },
    CAJA: { role: "pallet", basis: "per_box", quantity: 1 },
    ESQUINERO: { role: "pallet", basis: "per_pallet", quantity: 4 },
    TARIMA: { role: "pallet", basis: "per_pallet", quantity: 1 },
    STRETCH: { role: "pallet", basis: "per_pallet", quantity: 93.3 },
    "OTRO PALETIZACIÓN": { role: "pallet", basis: "", quantity: null },
} as const
