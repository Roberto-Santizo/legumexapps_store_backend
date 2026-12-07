import { Op } from "sequelize"
import type { Model, ModelStatic, Transaction } from "sequelize"
import { AppError, NotFoundError } from "../errors/AppError"

type CatalogModel = ModelStatic<Model>
type Owned = { model: CatalogModel; foreignKey: string; children?: Owned[] }
export type DeletedRows = ReadonlyMap<CatalogModel, Model[]>
type ReferencePolicy = { model: CatalogModel; idKeys: string[]; objectKeys: string[]; codeKeys?: string[]; codeAttribute?: string; codeValues?: (rows: DeletedRows) => string[] }
export type JsonCatalogReference = { ids: string[]; idKeys: string[]; objectKeys: string[]; codes: string[]; codeKeys: string[] }

// Historical JSON may retain IDs/codes after a relational reference has been cleared.
export function jsonReferencesCatalog(value: unknown, references: JsonCatalogReference[]): boolean {
    if (!value || typeof value !== "object") return false
    if (Array.isArray(value)) return value.some(item => jsonReferencesCatalog(item, references))
    for (const [key, item] of Object.entries(value)) {
        for (const reference of references) {
            if (reference.idKeys.includes(key) && reference.ids.includes(String(item))) return true
            if (reference.objectKeys.includes(key) && item && typeof item === "object" && reference.ids.includes(String((item as { id?: unknown }).id))) return true
            if (reference.codeKeys.includes(key) && typeof item === "string" && reference.codes.includes(item.trim().toLowerCase())) return true
        }
        if (jsonReferencesCatalog(item, references)) return true
    }
    return false
}

function tableParts(table: unknown): { schema: string; tableName: string } {
    if (typeof table === "string") return { schema: "public", tableName: table }
    if (table && typeof table === "object" && "tableName" in table) return { schema: String((table as { schema?: string }).schema ?? "public"), tableName: String(table.tableName) }
    if (typeof table === "function" && "getTableName" in table) return tableParts((table as CatalogModel).getTableName())
    throw new Error("Unsupported catalog table metadata")
}
const tableKey = (table: unknown) => { const name = tableParts(table); return `${name.schema}.${name.tableName}` }
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`
function quoteTable(model: CatalogModel) { const table = tableParts(model.getTableName()); return `${quote(table.schema)}.${quote(table.tableName)}` }
function foreignKeys(model: CatalogModel) {
    return Object.entries(model.getAttributes()).flatMap(([attribute, options]) => {
        const reference = options.references
        return reference && typeof reference === "object" && reference.model ? [{ attribute, target: tableKey(reference.model) }] : []
    })
}
function jsonFields(model: CatalogModel) {
    return Object.entries(model.getAttributes()).filter(([, options]) => ["JSON", "JSONB"].includes(String((options.type as { key?: string } | undefined)?.key))).map(([name]) => name)
}

export async function permanentlyDeleteCatalog(input: { model: CatalogModel; id: number; resource: string; owned?: Owned[]; references: ReferencePolicy[] }): Promise<void> {
    const { model, id, resource, owned = [] } = input
    const sequelize = model.sequelize!
    const ownedModels = (children: Owned[]): CatalogModel[] => children.flatMap(child => [child.model, ...ownedModels(child.children ?? [])])
    const targets = [model, ...ownedModels(owned)]
    const targetTables = new Set(targets.map(target => tableKey(target.getTableName())))
    const models = Object.values(sequelize.models) as CatalogModel[]
    // Serialize this rare maintenance action with every potential writer of a reference, including JSON
    // snapshots. FK constraints remain a final guard; no CASCADE or SET NULL is relied on for safety.
    const locked = models.filter(candidate => targetTables.has(tableKey(candidate.getTableName())) || jsonFields(candidate).length || foreignKeys(candidate).some(key => targetTables.has(key.target)))
        .sort((a, b) => tableKey(a.getTableName()).localeCompare(tableKey(b.getTableName())))
    await sequelize.transaction(async transaction => {
        await sequelize.query(`LOCK TABLE ${locked.map(quoteTable).join(", ")} IN SHARE ROW EXCLUSIVE MODE`, { transaction })
        const root = await model.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })
        if (!root) throw new NotFoundError(resource, id)
        if (root.get("isActive") !== false) throw new AppError(409, "errors.permanent_delete_requires_inactive")
        const removed = new Map<CatalogModel, Model[]>([[model, [root]]])
        const collect = async (children: Owned[], parentIds: number[]) => {
            for (const child of children) {
                const rows = await child.model.findAll({ where: { [child.foreignKey]: { [Op.in]: parentIds } }, transaction })
                removed.set(child.model, rows)
                if (rows.length) await collect(child.children ?? [], rows.map(row => Number(row.get("id"))))
            }
        }
        await collect(owned, [id])
        const idsOf = (target: CatalogModel) => (removed.get(target) ?? []).map(row => Number(row.get("id")))
        for (const candidate of locked) {
            for (const foreignKey of foreignKeys(candidate)) {
                const target = targets.find(item => tableKey(item.getTableName()) === foreignKey.target)
                if (!target || !idsOf(target).length) continue
                const ownIds = idsOf(candidate)
                const count = await candidate.count({ where: { [foreignKey.attribute]: { [Op.in]: idsOf(target) }, ...(ownIds.length ? { id: { [Op.notIn]: ownIds } } : {}) }, transaction })
                if (count) throw new AppError(409, "errors.permanent_delete_in_use")
            }
        }
        const references: JsonCatalogReference[] = input.references.map(policy => ({
            ids: idsOf(policy.model).map(String), idKeys: policy.idKeys, objectKeys: policy.objectKeys, codeKeys: policy.codeKeys ?? [],
            codes: (policy.codeValues ? policy.codeValues(removed) : (removed.get(policy.model) ?? []).map(row => String(row.get(policy.codeAttribute ?? "code") ?? ""))).map(code => code.trim().toLowerCase()).filter(Boolean),
        }))
        await assertJsonUnused(locked, removed, references, transaction)
        // Reverse ownership order: materials before SKUs, positions/revisions before their template.
        for (const [target, rows] of [...removed.entries()].reverse()) {
            if (rows.length) await target.destroy({ where: { id: { [Op.in]: rows.map(row => Number(row.get("id"))) } }, transaction })
        }
    })
}

async function assertJsonUnused(models: CatalogModel[], removed: DeletedRows, references: JsonCatalogReference[], transaction: Transaction) {
    for (const model of models) {
        const fields = jsonFields(model)
        if (!fields.length) continue
        const ownIds = (removed.get(model) ?? []).map(row => Number(row.get("id")))
        // Bounded memory; the table locks keep pagination stable until checks and deletion finish.
        for (let offset = 0; ; offset += 250) {
            const rows = await model.findAll({ attributes: ["id", ...fields], where: ownIds.length ? { id: { [Op.notIn]: ownIds } } : {}, order: [["id", "ASC"]], limit: 250, offset, transaction })
            if (rows.some(row => fields.some(field => jsonReferencesCatalog(row.get(field), references)))) throw new AppError(409, "errors.permanent_delete_in_use")
            if (rows.length < 250) break
        }
    }
}
