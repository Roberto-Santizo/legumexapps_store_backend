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

    // Libras de esta materia prima en UNA caja, como la fórmula del sistema de Legumex (2026-12-10). El % del
    // peso neto no se guarda: se deriva con el SKU al cotizar (shared/utils/recipePounds.util).
    @Column({
        type: DataType.DECIMAL(14, 6),
        allowNull: false
    })
    declare poundsPerBox: number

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
