import { Table, Column, DataType, ForeignKey, BelongsTo, Model } from "sequelize-typescript";
import Salesperson from "../../salesperson/models/Salesperson.model";
import Client from "../../client/models/Client.model";
import User from "../../accessControl/user/models/User.model";
import { QUOTE_ORDER_REVIEW_STATUSES, QUOTE_REVIEW_NOTIFICATION_STATUSES, QUOTE_REVIEW_DELIVERY_STATUSES, QUOTE_REVIEW_DELIVERY_RECIPIENTS } from "../constants/quoteReview.constant"
import type { QuoteOrderReviewStatus, QuoteReviewNotificationStatus, QuoteReviewDeliveryStatus, QuoteReviewDeliveryRecipients } from "../constants/quoteReview.constant"

// Revisión gerencial de un PEDIDO (todas las líneas con el mismo breakdown.order.id, en `quotes` y en
// `customQuotes`): gerencia define una ganancia por libra y el sistema calcula el precio final. Tabla
// aparte a propósito: no toca las cotizaciones guardadas (su costo congelado sigue intacto) ni las
// métricas que las leen. Una fila por pedido.

@Table({
    tableName: "quoteOrderReviews",
    indexes: [
        {
            unique: true,
            fields: ["orderId"]
        }
    ]
})
class QuoteOrderReview extends Model {
    @Column({
        type: DataType.UUID,
        allowNull: false
    })
    declare orderId: string

    // Representante que envió el pedido a revisión; null en los pedidos del admin.
    @ForeignKey(() => Salesperson)
    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare salespersonId: number | null

    // Cliente registrado del pedido; null para un cliente nuevo (solo productos nuevos).
    @ForeignKey(() => Client)
    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare clientId: number | null

    @Column({
        type: DataType.STRING(150),
        allowNull: false
    })
    declare clientName: string

    // Correo del cliente para ESTE pedido (el que escribió o confirmó el representante al enviarlo a
    // revisión); null en los pedidos del admin.
    @Column({
        type: DataType.STRING(254),
        allowNull: true
    })
    declare clientEmail: string | null

    @Column({
        type: DataType.ENUM(...QUOTE_ORDER_REVIEW_STATUSES),
        allowNull: false,
        defaultValue: "pending"
    })
    declare status: QuoteOrderReviewStatus

    // Huella de las líneas revisadas (ids y costos congelados). Si el pedido cambia mientras está
    // pendiente, deja de coincidir y la aprobación se rechaza.
    @Column({
        type: DataType.STRING(64),
        allowNull: false
    })
    declare linesDigest: string

    // Ganancia por libra definida al aprobar; null mientras está pendiente.
    @Column({
        type: DataType.DECIMAL(12, 4),
        allowNull: true
    })
    declare profitPerPound: number | null

    // Resultado de pricing/services/quoteProfit.ts::buildOrderProfit al aprobar (por línea: libras,
    // ganancia y precio final; y los totales del pedido); null mientras está pendiente.
    @Column({
        type: DataType.JSONB,
        allowNull: true
    })
    declare pricing: object | null

    @ForeignKey(() => User)
    @Column({
        type: DataType.INTEGER,
        allowNull: true
    })
    declare reviewedByUserId: number | null

    @Column({
        type: DataType.DATE,
        allowNull: true
    })
    declare reviewedAt: Date | null

    @Column({
        type: DataType.ENUM(...QUOTE_REVIEW_NOTIFICATION_STATUSES),
        allowNull: false,
        defaultValue: "pending"
    })
    declare notificationStatus: QuoteReviewNotificationStatus

    @Column({
        type: DataType.INTEGER,
        allowNull: false,
        defaultValue: 0
    })
    declare notificationAttempts: number

    @Column({
        type: DataType.DATE,
        allowNull: true
    })
    declare notifiedAt: Date | null

    // Columnas físicas con su nombre original (clientEmailStatus / clientEmailedAt): el envío ya no siempre
    // va al cliente, pero el esquema no cambia.
    @Column({
        type: DataType.ENUM(...QUOTE_REVIEW_DELIVERY_STATUSES),
        allowNull: false,
        defaultValue: "pending",
        field: "clientEmailStatus"
    })
    declare deliveryStatus: QuoteReviewDeliveryStatus

    @Column({
        type: DataType.DATE,
        allowNull: true,
        field: "clientEmailedAt"
    })
    declare deliveredAt: Date | null

    // Destinatarios del envío comercial autorizado; null mientras gerencia no lo autorice.
    @Column({
        type: DataType.STRING(40),
        allowNull: true,
        validate: {
            isIn: [[...QUOTE_REVIEW_DELIVERY_RECIPIENTS]]
        }
    })
    declare deliveryRecipients: QuoteReviewDeliveryRecipients | null

    // Motivo que gerencia escribe al rechazar (obligatorio en ese caso); null en los demás estados.
    @Column({
        type: DataType.TEXT,
        allowNull: true
    })
    declare rejectionReason: string | null

    @BelongsTo(() => Salesperson, "salespersonId")
    declare submittingSalesperson: Salesperson | null

    @BelongsTo(() => Client, "clientId")
    declare orderClient: Client | null

    @BelongsTo(() => User, "reviewedByUserId")
    declare reviewingUser: User | null
}

export default QuoteOrderReview;
