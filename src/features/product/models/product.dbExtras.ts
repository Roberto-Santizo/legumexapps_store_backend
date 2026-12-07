// Complementos PostgreSQL (CHECK / funciones / triggers) de product. Materiales de empaque del SKU (usan guard_packaging_assignment de packaging).
// Los agrega database/schemaExtras.ts; tablas, columnas, claves e índices viven en los modelos.
// Forma de surtido por defecto del SKU: direct = PCT (directo a contenedor, sin reempaque); warehouse = desde
// bodega (PCS / PCI / mezcla, con reempaque). La cotización del admin puede cambiarla.
export const productChecks = [
    {
        "table": "products",
        "name": "products_supplyRoute_check",
        "expression": "\"supplyRoute\" IS NULL OR \"supplyRoute\" IN ('direct', 'warehouse')"
    },
    {
        "table": "products",
        "name": "products_setupStatus_check",
        "expression": "\"setupStatus\" IS NULL OR \"setupStatus\" IN ('draft', 'complete')"
    },
    {
        "table": "productVariants",
        "name": "productVariants_fulfillmentRoute_check",
        "expression": "\"defaultFulfillmentRoute\" IN ('direct', 'warehouse')"
    },
    {
        "table": "productVariants",
        "name": "productVariants_deliveryTerm_check",
        "expression": "\"defaultDeliveryTerm\" IN ('exw', 'delivered')"
    }
] as const;

export const productTriggers = [
    {
        "name": "guard_unit_packaging",
        "table": "productVariantUnitMaterials",
        "event": "BEFORE INSERT OR UPDATE OF \"packagingId\"",
        "functionName": "guard_packaging_assignment",
        "arguments": "'unit'"
    },
    {
        "name": "guard_intermediate_packaging",
        "table": "productVariantIntermediateMaterials",
        "event": "BEFORE INSERT OR UPDATE OF \"packagingId\"",
        "functionName": "guard_packaging_assignment",
        "arguments": "'intermediate'"
    },
    {
        "name": "guard_pallet_packaging",
        "table": "productVariantPalletMaterials",
        "event": "BEFORE INSERT OR UPDATE OF \"packagingId\"",
        "functionName": "guard_packaging_assignment",
        "arguments": "'pallet'"
    }
] as const;
