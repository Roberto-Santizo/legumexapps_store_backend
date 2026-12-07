import { Table, Column, DataType, ForeignKey, BelongsTo, HasMany, HasOne } from "sequelize-typescript";
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel";
import Unit from "../../unit/models/Unit.model";
import ProductRawMaterial from "../../product/models/ProductRawMaterial.model";
import RawMaterialTranslation from "./RawMaterialTranslation.model";
import RawMaterialTransformation from "../../rawMaterialTransformation/models/RawMaterialTransformation.model";

@Table({
    tableName: "rawMaterials"
})
class RawMaterial extends BaseCatalogModel {

    @Column({
        type: DataType.STRING(60),
        allowNull: false,
        unique: true,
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

    @Column({
        type: DataType.STRING(120),
        allowNull: false,
        unique: true
    })
    declare urlSlug: string

    @Column({
        type: DataType.ENUM("fruit", "vegetable", "pulp", "other"),
        allowNull: false
    })
    declare ingredientType: string

    // Costo por libra: la unidad la fija el servidor en cada create/update. costUnit/costUnitId se
    // conservan porque el motor los usa para convertir % -> gramos -> costo.
    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: true
    })
    declare costPerUnit: number

    @ForeignKey(() => Unit)
    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare costUnitId: number

    @BelongsTo(() => Unit, "costUnitId")
    declare costUnit: Unit

    // Origen (forma de surtido): "plant" = se procesa en planta (su costo sale de Transformación o se
    // captura a mano, como siempre); "imported" = producto congelado importado (PCI), llega listo y NO
    // pasa por etapas de transformación. Un producto con al menos una MP importada sale siempre desde
    // bodega (con reempaque), nunca como PCT. Ver CHECK rawMaterials_origin_check.
    @Column({
        type: DataType.STRING(20),
        allowNull: false,
        defaultValue: "plant"
    })
    declare origin: "plant" | "imported"

    // PCI: por ahora solo se captura el costo por libra (costPerUnit). Precio, flete y aduana de importación se
    // eliminaron el 2026-12-04 por decisión del dueño; si vuelven a hacer falta se agregan de nuevo.

    @HasMany(() => ProductRawMaterial, "rawMaterialId")
    declare productRawMaterials: ProductRawMaterial[]

    @HasMany(() => RawMaterialTranslation, "rawMaterialId")
    declare translations: RawMaterialTranslation[]

    // Presente solo si el costo lo calcula el módulo de Transformación de Materia Prima.
    @HasOne(() => RawMaterialTransformation, {
        foreignKey: "processedRawMaterialId",
        onDelete: "RESTRICT"
    })
    declare transformation?: RawMaterialTransformation
}

export default RawMaterial;
