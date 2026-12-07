import { Table, Column, DataType, ForeignKey, BelongsTo } from "sequelize-typescript"
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel"
import User from "../../accessControl/user/models/User.model"
import Presentation from "../../presentation/models/Presentation.model"
import LaborTemplate from "./LaborTemplate.model"

// presentationId null is the general fallback; the service lock enforces its uniqueness.
@Table({
    tableName: "repackingCapacities",
    indexes: [
        {
            name: "repackingCapacities_presentation_uq",
            unique: true,
            fields: ["presentationId"]
        }
    ]
})
class RepackingCapacity extends BaseCatalogModel {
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

    @ForeignKey(() => Presentation)
    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare presentationId: number | null

    @BelongsTo(() => Presentation, {
        foreignKey: "presentationId",
        onDelete: "RESTRICT"
    })
    declare presentation: Presentation | null

    @Column({
        type: DataType.DECIMAL(16, 4),
        allowNull: false
    })
    declare capacityLbPerHour: number | string

    @Column({
        type: DataType.BOOLEAN,
        allowNull: false,
        defaultValue: false
    })
    declare isProvisional: boolean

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
export default RepackingCapacity
