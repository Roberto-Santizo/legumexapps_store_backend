"use strict"
const fs = require("node:fs/promises")
const { argumentsOf, assertDestination } = require("./activate-transformation-operations.cjs")

// Operación aditiva explícita, limitada a una columna. Nunca ejecuta sync ni modifica registros.
async function provisionQuantity(db, mode, expectedDatabase) {
    if (!["inspect", "apply"].includes(mode)) throw Error("Explicit inspection or application mode required")
    return db.transaction(async transaction => {
        if (mode === "inspect") await db.query("SET TRANSACTION READ ONLY", { transaction })
        await db.query("SET LOCAL lock_timeout='5000ms'", { transaction })
        await db.query("SET LOCAL statement_timeout='60000ms'", { transaction })
        const [rows] = await db.query("SELECT current_database() AS database", { transaction })
        if (rows[0]?.database !== expectedDatabase) throw Error("Live database identity mismatch")
        if (mode === "apply") await db.query("SELECT pg_advisory_xact_lock(174227,1)", { transaction })
        const qi = db.getQueryInterface()
        const columns = await qi.describeTable("rawMaterialTransformations", { transaction })
        if (!columns.operationSnapshot) throw Error("Existing transformation operation schema required")
        const check = column => {
            if (column && (String(column.type).toUpperCase() !== "JSONB" || column.allowNull !== true || column.defaultValue != null)) {
                throw Error("Existing quantity column is incompatible")
            }
        }
        check(columns.quantitySnapshot)
        if (mode === "inspect") return { mode, database: expectedDatabase, needsQuantityColumn: !columns.quantitySnapshot }
        if (!columns.quantitySnapshot) {
            await qi.addColumn("rawMaterialTransformations", "quantitySnapshot", db.model("RawMaterialTransformation").rawAttributes.quantitySnapshot, { transaction })
        }
        const installed = (await qi.describeTable("rawMaterialTransformations", { transaction })).quantitySnapshot
        if (!installed) throw Error("Quantity column was not installed")
        check(installed)
        return { mode, database: expectedDatabase, applied: true, addedQuantityColumn: !columns.quantitySnapshot }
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
    const target = parseDatabaseConnection(environment.DATABASE_URL, environment.NODE_ENV || "production", environment.DATABASE_CA_CERT)
    const { Sequelize } = require("sequelize-typescript")
    const db = new Sequelize(target.database, target.username, target.password, {
        dialect: "postgres", host: target.host, port: target.port, logging: false, models: databaseModels,
        dialectOptions: { ssl: target.ssl, options: "-c search_path=public", connectionTimeoutMillis: 10000 },
    })
    try {
        console.log(JSON.stringify({ host: destination.host, ...await provisionQuantity(db, options["--mode"], destination.database) }, null, 2))
    } finally { await db.close() }
}
module.exports = { provisionQuantity }
if (require.main === module) main(process.argv.slice(2)).catch(() => {
    console.error("Quantity activation failed; no transaction was committed. Check explicit destination, verified TLS, build and column compatibility. Connection details are suppressed.")
    process.exitCode = 1
})
