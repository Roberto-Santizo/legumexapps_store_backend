const { test } = require("node:test")
const assert = require("node:assert/strict")
const { provisionQuantity } = require("./activate-transformation-quantity.cjs")

function fixture(quantitySnapshot) {
    const columns = { operationSnapshot: { type: "JSONB", allowNull: true } }
    if (quantitySnapshot) columns.quantitySnapshot = quantitySnapshot
    const commands = [], writes = []
    const db = {
        transaction: async run => run({ id: "tx" }),
        query: async sql => { commands.push(sql); return [[{ database: "synthetic" }]] },
        model: () => ({ rawAttributes: { quantitySnapshot: { type: "JSONB", allowNull: true } } }),
        getQueryInterface: () => ({
            describeTable: async () => ({ ...columns }),
            addColumn: async (table, name, attributes, options) => { writes.push({ table, name, attributes, options }); columns[name] = attributes },
        }),
    }
    return { db, commands, writes }
}
test("quantity inspection is read-only and does not invent values for existing records", async () => {
    const f = fixture()
    assert.deepEqual(await provisionQuantity(f.db, "inspect", "synthetic"), { mode: "inspect", database: "synthetic", needsQuantityColumn: true })
    assert.equal(f.commands[0], "SET TRANSACTION READ ONLY")
    assert.equal(f.writes.length, 0)
})
test("quantity activation adds only the nullable JSONB column and is repeatable", async () => {
    const f = fixture()
    assert.equal((await provisionQuantity(f.db, "apply", "synthetic")).addedQuantityColumn, true)
    assert.equal((await provisionQuantity(f.db, "apply", "synthetic")).addedQuantityColumn, false)
    assert.deepEqual(f.writes, [{ table: "rawMaterialTransformations", name: "quantitySnapshot", attributes: { type: "JSONB", allowNull: true }, options: { transaction: { id: "tx" } } }])
    assert.equal(f.commands.some(sql => /UPDATE|DELETE|DROP|TRUNCATE|INSERT/i.test(sql)), false)
})
test("wrong database, implicit mode and incompatible existing columns fail before writes", async () => {
    const f = fixture()
    await assert.rejects(provisionQuantity(f.db, "apply", "other"), /identity mismatch/)
    await assert.rejects(provisionQuantity(f.db, "automatic", "synthetic"), /Explicit/)
    for (const attributes of [{ type: "TEXT", allowNull: true }, { type: "JSONB", allowNull: false }, { type: "JSONB", allowNull: true, defaultValue: "{}" }]) {
        const bad = fixture(attributes)
        await assert.rejects(provisionQuantity(bad.db, "apply", "synthetic"), /incompatible/)
        assert.equal(bad.writes.length, 0)
    }
    assert.equal(f.writes.length, 0)
})
