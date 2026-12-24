#!/usr/bin/env node
/**
 * Runner centralizado de todas las migraciones.
 * Ejecutar: node server/migrations/run_all_migrations.js
 *
 * IMPORTANTE: el orden importa por dependencias entre tablas.
 */
import 'dotenv/config';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const node = process.execPath;

// Ejecutar un archivo JS como subproceso
function runFile(file) {
  execFileSync(node, [join(__dirname, file)], {
    stdio: 'inherit',
    env: process.env,
  });
}

// Importar y llamar una función exportada
async function runFn(file, fnName) {
  const mod = await import(join(__dirname, file));
  if (typeof mod[fnName] !== 'function') {
    throw new Error(`Función '${fnName}' no encontrada en ${file}`);
  }
  await mod[fnName]();
}

const steps = [
  // Primero el esquema base: todo lo demás son ALTER incrementales sobre él.
  { name: 'Esquema base (db/schema.sql)',    run: () => runFn('apply_base_schema.js', 'applyBaseSchema') },

  // Tablas del pipeline de café (versión SQLite; run_coffee_migration.js es el
  // equivalente legacy en sintaxis PostgreSQL y no se usa).
  { name: 'Coffee pipeline tables',          run: () => runFn('create_coffee_tables.js', 'createCoffeeTables') },

  // Self-executing (tienen process.exit internamente → subproceso)
  { name: 'Roast fields on lots',            run: () => runFile('add_roast_fields.js') },
  { name: 'Labels tables',                   run: () => runFile('create_labels_tables.js') },
  { name: 'Google auth column',              run: () => runFile('add_google_auth.js') },

  // Exportan función → import directo
  { name: 'Origin fields on coffee_harvests', run: () => runFn('add_origin_fields_to_coffee_harvests.js', 'addOriginFieldsToCoffeeHarvests') },
  { name: 'Farms table',                     run: () => runFn('create_farms_table.js', 'createFarmsTable') },
  { name: 'Finance tables',                  run: () => runFn('create_finance_tables.js', 'createFinanceTables') },
  { name: 'Inventory tables',                run: () => runFn('create_inventory_tables.js', 'migrateInventoryTables') },
  { name: 'Customer orders tables',          run: () => runFn('create_customer_orders.js', 'createCustomerOrdersTables') },
  { name: 'Subscriptions tables',            run: () => runFn('create_subscriptions.js', 'createSubscriptionsTables') },
  { name: 'Currency on customer_orders',     run: () => runFn('add_currency_to_orders.js', 'addCurrencyToOrders') },
  { name: 'Geocoding on orders',             run: () => runFn('add_geocoding_to_orders.js', 'addGeocodingToOrders') },
  { name: 'Split name fields',               run: () => runFn('split_name_fields.js', 'splitNameFields') },
  { name: 'Product store columns (slug, i18n)', run: () => runFn('add_product_store_columns.js', 'addProductStoreColumns') },
  { name: 'Product variants table',          run: () => runFn('add_product_variants.js', 'addProductVariants') },
  { name: 'Variant id on inventory_movements', run: () => runFn('add_variant_id_to_movements.js', 'addVariantIdToMovements') },
  { name: 'Newsletter subscribers table',    run: () => runFn('add_newsletter_subscribers.js', 'addNewsletterSubscribers') },
  { name: 'Newsletter unsubscribe token',    run: () => runFn('add_newsletter_unsubscribe_token.js', 'addNewsletterUnsubscribeToken') },
  { name: 'Blog posts table + seed',         run: () => runFn('add_blog_posts.js', 'addBlogPosts') },
  { name: 'Blog posts (lote 2: 5 posts)',     run: () => runFn('add_blog_posts_batch2.js', 'addBlogPostsBatch2') },
  { name: 'Product reviews table',           run: () => runFn('add_product_reviews.js', 'addProductReviews') },
  { name: 'Gift sets column + seed',         run: () => runFn('add_gift_sets.js', 'addGiftSets') },
  // Reconstruye products desde su DDL vivo para ampliar el CHECK de category (conserva columnas añadidas antes o después).
  { name: 'Línea de cacao (categoría + seed)', run: () => runFn('add_cacao_line.js', 'addCacaoLine') },
  { name: 'System tables (error_logs + system_changelog)', run: () => runFn('add_system_tables.js', 'addSystemTables') },
  { name: 'Demand forecasts table',          run: () => runFn('create_demand_forecasts.js', 'createDemandForecasts') },
  { name: 'CRM tables + overview view',      run: () => runFn('create_crm_tables.js', 'createCrmTables') },
  { name: 'ML sales fields (buyer/status)',  run: () => runFn('add_ml_sales_fields.js', 'addMlSalesFields') },
  { name: 'Lot movements table',             run: () => runFn('create_lot_movements.js', 'createLotMovements') },
  { name: 'Account tables (addresses/favorites/preferences)', run: () => runFn('create_account_tables.js', 'createAccountTables') },
  { name: 'Shipments tables (Mipaquete)',      run: () => runFn('create_shipments.js', 'createShipmentsTables') },
  { name: 'Logistics hardening columns',       run: () => runFn('add_logistics_hardening.js', 'addLogisticsHardening') },
  { name: 'Shipping provider (Mipaquete / Interrapidísimo)', run: () => runFn('add_shipping_provider.js', 'addShippingProvider') },
  // Envia.com entrega la URL de rastreo con la guía.
  { name: 'Shipments: URL de rastreo (Envia.com)', run: () => runFn('add_shipment_tracking_url.js', 'addShipmentTrackingUrl') },
  { name: 'Documento del comprador en customer_orders', run: () => runFn('add_customer_document.js', 'addCustomerDocument') },
  // El checkout cotiza con Envia.com por el DANE del destino.
  { name: 'DANE del destino en customer_orders', run: () => runFn('add_order_shipping_dane.js', 'addOrderShippingDane') },
  { name: 'Pasarela y datos de ePayco en subscriptions', run: () => runFn('add_subscription_payment_provider.js', 'addSubscriptionPaymentProvider') },
  { name: 'Labels extended fields (region/climate/roast_date)', run: () => runFn('add_labels_extended_fields.js', 'addLabelsExtendedFields') },
  // Debe ir después de las tablas del pipeline de café: hace backfill del ledger a partir de ellas.
  { name: 'Storage: maestro de ubicaciones + ledger', run: () => runFn('create_storage_locations.js', 'createStorageLocations') },
  // Después de finance tables (usa accounting_accounts/journals) y del pipeline de café.
  { name: 'Costeo: lot_costs + insumos de empaque', run: () => runFn('create_cost_tracking.js', 'createCostTracking') },
  // Precio FNC: histórico del boletín + datos de compra al caficultor en coffee_harvests.
  { name: 'Precio FNC + compra al caficultor', run: () => runFn('create_fnc_price_tables.js', 'createFncPriceTables') },
  // Correo (Resend): recuperación de contraseña, supresiones por rebote/queja y campañas del boletín.
  { name: 'Email tables (reset tokens, supresiones, campañas)', run: () => runFn('create_email_tables.js', 'createEmailTables') },
  // Login de admins con GitHub: columna github_id y revocación de sesiones de admin por contraseña.
  { name: 'GitHub admin auth (github_id)',   run: () => runFn('add_github_admin_auth.js', 'addGithubAdminAuth') },
  // Cafés de Finca Rengifo (Huila) con fotos reales del empaque.
  { name: 'Cafés Isnos Geisha y Pitalito Sidra', run: () => runFn('add_huila_microlots.js', 'addHuilaMicrolots') },
  // Saca de la tienda los productos demo que siguen con fotos de Unsplash.
  { name: 'Retiro de productos demo', run: () => runFn('retire_demo_products.js', 'retireDemoProducts') },
  // Centralizador de stock con MercadoLibre: OAuth, vínculos producto-publicación y descuentos por orden.
  { name: 'MercadoLibre: centralizador de stock', run: () => runFn('create_ml_stock_sync.js', 'createMlStockSync') },
  // Asistente con IA del panel: conversaciones, consumo, auditoría y topes (docs/plan-asistente.md).
  { name: 'Asistente del panel', run: () => runFn('create_asistente_tables.js', 'createAsistenteTables') },
  // Barrio, indicaciones, nota y cotización de Envia elegida en el checkout.
  { name: 'Datos de entrega y cotización en customer_orders', run: () => runFn('add_order_delivery_details.js', 'addOrderDeliveryDetails') },
  // App de ingreso con IA: ficha técnica en products y caché de fichas leídas.
  { name: 'Ingreso de productos con IA', run: () => runFn('add_ingreso_productos.js', 'addIngresoProductos') },
  // Facturas de proveedor en la app de ingreso: caché de lecturas e índice por proveedor y número.
  { name: 'Facturas de proveedor en el ingreso', run: () => runFn('add_factura_proveedor.js', 'addFacturaProveedor') },
  // Seguimiento de despachos: fecha de entrega, correo de entregado y recibido del cliente.
  { name: 'Entrega y recibido en shipments', run: () => runFn('add_shipment_receipt.js', 'addShipmentReceipt') },
  // Idioma del pedido: los correos del pedido salen en el idioma del sitio donde se compró.
  { name: 'Idioma del pedido en customer_orders', run: () => runFn('add_order_lang.js', 'addOrderLang') },
  { name: 'Idioma del boletín y de las suscripciones', run: () => runFn('add_email_lang.js', 'addEmailLang') },
];

async function runAll() {
  console.log('🚀 Ejecutando todas las migraciones...\n');
  let ok = 0;
  let failed = 0;

  for (const step of steps) {
    process.stdout.write(`  ▶ ${step.name}... `);
    try {
      await step.run();
      console.log('✅');
      ok++;
    } catch (err) {
      console.log(`❌ ${err.message}`);
      failed++;
    }
  }

  console.log(`\n─────────────────────────────────`);
  console.log(`✅ Exitosas: ${ok}  ❌ Fallidas: ${failed}`);
  if (failed > 0) {
    console.log('Revisa los errores. Las migraciones con IF NOT EXISTS son seguras de re-ejecutar.');
    // MIGRATE_SOFT_FAIL=1 → no bloquear (p. ej. hook de build en Vercel): los
    // fallos suelen ser de re-ejecución (columna ya existe) y son inofensivos.
    if (process.env.MIGRATE_SOFT_FAIL) {
      console.log('MIGRATE_SOFT_FAIL activo → se continúa sin bloquear el build.');
      process.exit(0);
    }
    process.exit(1);
  }
  process.exit(0);
}

runAll();
