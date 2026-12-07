export const DELIVERY_TERMS = ["exw", "delivered"] as const
export type DeliveryTerm = (typeof DELIVERY_TERMS)[number]
