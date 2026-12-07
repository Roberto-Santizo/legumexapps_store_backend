import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript"
import ProcessingCost from "./ProcessingCost.model"
import User from "../../accessControl/user/models/User.model"

// Decimal strings preserve the stored precision, including the GTQ source at eight decimals.
export interface ProcessingCostSnapshot {
    value: string
    valueGtq: string | null
    currency: "USD" | "GTQ"
    calculationType: string
    isActive: boolean
    displayName: string
    code: string | null
    // Solo en versiones guardadas antes del 2026-12-03 (campo "Rubro de costo" eliminado); las nuevas no lo traen.
    costItem?: string | null
    costType: "manufacturing" | "distribution" | "sales" | "other"
    translations: { language: string; displayName: string }[]
}

@Table({
    tableName: "processingCostRevisions",
    updatedAt: false,
    indexes: [{ name: "processingCostRevisions_version_unique", unique: true, fields: ["processingCostId", "revision"] }],
})
export default class ProcessingCostRevision extends Model {
    @ForeignKey(() => ProcessingCost)
    @Column({ type: DataType.INTEGER, allowNull: false })
    declare processingCostId: number

    @BelongsTo(() => ProcessingCost, { foreignKey: "processingCostId", onDelete: "RESTRICT" })
    declare processingCost: ProcessingCost

    @Column({ type: DataType.INTEGER, allowNull: false })
    declare revision: number

    @Column({ type: DataType.JSONB, allowNull: true })
    declare before: ProcessingCostSnapshot | null

    @Column({ type: DataType.JSONB, allowNull: false })
    declare after: ProcessingCostSnapshot

    @ForeignKey(() => User)
    @Column({ type: DataType.INTEGER, allowNull: false })
    declare createdById: number

    @BelongsTo(() => User, { foreignKey: "createdById", onDelete: "RESTRICT" })
    declare createdBy: User

    @Column({ type: DataType.STRING(500), allowNull: true })
    declare reason: string | null
}
