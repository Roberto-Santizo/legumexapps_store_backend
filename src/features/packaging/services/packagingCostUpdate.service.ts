import ExcelJS from "exceljs"
import Packaging from "../models/Packaging.model"
import { AppError, BulkImportError } from "../../../shared/errors/AppError"
import { NEWEST_FIRST } from "../../../shared/utils/pagination.util"
import { loadWorkbookFromBuffer, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import { CLASSIFICATION_LABELS, PACKAGING_ROLE_LABELS } from "../constants/packagingImport.constant"
import {
    MAX_PACKAGING_COST_UPDATE_ROWS,
    PACKAGING_COST_FIELDS,
    PACKAGING_COST_UPDATE_COLUMNS,
    PACKAGING_COST_UPDATE_SHEETS,
    PACKAGING_COST_WARNING_PERCENT,
    type PackagingCostField,
} from "../constants/packagingCostUpdate.constant"
import { currentCostValues, packagingCostUpdateValues, planPackagingCostUpdate, type StoredPackagingCosts } from "./packagingCostUpdatePlan"

const STORED_ATTRIBUTES = ["id", "code", "displayName", "classification", "packagingRole", "isActive", "unitCost", "lowVolumeMaximumQuantity",
    "mediumVolumeMaximumQuantity", "mediumVolumeMinimumQuantity", "mediumVolumeUnitCost", "highVolumeUnitCost", "highVolumeMaximumQuantity",
    "fourthVolumeMaximumQuantity", "fourthVolumeUnitCost"] as const

// Valores crudos (getDataValue): los getters numéricos del modelo recortarían cifras de un costo a 12 decimales.
function stored(packaging: Packaging): StoredPackagingCosts {
    return Object.fromEntries(STORED_ATTRIBUTES.map(field => [field, packaging.getDataValue(field)])) as unknown as StoredPackagingCosts
}

async function loadSheet(buffer: Buffer) {
    const workbook = await loadWorkbookFromBuffer(buffer)
    const sheet = workbook.getWorksheet(PACKAGING_COST_UPDATE_SHEETS.data)
    if (!sheet) throw new AppError(422, "errors.packaging_import_sheet_missing", { sheet: PACKAGING_COST_UPDATE_SHEETS.data })
    if (sheet.rowCount - 1 > MAX_PACKAGING_COST_UPDATE_ROWS) throw new AppError(422, "errors.bulk_import_too_many_rows", { max: MAX_PACKAGING_COST_UPDATE_ROWS })
    return sheet
}

async function preview(buffer: Buffer) {
    const sheet = await loadSheet(buffer)
    const packagings = await Packaging.findAll({ attributes: [...STORED_ATTRIBUTES] })
    return planPackagingCostUpdate(sheet, packagings.map(stored))
}

// Confirmar repite el plan con los empaques bloqueados: si algo cambió desde la vista previa (otro usuario editó un
// costo o el archivo es otro) la huella no coincide y no se guarda nada.
async function confirm(buffer: Buffer, expectedHash: string) {
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw new AppError(422, "errors.packaging_cost_update_changed")
    const sheet = await loadSheet(buffer)
    return Packaging.sequelize!.transaction(async transaction => {
        const locked = await Packaging.findAll({ attributes: [...STORED_ATTRIBUTES], order: [["id", "ASC"]], lock: transaction.LOCK.UPDATE, transaction })
        const result = planPackagingCostUpdate(sheet, locked.map(stored))
        if (result.issues.length) throw new BulkImportError(result.issues)
        if (result.previewHash !== expectedHash) throw new AppError(409, "errors.packaging_cost_update_changed")
        const byId = new Map(locked.map(packaging => [packaging.id, packaging]))
        for (const change of result.changes) await byId.get(change.id)!.update(packagingCostUpdateValues(change), { transaction })
        return { updated: result.changes.length, unchanged: result.unchanged }
    })
}

const BRAND = "173F35"
const INFO = "7A8A85"
const COST = "5B3F8C"
const COST_FORMAT = "#,##0.00########"
const QUANTITY_FORMAT = "#,##0.##"
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } })

const NOTES: Record<keyof typeof PACKAGING_COST_UPDATE_COLUMNS, string> = {
    code: "Llave del material. No lo cambie: así se sabe qué empaque actualizar.",
    displayName: "Solo consulta: no se importa.",
    packagingRole: "Solo consulta: no se importa.",
    classification: "Solo consulta: no se importa. Los Genéricos solo llevan Costo tramo 1.",
    unitCost: "Obligatorio. Costo por unidad en USD hasta el Límite tramo 1 (stretch: por metro).",
    lowVolumeMaximumQuantity: "Hasta esta cantidad (incluida) se usa el Costo tramo 1. Vacío = 5,000.",
    mediumVolumeUnitCost: "Costo para más del Límite tramo 1 y hasta el Límite tramo 2. Vacío = usa el costo del tramo anterior.",
    mediumVolumeMaximumQuantity: "Mayor que el Límite tramo 1.",
    highVolumeUnitCost: "Costo para más del Límite tramo 2 y hasta el Límite tramo 3. Vacío = usa el costo del tramo anterior.",
    highVolumeMaximumQuantity: "Mayor que el Límite tramo 2. Vacío = el tramo 3 no tiene tope y no hay tramo 4.",
    fourthVolumeUnitCost: "Costo para más del Límite tramo 3. Requiere Límite tramo 3.",
    fourthVolumeMaximumQuantity: "Solo referencia; mayor que el Límite tramo 3.",
}

const INFO_COLUMNS = ["code", "displayName", "packagingRole", "classification"] as const
const WIDTHS: Record<keyof typeof PACKAGING_COST_UPDATE_COLUMNS, number> = {
    code: 16, displayName: 36, packagingRole: 30, classification: 20,
    unitCost: 16, lowVolumeMaximumQuantity: 14, mediumVolumeUnitCost: 16, mediumVolumeMaximumQuantity: 14,
    highVolumeUnitCost: 16, highVolumeMaximumQuantity: 14, fourthVolumeUnitCost: 16, fourthVolumeMaximumQuantity: 14,
}

function costsSheet(workbook: ExcelJS.Workbook, packagings: StoredPackagingCosts[]) {
    const sheet = workbook.addWorksheet(PACKAGING_COST_UPDATE_SHEETS.data, { views: [{ state: "frozen", xSplit: 2, ySplit: 1 }], properties: { defaultRowHeight: 20, tabColor: { argb: "2E7D32" } } })
    const keys = [...INFO_COLUMNS, ...PACKAGING_COST_FIELDS]
    sheet.columns = keys.map(key => ({
        header: PACKAGING_COST_UPDATE_COLUMNS[key].header, key, width: WIDTHS[key],
        style: PACKAGING_COST_FIELDS.includes(key as PackagingCostField) ? { numFmt: key.endsWith("Quantity") ? QUANTITY_FORMAT : COST_FORMAT } : {},
    }))
    const header = sheet.getRow(1)
    header.height = 36
    keys.forEach((key, index) => {
        const cell = header.getCell(index + 1)
        cell.font = { bold: true, color: { argb: "FFFFFF" } }
        cell.fill = solid(key === "code" ? BRAND : INFO_COLUMNS.includes(key as typeof INFO_COLUMNS[number]) ? INFO : COST)
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }
        cell.note = NOTES[key]
    })
    for (const packaging of packagings) {
        const values = currentCostValues(packaging)
        const row = sheet.addRow({
            code: packaging.code, displayName: packaging.displayName,
            packagingRole: PACKAGING_ROLE_LABELS[packaging.packagingRole] ?? packaging.packagingRole,
            classification: CLASSIFICATION_LABELS[packaging.classification as keyof typeof CLASSIFICATION_LABELS] ?? packaging.classification,
            ...values,
        })
        for (let column = 2; column <= INFO_COLUMNS.length; column++) row.getCell(column).font = { color: { argb: "5F6B66" } }
        // Genérico: solo lleva Costo tramo 1; el resto se pinta gris para que no se llene.
        if (packaging.classification === "generic") {
            PACKAGING_COST_FIELDS.slice(1).forEach(field => { row.getCell(keys.indexOf(field) + 1).fill = solid("E5E8E6") })
        }
    }
    sheet.autoFilter = { from: "A1", to: { row: 1, column: keys.length } }
}

function instructionsSheet(workbook: ExcelJS.Workbook, count: number) {
    const sheet = workbook.addWorksheet(PACKAGING_COST_UPDATE_SHEETS.instructions, { properties: { tabColor: { argb: BRAND } } })
    sheet.columns = [{ width: 4 }, { width: 110 }]
    const title = sheet.addRow(["", "Actualizar costos de empaques"])
    title.getCell(2).font = { size: 16, bold: true, color: { argb: BRAND } }
    sheet.addRow(["", `Este archivo trae los ${count} materiales activos con sus costos y límites de hoy.`])
    sheet.addRow([])
    const lines = [
        ["1", "Vaya a la hoja Costos y cambie solo los costos o límites que subieron o bajaron."],
        ["2", "Puede borrar las filas que no cambian, o dejarlas: las que quedan igual no se tocan."],
        ["3", "No cambie el Código: es la llave del material. Nombre, Rol y Clasificación son solo de consulta."],
        ["4", "Suba el archivo en Empaques → Actualizar costos. Antes de guardar verá cada cambio: costo anterior, nuevo y % de cambio."],
        ["5", "Se guarda todo o nada. Si una fila tiene error, se indica la fila y la columna, y no se guarda ningún cambio."],
        ["", ""],
        ["•", "Lo que ve en cada fila es lo que queda guardado: si borra un Costo tramo 2, 3 o 4, ese tramo usará el costo del tramo anterior."],
        ["•", `La vista previa resalta los costos que cambian ${PACKAGING_COST_WARNING_PERCENT}% o más, los que quedan en 0 y los tramos que se quitan, para que los revise.`],
        ["•", "Cada límite incluye esa cantidad y debe ser mayor que el anterior. Los materiales Genéricos solo llevan Costo tramo 1 (celdas grises vacías)."],
        ["•", "Si usa fórmulas (por ejemplo +5%), redondee el resultado: =REDONDEAR(E2*1.05, 4). Un número con decimales de más se rechaza."],
        ["•", "Las cotizaciones ya guardadas no cambian; los costos nuevos se usan en las cotizaciones siguientes."],
    ]
    for (const [marker, value] of lines) {
        const row = sheet.addRow([marker, value])
        row.getCell(2).alignment = { wrapText: true, vertical: "top" }
    }
}

async function exportWorkbook(): Promise<Buffer> {
    const packagings = (await Packaging.findAll({ attributes: [...STORED_ATTRIBUTES], where: { isActive: true }, order: NEWEST_FIRST })).map(stored)
    const workbook = new ExcelJS.Workbook()
    instructionsSheet(workbook, packagings.length)
    costsSheet(workbook, packagings)
    workbook.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 1, visibility: "visible" }]
    return writeWorkbookToBuffer(workbook)
}

export const packagingCostUpdateService = { exportWorkbook, preview, confirm }
