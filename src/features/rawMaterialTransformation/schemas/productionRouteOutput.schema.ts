import z from "zod"
import { operationConfigurationSchema } from "./transformationOperation.schema"
import { saveRawMaterialTransformationSchema } from "./rawMaterialTransformation.schema"

// "Guardar ruta y actualizar costo": la ruta completa (mismo contrato que guardar ruta) y los datos propios de la
// MP procesada. El código de salida, el origen, su costo y su recuperación NO se envían: salen de la ruta y del
// catálogo de materias primas de origen, para que nadie capture dos veces un dato de costo.
export const productionRouteOutputSchema = z.strictObject({
    route: operationConfigurationSchema,
    output: saveRawMaterialTransformationSchema.pick({
        processedName: true, processedNameEn: true, ingredientType: true, linkExistingRawMaterial: true,
        inputQuantityPounds: true, freightPerPound: true, costs: true,
    }).extend({
        // Revisión de la transformación existente leída al abrir la ruta (409 si otra persona la cambió).
        expectedTransformationRevision: z.number().int().nonnegative().optional(),
    }),
})
export type ProductionRouteOutputInput = z.infer<typeof productionRouteOutputSchema>
