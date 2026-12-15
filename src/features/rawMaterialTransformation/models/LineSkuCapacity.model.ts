import { Table, Column, DataType, ForeignKey, BelongsTo } from "sequelize-typescript"
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel"
import User from "../../accessControl/user/models/User.model"
import LaborTemplate from "./LaborTemplate.model"

// Rendimiento por línea (2026-12-14): lb/h que saca una línea (su plantilla) de un SKU, medidas en libras de
// ese SKU, igual que el archivo de rendimientos de planta. El SKU es solo un código (sin llave foránea): se
// carga antes de que exista el producto o la materia prima procesada y se conecta solo por el código.
//   - Rutas de transformación: cada etapa usa el rendimiento de su plantilla para el SKU de salida de la ruta.
//   - Reempaque: un producto desde bodega usa el rendimiento de su SKU (la línea principal o la única).
// Reemplaza a transformationLineCapacities (origen + etapa + estado de medida), que quedó sin uso.
@Table({
    tableName: "lineSkuCapacities",
    indexes: [
        {
            name: "lineSkuCapacities_template_sku_uq",
            unique: true,
            fields: ["templateId", "skuCode"]
        },
        {
            name: "lineSkuCapacities_sku_idx",
            fields: ["skuCode"]
        }
    ]
})
class LineSkuCapacity extends BaseCatalogModel {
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

    // Siempre en mayúsculas y sin espacios a los lados (normalizeSkuCode).
    @Column({
        type: DataType.STRING(60),
        allowNull: false
    })
    declare skuCode: string

    @Column({
        type: DataType.DECIMAL(16, 4),
        allowNull: false
    })
    declare capacityLbPerHour: number | string

    // Línea principal del SKU cuando tiene rendimiento en varias líneas (la que usa el reempaque).
    @Column({
        type: DataType.BOOLEAN,
        allowNull: false,
        defaultValue: false
    })
    declare isPrimary: boolean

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
export default LineSkuCapacity
