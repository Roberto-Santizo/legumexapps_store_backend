// Administrative tracking allows transitions between any of these states.
export const CUSTOM_QUOTE_STATUSES = ["new", "reviewed", "in_development", "discarded"] as const
export type CustomQuoteStatus = typeof CUSTOM_QUOTE_STATUSES[number]
