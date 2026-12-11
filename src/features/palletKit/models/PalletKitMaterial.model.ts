import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript";
import Packaging from "../../packaging/models/Packaging.model";

// One row per material in the standard pallet kit; its kit type is the material's own materialType.
// Removing a material from the kit deletes the row: saved quotes keep their own snapshot.
@Table({
    tableName: "palletKitMaterials"
})
export default class PalletKitMaterial extends Model {
    // TARIMA only: [] is the default, [client ids] are exceptions, null is unassigned.
    @Column({ type: DataType.JSONB, allowNull: true })
    declare palletClientIds: number[] | null;

    // Cuánto de este material lleva cada pallet (tarima 1, esquineros 4, stretch 93.3 metros). Lo fija la
    // administración del kit; al cotizar nunca se cambia (2026-12-11).
    @Column({
        type: DataType.DECIMAL(10, 2),
        allowNull: false,
        get(this: PalletKitMaterial) {
            const value = this.getDataValue("quantityPerPallet") as number | string | null
            return value == null ? value : Number(value)
        }
    })
    declare quantityPerPallet: number;

    @ForeignKey(() => Packaging)
    @Column({
        type: DataType.INTEGER,
        allowNull: false,
        unique: true
    })
    declare packagingId: number;

    @BelongsTo(() => Packaging, {
        onDelete: "RESTRICT",
        onUpdate: "CASCADE"
    })
    declare packaging: Packaging;
}
