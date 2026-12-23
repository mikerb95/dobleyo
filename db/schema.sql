-- DobleYo relational schema (Turso/SQLite)

-- Users
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255),
    google_id VARCHAR(255) UNIQUE,
    apple_id VARCHAR(255),
    github_id VARCHAR(255),
    first_name VARCHAR(80),
    last_name VARCHAR(80),
    name VARCHAR(120),
    mobile_phone VARCHAR(20),
    landline_phone VARCHAR(20),
    tax_id VARCHAR(50),
    city VARCHAR(120),
    state_province VARCHAR(120),
    country VARCHAR(120) DEFAULT 'Colombia',
    address TEXT,
    role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('admin', 'client', 'provider', 'caficultor')),
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    caficultor_status TEXT NOT NULL DEFAULT 'none' CHECK (caficultor_status IN ('none', 'pending', 'approved', 'rejected')),
    last_login_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_caficultor_status ON users(caficultor_status);
CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple_id ON users(apple_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_github_id ON users(github_id);

-- Caficultor Applications
CREATE TABLE IF NOT EXISTS caficultor_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT NOT NULL,
    farm_name VARCHAR(160) NOT NULL,
    region VARCHAR(80) NOT NULL,
    altitude INT,
    hectares DECIMAL(10,2),
    varieties_cultivated TEXT,
    certifications TEXT,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_notes TEXT,
    reviewed_by BIGINT,
    reviewed_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_caficultor_apps_user ON caficultor_applications(user_id);
CREATE INDEX IF NOT EXISTS idx_caficultor_apps_status ON caficultor_applications(status);

-- Providers Profile
CREATE TABLE IF NOT EXISTS providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT NOT NULL,
    company_name VARCHAR(160) NOT NULL,
    tax_id VARCHAR(50),
    phone VARCHAR(40),
    address TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Refresh Tokens
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT NOT NULL,
    token_hash VARCHAR(255) NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    replaced_by_token VARCHAR(255),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id BIGINT,
    action VARCHAR(64) NOT NULL,
    entity_type VARCHAR(64),
    entity_id VARCHAR(64),
    details TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
-- Bloqueo por cuenta del login: cuenta los LOGIN_FAILED recientes de un usuario.
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_action ON audit_logs(user_id, action, created_at);

-- Products
CREATE TABLE IF NOT EXISTS products (
    id VARCHAR(50) PRIMARY KEY,
    sku VARCHAR(100) UNIQUE,
    slug TEXT UNIQUE, -- URL pública del producto (/producto/:slug)
    name VARCHAR(160) NOT NULL,
    name_en TEXT, -- Nombre para el sitio en inglés (en.dobleyo.cafe)
    description TEXT,
    category TEXT NOT NULL DEFAULT 'cafe' CHECK (category IN ('cafe', 'accesorio', 'merchandising', 'cacao')),
    subcategory VARCHAR(80), -- Para cafés: origen. Para accesorios: tipo (prensa, chemex, filtros, etc)
    origin VARCHAR(120), -- Para cafés
    process VARCHAR(80), -- Para cafés: lavado, honey, natural
    roast VARCHAR(80), -- Para cafés: claro, medio, oscuro
    tasting_notes TEXT, -- JSON {"es":[...],"en":[...]}
    price INTEGER NOT NULL,
    price_usd INTEGER, -- Precio para el catálogo B2B/USA
    cost INTEGER, -- Costo de adquisición/producción
    rating DECIMAL(3,1) DEFAULT 0,
    is_deal BOOLEAN DEFAULT FALSE,
    is_bestseller BOOLEAN DEFAULT FALSE,
    is_new BOOLEAN DEFAULT FALSE,
    is_fast BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE, -- Producto visible en tienda
    image_url TEXT,
    images TEXT, -- Array de URLs de imágenes adicionales
    stock_quantity INTEGER NOT NULL DEFAULT 0, -- Stock actual disponible
    stock_reserved INTEGER NOT NULL DEFAULT 0, -- Stock reservado en pedidos
    stock_min INTEGER DEFAULT 0, -- Stock mínimo antes de alertar
    weight DECIMAL(10,2), -- Peso del producto
    weight_unit TEXT DEFAULT 'g' CHECK (weight_unit IN ('g', 'kg', 'ml', 'l', 'unidad')),
    dimensions VARCHAR(100), -- Dimensiones para accesorios
    meta_keywords TEXT, -- SEO
    meta_description TEXT, -- SEO
    -- Ficha técnica (app de ingreso, migración add_ingreso_productos.js)
    variety TEXT, -- Para cafés: Geisha, Caturra, Pink Bourbon...
    altitude_min INTEGER, -- msnm
    altitude_max INTEGER, -- msnm
    producer TEXT,
    farm TEXT,
    sca_score REAL,
    brand TEXT, -- Para accesorios: marca
    description_en TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_active);
CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);

-- Product Reviews (Reseñas de clientes, moderadas antes de publicarse)
-- Creada originalmente por server/migrations/add_product_reviews.js. Se declara
-- aquí porque la tienda pública calcula el rating agregado desde esta tabla y
-- un entorno sin la migración aplicada dejaría el catálogo sin calificaciones.
CREATE TABLE IF NOT EXISTS product_reviews (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id    VARCHAR(50) NOT NULL,
    user_id       BIGINT NULL,
    reviewer_name VARCHAR(100) NOT NULL,
    rating        INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment       TEXT,
    is_approved   INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id)    REFERENCES users(id)    ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_product  ON product_reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_reviews_approved ON product_reviews(is_approved);

-- Product Variants (Variantes de producto: tamaño y molienda)
CREATE TABLE IF NOT EXISTS product_variants (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id    VARCHAR(50) NOT NULL,
    size_label    VARCHAR(30),          -- "125g", "250g", "500g", "1kg"
    grind_label   VARCHAR(30),          -- "Grano Entero", "Espresso", "Filtro", "Moka"
    price_cop     INTEGER NOT NULL,     -- precio total COP (precio completo, no ajuste)
    stock_quantity INTEGER NOT NULL DEFAULT 0,
    sku_suffix    VARCHAR(30),          -- sufijo al SKU base ej: "-250-ESP"
    is_active     INTEGER NOT NULL DEFAULT 1,
    sort_order    INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pv_product ON product_variants(product_id);
CREATE INDEX IF NOT EXISTS idx_pv_active  ON product_variants(is_active);

-- Inventory Movements (Trazabilidad de movimientos de stock)
CREATE TABLE IF NOT EXISTS inventory_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id VARCHAR(50) NOT NULL,
    variant_id INTEGER, -- NULL = movimiento del producto; con valor = movimiento de esa variante
    movement_type TEXT NOT NULL CHECK (movement_type IN ('entrada', 'salida', 'ajuste', 'merma', 'devolucion')),
    quantity INTEGER NOT NULL,
    quantity_before INTEGER NOT NULL,
    quantity_after INTEGER NOT NULL,
    reason VARCHAR(255),
    reference VARCHAR(100), -- Número de orden, lote, factura, etc
    notes TEXT,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_inv_movements_product ON inventory_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_inv_movements_type ON inventory_movements(movement_type);
CREATE INDEX IF NOT EXISTS idx_inv_movements_date ON inventory_movements(created_at);

-- Product Suppliers (Proveedores de productos)
CREATE TABLE IF NOT EXISTS product_suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name VARCHAR(160) NOT NULL,
    contact_name VARCHAR(120),
    email VARCHAR(255),
    phone VARCHAR(40),
    address TEXT,
    tax_id VARCHAR(50),
    payment_terms VARCHAR(255), -- Términos de pago
    notes TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL
);

-- Product-Supplier relationship
CREATE TABLE IF NOT EXISTS product_supplier_prices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id VARCHAR(50) NOT NULL,
    supplier_id BIGINT NOT NULL,
    cost_price INTEGER NOT NULL,
    currency VARCHAR(3) DEFAULT 'COP',
    minimum_order_quantity INTEGER DEFAULT 1,
    lead_time_days INTEGER, -- Días de entrega
    last_order_date DATE,
    is_preferred BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES product_suppliers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_prod_supplier_product ON product_supplier_prices(product_id);
CREATE INDEX IF NOT EXISTS idx_prod_supplier_supplier ON product_supplier_prices(supplier_id);

-- Lots
CREATE TABLE IF NOT EXISTS lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(40) NOT NULL UNIQUE,
    name VARCHAR(160),
    origin VARCHAR(160),
    farm VARCHAR(160),
    producer VARCHAR(160),
    altitude VARCHAR(60),
    variety VARCHAR(120),
    shade_system VARCHAR(120),
    climate VARCHAR(120),
    process VARCHAR(80),
    roast VARCHAR(80),
    harvest_date DATE,
    roast_date DATE,
    moisture VARCHAR(20),
    score DECIMAL(4,1),
    notes TEXT,
    product_id VARCHAR(50) NULL,
    estado TEXT NOT NULL DEFAULT 'verde' CHECK (estado IN ('verde', 'tostado')),
    fecha_tostado DATE NULL,
    parent_lot_id BIGINT NULL,
    weight DECIMAL(10,2),
    weight_unit TEXT NOT NULL DEFAULT 'kg' CHECK (weight_unit IN ('g', 'kg')),
    aroma VARCHAR(255),
    flavor_notes VARCHAR(255),
    acidity VARCHAR(80),
    body VARCHAR(80),
    balance VARCHAR(80),
    presentation VARCHAR(120),
    grind VARCHAR(80),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (product_id) REFERENCES products(id),
    FOREIGN KEY (parent_lot_id) REFERENCES lots(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_lots_code ON lots(code);
CREATE INDEX IF NOT EXISTS idx_lots_product ON lots(product_id);
CREATE INDEX IF NOT EXISTS idx_lots_estado ON lots(estado);
CREATE INDEX IF NOT EXISTS idx_lots_parent ON lots(parent_lot_id);

-- Lot Movements (ajustes de peso de lotes de café: entrada/salida/ajuste/merma)
CREATE TABLE IF NOT EXISTS lot_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lot_id INTEGER NOT NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('entrada', 'salida', 'ajuste', 'merma')),
    quantity DECIMAL(10,2) NOT NULL,
    weight_before DECIMAL(10,2) NOT NULL,
    weight_after DECIMAL(10,2) NOT NULL,
    reason VARCHAR(255),
    reference VARCHAR(100),
    notes TEXT,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_lot_movements_lot ON lot_movements(lot_id);
CREATE INDEX IF NOT EXISTS idx_lot_movements_date ON lot_movements(created_at);

-- Sales Tracking (MercadoLibre)
CREATE TABLE IF NOT EXISTS sales_tracking (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ml_order_id BIGINT NOT NULL UNIQUE,
    purchase_date TIMESTAMP NOT NULL,
    total_amount DECIMAL(12,2) NOT NULL,
    order_status VARCHAR(80),
    shipping_method VARCHAR(120),
    recipient_city VARCHAR(160),
    recipient_state VARCHAR(160),
    recipient_country VARCHAR(120),
    recipient_zip_code VARCHAR(20),
    latitude DECIMAL(10,8),
    longitude DECIMAL(10,8),
    products TEXT NOT NULL,
    sync_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sales_ml_order_id ON sales_tracking(ml_order_id);
CREATE INDEX IF NOT EXISTS idx_sales_purchase_date ON sales_tracking(purchase_date);
CREATE INDEX IF NOT EXISTS idx_sales_city ON sales_tracking(recipient_city);

-- Centralizador de stock con MercadoLibre (migración create_ml_stock_sync.js).
-- ml_oauth: conexión OAuth del vendedor (una fila, tokens cifrados AES-256-GCM).
CREATE TABLE IF NOT EXISTS ml_oauth (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    ml_user_id        TEXT NOT NULL,
    nickname          TEXT,
    access_token_enc  TEXT NOT NULL,
    refresh_token_enc TEXT NOT NULL,
    expires_at        TEXT NOT NULL,
    scope             TEXT,
    connected_by      INTEGER,
    connected_at      TEXT NOT NULL DEFAULT (datetime('now')),
    refreshed_at      TEXT,
    last_error        TEXT,
    last_error_at     TEXT
);

-- ml_listings: publicación (y variación) de ML ligada a un producto o variante del sitio.
CREATE TABLE IF NOT EXISTS ml_listings (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id       VARCHAR(50) NOT NULL,
    variant_id       INTEGER,
    ml_item_id       TEXT NOT NULL,
    ml_variation_id  TEXT NOT NULL DEFAULT '', -- '' = publicación sin variaciones
    title            TEXT,
    permalink        TEXT,
    logistic_type    TEXT,                     -- 'fulfillment' = Full: ML maneja el stock
    stock_buffer     INTEGER NOT NULL DEFAULT 0 CHECK (stock_buffer >= 0), -- unidades que no se ofrecen en ML
    is_active        INTEGER NOT NULL DEFAULT 1,
    pending_push     INTEGER NOT NULL DEFAULT 1,
    last_pushed_qty  INTEGER,
    last_pushed_at   TEXT,
    ml_available_qty INTEGER,
    ml_status        TEXT,
    ml_checked_at    TEXT,
    last_error       TEXT,
    last_error_at    TEXT,
    linked_at        TEXT NOT NULL DEFAULT (datetime('now')), -- órdenes anteriores no descuentan stock
    created_by       INTEGER,
    updated_at       TEXT,
    UNIQUE (ml_item_id, ml_variation_id),
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ml_listings_product ON ml_listings(product_id);
CREATE INDEX IF NOT EXISTS idx_ml_listings_pending ON ml_listings(pending_push) WHERE is_active = 1;

-- ml_order_stock: descuento local por ítem de orden ML (idempotencia y reposición exacta).
CREATE TABLE IF NOT EXISTS ml_order_stock (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    ml_order_id      TEXT NOT NULL,
    listing_id       INTEGER,
    ml_item_id       TEXT NOT NULL,
    ml_variation_id  TEXT NOT NULL DEFAULT '',
    product_id       VARCHAR(50) NOT NULL,
    variant_id       INTEGER,
    quantity         INTEGER NOT NULL,
    deducted_qty     INTEGER NOT NULL DEFAULT 0, -- lo que de verdad se descontó (menor si hubo sobreventa)
    oversold         INTEGER NOT NULL DEFAULT 0,
    applied_at       TEXT NOT NULL DEFAULT (datetime('now')),
    reverted_at      TEXT,
    UNIQUE (ml_order_id, ml_item_id, ml_variation_id)
);
CREATE INDEX IF NOT EXISTS idx_ml_order_stock_order ON ml_order_stock(ml_order_id);
CREATE INDEX IF NOT EXISTS idx_sales_state ON sales_tracking(recipient_state);

-- Demand Forecasts (Pronóstico de demanda — analítica con Python)
-- Escrita por api/ml/recompute.py a partir de sales_tracking. El backend Node solo lee.
-- metric: 'units' (demanda por SKU) | 'revenue' (ingresos totales agregados).
-- product_key: título normalizado del producto ML, o 'TOTAL' para ingresos.
CREATE TABLE IF NOT EXISTS demand_forecasts (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    product_key    TEXT    NOT NULL,
    product_ml_id  TEXT,
    metric         TEXT    NOT NULL DEFAULT 'units',
    period_start   TEXT    NOT NULL,           -- lunes (ISO) de la semana pronosticada
    horizon_index  INTEGER NOT NULL,           -- 1..H semanas hacia adelante
    forecast_value REAL    NOT NULL,
    lower_bound    REAL,                        -- banda de confianza ~95%
    upper_bound    REAL,
    model_used     TEXT    NOT NULL DEFAULT 'moving_avg',
    history_weeks  INTEGER,
    generated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_demand_forecasts_key       ON demand_forecasts(product_key);
CREATE INDEX IF NOT EXISTS idx_demand_forecasts_metric    ON demand_forecasts(metric);
CREATE INDEX IF NOT EXISTS idx_demand_forecasts_generated ON demand_forecasts(generated_at);

-- Product Labels (Etiquetas para productos)
CREATE TABLE IF NOT EXISTS product_labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lot_id BIGINT,
    label_code VARCHAR(100) NOT NULL UNIQUE,
    sequence INT,
    qr_data TEXT,
    printed BOOLEAN DEFAULT FALSE,
    printed_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_product_labels_lot ON product_labels(lot_id);
CREATE INDEX IF NOT EXISTS idx_product_labels_code ON product_labels(label_code);
CREATE INDEX IF NOT EXISTS idx_product_labels_printed ON product_labels(printed);

-- Generated Labels (Etiquetas generadas - desde lotes o de cero)
CREATE TABLE IF NOT EXISTS generated_labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label_code VARCHAR(100) NOT NULL UNIQUE,
    lot_code VARCHAR(100),
    origin VARCHAR(160),
    variety VARCHAR(120),
    roast VARCHAR(80),
    process VARCHAR(80),
    altitude VARCHAR(60),
    farm VARCHAR(160),
    region VARCHAR(100),
    climate VARCHAR(50),
    roast_date DATE,
    acidity INT,
    body INT,
    balance INT,
    score DECIMAL(4,1),
    flavor_notes TEXT,
    qr_data TEXT,
    user_id BIGINT,
    printed BOOLEAN DEFAULT FALSE,
    printed_at TIMESTAMP NULL,
    sequence INT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_generated_labels_code ON generated_labels(label_code);
CREATE INDEX IF NOT EXISTS idx_generated_labels_lot_code ON generated_labels(lot_code);
CREATE INDEX IF NOT EXISTS idx_generated_labels_user ON generated_labels(user_id);
CREATE INDEX IF NOT EXISTS idx_generated_labels_printed ON generated_labels(printed);
CREATE INDEX IF NOT EXISTS idx_generated_labels_created ON generated_labels(created_at);

-- ==========================================
-- MÓDULO FINANCIERO / ACCOUNTING
-- ==========================================

-- Plan de Cuentas Contables (Chart of Accounts)
CREATE TABLE IF NOT EXISTS accounting_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN ('activo', 'pasivo', 'patrimonio', 'ingreso', 'gasto', 'costo')),
    account_subtype TEXT CHECK (account_subtype IN (
        'efectivo', 'banco', 'cuentas_por_cobrar', 'inventario', 'activo_fijo',
        'cuentas_por_pagar', 'prestamo', 'capital', 
        'venta_producto', 'venta_servicio', 'otro_ingreso',
        'gasto_operativo', 'gasto_administrativo', 'gasto_venta', 'costo_venta'
    )),
    parent_account_id BIGINT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    allow_reconciliation BOOLEAN DEFAULT FALSE, -- Para conciliación bancaria
    description TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (parent_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_code ON accounting_accounts(code);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_type ON accounting_accounts(account_type);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_parent ON accounting_accounts(parent_account_id);

-- Diarios Contables (Journals)
CREATE TABLE IF NOT EXISTS accounting_journals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(160) NOT NULL,
    journal_type TEXT NOT NULL CHECK (journal_type IN ('venta', 'compra', 'banco', 'caja', 'general', 'nomina')),
    default_account_id BIGINT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (default_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_acc_journals_type ON accounting_journals(journal_type);

-- Asientos Contables (Journal Entries)
CREATE TABLE IF NOT EXISTS accounting_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_number VARCHAR(50) NOT NULL UNIQUE,
    journal_id BIGINT NOT NULL,
    entry_date DATE NOT NULL,
    reference VARCHAR(100), -- Número de factura, orden, etc.
    description TEXT,
    total_debit DECIMAL(15,2) NOT NULL DEFAULT 0,
    total_credit DECIMAL(15,2) NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'publicado', 'cancelado')),
    user_id BIGINT,
    posted_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (journal_id) REFERENCES accounting_journals(id) ON DELETE RESTRICT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_acc_entries_journal ON accounting_entries(journal_id);
CREATE INDEX IF NOT EXISTS idx_acc_entries_date ON accounting_entries(entry_date);
CREATE INDEX IF NOT EXISTS idx_acc_entries_state ON accounting_entries(state);
CREATE INDEX IF NOT EXISTS idx_acc_entries_reference ON accounting_entries(reference);

-- Líneas de Asientos Contables (Journal Entry Lines - Partida Doble)
CREATE TABLE IF NOT EXISTS accounting_entry_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id BIGINT NOT NULL,
    account_id BIGINT NOT NULL,
    description VARCHAR(255),
    debit DECIMAL(15,2) NOT NULL DEFAULT 0,
    credit DECIMAL(15,2) NOT NULL DEFAULT 0,
    partner_id BIGINT NULL, -- Usuario relacionado (cliente/proveedor/caficultor)
    reconciled BOOLEAN DEFAULT FALSE, -- Para conciliación
    reconcile_ref VARCHAR(50), -- Referencia de conciliación
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (entry_id) REFERENCES accounting_entries(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounting_accounts(id) ON DELETE RESTRICT,
    FOREIGN KEY (partner_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_acc_entry_lines_entry ON accounting_entry_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_acc_entry_lines_account ON accounting_entry_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_acc_entry_lines_partner ON accounting_entry_lines(partner_id);
CREATE INDEX IF NOT EXISTS idx_acc_entry_lines_reconciled ON accounting_entry_lines(reconciled);

-- Cuentas Bancarias
CREATE TABLE IF NOT EXISTS bank_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_name VARCHAR(160) NOT NULL,
    account_number VARCHAR(50) NOT NULL,
    account_type TEXT NOT NULL CHECK (account_type IN ('ahorros', 'corriente', 'empresarial')),
    currency VARCHAR(3) DEFAULT 'COP',
    current_balance DECIMAL(15,2) NOT NULL DEFAULT 0,
    accounting_account_id BIGINT,
    is_active BOOLEAN DEFAULT TRUE,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_accounts_active ON bank_accounts(is_active);

-- Movimientos Bancarios
CREATE TABLE IF NOT EXISTS bank_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_account_id BIGINT NOT NULL,
    movement_date DATE NOT NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('deposito', 'retiro', 'transferencia_entrada', 'transferencia_salida', 'comision', 'interes')),
    amount DECIMAL(15,2) NOT NULL,
    balance_after DECIMAL(15,2) NOT NULL,
    reference VARCHAR(100),
    description TEXT,
    reconciled BOOLEAN DEFAULT FALSE,
    accounting_entry_id BIGINT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_bank_movements_account ON bank_movements(bank_account_id);
CREATE INDEX IF NOT EXISTS idx_bank_movements_date ON bank_movements(movement_date);
CREATE INDEX IF NOT EXISTS idx_bank_movements_reconciled ON bank_movements(reconciled);

-- Métodos de Pago
CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    method_type TEXT NOT NULL CHECK (method_type IN ('efectivo', 'transferencia', 'cheque', 'tarjeta_credito', 'tarjeta_debito', 'pse', 'otro')),
    is_active BOOLEAN DEFAULT TRUE,
    requires_reference BOOLEAN DEFAULT FALSE,
    accounting_account_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);

-- Órdenes de Compra (Purchase Orders)
CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number VARCHAR(50) NOT NULL UNIQUE,
    supplier_id BIGINT NULL, -- Puede ser product_supplier o caficultor (user)
    caficultor_id BIGINT NULL, -- Si es compra a caficultor
    order_date DATE NOT NULL,
    expected_delivery_date DATE,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmada', 'recibida', 'facturada', 'cancelada')),
    subtotal DECIMAL(15,2) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    total_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    notes TEXT,
    user_id BIGINT, -- Quien creó la orden
    confirmed_at TIMESTAMP NULL,
    received_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (supplier_id) REFERENCES product_suppliers(id) ON DELETE SET NULL,
    FOREIGN KEY (caficultor_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier ON purchase_orders(supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_caficultor ON purchase_orders(caficultor_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_state ON purchase_orders(state);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_date ON purchase_orders(order_date);

-- Líneas de Órdenes de Compra
CREATE TABLE IF NOT EXISTS purchase_order_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_order_id BIGINT NOT NULL,
    product_id VARCHAR(50) NULL, -- Si es producto existente
    description VARCHAR(255) NOT NULL, -- Descripción del ítem
    quantity DECIMAL(10,2) NOT NULL,
    unit_price DECIMAL(15,2) NOT NULL,
    tax_rate DECIMAL(5,2) DEFAULT 0, -- Porcentaje de IVA
    subtotal DECIMAL(15,2) NOT NULL,
    total DECIMAL(15,2) NOT NULL,
    quantity_received DECIMAL(10,2) DEFAULT 0,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_order_lines_order ON purchase_order_lines(purchase_order_id);

-- Facturas de Compra (Vendor Bills)
CREATE TABLE IF NOT EXISTS purchase_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number VARCHAR(50) NOT NULL UNIQUE,
    supplier_invoice_number VARCHAR(100), -- Número de factura del proveedor
    purchase_order_id BIGINT NULL, -- Relacionada con orden de compra
    supplier_id BIGINT NULL,
    caficultor_id BIGINT NULL,
    invoice_date DATE NOT NULL,
    due_date DATE NOT NULL,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmada', 'pagada_parcial', 'pagada', 'cancelada')),
    payment_term_days INT DEFAULT 0, -- Días de crédito
    subtotal DECIMAL(15,2) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    total_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    amount_paid DECIMAL(15,2) NOT NULL DEFAULT 0,
    amount_due DECIMAL(15,2) NOT NULL DEFAULT 0,
    notes TEXT,
    accounting_entry_id BIGINT NULL,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE SET NULL,
    FOREIGN KEY (supplier_id) REFERENCES product_suppliers(id) ON DELETE SET NULL,
    FOREIGN KEY (caficultor_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier ON purchase_invoices(supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_caficultor ON purchase_invoices(caficultor_id);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_state ON purchase_invoices(state);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_date ON purchase_invoices(invoice_date);
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_due_date ON purchase_invoices(due_date);
-- Factura del proveedor ya registrada (app de ingreso): no se suma dos veces al inventario.
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier_number ON purchase_invoices(supplier_id, supplier_invoice_number);

-- Líneas de Facturas de Compra
CREATE TABLE IF NOT EXISTS purchase_invoice_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_invoice_id BIGINT NOT NULL,
    product_id VARCHAR(50) NULL,
    description VARCHAR(255) NOT NULL,
    quantity DECIMAL(10,2) NOT NULL,
    unit_price DECIMAL(15,2) NOT NULL,
    tax_rate DECIMAL(5,2) DEFAULT 0,
    subtotal DECIMAL(15,2) NOT NULL,
    total DECIMAL(15,2) NOT NULL,
    accounting_account_id BIGINT NULL, -- Cuenta contable del gasto/costo
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (purchase_invoice_id) REFERENCES purchase_invoices(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_invoice_lines_invoice ON purchase_invoice_lines(purchase_invoice_id);

-- Facturas de Venta (Customer Invoices)
CREATE TABLE IF NOT EXISTS sales_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number VARCHAR(50) NOT NULL UNIQUE,
    customer_id BIGINT NOT NULL,
    invoice_date DATE NOT NULL,
    due_date DATE NOT NULL,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmada', 'pagada_parcial', 'pagada', 'cancelada')),
    payment_term_days INT DEFAULT 0,
    subtotal DECIMAL(15,2) NOT NULL DEFAULT 0,
    discount_amount DECIMAL(15,2) DEFAULT 0,
    tax_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    shipping_cost DECIMAL(15,2) DEFAULT 0,
    total_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    amount_paid DECIMAL(15,2) NOT NULL DEFAULT 0,
    amount_due DECIMAL(15,2) NOT NULL DEFAULT 0,
    ml_order_id BIGINT NULL, -- Relacionada con venta de MercadoLibre
    notes TEXT,
    accounting_entry_id BIGINT NULL,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (customer_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (ml_order_id) REFERENCES sales_tracking(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_customer ON sales_invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_state ON sales_invoices(state);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_date ON sales_invoices(invoice_date);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_due_date ON sales_invoices(due_date);
CREATE INDEX IF NOT EXISTS idx_sales_invoices_ml_order ON sales_invoices(ml_order_id);

-- Líneas de Facturas de Venta
CREATE TABLE IF NOT EXISTS sales_invoice_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_invoice_id BIGINT NOT NULL,
    product_id VARCHAR(50) NULL,
    description VARCHAR(255) NOT NULL,
    quantity DECIMAL(10,2) NOT NULL,
    unit_price DECIMAL(15,2) NOT NULL,
    discount_percent DECIMAL(5,2) DEFAULT 0,
    tax_rate DECIMAL(5,2) DEFAULT 0,
    subtotal DECIMAL(15,2) NOT NULL,
    total DECIMAL(15,2) NOT NULL,
    accounting_account_id BIGINT NULL, -- Cuenta de ingreso
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (sales_invoice_id) REFERENCES sales_invoices(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_invoice_lines_invoice ON sales_invoice_lines(sales_invoice_id);

-- Pagos (Payments - tanto recibidos como realizados)
CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_number VARCHAR(50) NOT NULL UNIQUE,
    payment_type TEXT NOT NULL CHECK (payment_type IN ('recibido', 'realizado')), -- Recibido = cobro, Realizado = pago
    payment_date DATE NOT NULL,
    partner_id BIGINT NOT NULL, -- Cliente o Proveedor/Caficultor
    amount DECIMAL(15,2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'COP',
    payment_method_id BIGINT NOT NULL,
    bank_account_id BIGINT NULL, -- Si aplica
    reference VARCHAR(100), -- Número de cheque, referencia de transferencia, etc.
    notes TEXT,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmado', 'conciliado', 'cancelado')),
    accounting_entry_id BIGINT NULL,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (partner_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods(id) ON DELETE RESTRICT,
    FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_type ON payments(payment_type);
CREATE INDEX IF NOT EXISTS idx_payments_partner ON payments(partner_id);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
CREATE INDEX IF NOT EXISTS idx_payments_state ON payments(state);

-- Asignación de Pagos a Facturas (Payment Allocations)
CREATE TABLE IF NOT EXISTS payment_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_id BIGINT NOT NULL,
    invoice_id BIGINT NOT NULL, -- Puede ser sales_invoice o purchase_invoice
    invoice_type TEXT NOT NULL CHECK (invoice_type IN ('venta', 'compra')),
    amount_allocated DECIMAL(15,2) NOT NULL,
    allocation_date DATE NOT NULL,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment ON payment_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_invoice ON payment_allocations(invoice_id, invoice_type);

-- Centro de Costos
CREATE TABLE IF NOT EXISTS cost_centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(160) NOT NULL,
    description TEXT,
    parent_cost_center_id BIGINT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (parent_cost_center_id) REFERENCES cost_centers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_cost_centers_parent ON cost_centers(parent_cost_center_id);

-- Presupuestos
CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name VARCHAR(160) NOT NULL,
    budget_year INT NOT NULL,
    budget_period TEXT NOT NULL CHECK (budget_period IN ('anual', 'semestral', 'trimestral', 'mensual')),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'aprobado', 'cerrado')),
    total_budget DECIMAL(15,2) NOT NULL DEFAULT 0,
    notes TEXT,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_budgets_year ON budgets(budget_year);
CREATE INDEX IF NOT EXISTS idx_budgets_state ON budgets(state);

-- Líneas de Presupuesto
CREATE TABLE IF NOT EXISTS budget_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    budget_id BIGINT NOT NULL,
    account_id BIGINT NOT NULL,
    cost_center_id BIGINT NULL,
    budgeted_amount DECIMAL(15,2) NOT NULL,
    actual_amount DECIMAL(15,2) NOT NULL DEFAULT 0,
    variance DECIMAL(15,2) NOT NULL DEFAULT 0,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounting_accounts(id) ON DELETE RESTRICT,
    FOREIGN KEY (cost_center_id) REFERENCES cost_centers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_budget_lines_budget ON budget_lines(budget_id);
CREATE INDEX IF NOT EXISTS idx_budget_lines_account ON budget_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_budget_lines_cost_center ON budget_lines(cost_center_id);

-- Notas Crédito/Débito
CREATE TABLE IF NOT EXISTS credit_debit_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_number VARCHAR(50) NOT NULL UNIQUE,
    note_type TEXT NOT NULL CHECK (note_type IN ('credito', 'debito')),
    document_type TEXT NOT NULL CHECK (document_type IN ('venta', 'compra')), -- A qué tipo de documento afecta
    invoice_id BIGINT NOT NULL, -- Factura relacionada
    partner_id BIGINT NOT NULL,
    note_date DATE NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('devolucion', 'descuento', 'error_facturacion', 'ajuste', 'otro')),
    amount DECIMAL(15,2) NOT NULL,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmada', 'aplicada', 'cancelada')),
    description TEXT,
    accounting_entry_id BIGINT NULL,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (partner_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_debit_notes_type ON credit_debit_notes(note_type);
CREATE INDEX IF NOT EXISTS idx_credit_debit_notes_document_type ON credit_debit_notes(document_type);
CREATE INDEX IF NOT EXISTS idx_credit_debit_notes_invoice ON credit_debit_notes(invoice_id);
CREATE INDEX IF NOT EXISTS idx_credit_debit_notes_partner ON credit_debit_notes(partner_id);
CREATE INDEX IF NOT EXISTS idx_credit_debit_notes_state ON credit_debit_notes(state);

-- Gastos / Expenses
CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expense_number VARCHAR(50) NOT NULL UNIQUE,
    expense_date DATE NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('operativo', 'administrativo', 'venta', 'financiero', 'otro')),
    description VARCHAR(255) NOT NULL,
    amount DECIMAL(15,2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'COP',
    supplier_id BIGINT NULL,
    payment_method_id BIGINT NULL,
    cost_center_id BIGINT NULL,
    accounting_account_id BIGINT NULL,
    receipt_number VARCHAR(100), -- Número de recibo o factura
    is_reimbursable BOOLEAN DEFAULT FALSE, -- Si es reembolsable a empleado
    employee_id BIGINT NULL, -- Si aplica
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'aprobado', 'pagado', 'rechazado')),
    approved_by BIGINT NULL,
    approved_at TIMESTAMP NULL,
    notes TEXT,
    accounting_entry_id BIGINT NULL,
    user_id BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (supplier_id) REFERENCES product_suppliers(id) ON DELETE SET NULL,
    FOREIGN KEY (payment_method_id) REFERENCES payment_methods(id) ON DELETE SET NULL,
    FOREIGN KEY (cost_center_id) REFERENCES cost_centers(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL,
    FOREIGN KEY (employee_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (accounting_entry_id) REFERENCES accounting_entries(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);
CREATE INDEX IF NOT EXISTS idx_expenses_supplier ON expenses(supplier_id);
CREATE INDEX IF NOT EXISTS idx_expenses_state ON expenses(state);
CREATE INDEX IF NOT EXISTS idx_expenses_cost_center ON expenses(cost_center_id);

-- Configuración de Impuestos
CREATE TABLE IF NOT EXISTS tax_rates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    rate_percent DECIMAL(5,2) NOT NULL,
    tax_type TEXT NOT NULL CHECK (tax_type IN ('iva', 'retencion_iva', 'retencion_renta', 'ica', 'otro')),
    accounting_account_id BIGINT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (accounting_account_id) REFERENCES accounting_accounts(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_tax_rates_type ON tax_rates(tax_type);

-- ==========================================
-- MÓDULO DE MANUFACTURA/PRODUCCIÓN
-- ==========================================

-- Estaciones de Trabajo / Equipos (Work Centers)
CREATE TABLE IF NOT EXISTS work_centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(160) NOT NULL,
    work_center_type TEXT NOT NULL CHECK (work_center_type IN ('tostado', 'molido', 'empaque', 'control_calidad', 'almacen', 'otro')),
    capacity_per_hour DECIMAL(10,2), -- Capacidad en kg/hora o unidades/hora
    capacity_unit TEXT DEFAULT 'kg' CHECK (capacity_unit IN ('kg', 'unidades', 'lotes')),
    cost_per_hour DECIMAL(10,2), -- Costo operativo por hora
    is_active BOOLEAN DEFAULT TRUE,
    description TEXT,
    location VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL
);
CREATE INDEX IF NOT EXISTS idx_work_centers_type ON work_centers(work_center_type);
CREATE INDEX IF NOT EXISTS idx_work_centers_active ON work_centers(is_active);

-- Equipos de Tostado (Roasting Equipment)
CREATE TABLE IF NOT EXISTS roasting_equipment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    work_center_id BIGINT NOT NULL,
    equipment_code VARCHAR(50) NOT NULL UNIQUE,
    equipment_name VARCHAR(160) NOT NULL,
    brand VARCHAR(100),
    model VARCHAR(100),
    batch_capacity_kg DECIMAL(10,2) NOT NULL, -- Capacidad por batch en kg
    min_batch_kg DECIMAL(10,2), -- Carga mínima
    max_batch_kg DECIMAL(10,2), -- Carga máxima
    fuel_type TEXT NOT NULL CHECK (fuel_type IN ('gas', 'electrico', 'lena', 'hibrido')),
    roast_time_minutes INT, -- Tiempo promedio de tostado
    cooling_time_minutes INT, -- Tiempo de enfriamiento
    last_maintenance_date DATE,
    next_maintenance_date DATE,
    is_operational BOOLEAN DEFAULT TRUE,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (work_center_id) REFERENCES work_centers(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_roasting_equipment_work_center ON roasting_equipment(work_center_id);
CREATE INDEX IF NOT EXISTS idx_roasting_equipment_operational ON roasting_equipment(is_operational);

-- Lista de Materiales (Bill of Materials - BOM)
CREATE TABLE IF NOT EXISTS bill_of_materials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bom_code VARCHAR(50) NOT NULL UNIQUE,
    product_id VARCHAR(50) NOT NULL, -- Producto final (café tostado)
    product_qty DECIMAL(10,2) NOT NULL DEFAULT 1, -- Cantidad producida
    product_unit TEXT NOT NULL DEFAULT 'kg' CHECK (product_unit IN ('kg', 'g', 'unidad')),
    bom_type TEXT NOT NULL DEFAULT 'tostado' CHECK (bom_type IN ('tostado', 'molido', 'empaque', 'combinado')),
    work_center_id BIGINT NULL, -- Estación donde se produce
    estimated_time_minutes INT, -- Tiempo estimado de producción
    loss_percentage DECIMAL(5,2) DEFAULT 15.00, -- % de merma esperado (15% típico en tostado)
    is_active BOOLEAN DEFAULT TRUE,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
    FOREIGN KEY (work_center_id) REFERENCES work_centers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_bom_product ON bill_of_materials(product_id);
CREATE INDEX IF NOT EXISTS idx_bom_type ON bill_of_materials(bom_type);
CREATE INDEX IF NOT EXISTS idx_bom_active ON bill_of_materials(is_active);

-- Componentes de la Lista de Materiales (BOM Components)
CREATE TABLE IF NOT EXISTS bom_components (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bom_id BIGINT NOT NULL,
    component_product_id VARCHAR(50) NOT NULL, -- Producto componente (café verde, empaque, etc)
    quantity DECIMAL(10,2) NOT NULL, -- Cantidad requerida
    quantity_unit TEXT NOT NULL DEFAULT 'kg' CHECK (quantity_unit IN ('kg', 'g', 'unidad', 'ml', 'l')),
    component_type TEXT NOT NULL DEFAULT 'materia_prima' CHECK (component_type IN ('materia_prima', 'empaque', 'consumible', 'otro')),
    scrap_percentage DECIMAL(5,2) DEFAULT 0, -- % adicional de merma para este componente
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bom_id) REFERENCES bill_of_materials(id) ON DELETE CASCADE,
    FOREIGN KEY (component_product_id) REFERENCES products(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_bom_components_bom ON bom_components(bom_id);
CREATE INDEX IF NOT EXISTS idx_bom_components_product ON bom_components(component_product_id);

-- Órdenes de Producción (Manufacturing Orders)
CREATE TABLE IF NOT EXISTS production_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number VARCHAR(50) NOT NULL UNIQUE,
    bom_id BIGINT NOT NULL,
    product_id VARCHAR(50) NOT NULL, -- Producto a producir
    lot_id BIGINT NULL, -- Lote asociado si aplica
    planned_quantity DECIMAL(10,2) NOT NULL, -- Cantidad planeada a producir
    produced_quantity DECIMAL(10,2) DEFAULT 0, -- Cantidad realmente producida
    quantity_unit TEXT NOT NULL DEFAULT 'kg' CHECK (quantity_unit IN ('kg', 'g', 'unidad')),
    work_center_id BIGINT NULL,
    roasting_equipment_id BIGINT NULL,
    state TEXT NOT NULL DEFAULT 'borrador' CHECK (state IN ('borrador', 'confirmada', 'en_progreso', 'pausada', 'completada', 'cancelada')),
    priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('baja', 'normal', 'alta', 'urgente')),
    scheduled_date DATE NOT NULL,
    start_date TIMESTAMP NULL,
    end_date TIMESTAMP NULL,
    expected_loss_percentage DECIMAL(5,2) DEFAULT 15.00,
    actual_loss_percentage DECIMAL(5,2),
    production_cost DECIMAL(15,2) DEFAULT 0, -- Costo total de producción
    responsible_user_id BIGINT NULL, -- Operador responsable
    notes TEXT,
    user_id BIGINT, -- Quien creó la orden
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (bom_id) REFERENCES bill_of_materials(id) ON DELETE RESTRICT,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
    FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE SET NULL,
    FOREIGN KEY (work_center_id) REFERENCES work_centers(id) ON DELETE SET NULL,
    FOREIGN KEY (roasting_equipment_id) REFERENCES roasting_equipment(id) ON DELETE SET NULL,
    FOREIGN KEY (responsible_user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_production_orders_bom ON production_orders(bom_id);
CREATE INDEX IF NOT EXISTS idx_production_orders_product ON production_orders(product_id);
CREATE INDEX IF NOT EXISTS idx_production_orders_lot ON production_orders(lot_id);
CREATE INDEX IF NOT EXISTS idx_production_orders_state ON production_orders(state);
CREATE INDEX IF NOT EXISTS idx_production_orders_scheduled_date ON production_orders(scheduled_date);
CREATE INDEX IF NOT EXISTS idx_production_orders_work_center ON production_orders(work_center_id);

-- Consumos de Materiales en Producción (Material Consumption)
CREATE TABLE IF NOT EXISTS production_material_consumption (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    production_order_id BIGINT NOT NULL,
    product_id VARCHAR(50) NOT NULL, -- Material consumido
    lot_id BIGINT NULL, -- Lote del material si aplica
    planned_quantity DECIMAL(10,2) NOT NULL, -- Cantidad planeada
    consumed_quantity DECIMAL(10,2) NOT NULL, -- Cantidad realmente consumida
    quantity_unit TEXT NOT NULL DEFAULT 'kg' CHECK (quantity_unit IN ('kg', 'g', 'unidad', 'ml', 'l')),
    consumption_date TIMESTAMP NOT NULL,
    inventory_movement_id BIGINT NULL, -- Referencia al movimiento de inventario
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
    FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE SET NULL,
    FOREIGN KEY (inventory_movement_id) REFERENCES inventory_movements(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_prod_material_consumption_order ON production_material_consumption(production_order_id);
CREATE INDEX IF NOT EXISTS idx_prod_material_consumption_product ON production_material_consumption(product_id);
CREATE INDEX IF NOT EXISTS idx_prod_material_consumption_date ON production_material_consumption(consumption_date);

-- Perfiles de Tostado (Roast Profiles)
CREATE TABLE IF NOT EXISTS roast_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_code VARCHAR(50) NOT NULL UNIQUE,
    profile_name VARCHAR(160) NOT NULL,
    roast_level TEXT NOT NULL CHECK (roast_level IN ('ligero', 'medio_ligero', 'medio', 'medio_oscuro', 'oscuro', 'muy_oscuro')),
    target_temperature_celsius INT, -- Temperatura objetivo
    roast_duration_minutes INT, -- Duración total del tostado
    first_crack_time_minutes INT, -- Tiempo al primer crack
    second_crack_time_minutes INT, -- Tiempo al segundo crack si aplica
    development_time_ratio DECIMAL(5,2), -- DTR (Development Time Ratio)
    color_agtron INT, -- Medida de color Agtron
    suitable_for_varieties TEXT, -- Variedades recomendadas
    flavor_profile TEXT, -- Perfil de sabor esperado
    roasting_equipment_id BIGINT NULL, -- Equipo específico si aplica
    curve_data TEXT, -- Datos de la curva de tostado (temperatura vs tiempo)
    is_active BOOLEAN DEFAULT TRUE,
    notes TEXT,
    created_by BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (roasting_equipment_id) REFERENCES roasting_equipment(id) ON DELETE SET NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_roast_profiles_level ON roast_profiles(roast_level);
CREATE INDEX IF NOT EXISTS idx_roast_profiles_active ON roast_profiles(is_active);

-- Registros de Tostado (Roast Batches / Roast Logs)
CREATE TABLE IF NOT EXISTS roast_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_number VARCHAR(50) NOT NULL UNIQUE,
    production_order_id BIGINT NOT NULL,
    roast_profile_id BIGINT NULL,
    roasting_equipment_id BIGINT NOT NULL,
    green_coffee_lot_id BIGINT NOT NULL, -- Lote de café verde usado
    green_coffee_weight_kg DECIMAL(10,2) NOT NULL, -- Peso verde inicial
    roasted_coffee_weight_kg DECIMAL(10,2), -- Peso tostado final
    weight_loss_percentage DECIMAL(5,2), -- % de merma real
    roast_date TIMESTAMP NOT NULL,
    roast_start_time TIMESTAMP NOT NULL,
    roast_end_time TIMESTAMP,
    actual_duration_minutes INT,
    inlet_temperature_celsius INT, -- Temperatura de entrada
    first_crack_time_minutes INT,
    first_crack_temperature_celsius INT,
    second_crack_time_minutes INT,
    drop_temperature_celsius INT, -- Temperatura de descarga
    development_time_ratio DECIMAL(5,2),
    color_agtron INT,
    roast_level_achieved TEXT CHECK (roast_level_achieved IN ('ligero', 'medio_ligero', 'medio', 'medio_oscuro', 'oscuro', 'muy_oscuro')),
    ambient_temperature_celsius INT,
    humidity_percentage INT,
    operator_id BIGINT NOT NULL, -- Operador que realizó el tostado
    quality_score DECIMAL(3,1), -- Puntuación de calidad (0-10)
    quality_notes TEXT,
    defects_found TEXT,
    curve_data TEXT, -- Datos reales de la curva de tostado
    is_approved BOOLEAN DEFAULT FALSE,
    approved_by BIGINT NULL,
    approved_at TIMESTAMP NULL,
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE RESTRICT,
    FOREIGN KEY (roast_profile_id) REFERENCES roast_profiles(id) ON DELETE SET NULL,
    FOREIGN KEY (roasting_equipment_id) REFERENCES roasting_equipment(id) ON DELETE RESTRICT,
    FOREIGN KEY (green_coffee_lot_id) REFERENCES lots(id) ON DELETE RESTRICT,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_roast_batches_production_order ON roast_batches(production_order_id);
CREATE INDEX IF NOT EXISTS idx_roast_batches_profile ON roast_batches(roast_profile_id);
CREATE INDEX IF NOT EXISTS idx_roast_batches_equipment ON roast_batches(roasting_equipment_id);
CREATE INDEX IF NOT EXISTS idx_roast_batches_green_lot ON roast_batches(green_coffee_lot_id);
CREATE INDEX IF NOT EXISTS idx_roast_batches_date ON roast_batches(roast_date);
CREATE INDEX IF NOT EXISTS idx_roast_batches_operator ON roast_batches(operator_id);
CREATE INDEX IF NOT EXISTS idx_roast_batches_approved ON roast_batches(is_approved);

-- Control de Calidad en Producción
CREATE TABLE IF NOT EXISTS production_quality_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    check_number VARCHAR(50) NOT NULL UNIQUE,
    production_order_id BIGINT NULL,
    roast_batch_id BIGINT NULL,
    check_type TEXT NOT NULL CHECK (check_type IN ('recepcion_verde', 'pre_tostado', 'post_tostado', 'catacion', 'empaque', 'final')),
    check_date TIMESTAMP NOT NULL,
    inspector_id BIGINT NOT NULL,
    passed BOOLEAN NOT NULL DEFAULT FALSE,
    overall_score DECIMAL(4,1), -- Puntuación general (0-100)
    -- Atributos de catación
    aroma_score DECIMAL(3,1),
    flavor_score DECIMAL(3,1),
    acidity_score DECIMAL(3,1),
    body_score DECIMAL(3,1),
    balance_score DECIMAL(3,1),
    aftertaste_score DECIMAL(3,1),
    sweetness_score DECIMAL(3,1),
    uniformity_score DECIMAL(3,1),
    clean_cup_score DECIMAL(3,1),
    -- Defectos
    defects_found TEXT,
    defects_count INT DEFAULT 0,
    moisture_percentage DECIMAL(5,2),
    color_agtron INT,
    grind_test_result TEXT DEFAULT 'no_aplica' CHECK (grind_test_result IN ('aprobado', 'rechazado', 'no_aplica')),
    packaging_test_result TEXT DEFAULT 'no_aplica' CHECK (packaging_test_result IN ('aprobado', 'rechazado', 'no_aplica')),
    observations TEXT,
    corrective_actions TEXT,
    images TEXT, -- URLs de imágenes del control
    approved_by BIGINT NULL,
    approved_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE SET NULL,
    FOREIGN KEY (roast_batch_id) REFERENCES roast_batches(id) ON DELETE SET NULL,
    FOREIGN KEY (inspector_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_quality_checks_production_order ON production_quality_checks(production_order_id);
CREATE INDEX IF NOT EXISTS idx_quality_checks_roast_batch ON production_quality_checks(roast_batch_id);
CREATE INDEX IF NOT EXISTS idx_quality_checks_type ON production_quality_checks(check_type);
CREATE INDEX IF NOT EXISTS idx_quality_checks_date ON production_quality_checks(check_date);
CREATE INDEX IF NOT EXISTS idx_quality_checks_inspector ON production_quality_checks(inspector_id);
CREATE INDEX IF NOT EXISTS idx_quality_checks_passed ON production_quality_checks(passed);

-- Mermas y Subproductos
CREATE TABLE IF NOT EXISTS production_waste_byproducts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    production_order_id BIGINT NOT NULL,
    roast_batch_id BIGINT NULL,
    waste_type TEXT NOT NULL CHECK (waste_type IN ('merma_tostado', 'merma_molido', 'defectos', 'chaff', 'rechazo_calidad', 'otro')),
    quantity DECIMAL(10,2) NOT NULL,
    quantity_unit TEXT NOT NULL DEFAULT 'kg' CHECK (quantity_unit IN ('kg', 'g', 'unidad')),
    waste_date TIMESTAMP NOT NULL,
    disposal_method TEXT NOT NULL DEFAULT 'descartado' CHECK (disposal_method IN ('descartado', 'compost', 'reutilizado', 'vendido', 'donado')),
    estimated_value_loss DECIMAL(10,2), -- Pérdida de valor estimada
    reason TEXT,
    notes TEXT,
    recorded_by BIGINT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE CASCADE,
    FOREIGN KEY (roast_batch_id) REFERENCES roast_batches(id) ON DELETE SET NULL,
    FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_waste_byproducts_production_order ON production_waste_byproducts(production_order_id);
CREATE INDEX IF NOT EXISTS idx_waste_byproducts_roast_batch ON production_waste_byproducts(roast_batch_id);
CREATE INDEX IF NOT EXISTS idx_waste_byproducts_type ON production_waste_byproducts(waste_type);
CREATE INDEX IF NOT EXISTS idx_waste_byproducts_date ON production_waste_byproducts(waste_date);

-- Mantenimiento de Equipos
CREATE TABLE IF NOT EXISTS equipment_maintenance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    maintenance_number VARCHAR(50) NOT NULL UNIQUE,
    roasting_equipment_id BIGINT NOT NULL,
    maintenance_type TEXT NOT NULL CHECK (maintenance_type IN ('preventivo', 'correctivo', 'calibracion', 'limpieza', 'emergencia')),
    scheduled_date DATE NOT NULL,
    start_date TIMESTAMP NULL,
    end_date TIMESTAMP NULL,
    state TEXT NOT NULL DEFAULT 'programado' CHECK (state IN ('programado', 'en_progreso', 'completado', 'cancelado')),
    maintenance_description TEXT NOT NULL,
    parts_replaced TEXT,
    maintenance_cost DECIMAL(10,2),
    performed_by VARCHAR(255), -- Técnico o empresa
    technician_user_id BIGINT NULL, -- Si es interno
    next_maintenance_date DATE,
    downtime_hours DECIMAL(5,2), -- Horas de inactividad
    notes TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL,
    FOREIGN KEY (roasting_equipment_id) REFERENCES roasting_equipment(id) ON DELETE CASCADE,
    FOREIGN KEY (technician_user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_equipment ON equipment_maintenance(roasting_equipment_id);
CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_type ON equipment_maintenance(maintenance_type);
CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_state ON equipment_maintenance(state);
CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_scheduled_date ON equipment_maintenance(scheduled_date);

-- Idempotencia de mutaciones móviles (cola offline de la app)
-- Un reintento con el mismo client_op_id devuelve la respuesta guardada
-- en lugar de re-ejecutar la operación.
CREATE TABLE IF NOT EXISTS client_operations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_op_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    endpoint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
    status_code INTEGER,
    response_json TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    -- Sin FK a users: debe aceptar al usuario dev sintético (id 0) y la
    -- limpieza por retención (30 días) hace innecesario el ON DELETE.
);
CREATE INDEX IF NOT EXISTS idx_client_operations_created ON client_operations(created_at);

-- ============================================================================
-- CUENTA DE USUARIO (rol client): direcciones, favoritos, preferencias
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_addresses (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label           TEXT,
    recipient_name  TEXT NOT NULL,
    phone           TEXT,
    address         TEXT NOT NULL,
    city            TEXT NOT NULL,
    state_province  TEXT,
    country         TEXT NOT NULL DEFAULT 'Colombia',
    zip             TEXT,
    is_default      INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_addresses_user ON user_addresses(user_id);

CREATE TABLE IF NOT EXISTS user_favorites (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_user_favorites_user ON user_favorites(user_id);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    newsletter     INTEGER NOT NULL DEFAULT 1,
    order_updates  INTEGER NOT NULL DEFAULT 1,
    promotions     INTEGER NOT NULL DEFAULT 1,
    language       TEXT NOT NULL DEFAULT 'es',
    currency       TEXT NOT NULL DEFAULT 'COP',
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ─────────────────────────────────────────────────────────────────────────
-- Logística de envíos (Mipaquete.com) — ver server/migrations/create_shipments.js
-- y server/migrations/add_logistics_hardening.js (fuente ejecutable de estos DDL).
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS shipments (
    id                        INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id                  INTEGER NOT NULL REFERENCES customer_orders(id),
    mp_code                   TEXT,
    guide_number              TEXT,
    pickup_code               TEXT,
    delivery_company_id       TEXT,
    delivery_company_name     TEXT,
    quoted_shipping_cost_cop  INTEGER,
    actual_shipping_cost_cop  INTEGER,
    collection_value_cop      INTEGER NOT NULL DEFAULT 0,
    commission_cop            INTEGER,
    payment_mode              TEXT NOT NULL DEFAULT 'prepaid' CHECK (payment_mode IN ('prepaid','cod')),
    status                    TEXT NOT NULL DEFAULT 'created' CHECK (status IN
                                ('created','pickup_requested','in_transit','delivered','returned','cancelled','error')),
    cod_reconciled            INTEGER NOT NULL DEFAULT 0,
    cod_reconciled_at         TEXT,
    pdf_guide_urls            TEXT,
    tracking_snapshot         TEXT,
    tracking_updated_at       TEXT,
    guide_notified_at         TEXT,
    requested_pickup          INTEGER NOT NULL DEFAULT 1,
    declared_value_cop        INTEGER,
    package_weight_kg         REAL,
    package_width_cm          INTEGER,
    package_length_cm         INTEGER,
    package_height_cm         INTEGER,
    destiny_dane_code         TEXT,
    error_detail              TEXT,
    recovery_attempts         INTEGER NOT NULL DEFAULT 0,
    provider                  TEXT NOT NULL DEFAULT 'mipaquete', -- mipaquete | interrapidisimo | envia | manual
    tracking_url              TEXT,
    -- Entrega y recibido (server/migrations/add_shipment_receipt.js)
    delivered_at              TEXT,                 -- cuándo la transportadora lo dio por entregado (UTC)
    delivery_email_sent_at    TEXT,                 -- correo "fue entregado" enviado; NULL = pendiente o falló
    receipt_status            TEXT CHECK (receipt_status IN ('confirmed','not_received')),
    receipt_at                TEXT,
    receipt_source            TEXT CHECK (receipt_source IN ('account','email','admin')),
    receipt_note              TEXT,                 -- comentario del cliente o del equipo (máx. 500)
    created_by                INTEGER REFERENCES users(id),
    created_at                TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at                TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shipment_events (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    shipment_id    INTEGER NOT NULL REFERENCES shipments(id),
    source         TEXT NOT NULL CHECK (source IN ('webhook','poll','manual','system')),
    update_state   TEXT,
    description    TEXT,
    raw_payload    TEXT,
    event_date     TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dane_locations (
    location_code    TEXT PRIMARY KEY,
    location_name    TEXT NOT NULL,
    department_name  TEXT NOT NULL,
    normalized_key   TEXT NOT NULL,
    raw_json         TEXT,
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_active_order ON shipments(order_id) WHERE status NOT IN ('cancelled','error');
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_mp_code ON shipments(mp_code) WHERE mp_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shipments_status ON shipments(status);
-- idx_shipments_receipt (status, receipt_status, delivered_at) lo crea
-- server/migrations/add_shipment_receipt.js después de agregar las columnas:
-- aquí fallaría sobre una tabla shipments anterior y cortaría el resto del archivo.
CREATE INDEX IF NOT EXISTS idx_shipments_guide_number ON shipments(guide_number);
CREATE INDEX IF NOT EXISTS idx_shipment_events_shipment ON shipment_events(shipment_id);
CREATE INDEX IF NOT EXISTS idx_dane_normalized ON dane_locations(normalized_key);

CREATE TRIGGER IF NOT EXISTS shipments_updated_at
    AFTER UPDATE ON shipments
    FOR EACH ROW
    BEGIN
        UPDATE shipments SET updated_at = datetime('now') WHERE id = NEW.id;
    END;
-- ── Correo (Resend) ──────────────────────────────────────────────────────────
-- Migración: server/migrations/create_email_tables.js

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TEXT NOT NULL,
    used_at     TEXT,
    request_ip  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);

CREATE TABLE IF NOT EXISTS email_suppressions (
    email       TEXT PRIMARY KEY,
    reason      TEXT NOT NULL CHECK (reason IN ('bounced','complained','manual')),
    detail      TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS newsletter_campaigns (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    subject       TEXT NOT NULL,
    heading       TEXT NOT NULL,
    preheader     TEXT,
    body          TEXT NOT NULL,
    cta_label     TEXT,
    cta_url       TEXT,
    status        TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','partial','failed')),
    recipients    INTEGER NOT NULL DEFAULT 0,
    sent_count    INTEGER NOT NULL DEFAULT 0,
    failed_count  INTEGER NOT NULL DEFAULT 0,
    created_by    INTEGER REFERENCES users(id),
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at       TEXT
);
