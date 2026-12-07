jest.mock("../config/env", () => ({ env: {
    databaseUrl: "postgres://synthetic:synthetic@127.0.0.1:1/unused", nodeEnv: "test", dbSyncAlter: false,
} }))
jest.mock("./schemaReadiness", () => ({ assertDatabaseReady: jest.fn(), assertApplicationRole: jest.fn(), assertPostgresCapabilities: jest.fn(), SchemaCompatibilityError: class extends Error {} }))
jest.mock("./developmentSync", () => ({synchronizeDevelopment:jest.fn()}))
jest.mock("./schemaSync", () => ({synchronizeSchema:jest.fn()}))
jest.mock("./seeders",()=>({runSeeders:jest.fn()}))
import { runSeeders } from "./seeders"
import { synchronizeDevelopment } from "./developmentSync"
import { synchronizeSchema } from "./schemaSync"
import sequelize, { connectDB } from "./connection"
import { env } from "../config/env"
import { assertApplicationRole, assertDatabaseReady, assertPostgresCapabilities } from "./schemaReadiness"

const configuration = env as unknown as { nodeEnv: string; dbSyncAlter: boolean; databaseRolePolicy?: "owner" | "restricted" }
const exitSignal = new Error("simulated process exit")
beforeEach(() => {
    delete process.env.npm_lifecycle_event
    jest.mocked(synchronizeDevelopment).mockReset().mockResolvedValue(undefined)
    jest.mocked(synchronizeSchema).mockReset().mockResolvedValue(undefined)
    jest.mocked(runSeeders).mockReset().mockResolvedValue(undefined)
    configuration.dbSyncAlter = false
    configuration.nodeEnv = "test"
    configuration.databaseRolePolicy = "restricted"
    jest.spyOn(sequelize, "authenticate").mockResolvedValue(undefined)
    jest.spyOn(sequelize, "sync").mockResolvedValue(sequelize)
    jest.spyOn(sequelize, "query").mockResolvedValue([] as never)
    jest.spyOn(sequelize, "transaction").mockImplementation((async (_options: unknown, callback: any) => callback({ id: "readonly-fixture" })) as never)
    jest.spyOn(console, "error").mockImplementation(() => {})
    jest.spyOn(console, "log").mockImplementation(() => {})
    jest.spyOn(console, "warn").mockImplementation(() => {})
    jest.spyOn(process, "exit").mockImplementation(() => { throw exitSignal })
    jest.mocked(assertDatabaseReady).mockReset().mockResolvedValue(undefined)
    jest.mocked(assertApplicationRole).mockReset().mockResolvedValue(undefined)
    jest.mocked(assertPostgresCapabilities).mockReset().mockResolvedValue(undefined)
})
afterEach(() => jest.restoreAllMocks())
afterAll(async () => { await sequelize.close() })
test.each(["test", "production"])("DB_SYNC_ALTER=true in %s runs the additive sync, then seeders, then the read-only verification", async mode => {
    configuration.nodeEnv = mode
    configuration.dbSyncAlter = true
    configuration.databaseRolePolicy = "owner"
    await connectDB()
    expect(synchronizeSchema).toHaveBeenCalledWith(sequelize)
    expect(runSeeders).toHaveBeenCalledWith(sequelize)
    expect(synchronizeDevelopment).not.toHaveBeenCalled()
    expect(jest.mocked(synchronizeSchema).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(runSeeders).mock.invocationCallOrder[0])
    expect(assertApplicationRole).toHaveBeenCalledWith(expect.any(Object), "owner")
    // Nunca alter:true destructivo fuera de npm run dev.
    expect(sequelize.sync).not.toHaveBeenCalled()
    expect(process.exit).not.toHaveBeenCalled()
})
test("DB_SYNC_ALTER=true with a restricted role is rejected before connecting", async () => {
    configuration.nodeEnv = "production"
    configuration.dbSyncAlter = true
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(sequelize.authenticate).not.toHaveBeenCalled()
    expect(synchronizeSchema).not.toHaveBeenCalled()
    expect(JSON.stringify(jest.mocked(console.error).mock.calls)).toContain("DB_ROLE_POLICY=owner")
})
test("a failed additive sync stops startup without seeding", async () => {
    configuration.nodeEnv = "production"
    configuration.dbSyncAlter = true
    configuration.databaseRolePolicy = "owner"
    jest.mocked(synchronizeSchema).mockRejectedValueOnce({ original: { code: "42501" }, message: "private-detail" })
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(runSeeders).not.toHaveBeenCalled()
    expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain("private-detail")
})

test("npm run dev synchronizes only development and does not require empty-database bootstrap",async()=>{
    configuration.nodeEnv="development"
    process.env.npm_lifecycle_event="dev"
    await connectDB()
    expect(synchronizeDevelopment).toHaveBeenCalledWith(sequelize,"development")
    expect(runSeeders).toHaveBeenCalledWith(sequelize)
    expect(jest.mocked(synchronizeDevelopment).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(runSeeders).mock.invocationCallOrder[0])
    expect(assertDatabaseReady).not.toHaveBeenCalled()
})

test("development reports a PostgreSQL lock without revealing driver details or running seeders",async()=>{
    configuration.nodeEnv="development"
    process.env.npm_lifecycle_event="dev"
    jest.mocked(synchronizeDevelopment).mockRejectedValueOnce({original:{code:'55P03'},message:'private-password'})
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(runSeeders).not.toHaveBeenCalled()
    const diagnostic=JSON.stringify(jest.mocked(console.error).mock.calls)
    expect(diagnostic).toContain('55P03')
    expect(diagnostic).toContain('bloqueo')
    expect(diagnostic).not.toContain('private-password')
})

test("invalid administrator credentials explain the seed rollback without exposing the password",async()=>{
    configuration.nodeEnv="development"
    process.env.npm_lifecycle_event="dev"
    jest.mocked(runSeeders).mockRejectedValueOnce(new Error('Invalid bootstrap credentials; private-password'))
    await expect(connectDB()).rejects.toBe(exitSignal)
    const diagnostic=JSON.stringify(jest.mocked(console.error).mock.calls)
    expect(diagnostic).toContain('SEED_ADMIN_PASSWORD')
    expect(diagnostic).toContain('16 caracteres')
    expect(diagnostic).not.toContain('private-password')
})

test("npm start cannot synchronize even when NODE_ENV defaults to development",async()=>{
    configuration.nodeEnv="development"
    process.env.npm_lifecycle_event="start"
    await connectDB()
    expect(synchronizeDevelopment).not.toHaveBeenCalled()
    expect(runSeeders).not.toHaveBeenCalled()
    expect(assertDatabaseReady).not.toHaveBeenCalled()
})

test("production cannot synchronize even under npm run dev",async()=>{
    configuration.nodeEnv="production"
    process.env.npm_lifecycle_event="dev"
    await connectDB()
    expect(synchronizeDevelopment).not.toHaveBeenCalled()
    expect(assertDatabaseReady).not.toHaveBeenCalled()
})
test.each(["development", "test", "production"])("startup in %s verifies connection and role without auditing the schema, syncing or seeding", async mode => {
    configuration.nodeEnv = mode
    await connectDB()
    expect(sequelize.authenticate).toHaveBeenCalledTimes(1)
    expect(sequelize.transaction).toHaveBeenCalledWith({ readOnly: true, isolationLevel: "REPEATABLE READ" }, expect.any(Function))
    expect(assertPostgresCapabilities).toHaveBeenCalledTimes(1)
    expect(assertApplicationRole).toHaveBeenCalledTimes(1)
    expect(assertDatabaseReady).not.toHaveBeenCalled()
    expect(sequelize.query).toHaveBeenCalledWith("SET TRANSACTION READ ONLY", expect.objectContaining({ transaction: expect.any(Object) }))
    expect(sequelize.sync).not.toHaveBeenCalled()
    expect(process.exit).not.toHaveBeenCalled()
})
test("administrator database credentials are rejected without schema writes", async () => {
    jest.mocked(assertApplicationRole).mockRejectedValueOnce(new Error("unsafe database role"))
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(assertDatabaseReady).not.toHaveBeenCalled()
    expect(sequelize.sync).not.toHaveBeenCalled()
})

test("unsupported PostgreSQL version is rejected before inspecting privileges on application tables", async () => {
    jest.mocked(assertPostgresCapabilities).mockRejectedValueOnce(new Error("unsupported PostgreSQL version"))
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(assertApplicationRole).not.toHaveBeenCalled()
    expect(assertDatabaseReady).not.toHaveBeenCalled()
    expect(sequelize.sync).not.toHaveBeenCalled()
})

test("explicit owner policy reaches role inspection without a schema audit, sync or seeds", async () => {
    configuration.databaseRolePolicy = "owner"
    await connectDB()
    expect(assertApplicationRole).toHaveBeenCalledWith(expect.any(Object), "owner")
    expect(assertDatabaseReady).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("DB_ROLE_POLICY=owner"))
    expect(sequelize.sync).not.toHaveBeenCalled()
})
test.each(["unexpected or missing application tables", "constraint inventory mismatch", "missing initial references"])("startup does not run the optional schema audit for %s", async reason => {
    jest.mocked(assertDatabaseReady).mockRejectedValueOnce(new Error(reason))
    await connectDB()
    expect(assertDatabaseReady).not.toHaveBeenCalled()
    expect(process.exit).not.toHaveBeenCalled()
    expect(sequelize.sync).not.toHaveBeenCalled()
})

test.each(["unsafe database role", "password=synthetic-secret"])("fails closed for %s without exposing driver details", async reason => {
    jest.mocked(assertApplicationRole).mockRejectedValueOnce(new Error(reason))
    await expect(connectDB()).rejects.toBe(exitSignal)
    expect(process.exit).toHaveBeenCalledWith(1)
    expect(sequelize.sync).not.toHaveBeenCalled()
    expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain(reason)
})
