export const INITIAL_PACKAGING_SHEET = "Materiales de Empaque"
export const INITIAL_PRODUCT_SHEET = "Productos y Variantes"
// Columnas de la plantilla. El nivel (individual/intermedio/paletización) y el tipo de paletización
// salen del catálogo por CÓDIGO MP: el usuario ya no los repite en el Excel.
export const INITIAL_PACKAGING_COLUMNS = {
    skuCode: { header: "SKU / NÚMERO DE ARTÍCULO", aliases: ["sku / numero de articulo", "sku", "codigo sku"] },
    packagingCode: { header: "CÓDIGO MP", aliases: ["codigo mp", "packaging code"] },
    group: { header: "GRUPO DE OPCIONES", aliases: ["grupo de opciones", "option group"] },
    isDefault: { header: "PREDETERMINADO", aliases: ["predeterminado", "default"] },
    basis: { header: "FORMA DE CONSUMO", aliases: ["forma de consumo", "consumption basis"] },
    quantity: { header: "CANTIDAD", aliases: ["cantidad", "quantity"] },
}
// Plantillas anteriores: si traen TIPO DE MATERIAL lleno, se sigue validando contra el catálogo.
export const INITIAL_PACKAGING_LEGACY_COLUMNS = {
    materialType: { header: "TIPO DE MATERIAL", aliases: ["tipo de material", "material type"] },
}

export { INITIAL_MATERIAL_TYPES } from "../../packaging/constants/packagingImport.constant"
