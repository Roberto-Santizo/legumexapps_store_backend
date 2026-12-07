"use strict"
const fs = require("node:fs/promises")

const tableModels = ["TransformationConfiguration", "TransformationConfigurationRevision", "TransformationExchangeRate"]
const permissionNames = ["transformationSettings:view", "transformationSettings:create", "transformationSettings:edit"]
function argumentsOf(args) {
    const options = {}
    for (let index = 0; index < args.length; index += 2) {
        const key = args[index]
        if (!["--mode", "--env-file", "--expected-host", "--expected-database"].includes(key) || !args[index + 1] || options[key]) throw Error("Explicit mode, environment file, host and database required")
        options[key] = args[index + 1]
    }
    if (!["inspect", "apply"].includes(options["--mode"]) || !options["--env-file"] || !options["--expected-host"] || !options["--expected-database"]) throw Error("Explicit mode, environment file, host and database required")
    return options
}
function assertDestination(urlText, options) {
    const url = new URL(urlText)
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
    const database = decodeURIComponent(url.pathname.slice(1))
    if (host !== options["--expected-host"] || database !== options["--expected-database"]) throw Error("Selected destination does not match the explicitly authorized host and database")
    return { host, database }
}

async function provision(db, mode, expectedDatabase, checks, verify) {
    if (!["inspect", "apply"].includes(mode)) throw Error("Explicit inspection or application mode required")
    return db.transaction(async transaction => {
        if (mode === "inspect") await db.query("SET TRANSACTION READ ONLY", { transaction })
        await db.query("SET LOCAL lock_timeout='5000ms'", { transaction })
        await db.query("SET LOCAL statement_timeout='60000ms'", { transaction })
        const [identities] = await db.query("SELECT current_database() AS database", { transaction })
        if (identities[0]?.database !== expectedDatabase) throw Error("Live database identity mismatch")
        if (mode === "apply") await db.query("SELECT pg_advisory_xact_lock(174227,1)", { transaction })
        const [tables] = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'", { transaction })
        const existing = new Set(tables.map(row => row.tablename))
        for (const table of ["users", "roles", "permissions", "role_permissions", "rawMaterialTransformations", "laborTemplates", "laborTemplateRevisions"]) {
            if (!existing.has(table)) throw Error("Existing transformation, labor and authentication schema required")
        }
        const queryInterface = db.getQueryInterface()
        const columns = await queryInterface.describeTable("rawMaterialTransformations", { transaction })
        const required = tableModels.map(name => db.model(name))
        const [currentChecks] = await db.query("SELECT conname FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='c'", { transaction })
        const installedChecks = new Set(currentChecks.map(row => row.conname))
        const Permission = db.model("Permission"), Role = db.model("Role"), RolePermission = db.model("RolePermission")
        const permissions = await Permission.findAll({ where: { name: permissionNames }, transaction })
        const role = await Role.findOne({ where: { name: "Administrador", isActive: true }, transaction })
        const status = { mode, database: expectedDatabase,
            missingTables: required.filter(model => !existing.has(String(model.getTableName()))).map(model => String(model.getTableName())),
            needsSnapshotColumn: !columns.operationSnapshot,
            missingChecks: checks.filter(check => !installedChecks.has(check.name)).map(check => check.name),
            missingPermissions: permissionNames.filter(name => !permissions.some(permission => permission.name === name)),
            administratorAvailable: !!role }
        if (mode === "inspect") return status
        if (!role) throw Error("An existing active administrator role is required")
        for (const model of required) if (!existing.has(String(model.getTableName()))) await model.sync({ force: false, alter: false, transaction })
        if (!columns.operationSnapshot) await queryInterface.addColumn("rawMaterialTransformations", "operationSnapshot", db.model("RawMaterialTransformation").rawAttributes.operationSnapshot, { transaction })
        for (const check of checks) if (!installedChecks.has(check.name)) {
            await db.query(`ALTER TABLE public."${check.table}" ADD CONSTRAINT "${check.name}" CHECK (${check.expression})`, { transaction })
        }
        await Permission.bulkCreate(permissionNames.map(name => ({ name, isActive: true })), { ignoreDuplicates: true, transaction })
        const activePermissions = await Permission.findAll({ where: { name: permissionNames, isActive: true }, transaction })
        if (activePermissions.length !== permissionNames.length) throw Error("An existing inactive operation permission requires review")
        await RolePermission.bulkCreate(activePermissions.map(permission => ({ role_id: role.id, permission_id: permission.id })), { ignoreDuplicates: true, transaction })
        await verify({ query: async sql => ({ rows: (await db.query(sql, { transaction }))[0] }) }, db)
        return { ...status, applied: true }
    })
}
async function main(args) {
    const options = argumentsOf(args)
    const environment = require("dotenv").parse(await fs.readFile(options["--env-file"]))
    const destination = assertDestination(environment.DATABASE_URL, options)
    await require("./build-integrity.cjs").run("verify")
    require("reflect-metadata")
    const { parseDatabaseConnection } = require("../dist/config/databaseConnection")
    const { databaseModels } = require("../dist/database/models")
    const { rawMaterialTransformationChecks } = require("../dist/features/rawMaterialTransformation/models/rawMaterialTransformation.dbExtras")
    const { assertSchemaReady } = require("../dist/database/schemaReadiness")
    const target = parseDatabaseConnection(environment.DATABASE_URL, environment.NODE_ENV || "production", environment.DATABASE_CA_CERT)
    const { Sequelize } = require("sequelize-typescript")
    const db = new Sequelize(target.database, target.username, target.password, { dialect: "postgres", host: target.host, port: target.port, logging: false, models: databaseModels,
        dialectOptions: { ssl: target.ssl, options: "-c search_path=public", connectionTimeoutMillis: 10000 } })
    try {
        const checks = rawMaterialTransformationChecks.filter(check => ["transformationConfigurations", "transformationExchangeRates"].includes(check.table))
        console.log(JSON.stringify({ host: destination.host, ...await provision(db, options["--mode"], destination.database, checks, assertSchemaReady) }, null, 2))
    } finally { await db.close() }
}
function failureMessage(error) {
    const issue = error?.name === "SchemaCompatibilityError" && typeof error.issue === "string" && /^[\w .,:()\-]+$/.test(error.issue) ? ` Schema check: ${error.issue}.` : ""
    const code = /^[0-9A-Z]{5}$/.test(error?.original?.code ?? "") ? ` PostgreSQL code: ${error.original.code}.` : ""
    return `Activation failed; no transaction was committed.${issue}${code} Check the explicit destination, verified TLS, current build, permissions and schema compatibility. Connection details are suppressed.`
}
module.exports = { argumentsOf, assertDestination, provision, failureMessage }
if (require.main === module) main(process.argv.slice(2)).catch(error => {
    console.error(failureMessage(error))
    process.exitCode = 1
})
