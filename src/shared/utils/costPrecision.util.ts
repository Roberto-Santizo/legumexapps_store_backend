// Decimales de los costos de ENTRADA del catálogo (decisión del dueño, 2026-11-30): columnas DECIMAL(24,12),
// como empaques, ingredientes y transformaciones, para que un costo pequeño (0.00004 USD/lb) nunca quede en
// cero. La validación vive en shared/schemas/decimalInput.schema.ts (costAmountSchema).
export const COST_INPUT_DECIMALS = 12
