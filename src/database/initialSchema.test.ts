import { Sequelize } from "sequelize-typescript"
import { databaseModels } from "./models"
import { schemaChecks, schemaFunctions, schemaTriggers } from "./schemaExtras"
import { PERMISSIONS } from "../features/accessControl/permissions/constants/accessControlPolicy"
const metadata=new Sequelize({dialect:'postgres',logging:false,models:databaseModels})
afterAll(()=>metadata.close())
test("the sole current schema contract has 58 models, 37 checks, 5 functions and 7 triggers",()=>{
    expect(databaseModels).toHaveLength(58)
    expect(new Set(metadata.modelManager.models.map(model=>model.tableName)).size).toBe(58)
    expect(schemaChecks).toHaveLength(37)
    // Recorrido guiado del producto (2026-12-03): columnas nulas en productos anteriores.
    expect(schemaChecks.map(check=>check.name)).toEqual(expect.arrayContaining(["products_supplyRoute_check","products_setupStatus_check","unprocessedRawMaterials_ingredientType_check"]))
    expect(metadata.model("Product").rawAttributes.setupStatus.allowNull).toBe(true)
    expect(metadata.model("Product").rawAttributes.supplyRoute.allowNull).toBe(true)
    expect(schemaFunctions).toHaveLength(5)
    expect(schemaTriggers).toHaveLength(7)
    for(const trigger of schemaTriggers) expect(schemaFunctions.some(fn=>fn.name===trigger.functionName)).toBe(true)
})

test("labor templates register their own GTQ catalog and history without changing PCS or quotation models", () => {
    for (const name of ["LaborTemplateLine", "LaborTemplate", "LaborTemplatePosition", "LaborTemplateRevision"]) expect(metadata.model(name)).toBeDefined()
    expect(metadata.model("LaborTemplate").rawAttributes.lineId.references).toMatchObject({ model: "laborTemplateLines", key: "id" })
    expect(metadata.model("LaborTemplatePosition").options.indexes).toEqual(expect.arrayContaining([expect.objectContaining({ unique: true, fields: ["templateId", "code"] })]))
    expect(metadata.model("LaborTemplateRevision").options.indexes).toEqual(expect.arrayContaining([expect.objectContaining({ unique: true, fields: ["templateId", "revision"] })]))
    expect(String(metadata.model("LaborTemplateRevision").rawAttributes.snapshot.type)).toBe("JSONB")
    expect(metadata.model("RawMaterialTransformationCost").rawAttributes).not.toHaveProperty("laborTemplateId")
    expect(metadata.model("RawMaterial").rawAttributes).not.toHaveProperty("laborTemplateId")
})

test("operation history uses PostgreSQL-safe index names and a nullable snapshot for existing transformations", () => {
    const quantity = metadata.model("RawMaterialTransformation").rawAttributes.quantitySnapshot
    expect(String(quantity.type)).toBe("JSONB")
    expect(quantity.allowNull).toBe(true)
    for (const name of ["TransformationConfiguration", "TransformationConfigurationRevision", "TransformationExchangeRate"]) expect(metadata.model(name)).toBeDefined()
    const snapshot = metadata.model("RawMaterialTransformation").rawAttributes.operationSnapshot
    expect(String(snapshot.type)).toBe("JSONB")
    expect(snapshot.allowNull).toBe(true)
    const indexes = metadata.model("TransformationConfigurationRevision").options.indexes ?? []
    expect(indexes).toEqual(expect.arrayContaining([expect.objectContaining({ unique: true, fields: ["configurationId", "revision"] })]))
    for (const index of indexes) expect(Buffer.byteLength(index.name!)).toBeLessThanOrEqual(63)
})

test("line throughput is one catalog row per source, template and stage", () => {
    const capacity = metadata.model("TransformationLineCapacity")
    expect(capacity.rawAttributes.unprocessedRawMaterialId.references).toMatchObject({ model: "unprocessedRawMaterials", key: "id" })
    expect(capacity.rawAttributes.templateId.references).toMatchObject({ model: "laborTemplates", key: "id" })
    const indexes = capacity.options.indexes ?? []
    expect(indexes).toEqual(expect.arrayContaining([expect.objectContaining({ unique: true, fields: ["unprocessedRawMaterialId", "templateId", "stage"] })]))
    for (const index of indexes) expect(Buffer.byteLength(index.name!)).toBeLessThanOrEqual(63)
    expect(schemaChecks.some(check => check.table === "transformationLineCapacities")).toBe(true)
})

test("retired prospect and landing image modules cannot recreate their tables or permissions", () => {
    expect(metadata.modelManager.models.map(model => model.tableName)).not.toContain("leads")
    expect(metadata.modelManager.models.map(model => model.tableName)).not.toContain("site_images")
    expect(PERMISSIONS).toHaveLength(92)
    // Hoja técnica de costos (2026-12-04): permiso propio para administración y gerencia.
    expect(PERMISSIONS.filter(permission => permission.name === "quotes:technicalSheet")).toHaveLength(1)
    expect(PERMISSIONS.filter(permission => permission.name === "laborTemplates:delete")).toHaveLength(1)
    expect(PERMISSIONS.some(permission => permission.name.startsWith("leads:"))).toBe(false)
    expect(PERMISSIONS.some(permission => permission.name === "siteContent:edit")).toBe(false)
    for (const name of ["Client", "Salesperson", "Quote", "CustomQuote", "QuoteOrderReview"]) expect(metadata.model(name)).toBeDefined()
})
test("current juice and USD models exclude retired economic fields",()=>{
    const attrs=(name:string)=>metadata.model(name).rawAttributes
    expect(attrs('Juice')).not.toHaveProperty('pricePerPound')
    expect(attrs('JuicePresentation')).not.toHaveProperty('marginPerCase')
    expect(attrs('Product')).toHaveProperty('isOrganic')
    expect(attrs('ProductVariant')).toHaveProperty('bagsPerBox.field','unitsPerBox')
})

test("volume pricing DECIMAL attributes serialize as nullable numbers without connecting", () => {
    const material = metadata.model("Packaging").build({ lowVolumeMaximumQuantity: "5000.00", mediumVolumeMaximumQuantity: "25000.00", mediumVolumeMinimumQuantity: null, mediumVolumeUnitCost: "0.123456789012", highVolumeMinimumQuantity: null, highVolumeUnitCost: null })
    expect(material.toJSON()).toMatchObject({ lowVolumeMaximumQuantity: 5000, mediumVolumeMaximumQuantity: 25000, mediumVolumeMinimumQuantity: null, mediumVolumeUnitCost: 0.123456789012, highVolumeMinimumQuantity: null, highVolumeUnitCost: null })
})

test("fourth-tier limits and twelve-decimal costs serialize numerically without connecting", () => {
    const material = metadata.model("Packaging").build({ highVolumeMaximumQuantity: "15000.00", fourthVolumeMaximumQuantity: "20000.00", fourthVolumeUnitCost: "0.123456789012" })
    expect(material.toJSON()).toMatchObject({ highVolumeMaximumQuantity: 15000, fourthVolumeMaximumQuantity: 20000, fourthVolumeUnitCost: 0.123456789012 })
    const empty = metadata.model("Packaging").build({ highVolumeMaximumQuantity: null, fourthVolumeMaximumQuantity: null, fourthVolumeUnitCost: null })
    expect(empty.toJSON()).toMatchObject({ highVolumeMaximumQuantity: null, fourthVolumeMaximumQuantity: null, fourthVolumeUnitCost: null })
})

test("retired option tables, juice administration tables and organic column are absent", () => {
    const tables = metadata.modelManager.models.map(model => model.tableName)
    for (const table of ["customQuoteRawMaterialOptions", "customQuoteIngredientOptions", "customQuotePresentationOptions", "customQuotePackagingOptions", "juiceCostConstants", "juiceClientConstantOverrides"]) expect(tables).not.toContain(table)
    expect(metadata.model("CustomQuote").rawAttributes).not.toHaveProperty("isOrganic")
})

test("processing cost history is additive, keeps JSONB before/after and restricts deletion of parents and authors", () => {
    const revision = metadata.model("ProcessingCostRevision")
    expect(revision.tableName).toBe("processingCostRevisions")
    expect(revision.rawAttributes.processingCostId.references).toMatchObject({ model: "processingCosts", key: "id" })
    expect(revision.rawAttributes.createdById.references).toMatchObject({ model: "users", key: "id" })
    expect(revision.rawAttributes.processingCostId.onDelete).toBe("RESTRICT")
    expect(revision.rawAttributes.createdById.onDelete).toBe("RESTRICT")
    expect(revision.rawAttributes.before.allowNull).toBe(true)
    expect(revision.rawAttributes.after.allowNull).toBe(false)
    expect(String(revision.rawAttributes.after.type)).toBe("JSONB")
    expect(revision.options.indexes).toEqual(expect.arrayContaining([expect.objectContaining({ unique: true, fields: ["processingCostId", "revision"] })]))
    for (const index of revision.options.indexes ?? []) expect(Buffer.byteLength(index.name!)).toBeLessThanOrEqual(63)
})

test("distribution adds an ENUM value, safe SKU default and nullable persisted subtotals", () => {
    expect((metadata.model("ProcessingCost").rawAttributes.calculationType.type as any).values).toEqual(["per_weight", "percentage", "per_pallet"])
    const term = metadata.model("ProductVariant").rawAttributes.defaultDeliveryTerm
    expect(term).toMatchObject({ allowNull: false, defaultValue: "exw" })
    for (const name of ["Quote", "CustomQuote"]) expect(metadata.model(name).rawAttributes.palletCostTotal).toMatchObject({ allowNull: true })
    expect(schemaChecks).toEqual(expect.arrayContaining([expect.objectContaining({ name: "processingCosts_perPalletValue_check" }), expect.objectContaining({ name: "productVariants_deliveryTerm_check" })]))
})
