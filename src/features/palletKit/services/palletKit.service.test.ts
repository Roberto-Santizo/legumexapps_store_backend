import "reflect-metadata"
jest.mock("../models/PalletKitMaterial.model", () => ({ __esModule: true, default: { findAll: jest.fn(), findOne: jest.fn(), create: jest.fn(), destroy: jest.fn(), update: jest.fn(), sequelize: { transaction: jest.fn(async work => work({})), query: jest.fn() } } }))
jest.mock("../../client/models/Client.model", () => ({ __esModule: true, default: { findAll: jest.fn() } }))
jest.mock("../../packaging/models/Packaging.model", () => ({ __esModule: true, default: { findAll: jest.fn(), findByPk: jest.fn() } }))
import PalletKitMaterial from "../models/PalletKitMaterial.model"
import Packaging from "../../packaging/models/Packaging.model"
import Client from "../../client/models/Client.model"
import { loadPalletKit, palletKitService, kitForClient, palletKitLines } from "./palletKit.service"

const material = (id: number, materialType: string, overrides: Record<string, unknown> = {}) => ({ id, displayName: `M${id}`, isActive: true, classification: "generic", packagingRole: "pallet", materialType,
    unitCost: "1", ...overrides })
// La cantidad por pallet es del kit (2026-12-11), con los valores de siempre: esquinero 4, stretch 93.3, tarima 1.
const perPallet = (materialType: string) => materialType === "ESQUINERO" ? "4.00" : materialType === "STRETCH" ? "93.30" : "1.00"
const kitRow = (packaging: { materialType: string }, palletClientIds: number[] | null = null) => ({ packaging, palletClientIds, quantityPerPallet: perPallet(packaging.materialType) })
const kitRows = (...materials: { materialType: string }[]) => materials.map(packaging => kitRow(packaging))
beforeEach(() => jest.clearAllMocks())

it("uses the client's pallet automatically and its catalog cost, preserving the other kit parts", () => {
    const rows = [
        kitRow(material(1, "TARIMA", { unitCost: "12" }), []),
        kitRow(material(2, "TARIMA", { unitCost: "21" }), [77]),
        kitRow(material(3, "ESQUINERO")),
        kitRow(material(4, "STRETCH")),
    ] as never
    const standard = kitForClient(rows, 99), heb = kitForClient(rows, 77)
    expect(standard[0].options.map(row => row.id)).toEqual([1])
    expect(heb[0].options.map(row => row.id)).toEqual([2])
    expect(kitForClient(rows, null)[0].options.map(row => row.id)).toEqual([1])
    const standardLines = palletKitLines(standard, [], 2, "es"), hebLines = palletKitLines(heb, [], 2, "es")
    expect(standardLines[0].line.lineTotal).toBe(24)
    expect(hebLines[0].line.lineTotal).toBe(42)
    expect(hebLines.slice(1)).toEqual(standardLines.slice(1))
    expect(standardLines.map(row => row.line.quantityPerPallet)).toEqual([1, 4, 93.3])
    expect(() => palletKitLines(heb, [{ type: "TARIMA", packagingId: 1 }], 2, "es")).toThrow()
})

it("does not silently replace an unavailable client pallet with the default", () => {
    const rows = [kitRow(material(1, "TARIMA"), []), kitRow(material(2, "TARIMA", { isActive: false }), [77])] as never
    expect(kitForClient(rows, 77)[0].options).toEqual([])
})

it("loads the kit by type with several materials per type and ignores unusable ones", async () => {
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue(kitRows(material(1, "TARIMA"), material(2, "ESQUINERO"), material(3, "ESQUINERO"), material(4, "STRETCH", { isActive: false }), material(5, "CAJA")) as never)
    const kit = await loadPalletKit()
    expect(kit.map(part => [part.type, part.options.map(option => option.id)])).toEqual([["TARIMA", [1]], ["ESQUINERO", [2, 3]], ["STRETCH", []]])
    expect((await palletKitService.getKit()).complete).toBe(false)
})
it("adds only generic active pallet materials of a kit type with cost, once", async () => {
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue([] as never)
    for (const invalid of [material(9, "CAJA"), material(9, "TARIMA", { classification: "specific" }), material(9, "TARIMA", { isActive: false }), material(9, "TARIMA", { unitCost: null }), null]) {
        jest.mocked(Packaging.findByPk).mockResolvedValueOnce(invalid as never)
        await expect(palletKitService.addMaterial(9)).rejects.toMatchObject({ statusCode: 422, key: "errors.pallet_kit_material_invalid" })
    }
    jest.mocked(Packaging.findByPk).mockResolvedValue(material(9, "ESQUINERO") as never)
    jest.mocked(PalletKitMaterial.findOne).mockResolvedValueOnce({ packagingId: 9 } as never)
    await expect(palletKitService.addMaterial(9)).rejects.toMatchObject({ statusCode: 409, key: "errors.pallet_kit_material_duplicate" })
    jest.mocked(PalletKitMaterial.findOne).mockResolvedValueOnce(null)
    await palletKitService.addMaterial(9)
    expect(PalletKitMaterial.create).toHaveBeenCalledWith({ packagingId: 9, quantityPerPallet: 4 })
    jest.mocked(PalletKitMaterial.findOne).mockResolvedValueOnce(null)
    await palletKitService.addMaterial(9, 6)
    expect(PalletKitMaterial.create).toHaveBeenLastCalledWith({ packagingId: 9, quantityPerPallet: 6 })
})
it("the kit keeps its own quantity per pallet: only the kit administration changes it, and a row without it is unusable", async () => {
    const rows = [kitRow(material(1, "TARIMA"), []), { ...kitRow(material(3, "ESQUINERO")), quantityPerPallet: "6.00" }, kitRow(material(4, "STRETCH"))]
    expect(palletKitLines(kitForClient(rows as never, null), [], 1, "es").map(row => row.line.quantityPerPallet)).toEqual([1, 6, 93.3])
    expect(kitForClient([kitRow(material(1, "TARIMA"), []), { ...kitRow(material(3, "ESQUINERO")), quantityPerPallet: "0" }] as never, null)[1].options).toEqual([])
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue([] as never)
    jest.mocked(PalletKitMaterial.update).mockResolvedValueOnce([0] as never)
    await expect(palletKitService.setQuantity(9, 5)).rejects.toMatchObject({ statusCode: 404, key: "errors.pallet_kit_material_not_found" })
    jest.mocked(PalletKitMaterial.update).mockResolvedValueOnce([1] as never)
    await palletKitService.setQuantity(9, 5)
    expect(PalletKitMaterial.update).toHaveBeenLastCalledWith({ quantityPerPallet: 5 }, { where: { packagingId: 9 } })
})
it("removing deletes the assignment; candidates exclude materials already in the kit", async () => {
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue([] as never)
    jest.mocked(PalletKitMaterial.destroy).mockResolvedValueOnce(0)
    await expect(palletKitService.removeMaterial(9)).rejects.toMatchObject({ statusCode: 404 })
    jest.mocked(PalletKitMaterial.destroy).mockResolvedValueOnce(1)
    await palletKitService.removeMaterial(9)
    expect(PalletKitMaterial.destroy).toHaveBeenLastCalledWith({ where: { packagingId: 9 }, transaction: {} })
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue([{ packagingId: 1 }] as never)
    jest.mocked(Packaging.findAll).mockResolvedValue([material(1, "TARIMA"), material(2, "TARIMA"), material(3, "STRETCH", { unitCost: null })] as never)
    expect((await palletKitService.listCandidates()).map(row => row.id)).toEqual([2])
})


it("returns the saved pallet rules with each client's name so viewers know which pallet applies", async () => {
    jest.mocked(PalletKitMaterial.findAll).mockResolvedValue([
        kitRow(material(1, "TARIMA"), []),
        kitRow(material(2, "TARIMA"), [77, 78]),
    ] as never)
    jest.mocked(Client.findAll).mockResolvedValue([{ id: 77, name: "HEB" }] as never)
    const { palletRules } = await palletKitService.getKit()
    expect(palletRules.defaultPackagingId).toBe(1)
    expect(palletRules.overrides).toEqual([{ clientId: 77, packagingId: 2, clientName: "HEB" }, { clientId: 78, packagingId: 2, clientName: null }])
})
