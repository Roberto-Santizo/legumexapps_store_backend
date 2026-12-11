import { Table, Column, DataType, ForeignKey, BelongsTo } from "sequelize-typescript";
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel";
import Product from "./Product.model";
import RawMaterial from "../../rawMaterial/models/RawMaterial.model";

@Table({
    tableName: "productRawMaterials",
    indexes: [
        {
            unique: true,
            fields: ["productId", "rawMaterialId"]
        }
    ]
})
class ProductRawMaterial extends BaseCatalogModel {
    @ForeignKey(() => Product)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare productId: number

    @ForeignKey(() => RawMaterial)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare rawMaterialId: number

    // Receta ANTERIOR: % del peso neto. Las filas nuevas guardan libras por caja (poundsPerBox) y el % se
    // deriva con el SKU al cotizar (shared/utils/recipePounds.util). Se conserva para leer filas viejas.
    @Column({
        type: DataType.DECIMAL(5, 2),
        allowNull: true
    })
    declare percentage: number | null

    // Libras de esta materia prima en UNA caja, como la fórmula del sistema de Legumex (2026-12-10).
    @Column({
        type: DataType.DECIMAL(14, 6),
        allowNull: true
    })
    declare poundsPerBox: number | null

    @Column({
        type: DataType.INTEGER,
        allowNull: false,
        defaultValue: 0
    })
    declare displayOrder: number

    @BelongsTo(() => Product, "productId")
    declare parentProduct: Product

    @BelongsTo(() => RawMaterial, "rawMaterialId")
    declare usedRawMaterial: RawMaterial
}

export default ProductRawMaterial;
