import ExcelJS from "exceljs"
import { addImportValidation, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { CLASSIFICATION_LABELS, MAX_PACKAGING_IMPORT_ROWS, PACKAGING_IMPORT_COLUMNS, PACKAGING_ROLE_LABELS, QUANTITY_BASIS_LABELS, type PackagingImportField } from "../constants/packagingImport.constant"
import { PACKAGING_MATERIAL_TYPES } from "../constants/packagingMaterialType.constant"

// Libro de carga masiva de materiales de empaque: Instrucciones → Empaques (la única hoja que se importa, vacía)
// → Ejemplos (no se importa). El importador busca la hoja "Empaques" por nombre y mapea por encabezado.
export const PACKAGING_IMPORT_SHEETS = { instructions: "Instrucciones", data: "Empaques", examples: "Ejemplos" } as const

const BRAND = "173F35"
const LAST_ROW = MAX_PACKAGING_IMPORT_ROWS + 1
const COST_FORMAT = "#,##0.00########"
const QUANTITY_FORMAT = "#,##0.##"

type Group = "identity" | "type" | "consumption" | "volume"
const GROUPS: Record<Group, { title: string; color: string }> = {
    identity: { title: "1. Identificación", color: BRAND },
    type: { title: "2. Tipo de material", color: "2F5D8A" },
    consumption: { title: "3. Consumo (solo tipo OTRO)", color: "8A5A1F" },
    volume: { title: "4. Costos por volumen (USD)", color: "5B3F8C" },
}

interface TemplateColumn { field: PackagingImportField; group: Group; width: number; required: string; note: string; format?: string }

// Orden de la plantilla: identificar el material, decir qué es, cómo se consume y cuánto cuesta (cada costo junto a su límite).
const COLUMNS: TemplateColumn[] = [
    { field: "classification", group: "identity", width: 22, required: "Opcional (vacío = Específico de cliente)", note: "Específico de cliente: material de los productos de un cliente. Genérico: material para configuraciones genéricas de productos nuevos." },
    { field: "code", group: "identity", width: 16, required: "Obligatorio en Específico · vacío en Genérico", note: "Código interno del material, único. En Genérico déjelo vacío: el sistema asigna GEN-IND-0001 (individual), GEN-INT-0001 (intermedio) o GEN-PAL-0001 (paletización)." },
    { field: "displayName", group: "identity", width: 32, required: "Obligatorio", note: "Nombre en español. No puede repetirse dentro del archivo." },
    { field: "displayNameEn", group: "identity", width: 32, required: "Obligatorio", note: "Nombre en inglés (se usa en documentos para el cliente)." },
    { field: "packagingRole", group: "type", width: 34, required: "Obligatorio", note: `Nivel del empaque: ${Object.values(PACKAGING_ROLE_LABELS).join(", ")}.` },
    { field: "materialType", group: "type", width: 18, required: "Obligatorio en paletización", note: "Paletización: CAJA, TARIMA, ESQUINERO, STRETCH u OTRO. Individual = INDIVIDUAL e intermedio = INTERMEDIO (o vacío). No se deduce del nombre." },
    { field: "defaultQuantityBasis", group: "consumption", width: 18, required: "Solo tipo OTRO", note: "Por caja o Por pallet. Complete Base y Cantidad juntas, o deje ambas vacías." },
    { field: "defaultQuantityValue", group: "consumption", width: 18, required: "Solo tipo OTRO", note: "Cantidad positiva que se consume por caja o por pallet. Ejemplo: etiqueta de caja = Por caja, 1.", format: QUANTITY_FORMAT },
    { field: "unitCost", group: "volume", width: 16, required: "Obligatorio", note: "Costo por unidad en USD (stretch: costo por metro). Genérico: es su único costo.", format: COST_FORMAT },
    { field: "lowVolumeMaximumQuantity", group: "volume", width: 15, required: "Opcional (vacío = 5,000)", note: "Hasta esta cantidad (incluida) se usa el Costo tramo 1.", format: QUANTITY_FORMAT },
    { field: "mediumVolumeUnitCost", group: "volume", width: 16, required: "Opcional", note: "Costo para más del Límite tramo 1 y hasta el Límite tramo 2. Vacío = usa el costo del tramo anterior.", format: COST_FORMAT },
    { field: "mediumVolumeMaximumQuantity", group: "volume", width: 15, required: "Opcional (vacío = 10,000)", note: "Debe ser mayor que el Límite tramo 1.", format: QUANTITY_FORMAT },
    { field: "highVolumeUnitCost", group: "volume", width: 16, required: "Opcional", note: "Costo para más del Límite tramo 2 y hasta el Límite tramo 3. Vacío = usa el costo del tramo anterior.", format: COST_FORMAT },
    { field: "highVolumeMaximumQuantity", group: "volume", width: 15, required: "Opcional (vacío = sin tope)", note: "Debe ser mayor que el Límite tramo 2. Si lo deja vacío, el tramo 3 no tiene tope y el tramo 4 queda vacío.", format: QUANTITY_FORMAT },
    { field: "fourthVolumeUnitCost", group: "volume", width: 16, required: "Opcional (requiere Límite tramo 3)", note: "Costo para más del Límite tramo 3, sin tope. Vacío = usa el costo del tramo anterior.", format: COST_FORMAT },
    { field: "fourthVolumeMaximumQuantity", group: "volume", width: 15, required: "Opcional (vacío = 20,000)", note: "Solo referencia para mostrar el tramo; mayor que el Límite tramo 3.", format: QUANTITY_FORMAT },
]

const columnLetter = (index: number) => String.fromCharCode(65 + index)
const letterOf = (field: PackagingImportField) => columnLetter(COLUMNS.findIndex(column => column.field === field))
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } })

function headerSheet(workbook: ExcelJS.Workbook, name: string, tabColor: string) {
    const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }], properties: { defaultRowHeight: 20, tabColor: { argb: tabColor } } })
    sheet.columns = COLUMNS.map(column => ({ header: PACKAGING_IMPORT_COLUMNS[column.field].header, key: column.field, width: column.width, style: column.format ? { numFmt: column.format } : {} }))
    const header = sheet.getRow(1)
    header.height = 36
    COLUMNS.forEach((column, index) => {
        const cell = header.getCell(index + 1)
        cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFF" } }
        cell.fill = solid(GROUPS[column.group].color)
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }
        cell.note = `${GROUPS[column.group].title}\n${column.required}.\n${column.note}`
    })
    return sheet
}

function list(sheet: ExcelJS.Worksheet, field: PackagingImportField, values: readonly string[], title: string) {
    const letter = letterOf(field)
    addImportValidation(sheet, `${letter}2:${letter}${LAST_ROW}`, {
        type: "list", allowBlank: true, formulae: [`"${values.join(",")}"`], showErrorMessage: true, errorTitle: title, error: `Elija: ${values.join(", ")}.`,
    })
}

function dataSheet(workbook: ExcelJS.Workbook) {
    const sheet = headerSheet(workbook, PACKAGING_IMPORT_SHEETS.data, "2E7D32")
    sheet.autoFilter = { from: "A1", to: { row: 1, column: COLUMNS.length } }
    list(sheet, "classification", Object.values(CLASSIFICATION_LABELS), "Clasificación")
    list(sheet, "packagingRole", Object.values(PACKAGING_ROLE_LABELS), "Rol del material")
    list(sheet, "materialType", PACKAGING_MATERIAL_TYPES, "Tipo de material")
    list(sheet, "defaultQuantityBasis", Object.values(QUANTITY_BASIS_LABELS), "Base de consumo")
}

type Example = Partial<Record<PackagingImportField, string | number>>
const specific = (example: Example): Example => ({ classification: CLASSIFICATION_LABELS.specific, ...example })
export const PACKAGING_TEMPLATE_EXAMPLES: Example[] = [
    specific({ code: "BOL-001", displayName: "Bolsa plástica 2kg", displayNameEn: "Plastic bag 2kg", packagingRole: PACKAGING_ROLE_LABELS.unit, materialType: "INDIVIDUAL",
        unitCost: 1.25, lowVolumeMaximumQuantity: 5000, mediumVolumeUnitCost: 1, mediumVolumeMaximumQuantity: 10000, highVolumeUnitCost: 0.8, highVolumeMaximumQuantity: 15000, fourthVolumeUnitCost: 0.6, fourthVolumeMaximumQuantity: 20000 }),
    specific({ code: "BOL-002", displayName: "Bolsa grande 50 unidades", displayNameEn: "Intermediate bag", packagingRole: PACKAGING_ROLE_LABELS.intermediate, materialType: "INTERMEDIO", unitCost: 3.5 }),
    specific({ code: "CAJ-001", displayName: "Caja corrugada master", displayNameEn: "Master carton", packagingRole: PACKAGING_ROLE_LABELS.pallet, materialType: "CAJA", unitCost: 2 }),
    specific({ code: "TAR-001", displayName: "Tarima", displayNameEn: "Pallet", packagingRole: PACKAGING_ROLE_LABELS.pallet, materialType: "TARIMA", unitCost: 0 }),
    specific({ code: "ESQ-001", displayName: "Esquinero", displayNameEn: "Corner protector", packagingRole: PACKAGING_ROLE_LABELS.pallet, materialType: "ESQUINERO", unitCost: 0 }),
    specific({ code: "STR-001", displayName: "Stretch", displayNameEn: "Stretch film", packagingRole: PACKAGING_ROLE_LABELS.pallet, materialType: "STRETCH", unitCost: 0 }),
    specific({ code: "ETQ-001", displayName: "Etiqueta de caja", displayNameEn: "Box label", packagingRole: PACKAGING_ROLE_LABELS.pallet, materialType: "OTRO",
        defaultQuantityBasis: QUANTITY_BASIS_LABELS.per_box, defaultQuantityValue: 1, unitCost: 0.05 }),
    { classification: CLASSIFICATION_LABELS.generic, displayName: "Bolsa genérica con zipper", displayNameEn: "Generic zipper bag", packagingRole: PACKAGING_ROLE_LABELS.unit, materialType: "INDIVIDUAL", unitCost: 0.1 },
]

function examplesSheet(workbook: ExcelJS.Workbook) {
    const sheet = headerSheet(workbook, PACKAGING_IMPORT_SHEETS.examples, "7A8A85")
    for (const example of PACKAGING_TEMPLATE_EXAMPLES) sheet.addRow(example).eachCell({ includeEmpty: true }, cell => { cell.fill = solid("F0F3F5") })
    sheet.getCell("A1").note = "Solo consulta: esta hoja NO se importa. Copie la idea a la hoja Empaques, no las filas."
}

function instructionsSheet(workbook: ExcelJS.Workbook) {
    const sheet = workbook.addWorksheet(PACKAGING_IMPORT_SHEETS.instructions, { properties: { tabColor: { argb: BRAND } } })
    sheet.columns = [{ width: 3 }, { width: 30 }, { width: 34 }, { width: 70 }]
    const title = sheet.addRow(["", "Carga masiva de materiales de empaque"])
    title.getCell(2).font = { name: "Calibri", size: 16, bold: true, color: { argb: BRAND } }
    const section = (text: string, color = BRAND) => {
        sheet.addRow([])
        const row = sheet.addRow(["", text])
        row.getCell(2).font = { bold: true, size: 12, color: { argb: color } }
    }
    const text = (marker: string, value: string) => {
        const row = sheet.addRow([marker, value])
        sheet.mergeCells(row.number, 2, row.number, 4)
        row.getCell(2).alignment = { wrapText: true, vertical: "top" }
        row.height = value.length > 150 ? 32 : 18
    }
    const table = (headers: string[], rows: string[][], color = BRAND) => {
        const header = sheet.addRow(["", ...headers])
        headers.forEach((_, index) => {
            const cell = header.getCell(index + 2)
            cell.font = { bold: true, color: { argb: "FFFFFF" } }
            cell.fill = solid(color)
        })
        for (const values of rows) {
            const row = sheet.addRow(["", ...values])
            values.forEach((_, index) => {
                const cell = row.getCell(index + 2)
                cell.fill = solid("F0F3F5")
                cell.alignment = { wrapText: true, vertical: "top" }
            })
        }
    }

    section("Cómo usar este archivo")
    text("1", "Llene la hoja Empaques: una fila por material. No cambie el nombre de la hoja ni borre o renombre encabezados (todas las columnas deben estar, aunque queden vacías).")
    text("2", "Pase el cursor sobre cada encabezado para ver qué escribir. Las columnas con lista desplegable solo aceptan esos valores.")
    text("3", "Vea la hoja Ejemplos si tiene dudas. Esa hoja NO se importa.")
    text("4", "Suba el archivo. Se guarda todo o nada: si una fila tiene error, se indica la fila y el campo, y no se guarda ningún material.")

    section("Columnas, en el orden de la hoja Empaques")
    for (const group of Object.keys(GROUPS) as Group[]) {
        sheet.addRow([])
        const caption = sheet.addRow(["", GROUPS[group].title])
        caption.getCell(2).font = { bold: true, color: { argb: GROUPS[group].color } }
        table(["Columna", "¿Obligatoria?", "Qué escribir"], COLUMNS.filter(column => column.group === group)
            .map(column => [PACKAGING_IMPORT_COLUMNS[column.field].header, column.required, column.note]), GROUPS[group].color)
    }

    section("Tipos de material y su consumo")
    table(["Tipo de material", "Rol del material", "Consumo"], [
        ["INDIVIDUAL", PACKAGING_ROLE_LABELS.unit, "Se define al asociar el material al SKU."],
        ["INTERMEDIO", PACKAGING_ROLE_LABELS.intermediate, "Se define al asociar el material al SKU."],
        ["CAJA", PACKAGING_ROLE_LABELS.pallet, "1 por caja (fijo)."],
        ["TARIMA", PACKAGING_ROLE_LABELS.pallet, "1 por pallet (fijo)."],
        ["ESQUINERO", PACKAGING_ROLE_LABELS.pallet, "4 por pallet (fijo)."],
        ["STRETCH", PACKAGING_ROLE_LABELS.pallet, "93.3 metros por pallet (fijo). El costo es por metro."],
        ["OTRO", PACKAGING_ROLE_LABELS.pallet, "Usted lo define con Base de consumo y Cantidad de consumo, o lo deja vacío."],
    ])

    section("Costos por volumen (solo materiales Específicos)")
    table(["Tramo", "Cantidad del material", "Costo que se usa"], [
        ["Tramo 1", "Desde 1 hasta el Límite tramo 1 (vacío = 5,000)", "Costo tramo 1 (obligatorio)"],
        ["Tramo 2", "Más del Límite tramo 1 hasta el Límite tramo 2 (vacío = 10,000)", "Costo tramo 2; si está vacío, el del tramo 1"],
        ["Tramo 3", "Más del Límite tramo 2 hasta el Límite tramo 3 (vacío = sin tope)", "Costo tramo 3; si está vacío, el anterior disponible"],
        ["Tramo 4", "Más del Límite tramo 3, sin tope (Límite tramo 4 es solo referencia)", "Costo tramo 4; si está vacío, el anterior disponible"],
    ], GROUPS.volume.color)
    text("•", "Cada límite incluye esa cantidad y debe ser mayor que el anterior. Cero es un costo válido; vacío no es cero.")
    text("•", "La cantidad es el consumo total de ese material en el producto cotizado (por ejemplo, etiquetas por caja × cajas). No se suman productos distintos.")
    text("•", "Los materiales Genéricos solo llevan Costo tramo 1: deje vacías las demás columnas de costos y límites.")
    text("•", "Una caja puede tener solo su Costo tramo 1.")
}

export async function buildPackagingImportTemplate(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()
    instructionsSheet(workbook)
    dataSheet(workbook)
    examplesSheet(workbook)
    workbook.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: "visible" }]
    return writeWorkbookToBuffer(workbook)
}
