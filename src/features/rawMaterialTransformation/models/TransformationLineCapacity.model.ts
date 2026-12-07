import { Table, Column, DataType, ForeignKey, BelongsTo } from "sequelize-typescript"
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel"
import User from "../../accessControl/user/models/User.model"
import LaborTemplate from "./LaborTemplate.model"
import UnprocessedRawMaterial from "./UnprocessedRawMaterial.model"

// Rendimiento por línea: lb/h que procesa una plantilla (la cuadrilla de una línea) con una materia prima
// de origen en una etapa. Es la ÚNICA fuente de las lb/h: las configuraciones solo eligen la plantilla y
// el servidor busca aquí su rendimiento. Cambiarlo recalcula las transformaciones que lo usan.
@Table({
    tableName: "transformationLineCapacities",
    indexes: [
        {
            name: "transformationLineCapacities_source_template_stage_uq",
            unique: true,
            fields: ["unprocessedRawMaterialId", "templateId", "stage"]
        }
    ]
})
class TransformationLineCapacity extends BaseCatalogModel {
    @ForeignKey(() => UnprocessedRawMaterial)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare unprocessedRawMaterialId: number

    @BelongsTo(() => UnprocessedRawMaterial, {
        foreignKey: "unprocessedRawMaterialId",
        onDelete: "RESTRICT"
    })
    declare source: UnprocessedRawMaterial

    @ForeignKey(() => LaborTemplate)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare templateId: number

    @BelongsTo(() => LaborTemplate, {
        foreignKey: "templateId",
        onDelete: "RESTRICT"
    })
    declare template: LaborTemplate

    @Column({
        type: DataType.STRING(30),
        allowNull: false
    })
    declare stage: string

    // Estado en que se miden las lb/h (materia prima, lavado, recortado…): fija el % de conversión.
    @Column({
        type: DataType.STRING(30),
        allowNull: false
    })
    declare inputState: string

    @Column({
        type: DataType.DECIMAL(16, 4),
        allowNull: false
    })
    declare capacityLbPerHour: number | string

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare revision: number

    @ForeignKey(() => User)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare updatedByUserId: number

    @BelongsTo(() => User, {
        foreignKey: "updatedByUserId",
        onDelete: "RESTRICT"
    })
    declare updatedBy: User
}
export default TransformationLineCapacity
