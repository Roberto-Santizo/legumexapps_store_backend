// Opt-in only: the existing harness creates and proves ownership of a new loopback cluster.
jest.mock("../../../config/env", () => {
    const raw = process.env.TEST_DATABASE_URL
    if (!raw) return { env: { databaseUrl: "postgres://unused:unused@127.0.0.1:1/unused", nodeEnv: "test" } }
    const url = new URL(raw)
    url.pathname += "_labor"
    return { env: { databaseUrl: url.toString(), nodeEnv: "test" } }
})

import { ownedPostgresEnabled, verifyOwnedPostgres } from "../../../shared/test-utils/ownedPostgres"
import sequelize from "../../../database/connection"
import { createDatabaseSchema } from "../../../database/schemaCreation"
import User from "../../accessControl/user/models/User.model"
import LaborTemplate from "../models/LaborTemplate.model"
import LaborTemplateLine from "../models/LaborTemplateLine.model"
import LaborTemplatePosition from "../models/LaborTemplatePosition.model"
import LaborTemplateRevision from "../models/LaborTemplateRevision.model"
import RawMaterial from "../../rawMaterial/models/RawMaterial.model"
import UnprocessedRawMaterial from "../models/UnprocessedRawMaterial.model"
import RawMaterialTransformationRevision from "../models/RawMaterialTransformationRevision.model"
import { laborTemplateService as service } from "./laborTemplate.service"
import { getLaborReference } from "./laborTemplateReference"
import type { SaveLaborTemplateInput } from "../schemas/laborTemplate.schema"
import { laborImportService } from "./laborImport.service"
import { buildLaborImportTemplate } from "./laborImportTemplate"
import { loadWorkbookFromBuffer } from "../../../shared/utils/excelImport.util"
import { transformationConfigurationService as configurations } from "./transformationConfiguration.service"
import { rawMaterialTransformationService as transformations } from "./rawMaterialTransformation.service"
import { unprocessedRawMaterialService } from "./unprocessedRawMaterial.service"
import { lineCapacityService } from "./lineCapacity.service"
import { transformationOutputService } from "./transformationOutput.service"
import { rawMaterialService } from "../../rawMaterial/services/rawMaterial.service"
import type { OperationConfigurationInput, TransformationOperationInput } from "../schemas/transformationOperation.schema"
import TransformationConfigurationRevision from "../models/TransformationConfigurationRevision.model"
import Role from "../../accessControl/roles/models/Role.model"
import { rawMaterialTransformationChecks } from "../models/rawMaterialTransformation.dbExtras"
import { assertSchemaReady } from "../../../database/schemaReadiness"
import Presentation from "../../presentation/models/Presentation.model"
import RepackingCapacity from "../models/RepackingCapacity.model"
import { repackingCapacityService } from "./repackingCapacity.service"
import { buildRepackingLine } from "../../pricing/services/fulfillmentCost"
import { productionRouteOutputService } from "./productionRouteOutput.service"
import type { ProductionRouteOutputInput } from "../schemas/productionRouteOutput.schema"

interface TestClient {
    connect(): Promise<void>
    end(): Promise<void>
    query(sql: string): Promise<{ rows: Record<string, unknown>[] }>
}
const { Client } = require("pg") as { Client: new (options: { connectionString: string }) => TestClient }
const reference = getLaborReference()
const input = (): SaveLaborTemplateInput => ({ ...reference.settings,
    calendarMode: "excel_reference",
    code: "T-LD1-REC", displayName: "Recorte Excel", lineCode: "1LNDTA", positions: structuredClone(reference.example.positions),
    isActive: true, effectiveFrom: "2024-01-01", changeReason: "Excel reference", expectedVersion: 0 })
const integration = ownedPostgresEnabled() ? describe : describe.skip

integration("labor templates — owned PostgreSQL", () => {
    let owner: TestClient | undefined
    let database: TestClient | undefined
    let databaseName = ""
    let created = false
    let userId: number

    beforeAll(async () => {
        owner = new Client({ connectionString: process.env.TEST_DATABASE_URL! })
        await owner.connect()
        await verifyOwnedPostgres(owner)
        databaseName = `${new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)}_labor`
        if (!/^legumex_test_[a-f0-9]{32}_labor$/.test(databaseName)) throw Error("Unexpected labor test database")
        await owner.query(`CREATE DATABASE "${databaseName}"`)
        created = true
        const url = new URL(process.env.TEST_DATABASE_URL!)
        url.pathname = `/${databaseName}`
        database = new Client({ connectionString: url.toString() })
        await database.connect()
        await sequelize.transaction(transaction => createDatabaseSchema(sequelize, transaction))
        const user = await User.create({ name: "Synthetic test author", username: "labor-test", password: "not-a-login-account" })
        userId = user.id as number
    }, 60000)

    beforeEach(async () => {
        await database!.query('TRUNCATE "transformationLineCapacities", "transformationConfigurationRevisions", "transformationConfigurations", "transformationExchangeRates", "rawMaterialTransformationCosts", "rawMaterialTransformations", "unprocessedRawMaterials", "rawMaterialTranslations", "rawMaterials" RESTART IDENTITY CASCADE')
        await database!.query('TRUNCATE "repackingCapacities", "transformationLineCapacities", "laborTemplateRevisions", "laborTemplatePositions", "laborTemplates", "laborTemplateLines" RESTART IDENTITY')
    })

    afterAll(async () => {
        await sequelize.close()
        if (database) await database.end()
        if (created) await owner!.query(`DROP DATABASE "${databaseName}"`)
        if (owner) await owner.end()
    }, 30000)

    test("stores the Excel total, 43 cost positions and the separate 32-position line", async () => {
        const saved = await service.save(undefined, input(), userId)
        expect(saved.calculation.total.hourlyGtq.toFixed(4)).toBe("994.7147")
        expect(saved.positions).toHaveLength(43)
        expect(saved.line.positions).toHaveLength(32)
        expect(await LaborTemplatePosition.count()).toBe(43)
        expect(await LaborTemplateRevision.count()).toBe(1)
        expect(Number((await LaborTemplate.findByPk(saved.id))!.hourlyCostGtq)).toBe(saved.calculation.total.hourlyGtq)
        expect(await RawMaterial.count()).toBe(0)
    })

    test("preserves historical salary and calculation snapshots after an increase", async () => {
        const first = await service.save(undefined, input(), userId)
        const change = input()
        change.expectedVersion = 1
        change.positions[0].salaryMonthlyGtq = 5000
        const next = await service.save(first.id, change, userId)
        expect(next.revision).toBe(2)
        expect(next.calculation.total.hourlyGtq).toBeGreaterThan(first.calculation.total.hourlyGtq)
        expect((await service.get(first.id, 1)).calculation).toEqual(first.calculation)
        expect((await service.get(first.id, 1)).positions[0].salaryMonthlyGtq).toBe(2921.9)
        expect(await LaborTemplatePosition.count()).toBe(43)
    })

    test("serializes concurrent edits and rejects the stale revision", async () => {
        const saved = await service.save(undefined, input(), userId)
        const change = { ...input(), expectedVersion: 1 }
        const results = await Promise.allSettled([service.save(saved.id, change, userId), service.save(saved.id, change, userId)])
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
        const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult
        expect(rejected.reason).toMatchObject({ statusCode: 409 })
        expect(await LaborTemplateRevision.count()).toBe(2)
    })

    test("a snapshot failure rolls back line, template and positions", async () => {
        const failure = jest.spyOn(LaborTemplateRevision, "create").mockRejectedValueOnce(new Error("synthetic snapshot failure"))
        try { await expect(service.save(undefined, input(), userId)).rejects.toThrow("synthetic snapshot failure") }
        finally { failure.mockRestore() }
        expect(await LaborTemplate.count()).toBe(0)
        expect(await LaborTemplateLine.count()).toBe(0)
        expect(await LaborTemplatePosition.count()).toBe(0)
        expect(await LaborTemplateRevision.count()).toBe(0)
    })

    test("editing the catalog does not change the saved line snapshot or calculated cost", async () => {
        const saved = await service.save(undefined, input(), userId)
        const { revision, ...line } = saved.line
        await service.saveLine(line.code, { ...line, displayName: "Updated reference", positions: line.positions.slice(0, 20), expectedVersion: revision })
        const preserved = await service.get(saved.id)
        expect(preserved.line.displayName).toBe(saved.line.displayName)
        expect(preserved.line.positions).toHaveLength(32)
        expect(preserved.calculation).toEqual(saved.calculation)
    })

    test("missing author cannot leave a partially saved template", async () => {
        await expect(service.save(undefined, input(), 2147483647)).rejects.toBeDefined()
        expect(await LaborTemplate.count()).toBe(0)
        expect(await LaborTemplatePosition.count()).toBe(0)
        expect(await LaborTemplateLine.count()).toBe(0)
    })

    async function hrWorkbook() {
        const lines = reference.lines.slice(0, 2).map(line => ({ ...line, revision: 1, positions: line.positions.slice(0, 2) }))
        for (const line of lines) await LaborTemplateLine.create(line)
        const workbook = await loadWorkbookFromBuffer(await buildLaborImportTemplate(lines))
        workbook.getWorksheet("Sueldos")!.eachRow((row, index) => {
            if (index === 1) return
            row.getCell(4).value = 1000; row.getCell(5).value = 100
        })
        return Buffer.from(await workbook.xlsx.writeBuffer())
    }

    test("HR confirmation creates each template, its positions and its initial snapshot under the authenticated author", async () => {
        const buffer = await hrWorkbook()
        const preview = await laborImportService.plan(buffer)
        expect(preview.issues).toEqual([])
        expect(await LaborTemplate.count()).toBe(0)
        await expect(laborImportService.confirm(buffer, preview.previewHash, userId)).resolves.toEqual({ created: 2, positions: 4 })
        expect(await LaborTemplate.count()).toBe(2)
        expect(await LaborTemplatePosition.count()).toBe(4)
        const revisions = await LaborTemplateRevision.findAll()
        expect(revisions).toHaveLength(2)
        for (const revision of revisions) {
            expect(revision.createdByUserId).toBe(userId)
            expect(revision.revision).toBe(1)
            expect(revision.snapshot.calculation.total.monthlyGtq).toBeCloseTo(3064.511111111111, 8)
        }
    })

    test("HR import rolls back the whole batch if the second template cannot be persisted", async () => {
        const buffer = await hrWorkbook()
        const preview = await laborImportService.plan(buffer)
        const original = service.createInTransaction
        let count = 0
        const failure = jest.spyOn(service, "createInTransaction").mockImplementation((values, author, transaction, now) => {
            if (++count === 2) throw new Error("Synthetic second template failure")
            return original(values, author, transaction, now)
        })
        try { await expect(laborImportService.confirm(buffer, preview.previewHash, userId)).rejects.toThrow("Synthetic second template failure") }
        finally { failure.mockRestore() }
        expect(await LaborTemplate.count()).toBe(0)
        expect(await LaborTemplatePosition.count()).toBe(0)
        expect(await LaborTemplateRevision.count()).toBe(0)
    })

    test("concurrent HR confirmations only import the reviewed codes once", async () => {
        const buffer = await hrWorkbook()
        const preview = await laborImportService.plan(buffer)
        const results = await Promise.allSettled([laborImportService.confirm(buffer, preview.previewHash, userId), laborImportService.confirm(buffer, preview.previewHash, userId)])
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
        expect((results.find(result => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })
        expect(await LaborTemplate.count()).toBe(2)
        expect(await LaborTemplateRevision.count()).toBe(2)
    })

    test("explicit activation adds only operational schema and is idempotent on a previous schema", async () => {
        const { provision } = require("../../../../scripts/activate-transformation-operations.cjs") as {
            provision(db: typeof sequelize, mode: string, expectedDatabase: string, checks: readonly unknown[], verify: typeof assertSchemaReady): Promise<unknown>
        }
        await Role.findOrCreate({ where: { name: "Administrador" }, defaults: { isActive: true } })
        await database!.query('DROP TABLE "transformationConfigurationRevisions", "transformationConfigurations", "transformationExchangeRates"')
        await database!.query('ALTER TABLE "rawMaterialTransformations" DROP COLUMN "operationSnapshot"')
        const checks = rawMaterialTransformationChecks.filter(check => ["transformationConfigurations", "transformationExchangeRates"].includes(check.table))
        const inspect = await provision(sequelize, "inspect", databaseName, checks, assertSchemaReady)
        expect(inspect).toMatchObject({ needsSnapshotColumn: true, missingTables: expect.any(Array) })
        await provision(sequelize, "apply", databaseName, checks, assertSchemaReady)
        await provision(sequelize, "apply", databaseName, checks, assertSchemaReady)
        expect(await User.count()).toBe(1)
    })

    test("explicit revision activation adds only the cost-history schema to a previous database and is idempotent", async () => {
        const { provisionRevisions } = require("../../../../scripts/activate-transformation-revisions.cjs") as {
            provisionRevisions(db: typeof sequelize, mode: string, expectedDatabase: string, checks: readonly unknown[], verify: typeof assertSchemaReady): Promise<Record<string, unknown>>
        }
        await database!.query('DROP TABLE "rawMaterialTransformationRevisions", "transformationLineCapacities"')
        await database!.query('ALTER TABLE "rawMaterialTransformations" DROP COLUMN "revision"')
        expect(await provisionRevisions(sequelize, "inspect", databaseName, rawMaterialTransformationChecks, assertSchemaReady))
            .toMatchObject({ needsRevisionTable: true, needsRevisionColumn: true, needsLineCapacityTable: true,
                missingChecks: ["transformationLineCapacities_values_check", "rawMaterialTransformations_revision_check", "rawMaterialTransformationRevisions_values_check"] })
        // apply verifica al final que el esquema completo coincide con los modelos (assertSchemaReady).
        expect(await provisionRevisions(sequelize, "apply", databaseName, rawMaterialTransformationChecks, assertSchemaReady)).toMatchObject({ applied: true })
        expect(await provisionRevisions(sequelize, "apply", databaseName, rawMaterialTransformationChecks, assertSchemaReady))
            .toMatchObject({ applied: true, needsRevisionTable: false, needsRevisionColumn: false, needsLineCapacityTable: false, missingChecks: [], outdatedChecks: [] })
        expect(await User.count()).toBe(1)
    })

    // Escenario base: dos cuadrillas; la transformación A usa "template" en recepción y lavado; la B
    // usa solo "other". Mismo origen, salidas distintas.
    async function scenario() {
        const template = await service.save(undefined, input(), userId)
        const other = await service.save(undefined, { ...input(), code: "T-LD1-OTRA", displayName: "Otra cuadrilla" }, userId)
        const values: OperationConfigurationInput = { displayName: "Synthetic banana operation", sourceCode: "RAW-BAN", sourceName: "Raw banana", targetCode: "FROZEN-BAN", targetName: "Frozen banana",
            targetState: "frozen", expectedVersion: 0, isActive: true,
            stages: [{ stage: "reception", templateId: template.id },
                { stage: "washing", templateId: template.id, conversionPercentage: 80 }] }
        const valuesB: OperationConfigurationInput = { ...values, displayName: "Synthetic other crew", targetCode: "FROZEN-BAN-B", targetName: "Frozen banana B",
            stages: [{ stage: "reception", templateId: other.id }] }
        // El origen vive en su propio catálogo y se crea antes de configurar sus parámetros; las lb/h de
        // cada cuadrilla con ese origen, en el catálogo de rendimientos por línea.
        const source = await unprocessedRawMaterialService.create({ code: values.sourceCode, displayName: values.sourceName, costPerPound: 1, ingredientType: "fruit", yieldPercentage: 45 })
        const capacity = { unprocessedRawMaterialId: source.id, isActive: true }
        const receptionCapacity = await lineCapacityService.create({ ...capacity, templateId: template.id, stage: "reception", inputState: "raw_material", capacityLbPerHour: 20000 }, userId)
        await lineCapacityService.create({ ...capacity, templateId: template.id, stage: "washing", inputState: "washed", capacityLbPerHour: 12000 }, userId)
        await lineCapacityService.create({ ...capacity, templateId: other.id, stage: "reception", inputState: "raw_material", capacityLbPerHour: 10000 }, userId)
        const lbPerHour = (templateId: number, stage: string) => templateId === other.id ? 10000 : stage === "reception" ? 20000 : 12000
        const configuration = await configurations.save(undefined, values, userId)
        const configurationB = await configurations.save(undefined, valuesB, userId)
        await configurations.saveRate({ gtqPerUsd: 8, source: "Synthetic test rate", rateDate: "2020-01-01", expectedVersion: 0 }, userId)
        const operationOf = (config: { id: number }, rows: OperationConfigurationInput["stages"], targetCode: string): TransformationOperationInput => ({ mode: "current", configurationId: config.id,
            configurationRevision: 1, rateRevision: 1, sourceCode: values.sourceCode, targetCode,
            stages: rows.map(stage => ({ stage: stage.stage, templateRevision: 1, capacityLbPerHour: lbPerHour(stage.templateId, stage.stage), conversionPercentage: stage.conversionPercentage })) })
        const operation = operationOf(configuration, values.stages, values.targetCode)
        const transformationInput = { unprocessedCode: values.sourceCode, unprocessedName: values.sourceName, processedCode: values.targetCode, processedName: values.targetName,
            ingredientType: "fruit" as const, inputCostPerPound: 1, freightPerPound: 0, yieldPercentage: 45, costs: [], operation }
        const first = await transformations.createTransformation(transformationInput, userId)
        const second = await transformations.createTransformation({ ...transformationInput, processedCode: valuesB.targetCode, processedName: valuesB.targetName,
            operation: operationOf(configurationB, valuesB.stages, valuesB.targetCode) }, userId)
        const change = input()
        change.expectedVersion = 1
        change.positions[0].salaryMonthlyGtq = 5000
        change.changeReason = "Aumento de sueldo"
        return { template, values, configuration, operation, transformationInput, first, second, change, receptionCapacity }
    }

    test("a template salary change recalculates only the transformations that use it, updates the catalog and records why", async () => {
        const { template, values, configuration, operation, transformationInput, first, second, change, receptionCapacity } = await scenario()
        expect(first.operationSnapshot!.stages.map(stage => stage.equivalentLbPerHour)).toEqual([9000, 9600])
        expect(first.revision).toBe(1)
        const saved = await service.save(template.id, change, userId)
        expect(saved.recalculatedTransformations.map(row => row.transformationId)).toEqual([first.id])
        const reloaded = await transformations.getTransformationById(first.id)
        const hourly = String((await LaborTemplate.findByPk(template.id))!.hourlyCostGtq)
        // Solo cambia el Q/h de esa plantilla; capacidad, conversión y tasa guardada se conservan.
        expect(reloaded.operationSnapshot!.stages.map(stage => [stage.templateRevision, stage.hourlyCostGtq, stage.equivalentLbPerHour])).toEqual([[2, hourly, 9000], [2, hourly, 9600]])
        expect(reloaded.operationSnapshot!.rate).toEqual(first.operationSnapshot!.rate)
        expect(reloaded.directLaborCostUsd).toBeGreaterThan(first.directLaborCostUsd)
        expect(reloaded.rawMaterialCostUsd).toBe(first.rawMaterialCostUsd)
        expect(reloaded.revision).toBe(2)
        expect(Number((await RawMaterial.findByPk(first.processedRawMaterialId))!.costPerUnit)).toBe(reloaded.catalogCostPerPound)
        // La transformación que usa otra cuadrilla no se toca.
        const untouched = await transformations.getTransformationById(second.id)
        expect([untouched.processedCostUsd, untouched.revision]).toEqual([second.processedCostUsd, 1])
        const history = await RawMaterialTransformationRevision.findAll({ where: { transformationId: first.id }, order: [["revision", "ASC"]] })
        expect(history.map(row => [row.revision, row.trigger, row.createdByUserId])).toEqual([[1, "create", userId], [2, "labor_template", userId]])
        expect(history[1].reason).toBe("Cambio en plantilla T-LD1-REC (Recorte Excel), revisión 2")
        expect([Number(history[1].previousCatalogCostPerPound), Number(history[1].catalogCostPerPound)]).toEqual([first.catalogCostPerPound, reloaded.catalogCostPerPound])
        expect(history[1].triggerReference).toMatchObject({ templateId: template.id, templateRevision: 2 })
        expect(history[1].snapshot).toMatchObject({ source: { code: "RAW-BAN" }, results: { catalogCostPerPound: String(reloaded.catalogCostPerPound) } }) // texto exacto (reauditoría 3)

        // Tasa y parámetros todavía NO recalculan solos (decisión pendiente).
        // 8 -> 9 es un salto de 12.5 %: el guardado exige la confirmación explícita del usuario.
        await configurations.saveRate({ gtqPerUsd: 9, source: "New synthetic rate", rateDate: "2020-01-02", expectedVersion: 1, confirmLargeChange: true }, userId)
        await configurations.save(configuration.id, { ...values, expectedVersion: 1, stages: values.stages.map(stage => stage.stage === "washing" ? { ...stage, conversionPercentage: 50 } : stage) }, userId)
        expect((await transformations.getTransformationById(first.id)).processedCostUsd).toBe(reloaded.processedCostUsd)
        const manual = await transformations.recalculateTransformation(first.id, userId)
        expect([manual.directLaborCostUsd, manual.revision]).toEqual([reloaded.directLaborCostUsd, 3])

        // Un formulario abierto antes del recálculo (revisión 1) ya no puede guardar encima.
        const savedOperation = { ...operation, mode: "saved" as const, savedTransformationId: first.id }
        await expect(transformations.updateTransformation(first.id, { ...transformationInput, expectedRevision: 1, operation: savedOperation }, userId))
            .rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_transformation_version_conflict" })
        // Las lb/h viven en el catálogo de rendimientos por línea: cambiar el de recepción recalcula la
        // transformación (Q/h, conversión y tasa guardados se conservan) y deja su motivo en el historial.
        const capacityChange = await lineCapacityService.update(receptionCapacity.id, { inputState: "raw_material", capacityLbPerHour: 10000, isActive: true, expectedVersion: 1 }, userId)
        expect([capacityChange.recalculatedTransformations, capacityChange.revision, capacityChange.transformationCount]).toEqual([1, 2, 1])
        const adjusted = await transformations.getTransformationById(first.id)
        expect(adjusted.operationSnapshot!.stages.map(stage => [stage.capacityLbPerHour, stage.equivalentLbPerHour])).toEqual([[10000, 4500], [12000, 9600]])
        expect(adjusted.operationSnapshot!.rate.gtqPerUsd).toBe(first.operationSnapshot!.rate.gtqPerUsd)
        expect(adjusted.operationSnapshot!.stages[0].hourlyCostGtq).toBe(hourly)
        expect(adjusted.revision).toBe(4)
        const capacityHistory = await RawMaterialTransformationRevision.findOne({ where: { transformationId: first.id, revision: 4 } })
        expect([capacityHistory!.trigger, capacityHistory!.reason]).toEqual(["line_capacity", "Cambio de rendimiento de T-LD1-REC (reception) con RAW-BAN: 20000 lb/h → 10000 lb/h"])
        expect((await transformations.getTransformationById(second.id)).revision).toBe(1)
        // El modo guardado nunca acepta lb/h escritas a mano ni desactualizadas.
        const savedStages = operation.stages.map(stage => ({ ...stage, templateRevision: 2 }))
        await expect(transformations.updateTransformation(first.id, { ...transformationInput, expectedRevision: 4, operation: { ...savedOperation, stages: savedStages } }, userId))
            .rejects.toMatchObject({ statusCode: 409 })
        const kept = await transformations.updateTransformation(first.id, { ...transformationInput, expectedRevision: 4, operation: { ...savedOperation,
            stages: savedStages.map((stage, index) => index === 0 ? { ...stage, capacityLbPerHour: 10000 } : stage) } }, userId)
        expect(kept.operationSnapshot!.stages.map(stage => stage.equivalentLbPerHour)).toEqual([4500, 9600])
        // Desactivar un rendimiento que usa una configuración activa no se permite.
        await expect(lineCapacityService.update(receptionCapacity.id, { inputState: "raw_material", capacityLbPerHour: 10000, isActive: false, expectedVersion: 2 }, userId))
            .rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_line_capacity_in_use" })
        expect(await TransformationConfigurationRevision.count()).toBe(3)
        await expect(transformations.previewTransformation(transformationInput)).rejects.toMatchObject({ statusCode: 409 })
    })

    test("route + processed raw material in one transaction: same cost as the transformation form, preview writes nothing, failures roll back", async () => {
        const { values, configuration, first } = await scenario()
        const renamed = "Banana route v2"
        const body = (expectedVersion: number, expectedTransformationRevision?: number, displayName = renamed) => ({ route: { ...values, displayName, expectedVersion },
            output: { processedName: values.targetName, ingredientType: "fruit" as const, freightPerPound: 0, costs: [], expectedTransformationRevision } })
        // Vista previa: mismo número exacto que la transformación creada con el formulario, y no guarda nada.
        const preview = await productionRouteOutputService.preview(configuration.id, body(1, first.revision), userId) as { calculation: { processedCostUsd: number; catalogCostPerPound: number }; existingTransformation: { id: number; revision: number } }
        expect(preview.calculation.processedCostUsd).toBe(first.processedCostUsd)
        expect(preview.calculation.catalogCostPerPound).toBe(first.catalogCostPerPound)
        expect(preview.existingTransformation).toEqual({ id: first.id, revision: first.revision })
        expect((await configurations.get(configuration.id)).revision).toBe(1)
        expect((await transformations.getTransformationById(first.id)).revision).toBe(first.revision)
        // Guardar con un cambio en la ruta: ruta y transformación avanzan juntas, con el mismo costo y su motivo en el historial.
        const saved = await productionRouteOutputService.save(configuration.id, body(1, first.revision), userId)
        expect([saved.unchanged, saved.route.revision, saved.transformation.id, saved.transformation.revision]).toEqual([false, 2, first.id, 2])
        expect(saved.transformation.processedCostUsd).toBe(first.processedCostUsd)
        expect(saved.previousCatalogCostPerPound).toBe(first.catalogCostPerPound)
        expect(Number((await RawMaterial.findByPk(first.processedRawMaterialId))!.costPerUnit)).toBe(first.catalogCostPerPound)
        const history = await transformations.listTransformationRevisions(first.id)
        expect(history.map(row => [row.revision, row.trigger, row.reason])).toEqual([[2, "update", `Actualizada desde la ruta ${renamed}`], [1, "create", expect.any(String)]])
        expect(history[0]).toMatchObject({ previousCatalogCostPerPound: first.catalogCostPerPound, catalogCostPerPound: first.catalogCostPerPound, createdByName: expect.any(String) })
        // Guardar otra vez sin cambios: no crea versiones nuevas de la ruta ni de la transformación (ni historial vacío).
        const same = await productionRouteOutputService.save(configuration.id, body(2, 2), userId)
        expect([same.unchanged, same.route.revision, same.transformation.revision, same.transformation.processedCostUsd]).toEqual([true, 2, 2, first.processedCostUsd])
        expect(await TransformationConfigurationRevision.count({ where: { configurationId: configuration.id } })).toBe(2)
        expect(await RawMaterialTransformationRevision.count({ where: { transformationId: first.id } })).toBe(2)
        // La versión vieja de la transformación se rechaza aunque no haya cambios.
        await expect(productionRouteOutputService.save(configuration.id, body(2, 1), userId)).rejects.toMatchObject({ statusCode: 409 })
        // Un concepto nuevo en "Otros" (sin tocar la ruta) también es un cambio: nueva revisión de la transformación.
        const withConcept = await productionRouteOutputService.save(configuration.id, { ...body(2, 2), output: { ...body(2, 2).output, costs: [{ category: "other", conceptName: "Etiqueta", amount: 0.01, costBasis: "per_processed_pound" }] } }, userId)
        expect([withConcept.unchanged, withConcept.route.revision, withConcept.transformation.revision]).toEqual([false, 2, 3])
        await productionRouteOutputService.save(configuration.id, body(2, 3), userId)
        // Versión de la transformación desactualizada: 409 y la ruta tampoco se guarda.
        await expect(productionRouteOutputService.save(configuration.id, body(2, 1, "Banana route v3"), userId)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_transformation_version_conflict" })
        expect((await configurations.get(configuration.id)).revision).toBe(2)
        // Falla al escribir el historial: no queda nada a medias.
        const failure = jest.spyOn(RawMaterialTransformationRevision, "create").mockRejectedValueOnce(new Error("synthetic history failure"))
        await expect(productionRouteOutputService.save(configuration.id, body(2, 4, "Banana route v3"), userId)).rejects.toThrow("synthetic history failure")
        failure.mockRestore()
        expect((await configurations.get(configuration.id)).revision).toBe(2)
        expect((await transformations.getTransformationById(first.id)).revision).toBe(4)
        // Salida nueva: crea la MP procesada desde la ruta, con el costo y la recuperación del catálogo de origen.
        const created = await productionRouteOutputService.save(undefined, { route: { ...values, displayName: "New route", targetCode: "FROZEN-BAN-NEW", targetName: "Frozen banana new", expectedVersion: 0 },
            output: { processedName: "Frozen banana new", ingredientType: "fruit", freightPerPound: 0.05, costs: [] } }, userId)
        expect(created.transformation.processedCostUsd).toBeGreaterThan(first.processedCostUsd)
        expect(created.transformation.operationSnapshot!.stages).toHaveLength(2)
        expect((await RawMaterial.findOne({ where: { code: "FROZEN-BAN-NEW" } }))!.costPerUnit).not.toBeNull()
        // Una ruta inactiva no puede publicar costo.
        await expect(productionRouteOutputService.save(configuration.id, { ...body(2, 4), route: { ...values, expectedVersion: 2, isActive: false } }, userId))
            .rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_configuration_inactive" })
    })

    test.each([
        ["R6-A", "33333.333333333333", "33334.333333333333"],
        ["R6-B", "99999.123456789012", "100000.123456789012"],
    ])("R6: route preview, unchanged save and real changes preserve the exact source cost (%s)", async (code, storedCost, changedCost) => {
        // Origen existente válido a 12 decimales: se prepara como texto para conservar todas sus cifras.
        const source = await UnprocessedRawMaterial.create({ code, displayName: "Origen preciso R6", costPerPound: storedCost as unknown as number, yieldPercentage: 100 })
        const template = await service.save(undefined, { ...input(), code: "R6-EQUIP", displayName: "Equipo R6",
            resourceType: "equipment", benefits: [], positions: [] }, userId)
        expect(Number((await LaborTemplate.findByPk(template.id))!.hourlyCostGtq)).toBe(0)
        await lineCapacityService.create({ unprocessedRawMaterialId: source.id as number, templateId: template.id,
            stage: "freezing", inputState: "raw_material", capacityLbPerHour: 1000, isActive: true }, userId)
        await configurations.saveRate({ gtqPerUsd: 8, source: "R6", rateDate: "2020-01-01", expectedVersion: 0 }, userId)
        const body: ProductionRouteOutputInput = {
            route: { displayName: "Ruta precisa R6", sourceCode: code, sourceName: source.displayName,
                targetCode: `${code}-OUT`, targetName: "Salida R6", targetState: "frozen", isActive: true, expectedVersion: 0,
                stages: [{ stage: "freezing", templateId: template.id }] },
            output: { processedName: "Salida R6", ingredientType: "other", freightPerPound: 0, costs: [] },
        }
        const sqlCosts = async (id: number) => (await database!.query(`SELECT t."inputCostUsdPerPound"::text AS "inputCost",
            t."processedCostUsd"::text AS "processedCost", r."costPerUnit"::text AS catalog
            FROM "rawMaterialTransformations" t JOIN "rawMaterials" r ON r.id = t."processedRawMaterialId" WHERE t.id = ${id}`)).rows[0]
        const preview = await productionRouteOutputService.preview(undefined, body, userId) as { calculation: { exact: { processedCostUsd: string } } }
        expect(await RawMaterial.count()).toBe(0)
        const saved = await productionRouteOutputService.save(undefined, body, userId)
        expect(await sqlCosts(saved.transformation.id)).toEqual({ inputCost: storedCost, processedCost: storedCost, catalog: storedCost })
        expect(preview.calculation.exact.processedCostUsd).toBe(storedCost)

        const sameBody: ProductionRouteOutputInput = { route: { ...body.route, expectedVersion: saved.route.revision },
            output: { ...body.output, expectedTransformationRevision: saved.transformation.revision } }
        const same = await productionRouteOutputService.save(saved.route.id, sameBody, userId)
        expect([same.unchanged, same.route.revision, same.transformation.revision]).toEqual([true, saved.route.revision, saved.transformation.revision])
        expect(await RawMaterialTransformationRevision.count({ where: { transformationId: saved.transformation.id } })).toBe(1)
        expect(await TransformationConfigurationRevision.count({ where: { configurationId: saved.route.id } })).toBe(1)
        expect(await sqlCosts(saved.transformation.id)).toEqual({ inputCost: storedCost, processedCost: storedCost, catalog: storedCost })

        const changedBody: ProductionRouteOutputInput = { ...sameBody, output: { ...sameBody.output,
            costs: [{ category: "other", conceptName: "Cambio real R6", amount: 1, costBasis: "per_processed_pound" }] } }
        const changedPreview = await productionRouteOutputService.preview(saved.route.id, changedBody, userId) as { calculation: { exact: { processedCostUsd: string } } }
        expect(changedPreview.calculation.exact.processedCostUsd).toBe(changedCost)
        expect(await RawMaterialTransformationRevision.count({ where: { transformationId: saved.transformation.id } })).toBe(1)
        const changed = await productionRouteOutputService.save(saved.route.id, changedBody, userId)
        expect([changed.unchanged, changed.route.revision, changed.transformation.revision]).toEqual([false, saved.route.revision, saved.transformation.revision + 1])
        expect(await sqlCosts(saved.transformation.id)).toEqual({ inputCost: storedCost, processedCost: changedCost, catalog: changedCost })
        expect(await RawMaterialTransformationRevision.count({ where: { transformationId: saved.transformation.id } })).toBe(2)
        expect(await TransformationConfigurationRevision.count({ where: { configurationId: saved.route.id } })).toBe(1)
    })

    // Hoja técnica fila 16: Túnel 1, 376.96 kW por hora × Q 1.39723975/kWh = Q 526.70349616 por hora, en la
    // plantilla de la cuadrilla que opera el túnel.
    test("template energy (kW × tariff per hour) is spread over the line lb/h into Other, recalculates on save and can be removed", async () => {
        const { template, first, second, change } = await scenario()
        const withEnergy = await service.save(template.id, { ...change, energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 } }, userId)
        expect(withEnergy.recalculatedTransformations.map(row => row.transformationId)).toEqual([first.id])
        expect(withEnergy).toMatchObject({ energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 } })
        const reloaded = await transformations.getTransformationById(first.id)
        // Recepción 20,000 lb/h en materia prima (recuperación 45 %) → 9,000; lavado 12,000 × 80 % → 9,600.
        expect(reloaded.operationSnapshot!.stages.map(stage => [stage.energy?.hourlyCostGtq, stage.energyCostGtqPerPound])).toEqual([
            ["526.70349616", Number((526.70349616 / 9000).toFixed(12))], ["526.70349616", Number((526.70349616 / 9600).toFixed(12))]])
        const energyUsd = (526.70349616 / 9000 + 526.70349616 / 9600) / 8
        expect(reloaded.otherCostUsd).toBeCloseTo(first.otherCostUsd + energyUsd, 10)
        expect(Number((await RawMaterial.findByPk(first.processedRawMaterialId))!.costPerUnit)).toBe(reloaded.catalogCostPerPound)
        expect((await transformations.getTransformationById(second.id)).revision).toBe(1)
        const history = await RawMaterialTransformationRevision.findOne({ where: { transformationId: first.id, revision: 2 } })
        expect([history!.trigger, history!.triggerReference]).toEqual(["labor_template", expect.objectContaining({ energyHourlyCostGtq: "526.70349616" })])
        expect((await service.list({ page: 1, limit: 20 })).data.find(row => row.id === template.id)?.energyHourlyCostGtq).toBe(526.70349616)
        // Sin energía: se quita de las etapas y Otros vuelve al valor anterior.
        const removed = await service.save(template.id, { ...change, expectedVersion: 2, energy: null }, userId)
        expect(removed.recalculatedTransformations).toHaveLength(1)
        const back = await transformations.getTransformationById(first.id)
        expect(back.operationSnapshot!.stages.every(stage => stage.energy === undefined)).toBe(true)
        expect(back.otherCostUsd).toBe(first.otherCostUsd)
        // El CHECK de la base rechaza kW sin tarifa o kW en cero aunque alguien escriba directo.
        await expect(LaborTemplate.update({ energyPowerKw: 0, energyRateGtqPerKwh: 1 }, { where: { id: template.id } })).rejects.toThrow()
        await expect(LaborTemplate.update({ energyPowerKw: 10, energyRateGtqPerKwh: null }, { where: { id: template.id } })).rejects.toThrow()
    })

    test("equipment depreciation (straight line) goes to Other like energy; an equipment template has no crew", async () => {
        const { template, first, change } = await scenario()
        // (Q500,000 − Q50,000) × 20 % ÷ 4,400 h = Q20.454545454545/h.
        const depreciation = { category: "machinery_vehicles" as const, assetCostGtq: 500000, residualValueGtq: 50000, annualRatePercent: 20, hoursPerYear: 4400 }
        const saved = await service.save(template.id, { ...change, depreciation }, userId)
        expect(saved.recalculatedTransformations.map(row => row.transformationId)).toEqual([first.id])
        const reloaded = await transformations.getTransformationById(first.id)
        expect(reloaded.operationSnapshot!.stages.map(stage => [stage.depreciation?.hourlyCostGtq, stage.depreciationCostGtqPerPound])).toEqual([
            ["20.454545454545", Number((20.454545454545 / 9000).toFixed(12))], ["20.454545454545", Number((20.454545454545 / 9600).toFixed(12))]])
        expect(reloaded.otherCostUsd).toBeCloseTo(first.otherCostUsd + (20.454545454545 / 9000 + 20.454545454545 / 9600) / 8, 10)
        const history = await RawMaterialTransformationRevision.findOne({ where: { transformationId: first.id, revision: 2 } })
        expect(history!.triggerReference).toEqual(expect.objectContaining({ depreciationHourlyCostGtq: "20.454545454545" }))
        expect((await service.list({ page: 1, limit: 20 })).data.find(row => row.id === template.id)).toMatchObject({ resourceType: "labor", depreciationHourlyCostGtq: 20.454545454545 })

        // Plantilla de Equipo (CONG-IQ1): sin puestos, mano de obra Q0, energía y depreciación.
        const equipment = await service.save(undefined, { ...input(), code: "CONG-IQ1", displayName: "Plantilla Línea Directa 1 Túnel", resourceType: "equipment", positions: [],
            energy: { powerKw: 376.96, energyRateGtqPerKwh: 1.39723975 }, depreciation }, userId)
        const row = (await LaborTemplate.findByPk(equipment.id))!
        expect([row.resourceType, row.includedPositions, Number(row.hourlyCostGtq)]).toEqual(["equipment", 0, 0])
        await expect(service.save(undefined, { ...input(), code: "CONG-IQ2", resourceType: "equipment" }, userId)).rejects.toThrow()
        // Los CHECK de la base protegen la regla aunque alguien escriba directo.
        await expect(LaborTemplate.update({ includedPositions: 3 }, { where: { id: equipment.id } })).rejects.toThrow()
        await expect(LaborTemplate.update({ depreciationResidualValueGtq: 600000 }, { where: { id: equipment.id } })).rejects.toThrow()
        await expect(LaborTemplate.update({ depreciationCategory: "vehicles" }, { where: { id: equipment.id } })).rejects.toThrow()
        await expect(LaborTemplate.update({ depreciationHoursPerYear: null }, { where: { id: equipment.id } })).rejects.toThrow()
    })

    test("a template recalculation that fails leaves the template, every transformation and the catalog untouched", async () => {
        const { template, first, change } = await scenario()
        const failure = jest.spyOn(RawMaterial, "update").mockRejectedValueOnce(new Error("synthetic catalog failure"))
        try { await expect(service.save(template.id, change, userId)).rejects.toThrow("synthetic catalog failure") } finally { failure.mockRestore() }
        expect((await LaborTemplate.findByPk(template.id))!.revision).toBe(1)
        const reloaded = await transformations.getTransformationById(first.id)
        expect([reloaded.processedCostUsd, reloaded.revision, reloaded.operationSnapshot!.stages[0].templateRevision]).toEqual([first.processedCostUsd, 1, 1])
        expect(Number((await RawMaterial.findByPk(first.processedRawMaterialId))!.costPerUnit)).toBe(first.catalogCostPerPound)
        expect(await RawMaterialTransformationRevision.count({ where: { trigger: "labor_template" } })).toBe(0)
        // Una plantilla nueva (sin transformaciones) o una desactivada no recalculan nada.
        expect((await service.save(undefined, { ...input(), code: "T-NUEVA" }, userId)).recalculatedTransformations).toEqual([])
        expect((await service.save(template.id, { ...change, isActive: false }, userId)).recalculatedTransformations).toEqual([])
        expect((await transformations.getTransformationById(first.id)).revision).toBe(1)
    })

    test("a template save and a transformation edit at the same time serialize without deadlock", async () => {
        const { template, operation, transformationInput, first, change } = await scenario()
        const edit = transformations.updateTransformation(first.id, { ...transformationInput, expectedRevision: 1, freightPerPound: 0.01,
            operation: { ...operation, mode: "saved", savedTransformationId: first.id } }, userId)
        const results = await Promise.allSettled([edit, service.save(template.id, change, userId)])
        for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject({ statusCode: 409 })
        // Gane quien gane, la plantilla quedó en la revisión 2 o la edición se rechazó por versión, nunca un deadlock.
        expect(results[1].status).toBe("fulfilled")
        const reloaded = await transformations.getTransformationById(first.id)
        expect(reloaded.operationSnapshot!.stages[0].templateRevision).toBe(2)
    })

    test("output selector: only active configurations of the chosen source, grouped by output, with catalog data and existing transformation", async () => {
        const template = await service.save(undefined, input(), userId)
        const stage = { stage: "reception" as const, templateId: template.id }
        const configure = (displayName: string, sourceCode: string, targetCode: string, targetName: string, isActive = true) => configurations.save(undefined, {
            displayName, sourceCode, sourceName: "Piña MD2", targetCode, targetName, targetState: "trimmed", expectedVersion: 0, isActive, stages: [stage] }, userId)
        // Los parámetros solo aceptan orígenes del catálogo y guardan su código y nombre tal como están allí.
        for (const source of [await unprocessedRawMaterialService.create({ code: "PIN-MD2", displayName: "PIÑA MD2", costPerPound: 0.3, ingredientType: "fruit", yieldPercentage: 40 }),
            await unprocessedRawMaterialService.create({ code: "BAN-001", displayName: "BANANO", costPerPound: 0.1, ingredientType: "fruit", yieldPercentage: 45 })]) {
            await lineCapacityService.create({ unprocessedRawMaterialId: source.id, templateId: template.id, stage: "reception", inputState: "raw_material", capacityLbPerHour: 20000, isActive: true }, userId)
        }
        await expect(configure("Sin origen", "PIN-MD3", "PCS-X", "No existe")).rejects.toMatchObject({ statusCode: 422, key: "errors.transformation_source_not_found" })
        await configure("Línea A", "PIN-MD2", "PCS-CUADRADO", "Piña corte cuadrado")
        const typedLowerCase = await configure("Línea B", "pin-md2", "pcs-cuadrado", "Piña corte cuadrado")
        expect(typedLowerCase).toMatchObject({ sourceCode: "PIN-MD2", sourceName: "PIÑA MD2" })
        const triangle = await configure("Línea triángulo", "PIN-MD2", "PCS-TRIANGULO", "Piña corte triángulo")
        await configure("Retirada", "PIN-MD2", "PCS-VIEJO", "Corte retirado", false)
        await configure("Otro origen", "BAN-001", "BAN-P", "Banano procesado")
        // PCS-TRIANGULO ya existe en el catálogo (creada a mano) sin transformación.
        const manual = await rawMaterialService.createRawMaterial({ code: "PCS-TRIANGULO", displayName: "PIÑA TRIÁNGULO", ingredientType: "fruit", costPerUnit: 0.5,
            translations: { en: { displayName: "PINEAPPLE TRIANGLE" } } })
        const outputs = await transformationOutputService.outputsForSource(" pin-md2 ")
        expect(outputs.map(row => [row.targetCode, row.configurations.map(item => item.displayName)])).toEqual([
            ["PCS-CUADRADO", ["Línea A", "Línea B"]], ["PCS-TRIANGULO", ["Línea triángulo"]],
        ])
        expect(outputs[0]).toMatchObject({ targetStates: ["trimmed"], catalog: null, transformationId: null })
        expect(outputs[1]).toMatchObject({ catalog: { rawMaterialId: manual.id, displayNameEn: "PINEAPPLE TRIANGLE", ingredientType: "fruit" }, transformationId: null })
        expect(await transformationOutputService.outputsForSource("SIN-CONFIG")).toEqual([])

        // Vincular la salida existente: la transformación toma ese mismo registro y su costo.
        await configurations.saveRate({ gtqPerUsd: 8, source: "Synthetic test rate", rateDate: "2020-01-01", expectedVersion: 0 }, userId)
        const linkInput = { unprocessedCode: "PIN-MD2", processedCode: "pcs-triangulo", processedName: "PIÑA TRIÁNGULO", processedNameEn: "PINEAPPLE TRIANGLE",
            ingredientType: "fruit" as const, inputCostPerPound: 0.3, freightPerPound: 0, yieldPercentage: 40, costs: [], operation: { mode: "current" as const,
                configurationId: triangle.id, configurationRevision: 1, rateRevision: 1, sourceCode: "PIN-MD2", targetCode: "PCS-TRIANGULO",
                stages: [{ stage: "reception" as const, templateRevision: 1, capacityLbPerHour: 20000, conversionPercentage: 50 }] } }
        await expect(transformations.createTransformation(linkInput, userId)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_code_already_exists" })
        const linked = await transformations.createTransformation({ ...linkInput, linkExistingRawMaterial: true }, userId)
        expect(linked.processedRawMaterialId).toBe(manual.id)
        expect(linked.processedCode).toBe("PCS-TRIANGULO")
        expect(await RawMaterial.count()).toBe(1)
        expect(Number((await RawMaterial.findByPk(manual.id))!.costPerUnit)).toBe(linked.catalogCostPerPound)
        expect((await transformationOutputService.outputsForSource("PIN-MD2"))[1].transformationId).toBe(linked.id)
        await expect(transformations.createTransformation({ ...linkInput, linkExistingRawMaterial: true }, userId)).rejects.toMatchObject({ statusCode: 409, key: "errors.raw_material_transformation_exists" })
    })

    test("configuration snapshot failures roll back changes and concurrent edits reject stale versions", async () => {
        const template = await service.save(undefined, input(), userId)
        const values: OperationConfigurationInput = { displayName: "Synthetic", sourceCode: "RAW", sourceName: "Raw", targetCode: "OUT", targetName: "Out", targetState: "frozen", expectedVersion: 0, isActive: true,
            stages: [{ stage: "reception", templateId: template.id }] }
        const source = await unprocessedRawMaterialService.create({ code: "RAW", displayName: "Raw", costPerPound: 1, ingredientType: "fruit", yieldPercentage: 70 })
        await lineCapacityService.create({ unprocessedRawMaterialId: source.id, templateId: template.id, stage: "reception", inputState: "raw_material", capacityLbPerHour: 1000, isActive: true }, userId)
        const first = await configurations.save(undefined, values, userId)
        // Guardar sin cambios no crea versión; un cambio real sí.
        expect((await configurations.save(first.id, { ...values, expectedVersion: 1 }, userId)).revision).toBe(1)
        const change = { ...values, displayName: "Synthetic v2", expectedVersion: 1 }
        const failure = jest.spyOn(TransformationConfigurationRevision, "create").mockRejectedValueOnce(new Error("synthetic operation history failure"))
        try { await expect(configurations.save(first.id, change, userId)).rejects.toThrow("synthetic operation history failure") } finally { failure.mockRestore() }
        expect((await configurations.list())[0].revision).toBe(1)
        const results = await Promise.allSettled([configurations.save(first.id, change, userId), configurations.save(first.id, change, userId)])
        expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
        expect((results.find(result => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409 })
    })

    test("an error in the last HR salary row prevents every template from being saved", async () => {
        const workbook = await loadWorkbookFromBuffer(await hrWorkbook())
        const salaries = workbook.getWorksheet("Sueldos")!
        salaries.getRow(salaries.rowCount).getCell(4).value = null
        const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
        const preview = await laborImportService.plan(buffer)
        expect(preview.summary.errors).toBeGreaterThan(0)
        await expect(laborImportService.confirm(buffer, preview.previewHash, userId)).rejects.toMatchObject({ name: "BulkImportError" })
        expect(await LaborTemplate.count()).toBe(0)
        expect(await LaborTemplatePosition.count()).toBe(0)
        expect(await LaborTemplateRevision.count()).toBe(0)
    })

    test("repacking: one throughput per presentation plus a single general one, real CHECKs and the quote line", async () => {
        const template = await service.save(undefined, { ...input(), code: "REEMPAQUE", displayName: "Plantilla Reempaque" }, userId)
        await configurations.saveRate({ gtqPerUsd: 8, source: "Synthetic test rate", rateDate: "2020-01-01", expectedVersion: 0 }, userId)
        const presentation = await Presentation.create({ displayLabel: `Synthetic repack ${Date.now()}`, netWeightGrams: 453.592 })
        try {
            const general = await repackingCapacityService.create({ templateId: template.id, presentationId: null, capacityLbPerHour: 2000, isProvisional: true, isActive: true }, userId)
            await expect(repackingCapacityService.create({ templateId: template.id, presentationId: null, capacityLbPerHour: 1000, isProvisional: true, isActive: true }, userId))
                .rejects.toMatchObject({ statusCode: 409, key: "errors.repacking_capacity_exists" })
            await expect(RepackingCapacity.update({ capacityLbPerHour: 0 }, { where: { id: general.id } })).rejects.toThrow()
            // Sin rendimiento propio la presentación usa el general; con uno propio, el suyo.
            const fromGeneral = await buildRepackingLine(presentation.id as number, 453.592, 4000)
            expect([fromGeneral.capacityId, fromGeneral.presentationId, fromGeneral.capacityLbPerHour, fromGeneral.isProvisional]).toEqual([general.id, null, 2000, true])
            const own = await repackingCapacityService.create({ templateId: template.id, presentationId: presentation.id as number, capacityLbPerHour: 1000, isProvisional: false, isActive: true }, userId)
            const line = await buildRepackingLine(presentation.id as number, 453.592, 4000)
            // 4,000 lb ÷ 1,000 lb/h = 4 h × Q/h de la plantilla ÷ 8
            expect(line.capacityId).toBe(own.id)
            expect(line.lineTotal).toBeCloseTo(Number(template.calculation.total.hourlyGtq) * 4 / 8, 3)
            expect((await repackingCapacityService.list()).map(row => row.presentation?.id ?? null)).toEqual([null, presentation.id])
        } finally {
            await RepackingCapacity.destroy({ where: {} })
            await presentation.destroy()
        }
    })

    test("origin CHECK: plant or imported, an imported raw material only keeps its cost per pound; SKU routes are closed", async () => {
        const imported = await rawMaterialService.createRawMaterial({ code: "PIN-IMP", displayName: "PIÑA IMPORTADA", ingredientType: "fruit", costPerUnit: 1.01, origin: "imported" })
        expect([imported.origin, Number(imported.costPerUnit)]).toEqual(["imported", 1.01])
        await expect(RawMaterial.update({ origin: "other" as never }, { where: { id: imported.id } })).rejects.toThrow()
        const back = await rawMaterialService.updateRawMaterial(imported.id, { code: "PIN-IMP", costPerUnit: 0.9, origin: "plant" })
        expect([back.origin, Number(back.costPerUnit)]).toEqual(["plant", 0.9])
        const [check] = await sequelize.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'productVariants_fulfillmentRoute_check'`) as [{ def: string }[], unknown]
        expect(check[0].def).toContain("direct")
    })
})
