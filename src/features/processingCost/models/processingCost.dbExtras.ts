// Complementos PostgreSQL (CHECK / funciones / triggers) de processingCost: moneda del costo adicional
// y clasificación de la hoja técnica (tipo de recurso y formato del código).
// Los agrega database/schemaExtras.ts; tablas, columnas, claves e índices viven en los modelos.
export const processingCostChecks = [
    {
        "table": "processingCosts",
        "name": "processingCosts_currency_check",
        "expression": "(currency = 'USD' AND \"valueGtq\" IS NULL) OR (currency = 'GTQ' AND \"calculationType\" IN ('per_weight', 'per_pallet') AND \"valueGtq\" IS NOT NULL AND \"valueGtq\" >= 0 AND value = round(\"valueGtq\", 4))"
    },
    {
        "table": "processingCosts",
        "name": "processingCosts_costType_check",
        "expression": "\"costType\" IN ('manufacturing', 'distribution', 'sales', 'other')"
    },
    {
        "table": "processingCosts",
        "name": "processingCosts_code_check",
        "expression": "code IS NULL OR code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'"
    },
    {
        "table": "processingCosts",
        "name": "processingCosts_perPalletValue_check",
        "expression": "\"calculationType\" <> 'per_pallet' OR (currency = 'USD' AND value > 0) OR (currency = 'GTQ' AND \"valueGtq\" IS NOT NULL AND \"valueGtq\" > 0)"
    },
    {
        "table": "processingCosts",
        "name": "processingCosts_perPalletType_check",
        "expression": "\"calculationType\" <> 'per_pallet' OR \"costType\" = 'distribution'"
    }
] as const;
