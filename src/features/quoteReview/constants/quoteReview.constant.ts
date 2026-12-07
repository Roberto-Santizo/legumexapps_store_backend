export const QUOTE_ORDER_REVIEW_STATUSES = ["pending", "approved", "rejected"] as const
export type QuoteOrderReviewStatus = typeof QUOTE_ORDER_REVIEW_STATUSES[number]

// Notification failures can be retried without changing the review decision.
export const QUOTE_REVIEW_NOTIFICATION_STATUSES = ["pending", "sent", "failed", "not_configured", "not_required"] as const
export type QuoteReviewNotificationStatus = typeof QUOTE_REVIEW_NOTIFICATION_STATUSES[number]

// Sending claims a delivery; an approved review does not send its commercial PDF automatically.
export const QUOTE_REVIEW_DELIVERY_STATUSES = ["pending", "sending", "sent", "failed", "not_required"] as const
export type QuoteReviewDeliveryStatus = typeof QUOTE_REVIEW_DELIVERY_STATUSES[number]

export const QUOTE_REVIEW_DELIVERY_RECIPIENTS = ["representative", "representative_and_client"] as const
export type QuoteReviewDeliveryRecipients = typeof QUOTE_REVIEW_DELIVERY_RECIPIENTS[number]
