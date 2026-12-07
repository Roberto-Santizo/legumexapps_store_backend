import { fitsScale } from "../../../shared/schemas/decimalInput.schema"
import z from "zod"
import { paginationQuerySchema } from "../../../shared/schemas/pagination.schema"
import { decimalInput } from "../../../shared/schemas/decimalInput.schema"
import { DEPRECIATION_CATEGORY_CODES, MAX_HOURS_PER_YEAR, TEMPLATE_RESOURCE_TYPES } from "../constants/depreciation.constant"

const code = z.string().trim().toUpperCase().min(1).max(60).regex(/^[A-Z0-9_-]+$/)
const name = z.string().trim().min(1).max(160)
const amount = z.number().finite().nonnegative().max(1_000_000).multipleOf(0.01).refine(value => fitsScale(value, 2), { message: "errors.decimal_too_many_digits" })

const laborBenefitSchema = z.strictObject({
    code,
    displayName: name,
    percentage: z.number().finite().min(0).max(100),
    basis: z.enum(["salary", "salary_plus_bonus"]),
    isActive: z.boolean(),
})

const laborLinePositionSchema = z.strictObject({ code, jobTitle: name })
export const saveLaborLineSchema = z.strictObject({
    code,
    displayName: name,
    plantName: name,
    shift: z.enum(["AM", "PM"]),
    isActive: z.boolean(),
    positions: z.array(laborLinePositionSchema).min(1).max(500),
    expectedVersion: z.number().int().nonnegative(),
}).superRefine((value, ctx) => {
    const codes = new Set<string>()
    value.positions.forEach((position, index) => {
        if (codes.has(position.code)) ctx.addIssue({ code: "custom", path: ["positions", index, "code"], message: "Duplicate code" })
        codes.add(position.code)
    })
})

const laborTemplatePositionSchema = laborLinePositionSchema.extend({
    salaryMonthlyGtq: amount,
    bonusMonthlyGtq: amount,
    isActive: z.boolean(),
    applicableBenefitCodes: z.array(code).max(20),
})

const laborCalculationBase = z.strictObject({
    calendarMode: z.enum(["current_year", "excel_reference"]).optional(),
    daysPerYear: z.number().int().min(1).max(366),
    weeklyHours: z.number().finite().positive().max(168).multipleOf(0.0001).refine(value => fitsScale(value, 4), { message: "errors.decimal_too_many_digits" }),
    benefits: z.array(laborBenefitSchema).max(20),
    // Una plantilla de Equipo no tiene puestos: la exigencia de puestos depende del uso (ver abajo).
    positions: z.array(laborTemplatePositionSchema).max(500),
})
type LaborCalculationShape = z.infer<typeof laborCalculationBase>

function refineCalculation(value: LaborCalculationShape, ctx: z.RefinementCtx) {
    const benefitCodes = new Set<string>()
    value.benefits.forEach((benefit, index) => {
        if (benefitCodes.has(benefit.code)) ctx.addIssue({ code: "custom", path: ["benefits", index, "code"], message: "Duplicate code" })
        benefitCodes.add(benefit.code)
    })
    const positionCodes = new Set<string>()
    value.positions.forEach((position, index) => {
        if (positionCodes.has(position.code)) ctx.addIssue({ code: "custom", path: ["positions", index, "code"], message: "Duplicate code" })
        positionCodes.add(position.code)
        if (new Set(position.applicableBenefitCodes).size !== position.applicableBenefitCodes.length || position.applicableBenefitCodes.some(item => !benefitCodes.has(item))) {
            ctx.addIssue({ code: "custom", path: ["positions", index, "applicableBenefitCodes"], message: "Invalid benefits" })
        }
    })
}

function requireIncludedPosition(value: LaborCalculationShape, ctx: z.RefinementCtx) {
    if (!value.positions.some(position => position.isActive)) ctx.addIssue({ code: "custom", path: ["positions"], message: "At least one included position is required" })
}

// Vista previa de mano de obra (Recurso Humano): exige al menos un puesto incluido.
export const laborCalculationSchema = laborCalculationBase.superRefine((value, ctx) => {
    refineCalculation(value, ctx)
    requireIncludedPosition(value, ctx)
})
// Motor de cálculo: también acepta cero puestos (plantilla de Equipo = mano de obra Q0).
export const laborCalculationInputSchema = laborCalculationBase.superRefine(refineCalculation)

const depreciationAmount = (max: number, scale: number, positive: boolean) => {
    const base = z.number().finite().max(max).multipleOf(10 ** -scale).refine(value => fitsScale(value, scale), { message: "errors.decimal_too_many_digits" })
    return positive ? base.positive() : base.nonnegative()
}
const DEPRECIATION_FIELDS = {
    assetCostGtq: depreciationAmount(1_000_000_000, 2, true),
    residualValueGtq: depreciationAmount(1_000_000_000, 2, false),
    annualRatePercent: depreciationAmount(100, 4, true),
    hoursPerYear: depreciationAmount(MAX_HOURS_PER_YEAR, 2, true),
} as const
type DepreciationField = keyof typeof DEPRECIATION_FIELDS
const DEPRECIATION_FIELD_NAMES = Object.keys(DEPRECIATION_FIELDS) as DepreciationField[]
const missingValue = (value: unknown) => value === undefined || value === null
export interface TemplateDepreciationInput { category: typeof DEPRECIATION_CATEGORY_CODES[number]; assetCostGtq: number; residualValueGtq: number; annualRatePercent: number; hoursPerYear: number }

// Depreciación (2026-12-02): categoría vacía/null ("No aplica") y ningún monto capturado = sin depreciación (null).
// Un 0 no cuenta como capturado (valor por defecto del formulario). "No aplica" con montos capturados se rechaza.
// Con categoría: los 4 montos son obligatorios (cada faltante se informa) y conservan sus validaciones.
const depreciationInputSchema = z.strictObject({
    category: z.union([z.enum(DEPRECIATION_CATEGORY_CODES), z.literal("")]).nullable().optional(),
    assetCostGtq: z.number().nullable().optional(),
    residualValueGtq: z.number().nullable().optional(),
    annualRatePercent: z.number().nullable().optional(),
    hoursPerYear: z.number().nullable().optional(),
}).nullable().optional().transform((value, ctx): TemplateDepreciationInput | null => {
    if (!value) return null
    if (!value.category) {
        const captured = DEPRECIATION_FIELD_NAMES.filter(field => !missingValue(value[field]) && value[field] !== 0)
        if (captured.length) ctx.addIssue({ code: "custom", path: ["category"], message: "errors.labor_template_depreciation_category_required" })
        return null
    }
    let valid = true
    for (const field of DEPRECIATION_FIELD_NAMES) {
        if (missingValue(value[field])) { ctx.addIssue({ code: "custom", path: [field], message: "errors.labor_template_depreciation_field_required" }); valid = false; continue }
        const parsed = DEPRECIATION_FIELDS[field].safeParse(value[field])
        if (!parsed.success) { parsed.error.issues.forEach(issue => ctx.addIssue({ ...issue, path: [field, ...issue.path] } as Parameters<typeof ctx.addIssue>[0])); valid = false }
    }
    if (valid && value.residualValueGtq! > value.assetCostGtq!) { ctx.addIssue({ code: "custom", path: ["residualValueGtq"], message: "Residual value cannot exceed asset cost" }); valid = false }
    return valid ? { category: value.category, assetCostGtq: value.assetCostGtq!, residualValueGtq: value.residualValueGtq!, annualRatePercent: value.annualRatePercent!, hoursPerYear: value.hoursPerYear! } : z.NEVER
})

export const saveLaborTemplateSchema = laborCalculationBase.safeExtend({
    code,
    displayName: name,
    // Carga masiva: línea del catálogo. Formulario manual (2026-12-02): solo el turno; la plantilla usa su propia
    // línea (código y nombre de la plantilla). Si llegan ambos y la línea tiene ese turno, se conserva la línea.
    lineCode: code.optional(),
    shift: z.enum(["AM", "PM"]).optional(),
    isActive: z.boolean(),
    effectiveFrom: z.iso.date(),
    changeReason: z.string().trim().min(3).max(500),
    expectedVersion: z.number().int().nonnegative(),
    // Energía del equipo que opera esta cuadrilla (túnel). Opcional: null = sin energía.
    energy: z.strictObject({
        powerKw: decimalInput({ scale: 4, max: 1_000_000, positive: true }),
        energyRateGtqPerKwh: decimalInput({ scale: 8, max: 1_000_000 }),
    }).nullable().optional(),
    // Tipo de recurso de la hoja técnica: Recurso Humano (labor), Equipo (equipment) o Recurso Energético (energy,
    // sin turno). Por defecto labor.
    resourceType: z.enum(TEMPLATE_RESOURCE_TYPES).optional(),
    // Depreciación en línea recta del equipo. Opcional: null = no aplica (como CONG-IQ1 hoy).
    depreciation: depreciationInputSchema.optional(),
}).superRefine((value, ctx) => {
    refineCalculation(value, ctx)
    if (!value.lineCode && !value.shift && value.resourceType !== "energy") ctx.addIssue({ code: "custom", path: ["shift"], message: "Shift is required" })
    if ((value.resourceType ?? "labor") === "labor") requireIncludedPosition(value, ctx)
    else if (value.positions.length) ctx.addIssue({ code: "custom", path: ["positions"], message: "Equipment and energy templates have no positions" })
})

export const laborTemplateIdSchema = z.object({ id: z.string().regex(/^[1-9]\d*$/).max(10) })
export const laborRevisionParamSchema = laborTemplateIdSchema.extend({ revision: z.string().regex(/^[1-9]\d*$/).max(10) })
export const laborLineCodeSchema = z.object({ code })
export const laborTemplateQuerySchema = paginationQuerySchema.extend({ search: z.string().trim().max(160).optional() })

export type LaborCalculationInput = z.infer<typeof laborCalculationSchema>
export type SaveLaborTemplateInput = z.infer<typeof saveLaborTemplateSchema>
export type SaveLaborLineInput = z.infer<typeof saveLaborLineSchema>
export type LaborBenefit = z.infer<typeof laborBenefitSchema>
export type LaborLinePosition = z.infer<typeof laborLinePositionSchema>
