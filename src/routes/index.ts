import genericPackagingRouter from "../features/genericPackaging/routes/genericPackaging.routes"
import { Router } from "express"
import packagingGroupRouter from "../features/packagingGroup/routes/packagingGroup.routes"
import palletKitRouter from "../features/palletKit/routes/palletKit.routes"
import categoryRouter from "../features/category/routes/category.routes"
import subCategoryRouter from "../features/category/routes/subCategory.routes"
import productRouter from "../features/product/routes/product.routes"
import productSetupRouter from "../features/productSetup/routes/productSetup.routes"
import technicalSheetRouter from "../features/technicalSheet/routes/technicalSheet.routes"
import productPackagingImportRouter from "../features/product/routes/productPackagingImport.routes"
import unitRouter from "../features/unit/routes/unit.routes"
import packagingRouter from "../features/packaging/routes/packaging.routes"
import presentationRouter from "../features/presentation/routes/presentation.routes"
import rawMaterialRouter from "../features/rawMaterial/routes/rawMaterial.routes"
import rawMaterialTransformationRouter from "../features/rawMaterialTransformation/routes/rawMaterialTransformation.routes"
import laborTemplateRouter from "../features/rawMaterialTransformation/routes/laborTemplate.routes"
import transformationConfigurationRouter from "../features/rawMaterialTransformation/routes/transformationConfiguration.routes"
import unprocessedRawMaterialRouter from "../features/rawMaterialTransformation/routes/unprocessedRawMaterial.routes"
import lineCapacityRouter from "../features/rawMaterialTransformation/routes/lineCapacity.routes"
import productionImportRouter from "../features/rawMaterialTransformation/routes/productionImport.routes"
import repackingCapacityRouter from "../features/rawMaterialTransformation/routes/repackingCapacity.routes"
import ingredientRouter from "../features/ingredient/routes/ingredient.routes"
import destinationRouter from "../features/destination/routes/destination.routes"
import productVariantRouter from "../features/product/routes/productVariant.routes"
import productRawMaterialRouter from "../features/product/routes/productRawMaterial.routes"
import productIngredientRouter from "../features/product/routes/productIngredient.routes"
import productVariantPalletMaterialRouter from "../features/product/routes/productVariantPalletMaterial.routes"
import productVariantUnitMaterialRouter from "../features/product/routes/productVariantUnitMaterial.routes"
import productVariantIntermediateMaterialRouter from "../features/product/routes/productVariantIntermediateMaterial.routes"
import loginRouter from "../features/accessControl/login/routes/login.routes"
import userRouter from "../features/accessControl/user/routes/user.routes"
import roleRouter from "../features/accessControl/roles/routes/role.routes"
import permissionRouter from "../features/accessControl/permissions/routes/permission.routes"
import rolePermissionRouter from "../features/accessControl/rolePermissions/routes/rolePermission.routes"
import salespersonRouter from "../features/salesperson/routes/salesperson.routes"
import clientRouter from "../features/client/routes/client.routes"
import clientImportRouter from "../features/client/routes/clientImport.routes"
import salespersonLoginRouter from "../features/salesperson/routes/salespersonLogin.routes"
import quoteRouter from "../features/quote/routes/quote.routes"
import adminQuoteRouter from "../features/quote/routes/adminQuote.routes"
import adminCatalogQuoteRouter from "../features/customQuote/routes/adminCatalogQuote.routes"
import adminQuoteDraftRouter from "../features/quoteDraft/routes/adminQuoteDraft.routes"
import customQuoteRouter from "../features/customQuote/routes/customQuote.routes"
import adminCustomQuoteRouter from "../features/customQuote/routes/adminCustomQuote.routes"
import quoteReviewRouter from "../features/quoteReview/routes/quoteReview.routes"
import adminQuoteReviewRouter from "../features/quoteReview/routes/adminQuoteReview.routes"
import dashboardRouter from "../features/dashboard/routes/dashboard.routes"
import processingCostRouter from "../features/processingCost/routes/processingCost.routes"

import juiceRouter from "../features/juice/routes/juice.routes"

const appRouter = Router()
appRouter.use("/generic-packaging-configurations", genericPackagingRouter)

appRouter.use("/login", loginRouter)
appRouter.use("/users", userRouter)
appRouter.use("/roles", roleRouter)
appRouter.use("/roles", rolePermissionRouter)
appRouter.use("/permissions", permissionRouter)
appRouter.use("/salespeople", salespersonRouter)
appRouter.use("/clients", clientRouter)
appRouter.use("/admin/clients", clientImportRouter)
appRouter.use("/salesperson-login", salespersonLoginRouter)
appRouter.use("/quotes", quoteRouter)
appRouter.use("/admin/quotes", adminCatalogQuoteRouter)
appRouter.use("/admin/quotes", adminQuoteRouter)
appRouter.use("/admin/quote-drafts", adminQuoteDraftRouter)
appRouter.use("/custom-quotes", customQuoteRouter)
appRouter.use("/admin/custom-quotes", adminCustomQuoteRouter)
appRouter.use("/quote-reviews", quoteReviewRouter)
appRouter.use("/admin/quote-reviews", adminQuoteReviewRouter)
appRouter.use("/admin/dashboard", dashboardRouter)

appRouter.use("/admin/juices", juiceRouter)

appRouter.use("/categories", categoryRouter)
appRouter.use("/sub-categories", subCategoryRouter)
appRouter.use("/products", productRouter)
// Recorrido guiado (GET /products/:id/setup, POST /products/:id/setup/complete).
appRouter.use("/products", productSetupRouter)
// Hoja técnica de costos (.xlsx) del cotizador interno: solo administración y gerencia.
appRouter.use("/technical-sheets", technicalSheetRouter)
appRouter.use("/product-packaging-materials", productPackagingImportRouter)
appRouter.use("/units", unitRouter)
appRouter.use("/packagings", packagingRouter)
appRouter.use("/packaging-groups", packagingGroupRouter)
appRouter.use("/pallet-kit", palletKitRouter)
appRouter.use("/presentations", presentationRouter)
appRouter.use("/raw-materials", rawMaterialRouter)
appRouter.use("/raw-material-transformations", rawMaterialTransformationRouter)
appRouter.use("/labor-templates", laborTemplateRouter)
appRouter.use("/transformation-configurations", transformationConfigurationRouter)
appRouter.use("/unprocessed-raw-materials", unprocessedRawMaterialRouter)
appRouter.use("/line-capacities", lineCapacityRouter)
// Carga masiva del libro Producción (orígenes, rendimientos, rutas y costos de transformación).
appRouter.use("/production-import", productionImportRouter)
appRouter.use("/repacking-capacities", repackingCapacityRouter)
appRouter.use("/ingredients", ingredientRouter)
appRouter.use("/destinations", destinationRouter)
appRouter.use("/processing-costs", processingCostRouter)
appRouter.use("/product-variants", productVariantRouter)
appRouter.use("/product-raw-materials", productRawMaterialRouter)
appRouter.use("/product-ingredients", productIngredientRouter)
appRouter.use("/product-variant-pallet-materials", productVariantPalletMaterialRouter)
appRouter.use("/product-variant-unit-materials", productVariantUnitMaterialRouter)
appRouter.use("/product-variant-intermediate-materials", productVariantIntermediateMaterialRouter)

export default appRouter
