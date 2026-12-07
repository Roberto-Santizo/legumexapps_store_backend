// Categorías de activo para la depreciación de equipo en plantillas (hoja técnica: tipo de recurso "Equipo").
// maxAnnualRatePercent = tope fiscal anual del método de línea recta, Ley de Actualización Tributaria
// (Decreto 10-2012), artículo 28. Es referencia: la tasa la captura contabilidad (NIIF permite usar la vida
// útil técnica); el sistema solo advierte cuando supera el tope deducible. Confirmar con el contador si
// el Congreso reforma el artículo.
const DEPRECIATION_CATEGORIES = [
    { code: "buildings", maxAnnualRatePercent: 5 },
    { code: "plantations", maxAnnualRatePercent: 15 },
    { code: "installations_furniture", maxAnnualRatePercent: 20 },
    { code: "machinery_vehicles", maxAnnualRatePercent: 20 },
    { code: "computer_equipment", maxAnnualRatePercent: 33.33 },
    { code: "tools", maxAnnualRatePercent: 25 },
    { code: "breeding_livestock", maxAnnualRatePercent: 25 },
    { code: "other_movables", maxAnnualRatePercent: 10 },
] as const

export type DepreciationCategory = typeof DEPRECIATION_CATEGORIES[number]["code"]
export const DEPRECIATION_CATEGORY_CODES = DEPRECIATION_CATEGORIES.map(item => item.code) as [DepreciationCategory, ...DepreciationCategory[]]
// Horas de un año bisiesto: tope físico de operación de un equipo.
export const MAX_HOURS_PER_YEAR = 8784

// Tipo de recurso de la plantilla, como la columna "Tipo de Recurso" de la hoja técnica:
// labor = Recurso Humano (puestos y sueldos); equipment = Equipo (sin puestos: energía y depreciación);
// energy = Recurso Energético (sin puestos ni turno: kW × tarifa, p. ej. el túnel CONG-IQ1).
export const TEMPLATE_RESOURCE_TYPES = ["labor", "equipment", "energy"] as const
export type TemplateResourceType = typeof TEMPLATE_RESOURCE_TYPES[number]
// Recurso Energético no trabaja por turno: su línea propia se guarda con este turno técnico (columna obligatoria).
export const ENERGY_TEMPLATE_SHIFT = "AM" as const
