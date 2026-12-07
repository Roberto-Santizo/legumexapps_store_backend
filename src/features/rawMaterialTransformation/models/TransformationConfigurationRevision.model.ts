import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript"
import TransformationConfiguration from "./TransformationConfiguration.model"
import User from "../../accessControl/user/models/User.model"
import type { OperationConfigurationInput } from "../schemas/transformationOperation.schema"

@Table({
    tableName: "transformationConfigurationRevisions",
    updatedAt: false,
    indexes: [
        {
            name: "transformationConfigurationRevisions_config_revision_uq",
            unique: true,
            fields: ["configurationId", "revision"]
        }
    ]
})
class TransformationConfigurationRevision extends Model {
    @ForeignKey(() => TransformationConfiguration)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare configurationId: number

    @BelongsTo(() => TransformationConfiguration, {
        foreignKey: "configurationId",
        onDelete: "RESTRICT"
    })
    declare configuration: TransformationConfiguration

    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare revision: number

    @Column({
        type: DataType.JSONB,
        allowNull: false
    })
    declare snapshot: OperationConfigurationInput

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
    declare createdBy: User
}
export default TransformationConfigurationRevision
