import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript"
import User from "../../accessControl/user/models/User.model"

@Table({
    tableName: "transformationExchangeRates"
})
class TransformationExchangeRate extends Model {
    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare gtqPerUsd: number | string

    @Column({
        type: DataType.DATEONLY,
        allowNull: false
    })
    declare rateDate: string

    @Column({
        type: DataType.STRING(160),
        allowNull: false
    })
    declare source: string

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
export default TransformationExchangeRate
