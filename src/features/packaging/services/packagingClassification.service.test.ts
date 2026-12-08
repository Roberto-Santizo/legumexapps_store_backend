import "reflect-metadata"
import { buildPackagingImportWorkbook } from "../../../shared/test-utils/packagingImportWorkbook"
jest.mock("../models/Packaging.model", () => ({ __esModule: true, default: {
    create: jest.fn(), findOne: jest.fn(), findAll: jest.fn(), bulkCreate: jest.fn(), update: jest.fn(),
    sequelize: { transaction: jest.fn(async (work: (transaction: object) => unknown) => work({})), query: jest.fn() },
} }))
jest.mock("../../palletKit/models/PalletKitMaterial.model", () => ({ __esModule: true, default: { findOne: jest.fn() } }))
import Packaging from "../models/Packaging.model"
import PalletKitMaterial from "../../palletKit/models/PalletKitMaterial.model"
import { packagingService } from "./packaging.service"
import { createPackagingSchema, updatePackagingSchema } from "../schemas/packaging.schema"
import { BulkImportError } from "../../../shared/errors/AppError"
import { normalizeImportText as normalize } from "../../../shared/utils/excelImport.util"
const base = { displayNameEn: "Material", code: "LEG-001", displayName: "Material", packagingRole: "unit" as const, unitCost: 0.1234 }
it.each([ ["CAJA", "per_box", 1], ["TARIMA", "per_pallet", 1], ["ESQUINERO", "per_pallet", 4], ["STRETCH", "per_pallet", 93.3] ] as const)("resolves individual %s consumption on the server for create and edit", async (materialType, basis, quantity) => {
    const input = { ...base, classification: "specific" as const, packagingRole: "pallet" as const, materialType, defaultQuantityBasis: "per_pallet" as const, defaultQuantityValue: 999 }
    await packagingService.createPackaging(input)
    const update = jest.fn()
    jest.mocked(Packaging.findOne).mockResolvedValueOnce({ id: 1, update } as unknown as Packaging).mockResolvedValueOnce(null)
    await packagingService.updatePackaging(1, input)
    expect(Packaging.create).toHaveBeenCalledWith(expect.objectContaining({ defaultQuantityBasis: basis, defaultQuantityValue: quantity }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ defaultQuantityBasis: basis, defaultQuantityValue: quantity }), { transaction: {} })
    for (const mock of [Packaging.create, update]) {
        expect(jest.mocked(mock).mock.calls[0][0]).toHaveProperty("materialType", materialType)
    }
})
const PALLET = "Material de paletización"
const UNIT = "Empaque individual"
const row = (values: Record<string, string | number | null>) => ({ "Código": base.code, "Nombre": base.displayName, "Rol del material": UNIT, "Costo tramo 1 (USD)": base.unitCost, ...values })
it.each([
    ["CAJA", "per_box", 1], ["TARIMA", "per_pallet", 1],
    ["ESQUINERO", "per_pallet", 4], ["STRETCH", "per_pallet", 93.3],
])("assigns fixed consumption for %s without interpreting the material name", async (type, basis, quantity) => {
    await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Nombre": "Nombre sin significado", "Rol del material": PALLET, "Tipo de material": type })]))
    expect(Packaging.bulkCreate).toHaveBeenCalledWith([expect.objectContaining({ defaultQuantityBasis: basis, defaultQuantityValue: quantity })])
})
it.each(["", "INTERMEDIO", "INDIVIDUAL", "OTRO PALETIZACIÓN"])("rejects missing or incompatible pallet type %s without writes", async type => {
    await expect(packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Nombre": "Tarima", "Rol del material": PALLET, "Tipo de material": type })]))).rejects.toBeInstanceOf(BulkImportError)
    expect(Packaging.bulkCreate).not.toHaveBeenCalled()
})
it("imports a box label with its own cost and explicit OTHER catalog consumption", async () => {
    await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Nombre": "Box label", "Rol del material": PALLET, "Costo tramo 1 (USD)": 0.05, "Tipo de material": "OTRO", "Base de consumo": "Por caja", "Cantidad de consumo": 2 })]))
    expect(Packaging.bulkCreate).toHaveBeenCalledWith([expect.objectContaining({ materialType: "OTRO", unitCost: 0.05, defaultQuantityBasis: "per_box", defaultQuantityValue: 2 })])
})
it.each([
    ["OTRO", "Por caja", null], ["OTRO", "", 2], ["OTRO", "Por unidad", 1], ["OTRO", "per_box", 1], ["OTRO", "Por caja", 0],
    ["OTRO", "Por caja", 1.001], ["OTRO", "Por caja", "0x10"], ["CAJA", "Por caja", 2], ["INDIVIDUAL", "Por caja", 1],
])("rejects invalid or misplaced OTHER consumption %s/%s/%s before writing", async (type, basis, quantity) => {
    const buffer = await buildPackagingImportWorkbook([row({ "Nombre": "Material", "Rol del material": type === "INDIVIDUAL" ? UNIT : PALLET, "Costo tramo 1 (USD)": 0.05, "Tipo de material": type, "Base de consumo": basis, "Cantidad de consumo": quantity })])
    await expect(packagingService.bulkImportPackagings(buffer)).rejects.toBeInstanceOf(BulkImportError)
    expect(Packaging.bulkCreate).not.toHaveBeenCalled()
})
beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(Packaging.findOne).mockResolvedValue(null)
    jest.mocked(Packaging.findAll).mockResolvedValue([])
    jest.mocked(Packaging.create).mockImplementation(async input => input as unknown as Packaging)
    jest.mocked(Packaging.bulkCreate).mockImplementation(async input => input as unknown as Packaging[])
})
it("creates and edits specific materials with their own code and decimal cost", async () => {
    const input = createPackagingSchema.parse({ ...base, classification: "specific" })
    expect(await packagingService.createPackaging(input)).toMatchObject({ ...input, materialType: "INDIVIDUAL" })
    const update = jest.fn(async values => values)
    jest.mocked(Packaging.findOne).mockResolvedValueOnce({ ...input, id: 1, update } as unknown as Packaging).mockResolvedValueOnce(null)
    await packagingService.updatePackaging(1, updatePackagingSchema.parse({ ...input, isActive: false }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ classification: "specific", code: base.code, unitCost: 0.1234, isActive: false }), { transaction: {} })
})
it("generic materials never take a user code: the system assigns GEN-IND/INT/PAL-NNNN per level", async () => {
    const { code: _code, ...withoutCode } = base
    expect(createPackagingSchema.safeParse({ ...base, classification: "generic" }).error?.issues[0].message).toBe("errors.packaging_generic_code_forbidden")
    expect(createPackagingSchema.safeParse({ ...withoutCode, classification: "specific" }).error?.issues[0].message).toBe("errors.packaging_code_required")
    jest.mocked(Packaging.findAll).mockResolvedValueOnce([{ code: "GEN-PAL-0007" }, { code: "GEN-PAL-0002" }, { code: "GEN-PAL-OLD" }] as Packaging[])
    const created = await packagingService.createPackaging(createPackagingSchema.parse({ ...withoutCode, classification: "generic", packagingRole: "pallet", materialType: "TARIMA" }))
    expect(created).toMatchObject({ code: "GEN-PAL-0008", classification: "generic", defaultQuantityValue: 1 })
    expect((await packagingService.createPackaging(createPackagingSchema.parse({ ...withoutCode, classification: "generic" }))).code).toBe("GEN-IND-0001")
})
it("editing a generic keeps its code, rejects a different one and renews it when the level changes", async () => {
    const generic = { ...base, code: "GEN-IND-0003", classification: "generic" as const }
    const update = jest.fn(async values => values)
    jest.mocked(Packaging.findOne).mockResolvedValue({ ...generic, id: 1, update } as unknown as Packaging)
    await packagingService.updatePackaging(1, { displayName: "Nuevo", packagingRole: "unit", unitCost: 1 })
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ code: "GEN-IND-0003", displayName: "Nuevo" }), { transaction: {} })
    await expect(packagingService.updatePackaging(1, { code: "MIO-1", packagingRole: "unit", unitCost: 1 })).rejects.toMatchObject({ key: "errors.packaging_generic_code_forbidden" })
    await packagingService.updatePackaging(1, { packagingRole: "intermediate", unitCost: 1 })
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ code: "GEN-INT-0001", packagingRole: "intermediate" }), { transaction: {} })
    await expect(packagingService.updatePackaging(1, { classification: "specific", packagingRole: "unit", unitCost: 1 })).rejects.toMatchObject({ key: "errors.packaging_code_required" })
})
it.each([-1, Infinity, NaN, 1000000, 0.1234567890123])("rejects invalid or unrepresentable costs %s", unitCost => {
    expect(createPackagingSchema.safeParse({ ...base, classification: "generic", unitCost }).success).toBe(false)
})
it.each([0, 0.1234, 0.12345, 0.123456789012, 0.000000000001, 999999.9999])("preserves up to twelve cost decimals on create and update: %s", async unitCost => {
    const input = createPackagingSchema.parse({ ...base, classification: "specific", unitCost })
    expect((await packagingService.createPackaging(input)).unitCost).toBe(unitCost)
    expect(Packaging.create).toHaveBeenCalledWith(expect.objectContaining({ unitCost }))
    const update = jest.fn(async values => values)
    jest.mocked(Packaging.findOne).mockResolvedValueOnce({ ...input, id: 1, update } as unknown as Packaging).mockResolvedValueOnce(null)
    await packagingService.updatePackaging(1, updatePackagingSchema.parse({ ...input, unitCost }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ unitCost }), { transaction: {} })
})
it("requires explicit classification on new API input and retains compatibility on edits", () => {
    expect(createPackagingSchema.safeParse(base).success).toBe(false)
    expect(updatePackagingSchema.safeParse(base).success).toBe(true)
})
it("requires both names on creation and allows a historical English name to remain NULL", async () => {
    expect(createPackagingSchema.safeParse({ ...base, classification: "specific", displayNameEn: " " }).success).toBe(false)
    expect(createPackagingSchema.safeParse({ ...base, classification: "specific", displayNameEn: null }).success).toBe(false)
    const update = jest.fn()
    jest.mocked(Packaging.findOne).mockResolvedValueOnce({ ...base, classification: "specific", id: 1, update } as unknown as Packaging).mockResolvedValueOnce(null)
    await packagingService.updatePackaging(1, { ...base, displayNameEn: " " })
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ displayName: base.displayName, displayNameEn: null }), { transaction: {} })
})
it.each(["Bag", "", null, 123])("imports the English name without inventing one: %s", async displayNameEn => {
    const buffer = await buildPackagingImportWorkbook([row({ "Nombre": "Nombre original", "Nombre (Inglés)": displayNameEn })])
    if (displayNameEn === "Bag") {
        await packagingService.bulkImportPackagings(buffer)
        expect(Packaging.bulkCreate).toHaveBeenCalledWith([expect.objectContaining({ displayName: "Nombre original", displayNameEn: "Bag", classification: "specific" })])
    } else {
        await expect(packagingService.bulkImportPackagings(buffer)).rejects.toBeInstanceOf(BulkImportError)
        expect(Packaging.bulkCreate).not.toHaveBeenCalled()
    }
})
it("preserves code uniqueness for specific materials", async () => {
    jest.mocked(Packaging.findOne).mockResolvedValue({ id: 1 } as Packaging)
    await expect(packagingService.createPackaging({ ...base, classification: "specific" })).rejects.toMatchObject({ statusCode: 409 })
    expect(Packaging.create).not.toHaveBeenCalled()
})
it("rejects generic materials in fixed-product association validation", async () => {
    jest.mocked(Packaging.findOne).mockResolvedValue({ ...base, id: 1, isActive: true, classification: "generic" } as Packaging)
    await expect(packagingService.assertPackagingHasRole(1, "unit")).rejects.toMatchObject({ key: "errors.packaging_generic_not_available" })
})
it("preserves twelve-decimal packaging costs imported from Excel", async () => {
    await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Costo tramo 1 (USD)": 0.123456789012 })]))
    expect(Packaging.bulkCreate).toHaveBeenCalledWith([expect.objectContaining({ unitCost: 0.123456789012 })])
})
it.each(["", "Específico de cliente", "especifico de cliente", "Genérico", "GENERICO"])("imports classification %s (empty = Específico de cliente)", async classification => {
    const generic = normalize(classification) === "generico"
    await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Clasificación": classification, "Código": generic ? "" : base.code })]))
    expect(jest.mocked(Packaging.bulkCreate).mock.calls[0][0]).toEqual([expect.objectContaining({ ...base, code: generic ? "GEN-IND-0001" : base.code, classification: generic ? "generic" : "specific" })])
})
it.each(["specific", "generic", "Específico", "invalid"])("rejects classification %s that is not in the template list", async classification => {
    const rejected = await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([row({ "Clasificación": classification })])).catch(error => error)
    expect(rejected).toBeInstanceOf(BulkImportError)
    expect(rejected.rowIssues).toEqual([expect.objectContaining({ row: 2, field: "classification", key: "errors.bulk_import_unknown_value" })])
    expect(Packaging.bulkCreate).not.toHaveBeenCalled()
})

it("bulk import: specific rows need their code, generic rows must leave it empty and get consecutive codes", async () => {
    const specific = "Específico de cliente", generic = "Genérico"
    const rejected = await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([
        row({ "Clasificación": specific, "Código": "", "Nombre": "Sin código", "Costo tramo 1 (USD)": 1 }),
        row({ "Clasificación": generic, "Código": "MIO-1", "Nombre": "Con código", "Costo tramo 1 (USD)": 1 }),
    ])).catch(error => error)
    expect(rejected).toBeInstanceOf(BulkImportError)
    expect(rejected.rowIssues).toEqual([expect.objectContaining({ row: 2, field: "code", key: "errors.packaging_code_required" }), expect.objectContaining({ row: 3, field: "code", key: "errors.packaging_generic_code_forbidden" })])
    jest.mocked(Packaging.findAll).mockResolvedValueOnce([]).mockResolvedValueOnce([{ code: "GEN-IND-0041" }] as Packaging[])
    await packagingService.bulkImportPackagings(await buildPackagingImportWorkbook([
        row({ "Clasificación": generic, "Código": "", "Nombre": "Bolsa A", "Costo tramo 1 (USD)": 1 }),
        row({ "Clasificación": specific, "Código": "CLI-1", "Nombre": "Bolsa cliente", "Costo tramo 1 (USD)": 1 }),
        row({ "Clasificación": generic, "Código": "", "Nombre": "Bolsa B", "Costo tramo 1 (USD)": 1 }),
    ]))
    expect(jest.mocked(Packaging.bulkCreate).mock.calls[0][0].map(row => row.code)).toEqual(["GEN-IND-0042", "CLI-1", "GEN-IND-0043"])
})

it("stores the material type: the level's for unit/intermediate, the chosen one for pallet with its fixed consumption", async () => {
    const { code: _code, ...withoutCode } = base
    expect(await packagingService.createPackaging(createPackagingSchema.parse({ ...base, classification: "specific" }))).toMatchObject({ materialType: "INDIVIDUAL", defaultQuantityBasis: null })
    expect(await packagingService.createPackaging(createPackagingSchema.parse({ ...withoutCode, classification: "generic", packagingRole: "pallet", materialType: "STRETCH" }))).toMatchObject({ materialType: "STRETCH", defaultQuantityBasis: "per_pallet", defaultQuantityValue: 93.3 })
    expect(await packagingService.createPackaging(createPackagingSchema.parse({ ...base, classification: "specific", packagingRole: "pallet", materialType: "OTRO" }))).toMatchObject({ materialType: "OTRO" })
    await expect(packagingService.createPackaging(createPackagingSchema.parse({ ...base, classification: "specific", packagingRole: "pallet" }))).rejects.toMatchObject({ key: "errors.packaging_import_material_type" })
})
it("a material in the pallet kit cannot be deactivated or reshaped until it is removed from the kit", async () => {
    const update = jest.fn(async values => values)
    const kitMaterial = { ...base, code: "GEN-PAL-0004", classification: "generic", packagingRole: "pallet", materialType: "ESQUINERO", id: 4, update }
    // Code uniqueness lookups find nobody; the id lookup returns the kit material.
    jest.mocked(Packaging.findOne).mockImplementation((async ({ where }: { where: Record<string, unknown> }) => "code" in where ? null : kitMaterial) as never)
    jest.mocked(PalletKitMaterial.findOne).mockResolvedValue({ packagingId: 4 } as PalletKitMaterial)
    await packagingService.updatePackaging(4, { packagingRole: "pallet", unitCost: 2 })
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ unitCost: 2, materialType: "ESQUINERO" }), { transaction: {} })
    for (const change of [{ materialType: "TARIMA" as const }, { classification: "specific" as const, code: "X-1" }, { isActive: false }])
        await expect(packagingService.updatePackaging(4, { packagingRole: "pallet", unitCost: 2, ...change })).rejects.toMatchObject({ key: "errors.packaging_in_pallet_kit" })
    await expect(packagingService.deletePackaging(4)).rejects.toMatchObject({ key: "errors.packaging_in_pallet_kit" })
    jest.mocked(PalletKitMaterial.findOne).mockResolvedValue(null)
    await packagingService.deletePackaging(4)
    expect(update).toHaveBeenLastCalledWith({ isActive: false }, { transaction: {} })
})
