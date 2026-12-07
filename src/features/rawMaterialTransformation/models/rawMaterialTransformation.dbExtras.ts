// Complementos PostgreSQL (CHECK / funciones / triggers) de rawMaterialTransformation. Valores de la transformación de materia prima.
// Los agrega database/schemaExtras.ts; tablas, columnas, claves e índices viven en los modelos.
export const rawMaterialTransformationChecks = [
    {
        "table": "transformationConfigurations",
        "name": "transformationConfigurations_values_check",
        "expression": "\"revision\">0 AND btrim(\"displayName\")<>'' AND btrim(\"sourceCode\")<>'' AND btrim(\"targetCode\")<>'' AND lower(btrim(\"sourceCode\"))<>lower(btrim(\"targetCode\")) AND jsonb_typeof(stages)='array' AND jsonb_array_length(stages)>=1 AND jsonb_array_length(stages)<=5"
    },
    {
        "table": "repackingCapacities",
        "name": "repackingCapacities_values_check",
        "expression": "\"capacityLbPerHour\">0 AND \"revision\">0"
    },
    {
        "table": "transformationLineCapacities",
        "name": "transformationLineCapacities_values_check",
        "expression": "\"capacityLbPerHour\">0 AND \"revision\">0 AND stage IN ('reception','washing','trimming','processing','freezing') AND \"inputState\" IN ('raw_material','washed','trimmed','frozen','semi_processed')"
    },
    {
        "table": "laborTemplates",
        "name": "laborTemplates_energy_check",
        "expression": "(\"energyPowerKw\" IS NULL AND \"energyRateGtqPerKwh\" IS NULL) OR (\"energyPowerKw\" IS NOT NULL AND \"energyRateGtqPerKwh\" IS NOT NULL AND \"energyPowerKw\">0 AND \"energyRateGtqPerKwh\">=0)"
    },
    {
        "table": "laborTemplates",
        "name": "laborTemplates_resourceType_check",
        "expression": "(\"resourceType\"='labor' AND \"includedPositions\">0) OR (\"resourceType\" IN ('equipment','energy') AND \"includedPositions\"=0 AND \"hourlyCostGtq\"=0)"
    },
    {
        "table": "laborTemplates",
        "name": "laborTemplates_depreciation_check",
        "expression": "(\"depreciationCategory\" IS NULL AND \"depreciationAssetCostGtq\" IS NULL AND \"depreciationResidualValueGtq\" IS NULL AND \"depreciationAnnualRatePercent\" IS NULL AND \"depreciationHoursPerYear\" IS NULL) OR (\"depreciationCategory\" IS NOT NULL AND \"depreciationAssetCostGtq\" IS NOT NULL AND \"depreciationResidualValueGtq\" IS NOT NULL AND \"depreciationAnnualRatePercent\" IS NOT NULL AND \"depreciationHoursPerYear\" IS NOT NULL AND \"depreciationCategory\" IN ('buildings','plantations','installations_furniture','machinery_vehicles','computer_equipment','tools','breeding_livestock','other_movables') AND \"depreciationAssetCostGtq\">0 AND \"depreciationResidualValueGtq\">=0 AND \"depreciationResidualValueGtq\"<=\"depreciationAssetCostGtq\" AND \"depreciationAnnualRatePercent\">0 AND \"depreciationAnnualRatePercent\"<=100 AND \"depreciationHoursPerYear\">0 AND \"depreciationHoursPerYear\"<=8784)"
    },
    {
        "table": "transformationExchangeRates",
        "name": "transformationExchangeRates_values_check",
        "expression": "id=1 AND \"gtqPerUsd\">0 AND \"revision\">0 AND btrim(source)<>''"
    },
    {
        "table": "unprocessedRawMaterials",
        "name": "unprocessedRawMaterials_costPerPound_check",
        "expression": "btrim(code) <> '' AND btrim(\"displayName\") <> '' AND \"costPerPound\" >= 0"
    },
    {
        "table": "unprocessedRawMaterials",
        "name": "unprocessedRawMaterials_yieldPercentage_check",
        "expression": "\"yieldPercentage\" IS NULL OR (\"yieldPercentage\">0 AND \"yieldPercentage\"<=100)"
    },
    {
        "table": "unprocessedRawMaterials",
        "name": "unprocessedRawMaterials_ingredientType_check",
        "expression": "\"ingredientType\" IS NULL OR \"ingredientType\" IN ('fruit','vegetable','pulp','other')"
    },
    {
        "table": "rawMaterialTransformations",
        "name": "rawMaterialTransformations_values_check",
        "expression": "\"yieldPercentage\">0 AND \"yieldPercentage\"<=100 AND \"freightPerPound\">=0 AND \"inputCostUsdPerPound\">=0 AND \"freightUsdPerPound\">=0 AND \"rawMaterialCostUsd\">=0 AND \"directLaborCostUsd\">=0 AND \"packagingCostUsd\">=0 AND \"otherCostUsd\">=0 AND \"processedCostUsd\">=0"
    },
    {
        "table": "rawMaterialTransformations",
        "name": "rawMaterialTransformations_revision_check",
        "expression": "\"revision\">=0"
    },
    {
        "table": "rawMaterialTransformationRevisions",
        "name": "rawMaterialTransformationRevisions_values_check",
        "expression": "\"revision\">0 AND btrim(\"reason\")<>'' AND \"trigger\" IN ('create','update','manual_recalculation','source_cost','labor_template','exchange_rate','configuration','line_capacity') AND \"catalogCostPerPound\">=0 AND \"processedCostUsd\">=0 AND (\"previousCatalogCostPerPound\" IS NULL OR \"previousCatalogCostPerPound\">=0) AND jsonb_typeof(snapshot)='object'"
    },
    {
        "table": "rawMaterialTransformationCosts",
        "name": "rawMaterialTransformationCosts_values_check",
        "expression": "btrim(\"conceptName\")<>'' AND \"amount\">=0 AND \"costUsdPerProcessedPound\">=0 AND \"sortOrder\">=0 AND ((\"costBasis\" IN ('per_unit','per_batch') AND \"poundsPerUnit\" IS NOT NULL AND \"poundsPerUnit\">0) OR (\"costBasis\" IN ('per_processed_pound','per_input_pound') AND \"poundsPerUnit\" IS NULL))"
    }
] as const;
