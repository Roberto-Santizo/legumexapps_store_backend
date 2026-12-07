const { test } = require("node:test")
const assert = require("node:assert/strict")
const { provisionRevisions, REVISION_CHECKS } = require("./activate-transformation-revisions.cjs")

const checks = [
    { table: "rawMaterialTransformations", name: "rawMaterialTransformations_revision_check", expression: '"revision">=0' },
    { table: "rawMaterialTransformationRevisions", name: "rawMaterialTransformationRevisions_values_check", expression: '"revision">0' },
    { table: "unprocessedRawMaterials", name: "unprocessedRawMaterials_yieldPercentage_check", expression: '"yieldPercentage" IS NULL' },
    { table: "transformationLineCapacities", name: "transformationLineCapacities_values_check", expression: '"capacityLbPerHour">0' },
    { table: "rawMaterialTransformations", name: "rawMaterialTransformations_values_check", expression: "unrelated" },
]
function fixture({ revisionColumn, sourceYieldColumn, tableExists = false, capacityTableExists = tableExists, installed = [], definitions = {} } = {}) {
    const columns = { operationSnapshot: { type: "JSONB" }, quantitySnapshot: { type: "JSONB" } }
    const sourceColumns = { code: { type: "VARCHAR(60)" }, costPerPound: { type: "DECIMAL(24,12)" } }
    if (revisionColumn) columns.revision = revisionColumn
    if (sourceYieldColumn) sourceColumns.yieldPercentage = sourceYieldColumn
    const tables = ["users", "rawMaterialTransformations", "unprocessedRawMaterials", "laborTemplates", ...(tableExists ? ["rawMaterialTransformationRevisions"] : []),
        ...(capacityTableExists ? ["transformationLineCapacities"] : [])]
    const commands = [], writes = []
    const db = {
        transaction: async run => run({ id: "tx" }),
        query: async sql => {
            commands.push(sql)
            if (/current_database/.test(sql)) return [[{ database: "synthetic" }]]
            if (/pg_tables/.test(sql)) return [tables.map(tablename => ({ tablename }))]
            if (/pg_constraint/.test(sql)) return [installed.map(conname => ({ conname, definition: definitions[conname] ?? "CHECK (line_capacity)" }))]
            return [[]]
        },
        model: name => name === "RawMaterialTransformation"
            ? { rawAttributes: { revision: { type: "INTEGER", allowNull: false, defaultValue: 0 } } }
            : name === "UnprocessedRawMaterial" ? { rawAttributes: { yieldPercentage: { type: "DECIMAL(7,4)", allowNull: true } } }
            : name === "TransformationLineCapacity"
                ? { getTableName: () => "transformationLineCapacities", sync: async options => { writes.push({ sync: options, table: "transformationLineCapacities" }); tables.push("transformationLineCapacities") } }
                : { getTableName: () => "rawMaterialTransformationRevisions", sync: async options => { writes.push({ sync: options }); tables.push("rawMaterialTransformationRevisions") } },
        getQueryInterface: () => ({
            describeTable: async table => table === "unprocessedRawMaterials" ? { ...sourceColumns } : { ...columns },
            addColumn: async (table, name, attributes) => {
                writes.push({ table, name, attributes })
                if (table === "unprocessedRawMaterials") sourceColumns[name] = { type: "DECIMAL(7,4)", allowNull: true }
                else columns[name] = { type: "INTEGER", allowNull: false, defaultValue: "0" }
            },
        }),
    }
    return { db, commands, writes }
}
const verify = async () => {}

test("inspection is read-only and reports exactly the additive pieces that are missing", async () => {
    const f = fixture()
    assert.deepEqual(await provisionRevisions(f.db, "inspect", "synthetic", checks, verify),
        { mode: "inspect", database: "synthetic", needsRevisionTable: true, needsRevisionColumn: true, needsSourceYieldColumn: true, needsLineCapacityTable: true, missingChecks: REVISION_CHECKS, outdatedChecks: [] })
    assert.equal(f.commands[0], "SET TRANSACTION READ ONLY")
    assert.equal(f.writes.length, 0)
})

test("activation adds the revision column with default 0, the nullable source yield, the history table and only its three checks; it never rewrites data", async () => {
    const f = fixture()
    const result = await provisionRevisions(f.db, "apply", "synthetic", checks, verify)
    assert.equal(result.applied, true)
    assert.deepEqual(f.writes[0], { table: "rawMaterialTransformations", name: "revision", attributes: { type: "INTEGER", allowNull: false, defaultValue: 0 } })
    assert.deepEqual(f.writes[1], { table: "unprocessedRawMaterials", name: "yieldPercentage", attributes: { type: "DECIMAL(7,4)", allowNull: true } })
    assert.deepEqual(f.writes[2], { sync: { force: false, alter: false, transaction: { id: "tx" } } })
    assert.deepEqual(f.writes[3], { sync: { force: false, alter: false, transaction: { id: "tx" } }, table: "transformationLineCapacities" })
    const constraints = f.commands.filter(sql => /ADD CONSTRAINT/.test(sql))
    assert.deepEqual(constraints.map(sql => sql.match(/CONSTRAINT "([^"]+)"/)[1]), REVISION_CHECKS)
    assert.equal(f.commands.some(sql => /\b(UPDATE|DELETE|DROP|TRUNCATE|INSERT)\b/i.test(sql)), false)
})

test("repeating it on an activated database changes nothing", async () => {
    const f = fixture({ revisionColumn: { type: "INTEGER", allowNull: false, defaultValue: "0" }, sourceYieldColumn: { type: "DECIMAL(7,4)", allowNull: true }, tableExists: true, installed: REVISION_CHECKS })
    const result = await provisionRevisions(f.db, "apply", "synthetic", checks, verify)
    assert.deepEqual([result.needsRevisionTable, result.needsRevisionColumn, result.needsSourceYieldColumn, result.needsLineCapacityTable, result.missingChecks, result.outdatedChecks], [false, false, false, false, [], []])
    assert.equal(f.writes.length, 0)
})

test("a revision check from a previous version (without line_capacity) is replaced, not left behind", async () => {
    const f = fixture({ revisionColumn: { type: "INTEGER", allowNull: false, defaultValue: "0" }, sourceYieldColumn: { type: "DECIMAL(7,4)", allowNull: true }, tableExists: true, installed: REVISION_CHECKS,
        definitions: { rawMaterialTransformationRevisions_values_check: "CHECK (trigger IN ('create','configuration'))" } })
    const result = await provisionRevisions(f.db, "apply", "synthetic", checks, verify)
    assert.deepEqual(result.outdatedChecks, ["rawMaterialTransformationRevisions_values_check"])
    const ddl = f.commands.filter(sql => /CONSTRAINT/.test(sql) && /ALTER TABLE/.test(sql))
    assert.deepEqual(ddl, ['ALTER TABLE public."rawMaterialTransformationRevisions" DROP CONSTRAINT "rawMaterialTransformationRevisions_values_check"',
        'ALTER TABLE public."rawMaterialTransformationRevisions" ADD CONSTRAINT "rawMaterialTransformationRevisions_values_check" CHECK ("revision">0)'])
})

test("wrong database, implicit mode and an incompatible existing column fail before any write", async () => {
    const f = fixture()
    await assert.rejects(provisionRevisions(f.db, "apply", "other", checks, verify), /identity mismatch/)
    await assert.rejects(provisionRevisions(f.db, "automatic", "synthetic", checks, verify), /Explicit/)
    for (const revisionColumn of [{ type: "TEXT", allowNull: false, defaultValue: "0" }, { type: "INTEGER", allowNull: true, defaultValue: "0" }, { type: "INTEGER", allowNull: false, defaultValue: null }]) {
        const bad = fixture({ revisionColumn })
        await assert.rejects(provisionRevisions(bad.db, "apply", "synthetic", checks, verify), /incompatible/)
        assert.equal(bad.writes.length, 0)
    }
    for (const sourceYieldColumn of [{ type: "TEXT", allowNull: true }, { type: "DECIMAL(7,4)", allowNull: false }]) {
        const bad = fixture({ sourceYieldColumn })
        await assert.rejects(provisionRevisions(bad.db, "apply", "synthetic", checks, verify), /incompatible/)
        assert.equal(bad.writes.length, 0)
    }
    assert.equal(f.writes.length, 0)
})
