import { Op } from "sequelize"
import type { ModelStatic, Model } from "sequelize"
import { jsonReferencesCatalog, permanentlyDeleteCatalog } from "./permanentCatalogDelete"

const record = (values: Record<string, unknown>) => ({ get: (key: string) => values[key] })
function fixture() {
    const transaction = { LOCK: { UPDATE: "UPDATE" } }
    let staged: string[] = [], committed: string[] = []
    const sequelize = { models: {} as Record<string, unknown>, query: jest.fn(), transaction: jest.fn(async work => {
        try { await work(transaction); committed = [...staged] } catch (error) { staged = []; throw error }
    }) }
    function table(name: string, attrs: Record<string, unknown>) {
        const model = { sequelize, getTableName: () => name, getAttributes: () => attrs, findByPk: jest.fn(), findAll: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0),
            destroy: jest.fn(async () => { staged.push(name) }) }
        sequelize.models[name] = model
        return model
    }
    const product = table("products", { id: {} })
    const variant = table("variants", { id: {}, productId: { references: { model: "products" } } })
    const materials = table("materials", { id: {}, variantId: { references: { model: { tableName: "variants", schema: "public" } } } })
    const quotes = table("quotes", { id: {}, variantId: { references: { model: "variants" } }, snapshot: { type: { key: "JSONB" } } })
    product.findByPk.mockResolvedValue(record({ id: 1, isActive: false }))
    variant.findAll.mockResolvedValue([record({ id: 2, skuCode: "OLD-SKU" })])
    materials.findAll.mockResolvedValue([record({ id: 3 })])
    const model = (value: unknown) => value as ModelStatic<Model>
    const input = { model: model(product), id: 1, resource: "Product", owned: [{ model: model(variant), foreignKey: "productId", children: [{ model: model(materials), foreignKey: "variantId" }] }],
        references: [{ model: model(product), idKeys: ["productId"], objectKeys: ["product"] }, { model: model(variant), idKeys: ["productVariantId"], objectKeys: ["variant"], codeAttribute: "skuCode", codeKeys: ["skuCode"] }] }
    return { input, product, variant, materials, quotes, sequelize, transaction, committed: () => committed, staged: () => staged }
}
test("only inactive roots are eligible; missing roots return 404", async () => {
    const f = fixture()
    f.product.findByPk.mockResolvedValueOnce(null).mockResolvedValueOnce(record({ id: 1, isActive: true }))
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toMatchObject({ statusCode: 404 })
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toMatchObject({ statusCode: 409, key: "errors.permanent_delete_requires_inactive" })
    expect(f.product.destroy).not.toHaveBeenCalled()
})
test("deletes only the ownership tree in reverse order, in one transaction, after locking all potential writers", async () => {
    const f = fixture()
    await permanentlyDeleteCatalog(f.input)
    expect(f.committed()).toEqual(["materials", "variants", "products"])
    expect(f.sequelize.transaction).toHaveBeenCalledTimes(1)
    expect(f.sequelize.query).toHaveBeenCalledWith('LOCK TABLE "public"."materials", "public"."products", "public"."quotes", "public"."variants" IN SHARE ROW EXCLUSIVE MODE', { transaction: f.transaction })
    expect(f.quotes.count).toHaveBeenCalledWith({ where: { variantId: { [Op.in]: [2] } }, transaction: f.transaction })
    expect(f.materials.count).toHaveBeenCalledWith({ where: { variantId: { [Op.in]: [2] }, id: { [Op.notIn]: [3] } }, transaction: f.transaction })
    expect(f.product.destroy).toHaveBeenCalledWith({ where: { id: { [Op.in]: [1] } }, transaction: f.transaction })
})
test("every external FK reference blocks deletion, including inactive rows and SET NULL links", async () => {
    const f = fixture()
    f.quotes.count.mockResolvedValue(1)
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toMatchObject({ statusCode: 409, key: "errors.permanent_delete_in_use" })
    expect(f.product.destroy).not.toHaveBeenCalled()
    expect(f.quotes.count.mock.calls[0][0]).not.toHaveProperty("where.isActive")
})
test.each([{ productVariantId: 2 }, { variant: { id: "2" } }, { nested: [{ skuCode: " old-sku " }] }, { product: { id: 1 } }])("historical JSON blocks deletion even without an FK: %j", async snapshot => {
    const f = fixture()
    f.quotes.findAll.mockResolvedValue([record({ id: 100, snapshot })])
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toMatchObject({ key: "errors.permanent_delete_in_use" })
    expect(f.product.destroy).not.toHaveBeenCalled()
})
test("JSON pagination checks later pages and does not treat unrelated IDs as references", async () => {
    const f = fixture()
    f.quotes.findAll.mockResolvedValueOnce(Array.from({ length: 250 }, (_, index) => record({ id: index + 1, snapshot: { unrelated: { id: 2 } } })))
        .mockResolvedValueOnce([record({ id: 300, snapshot: { productVariantId: 2 } })])
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toMatchObject({ key: "errors.permanent_delete_in_use" })
    expect(f.quotes.findAll.mock.calls[1][0]).toMatchObject({ offset: 250, limit: 250, transaction: f.transaction })
})
test("a failure after deleting child rows rejects and rolls the entire transaction back", async () => {
    const f = fixture()
    f.product.destroy.mockRejectedValueOnce(new Error("final failure") as never)
    await expect(permanentlyDeleteCatalog(f.input)).rejects.toThrow("final failure")
    expect(f.materials.destroy).toHaveBeenCalled()
    expect(f.committed()).toEqual([]); expect(f.staged()).toEqual([])
})
test("historical template codes, string IDs and unrelated values are distinguished", () => {
    const references = [{ ids: ["9"], idKeys: ["templateId"], objectKeys: ["template"], codes: ["old-code"], codeKeys: ["templateCode"] }]
    for (const value of [{ stages: [{ templateCode: "OLD-CODE" }] }, { templateId: "9" }, { template: { id: 9 } }]) expect(jsonReferencesCatalog(value, references)).toBe(true)
    for (const value of [null, { id: 9 }, { categoryId: 9 }, { templateId: 8 }, { templateCode: "OTHER" }]) expect(jsonReferencesCatalog(value, references)).toBe(false)
})

test("real ORM metadata exposes inactive references and SET NULL links without opening a database connection", async () => {
    const { Sequelize } = await import("sequelize-typescript")
    const { databaseModels } = await import("../../database/models")
    const database = new Sequelize({ dialect: "postgres", database: "unused", username: "unused", password: "unused", models: databaseModels, logging: false })
    const authenticate = jest.spyOn(database, "authenticate").mockRejectedValue(new Error("Connections forbidden"))
    try {
        for (const model of Object.values(database.models)) {
            for (const options of Object.values(model.getAttributes())) if (["JSON", "JSONB"].includes(String((options.type as { key?: string }).key))) expect(model.primaryKeyAttributes).toEqual(["id"])
        }
        const quotes = database.models.Quote.getAttributes()
        const custom = database.models.CustomQuote.getAttributes()
        expect(quotes.productVariantId.references).toMatchObject({ model: "productVariants" })
        expect(custom.sourceProductVariantId.references).toMatchObject({ model: "productVariants" })
        expect(custom.sourceProductVariantId.onDelete).toBe("SET NULL")
        const templates = database.models.TransformationConfiguration.getAttributes()
        expect((templates.stages.type as { key?: string }).key).toBe("JSONB")
        expect(authenticate).not.toHaveBeenCalled()
    } finally { authenticate.mockRestore(); await database.close() }
})
