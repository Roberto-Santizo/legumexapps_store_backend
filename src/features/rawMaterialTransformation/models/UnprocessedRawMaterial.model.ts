import { Table, Column, DataType, HasMany, Model } from "sequelize-typescript"
import { col, fn } from "sequelize"
import RawMaterialTransformation from "./RawMaterialTransformation.model"

// Materia prima tal como se compra, antes de procesarla. NO es parte del catálogo que usa el
// cotizador (ese es rawMaterials): solo es el origen de una o varias transformaciones. Su costo es
// compartido por todas ellas, así que cambiarlo recalcula cada transformación asociada. Lo mismo su
// recuperación (rendimiento).
@Table({
    tableName: "unprocessedRawMaterials",
    indexes: [
        {
            name: "unprocessedRawMaterials_code_unique",
            unique: true,
            fields: [fn("lower", col("code"))]
        }
    ]
})
class UnprocessedRawMaterial extends Model {
    @Column({
        type: DataType.STRING(60),
        allowNull: false,
        validate: {
            notEmpty: true
        }
    })
    declare code: string

    @Column({
        type: DataType.STRING(120),
        allowNull: false
    })
    declare displayName: string

    // Costo por libra de entrada, en USD.
    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare costPerPound: number

    // Recuperación (rendimiento) de la fruta, % (0, 100]: libras de producto por cada 100 lb que entran.
    // Es única por origen y la usan todas sus transformaciones; cambiarla las recalcula. Nula solo en
    // orígenes creados antes de este campo: sus transformaciones no se guardan hasta capturarla.
    @Column({
        type: DataType.DECIMAL(7, 4),
        allowNull: true
    })
    declare yieldPercentage: number | null

    // Tipo de materia prima (fruta, vegetal, pulpa, otro), igual que el catálogo rawMaterials. Se define una vez en el
    // origen (2026-12-03) y lo heredan las materias primas procesadas de sus transformaciones. Nulo solo en orígenes
    // creados antes de este campo: la transformación lo pide hasta que se capture aquí.
    @Column({
        type: DataType.STRING(20),
        allowNull: true
    })
    declare ingredientType: "fruit" | "vegetable" | "pulp" | "other" | null

    @HasMany(() => RawMaterialTransformation, {
        foreignKey: "unprocessedRawMaterialId",
        onDelete: "RESTRICT"
    })
    declare transformations: RawMaterialTransformation[]
}

export default UnprocessedRawMaterial
