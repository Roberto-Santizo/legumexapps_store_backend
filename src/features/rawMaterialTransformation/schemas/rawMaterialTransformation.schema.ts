import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"
import { rawMaterialFieldSchemas } from "../../rawMaterial/schemas/rawMaterial.schema"
import { transformationOperationSchema } from "./transformationOperation.schema"
import {
    MAX_TRANSFORMATION_COST_LINES,
    TRANSFORMATION_COST_BASES,
    TRANSFORMATION_COST_CATEGORIES,
} from "../constants/rawMaterialTransformation.constant"

// Importes USD (DECIMAL(24,12)); libras por unidad/lote DECIMAL(14,4): lo que no cabe exacto se rechaza
// (antes 0.12345 lb se guardaba 0.1235 y el siguiente recálculo cambiaba el costo sin que cambiara nada).
const nonNegativeAmount = decimalInput({ scale: 12, max: 1_000_000_000 })

const costLineSchema = z.strictObject({
    category: z.enum(TRANSFORMATION_COST_CATEGORIES),
    conceptName: z.string().trim().min(1).max(120),
    // Cero es válido: un gasto que no aplica a este producto se deja en 0 o se elimina.
    amount: nonNegativeAmount,
    costBasis: z.enum(TRANSFORMATION_COST_BASES),
    // Obligatorio solo para per_unit / per_batch; la regla la aplica el servicio con un error traducido.
    poundsPerUnit: decimalInput({ scale: 4, max: 9_999_999_999, positive: true }).nullable().optional(),
})

// Datos de cálculo (todos los importes en USD): se usan tanto en la vista previa como al guardar. El
// cliente nunca envía el costo final; el servidor siempre lo recalcula.
const calculationFields = {
    // Opcional para registros/clientes anteriores; nunca se inventa una cantidad.
    inputQuantityPounds: z.number().finite().positive().max(9_999_999_999).nullable().optional(),
    operation: transformationOperationSchema.nullable().optional(),
    inputCostPerPound: nonNegativeAmount,
    freightPerPound: nonNegativeAmount,
    // DECIMAL(7,4): 80.00001 se guardaba 80.0000 y el siguiente recálculo cambiaba el costo; ahora se rechaza.
    yieldPercentage: decimalInput({ scale: 4, max: 100, positive: true }),
    costs: z.array(costLineSchema).max(MAX_TRANSFORMATION_COST_LINES),
}

export const previewRawMaterialTransformationSchema = z.strictObject(calculationFields)

// Reemplazo completo en create y update (PUT): todos los campos alimentan el costo, ninguno puede
export const saveRawMaterialTransformationSchema = z.strictObject({
    // El origen se elige del catálogo de materias primas de origen por su código. El nombre se
    // acepta por compatibilidad pero se ignora: nombre y costo se editan solo en ese catálogo.
    unprocessedCode: z.string().trim().min(1).max(60),
    unprocessedName: z.string().trim().max(120).optional(),
    processedCode: rawMaterialFieldSchemas.code,
    processedName: rawMaterialFieldSchemas.displayName,
    processedNameEn: z.string().trim().max(120).optional(),
    // Opcional desde 2026-12-03: el tipo sale del origen. Solo se usa si el origen (antiguo) aún no lo tiene.
    ingredientType: rawMaterialFieldSchemas.ingredientType.optional(),
    // Solo al crear: la salida ya existe en el catálogo sin transformación y el usuario confirmó
    // vincularla (desde entonces su costo lo calcula esta transformación).
    linkExistingRawMaterial: z.boolean().optional(),
    // Solo al editar: revisión leída al abrir el formulario. Si cambió (otra persona guardó o un
    // recálculo automático la actualizó), el guardado se rechaza con 409.
    expectedRevision: z.number().int().nonnegative().optional(),
    ...calculationFields,
})

export const rawMaterialTransformationIdParamSchema = z.object({
    id: z.string().regex(/^\d+$/),
})

export const rawMaterialTransformationQuerySchema = paginationQuerySchema.extend({
    search: z.string().trim().max(120).optional(),
})

export type PreviewRawMaterialTransformationInput = z.infer<typeof previewRawMaterialTransformationSchema>
export type SaveRawMaterialTransformationInput = z.infer<typeof saveRawMaterialTransformationSchema>
export type RawMaterialTransformationQuery = z.infer<typeof rawMaterialTransformationQuerySchema>
