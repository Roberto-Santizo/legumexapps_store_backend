// Complementos PostgreSQL (CHECK / funciones / triggers) de rawMaterial: origen de la materia prima.
// Los agrega database/schemaExtras.ts; tablas, columnas, claves e índices viven en los modelos.
// Origen válido. PCI solo captura su costo por libra (costPerUnit); los componentes de importación se eliminaron
// el 2026-12-04.
export const rawMaterialChecks = [
    {
        "table": "rawMaterials",
        "name": "rawMaterials_origin_check",
        "expression": "origin IN ('plant', 'imported')"
    }
] as const;
