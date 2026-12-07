import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript"
import User from "../../accessControl/user/models/User.model"
import RawMaterialTransformation from "./RawMaterialTransformation.model"

// Motivo de cada revisión. "exchange_rate" y "configuration" quedan preparados para cuando se
// decida recalcular automáticamente por tasa de cambio o por parámetros de producción.
const TRANSFORMATION_REVISION_TRIGGERS = [
    "create", "update", "manual_recalculation", "source_cost", "labor_template", "exchange_rate", "configuration", "line_capacity",
] as const
export type TransformationRevisionTrigger = (typeof TRANSFORMATION_REVISION_TRIGGERS)[number]

// Desglose completo con el que se calculó una revisión: permite explicar por qué cambió un costo
// (p. ej. "subió la piña de $0.30 a $0.45/lb; mano de obra y rendimiento iguales").
export interface TransformationRevisionSnapshot {
    formulaVersion: 1
    source: { id: number; code: string; displayName: string; costPerPound: string; yieldPercentage?: string | null }
    freightPerPound: string
    yieldPercentage: string
    inputQuantityPounds: number | null
    operation: unknown | null
    costs: { category: string; conceptName: string; amount: string; costBasis: string; poundsPerUnit: string | null; costUsdPerProcessedPound: string | number }[]
    // Texto exacto (12 decimales) desde 2026-12-01; las revisiones anteriores guardaron Number.
    results: {
        inputCostUsdPerPound: string | number; freightUsdPerPound: string | number; rawMaterialCostUsd: string | number; directLaborCostUsd: string | number
        packagingCostUsd: string | number; otherCostUsd: string | number; processedCostUsd: string | number; catalogCostPerPound: string | number
    }
    quantity: unknown | null
}

// Historial de costos de una transformación: una fila por cada guardado o recálculo, con su motivo,
// autor y costo anterior/nuevo del catálogo. Nunca se modifica ni se borra una revisión.
@Table({
    tableName: "rawMaterialTransformationRevisions",
    updatedAt: false,
    indexes: [
        {
            name: "rawMaterialTransformationRevisions_version_unique",
            unique: true,
            fields: ["transformationId", "revision"]
        }
    ]
})
class RawMaterialTransformationRevision extends Model {
    @ForeignKey(() => RawMaterialTransformation)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare transformationId: number

    @BelongsTo(() => RawMaterialTransformation, {
        foreignKey: "transformationId",
        onDelete: "CASCADE"
    })
    declare transformation: RawMaterialTransformation

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare revision: number

    @Column({
        type: DataType.STRING(30),
        allowNull: false
    })
    declare trigger: TransformationRevisionTrigger

    // Motivo legible, p. ej. "Cambio en plantilla RMP (Recepción), revisión 4".
    @Column({
        type: DataType.STRING(500),
        allowNull: false
    })
    declare reason: string

    // Identifica qué disparó el recálculo (origen, plantilla y revisión, tasa, configuración).
    @Column({
        type: DataType.JSONB,
        allowNull: true
    })
    declare triggerReference: Record<string, unknown> | null

    @ForeignKey(() => User)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare createdByUserId: number

    @BelongsTo(() => User, {
        foreignKey: "createdByUserId",
        onDelete: "RESTRICT"
    })
    declare createdByUser: User

    // Costo del catálogo (rawMaterials.costPerUnit, 12 decimales) antes y después; null al crear.
    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: true
    })
    declare previousCatalogCostPerPound: number | null

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare catalogCostPerPound: number

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare processedCostUsd: number

    @Column({
        type: DataType.JSONB,
        allowNull: false
    })
    declare snapshot: TransformationRevisionSnapshot
}

export default RawMaterialTransformationRevision
