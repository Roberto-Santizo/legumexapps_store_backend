import { Table, Column, DataType, ForeignKey, BelongsTo, HasMany } from "sequelize-typescript"
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel"
import LaborTemplateLine from "./LaborTemplateLine.model"
import LaborTemplatePosition from "./LaborTemplatePosition.model"
import type { LaborBenefit } from "../schemas/laborTemplate.schema"
import type { TemplateResourceType } from "../constants/depreciation.constant"

@Table({
    tableName: "laborTemplates"
})
class LaborTemplate extends BaseCatalogModel {
    @Column({
        type: DataType.STRING(60),
        allowNull: false,
        unique: true
    })
    declare code: string

    @Column({
        type: DataType.STRING(160),
        allowNull: false
    })
    declare displayName: string

    @ForeignKey(() => LaborTemplateLine)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare lineId: number

    @BelongsTo(() => LaborTemplateLine, {
        foreignKey: "lineId",
        onDelete: "RESTRICT"
    })
    declare line: LaborTemplateLine

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare daysPerYear: number

    @Column({
        type: DataType.DECIMAL(7, 4),
        allowNull: false
    })
    declare weeklyHours: number

    @Column({
        type: DataType.JSONB,
        allowNull: false
    })
    declare benefits: LaborBenefit[]

    @Column({
        type: DataType.DATEONLY,
        allowNull: false
    })
    declare effectiveFrom: string

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare revision: number

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare hourlyCostGtq: number

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare includedPositions: number

    // Energía del equipo que opera la cuadrilla (p. ej. túnel): kW que consume por hora y tarifa Q/kWh.
    // Opcional; ambos o ninguno. Su costo por hora (kW × tarifa) se reparte entre las lb/h de la etapa
    // y se suma en Otros de la transformación, no en la mano de obra.
    @Column({
        type: DataType.DECIMAL(14, 4),
        allowNull: true
    })
    declare energyPowerKw: number | string | null

    @Column({
        type: DataType.DECIMAL(16, 8),
        allowNull: true
    })
    declare energyRateGtqPerKwh: number | string | null

    // Tipo de recurso (hoja técnica, columna "Tipo de Recurso"): labor = Recurso Humano con puestos;
    // equipment = Equipo sin puestos (mano de obra Q0), con energía y/o depreciación;
    // energy = Recurso Energético, igual sin puestos, pero sin turno (no se pide en el formulario).
    @Column({
        type: DataType.STRING(20),
        allowNull: false,
        defaultValue: "labor"
    })
    declare resourceType: TemplateResourceType

    // Depreciación del equipo, línea recta: Q/h = (costo − valor residual) × tasa anual % ÷ horas de
    // operación al año. Opcional; todos o ninguno (CHECK laborTemplates_depreciation_check). Como la
    // energía, se reparte entre las lb/h de la etapa y va a Otros, no a mano de obra directa.
    @Column({
        type: DataType.STRING(40),
        allowNull: true
    })
    declare depreciationCategory: string | null

    @Column({
        type: DataType.DECIMAL(16, 2),
        allowNull: true
    })
    declare depreciationAssetCostGtq: number | string | null

    @Column({
        type: DataType.DECIMAL(16, 2),
        allowNull: true
    })
    declare depreciationResidualValueGtq: number | string | null

    @Column({
        type: DataType.DECIMAL(7, 4),
        allowNull: true
    })
    declare depreciationAnnualRatePercent: number | string | null

    @Column({
        type: DataType.DECIMAL(10, 2),
        allowNull: true
    })
    declare depreciationHoursPerYear: number | string | null

    @HasMany(() => LaborTemplatePosition, {
        foreignKey: "templateId",
        onDelete: "RESTRICT"
    })
    declare positions: LaborTemplatePosition[]
}

export default LaborTemplate
