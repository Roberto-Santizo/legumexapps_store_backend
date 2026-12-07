const { test } = require("node:test")
const assert = require("node:assert/strict")
const { argumentsOf, assertDestination, provision, failureMessage } = require("./activate-transformation-operations.cjs")

test("activation requires an explicit mode and exact destination before constructing a connection", () => {
    assert.throws(() => argumentsOf([]))
    const options = argumentsOf(["--mode", "inspect", "--env-file", "synthetic.env", "--expected-host", "test.invalid", "--expected-database", "synthetic"])
    assert.deepEqual(assertDestination("postgres://test:secret@test.invalid:5432/synthetic", options), { host: "test.invalid", database: "synthetic" })
    assert.throws(() => assertDestination("postgres://test:secret@other.invalid:5432/synthetic", options))
    assert.throws(() => assertDestination("postgres://test:secret@test.invalid:5432/other", options))
    assert.throws(() => argumentsOf(["--mode", "automatic"]))
})
function fixture() {
    const commands = [], created = [], addedColumns = [], grants = [], permissionWrites = []
    const tableNames = ["users", "roles", "permissions", "role_permissions", "rawMaterialTransformations", "laborTemplates", "laborTemplateRevisions"]
    const models = Object.fromEntries(["TransformationConfiguration", "TransformationConfigurationRevision", "TransformationExchangeRate"].map(name => [name, {
        getTableName: () => name, sync: async values => created.push({ name, values }),
    }]))
    Object.assign(models, { RawMaterialTransformation: { rawAttributes: { operationSnapshot: { type: "JSONB", allowNull: true } } },
        Permission: { findAll: async ({ where }) => where.isActive ? ["view", "create", "edit"].map((suffix, index) => ({ id: index + 1, name: `transformationSettings:${suffix}` })) : [], bulkCreate: async values => permissionWrites.push(values) },
        Role: { findOne: async () => ({ id: 7 }) }, RolePermission: { bulkCreate: async values => grants.push(values) } })
    const db = { transaction: async operation => operation({ id: "tx" }), model: name => models[name],
        getQueryInterface: () => ({ describeTable: async () => ({}), addColumn: async (...args) => addedColumns.push(args) }),
        query: async sql => {
            commands.push(sql)
            if (sql.includes("current_database")) return [[{ database: "synthetic" }]]
            if (sql.includes("pg_tables")) return [tableNames.map(tablename => ({ tablename }))]
            return [[]]
        } }
    return { db, commands, created, addedColumns, grants, permissionWrites }
}
const checks = [{ table: "transformationConfigurations", name: "operation_check", expression: '"revision">0' }]
test("inspection is read-only and reports missing objects without altering tables or grants", async () => {
    const f = fixture()
    const result = await provision(f.db, "inspect", "synthetic", checks, async () => { throw Error("must not verify a write") })
    assert.equal(f.commands[0], "SET TRANSACTION READ ONLY")
    assert.equal(result.missingTables.length, 3)
    assert.equal(result.needsSnapshotColumn, true)
    assert.equal(f.created.length + f.addedColumns.length + f.grants.length + f.permissionWrites.length, 0)
})
test("apply adds only operation tables, nullable snapshot column, declared checks and three admin grants", async () => {
    const f = fixture()
    let verified = false
    const result = await provision(f.db, "apply", "synthetic", checks, async () => { verified = true })
    assert.equal(result.applied, true)
    assert.equal(verified, true)
    assert.equal(f.created.length, 3)
    assert.ok(f.created.every(row => row.values.alter === false && row.values.force === false))
    assert.equal(f.addedColumns[0][1], "operationSnapshot")
    assert.deepEqual(f.grants[0], [{ role_id: 7, permission_id: 1 }, { role_id: 7, permission_id: 2 }, { role_id: 7, permission_id: 3 }])
    assert.equal(f.commands.some(sql => /DROP|DELETE|TRUNCATE/i.test(sql)), false)
})
test("live destination mismatch and schema verification failure prevent successful completion", async () => {
    const f = fixture()
    await assert.rejects(provision(f.db, "apply", "other", checks, async () => {}), /identity mismatch/)
    assert.equal(f.created.length, 0)
    await assert.rejects(provision(f.db, "apply", "synthetic", checks, async () => { throw Error("schema mismatch") }), /schema mismatch/)
})
test("failure messages identify schema contracts without exposing connection strings or database values", () => {
    assert.match(failureMessage({ name: "SchemaCompatibilityError", issue: "index definition mismatch operation_history" }), /index definition mismatch operation_history/)
    assert.equal(failureMessage({ message: "postgres://user:secret@example.invalid/app", original: { code: "23505", detail: "private value" } }).includes("secret"), false)
    assert.equal(failureMessage({ message: "private value" }).includes("private value"), false)
})
