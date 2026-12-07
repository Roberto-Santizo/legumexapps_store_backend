export const ADMIN_ROLE_NAME = "Administrador"

const RESOURCE_KEYS = [
    "categories",
    "subCategories",
    "products",
    "juices",
    "units",
    "presentations",
    "packagings",
    "packagingGroups",
    "rawMaterials",
    "rawMaterialTransformations",
    "ingredients",
    "destinations",
    "processingCosts",
    "users",
    "roles",
    "permissions",
    "salespeople",
    "clients",
]

const ACTION_SUFFIXES = ["view", "create", "edit", "delete"] as const
const EXTRA_PERMISSIONS = [
    { name: "transformationSettings:view" },
    { name: "transformationSettings:create" },
    { name: "transformationSettings:edit" },
    { name: "laborTemplates:view" },
    { name: "laborTemplates:create" },
    { name: "laborTemplates:edit" },
    { name: "laborTemplates:delete" },
    { name: "quotes:view" },
    { name: "quotes:calculate" },
    // Revisión gerencial: ver costos internos de un pedido pendiente, definir la ganancia por libra y aprobarlo.
    { name: "quotes:review" },
    // Descargar la hoja técnica de costos (Excel con el desglose interno completo): administración y gerencia.
    { name: "quotes:technicalSheet" },
    { name: "quoteDrafts:view" },
    // Seguimiento de cotizaciones a la medida guardadas: ver (lista + detalle) y editar (estado).
    { name: "customQuotes:view" },
    { name: "customQuotes:edit" },
    { name: "dashboard:view" },
]

export const PERMISSIONS = [
    { name: "genericPackaging:view" }, { name: "genericPackaging:create" }, { name: "genericPackaging:edit" },
    { name: "palletKit:view" }, { name: "palletKit:edit" },
    ...RESOURCE_KEYS.flatMap(resourceKey =>
        ACTION_SUFFIXES.map(actionSuffix => ({
            name: `${resourceKey}:${actionSuffix}`,
        }))
    ),
    ...EXTRA_PERMISSIONS]
