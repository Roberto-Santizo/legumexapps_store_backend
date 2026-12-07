import { schemaTriggers } from "./schemaExtras"
import { randomUUID } from "node:crypto"
import { Sequelize } from "sequelize-typescript"
import { databaseModels } from "./models"
import { synchronizeDevelopment } from "./developmentSync"
import { runSeeders } from "./seeders"
import { ownedPostgresEnabled, verifyOwnedPostgres } from "../shared/test-utils/ownedPostgres"
const { Client } = require("pg")
const suite = ownedPostgresEnabled() ? describe : describe.skip

suite("development startup initial data on owned PostgreSQL",()=>{
    let owner:any,db:Sequelize
    const newDatabase=async(prefix:string)=>{
        const url=new URL(process.env.TEST_APP_DATABASE_URL!)
        const name=`${prefix}_${randomUUID().replace(/-/g,'')}`
        await owner.query(`CREATE DATABASE "${name}" OWNER "${url.username}"`)
        url.pathname=`/${name}`
        return new Sequelize(url.href,{dialect:'postgres',logging:false,models:databaseModels,dialectOptions:{ssl:false}})
    }
    beforeAll(async()=>{
        owner=new Client({connectionString:process.env.TEST_DATABASE_URL,ssl:false})
        await owner.connect();await verifyOwnedPostgres(owner)
        db=await newDatabase('dev_seed')
    })
    afterAll(async()=>{await db?.close();await owner?.end()})
    const rows=async(sql:string)=>(await db.query(sql))[0] as any[]
    const triggers=()=>rows("SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal")
    const uniqueConstraints = () => rows(`SELECT c.relname AS table_name, con.conname AS name, pg_get_constraintdef(con.oid) AS definition
        FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND con.contype='u' ORDER BY c.relname,con.conname`)

    test("batch initialization preserves users, inactive permissions and custom units; failed alter restores triggers",async()=>{
        const previousUser=process.env.BOOTSTRAP_ADMIN_USERNAME,previousPassword=process.env.BOOTSTRAP_ADMIN_PASSWORD
        process.env.BOOTSTRAP_ADMIN_USERNAME='dev-admin'
        process.env.BOOTSTRAP_ADMIN_PASSWORD='Synthetic-development-password-2026'
        try {
            await db.query('CREATE TYPE public."enum_packagings_packagingRole" AS ENUM (\'unit\',\'intermediate\',\'pallet\')')
            await synchronizeDevelopment(db,'development')
            await runSeeders(db,{})
            expect(await rows('SELECT * FROM users')).toHaveLength(0)
            await runSeeders(db)
            const before=await rows('SELECT * FROM users')
            const initialUniqueConstraints = await uniqueConstraints()
            expect(before).toHaveLength(1)
            await db.query('UPDATE permissions SET "isActive"=false WHERE id=(SELECT min(id) FROM permissions)')
            await db.query('UPDATE units SET "displayName"=\'Local custom label\' WHERE id=(SELECT min(id) FROM units)')
            await db.query('DELETE FROM role_permissions WHERE permission_id=(SELECT min(id) FROM permissions)')
            await synchronizeDevelopment(db,'development')
            await runSeeders(db)
            expect(await uniqueConstraints()).toEqual(initialUniqueConstraints)
            expect(await rows('SELECT * FROM users')).toEqual(before)
            expect(await rows('SELECT count(*)::int AS n FROM permissions')).toEqual([{n:91}])
            expect(await rows('SELECT count(*)::int AS n FROM units')).toEqual([{n:10}])
            expect(await rows('SELECT count(*)::int AS n FROM role_permissions')).toEqual([{n:91}])
            expect(await rows('SELECT count(*)::int AS n FROM permissions WHERE NOT "isActive"')).toEqual([{n:1}])
            expect(await rows('SELECT count(*)::int AS n FROM units WHERE "displayName"=\'Local custom label\'')).toEqual([{n:1}])
            expect(await triggers()).toEqual([{n:schemaTriggers.length}])
            await db.query('ALTER TABLE public.users DROP CONSTRAINT users_username_key')
            await synchronizeDevelopment(db, 'development')
            expect(await uniqueConstraints()).toEqual(initialUniqueConstraints)
            expect(await rows('SELECT * FROM users')).toEqual(before)
            expect(db.model("User").rawAttributes.username.unique).toBe(true)
            const failure=jest.spyOn(db,'sync').mockRejectedValueOnce(Error('Synthetic alter failure'))
            try{await expect(synchronizeDevelopment(db,'development')).rejects.toThrow('Synthetic alter failure')}
            finally{failure.mockRestore()}
            expect(await triggers()).toEqual([{n:schemaTriggers.length}])
            expect(await rows('SELECT * FROM users')).toEqual(before)
            expect(await uniqueConstraints()).toEqual(initialUniqueConstraints)
            expect(db.model("User").rawAttributes.username.unique).toBe(true)
        } finally {
            if(previousUser===undefined)delete process.env.BOOTSTRAP_ADMIN_USERNAME;else process.env.BOOTSTRAP_ADMIN_USERNAME=previousUser
            if(previousPassword===undefined)delete process.env.BOOTSTRAP_ADMIN_PASSWORD;else process.env.BOOTSTRAP_ADMIN_PASSWORD=previousPassword
        }
    },60000)

    // Base existente anterior a la distribución por pallet: npm run dev debe ponerla al día sin migraciones.
    // Antes fallaba con 55P04: el ENUM se ampliaba y la CHECK nueva lo usaba en la misma transacción.
    test("an existing database gains new ENUM values and replaces changed CHECKs on development sync",async()=>{
        const legacy=await newDatabase('dev_legacy')
        const q=async(sql:string)=>(await legacy.query(sql))[0] as any[]
        try {
            await legacy.query(`CREATE TYPE public."enum_processingCosts_calculationType" AS ENUM ('per_weight','percentage')`)
            await synchronizeDevelopment(legacy,'development')
            expect(await q(`SELECT enum_range(NULL::public."enum_processingCosts_calculationType")::text AS labels`))
                .toEqual([{labels:'{per_weight,percentage,per_pallet}'}])

            // CHECK con la definición anterior (GTQ solo por peso): el sync de desarrollo la reemplaza.
            await legacy.query(`ALTER TABLE public."processingCosts" DROP CONSTRAINT "processingCosts_currency_check"`)
            await legacy.query(`ALTER TABLE public."processingCosts" ADD CONSTRAINT "processingCosts_currency_check" CHECK ((currency='USD' AND "valueGtq" IS NULL)
                OR (currency='GTQ' AND "calculationType"='per_weight' AND "valueGtq" IS NOT NULL AND "valueGtq">=0 AND value=round("valueGtq",4)))`)
            await synchronizeDevelopment(legacy,'development')
            const [check]=await q(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='processingCosts_currency_check'`)
            expect(check.def).toContain('per_pallet')
            expect(await q(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname LIKE 'processingCosts_perPallet%'`)).toEqual([{n:2}])

            await legacy.query(`INSERT INTO public."processingCosts" ("displayName",value,"valueGtq",currency,"calculationType","costType","isActive","createdAt","updatedAt")
                VALUES ('Flete por pallet',3008.1355,3008.1355,'GTQ','per_pallet','distribution',true,now(),now())`)
            expect(await q(`SELECT "calculationType","valueGtq"=3008.1355 AS stored FROM public."processingCosts"`)).toEqual([{calculationType:'per_pallet',stored:true}])
            // Repetir sin cambios no altera nada.
            await synchronizeDevelopment(legacy,'development')
            expect(await q(`SELECT count(*)::int AS n FROM public."processingCosts"`)).toEqual([{n:1}])
        } finally { await legacy.close() }
    },60000)
})
