// Opt-in only (scripts/test-postgres.cjs): carga real del libro Producción en una base propia del clúster aislado.
jest.mock("../../../config/env", () => {
    const raw = process.env.TEST_DATABASE_URL
    if (!raw) return { env: { databaseUrl: "postgres://unused:unused@127.0.0.1:1/unused", nodeEnv: "test" } }
    const url = new URL(raw)
    url.pathname += "_prodimport"
    return { env: { databaseUrl: url.toString(), nodeEnv: "test" } }
})

import ExcelJS from "exceljs"
import { ownedPostgresEnabled, verifyOwnedPostgres } from "../../../shared/test-utils/ownedPostgres"
import sequelize from "../../../database/connection"
import { createDatabaseSchema } from "../../../database/schemaCreation"
import { AppError, BulkImportError } from "../../../shared/errors/AppError"
import { loadWorkbookFromBuffer, writeWorkbookToBuffer } from "../../../shared/utils/excelImport.util"
import User from "../../accessControl/user/models/User.model"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import { rawMaterialService } from "../../rawMaterial/services/rawMaterial.service"
import RawMaterialTransformation from "../models/RawMaterialTransformation.model"
import TransformationConfiguration from "../models/TransformationConfiguration.model"
import LineSkuCapacity from "../models/LineSkuCapacity.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import { PRODUCTION_SHEETS } from "../constants/productionImport.constant"
import type { SaveLaborTemplateInput } from "../schemas/laborTemplate.schema"
import { laborTemplateService } from "./laborTemplate.service"
import { getLaborReference } from "./laborTemplateReference"
import { productionImportService as service } from "./productionImport.service"
import { buildProductionImportTemplate } from "./productionImportTemplate"
import { productionRouteOutputService } from "./productionRouteOutput.service"
import { sourceBulkUpdateService as sourceBulk } from "./sourceBulkUpdate.service"
import { SOURCE_BULK_SHEETS } from "../constants/sourceBulkUpdate.constant"
import { transformationConfigurationService as configurations } from "./transformationConfiguration.service"

interface TestClient { connect(): Promise<void>; end(): Promise<void>; query(sql: string): Promise<{ rows: Record<string, unknown>[] }> }
const { Client } = require("pg") as { Client: new (options: { connectionString: string }) => TestClient }
const reference = getLaborReference()
const templateInput = (code: string): SaveLaborTemplateInput => ({ ...reference.settings, calendarMode: "excel_reference", code, displayName: `Cuadrilla ${code}`, lineCode: "1LNDTA",
    positions: structuredClone(reference.example.positions), isActive: true, effectiveFrom: "2024-01-01", changeReason: "Synthetic", expectedVersion: 0 })
const integration = ownedPostgresEnabled() ? describe : describe.skip

// Libro de ejemplo: un origen, dos rendimientos (línea + SKU de salida) y una ruta Recepción → Recorte con flete y un empaque.
async function workbook(overrides: { sourceCost?: number; templateCode?: string } = {}) {
    const book = await loadWorkbookFromBuffer(await buildProductionImportTemplate({ templates: [], sources: [], hasRate: true }), { requireStyles: true })
    const add = (sheet: string, rows: unknown[][]) => { for (const row of rows) book.getWorksheet(sheet)!.addRow(row) }
    const template = overrides.templateCode ?? "T-REC"
    add(PRODUCTION_SHEETS.sources, [["PINA-MD2", "Piña MD2", "Fruta", overrides.sourceCost ?? 0.12, 45]])
    add(PRODUCTION_SHEETS.capacities, [[template, "PINA-REC", 20000], ["T-RECORTE", "pina-rec", 1800]])
    add(PRODUCTION_SHEETS.routes, [
        ["PINA-REC", "Piña recortada", "Trimmed pineapple", "", "PINA-MD2", "Recortado", "Recepción", template],
        ["PINA-REC", "", "", "", "", "", "Recorte", "T-RECORTE"],
    ])
    add(PRODUCTION_SHEETS.costs, [["PINA-REC", 0.01, 10000, "Empaques", "Bolsa", "Por libra procesada", 0.005, null]])
    return writeWorkbookToBuffer(book as ExcelJS.Workbook)
}

integration("production workbook import — owned PostgreSQL", () => {
    let owner: TestClient | undefined
    let database: TestClient | undefined
    let databaseName = ""
    let created = false
    let userId = 0
    const counts = async () => [await UnprocessedRawMaterial.count(), await LineSkuCapacity.count(), await TransformationConfiguration.count(), await RawMaterialTransformation.count(), await RawMaterial.count()]

    beforeAll(async () => {
        owner = new Client({ connectionString: process.env.TEST_DATABASE_URL! })
        await owner.connect()
        await verifyOwnedPostgres(owner)
        databaseName = `${new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)}_prodimport`
        if (!/^legumex_test_[a-f0-9]{32}_prodimport$/.test(databaseName)) throw Error("Unexpected production import test database")
        await owner.query(`CREATE DATABASE "${databaseName}"`)
        created = true
        const url = new URL(process.env.TEST_DATABASE_URL!)
        url.pathname = `/${databaseName}`
        database = new Client({ connectionString: url.toString() })
        await database.connect()
        await sequelize.transaction(transaction => createDatabaseSchema(sequelize, transaction))
        userId = (await User.create({ name: "Synthetic import author", username: "production-import-test", password: "not-a-login-account" })).id as number
    }, 60000)

    beforeEach(async () => {
        await database!.query('TRUNCATE "lineSkuCapacities", "transformationConfigurationRevisions", "transformationConfigurations", "transformationExchangeRates", "rawMaterialTransformationCosts", "rawMaterialTransformations", "unprocessedRawMaterials", "rawMaterialTranslations", "rawMaterials" RESTART IDENTITY CASCADE')
        await database!.query('TRUNCATE "repackingCapacities", "laborTemplateRevisions", "laborTemplatePositions", "laborTemplates", "laborTemplateLines" RESTART IDENTITY CASCADE')
        await laborTemplateService.save(undefined, templateInput("T-REC"), userId)
        await laborTemplateService.save(undefined, templateInput("T-RECORTE"), userId)
        await configurations.saveRate({ gtqPerUsd: 8, source: "Synthetic rate", rateDate: "2020-01-01", expectedVersion: 0 }, userId)
    })

    afterAll(async () => {
        await sequelize.close()
        if (database) await database.end()
        if (created) await owner!.query(`DROP DATABASE "${databaseName}"`)
        if (owner) await owner.end()
    }, 30000)

    test("preview computes the cost per pound without saving; confirm saves exactly that cost through the route services", async () => {
        const file = await workbook()
        const preview = await service.plan(file, userId)
        expect(preview.issues).toEqual([])
        expect(preview.sources.map(row => row.status)).toEqual(["created"])
        expect(preview.capacities.map(row => row.status)).toEqual(["created", "created"])
        expect(preview.routes).toHaveLength(1)
        expect(preview.routes[0].costPerPound).toBeGreaterThan(0.12 / 0.45)
        expect(await counts()).toEqual([0, 0, 0, 0, 0])

        const result = await service.confirm(file, preview.previewHash, userId)
        expect(result).toMatchObject({ sourcesCreated: 1, capacitiesCreated: 2, routes: 1, linked: 0, errors: 0 })
        expect(await counts()).toEqual([1, 2, 1, 1, 1])
        const processed = (await RawMaterial.findOne({ where: { code: "PINA-REC" } }))!
        expect(Number(processed.costPerUnit)).toBe(preview.routes[0].costPerPound)
        expect(processed.ingredientType).toBe("fruit")
        const route = (await TransformationConfiguration.findOne())!
        expect([route.displayName, route.sourceCode, route.targetCode, route.targetState]).toEqual(["Piña recortada", "PINA-MD2", "PINA-REC", "trimmed"])

        // Mismo resultado que la pantalla "Guardar ruta y actualizar costo" con esos datos.
        const screen = await productionRouteOutputService.preview(route.id as number, {
            route: { displayName: route.displayName, sourceCode: route.sourceCode, sourceName: route.sourceName, targetCode: route.targetCode, targetName: route.targetName,
                targetState: "trimmed", isActive: true, expectedVersion: route.revision, stages: route.stages as never },
            output: { processedName: "Piña recortada", processedNameEn: "Trimmed pineapple", inputQuantityPounds: 10000, freightPerPound: 0.01,
                costs: [{ category: "packaging", conceptName: "Bolsa", costBasis: "per_processed_pound", amount: 0.005 }], expectedTransformationRevision: 1 },
        }, userId) as { calculation: { processedCostUsd: number } }
        expect(screen.calculation.processedCostUsd).toBe(preview.routes[0].costPerPound)
    })

    test("the downloadable workbook lists the active templates and existing sources", async () => {
        const file = await workbook()
        await service.confirm(file, (await service.plan(file, userId)).previewHash, userId)
        const book = await loadWorkbookFromBuffer(await service.template())
        const catalog = book.getWorksheet(PRODUCTION_SHEETS.catalog)!
        expect([catalog.getCell("A2").text, catalog.getCell("B2").text, catalog.getCell("B3").text, catalog.getCell("H2").text]).toEqual(["1LNDTA", "T-REC", "T-RECORTE", "PINA-MD2"])
    })

    test("loading the same workbook again skips identical rows and rejects the existing route without changing anything", async () => {
        const file = await workbook()
        await service.confirm(file, (await service.plan(file, userId)).previewHash, userId)
        const again = await service.plan(file, userId)
        expect(again.sources.map(row => row.status)).toEqual(["existing"])
        expect(again.capacities.map(row => row.status)).toEqual(["existing", "existing"])
        expect(again.issues.map(issue => issue.key)).toEqual(["errors.production_import_routeExists"])
        await expect(service.confirm(file, again.previewHash, userId)).rejects.toBeInstanceOf(BulkImportError)
        expect(await counts()).toEqual([1, 2, 1, 1, 1])
    })

    test("a changed source and an unknown template are reported on their rows; all or nothing", async () => {
        const original = await workbook()
        await service.confirm(original, (await service.plan(original, userId)).previewHash, userId)
        await database!.query('TRUNCATE "transformationConfigurationRevisions", "transformationConfigurations", "rawMaterialTransformationCosts", "rawMaterialTransformations", "rawMaterialTranslations", "rawMaterials" RESTART IDENTITY CASCADE')
        const file = await workbook({ sourceCost: 0.5, templateCode: "NO-EXISTE" })
        const preview = await service.plan(file, userId)
        expect(preview.issues.map(issue => [issue.sheet, issue.row, issue.key])).toEqual([
            [PRODUCTION_SHEETS.sources, 2, "errors.production_import_sourceExists"],
            [PRODUCTION_SHEETS.capacities, 2, "errors.production_import_templateNotFound"],
        ])
        // Los rendimientos no dependen del origen (línea + SKU); las rutas del origen que falló no repiten su error.
        expect(preview.capacities.map(row => [row.templateCode, row.skuCode, row.status])).toEqual([["T-RECORTE", "PINA-REC", "existing"]])
        expect(preview.routes).toEqual([])
        const fresh = await workbook({ templateCode: "NO-EXISTE" })
        await database!.query('TRUNCATE "lineSkuCapacities", "unprocessedRawMaterials" RESTART IDENTITY CASCADE')
        const unknown = await service.plan(fresh, userId)
        expect(unknown.issues.map(issue => [issue.sheet, issue.row, issue.key])).toEqual([
            [PRODUCTION_SHEETS.capacities, 2, "errors.production_import_templateNotFound"],
            [PRODUCTION_SHEETS.routes, 2, "errors.production_import_templateNotFound"],
        ])
        await expect(service.confirm(fresh, unknown.previewHash, userId)).rejects.toBeInstanceOf(BulkImportError)
        expect(await UnprocessedRawMaterial.count()).toBe(0)
    })

    test("a catalog change after the preview (exchange rate) changes the cost and the confirmation asks to validate again", async () => {
        const file = await workbook()
        const preview = await service.plan(file, userId)
        await configurations.saveRate({ gtqPerUsd: 7.5, source: "Synthetic change", rateDate: "2020-01-02", expectedVersion: 1, confirmLargeChange: true }, userId)
        const error = await service.confirm(file, preview.previewHash, userId).catch(caught => caught)
        expect(error).toBeInstanceOf(AppError)
        expect([error.statusCode, error.key]).toEqual([409, "errors.production_import_changed"])
        expect(await counts()).toEqual([0, 0, 0, 0, 0])
    })

    test("an output that already exists in the raw material catalog without a transformation is linked", async () => {
        const file = await workbook()
        const preview = await service.plan(file, userId)
        expect(preview.routes[0].linked).toBe(false)
        await rawMaterialService.createRawMaterial({ code: "PINA-REC", displayName: "PIÑA RECORTADA MANUAL", ingredientType: "fruit", costPerUnit: 1 })
        const linked = await service.plan(file, userId)
        expect(linked.routes[0].linked).toBe(true)
        expect(linked.issues).toEqual([])
        await service.confirm(file, linked.previewHash, userId)
        expect(await RawMaterial.count()).toBe(1)
        expect(Number((await RawMaterial.findOne({ where: { code: "PINA-REC" } }))!.costPerUnit)).toBe(linked.routes[0].costPerPound)
    })

    // Carga masiva de Materias primas de origen (2026-12-14): Excel exportado → crear y actualizar con recálculo.
    async function editedSources(edit: (sheet: ExcelJS.Worksheet) => void) {
        const book = await loadWorkbookFromBuffer(await sourceBulk.exportWorkbook(), { requireStyles: true })
        edit(book.getWorksheet(SOURCE_BULK_SHEETS.data)!)
        return writeWorkbookToBuffer(book as ExcelJS.Workbook)
    }

    test("source bulk update: the untouched export changes nothing; a new row is created and a new cost recalculates its transformation", async () => {
        const production = await workbook()
        await service.confirm(production, (await service.plan(production, userId)).previewHash, userId)
        const before = Number((await RawMaterial.findOne({ where: { code: "PINA-REC" } }))!.costPerUnit)

        const untouched = await sourceBulk.preview(await sourceBulk.exportWorkbook(), userId)
        expect([untouched.issues, untouched.unchanged, untouched.created, untouched.updated]).toEqual([[], 1, [], []])

        const file = await editedSources(sheet => {
            sheet.getCell("B2").value = "Piña MD2 campo"
            sheet.getCell("D2").value = 0.15
            sheet.addRow(["FRESA", "Fresa", "Fruta", 0.4, 62])
        })
        const preview = await sourceBulk.preview(file, userId)
        expect(preview.issues).toEqual([])
        expect(preview.created.map(row => row.code)).toEqual(["FRESA"])
        expect(preview.updated).toHaveLength(1)
        expect(preview.updated[0].fields.map(field => [field.field, field.before, field.after, field.warning])).toEqual([
            ["displayName", "Piña MD2", "Piña MD2 campo", null], ["costPerPound", "0.12", "0.15", "large_change"],
        ])
        const [recalculated] = preview.updated[0].transformations
        expect(recalculated.code).toBe("PINA-REC")
        expect(recalculated.before).toBe(before)
        expect(recalculated.after).toBeGreaterThan(before)
        // La vista previa no guarda nada.
        expect(Number((await UnprocessedRawMaterial.findOne({ where: { code: "PINA-MD2" } }))!.costPerPound)).toBe(0.12)
        expect(await UnprocessedRawMaterial.count()).toBe(1)

        expect(await sourceBulk.confirm(file, preview.previewHash, userId)).toEqual({ created: 1, updated: 1, unchanged: 0, recalculated: 1 })
        const source = (await UnprocessedRawMaterial.findOne({ where: { code: "PINA-MD2" } }))!
        expect([source.displayName, Number(source.costPerPound)]).toEqual(["Piña MD2 campo", 0.15])
        expect(Number((await RawMaterial.findOne({ where: { code: "PINA-REC" } }))!.costPerUnit)).toBe(recalculated.after)
        expect(Number((await UnprocessedRawMaterial.findOne({ where: { code: "FRESA" } }))!.yieldPercentage)).toBe(62)
    })

    test("source bulk update: a change after the preview asks to validate again and saves nothing", async () => {
        const production = await workbook()
        await service.confirm(production, (await service.plan(production, userId)).previewHash, userId)
        const file = await editedSources(sheet => { sheet.getCell("E2").value = 50 })
        const preview = await sourceBulk.preview(file, userId)
        expect(preview.updated[0].fields.map(field => [field.field, field.percent])).toEqual([["yieldPercentage", 11.11]])
        await UnprocessedRawMaterial.update({ costPerPound: 0.13 }, { where: { code: "PINA-MD2" } })
        const error = await sourceBulk.confirm(file, preview.previewHash, userId).catch(caught => caught)
        expect([error.statusCode, error.key]).toEqual([409, "errors.production_import_changed"])
        expect(Number((await UnprocessedRawMaterial.findOne({ where: { code: "PINA-MD2" } }))!.yieldPercentage)).toBe(45)
    })
})
