import { Table, Column, DataType, HasMany } from "sequelize-typescript";
import BaseCatalogModel from "../../../shared/base-model/BaseCatalogModel";
import ProcessingCostTranslation from "./ProcessingCostTranslation.model";


@Table({
    tableName: "processingCosts"
})
class ProcessingCost extends BaseCatalogModel {
    @Column({
        type: DataType.STRING(120),
        allowNull: false
    })
    declare displayName: string

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: false
    })
    declare value: number

    @Column({
        type: DataType.ENUM("per_weight", "percentage", "per_pallet"),
        allowNull: false,
        defaultValue: "per_weight"
    })
    declare calculationType: string

    // Moneda en que el usuario captura el costo por libra. USD: "value" es USD/lb (comportamiento
    // original). GTQ (per_weight o per_pallet): "valueGtq" es la fuente (Q por libra o pallet, como la hoja
    // técnica; hasta 12 decimales) y la cotización lo convierte con la tasa compartida GTQ por USD; "value" guarda el mismo
    // número redondeado a 4 solo para lectores antiguos (exportación). Ver CHECK processingCosts_currency_check.
    @Column({
        type: DataType.STRING(3),
        allowNull: false,
        defaultValue: "USD"
    })
    declare currency: "USD" | "GTQ"

    @Column({
        type: DataType.DECIMAL(24, 12),
        allowNull: true
    })
    declare valueGtq: number | string | null

    // Columnas de la hoja técnica de costos: "Código de artículo" (CF-001, CV-001...) y "Tipo de Recurso"
    // (Fabricación / Distribución / Ventas / otro). "Rubro de costo" se eliminó el 2026-12-03 (la hoja no lo usa).
    // Solo organizan y ordenan la lista; el cálculo depende únicamente de calculationType y del valor.
    @Column({
        type: DataType.STRING(20),
        allowNull: true
    })
    declare code: string | null

    @Column({
        type: DataType.STRING(20),
        allowNull: false,
        defaultValue: "manufacturing"
    })
    declare costType: "manufacturing" | "distribution" | "sales" | "other"

    @HasMany(() => ProcessingCostTranslation, "processingCostId")
    declare translations: ProcessingCostTranslation[]
}

export default ProcessingCost;
