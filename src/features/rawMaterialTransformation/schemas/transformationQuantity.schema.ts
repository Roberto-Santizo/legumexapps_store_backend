import type { OperationSnapshot } from "./transformationOperation.schema"

// Estimación guardada junto al costeo; no representa una salida real de inventario.
export interface TransformationQuantitySnapshot {
    formulaVersion: 1
    inputQuantityPounds: number
    expectedOutputPounds: number
    expectedLossPounds: number
    totalCostUsd: number
    stages: { stage: OperationSnapshot["stages"][number]["stage"]; estimatedHours: number; selectionKey?: string; templateName?: string; lineName?: string }[]
}
