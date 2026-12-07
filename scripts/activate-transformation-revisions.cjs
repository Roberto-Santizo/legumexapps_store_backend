"use strict"
const fs = require("node:fs/promises")
const { argumentsOf, assertDestination, failureMessage } = require("./activate-transformation-operations.cjs")

// Operación aditiva explícita para el historial de costos de transformaciones:
//   - tabla rawMaterialTransformationRevisions (desde el modelo, con su índice único);
//   - columna rawMaterialTransformations.revision INTEGER NOT NULL DEFAULT 0 (registros existentes = 0,
//     "anterior al historial"; no se inventa ninguna revisión pasada);
//   - columna unprocessedRawMaterials.yieldPercentage DECIMAL(7,4) NULL (recuperación de la fruta; los
//     orígenes existentes quedan sin dato hasta que se capture en su pantalla, no se inventa ninguno);
//   - tabla transformationLineCapacities (rendimientos por línea, desde el modelo, con su índice único);
//   - sus CHECK; el de revisiones se reemplaza si es de una versión anterior sin el motivo 'line_capacity'.
// Nunca ejecuta sync general, ni borra o modifica registros. "inspect" es de solo lectura.
const REVISION_CHECKS = ["rawMaterialTransformations_revision_check", "rawMaterialTransformationRevisions_values_check", "unprocessedRawMaterials_yieldPercentage_check", "transformationLineCapacities_values_check"]
// CHECK cuya versión instalada puede ser anterior: nombre -> texto que debe contener su definición.
const CURRENT_CHECK_MARKERS = { rawMaterialTransformationRevisions_values_check: "line_capacity" }

async function provisionRevisions(db, mode, expectedDatabase, checks, verify) {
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
        for (const table of ["users", "rawMaterialTransformations", "unprocessedRawMaterials", "laborTemplates"]) if (!existing.has(table)) throw Error("Existing transformation and user schema required")
        const queryInterface = db.getQueryInterface()
        const columns = await queryInterface.describeTable("rawMaterialTransformations", { transaction })
        if (!columns.operationSnapshot || !columns.quantitySnapshot) throw Error("Existing operation and quantity schema required")
        const column = columns.revision
        if (column && (!/^INT/i.test(String(column.type)) || column.allowNull !== false || String(column.defaultValue) !== "0")) throw Error("Existing revision column is incompatible")
        const sourceYield = (await queryInterface.describeTable("unprocessedRawMaterials", { transaction })).yieldPercentage
        if (sourceYield && (!/^(DECIMAL|NUMERIC)/i.test(String(sourceYield.type)) || sourceYield.allowNull !== true)) throw Error("Existing source yield column is incompatible")
        const [currentChecks] = await db.query("SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='c'", { transaction })
        const installedChecks = new Set(currentChecks.map(row => row.conname))
        const outdatedChecks = currentChecks.filter(row => CURRENT_CHECK_MARKERS[row.conname] && !String(row.definition ?? "").includes(CURRENT_CHECK_MARKERS[row.conname])).map(row => row.conname)
        const Revision = db.model("RawMaterialTransformationRevision")
        const LineCapacity = db.model("TransformationLineCapacity")
        const selected = checks.filter(check => REVISION_CHECKS.includes(check.name))
        if (selected.length !== REVISION_CHECKS.length) throw Error("Revision checks missing from the build")
        const status = { mode, database: expectedDatabase,
            needsRevisionTable: !existing.has(String(Revision.getTableName())),
            needsRevisionColumn: !column,
            needsSourceYieldColumn: !sourceYield,
            needsLineCapacityTable: !existing.has(String(LineCapacity.getTableName())),
            missingChecks: selected.filter(check => !installedChecks.has(check.name)).map(check => check.name),
            outdatedChecks }
        if (mode === "inspect") return status
        if (!column) await queryInterface.addColumn("rawMaterialTransformations", "revision", db.model("RawMaterialTransformation").rawAttributes.revision, { transaction })
        if (!sourceYield) await queryInterface.addColumn("unprocessedRawMaterials", "yieldPercentage", db.model("UnprocessedRawMaterial").rawAttributes.yieldPercentage, { transaction })
        if (status.needsRevisionTable) await Revision.sync({ force: false, alter: false, transaction })
        if (status.needsLineCapacityTable) await LineCapacity.sync({ force: false, alter: false, transaction })
        for (const check of selected) if (outdatedChecks.includes(check.name)) {
            await db.query(`ALTER TABLE public."${check.table}" DROP CONSTRAINT "${check.name}"`, { transaction })
            installedChecks.delete(check.name)
        }
        for (const check of selected) if (!installedChecks.has(check.name)) {
            await db.query(`ALTER TABLE public."${check.table}" ADD CONSTRAINT "${check.name}" CHECK (${check.expression})`, { transaction })
        }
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
        console.log(JSON.stringify({ host: destination.host, ...await provisionRevisions(db, options["--mode"], destination.database, rawMaterialTransformationChecks, assertSchemaReady) }, null, 2))
    } finally { await db.close() }
}
module.exports = { provisionRevisions, REVISION_CHECKS }
if (require.main === module) main(process.argv.slice(2)).catch(error => {
    console.error(failureMessage(error))
    process.exitCode = 1
})
