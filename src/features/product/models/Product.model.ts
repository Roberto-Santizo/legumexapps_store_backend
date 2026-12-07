import Juice from "../../juice/models/Juice.model"
import { Table, Column, DataType, ForeignKey, BelongsTo, HasMany, HasOne } from "sequelize-typescript";
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel";
import SubCategory from "../../category/models/SubCategory.model";
import Client from "../../client/models/Client.model";
import ProductVariant from "./ProductVariant.model";
import ProductRawMaterial from "./ProductRawMaterial.model";
import ProductIngredient from "./ProductIngredient.model";
import ProductTranslation from "./ProductTranslation.model";
import type { FulfillmentRoute } from "../constants/fulfillmentRoute.constant";
import type { ProductSetupStatus } from "../constants/productSetup.constant";

@Table({
    tableName: "products"
})
class Product extends BaseCatalogModel {
    @HasOne(() => Juice, {
        foreignKey: "productId",
        onDelete: "RESTRICT"
    })
    declare juice: Juice | null


    @ForeignKey(() => SubCategory)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare subCategoryId: number

    // Requerido: cada Producto pertenece a exactamente un Cliente (el catálogo real
    // de clientes, ver features/client/ -- no confundir con salesperson/, la cuenta que cotiza).
    @ForeignKey(() => Client)
    @Column({
        type: DataType.INTEGER,
        allowNull: false
    })
    declare clientId: number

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
        type: DataType.BOOLEAN,
        allowNull: false,
        defaultValue: false
    })
    declare isOrganic: boolean


    @Column({
        type: DataType.STRING(500),
        allowNull: true
    })
    declare imageUrl: string | null

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: true
    })
    declare additionalCostPerUnit: number | null

    // Cómo se obtiene el producto, elegido al inicio del recorrido guiado: direct = PCT (se produce en línea y
    // sale directo al contenedor), warehouse = desde bodega (PCS / PCI / mezcla, con reempaque). Es el valor
    // inicial de la forma de surtido de sus SKU. null = producto anterior al recorrido.
    @Column({
        type: DataType.STRING(20),
        allowNull: true
    })
    declare supplyRoute: FulfillmentRoute | null

    // draft = recorrido sin terminar: no sale en los cotizadores. complete = terminado. null = producto anterior
    // al recorrido (se trata como completo). Ver products_setupStatus_check.
    @Column({
        type: DataType.STRING(20),
        allowNull: true
    })
    declare setupStatus: ProductSetupStatus | null

    @BelongsTo(() => SubCategory, "subCategoryId")
    declare parentSubCategory: SubCategory

    @BelongsTo(() => Client, "clientId")
    declare client: Client

    @HasMany(() => ProductVariant, "productId")
    declare productVariants: ProductVariant[]

    @HasMany(() => ProductRawMaterial, "productId")
    declare productRawMaterials: ProductRawMaterial[]

    // Ingredientes agregados (sal, azúcar...), fuera del 100% de la receta -- ver ProductIngredient.
    @HasMany(() => ProductIngredient, "productId")
    declare productIngredients: ProductIngredient[]

    @HasMany(() => ProductTranslation, "productId")
    declare translations: ProductTranslation[]
}

export default Product;
