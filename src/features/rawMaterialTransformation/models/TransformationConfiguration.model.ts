import { Table, Column, DataType, ForeignKey, BelongsTo } from "sequelize-typescript"
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel"
import User from "../../accessControl/user/models/User.model"
import type { OperationStage } from "../schemas/transformationOperation.schema"

@Table({
    tableName: "transformationConfigurations"
})
class TransformationConfiguration extends BaseCatalogModel {
    @Column({
        type: DataType.STRING(120),
        allowNull: false
    })
    declare displayName: string

    @Column({
        type: DataType.STRING(60),
        allowNull: false
    })
    declare sourceCode: string

    @Column({
        type: DataType.STRING(120),
        allowNull: false
    })
    declare sourceName: string

    @Column({
        type: DataType.STRING(60),
        allowNull: false
    })
    declare targetCode: string

    @Column({
        type: DataType.STRING(120),
        allowNull: false
    })
    declare targetName: string

    @Column({
        type: DataType.STRING(30),
        allowNull: false
    })
    declare targetState: string

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare revision: number

    @Column({
        type: DataType.JSONB,
        allowNull: false
    })
    declare stages: OperationStage[]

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
export default TransformationConfiguration
