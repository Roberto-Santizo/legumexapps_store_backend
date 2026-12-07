// Opt-in real PostgreSQL integration (scripts/test-postgres.cjs only). Uses its own database inside
// the harness's newly-created loopback cluster, built from the all Sequelize models and PostgreSQL complements.
jest.mock("../../../config/env", () => {
    const raw = process.env.TEST_DATABASE_URL
    let databaseUrl = "postgres://unused:unused@127.0.0.1:1/unused"
    if (raw) {
        const url = new URL(raw)
        url.pathname = `${url.pathname}_rmt`
        databaseUrl = url.toString()
    }
    return { env: { databaseUrl, nodeEnv: "test" } }
})

import { ownedPostgresEnabled, verifyOwnedPostgres } from "../../../shared/test-utils/ownedPostgres"
import sequelize from "../../../database/connection"
import { assertSchemaReady } from "../../../database/schemaReadiness"
import { rawMaterialTransformationService as service } from "./rawMaterialTransformation.service"
import { rawMaterialService } from "../../rawMaterial/services/rawMaterial.service"
import { unprocessedRawMaterialService } from "./unprocessedRawMaterial.service"
import RawMaterialTransformationCost from "../models/RawMaterialTransformationCost.model"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import User from "../../accessControl/user/models/User.model"
import type { SaveRawMaterialTransformationInput } from "../schemas/rawMaterialTransformation.schema"
const { Client: PgClient } = require("pg")
import { createDatabaseSchema } from "../../../database/schemaCreation"

const banana: SaveRawMaterialTransformationInput = {
    unprocessedCode: "BAN-001", unprocessedName: "BANANO", processedCode: "BAN-P-001", processedName: "BANANO PROCESADO",
    processedNameEn: "PROCESSED BANANA", ingredientType: "fruit",
    inputCostPerPound: 0.06797385620915032, freightPerPound: 0, yieldPercentage: 45,
    costs: [
        { category: "direct_labor", conceptName: "LAVADO", amount: 0.0051201704489003295, costBasis: "per_processed_pound" },
        { category: "direct_labor", conceptName: "RECORTE", amount: 0.04829557732917848, costBasis: "per_processed_pound" },
        { category: "direct_labor", conceptName: "PROCESO", amount: 0.009125984810098001, costBasis: "per_processed_pound" },
        { category: "packaging", conceptName: "BOLSA", amount: 0.005460526315789474, costBasis: "per_processed_pound" },
        { category: "packaging", conceptName: "STICKER", amount: 0.0026315789473684214, costBasis: "per_processed_pound" },
        { category: "other", conceptName: "ELECTRICIDAD", amount: 0, costBasis: "per_processed_pound" },
        { category: "other", conceptName: "BUNKER O DIESEL", amount: 0, costBasis: "per_processed_pound" },
        { category: "other", conceptName: "SANITIZACIÓN", amount: 0.005, costBasis: "per_processed_pound" },
    ],
}

const integration = ownedPostgresEnabled() ? describe : describe.skip
integration("raw material transformations — PostgreSQL", () => {
    let owner: any
    let database: any
    let databaseName = ""
    let created = false
    let userId = 0
    // Cada escritura registra su autor en el historial de costos.
    const create = (input: SaveRawMaterialTransformationInput) => service.createTransformation(input, userId)
    const update = (id: number, input: SaveRawMaterialTransformationInput) => service.updateTransformation(id, input, userId)
    const count = async (table: string) => Number((await database.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n)

    beforeAll(async () => {
        owner = new PgClient({ connectionString: process.env.TEST_DATABASE_URL })
        await owner.connect()
        await verifyOwnedPostgres(owner)
        databaseName = `${new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)}_rmt`
        if (!/^legumex_test_[a-f0-9]{32}_rmt$/.test(databaseName)) throw new Error("Unexpected integration database name")
        await owner.query(`CREATE DATABASE "${databaseName}"`)
        created = true
        const url = new URL(process.env.TEST_DATABASE_URL!)
        url.pathname = `/${databaseName}`
        database = new PgClient({ connectionString: url.toString() })
        await database.connect()
        await sequelize.transaction(transaction => createDatabaseSchema(sequelize,transaction))
        // Test URL controls TLS; local temporary PostgreSQL has no TLS configured.
        sequelize.addHook("beforeConnect", (config: any) => { config.dialectOptions = {} })
        await sequelize.authenticate()
        userId = (await User.create({ name: "Synthetic transformation author", username: "transformation-test", password: "not-a-login-account" })).id as number
    }, 60000)
    // El origen se mantiene en su propio catálogo: cada prueba parte con BAN-001 ya creado.
    // La recuperación es única por origen (45 % como el banano de referencia, salvo que se indique).
    const createSource = (code: string, displayName: string, costPerPound: number, yieldPercentage = 45) => unprocessedRawMaterialService.create({ code, displayName, costPerPound, yieldPercentage, ingredientType: "fruit" })
    beforeEach(async () => {
        await database.query('TRUNCATE "rawMaterialTransformationCosts", "rawMaterialTransformations", "unprocessedRawMaterials", "rawMaterialTranslations", "productRawMaterials", "rawMaterials" RESTART IDENTITY CASCADE')
        await createSource("BAN-001", "BANANO", banana.inputCostPerPound)
    })
    afterAll(async () => {
        await sequelize.close()
        if (database) await database.end()
        if (created) await owner.query(`DROP DATABASE "${databaseName}"`)
        if (owner) await owner.end()
    }, 30000) // Owned database cleanup may checkpoint beyond the unit-test timeout.

    test("new schema stores USD directly and excludes legacy conversion columns", async () => {
        const columns=(await database.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('unprocessedRawMaterials','rawMaterialTransformations','rawMaterialTransformationCosts')")).rows.map((row:any)=>row.column_name)
        for(const name of ['costCurrency','freightCurrency','exchangeRate','currency']) expect(columns).not.toContain(name)
    })
    test("the created schema matches every Sequelize model (startup readiness check)", async () => {
        await database.query("BEGIN READ ONLY")
        try { await assertSchemaReady(database, sequelize) } finally { await database.query("ROLLBACK") }
    })

    test("create writes source, catalog raw material, transformation and cost lines with explicit links", async () => {
        const detail = await create(banana)
        expect(detail.processedCostUsd).toBe(0.226686851649)
        expect(detail.catalogCostPerPound).toBe(0.226686851649)
        expect(detail.costs).toHaveLength(8)
        const { rows } = await database.query(`SELECT u.code AS source, r.code AS processed, r."costPerUnit", t."processedCostUsd", un."baseFactor",
            (SELECT "displayName" FROM "rawMaterialTranslations" WHERE "rawMaterialId" = r.id AND language = 'en') AS en
            FROM "rawMaterialTransformations" t
            JOIN "unprocessedRawMaterials" u ON u.id = t."unprocessedRawMaterialId"
            JOIN "rawMaterials" r ON r.id = t."processedRawMaterialId"
            JOIN units un ON un.id = r."costUnitId"`)
        expect(rows).toEqual([{ source: "BAN-001", processed: "BAN-P-001", costPerUnit: "0.226686851649", processedCostUsd: "0.226686851649", baseFactor: expect.any(String), en: "PROCESSED BANANA" }])
        // El cotizador lee rawMaterials.costPerUnit en libras: es un registro normal del catálogo.
        expect(Number(rows[0].baseFactor)).toBeCloseTo(453.592, 3)
        const totals = await database.query(`SELECT category, sum("costUsdPerProcessedPound")::text AS total FROM "rawMaterialTransformationCosts" GROUP BY category ORDER BY category`)
        expect(totals.rows).toEqual([
            { category: "direct_labor", total: "0.062541732588" },
            { category: "packaging", total: "0.008092105263" },
            { category: "other", total: "0.005000000000" },
        ])
    })

    test("duplicate processed code (any case) is rejected with no partial rows", async () => {
        await createSource("BAN-002", "BANANO B", banana.inputCostPerPound)
        await create(banana)
        await expect(create({ ...banana, unprocessedCode: "BAN-002", processedCode: "ban-p-001" })).rejects.toMatchObject({ statusCode: 409 })
        expect(await count("unprocessedRawMaterials")).toBe(2)
        expect(await count("rawMaterials")).toBe(1)
        expect(await count("rawMaterialTransformations")).toBe(1)
    })

    test("a failure after the catalog row was written rolls back the whole operation", async () => {
        const spy = jest.spyOn(RawMaterialTransformationCost, "bulkCreate").mockRejectedValueOnce(new Error("synthetic failure"))
        await expect(create(banana)).rejects.toThrow("synthetic failure")
        spy.mockRestore()
        for (const table of ["rawMaterials", "rawMaterialTranslations", "rawMaterialTransformations", "rawMaterialTransformationCosts"]) {
            expect(await count(table)).toBe(0)
        }
        // El origen ya existía en su catálogo: la transformación fallida no lo toca.
        expect(await count("unprocessedRawMaterials")).toBe(1)
    })

    test("pineapple MD2: two separate runs share one source cost; changing it in the source catalog recalculates both", async () => {
        // Recuperación única de la piña MD2 (50 %): todos sus cortes la usan.
        const pineapple = await createSource("PIN-MD2", "PIÑA MD2", 0.3, 50)
        const run = (processedCode: string, processedName: string) => create({
            ...banana, unprocessedCode: "pin-md2", processedCode, processedName, inputCostPerPound: 0.3, yieldPercentage: 50, costs: [],
        })
        const banano = await create(banana)
        const square = await run("PCS-CUADRADO", "PIÑA CORTE CUADRADO")
        const triangle = await run("PCS-TRIANGULO", "PIÑA CORTE TRIÁNGULO")
        expect([square.processedCostUsd, triangle.processedCostUsd]).toEqual([0.6, 0.6])
        // Una transformación no puede usar otra recuperación que la de su origen.
        await expect(create({ ...banana, unprocessedCode: "PIN-MD2", processedCode: "PCS-Y", processedName: "Y", inputCostPerPound: 0.3, yieldPercentage: 40, costs: [] }))
            .rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_source_yield_changed" })
        expect(triangle.siblingCount).toBe(1)
        const updated = await unprocessedRawMaterialService.update(pineapple.id, {
            displayName: "PIÑA MD2", costPerPound: 0.36, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: pineapple.updatedAt.toISOString(),
        }, userId)
        expect(updated).toMatchObject({ costPerPound: 0.36, yieldPercentage: 50, transformationCount: 2, recalculatedTransformations: 2 })
        expect((await service.getTransformationById(square.id)).processedCostUsd).toBe(0.72)
        expect((await service.getTransformationById(triangle.id)).processedCostUsd).toBe(0.72)
        const { rows } = await database.query(`SELECT code, "costPerUnit" FROM "rawMaterials" WHERE code LIKE 'PCS-%' ORDER BY code`)
        expect(rows).toEqual([{ code: "PCS-CUADRADO", costPerUnit: "0.720000000000" }, { code: "PCS-TRIANGULO", costPerUnit: "0.720000000000" }])
        // Una transformación de otro origen no se toca.
        expect((await service.getTransformationById(banano.id)).processedCostUsd).toBe(banano.processedCostUsd)
        // Historial: motivo, autor y costo anterior/nuevo del catálogo de cada recálculo.
        const history = await RawMaterialTransformationRevision.findAll({ where: { transformationId: square.id }, order: [["revision", "ASC"]] })
        expect(history.map(row => [row.revision, row.trigger, row.createdByUserId, row.previousCatalogCostPerPound, row.catalogCostPerPound]))
            .toEqual([[1, "create", userId, null, "0.600000000000"], [2, "source_cost", userId, "0.600000000000", "0.720000000000"]])
        expect(history[1].reason).toBe("Cambio en la materia prima de origen PIN-MD2: costo USD 0.3 → 0.36 por libra")
        expect(history[1].snapshot).toMatchObject({ source: { code: "PIN-MD2", costPerPound: "0.360000000000", yieldPercentage: "50.0000" }, yieldPercentage: "50.0000" })
        expect((await service.getTransformationById(banano.id)).revision).toBe(1)
        await expect(unprocessedRawMaterialService.update(pineapple.id, {
            displayName: "PIÑA MD2", costPerPound: 0.4, ingredientType: "fruit", yieldPercentage: 50, expectedUpdatedAt: pineapple.updatedAt.toISOString(),
        }, userId)).rejects.toMatchObject({ statusCode: 409, key: "errors.unprocessed_raw_material_version_conflict" })
        expect((await service.getTransformationById(square.id)).processedCostUsd).toBe(0.72)
        // Bajar la recuperación de la piña a 40 % recalcula todos sus cortes: 0.36 / 0.40 = 0.90.
        const lowerYield = await unprocessedRawMaterialService.update(pineapple.id, {
            displayName: "PIÑA MD2", costPerPound: 0.36, ingredientType: "fruit", yieldPercentage: 40, expectedUpdatedAt: updated.updatedAt.toISOString(),
        }, userId)
        expect(lowerYield.recalculatedTransformations).toBe(2)
        const squareAfter = await service.getTransformationById(square.id)
        expect([squareAfter.processedCostUsd, squareAfter.yieldPercentage, squareAfter.revision]).toEqual([0.9, 40, 3])
        expect((await service.getTransformationById(triangle.id)).processedCostUsd).toBe(0.9)
        const yieldHistory = await RawMaterialTransformationRevision.findOne({ where: { transformationId: square.id, revision: 3 } })
        expect(yieldHistory!.reason).toBe("Cambio en la materia prima de origen PIN-MD2: recuperación 50 % → 40 %")
        expect((await service.getTransformationById(banano.id)).revision).toBe(1)
    })

    test("a transformation can only use an existing source at its current cost", async () => {
        await expect(create({ ...banana, unprocessedCode: "NOPE-001" })).rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_source_not_found" })
        await expect(create({ ...banana, inputCostPerPound: 0.5 })).rejects.toMatchObject({ statusCode: 409, key: "errors.transformation_source_cost_changed" })
        expect(await count("rawMaterials")).toBe(0)
        await expect(createSource("ban-001", "DUP", 1)).rejects.toMatchObject({ statusCode: 409, key: "errors.unprocessed_raw_material_code_exists" })
    })

    test("edit recalculates and updates the SAME catalog row; cost lines are replaced; no duplicate", async () => {
        const created = await create(banana)
        const updated = await update(created.id, { ...banana, expectedRevision: 1, processedName: "BANANO PELADO", costs: banana.costs.slice(0, 2) })
        expect(updated.processedRawMaterialId).toBe(created.processedRawMaterialId)
        expect(updated.processedName).toBe("BANANO PELADO")
        expect(updated.costs).toHaveLength(2)
        expect(await count("rawMaterials")).toBe(1)
        expect(await count("rawMaterialTransformationCosts")).toBe(2)
        const { rows } = await database.query('SELECT "costPerUnit" FROM "rawMaterials"')
        expect(Number(rows[0].costPerUnit)).toBe(updated.catalogCostPerPound)
        const recalculated = await service.recalculateTransformation(created.id, userId)
        expect(recalculated.processedCostUsd).toBe(updated.processedCostUsd)
    })

    test("moving a transformation to another source keeps both sources in their catalog", async () => {
        await createSource("BAN-002", "BANANO B", banana.inputCostPerPound)
        const created = await create(banana)
        const moved = await update(created.id, { ...banana, expectedRevision: 1, unprocessedCode: "BAN-002" })
        expect(moved.unprocessedCode).toBe("BAN-002")
        const { rows } = await database.query('SELECT code FROM "unprocessedRawMaterials" ORDER BY code')
        expect(rows).toEqual([{ code: "BAN-001" }, { code: "BAN-002" }])
    })

    test("concurrent creates from the same source serialize and share one source row", async () => {
        await Promise.all([
            create(banana),
            create({ ...banana, processedCode: "BAN-R-001", processedName: "BANANO RODAJAS" }),
        ])
        expect(await count("unprocessedRawMaterials")).toBe(1)
        expect(await count("rawMaterialTransformations")).toBe(2)
    })

    test("list searches by unprocessed or processed code/name with pagination", async () => {
        await createSource("PIN-001", "PIÑA", banana.inputCostPerPound)
        await create(banana)
        await create({ ...banana, unprocessedCode: "PIN-001", unprocessedName: "PIÑA", processedCode: "PIN-P-001", processedName: "PIÑA PROCESADA" })
        const byProcessed = await service.listTransformations({ page: 1, limit: 10 }, "pin-p")
        expect(byProcessed.data.map(row => row.processedCode)).toEqual(["PIN-P-001"])
        expect(byProcessed.meta?.total).toBe(1)
        const bySource = await service.listTransformations({ page: 1, limit: 1 }, "BAN")
        expect(bySource.data.map(row => row.unprocessedCode)).toEqual(["BAN-001"])
        expect((await service.listTransformations()).data).toHaveLength(2)
        // Selector de origen: busca por código o por nombre e indica cuántas transformaciones lo usan.
        await createSource("MAN-001", "MANGO", 1)
        const all = await unprocessedRawMaterialService.list({})
        expect(all.data.map(row => [row.code, row.transformationCount])).toEqual([["BAN-001", 1], ["MAN-001", 0], ["PIN-001", 1]])
        // Por nombre sin distinguir mayúsculas (ILIKE, igual que el resto de búsquedas de la app).
        expect((await unprocessedRawMaterialService.list({ page: 1, limit: 10 }, "mAnGo")).data.map(row => row.code)).toEqual(["MAN-001"])
        expect((await unprocessedRawMaterialService.list({ page: 1, limit: 10 }, "PIÑ")).data.map(row => row.code)).toEqual(["PIN-001"])
        const byCode = await unprocessedRawMaterialService.list({ page: 1, limit: 1 }, "-001")
        expect(byCode.data.map(row => row.code)).toEqual(["BAN-001"])
        expect(byCode.meta).toMatchObject({ total: 3, totalPages: 3 })
    })

    test("the raw material CRUD cannot change a managed cost, but still edits other fields; unmanaged costs stay editable", async () => {
        const created = await create(banana)
        const id = created.processedRawMaterialId
        await expect(rawMaterialService.updateRawMaterial(id, { code: "BAN-P-001", costPerUnit: 0.5 })).rejects.toMatchObject({ statusCode: 409 })
        const renamed = await rawMaterialService.updateRawMaterial(id, { code: "BAN-P-001", displayName: "BANANO PELADO", costPerUnit: 0.226686851649 })
        expect(renamed.displayName).toBe("BANANO PELADO")
        expect(renamed.transformation?.id).toBe(created.id)
        const plain = await rawMaterialService.createRawMaterial({ code: "MAN-001", displayName: "MANGO", ingredientType: "fruit", costPerUnit: 1 })
        const changed = await rawMaterialService.updateRawMaterial(plain.id, { code: "MAN-001", costPerUnit: 1.25 })
        expect(Number(changed.costPerUnit)).toBe(1.25)
        expect(changed.transformation ?? null).toBeNull()
    })

    test("database constraints enforce integrity independently of the application", async () => {
        const created = await create(banana)
        const version = Number((await database.query("SHOW server_version_num")).rows[0].server_version_num)
        const restrictCode = version >= 180000 ? "23001" : "23503"
        await expect(database.query('UPDATE "rawMaterialTransformations" SET "yieldPercentage" = 0')).rejects.toMatchObject({ code: "23514" })
        await expect(database.query(`UPDATE "rawMaterialTransformationCosts" SET "poundsPerUnit" = NULL, "costBasis" = 'per_unit'`)).rejects.toMatchObject({ code: "23514" })
        await expect(database.query(`DELETE FROM "rawMaterials" WHERE id = ${created.processedRawMaterialId}`)).rejects.toMatchObject({
            code: restrictCode, constraint: "rawMaterialTransformations_processedRawMaterialId_fkey",
        })
        await expect(database.query('DELETE FROM "unprocessedRawMaterials"')).rejects.toMatchObject({
            code: restrictCode, constraint: "rawMaterialTransformations_unprocessedRawMaterialId_fkey",
        })
        expect(await count("rawMaterials")).toBe(1)
        expect(await count("unprocessedRawMaterials")).toBe(1)
        expect(await count("rawMaterialTransformations")).toBe(1)
        await expect(database.query(`INSERT INTO "unprocessedRawMaterials" (code, "displayName", "costPerPound", "createdAt", "updatedAt") VALUES ('ban-001', 'X', 1, now(), now())`)).rejects.toMatchObject({ code: "23505" })
        await database.query(`DELETE FROM "rawMaterialTransformations" WHERE id = ${created.id}`)
        expect(await count("rawMaterialTransformationCosts")).toBe(0)
    })

    // Reauditoría 3 (A4): el historial guarda el costo anterior y los resultados del snapshot como texto exacto.
    // Reauditoría 4 (R5): un origen con costo de 12 decimales se lee como Number acortado. Usarlo para crear
    // la transformación no es un conflicto, y editar solo el nombre no reescribe el costo guardado.
    test("R5: a source cost read back as a Number keeps its exact DECIMAL when used or renamed", async () => {
        for (const [code, stored] of [["R5-A", "33333.333333333333"], ["R5-B", "99999.123456789012"]]) {
            const created = await createSource(code, "ORIGEN R5", stored as unknown as number, 100)
            const read = await unprocessedRawMaterialService.get(created.id)
            const transformation = await create({ ...banana, unprocessedCode: code, processedCode: `${code}-P`, inputCostPerPound: read.costPerPound, yieldPercentage: read.yieldPercentage!, costs: [] })
            const [row] = (await database.query('SELECT "inputCostUsdPerPound"::text AS input, "processedCostUsd"::text AS processed FROM "rawMaterialTransformations" WHERE id = $1', [transformation.id])).rows
            expect(row).toEqual({ input: stored, processed: stored })
            const renamed = await unprocessedRawMaterialService.update(created.id, { displayName: "ORIGEN R5 RENOMBRADO", costPerPound: read.costPerPound, ingredientType: "fruit", yieldPercentage: read.yieldPercentage!, expectedUpdatedAt: read.updatedAt.toISOString() }, userId)
            expect(renamed.recalculatedTransformations).toBe(0)
            const sourceCost = (await database.query('SELECT "costPerPound"::text AS cost FROM "unprocessedRawMaterials" WHERE id = $1', [created.id])).rows[0].cost
            expect(sourceCost).toBe(stored)
        }
    })

    test("history keeps the exact previous catalog cost and exact snapshot results", async () => {
        await createSource("HIS-001", "ORIGEN HISTORIAL", 1000, 3)
        const input: SaveRawMaterialTransformationInput = { ...banana, unprocessedCode: "HIS-001", processedCode: "HIS-P-001", processedName: "HISTORIAL",
            inputCostPerPound: 1000, freightPerPound: 0, yieldPercentage: 3,
            costs: [{ category: "packaging", conceptName: "CAJA", amount: 100000, costBasis: "per_unit", poundsPerUnit: 3 }] }
        const created = await create(input)
        await update(created.id, { ...input, freightPerPound: 0.03, expectedRevision: 1 })
        const { rows } = await database.query(`SELECT revision, "previousCatalogCostPerPound"::text AS previous, "catalogCostPerPound"::text AS catalog,
            snapshot->'results'->>'processedCostUsd' AS "snapshotCost", snapshot->'costs'->0->>'costUsdPerProcessedPound' AS "snapshotLine"
            FROM "rawMaterialTransformationRevisions" WHERE "transformationId" = $1 ORDER BY revision`, [created.id])
        expect(rows).toEqual([
            { revision: 1, previous: null, catalog: "66666.666666666667", snapshotCost: "66666.666666666667", snapshotLine: "33333.333333333333" },
            { revision: 2, previous: "66666.666666666667", catalog: "66667.666666666667", snapshotCost: "66667.666666666667", snapshotLine: "33333.333333333333" },
        ])
    })
})
