import { Table, Column, DataType, ForeignKey, BelongsTo, HasMany } from "sequelize-typescript";
import { col, fn } from "sequelize";
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel";
import Product from "./Product.model";
import Presentation from "../../presentation/models/Presentation.model";
import ProductVariantPalletMaterial from "./ProductVariantPalletMaterial.model";
import ProductVariantUnitMaterial from "./ProductVariantUnitMaterial.model";
import ProductVariantIntermediateMaterial from "./ProductVariantIntermediateMaterial.model";

@Table({
    tableName: "productVariants",
    indexes: [
        {
            name: "productVariants_skuCode_unique",
            unique: true,
            fields: [fn("lower", col("skuCode"))]
        }
    ]
})
class ProductVariant extends BaseCatalogModel {
    // SKU comercial global por presentación; reservado incluso si la variante está inactiva.
    @Column({
        type: DataType.STRING(60),
        allowNull: false,
        validate: {
            notEmpty: true
        }
    })
    declare skuCode: string

    @ForeignKey(() => Product)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare productId: number

    // Requerido: cada SKU (variante) está atado a exactamente una Presentación, inmutable una vez creada
    // (productVariant.service.ts::assertPresentationNotChanged). Un SKU por producto/presentación.
    @ForeignKey(() => Presentation)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare presentationId: number

    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare boxesPerPallet: number


    @Column({
        type: DataType.INTEGER,
        allowNull: true,
        field: "unitsPerBox"
    })
    declare bagsPerBox: number

    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare unitsPerIntermediatePackage: number

    // On: every pallet carries the standard pallet kit (tarima, esquineros, stretch) and the SKU may not repeat
    // those types. Off: the SKU keeps its own palletizing for products that need something different.
    @Column({
        type: DataType.BOOLEAN,
        allowNull: false,
        defaultValue: true
    })
    declare usesPalletKit: boolean

    // Forma de surtido por defecto (la cotización del admin puede cambiarla): "direct" = PCT, sale de la
    // línea directo al contenedor, sin reempaque; "warehouse" = desde bodega (PCS / PCI / mezcla), pasa una
    // vez por la plantilla de reempaque. "direct" conserva el costeo anterior a esta columna. Un SKU cuya
    // receta tiene materia prima importada no puede ser "direct". Ver CHECK productVariants_fulfillmentRoute_check.
    @Column({
        type: DataType.STRING(20),
        allowNull: false,
        defaultValue: "direct"
    })
    declare defaultFulfillmentRoute: "direct" | "warehouse"

    @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: "exw" })
    declare defaultDeliveryTerm: "exw" | "delivered"

    @BelongsTo(() => Product, "productId")
    declare parentProduct: Product

    @BelongsTo(() => Presentation, "presentationId")
    declare sizePresentation: Presentation

    @HasMany(() => ProductVariantPalletMaterial, "productVariantId")
    declare palletMaterials: ProductVariantPalletMaterial[]

    @HasMany(() => ProductVariantUnitMaterial, "productVariantId")
    declare unitMaterials: ProductVariantUnitMaterial[]

    // Empaques intermedios con default + opcional; unitsPerIntermediatePackage se comparte entre
    // alternativas.
    @HasMany(() => ProductVariantIntermediateMaterial, "productVariantId")
    declare intermediateMaterials: ProductVariantIntermediateMaterial[]
}

export default ProductVariant;
