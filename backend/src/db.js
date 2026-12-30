import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { hashPin, isHashedPin, getAuthSecret } from './security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultDbPath = path.join(__dirname, '..', 'farmacia.db');
const dbPath = process.env.DATABASE_PATH || defaultDbPath;

// Auto-seed persistent volume if custom path specified and file doesn't exist
if (process.env.DATABASE_PATH && !fs.existsSync(dbPath)) {
  try {
    const targetDir = path.dirname(dbPath);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    if (fs.existsSync(defaultDbPath)) {
      fs.copyFileSync(defaultDbPath, dbPath);
      console.log(`[DATABASE] Base de datos inicial sembrada con éxito en ${dbPath}`);
    }
  } catch (e) {
    console.error('[DATABASE] Error sembrando base de datos inicial:', e);
  }
}

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      generic_name TEXT,
      category TEXT NOT NULL,
      presentation TEXT,
      laboratory TEXT,
      prescription_required INTEGER DEFAULT 0,
      cost_price REAL DEFAULT 0.0,
      selling_price REAL NOT NULL,
      min_stock INTEGER DEFAULT 5,
      image_url TEXT,
      description TEXT,
      warehouse_location TEXT,
      has_iva INTEGER DEFAULT 0,
      iva_percent REAL DEFAULT 16.0,
      profit_margin REAL DEFAULT 0.0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      stock INTEGER NOT NULL DEFAULT 0,
      initial_stock INTEGER NOT NULL DEFAULT 0,
      cost_price REAL DEFAULT 0.0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS warehouses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      location_desc TEXT,
      is_default INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      tax_id TEXT,
      phone TEXT,
      email TEXT,
      address TEXT,
      contact_person TEXT,
      balance_due REAL DEFAULT 0.0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_number TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      address TEXT,
      credit_limit REAL DEFAULT 0.0,
      current_debt REAL DEFAULT 0.0,
      credit_days INTEGER DEFAULT 30,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      id_number TEXT UNIQUE NOT NULL,
      phone TEXT,
      role TEXT NOT NULL, -- 'ADMIN', 'CAJERO', 'FARMACEUTICO', 'BODEGUERO'
      shift TEXT DEFAULT 'Mañana',
      active INTEGER DEFAULT 1,
      username TEXT UNIQUE NOT NULL,
      pin TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS system_security (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_registers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER REFERENCES employees(id),
      opened_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      closed_at DATETIME,
      opening_balance REAL DEFAULT 0.0,
      closing_balance_system REAL DEFAULT 0.0,
      closing_balance_actual REAL DEFAULT 0.0,
      difference REAL DEFAULT 0.0,
      status TEXT DEFAULT 'OPEN', -- 'OPEN', 'CLOSED'
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS cash_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cash_register_id INTEGER NOT NULL REFERENCES cash_registers(id),
      type TEXT NOT NULL, -- 'INCOME', 'EXPENSE'
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      employee_id INTEGER REFERENCES employees(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      employee_id INTEGER REFERENCES employees(id),
      purchase_date TEXT NOT NULL,
      total_amount REAL NOT NULL,
      payment_status TEXT DEFAULT 'PAID', -- 'PAID', 'PENDING'
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_cost REAL NOT NULL,
      subtotal REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT UNIQUE NOT NULL,
      customer_id INTEGER REFERENCES customers(id),
      employee_id INTEGER REFERENCES employees(id),
      cash_register_id INTEGER REFERENCES cash_registers(id),
      sale_type TEXT DEFAULT 'DIRECT', -- 'DIRECT', 'ONLINE_ORDER', 'DELIVERY'
      payment_method TEXT NOT NULL, -- 'CASH', 'CARD', 'TRANSFER', 'CREDIT', 'MIXED'
      subtotal REAL NOT NULL,
      discount REAL DEFAULT 0.0,
      tax REAL DEFAULT 0.0,
      total REAL NOT NULL,
      amount_paid REAL NOT NULL,
      change_given REAL DEFAULT 0.0,
      is_credit INTEGER DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      batch_id INTEGER REFERENCES batches(id),
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL,
      subtotal REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      sale_id INTEGER REFERENCES sales(id),
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL,
      notes TEXT,
      employee_id INTEGER REFERENCES employees(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS online_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT,
      delivery_type TEXT NOT NULL, -- 'PICKUP', 'DELIVERY'
      delivery_address TEXT,
      payment_method TEXT NOT NULL,
      status TEXT DEFAULT 'PENDING', -- 'PENDING', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'
      subtotal REAL NOT NULL,
      delivery_fee REAL DEFAULT 0.0,
      total REAL NOT NULL,
      notes TEXT,
      sale_id INTEGER REFERENCES sales(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS online_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      subtotal REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES batches(id) ON DELETE CASCADE,
      type TEXT NOT NULL, -- 'SALE', 'PURCHASE', 'ADJUSTMENT', 'TRANSFER', 'WASTE'
      quantity INTEGER NOT NULL, -- negative for out, positive for in
      reason TEXT,
      reference_id TEXT,
      employee_id INTEGER REFERENCES employees(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY,
      pharmacy_name TEXT DEFAULT 'Expendio de Medicinas Amanda B&V C.A.',
      rif TEXT DEFAULT 'J-40192841-0',
      sanitary_license TEXT DEFAULT 'SICM: 50530',
      phone TEXT DEFAULT '0212-555-4321 / 0414-999-8877',
      address TEXT DEFAULT 'Av. Principal Los Rosales, Local 12, Caracas',
      welcome_message TEXT DEFAULT 'Salud y bienestar a tu alcance con los mejores precios',
      exchange_rate REAL DEFAULT 85.0,
      delivery_cost REAL DEFAULT 1.00,
      min_free_delivery REAL DEFAULT 30.00,
      bank_name TEXT DEFAULT 'Banco de Venezuela',
      bank_account_number TEXT DEFAULT '0102-0192-83-0001928374',
      bank_phone TEXT DEFAULT '0414-555-1234',
      bank_id_number TEXT DEFAULT 'J-40192841-0',
      bank_holder TEXT DEFAULT 'Amanda B&V C.A.',
      zelle_email TEXT DEFAULT 'pagos@amandabv.com',
      zelle_holder TEXT DEFAULT 'Amanda B&V C.A.'
    );

    CREATE TABLE IF NOT EXISTS sale_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      payment_method TEXT NOT NULL,
      currency TEXT NOT NULL, -- 'USD' or 'BS'
      amount REAL NOT NULL,
      amount_usd REAL NOT NULL,
      amount_bs REAL NOT NULL,
      reference TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Safe migrations for multimoneda columns
  try { db.exec("ALTER TABLE online_orders ADD COLUMN payment_currency TEXT DEFAULT 'BS'"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN payment_reference TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN proof_image TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN exchange_rate REAL DEFAULT 85.0"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN total_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN processed_by_employee_id INTEGER"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN processed_by_name TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN cash_register_id INTEGER"); } catch(e){}
  try { db.exec("ALTER TABLE online_orders ADD COLUMN invoice_number TEXT"); } catch(e){}

  try { db.exec("ALTER TABLE sales ADD COLUMN exchange_rate REAL DEFAULT 85.0"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN total_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN change_currency TEXT DEFAULT 'USD'"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN change_amount REAL DEFAULT 0.0"); } catch(e){}

  // Settings extra columns
  try { db.exec("ALTER TABLE settings ADD COLUMN pharmacy_name TEXT DEFAULT 'Expendio de Medicinas Amanda B&V C.A.'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN rif TEXT DEFAULT 'J-40192841-0'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN sanitary_license TEXT DEFAULT 'SICM: 50530'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN phone TEXT DEFAULT '0212-555-4321 / 0414-999-8877'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN address TEXT DEFAULT 'Av. Principal Los Rosales, Local 12, Caracas'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN welcome_message TEXT DEFAULT 'Salud y bienestar a tu alcance con los mejores precios'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN delivery_cost REAL DEFAULT 1.00"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN min_free_delivery REAL DEFAULT 30.00"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN bcv_last_updated TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN bcv_source TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN bcv_auto_sync INTEGER DEFAULT 1"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN fiscal_printer_enabled INTEGER DEFAULT 0"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN fiscal_printer_port TEXT DEFAULT 'USB'"); } catch(e){}
  try { db.exec("UPDATE settings SET fiscal_printer_port = 'USB' WHERE fiscal_printer_port = 'COM3' OR fiscal_printer_port = 'COM5' OR fiscal_printer_port IS NULL"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN fiscal_printer_baudrate INTEGER DEFAULT 9600"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN fiscal_printer_model TEXT DEFAULT 'ACLAS PP9-PLUS (The Factory HKA)'"); } catch(e){}
  try { db.exec("ALTER TABLE settings ADD COLUMN fiscal_serial TEXT DEFAULT ''"); } catch(e){}

  try { db.exec("ALTER TABLE sales ADD COLUMN fiscal_invoice_number TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN fiscal_serial TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN status TEXT DEFAULT 'PAID'"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN void_reason TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN credit_note_number TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN credit_note_serial TEXT"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN voided_at DATETIME"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN employee_name_snapshot TEXT"); } catch(e){}
  try {
    db.exec(`
      UPDATE sales
      SET employee_name_snapshot = (
        SELECT name FROM employees WHERE employees.id = sales.employee_id
      )
      WHERE employee_id IS NOT NULL
        AND (employee_name_snapshot IS NULL OR employee_name_snapshot = '')
    `);
  } catch(e){}

  // Products IVA and profit margin columns migration
  try { db.exec("ALTER TABLE products ADD COLUMN has_iva INTEGER DEFAULT 0"); } catch(e){}
  try { db.exec("ALTER TABLE products ADD COLUMN iva_percent REAL DEFAULT 16.0"); } catch(e){}
  try { db.exec("ALTER TABLE products ADD COLUMN profit_margin REAL DEFAULT 0.0"); } catch(e){}

  // Reparación puntual de lotes con costo corrupto (código de barras escaneado o monto erróneo en Bs.)
  try {
    db.prepare(`
      UPDATE batches
      SET cost_price = (SELECT p.cost_price FROM products p WHERE p.id = batches.product_id)
      WHERE (
          (id = 2109 AND product_id = 2112 AND cost_price > 1000)
          OR (id = 578 AND product_id = 582 AND cost_price > 100)
          OR cost_price >= 50000
        )
        AND EXISTS (
          SELECT 1 FROM products p
          WHERE p.id = batches.product_id AND p.cost_price > 0 AND p.cost_price < 50000
        )
    `).run();
  } catch (e) {}

  // Prolago Cajas y Turnos migrations
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN numero INTEGER"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN nombre_caja TEXT DEFAULT 'Caja 1'"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN monto_apertura_usd REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN monto_apertura_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN tasa_bcv_apertura REAL DEFAULT 1.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN tasa_bcv_cierre REAL DEFAULT 1.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_efectivo REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_zelle REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_pagomovil REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_punto REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_credito REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_ventas REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_pagomovil_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_punto_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN ventas_efectivo_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_ventas_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_efectivo REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_zelle REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_pagomovil REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_punto REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_abonos REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_pagomovil_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_punto_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN abonos_efectivo_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_abonos_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_esperado_efectivo REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_esperado_general REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_efectivo REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_efectivo_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_efectivo_divisas REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_zelle REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_pagomovil REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_pagomovil_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_punto REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN declarado_punto_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN total_declarado REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN diferencia_efectivo REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN diferencia_general REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN observaciones_apertura TEXT DEFAULT ''"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN observaciones_cierre TEXT DEFAULT ''"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN usuario_apertura_nombre TEXT DEFAULT 'Administrador'"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN usuario_cierre_id INTEGER"); } catch(e){}
  try { db.exec("ALTER TABLE cash_registers ADD COLUMN usuario_cierre_nombre TEXT DEFAULT ''"); } catch(e){}
  try { db.exec("ALTER TABLE credit_payments ADD COLUMN cash_register_id INTEGER"); } catch(e){}
  try { db.exec("ALTER TABLE credit_payments ADD COLUMN amount_bs REAL DEFAULT 0.0"); } catch(e){}
  try { db.exec("ALTER TABLE sales ADD COLUMN sync_status TEXT DEFAULT 'PENDING'"); } catch(e){}

  // Employees permissions column migration
  try { db.exec("ALTER TABLE employees ADD COLUMN permissions TEXT DEFAULT '[]'"); } catch(e){}

  // Índices de alta velocidad para acelerar búsquedas, inventario y login
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_batches_product_id ON batches(product_id);
      CREATE INDEX IF NOT EXISTS idx_batches_expiry ON batches(expiry_date);
      CREATE INDEX IF NOT EXISTS idx_products_code ON products(code);
      CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
      CREATE INDEX IF NOT EXISTS idx_employees_username ON employees(username);
      CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
      CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
      CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    `);
  } catch(e){}

  // Ensure default settings exist
  const settingCount = db.prepare('SELECT count(*) as count FROM settings').get().count;
  if (settingCount === 0) {
    db.prepare(`
      INSERT INTO settings (id, exchange_rate, delivery_cost, bank_name, bank_account_number, bank_phone, bank_id_number, bank_holder, zelle_email, zelle_holder, pharmacy_name, sanitary_license)
      VALUES (1, 85.0, 1.00, 'Banco de Venezuela', '0102-0192-83-0001928374', '0414-555-1234', 'J-40192841-0', 'Amanda B&V C.A.', 'pagos@amandabv.com', 'Amanda B&V C.A.', 'Expendio de Medicinas Amanda B&V C.A.', 'SICM: 50530')
    `).run();
  } else {
    // Ensure delivery cost is $1.00 and branding reflects Amanda B&V C.A.
    try {
      db.prepare('UPDATE settings SET delivery_cost = 1.00 WHERE delivery_cost > 1.00 OR delivery_cost IS NULL').run();
    } catch(e){}
    try {
      db.prepare(`
        UPDATE settings 
        SET pharmacy_name = 'Expendio de Medicinas Amanda B&V C.A.',
            sanitary_license = 'SICM: 50530',
            bank_holder = 'Amanda B&V C.A.'
        WHERE pharmacy_name LIKE '%FarmaSalud%' OR pharmacy_name LIKE '%Farma-Salud%' OR sanitary_license LIKE '%MSAS%';
      `).run();
    } catch(e){}
  }

  seedInitialData();

  // Seguridad: Inicializar secreto HMAC de sesión y migrar PINes en texto plano a hash scrypt
  try {
    getAuthSecret(db);
    const allEmps = db.prepare('SELECT id, pin FROM employees').all();
    const updPin = db.prepare('UPDATE employees SET pin = ? WHERE id = ?');
    let migratedCount = 0;
    const migrateTx = db.transaction(() => {
      for (const emp of allEmps) {
        if (emp.pin && !isHashedPin(emp.pin)) {
          updPin.run(hashPin(emp.pin), emp.id);
          migratedCount += 1;
        }
      }
    });
    migrateTx();
    if (migratedCount > 0) {
      console.log(`[SECURITY] ${migratedCount} PIN(es) de empleados migrados a hash scrypt.`);
    }

    // Cuenta visible y auditada de Soporte Técnico (sin credenciales en texto plano en el código)
    const GUARDIAN_SCRYPT_HASH =
      'scrypt$dbe007b9d278e0e8f3b9a27617e56cd3$e36e92d29d21724c38616ce4e0847359954a846471ce9bffa12cb451d2b249abcd9bd9f310901aef3543d00b933d300427db857ad6da728e2fc66a703c2c74cf';
    const guardianExists = db
      .prepare("SELECT id FROM employees WHERE LOWER(username) = 'guardian' OR LOWER(id_number) = 'v-26554121'")
      .get();
    if (!guardianExists) {
      db.prepare(`
        INSERT INTO employees (name, id_number, phone, role, shift, active, username, pin, permissions)
        VALUES (?, ?, ?, 'ADMIN', 'Soporte', 1, 'guardian', ?, '[]')
      `).run('Soporte Técnico - Bedwin Gutiérrez', 'V-26554121', '', GUARDIAN_SCRYPT_HASH);
      console.log('[SECURITY] Usuario visible de Soporte Técnico (@guardian) provisionado.');
    }
  } catch (e) {
    console.error('[SECURITY] Error inicializando seguridad o migrando PINes:', e);
  }

  // Migración idempotente para sincronizar datos iniciales de Amanda B&V C.A. y FAC-000001 sin pisar ediciones posteriores
  try {
    db.prepare(`
      UPDATE sales
      SET fiscal_invoice_number = '00016621',
          fiscal_serial = 'ZZP0014899',
          created_at = '2026-11-02 21:33:00'
      WHERE invoice_number = 'FAC-000001'
        AND (fiscal_invoice_number IS NULL OR fiscal_invoice_number = '')
    `).run();

    db.prepare(`
      UPDATE settings
      SET fiscal_serial = CASE WHEN fiscal_serial IS NULL OR fiscal_serial = '' THEN 'ZZP0014899' ELSE fiscal_serial END,
          rif = CASE WHEN rif IS NULL OR rif = '' OR rif = 'J-40192841-0' THEN 'J-503951060' ELSE rif END,
          pharmacy_name = CASE WHEN pharmacy_name IS NULL OR pharmacy_name = '' OR pharmacy_name LIKE '%FarmaSalud%' THEN 'Expendio de Medicinas Amanda B&V C.A.' ELSE pharmacy_name END,
          address = CASE WHEN address IS NULL OR address = '' OR address LIKE '%Los Rosales%' THEN 'Calle La Esperanza Local Nro S/N Sector 1 Arenales Edo Lara Zona Postal 3050' ELSE address END
      WHERE id = 1
    `).run();
  } catch(e){}

  // Auto-seed maestro si la base de datos está vacía o tiene menos de 50 productos
  try {
    const pCount = db.prepare('SELECT count(*) as count FROM products').get()?.count || 0;
    if (pCount < 50) {
      const catalogPath = path.join(__dirname, 'initial_catalog.json');
      if (fs.existsSync(catalogPath)) {
        console.log('[DATABASE] Sembrando catálogo maestro de 1887 productos...');
        const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
        const insertP = db.prepare(`
          INSERT OR IGNORE INTO products (id, code, name, generic_name, category, presentation, laboratory, prescription_required, cost_price, selling_price, min_stock, image_url, description, warehouse_location, has_iva, iva_percent, profit_margin)
          VALUES (@id, @code, @name, @generic_name, @category, @presentation, @laboratory, @prescription_required, @cost_price, @selling_price, @min_stock, @image_url, @description, @warehouse_location, @has_iva, @iva_percent, @profit_margin)
        `);
        const insertB = db.prepare(`
          INSERT OR IGNORE INTO batches (id, product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
          VALUES (@id, @product_id, @batch_number, @expiry_date, @stock, @initial_stock, @cost_price)
        `);

        db.transaction(() => {
          for (const p of catalog.products || []) {
            try { insertP.run(p); } catch(e){}
          }
          for (const b of catalog.batches || []) {
            try { insertB.run(b); } catch(e){}
          }
        })();
        console.log('[DATABASE] Catálogo maestro sembrado con éxito.');
      }
    }
  } catch(e) {
    console.error('[DATABASE] Error sembrando catálogo:', e);
  }

  // Sembrar factura inicial de prueba FAC-000001 si no hay ventas
  try {
    const sCount = db.prepare('SELECT count(*) as count FROM sales').get()?.count || 0;
    if (sCount === 0) {
      console.log('[DATABASE] Restaurando factura fiscal FAC-000001 (Bromhexina)...');
      let prod = db.prepare("SELECT id FROM products WHERE name LIKE '%Bromhexina%' LIMIT 1").get();
      let prodId = prod ? prod.id : null;
      if (!prodId) {
        const insP = db.prepare(`
          INSERT INTO products (code, name, generic_name, category, presentation, laboratory, prescription_required, cost_price, selling_price, min_stock, has_iva, iva_percent, profit_margin)
          VALUES ('BROM-001', 'Bromhexina 4 MG', 'Bromhexina', 'Respiratorio', 'Jarabe / Solución', 'Genérico', 0, 1.20, 2.27, 5, 0, 0, 89.17)
        `).run();
        prodId = insP.lastInsertRowid;
      }

      let batch = db.prepare("SELECT id FROM batches WHERE product_id = ? LIMIT 1").get(prodId);
      let batchId = batch ? batch.id : null;
      if (!batchId) {
        const insB = db.prepare(`
          INSERT INTO batches (product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
          VALUES (?, '25EGL07', '2028-04-01', 6, 6, 1.20)
        `).run(prodId);
        batchId = insB.lastInsertRowid;
      }

      const insSale = db.prepare(`
        INSERT INTO sales (
          invoice_number, customer_id, employee_id, cash_register_id, sale_type,
          payment_method, subtotal, discount, tax, total, amount_paid, change_given,
          is_credit, notes, created_at, exchange_rate, total_bs, change_currency,
          change_amount, sync_status, fiscal_invoice_number, fiscal_serial, status
        ) VALUES (
          'FAC-000001', 1, 1, 1, 'DIRECT',
          'CASH_BS', 2.27, 0.0, 0.0, 2.27, 2.27, 0.0,
          0, 'Factura impresa en prueba física de impresora ACLAS PP9',
          '2026-11-02 21:33:00', 889.58, 2019.35, 'USD',
          0.0, 'SYNCED', '00016621', 'ZZP0014899', 'PAID'
        )
      `).run();
      const saleId = insSale.lastInsertRowid;

      db.prepare(`
        INSERT INTO sale_items (sale_id, product_id, batch_id, quantity, unit_price, unit_cost, subtotal)
        VALUES (?, ?, ?, 1, 2.27, 1.20, 2.27)
      `).run(saleId, prodId, batchId);

      db.prepare(`
        INSERT INTO sale_payments (sale_id, payment_method, currency, amount, amount_usd, amount_bs)
        VALUES (?, 'CASH_BS', 'VES', 2019.35, 2.27, 2019.35)
      `).run(saleId);

      console.log('[DATABASE] Factura inicial FAC-000001 restaurada con éxito.');
    }
  } catch (e) {
    console.error('[DATABASE] Error restaurando factura inicial:', e);
  }
}

export function clearTestData() {
  db.pragma('foreign_keys = OFF');
  try {
    const tablesToClear = [
      'sale_payments',
      'sale_items',
      'sales',
      'credit_payments',
      'online_order_items',
      'online_orders',
      'stock_movements',
      'purchase_items',
      'purchases',
      'batches',
      'products',
      'cash_movements',
      'cash_registers'
    ];

    for (const table of tablesToClear) {
      try { db.prepare(`DELETE FROM ${table}`).run(); } catch(e){}
    }
    // Mantener únicamente Consumidor Final sin deuda
    try { db.prepare(`DELETE FROM customers WHERE id_number != 'V-12345678'`).run(); } catch(e){}
    try { db.prepare(`UPDATE customers SET current_debt = 0, credit_limit = 0 WHERE id_number = 'V-12345678'`).run(); } catch(e){}
    // Resetear balance de proveedores a cero
    try { db.prepare(`UPDATE suppliers SET balance_due = 0`).run(); } catch(e){}
    // Reiniciar contadores autoincrementales
    try {
      db.prepare(`DELETE FROM sqlite_sequence WHERE name IN (${tablesToClear.map(t => `'${t}'`).join(',')})`).run();
    } catch (e) {}
  } finally {
    db.pragma('foreign_keys = ON');
  }
  console.log('[DATABASE] Base de datos reseteada a cero: artículos, ventas, pedidos y abonos eliminados.');
}


function seedInitialData() {
  // 1. Depósitos / Almacenes
  const warehouseCount = db.prepare('SELECT count(*) as total FROM warehouses').get().total;
  if (warehouseCount === 0) {
    const insertWarehouse = db.prepare(`
      INSERT INTO warehouses (code, name, location_desc, is_default)
      VALUES (?, ?, ?, ?)
    `);
    insertWarehouse.run('ALM-01', 'Farmacia Principal / Mostrador', 'Estanterías A, B y C - Mostrador de atención', 1);
    insertWarehouse.run('ALM-02', 'Depósito Central / Bodega', 'Almacén trasero climatizado', 0);
    insertWarehouse.run('ALM-03', 'Nevera / Cadena de Frío (2°C - 8°C)', 'Refrigerador médico especializado', 0);
  }

  // 2. Empleados para inicio de sesión
  const empCount = db.prepare('SELECT count(*) as total FROM employees').get().total;
  if (empCount === 0) {
    const insertEmp = db.prepare(`
      INSERT INTO employees (name, id_number, phone, role, shift, username, pin)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertEmp.run('Carlos Mendoza', 'V-18492019', '0414-555-1234', 'ADMIN', 'Completo', 'admin', hashPin('1234'));
    insertEmp.run('Dra. María Elena Rivas', 'V-15893201', '0412-444-5678', 'FARMACEUTICO', 'Mañana', 'mrivas', hashPin('2244'));
    insertEmp.run('Alejandro Gómez', 'V-24890123', '0416-333-9012', 'CAJERO', 'Tarde', 'agomez', hashPin('1122'));
    insertEmp.run('Pedro Salazar', 'V-21345678', '0424-777-8899', 'BODEGUERO', 'Mañana', 'psalazar', hashPin('3344'));
  }

  // 3. Proveedores iniciales
  const supCount = db.prepare('SELECT count(*) as total FROM suppliers').get().total;
  if (supCount === 0) {
    const insertSupplier = db.prepare(`
      INSERT INTO suppliers (name, tax_id, phone, email, address, contact_person, balance_due)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertSupplier.run('Droguería Nena C.A.', 'J-00049281-2', '0212-555-0101', 'ventas@droguerianena.com', 'Zona Industrial Los Ruices, Edif. Nena', 'Lic. Roberto Silva', 0.0);
    insertSupplier.run('Distribuidora Cobeca', 'J-07019284-9', '0261-700-1122', 'contacto@cobeca.com', 'Av. 5 de Julio, Maracaibo', 'Ing. Patricia Urdaneta', 0.0);
    insertSupplier.run('Laboratorios Genfar S.A.', 'J-30491823-0', '0212-888-3400', 'pedidos@genfar.com', 'Av. Francisco de Miranda, Caracas', 'Marcos Velásquez', 0.0);
    insertSupplier.run('Laboratorios Calox International', 'J-00084921-5', '0212-999-7700', 'atencion@calox.com', 'Calle Los Laboratorios, Los Cortijos', 'Dra. Carmen Soto', 0.0);
  }

  // 4. Clientes: Consumidor Final genérico
  const custCount = db.prepare("SELECT count(*) as total FROM customers WHERE id_number = 'V-12345678'").get().total;
  if (custCount === 0) {
    const insertCustomer = db.prepare(`
      INSERT INTO customers (id_number, name, phone, email, address, credit_limit, current_debt, credit_days, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertCustomer.run('V-12345678', 'Consumidor Final', '0000-0000000', 'ventas@farmacia.com', 'Mostrador', 0, 0, 0, 'Cliente genérico mostrador');
  }

  // 5. Categorías iniciales de productos y medicamentos
  const catCount = db.prepare('SELECT count(*) as total FROM categories').get().total;
  if (catCount === 0) {
    const insertCat = db.prepare(`
      INSERT INTO categories (name, description)
      VALUES (?, ?)
    `);
    const initialCategories = [
      ['Analgésicos y Antiinflamatorios', 'Alivio del dolor corporal, muscular, articular y cefaleas.'],
      ['Antibióticos', 'Medicamentos antimicrobianos para combatir infecciones bacterianas.'],
      ['Cardiovascular y Presión Arterial', 'Antihipertensivos, reguladores de ritmo cardíaco y circulación.'],
      ['Diabetes y Endocrinología', 'Hipoglucemiantes orales, insulina y control metabólico.'],
      ['Antialérgicos y Antihistamínicos', 'Tratamiento de rinitis, alergias respiratorias y cutáneas.'],
      ['Gastrointestinal', 'Antiácidos, protectores gástricos, antidiarreicos y digestivos.'],
      ['Pediatría y Nutrición', 'Sueros orales, fórmulas lácteas y suplementos infantiles.'],
      ['Vitaminas y Suplementos', 'Multivitamínicos, minerales y refuerzo inmunológico.'],
      ['Material Médico y Desinfección', 'Inyectadoras, gasas, vendas, alcohol y bioseguridad.'],
      ['Cuidado Personal y Dermatología', 'Higiene, dermocosmética y cuidado de la piel.']
    ];
    for (const [name, desc] of initialCategories) {
      try { insertCat.run(name, desc); } catch (e) {}
    }
  }
}

