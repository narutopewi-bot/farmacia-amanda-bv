import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { db, initDatabase, clearTestData } from './db.js';
import { executeFiscalInvoice, executeReportX, executeReportZ, executeOpenDrawer, testFiscalPrinter, getAvailableComPorts, getFiscalBridgeStatus } from './fiscalService.js';
import { FISCAL_PAYMENT_METHODS, CASH_DRAWER_METHODS, classifyPaymentMethod, isCashDrawerMethod, getCanonicalPaymentGroup } from './fiscalPayments.js';
import { VE_TIMEZONE, getVeDateStr, getVeMonthBounds, toUtcIso, veDateSql, veDaySql } from './veTime.js';
import { fetchBcvRateOnline, startBcvScheduler } from './bcvService.js';
import {
  hashPin,
  verifyPin,
  sanitizeEmployee,
  signAuthToken,
  verifyAuthToken,
  extractClientIp,
  checkLoginRateLimit,
  recordLoginFailure,
  clearLoginRateLimit,
  userHasModuleAccess
} from './security.js';

import compression from 'compression';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distPath = path.join(__dirname, '../../frontend/dist');

initDatabase();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  next();
});

app.use(cors());
app.use(compression());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// =========================================================================
// MIDDLEWARE GLOBAL DE AUTENTICACIÓN Y CONTROL DE ACCESO API
// =========================================================================
function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function getAuthenticatedEmployee(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const decoded = verifyAuthToken(db, token);
  if (!decoded || !decoded.uid) return null;
  const emp = db.prepare(`
    SELECT id, name, id_number, phone, role, shift, active, username, permissions
    FROM employees
    WHERE id = ?
  `).get(decoded.uid);
  if (!emp || emp.active !== 1) return null;
  return sanitizeEmployee(emp);
}

function isPublicApiRoute(req) {
  const p = req.path;
  if (req.method === 'POST' && p === '/auth/login') return true;
  if (req.method === 'GET' && p === '/auth/me') return true;
  if (req.method === 'GET' && p === '/store/catalog') return true;
  if (req.method === 'GET' && /^\/products\/\d+\/image$/.test(p)) return true;
  if (req.method === 'POST' && p === '/orders') return true;
  return false;
}

app.use('/api', (req, res, next) => {
  if (isPublicApiRoute(req)) return next();
  const user = getAuthenticatedEmployee(req);
  if (!user) {
    return res.status(401).json({
      error: 'Sesión expirada o no autorizada. Inicia sesión para continuar.',
      code: 'AUTH_REQUIRED'
    });
  }
  req.authUser = user;
  next();
});

function requireAdmin(req, res, next) {
  if (!req.authUser || req.authUser.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Acceso denegado: acción exclusiva para Administradores.' });
  }
  next();
}

function requireAnyPermission(...modules) {
  return (req, res, next) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Sesión requerida.' });
    }
    const allowed = modules.some((m) => userHasModuleAccess(req.authUser, m));
    if (!allowed) {
      return res.status(403).json({ error: 'No tienes permiso para acceder a este módulo.' });
    }
    next();
  };
}

// Catálogo público sanitizado exclusivamente para la Tienda Online (cero datos internos ni PINes)
app.get('/api/store/catalog', (req, res) => {
  try {
    const products = db.prepare(`
      SELECT p.id, p.code, p.name, p.generic_name, p.category, p.presentation,
             p.laboratory, p.prescription_required, p.selling_price, p.image_url,
             p.description, p.has_iva, p.iva_percent,
             COALESCE(SUM(b.stock), 0) as total_stock
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.id
      ORDER BY p.name ASC
    `).all();

    for (const p of products) {
      if (p.image_url && p.image_url.startsWith('data:')) {
        p.image_url = `/api/products/${p.id}/image`;
      }
    }

    const rawSettings = db.prepare(`
      SELECT id, pharmacy_name, sanitary_license, phone, address, welcome_message,
             exchange_rate, delivery_cost, min_free_delivery,
             bank_name, bank_account_number, bank_phone, bank_id_number, bank_holder,
             zelle_email, zelle_holder
      FROM settings WHERE id = 1
    `).get() || {};

    const categories = db.prepare('SELECT id, name, description FROM categories ORDER BY name ASC').all();

    res.json({ products, settings: rawSettings, categories });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint consolidado de arranque (Solo personal autenticado; NUNCA devuelve PINes)
app.get('/api/bootstrap', (req, res) => {
  try {
    const products = db.prepare(`
      SELECT p.*, 
        COALESCE(SUM(b.stock), 0) as total_stock,
        MIN(CASE WHEN b.stock > 0 THEN b.expiry_date ELSE NULL END) as nearest_expiry,
        COUNT(CASE WHEN b.stock > 0 THEN 1 ELSE NULL END) as active_batches_count
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.id
      ORDER BY p.name ASC
    `).all();

    const allBatches = db.prepare(`SELECT * FROM batches ORDER BY expiry_date ASC`).all();
    const batchesByProduct = {};
    for (const b of allBatches) {
      if (!batchesByProduct[b.product_id]) batchesByProduct[b.product_id] = [];
      batchesByProduct[b.product_id].push(b);
    }
    for (const p of products) {
      p.batches = batchesByProduct[p.id] || [];
      if (p.image_url && p.image_url.startsWith('data:')) {
        p.image_url = `/api/products/${p.id}/image`;
      }
    }

    const customers = db.prepare('SELECT * FROM customers ORDER BY name ASC').all();
    const suppliers = db.prepare('SELECT * FROM suppliers ORDER BY name ASC').all();

    const isAdminUser = req.authUser?.role === 'ADMIN';
    const rawEmployees = isAdminUser
      ? db.prepare('SELECT id, name, id_number, phone, role, shift, active, username, permissions, created_at FROM employees ORDER BY name ASC').all()
      : db.prepare('SELECT id, name, role, shift, active, username FROM employees WHERE active = 1 ORDER BY name ASC').all();

    const parsedEmployees = rawEmployees.map(emp => sanitizeEmployee(emp));

    const orders = db.prepare('SELECT * FROM online_orders ORDER BY id DESC LIMIT 50').all();
    for (const ord of orders) {
      ord.items = db.prepare(`
        SELECT oi.*, p.image_url, p.code as product_code
        FROM online_order_items oi
        LEFT JOIN products p ON oi.product_id = p.id
        WHERE oi.order_id = ?
      `).all(ord.id);
      for (const it of ord.items) {
        if (it.image_url && it.image_url.startsWith('data:')) {
          it.image_url = `/api/products/${it.product_id}/image`;
        }
      }
    }

    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
    const categories = db.prepare('SELECT * FROM categories ORDER BY name ASC').all();

    res.json({
      products,
      customers,
      suppliers,
      employees: parsedEmployees,
      orders,
      settings,
      categories
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint administrativo para resetear la base de datos a cero (SOLO ADMIN)
app.post('/api/admin/reset-data', requireAdmin, (req, res) => {
  try {
    clearTestData();
    io.to('staff').emit('data_reset', { message: 'Database reset to clean slate' });
    res.json({ success: true, message: 'Base de datos en cero: artículos, ventas y abonos eliminados.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Settings & Exchange Rate Endpoints
app.get('/api/settings', (req, res) => {
  try {
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/settings', requireAnyPermission('settings'), (req, res) => {
  try {
    const {
      pharmacy_name, rif, sanitary_license, phone, address,
      welcome_message, exchange_rate, delivery_cost, min_free_delivery,
      bank_name, bank_account_number, bank_phone, bank_id_number, bank_holder,
      zelle_email, zelle_holder,
      fiscal_printer_enabled, fiscal_printer_port, fiscal_printer_baudrate, fiscal_printer_model, fiscal_serial
    } = req.body;

    db.prepare(`
      UPDATE settings SET
        pharmacy_name = ?, rif = ?, sanitary_license = ?, phone = ?, address = ?,
        welcome_message = ?, exchange_rate = ?, delivery_cost = ?, min_free_delivery = ?,
        bank_name = ?, bank_account_number = ?, bank_phone = ?, bank_id_number = ?, bank_holder = ?,
        zelle_email = ?, zelle_holder = ?,
        fiscal_printer_enabled = COALESCE(?, fiscal_printer_enabled),
        fiscal_printer_port = COALESCE(?, fiscal_printer_port),
        fiscal_printer_baudrate = COALESCE(?, fiscal_printer_baudrate),
        fiscal_printer_model = COALESCE(?, fiscal_printer_model),
        fiscal_serial = COALESCE(?, fiscal_serial)
      WHERE id = 1
    `).run(
      pharmacy_name || 'Expendio de Medicinas Amanda B&V C.A.',
      rif || 'J-503951060',
      sanitary_license || 'SICM: 50530',
      phone || '',
      address || '',
      welcome_message || '',
      Number(exchange_rate) || 85.0,
      Number(delivery_cost) || 1.00,
      Number(min_free_delivery) || 30.00,
      bank_name || '',
      bank_account_number || '',
      bank_phone || '',
      bank_id_number || '',
      bank_holder || '',
      zelle_email || '',
      zelle_holder || '',
      fiscal_printer_enabled !== undefined ? (fiscal_printer_enabled ? 1 : 0) : null,
      fiscal_printer_port || null,
      fiscal_printer_baudrate ? Number(fiscal_printer_baudrate) : null,
      fiscal_printer_model || null,
      fiscal_serial || null
    );

    const updated = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    io.emit('settings_updated', updated);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// RUTAS DE CONTROL FISCAL SENIAT (THE FACTORY HKA / ACLAS PP9-PLUS)
// =========================================================================
app.get('/api/fiscal/payment-methods', (req, res) => {
  res.json(FISCAL_PAYMENT_METHODS);
});

app.post('/api/fiscal/test', async (req, res) => {
  try {
    const result = await testFiscalPrinter();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/fiscal/report-x', async (req, res) => {
  try {
    const result = await executeReportX();
    io.to('staff').emit('fiscal_event', { type: 'REPORT_X', result });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/fiscal/report-z', async (req, res) => {
  try {
    const result = await executeReportZ();
    io.to('staff').emit('fiscal_event', { type: 'REPORT_Z', result });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/fiscal/open-drawer', async (req, res) => {
  try {
    const result = await executeOpenDrawer();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/fiscal/status', async (req, res) => {
  try {
    const status = await getFiscalBridgeStatus();
    if (status) {
      res.json({ online: true, ...status });
    } else {
      res.json({ online: false, message: 'Puente fiscal no responde en localhost:9095' });
    }
  } catch (err) {
    res.json({ online: false, error: err.message });
  }
});

app.get('/api/fiscal/ports', async (req, res) => {
  try {
    const ports = await getAvailableComPorts();
    res.json({ ports });
  } catch (err) {
    res.status(500).json({ error: err.message, ports: ['COM1', 'COM2', 'COM3', 'COM4'] });
  }
});

app.post('/api/fiscal/print-sale/:id', async (req, res) => {
  try {
    const saleId = Number(req.params.id);
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Venta no encontrada' });
    
    const items = db.prepare(`
      SELECT si.*, p.name as product_name, p.has_iva, p.iva_percent
      FROM sale_items si
      LEFT JOIN products p ON si.product_id = p.id
      WHERE si.sale_id = ?
    `).all(saleId);
    
    const customer = sale.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id) : {};
    
    const fiscalRes = await executeFiscalInvoice(sale, items, customer);
    
    if (fiscalRes && fiscalRes.fiscal_mode && fiscalRes.fiscal_invoice_number) {
      db.prepare('UPDATE sales SET fiscal_invoice_number = ?, fiscal_serial = ? WHERE id = ?')
        .run(fiscalRes.fiscal_invoice_number, fiscalRes.fiscal_serial, saleId);
    }
    
    res.json(fiscalRes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Confirmación y guardado del correlativo fiscal real emitido por el hardware local
app.post('/api/sales/:id/fiscal-confirm', (req, res) => {
  try {
    const saleId = Number(req.params.id);
    const { fiscal_invoice_number, fiscal_serial } = req.body;
    db.prepare('UPDATE sales SET fiscal_invoice_number = ?, fiscal_serial = ? WHERE id = ?')
      .run(fiscal_invoice_number, fiscal_serial || 'ACLAS-PP9', saleId);
    res.json({ success: true, fiscal_invoice_number, fiscal_serial });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sales/:id/credit-note-confirm', (req, res) => {
  try {
    const saleId = Number(req.params.id);
    const { credit_note_number, credit_note_serial } = req.body;
    db.prepare('UPDATE sales SET credit_note_number = ?, credit_note_serial = ? WHERE id = ?')
      .run(credit_note_number, credit_note_serial || 'ACLAS-PP9', saleId);
    res.json({ success: true, credit_note_number, credit_note_serial });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sales/:id/void', (req, res) => {
  try {
    const saleId = Number(req.params.id);
    const { reason, employeeId } = req.body;

    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Venta no encontrada' });
    if (sale.status === 'VOIDED') return res.status(400).json({ error: 'Esta venta ya se encuentra anulada' });

    const items = db.prepare(`
      SELECT si.*, p.name as product_name, p.code as product_code, p.has_iva, p.iva_percent
      FROM sale_items si
      JOIN products p ON si.product_id = p.id
      WHERE si.sale_id = ?
    `).all(saleId);

    // 1. Reingresar mercancía al inventario (Lotes y Movimientos de Stock)
    const updateBatchStock = db.prepare('UPDATE batches SET stock = stock + ? WHERE id = ?');
    const insertStockMovement = db.prepare(`
      INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, reference_id, employee_id)
      VALUES (?, ?, 'IN', ?, ?, ?, ?)
    `);

    for (const it of items) {
      if (it.batch_id) {
        updateBatchStock.run(it.quantity, it.batch_id);
      }
      const requestedVoidEmpId = employeeId || sale.employee_id;
      const validVoidEmpId = requestedVoidEmpId
        ? (db.prepare('SELECT id FROM employees WHERE id = ?').get(requestedVoidEmpId)?.id || null)
        : null;
      insertStockMovement.run(
        it.product_id,
        it.batch_id || null,
        it.quantity,
        `Anulación de Venta #${sale.invoice_number || saleId}: ${reason || 'Devolución de cliente'}`,
        sale.invoice_number || `FAC-${saleId}`,
        validVoidEmpId
      );
    }

    // 2. Si la venta fue a crédito, rebajar la deuda del cliente
    if (sale.is_credit === 1 && sale.customer_id) {
      db.prepare('UPDATE customers SET current_debt = MAX(0, current_debt - ?) WHERE id = ?')
        .run(sale.total, sale.customer_id);
    }

    // 3. Si estuvo asociada a una caja abierta, registrar movimiento de egreso
    if (sale.cash_register_id) {
      try {
        const activeReg = db.prepare('SELECT * FROM cash_registers WHERE id = ? AND status = "OPEN"').get(sale.cash_register_id);
        if (activeReg) {
          db.prepare(`
            INSERT INTO cash_movements (cash_register_id, type, amount, reason, employee_id)
            VALUES (?, 'EXPENSE', ?, ?, ?)
          `).run(
            sale.cash_register_id,
            sale.total,
            `Anulación de Venta #${sale.invoice_number || saleId}`,
            employeeId || sale.employee_id || 1
          );
        }
      } catch (e) {}
    }

    // 4. Marcar la venta como anulada
    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE sales 
      SET status = 'VOIDED', 
          void_reason = ?, 
          voided_at = ?
      WHERE id = ?
    `).run(reason || 'Devolución de cliente', nowIso, saleId);

    // 5. Devolver datos completos para emisión de Nota de Crédito fiscal
    const customer = sale.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id) : null;
    
    sale.status = 'VOIDED';
    sale.void_reason = reason || 'Devolución de cliente';
    sale.voided_at = nowIso;
    sale.items = items;
    sale.customer_name = customer?.name || 'CONSUMIDOR FINAL';
    sale.customer_id_number = customer?.id_number || 'V-00000000';

    io.to('staff').emit('sale_voided', { saleId, invoiceNumber: sale.invoice_number });

    res.json({
      success: true,
      message: `Venta #${sale.invoice_number || saleId} anulada con éxito y mercancía devuelta al inventario.`,
      sale
    });
  } catch (err) {
    console.error('Error voiding sale:', err);
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// SERVICIO DE SINCRONIZACIÓN AUTOMÁTICA DE TASA OFICIAL BCV (Estilo Guardián)
// Prioridad: bcv.org.ve directo + api-bcv-pi (Fecha Valor más reciente) -> DolarAPI
// =========================================================================
async function syncBcvExchangeRate(force = false) {
  try {
    const currentSettings = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    if (!force && currentSettings && currentSettings.bcv_auto_sync === 0) {
      return { success: false, reason: 'auto_sync_disabled' };
    }

    const bcvInfo = await fetchBcvRateOnline();
    if (!bcvInfo || !bcvInfo.rate || bcvInfo.rate <= 0) {
      return { success: false, reason: 'rate_fetch_failed' };
    }

    const rateChanged = !currentSettings || Number(currentSettings.exchange_rate) !== Number(bcvInfo.rate);
    const metaChanged = !currentSettings || currentSettings.bcv_last_updated !== bcvInfo.date || currentSettings.bcv_source !== bcvInfo.source;

    if (!force && !rateChanged && !metaChanged) {
      return {
        success: true,
        unchanged: true,
        rate: bcvInfo.rate,
        exact_rate: bcvInfo.exact_rate,
        date: bcvInfo.date,
        value_date: bcvInfo.value_date,
        source: bcvInfo.source,
        settings: currentSettings
      };
    }

    // Actualizar base de datos con la tasa oficial BCV (incluyendo fecha valor del lunes publicada los viernes)
    db.prepare(`
      UPDATE settings SET
        exchange_rate = ?,
        bcv_last_updated = ?,
        bcv_source = ?
      WHERE id = 1
    `).run(bcvInfo.rate, bcvInfo.date, bcvInfo.source);

    const updated = db.prepare('SELECT * FROM settings WHERE id = 1').get();
    io.emit('settings_updated', updated);
    console.log(`[BCV AUTO-SYNC] Tasa oficial BCV sincronizada con éxito: Bs. ${bcvInfo.rate} (${bcvInfo.source} - ${bcvInfo.date})`);

    return {
      success: true,
      rate: bcvInfo.rate,
      exact_rate: bcvInfo.exact_rate,
      date: bcvInfo.date,
      value_date: bcvInfo.value_date,
      source: bcvInfo.source,
      settings: updated
    };
  } catch (err) {
    console.error('[BCV Sync] Error al sincronizar tasa BCV:', err.message);
    return { success: false, error: err.message };
  }
}

// Endpoints BCV
app.post('/api/bcv/sync', async (req, res) => {
  const result = await syncBcvExchangeRate(true);
  if (result.success) {
    res.json(result);
  } else {
    res.status(500).json(result);
  }
});

app.get('/api/bcv/rate', async (req, res) => {
  try {
    const bcv = await fetchBcvRateOnline();
    const settings = db.prepare('SELECT exchange_rate, bcv_last_updated, bcv_source, bcv_auto_sync FROM settings WHERE id = 1').get();
    res.json({
      online: bcv,
      current_system: settings
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Planificador oficial en America/Caracas: crons Guardián (08:00 AM, 18:00/19:00 L-V) + ventana vespertina cada 5 min (16:30-19:30 L-V)
startBcvScheduler(syncBcvExchangeRate);

// Socket.io connection con verificación de sesión para sala privada 'staff'
io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (token) {
      const decoded = verifyAuthToken(db, token);
      if (decoded && decoded.uid) {
        const emp = db.prepare('SELECT id, name, role, username, active, permissions FROM employees WHERE id = ?').get(decoded.uid);
        if (emp && emp.active === 1) {
          socket.data.user = sanitizeEmployee(emp);
        }
      }
    }
  } catch {}
  next();
});

io.on('connection', (socket) => {
  if (socket.data.user) {
    socket.join('staff');
  }
  socket.on('disconnect', () => {});
});

// Helper to notify all clients about stock update
function broadcastStockUpdate(productId) {
  const product = getProductWithStock(productId);
  io.emit('stock_updated', product);
}

function getProductWithStock(id) {
  const prod = db.prepare(`
    SELECT p.*, 
      COALESCE(SUM(b.stock), 0) as total_stock,
      MIN(CASE WHEN b.stock > 0 THEN b.expiry_date ELSE NULL END) as nearest_expiry
    FROM products p
    LEFT JOIN batches b ON p.id = b.product_id
    WHERE p.id = ?
    GROUP BY p.id
  `).get(id);

  if (prod) {
    prod.batches = db.prepare(`
      SELECT * FROM batches 
      WHERE product_id = ? 
      ORDER BY expiry_date ASC
    `).all(id);
    if (prod.image_url && prod.image_url.startsWith('data:')) {
      prod.image_url = `/api/products/${prod.id}/image`;
    }
  }
  return prod;
}

// ==========================================
// CATEGORÍAS DE MEDICAMENTOS Y PRODUCTOS
// ==========================================
app.get('/api/categories', (req, res) => {
  try {
    const categories = db.prepare(`
      SELECT 
        c.*, 
        (SELECT COUNT(*) FROM products p WHERE p.category = c.name) as product_count
      FROM categories c
      ORDER BY c.name ASC
    `).all();
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/categories', (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'El nombre de la categoría es obligatorio.' });
    }

    const cleanName = name.trim();
    const existing = db.prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)').get(cleanName);
    if (existing) {
      return res.status(400).json({ error: 'Ya existe una categoría con ese nombre.' });
    }

    const result = db.prepare(`
      INSERT INTO categories (name, description)
      VALUES (?, ?)
    `).run(cleanName, (description || '').trim());

    const created = db.prepare(`
      SELECT c.*, 0 as product_count FROM categories c WHERE c.id = ?
    `).get(result.lastInsertRowid);

    io.emit('categories_updated', { action: 'create', category: created });
    res.status(201).json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/categories/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { name, description } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'El nombre de la categoría es obligatorio.' });
    }

    const cleanName = name.trim();
    const current = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!current) {
      return res.status(404).json({ error: 'Categoría no encontrada.' });
    }

    const existing = db.prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id != ?').get(cleanName, id);
    if (existing) {
      return res.status(400).json({ error: 'Ya existe otra categoría con ese nombre.' });
    }

    const oldName = current.name;

    const updateTx = db.transaction(() => {
      db.prepare(`
        UPDATE categories 
        SET name = ?, description = ?
        WHERE id = ?
      `).run(cleanName, (description || '').trim(), id);

      if (oldName !== cleanName) {
        db.prepare(`
          UPDATE products 
          SET category = ?
          WHERE category = ?
        `).run(cleanName, oldName);
      }
    });

    updateTx();

    const updated = db.prepare(`
      SELECT 
        c.*, 
        (SELECT COUNT(*) FROM products p WHERE p.category = c.name) as product_count
      FROM categories c 
      WHERE c.id = ?
    `).get(id);

    io.emit('categories_updated', { action: 'update', category: updated });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/categories/:id', (req, res) => {
  try {
    const { id } = req.params;
    const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!category) {
      return res.status(404).json({ error: 'Categoría no encontrada.' });
    }

    const productCount = db.prepare('SELECT COUNT(*) as count FROM products WHERE category = ?').get(category.name).count;

    const deleteTx = db.transaction(() => {
      if (productCount > 0) {
        const generalCat = db.prepare("SELECT id FROM categories WHERE name = 'General'").get();
        if (!generalCat) {
          db.prepare("INSERT INTO categories (name, description) VALUES ('General', 'Categoría general por defecto')").run();
        }
        db.prepare("UPDATE products SET category = 'General' WHERE category = ?").run(category.name);
      }

      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    });

    deleteTx();

    io.emit('categories_updated', { action: 'delete', id: Number(id), name: category.name });
    res.json({ success: true, message: `Categoría "${category.name}" eliminada con éxito.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 1. PRODUCTOS E INVENTARIO
// ==========================================
app.get('/api/products', (req, res) => {
  try {
    const products = db.prepare(`
      SELECT p.*, 
        COALESCE(SUM(b.stock), 0) as total_stock,
        MIN(CASE WHEN b.stock > 0 THEN b.expiry_date ELSE NULL END) as nearest_expiry,
        COUNT(CASE WHEN b.stock > 0 THEN 1 ELSE NULL END) as active_batches_count
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.id
      ORDER BY p.name ASC
    `).all();

    // Attach batches to each product
    const allBatches = db.prepare(`SELECT * FROM batches ORDER BY expiry_date ASC`).all();
    const batchesByProduct = {};
    for (const b of allBatches) {
      if (!batchesByProduct[b.product_id]) batchesByProduct[b.product_id] = [];
      batchesByProduct[b.product_id].push(b);
    }

    for (const p of products) {
      p.batches = batchesByProduct[p.id] || [];
      if (p.image_url && p.image_url.startsWith('data:')) {
        p.image_url = `/api/products/${p.id}/image`;
      }
    }

    res.json(products);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Búsqueda de imágenes en línea para medicamentos (debe ir antes de /:id)
app.get('/api/products/search-images', async (req, res) => {
  try {
    const query = req.query.q;
    if (!query || !query.trim()) {
      return res.status(400).json({ success: false, error: 'Parámetro de búsqueda requerido.', images: [], results: [] });
    }

    const cleanQuery = query.trim() + ' medicamento farmacia';
    let results = [];

    // 1. DuckDuckGo Image Search
    try {
      const tokenUrl = 'https://duckduckgo.com/?q=' + encodeURIComponent(cleanQuery);
      const tokenRes = await fetch(tokenUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        signal: AbortSignal.timeout(6000)
      });
      const html = await tokenRes.text();
      const vqdMatch = html.match(/vqd=([0-9-]+)/) || html.match(/vqd=([a-zA-Z0-9_-]+)/);

      if (vqdMatch) {
        const vqd = vqdMatch[1];
        const apiUrl = `https://duckduckgo.com/i.js?l=es-es&o=json&q=${encodeURIComponent(cleanQuery)}&vqd=${vqd}&f=,,,;&p=1`;
        const apiRes = await fetch(apiUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          },
          signal: AbortSignal.timeout(6000)
        });
        if (apiRes.ok) {
          const data = await apiRes.json();
          if (data && Array.isArray(data.results)) {
            results = data.results.slice(0, 16).map(r => ({
              title: r.title || 'Medicamento',
              image: r.image,
              thumbnail: r.thumbnail || r.image
            })).filter(r => r.image && (r.image.startsWith('http://') || r.image.startsWith('https://')));
          }
        }
      }
    } catch (e) {
      console.warn('[Image Search] DDG search error, attempting fallback:', e.message);
    }

    // 2. Fallback a Wikimedia Commons
    if (results.length === 0) {
      try {
        const wikiUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=12&prop=imageinfo&iiprop=url|thumburl&iiurlwidth=400&format=json`;
        const wikiRes = await fetch(wikiUrl, {
          headers: { 'User-Agent': 'FarmaciaAmanda/1.0' },
          signal: AbortSignal.timeout(5000)
        });
        if (wikiRes.ok) {
          const wikiData = await wikiRes.json();
          const pages = wikiData.query?.pages ? Object.values(wikiData.query.pages) : [];
          results = pages.map(p => {
            const info = p.imageinfo?.[0];
            if (!info) return null;
            return {
              title: p.title ? p.title.replace(/^File:/i, '') : 'Medicamento',
              image: info.url,
              thumbnail: info.thumburl || info.url
            };
          }).filter(Boolean);
        }
      } catch (e) {
        console.warn('[Image Search] Wikimedia fallback error:', e.message);
      }
    }

    res.json({ success: true, images: results, results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message, images: [], results: [] });
  }
});

app.get('/api/products/:id', (req, res) => {
  try {
    const prod = getProductWithStock(req.params.id);
    if (!prod) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(prod);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint ultraliviano para servir la imagen del producto bajo demanda y con caché HTTP
app.get('/api/products/:id/image', (req, res) => {
  try {
    const prod = db.prepare('SELECT image_url FROM products WHERE id = ?').get(req.params.id);
    if (!prod || !prod.image_url) {
      return res.status(404).send('Image not found');
    }
    const url = prod.image_url.trim();
    if (url.startsWith('data:')) {
      const match = url.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mimeType = match[1];
        const buffer = Buffer.from(match[2], 'base64');
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
        return res.send(buffer);
      }
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return res.redirect(url);
    }
    return res.status(404).send('Invalid image format');
  } catch (err) {
    res.status(500).send('Error serving image');
  }
});

function validateUnitCost(rawCost, barcode = '') {
  if (rawCost === undefined || rawCost === null || typeof rawCost === 'boolean' || String(rawCost).trim() === '') {
    return { ok: false, error: 'El precio de costo es obligatorio y debe ser un número válido mayor o igual a 0.' };
  }
  const num = Number(rawCost);
  if (!Number.isFinite(num) || num < 0) {
    return { ok: false, error: 'El precio de costo debe ser un número válido mayor o igual a 0.' };
  }
  const cleanBarcode = String(barcode || '').replace(/\D/g, '');
  const rawDigits = String(rawCost).replace(/\D/g, '');
  if (cleanBarcode.length >= 8 && rawDigits === cleanBarcode) {
    return { ok: false, error: `Parece que escaneaste el código de barras "${cleanBarcode}" en el campo de costo. Ingresa el costo unitario real en USD.` };
  }
  if (num >= 50000) {
    return { ok: false, error: `El precio de costo ($${num}) supera el límite máximo permitido (< $50.000). Verifica que no hayas escaneado un código de barras.` };
  }
  return { ok: true, value: num };
}

app.post('/api/products', (req, res) => {
  try {
    const {
      code, name, generic_name, category, presentation, laboratory,
      prescription_required, cost_price, selling_price, min_stock,
      image_url, description, warehouse_location, initial_batch,
      has_iva, iva_percent, profit_margin
    } = req.body;

    const cleanCode = (code || '').trim();
    const cleanName = (name || '').trim();

    if (!cleanCode) {
      return res.status(400).json({ error: 'El código de barras es obligatorio.' });
    }
    if (!cleanName) {
      return res.status(400).json({ error: 'El nombre comercial del medicamento es obligatorio.' });
    }

    // 1. Validar código duplicado (insensible a mayúsculas y espacios)
    const duplicateCode = db.prepare('SELECT id, name, code FROM products WHERE LOWER(TRIM(code)) = LOWER(?)').get(cleanCode);
    if (duplicateCode) {
      return res.status(400).json({ 
        error: `El código de barras "${cleanCode}" ya está registrado para el artículo "${duplicateCode.name}". No pueden existir dos artículos con el mismo código.` 
      });
    }

    const costCheck = validateUnitCost(cost_price, cleanCode);
    if (!costCheck.ok) {
      return res.status(400).json({ error: costCheck.error });
    }
    const numCost = costCheck.value;
    const numSelling = Number(selling_price) || 0;
    const calcMargin = profit_margin !== undefined && profit_margin !== null && profit_margin !== '' 
      ? Number(profit_margin) 
      : (numCost > 0 ? ((numSelling - numCost) / numCost) * 100 : 0);

    const insertProd = db.prepare(`
      INSERT INTO products (
        code, name, generic_name, category, presentation, laboratory,
        prescription_required, cost_price, selling_price, min_stock,
        image_url, description, warehouse_location, has_iva, iva_percent, profit_margin
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = insertProd.run(
      cleanCode, cleanName, generic_name ? generic_name.trim() : '', category, presentation ? presentation.trim() : '', laboratory ? laboratory.trim() : '',
      prescription_required ? 1 : 0, numCost, numSelling,
      Number(min_stock) || 5, image_url || '', description ? description.trim() : '', warehouse_location ? warehouse_location.trim() : '',
      has_iva ? 1 : 0, Number(iva_percent) || 16.0, calcMargin
    );

    const productId = result.lastInsertRowid;

    if (initial_batch && initial_batch.batch_number && Number(initial_batch.stock) > 0) {
      db.prepare(`
        INSERT INTO batches (product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        productId,
        initial_batch.batch_number,
        initial_batch.expiry_date || '2028-12-31',
        Number(initial_batch.stock),
        Number(initial_batch.stock),
        numCost
      );
    }

    const newProd = getProductWithStock(productId);
    io.emit('product_created', newProd);
    res.status(201).json(newProd);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/products/:id', (req, res) => {
  try {
    const productId = Number(req.params.id);
    const {
      code, name, generic_name, category, presentation, laboratory,
      prescription_required, cost_price, selling_price, min_stock,
      image_url, description, warehouse_location, has_iva, iva_percent, profit_margin
    } = req.body;

    const cleanCode = (code || '').trim();
    const cleanName = (name || '').trim();

    if (!cleanCode) {
      return res.status(400).json({ error: 'El código de barras es obligatorio.' });
    }
    if (!cleanName) {
      return res.status(400).json({ error: 'El nombre comercial del medicamento es obligatorio.' });
    }

    // 1. Validar código duplicado en otro producto distinto
    const duplicateCode = db.prepare('SELECT id, name, code FROM products WHERE LOWER(TRIM(code)) = LOWER(?) AND id != ?').get(cleanCode, productId);
    if (duplicateCode) {
      return res.status(400).json({ 
        error: `El código "${cleanCode}" ya pertenece al artículo "${duplicateCode.name}". Cada medicamento debe tener un código único.` 
      });
    }

    const costCheckPut = validateUnitCost(cost_price, cleanCode);
    if (!costCheckPut.ok) {
      return res.status(400).json({ error: costCheckPut.error });
    }
    const numCost = costCheckPut.value;
    const numSelling = Number(selling_price) || 0;
    const calcMargin = profit_margin !== undefined && profit_margin !== null && profit_margin !== '' 
      ? Number(profit_margin) 
      : (numCost > 0 ? ((numSelling - numCost) / numCost) * 100 : 0);

    let finalImageUrl = image_url || '';
    if (image_url && image_url.startsWith('/api/products/')) {
      const existingProd = db.prepare('SELECT image_url FROM products WHERE id = ?').get(productId);
      if (existingProd) finalImageUrl = existingProd.image_url;
    }

    db.prepare(`
      UPDATE products SET
        code = ?, name = ?, generic_name = ?, category = ?, presentation = ?,
        laboratory = ?, prescription_required = ?, cost_price = ?, selling_price = ?,
        min_stock = ?, image_url = ?, description = ?, warehouse_location = ?,
        has_iva = ?, iva_percent = ?, profit_margin = ?
      WHERE id = ?
    `).run(
      cleanCode, cleanName, generic_name ? generic_name.trim() : '', category, presentation ? presentation.trim() : '', laboratory ? laboratory.trim() : '',
      prescription_required ? 1 : 0, numCost, numSelling,
      Number(min_stock) || 5, finalImageUrl, description ? description.trim() : '', warehouse_location ? warehouse_location.trim() : '',
      has_iva ? 1 : 0, Number(iva_percent) || 16.0, calcMargin,
      productId
    );

    const updated = getProductWithStock(productId);
    io.emit('stock_updated', updated);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/products/:id', (req, res) => {
  try {
    const { id } = req.params;
    const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!prod) return res.status(404).json({ error: 'Producto no encontrado' });

    const deleteTx = db.transaction(() => {
      // 1. Obtener todos los IDs de los lotes del producto
      const batchRows = db.prepare('SELECT id FROM batches WHERE product_id = ?').all(id);
      const batchIds = batchRows.map(b => b.id);

      // 2. Eliminar movimientos de stock relacionados (por batch_id o product_id)
      if (batchIds.length > 0) {
        const placeholders = batchIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM stock_movements WHERE batch_id IN (${placeholders})`).run(...batchIds);
      }
      db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(id);

      // 3. Eliminar referencias en compras y pedidos online
      db.prepare('DELETE FROM purchase_items WHERE product_id = ?').run(id);
      db.prepare('DELETE FROM online_order_items WHERE product_id = ?').run(id);

      // 4. Eliminar referencias en ventas de prueba
      if (batchIds.length > 0) {
        const placeholders = batchIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM sale_items WHERE batch_id IN (${placeholders})`).run(...batchIds);
      }
      db.prepare('DELETE FROM sale_items WHERE product_id = ?').run(id);

      // 5. Eliminar lotes del producto
      db.prepare('DELETE FROM batches WHERE product_id = ?').run(id);

      // 6. Eliminar la ficha del producto
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
    });

    deleteTx();

    io.emit('product_deleted', { id: Number(id), name: prod.name });
    res.json({ success: true, message: `Producto "${prod.name}" eliminado correctamente.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lotes y Vencimientos
app.get('/api/batches/expiring', (req, res) => {
  try {
    const now = new Date();
    const in30Days = getVeDateStr(new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000));
    const in90Days = getVeDateStr(new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000));
    const today = getVeDateStr(now);

    const batches = db.prepare(`
      SELECT b.*, p.name as product_name, p.code as product_code, p.category, p.selling_price
      FROM batches b
      JOIN products p ON b.product_id = p.id
      WHERE b.stock > 0 AND b.expiry_date <= ?
      ORDER BY b.expiry_date ASC
    `).all(in90Days);

    const categorized = batches.map(b => {
      let status = 'UPCOMING';
      if (b.expiry_date < today) status = 'EXPIRED';
      else if (b.expiry_date <= in30Days) status = 'CRITICAL';
      else status = 'WARNING';
      return { ...b, status };
    });

    res.json(categorized);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/batches', (req, res) => {
  try {
    const { product_id, batch_number, expiry_date, stock, cost_price } = req.body;
    const prod = db.prepare('SELECT id, code, cost_price FROM products WHERE id = ?').get(product_id);
    if (!prod) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }
    const costCheck = validateUnitCost(cost_price, prod.code || '');
    if (!costCheck.ok) {
      return res.status(400).json({ error: costCheck.error });
    }
    const result = db.prepare(`
      INSERT INTO batches (product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(product_id, batch_number, expiry_date, Number(stock), Number(stock), costCheck.value);

    // Record stock movement
    db.prepare(`
      INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason)
      VALUES (?, ?, 'ADJUSTMENT', ?, 'Ingreso manual de lote')
    `).run(product_id, result.lastInsertRowid, Number(stock));

    broadcastStockUpdate(product_id);
    res.status(201).json({ id: result.lastInsertRowid, success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para modificar fecha de vencimiento y número de lote existente
app.put('/api/batches/:id', (req, res) => {
  try {
    const { batch_number, expiry_date, stock } = req.body;
    const batchId = req.params.id;
    const existing = db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId);
    if (!existing) {
      return res.status(404).json({ error: 'Lote no encontrado' });
    }

    const newBatchNumber = batch_number !== undefined ? String(batch_number).trim() : existing.batch_number;
    const newExpiry = expiry_date !== undefined ? String(expiry_date).trim() : existing.expiry_date;
    const newStock = stock !== undefined ? Number(stock) : existing.stock;

    if (!Number.isFinite(newStock) || newStock < 0) {
      return res.status(400).json({ error: 'La existencia del lote no puede ser negativa.' });
    }

    db.prepare(`
      UPDATE batches SET
        batch_number = ?,
        expiry_date = ?,
        stock = ?
      WHERE id = ?
    `).run(newBatchNumber, newExpiry, newStock, batchId);

    // Si se modificó la cantidad en existencia, registrar movimiento de auditoría
    if (stock !== undefined && newStock !== existing.stock) {
      const diff = newStock - existing.stock;
      db.prepare(`
        INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason)
        VALUES (?, ?, 'ADJUSTMENT', ?, 'Modificación manual de lote')
      `).run(existing.product_id, batchId, diff);
    }

    const updatedProduct = getProductWithStock(existing.product_id);
    broadcastStockUpdate(existing.product_id);
    res.json({ success: true, message: 'Lote actualizado correctamente', product: updatedProduct });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/batches/:id', (req, res) => {
  try {
    const batchId = req.params.id;
    const existing = db.prepare('SELECT * FROM batches WHERE id = ?').get(batchId);
    if (!existing) {
      return res.status(404).json({ error: 'Lote no encontrado' });
    }
    db.prepare('DELETE FROM batches WHERE id = ?').run(batchId);
    broadcastStockUpdate(existing.product_id);
    res.json({ success: true, message: 'Lote eliminado' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. VENTAS Y FACTURACIÓN (POS)
// ==========================================
/** Genera el siguiente número de factura correlativo evitando colisiones. */
function generateNextInvoiceNumber() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) as maxId FROM sales').get();
  let nextNum = (row ? row.maxId : 0) + 1;
  let candidate = `FAC-${String(nextNum).padStart(6, '0')}`;
  const checkStmt = db.prepare('SELECT 1 FROM sales WHERE invoice_number = ?');
  while (checkStmt.get(candidate)) {
    nextNum += 1;
    candidate = `FAC-${String(nextNum).padStart(6, '0')}`;
  }
  return candidate;
}

app.post('/api/sales', async (req, res) => {
  const transaction = db.transaction(() => {
    const {
      customer_id, employee_id, payment_method,
      items, discount = 0, tax = 0, notes, sale_type = 'DIRECT',
      payments = [],
      exchange_rate = 85.0,
      change_currency = 'USD',
      change_amount = 0
    } = req.body;

    // Check open cash register (use requested id or latest open)
    let openCash = null;
    if (req.body.cash_register_id) {
      openCash = db.prepare(`SELECT * FROM cash_registers WHERE id = ? AND status = 'OPEN'`).get(req.body.cash_register_id);
    }
    if (!openCash) {
      openCash = db.prepare(`SELECT * FROM cash_registers WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1`).get();
    }
    const cashRegisterId = openCash ? openCash.id : null;

    // Calculate totals
    let subtotal = 0;
    for (const item of items) {
      subtotal += Number(item.unit_price) * Number(item.quantity);
    }
    const total = subtotal - Number(discount) + Number(tax);
    const rate = Number(exchange_rate) || 85.0;
    const totalBs = total * rate;

    // Calculate total amount paid in USD across all payment methods
    let totalPaidUsd = 0;
    if (payments && payments.length > 0) {
      for (const p of payments) {
        totalPaidUsd += Number(p.amount_usd);
      }
    } else {
      totalPaidUsd = Number(req.body.amount_paid) || total;
    }

    const changeGivenUsd = Math.max(0, totalPaidUsd - total);
    const finalChangeAmount = change_amount !== undefined ? Number(change_amount) : (change_currency === 'BS' ? changeGivenUsd * rate : changeGivenUsd);

    let primaryPaymentMethod = payment_method || (payments.length > 1 ? 'MIXED' : (payments[0]?.payment_method || 'CASH'));

    // Generate sequential invoice number
    const invoiceNumber = generateNextInvoiceNumber();

    const isCredit = (
      classifyPaymentMethod(primaryPaymentMethod) === 'credito' ||
      payments.some(p => classifyPaymentMethod(p.payment_method) === 'credito')
    ) ? 1 : 0;

    // Resolve valid attending employee and snapshot name so historical invoices survive employee deletion
    let empRow = employee_id
      ? db.prepare('SELECT id, name FROM employees WHERE id = ?').get(employee_id)
      : null;
    if (!empRow) {
      empRow = db.prepare('SELECT id, name FROM employees WHERE active = 1 ORDER BY id ASC LIMIT 1').get() || null;
    }
    const validEmployeeId = empRow ? empRow.id : null;
    const employeeNameSnapshot = empRow ? empRow.name : (req.body.employee_name || 'Cajero de Turno');

    // Insert sale record
    const saleRes = db.prepare(`
      INSERT INTO sales (
        invoice_number, customer_id, employee_id, employee_name_snapshot, cash_register_id,
        sale_type, payment_method, subtotal, discount, tax, total,
        amount_paid, change_given, is_credit, notes,
        exchange_rate, total_bs, change_currency, change_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      invoiceNumber, customer_id || 1, validEmployeeId, employeeNameSnapshot, cashRegisterId,
      sale_type, primaryPaymentMethod, subtotal, discount, tax, total,
      totalPaidUsd, changeGivenUsd, isCredit, notes || '',
      rate, totalBs, change_currency, finalChangeAmount
    );

    const saleId = saleRes.lastInsertRowid;

    // Save individual payments in sale_payments
    if (payments && payments.length > 0) {
      for (const p of payments) {
        db.prepare(`
          INSERT INTO sale_payments (sale_id, payment_method, currency, amount, amount_usd, amount_bs, reference)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, p.payment_method, p.currency, Number(p.amount), Number(p.amount_usd), Number(p.amount_bs), p.reference || '');

        if (classifyPaymentMethod(p.payment_method) === 'credito' && customer_id) {
          db.prepare(`UPDATE customers SET current_debt = current_debt + ? WHERE id = ?`).run(Number(p.amount_usd), customer_id);
        }
      }
    } else if (isCredit && customer_id) {
      db.prepare(`UPDATE customers SET current_debt = current_debt + ? WHERE id = ?`).run(total, customer_id);
    }

    // Deduct stock using FEFO (First Expired, First Out)
    for (const item of items) {
      let qtyNeeded = Number(item.quantity);

      const batches = db.prepare(`
        SELECT * FROM batches 
        WHERE product_id = ? AND stock > 0 
        ORDER BY expiry_date ASC
      `).all(item.product_id);

      const totalAvail = batches.reduce((acc, b) => acc + b.stock, 0);
      if (totalAvail < qtyNeeded) {
        const prod = db.prepare('SELECT name FROM products WHERE id = ?').get(item.product_id);
        throw new Error(`Stock insuficiente para "${prod ? prod.name : 'Producto'}". Solicitado: ${qtyNeeded}, Disponible: ${totalAvail}`);
      }

      for (const batch of batches) {
        if (qtyNeeded <= 0) break;
        const take = Math.min(batch.stock, qtyNeeded);
        
        db.prepare(`UPDATE batches SET stock = stock - ? WHERE id = ?`).run(take, batch.id);

        db.prepare(`
          INSERT INTO sale_items (sale_id, product_id, batch_id, quantity, unit_price, unit_cost, subtotal)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, item.product_id, batch.id, take, item.unit_price, batch.cost_price, take * item.unit_price);

        db.prepare(`
          INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, reference_id, employee_id)
          VALUES (?, ?, 'SALE', ?, 'Venta mostrador POS', ?, ?)
        `).run(item.product_id, batch.id, -take, invoiceNumber, validEmployeeId);

        qtyNeeded -= take;
      }
    }

    return { 
      saleId, 
      invoiceNumber, 
      total, 
      totalBs, 
      changeGiven: finalChangeAmount, 
      changeCurrency: change_currency,
      exchangeRate: rate 
    };
  });

  try {
    const saleResult = transaction.immediate();

    // Emisión Fiscal automática si está habilitada
    let fiscalData = null;
    try {
      const customer = req.body.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(req.body.customer_id) : {};
      const fullSale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleResult.saleId);
      const saleItemsWithTax = db.prepare(`
        SELECT si.*, p.name as product_name, p.has_iva, p.iva_percent
        FROM sale_items si
        LEFT JOIN products p ON si.product_id = p.id
        WHERE si.sale_id = ?
      `).all(saleResult.saleId);
      const fiscalRes = await executeFiscalInvoice(fullSale, saleItemsWithTax, customer);
      if (fiscalRes && fiscalRes.fiscal_mode && fiscalRes.fiscal_invoice_number) {
        db.prepare('UPDATE sales SET fiscal_invoice_number = ?, fiscal_serial = ? WHERE id = ?')
          .run(fiscalRes.fiscal_invoice_number, fiscalRes.fiscal_serial, saleResult.saleId);
        saleResult.fiscal_invoice_number = fiscalRes.fiscal_invoice_number;
        saleResult.fiscal_serial = fiscalRes.fiscal_serial;
        fiscalData = fiscalRes;
      }
    } catch (fiscalErr) {
      console.error('[FISCAL ERROR]', fiscalErr);
    }

    for (const item of req.body.items) {
      broadcastStockUpdate(item.product_id);
    }

    io.to('staff').emit('sale_completed', { 
      invoiceNumber: saleResult.invoiceNumber, 
      total: saleResult.total,
      fiscalInvoiceNumber: saleResult.fiscal_invoice_number
    });

    res.status(201).json({
      success: true,
      ...saleResult,
      fiscal: fiscalData
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function attachSalePayments(salesRows = []) {
  if (!Array.isArray(salesRows) || salesRows.length === 0) return salesRows;
  const bySaleId = new Map();
  const ids = salesRows.map((s) => s.id).filter(Boolean);
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT id, sale_id, payment_method, currency, amount, amount_usd, amount_bs, reference
      FROM sale_payments
      WHERE sale_id IN (${placeholders})
      ORDER BY id ASC
    `).all(...chunk);
    for (const row of rows) {
      const grp = getCanonicalPaymentGroup(row.payment_method, row.currency);
      const enriched = { ...row, group_key: grp.group_key, fiscal_code: grp.fiscal_code };
      if (!bySaleId.has(row.sale_id)) bySaleId.set(row.sale_id, []);
      bySaleId.get(row.sale_id).push(enriched);
    }
  }
  return salesRows.map((s) => ({
    ...s,
    created_at: toUtcIso(s.created_at),
    voided_at: s.voided_at ? toUtcIso(s.voided_at) : s.voided_at,
    payments: bySaleId.get(s.id) || []
  }));
}

app.get('/api/sales', (req, res) => {
  try {
    const sales = db.prepare(`
      SELECT s.*, c.name as customer_name, COALESCE(NULLIF(e.name, ''), s.employee_name_snapshot) as employee_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN employees e ON s.employee_id = e.id
      ORDER BY s.id DESC
      LIMIT 150
    `).all();

    res.json(attachSalePayments(sales));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sales/:id', (req, res) => {
  try {
    const sale = db.prepare(`
      SELECT s.*, c.name as customer_name, c.id_number as customer_id_number, c.phone as customer_phone,
             COALESCE(NULLIF(e.name, ''), s.employee_name_snapshot) as employee_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN employees e ON s.employee_id = e.id
      WHERE s.id = ?
    `).get(req.params.id);

    if (!sale) return res.status(404).json({ error: 'Venta no encontrada' });

    sale.items = db.prepare(`
      SELECT si.*, p.name as product_name, p.code as product_code, p.has_iva, p.iva_percent, b.batch_number, b.expiry_date
      FROM sale_items si
      JOIN products p ON si.product_id = p.id
      LEFT JOIN batches b ON si.batch_id = b.id
      WHERE si.sale_id = ?
    `).all(req.params.id);

    sale.payments = db.prepare(`
      SELECT * FROM sale_payments
      WHERE sale_id = ?
      ORDER BY id ASC
    `).all(req.params.id);

    res.json(sale);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. CLIENTES Y CUENTAS POR COBRAR (CRÉDITO)
// ==========================================
app.get('/api/customers', (req, res) => {
  try {
    const customers = db.prepare(`
      SELECT c.*,
        COALESCE((SELECT COUNT(*) FROM sales WHERE customer_id = c.id), 0) as total_purchases
      FROM customers c
      ORDER BY c.name ASC
    `).all();
    res.json(customers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customers', (req, res) => {
  try {
    const { id_number, name, phone, email, address, credit_limit, credit_days, notes } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'El nombre del cliente es obligatorio' });
    }
    const result = db.prepare(`
      INSERT INTO customers (id_number, name, phone, email, address, credit_limit, credit_days, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id_number ? id_number.trim() : '', name.trim(), phone ? phone.trim() : '', email ? email.trim() : '', address ? address.trim() : '', Number(credit_limit) || 0, Number(credit_days) || 30, notes || '');
    
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(result.lastInsertRowid);
    io.to('staff').emit('customer_created', customer);
    res.status(201).json({ id: result.lastInsertRowid, success: true, customer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/customers/:id', (req, res) => {
  try {
    const { id_number, name, phone, email, address, credit_limit, credit_days, notes } = req.body;
    db.prepare(`
      UPDATE customers SET
        id_number = ?, name = ?, phone = ?, email = ?, address = ?,
        credit_limit = ?, credit_days = ?, notes = ?
      WHERE id = ?
    `).run(id_number, name, phone, email, address, Number(credit_limit) || 0, Number(credit_days) || 30, notes, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/customers/:id/statement', (req, res) => {
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Cliente no encontrado' });

    const creditSales = db.prepare(`
      SELECT * FROM sales 
      WHERE customer_id = ? AND is_credit = 1
      ORDER BY created_at DESC
    `).all(req.params.id);

    const payments = db.prepare(`
      SELECT cp.*, e.name as employee_name
      FROM credit_payments cp
      LEFT JOIN employees e ON cp.employee_id = e.id
      WHERE cp.customer_id = ?
      ORDER BY cp.created_at DESC
    `).all(req.params.id);

    res.json({ customer, creditSales, payments });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/customers/:id/pay-credit', (req, res) => {
  const transaction = db.transaction(() => {
    const { amount, payment_method, notes, employee_id } = req.body;
    const payAmount = Number(amount);
    if (payAmount <= 0) throw new Error('El monto debe ser mayor a cero');

    const customer = db.prepare('SELECT current_debt FROM customers WHERE id = ?').get(req.params.id);
    if (!customer) throw new Error('Cliente no encontrado');

    // Reduce customer debt
    const newDebt = Math.max(0, customer.current_debt - payAmount);
    db.prepare('UPDATE customers SET current_debt = ? WHERE id = ?').run(newDebt, req.params.id);

    const openCash = db.prepare(`SELECT id, tasa_bcv_apertura FROM cash_registers WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1`).get();
    const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const rate = Number(cfg?.exchange_rate) || Number(openCash?.tasa_bcv_apertura) || 85.0;
    const amountBs = Number((payAmount * rate).toFixed(2));
    const cashRegId = openCash ? openCash.id : null;

    // Record credit payment with cash_register_id and amount_bs
    const paymentRes = db.prepare(`
      INSERT INTO credit_payments (customer_id, amount, payment_method, notes, employee_id, cash_register_id, amount_bs)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(req.params.id, payAmount, payment_method, notes || 'Abono a cuenta corriente', employee_id || 1, cashRegId, amountBs);

    // If paid in cash, record in cash movements
    if (isCashDrawerMethod(payment_method) && cashRegId) {
      db.prepare(`
        INSERT INTO cash_movements (cash_register_id, type, amount, reason, employee_id)
        VALUES (?, 'INCOME', ?, 'Abono a crédito de cliente', ?)
      `).run(cashRegId, payAmount, employee_id || 1);
    }

    return { paymentId: paymentRes.lastInsertRowid, newDebt };
  });

  try {
    const result = transaction.immediate();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Dedicated Credit Accounts & Receivables Overview
app.get('/api/credits', (req, res) => {
  try {
    const debtors = db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM sales WHERE customer_id = c.id AND is_credit = 1) as total_credit_sales,
        (SELECT MAX(created_at) FROM sales WHERE customer_id = c.id AND is_credit = 1) as last_credit_sale_date,
        (SELECT MAX(created_at) FROM credit_payments WHERE customer_id = c.id) as last_payment_date
      FROM customers c
      WHERE c.current_debt > 0 OR c.credit_limit > 0
      ORDER BY c.current_debt DESC, c.name ASC
    `).all();

    const recentPayments = db.prepare(`
      SELECT cp.*, c.name as customer_name, c.id_number as customer_id_number, e.name as employee_name
      FROM credit_payments cp
      JOIN customers c ON cp.customer_id = c.id
      LEFT JOIN employees e ON cp.employee_id = e.id
      ORDER BY cp.created_at DESC
      LIMIT 50
    `).all();

    const summary = db.prepare(`
      SELECT 
        COALESCE(SUM(current_debt), 0) as total_debt,
        COALESCE(SUM(credit_limit), 0) as total_credit_limit,
        COUNT(CASE WHEN current_debt > 0 THEN 1 END) as active_debtors_count,
        COUNT(CASE WHEN credit_limit > 0 THEN 1 END) as total_credit_accounts
      FROM customers
    `).get();

    res.json({ debtors, recentPayments, summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. PROVEEDORES
// ==========================================
app.get('/api/suppliers', (req, res) => {
  try {
    const suppliers = db.prepare(`
      SELECT s.*, 
        COALESCE((SELECT COUNT(*) FROM purchases WHERE supplier_id = s.id), 0) as total_purchases
      FROM suppliers s
      ORDER BY s.name ASC
    `).all();
    res.json(suppliers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/suppliers', (req, res) => {
  try {
    const { name, tax_id, phone, email, address, contact_person } = req.body;
    const result = db.prepare(`
      INSERT INTO suppliers (name, tax_id, phone, email, address, contact_person)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(name, tax_id || '', phone || '', email || '', address || '', contact_person || '');
    res.status(201).json({ id: result.lastInsertRowid, success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/suppliers/:id', (req, res) => {
  try {
    const { name, tax_id, phone, email, address, contact_person } = req.body;
    db.prepare(`
      UPDATE suppliers SET
        name = ?, tax_id = ?, phone = ?, email = ?, address = ?, contact_person = ?
      WHERE id = ?
    `).run(name, tax_id, phone, email, address, contact_person, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 5. COMPRAS Y RECEPCIÓN DE MERCANCÍA
// ==========================================
app.get('/api/purchases', (req, res) => {
  try {
    const purchases = db.prepare(`
      SELECT p.*, s.name as supplier_name, e.name as employee_name
      FROM purchases p
      JOIN suppliers s ON p.supplier_id = s.id
      LEFT JOIN employees e ON p.employee_id = e.id
      ORDER BY p.id DESC
    `).all();

    for (const p of purchases) {
      p.items = db.prepare(`
        SELECT pi.*, pr.name as product_name, pr.code as product_code
        FROM purchase_items pi
        JOIN products pr ON pi.product_id = pr.id
        WHERE pi.purchase_id = ?
      `).all(p.id);
    }

    res.json(purchases);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/purchases', (req, res) => {
  const transaction = db.transaction(() => {
    const { invoice_number, supplier_id, employee_id, purchase_date, items, notes } = req.body;
    
    let totalAmount = 0;
    for (const item of items) {
      totalAmount += Number(item.quantity) * Number(item.unit_cost);
    }

    // Insert purchase invoice
    const purchRes = db.prepare(`
      INSERT INTO purchases (invoice_number, supplier_id, employee_id, purchase_date, total_amount, notes)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(invoice_number, supplier_id, employee_id || 1, purchase_date || new Date().toISOString().split('T')[0], totalAmount, notes || '');

    const purchaseId = purchRes.lastInsertRowid;

    for (const item of items) {
      const qty = Number(item.quantity);
      const unitCost = Number(item.unit_cost);
      const subtotal = qty * unitCost;

      // Add purchase item
      db.prepare(`
        INSERT INTO purchase_items (purchase_id, product_id, batch_number, expiry_date, quantity, unit_cost, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(purchaseId, item.product_id, item.batch_number, item.expiry_date, qty, unitCost, subtotal);

      // Create new batch for this product
      const batchRes = db.prepare(`
        INSERT INTO batches (product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(item.product_id, item.batch_number, item.expiry_date, qty, qty, unitCost);

      // Update product cost price
      db.prepare(`UPDATE products SET cost_price = ? WHERE id = ?`).run(unitCost, item.product_id);

      // Record stock movement
      db.prepare(`
        INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, reference_id, employee_id)
        VALUES (?, ?, 'PURCHASE', ?, 'Factura de compra de proveedor', ?, ?)
      `).run(item.product_id, batchRes.lastInsertRowid, qty, invoice_number, employee_id || 1);
    }

    return { purchaseId, totalAmount };
  });

  try {
    const result = transaction.immediate();

    // Broadcast stock updates
    for (const item of req.body.items) {
      broadcastStockUpdate(item.product_id);
    }

    res.status(201).json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 6. DEPÓSITO Y ALMACENES
// ==========================================
app.get('/api/warehouses', (req, res) => {
  try {
    const warehouses = db.prepare(`SELECT * FROM warehouses ORDER BY id ASC`).all();
    res.json(warehouses);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/warehouses', (req, res) => {
  try {
    const { code, name, location_desc, is_default } = req.body;
    const result = db.prepare(`
      INSERT INTO warehouses (code, name, location_desc, is_default)
      VALUES (?, ?, ?, ?)
    `).run(code, name, location_desc || '', is_default ? 1 : 0);
    res.status(201).json({ id: result.lastInsertRowid, success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/inventory/adjust', (req, res) => {
  const tx = db.transaction(() => {
    const { product_id, batch_id, quantity, reason, type, employee_id } = req.body;
    const prodId = Number(product_id);
    const qty = Number(quantity); // positive to add, negative to deduct

    if (!prodId || !Number.isFinite(qty) || qty === 0) {
      throw new Error('Debe especificar un producto y una cantidad válida distinta de cero.');
    }

    const prod = db.prepare('SELECT id, name, cost_price FROM products WHERE id = ?').get(prodId);
    if (!prod) {
      throw new Error('Producto no encontrado.');
    }

    const movementType = type || (qty < 0 ? 'WASTE' : 'ADJUSTMENT');
    const cleanReason = (reason || (qty < 0 ? 'Salida / Ajuste manual de inventario' : 'Entrada / Ajuste manual de inventario')).trim();
    const empId = employee_id ? Number(employee_id) : null;

    if (batch_id) {
      const batch = db.prepare('SELECT * FROM batches WHERE id = ? AND product_id = ?').get(Number(batch_id), prodId);
      if (!batch) {
        throw new Error('El lote seleccionado no existe para este producto.');
      }
      const nextStock = batch.stock + qty;
      if (nextStock < 0) {
        throw new Error(`No se puede restar ${Math.abs(qty)} unidades del lote "${batch.batch_number}". Disponible: ${batch.stock}.`);
      }

      db.prepare('UPDATE batches SET stock = ? WHERE id = ?').run(nextStock, batch.id);
      db.prepare(`
        INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, employee_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(prodId, batch.id, movementType, qty, cleanReason, empId);
    } else if (qty < 0) {
      // Descuento automático por FEFO (del lote más próximo a vencer al más lejano)
      let remainingToDeduct = Math.abs(qty);
      const batches = db.prepare('SELECT * FROM batches WHERE product_id = ? AND stock > 0 ORDER BY expiry_date ASC').all(prodId);
      const totalAvail = batches.reduce((acc, b) => acc + b.stock, 0);

      if (totalAvail < remainingToDeduct) {
        throw new Error(`Stock insuficiente para "${prod.name}". Intentó restar ${remainingToDeduct}, disponible: ${totalAvail}.`);
      }

      for (const b of batches) {
        if (remainingToDeduct <= 0) break;
        const take = Math.min(b.stock, remainingToDeduct);
        db.prepare('UPDATE batches SET stock = stock - ? WHERE id = ?').run(take, b.id);
        db.prepare(`
          INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, employee_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(prodId, b.id, movementType, -take, cleanReason, empId);
        remainingToDeduct -= take;
      }
    } else {
      // Suma sin lote especificado: sumar al último lote activo o crear lote de ajuste
      const targetBatch = db.prepare('SELECT * FROM batches WHERE product_id = ? ORDER BY expiry_date DESC, id DESC LIMIT 1').get(prodId);
      if (targetBatch) {
        db.prepare('UPDATE batches SET stock = stock + ? WHERE id = ?').run(qty, targetBatch.id);
        db.prepare(`
          INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, employee_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(prodId, targetBatch.id, movementType, qty, cleanReason, empId);
      } else {
        const ins = db.prepare(`
          INSERT INTO batches (product_id, batch_number, expiry_date, stock, initial_stock, cost_price)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(prodId, `AJ-${Date.now().toString().slice(-6)}`, '2028-12-31', qty, qty, prod.cost_price || 0);
        db.prepare(`
          INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, employee_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(prodId, ins.lastInsertRowid, movementType, qty, cleanReason, empId);
      }
    }

    return getProductWithStock(prodId);
  });

  try {
    const updatedProduct = tx.immediate();
    broadcastStockUpdate(Number(req.body.product_id));
    res.json({ success: true, product: updatedProduct });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 7. EMPLEADOS Y AUTENTICACIÓN (LOGIN)
// ==========================================
app.post('/api/auth/login', (req, res) => {
  try {
    const { username, pin } = req.body || {};
    if (!username || !pin) {
      return res.status(400).json({ error: 'Debe ingresar el usuario y la contraseña' });
    }

    const searchUser = String(username).trim().toLowerCase();
    const searchPin = String(pin).trim();
    const clientIp = extractClientIp(req);

    const limitStatus = checkLoginRateLimit(clientIp, searchUser);
    if (limitStatus.blocked) {
      return res.status(429).json({
        error: `Demasiados intentos fallidos. Por seguridad espera ${limitStatus.waitSec} segundos antes de volver a intentar.`
      });
    }

    const employee = db.prepare(`
      SELECT id, name, id_number, phone, role, shift, username, active, permissions, pin
      FROM employees
      WHERE LOWER(username) = ?
    `).get(searchUser);

    if (!employee || !verifyPin(searchPin, employee.pin)) {
      recordLoginFailure(clientIp, searchUser);
      return res.status(401).json({ error: 'Credenciales inválidas. Verifique usuario o contraseña.' });
    }

    if (!employee.active) {
      return res.status(403).json({ error: 'Este usuario se encuentra inactivo. Contacte al Administrador.' });
    }

    clearLoginRateLimit(clientIp, searchUser);
    const token = signAuthToken(db, employee);

    res.json({
      success: true,
      token,
      user: sanitizeEmployee(employee)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verificación estricta de sesión activa desde el servidor
app.get('/api/auth/me', (req, res) => {
  const user = getAuthenticatedEmployee(req);
  if (!user) {
    return res.status(401).json({ error: 'Sesión inválida o expirada.' });
  }
  res.json({ success: true, user });
});

// Lista de personal (requiere estar autenticado, sin exponer PIN)
app.get('/api/auth/staff', (req, res) => {
  try {
    const staff = db.prepare(`
      SELECT id, name, role, shift, username
      FROM employees
      WHERE active = 1
      ORDER BY role ASC, name ASC
    `).all();
    res.json(staff);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/employees', requireAnyPermission('employees'), (req, res) => {
  try {
    const employees = db.prepare(`
      SELECT e.id, e.name, e.id_number, e.phone, e.role, e.shift, e.active, e.username, e.permissions, e.created_at,
        (SELECT COUNT(*) FROM sales s WHERE s.employee_id = e.id) as sales_count,
        (SELECT COUNT(*) FROM cash_registers cr WHERE cr.employee_id = e.id AND cr.status = 'OPEN') as open_cajas_count
      FROM employees e
      ORDER BY e.name ASC
    `).all();
    res.json(employees.map(emp => sanitizeEmployee(emp)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/employees', requireAnyPermission('employees'), (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const id_number = String(req.body.id_number || '').trim();
    const phone = String(req.body.phone || '').trim();
    const role = String(req.body.role || 'CAJERO').trim().toUpperCase();
    const shift = String(req.body.shift || 'Mañana').trim();
    const username = String(req.body.username || '').trim().toLowerCase();
    const pin = String(req.body.pin || '').trim();
    const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : 1;
    const { permissions } = req.body;

    if (!name || !id_number || !username) {
      return res.status(400).json({ error: 'Nombre, cédula y usuario son obligatorios.' });
    }
    if (pin.length < 4) {
      return res.status(400).json({ error: 'El PIN o contraseña es obligatorio y debe tener al menos 4 caracteres o dígitos.' });
    }

    const dupUser = db.prepare('SELECT id FROM employees WHERE LOWER(username) = ?').get(username);
    if (dupUser) {
      return res.status(400).json({ error: `Ya existe un empleado con el usuario "@${username}".` });
    }
    const dupId = db.prepare('SELECT id FROM employees WHERE LOWER(id_number) = LOWER(?)').get(id_number);
    if (dupId) {
      return res.status(400).json({ error: `Ya existe un empleado registrado con la cédula "${id_number}".` });
    }

    const permsJson = Array.isArray(permissions) ? JSON.stringify(permissions) : '[]';
    const hashedPin = hashPin(pin);
    const result = db.prepare(`
      INSERT INTO employees (name, id_number, phone, role, shift, active, username, pin, permissions)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, id_number, phone, role, shift, active, username, hashedPin, permsJson);
    res.status(201).json({ id: result.lastInsertRowid, success: true, message: 'Empleado registrado exitosamente.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/employees/:id', requireAnyPermission('employees'), (req, res) => {
  try {
    const empId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(empId);
    if (!existing) {
      return res.status(404).json({ error: 'Empleado no encontrado.' });
    }

    const name = req.body.name !== undefined ? String(req.body.name).trim() : existing.name;
    const id_number = req.body.id_number !== undefined ? String(req.body.id_number).trim() : existing.id_number;
    const phone = req.body.phone !== undefined ? String(req.body.phone || '').trim() : existing.phone;
    const role = req.body.role !== undefined ? String(req.body.role).trim().toUpperCase() : existing.role;
    const shift = req.body.shift !== undefined ? String(req.body.shift || 'Mañana').trim() : existing.shift;
    const username = req.body.username !== undefined ? String(req.body.username).trim().toLowerCase() : existing.username;
    const nextActive = req.body.active !== undefined ? (req.body.active ? 1 : 0) : existing.active;
    const rawPin = req.body.pin !== undefined && req.body.pin !== null ? String(req.body.pin).trim() : '';
    if (rawPin !== '' && rawPin.length < 4) {
      return res.status(400).json({ error: 'El PIN o contraseña debe tener al menos 4 caracteres o dígitos.' });
    }
    const nextPin = rawPin !== '' ? hashPin(rawPin) : existing.pin;

    if (!name || !id_number || !username) {
      return res.status(400).json({ error: 'Nombre, cédula y usuario son obligatorios.' });
    }

    const dupUser = db.prepare('SELECT id FROM employees WHERE LOWER(username) = ? AND id != ?').get(username, empId);
    if (dupUser) {
      return res.status(400).json({ error: `El usuario "@${username}" ya pertenece a otro trabajador.` });
    }
    const dupId = db.prepare('SELECT id FROM employees WHERE LOWER(id_number) = LOWER(?) AND id != ?').get(id_number, empId);
    if (dupId) {
      return res.status(400).json({ error: `La cédula "${id_number}" ya pertenece a otro trabajador.` });
    }

    // Impedir dejar el sistema sin ningún Administrador activo
    if (existing.role === 'ADMIN' && existing.active === 1 && (role !== 'ADMIN' || nextActive === 0)) {
      const otherAdmins = db.prepare(`SELECT COUNT(*) as total FROM employees WHERE role = 'ADMIN' AND active = 1 AND id != ?`).get(empId);
      if (!otherAdmins || otherAdmins.total === 0) {
        return res.status(400).json({ error: 'No puedes desactivar o degradar al único Administrador activo del sistema.' });
      }
    }

    const { permissions } = req.body;
    const permsJson = permissions !== undefined
      ? (Array.isArray(permissions) ? JSON.stringify(permissions) : String(permissions))
      : existing.permissions;

    db.prepare(`
      UPDATE employees SET
        name = ?, id_number = ?, phone = ?, role = ?, shift = ?,
        username = ?, pin = ?, active = ?, permissions = ?
      WHERE id = ?
    `).run(name, id_number, phone, role, shift, username, nextPin, nextActive, permsJson, empId);

    res.json({ success: true, message: 'Datos del empleado actualizados correctamente.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/employees/:id/status', requireAnyPermission('employees'), (req, res) => {
  try {
    const empId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(empId);
    if (!existing) {
      return res.status(404).json({ error: 'Empleado no encontrado.' });
    }

    const currentUserId = Number(req.authUser?.id || 0);
    const nextActive = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : (existing.active ? 0 : 1);

    if (nextActive === 0 && currentUserId && currentUserId === empId) {
      return res.status(400).json({ error: 'No puedes suspender tu propio usuario mientras tienes la sesión abierta.' });
    }
    if (nextActive === 0 && existing.role === 'ADMIN') {
      const otherAdmins = db.prepare(`SELECT COUNT(*) as total FROM employees WHERE role = 'ADMIN' AND active = 1 AND id != ?`).get(empId);
      if (!otherAdmins || otherAdmins.total === 0) {
        return res.status(400).json({ error: 'No puedes desactivar al único Administrador activo del sistema.' });
      }
    }

    db.prepare('UPDATE employees SET active = ? WHERE id = ?').run(nextActive, empId);
    res.json({
      success: true,
      active: nextActive,
      message: nextActive ? `Empleado "${existing.name}" activado.` : `Empleado "${existing.name}" suspendido temporalmente.`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/employees/:id', requireAnyPermission('employees'), (req, res) => {
  try {
    const empId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM employees WHERE id = ?').get(empId);
    if (!existing) {
      return res.status(404).json({ error: 'Empleado no encontrado.' });
    }

    const currentUserId = Number(req.authUser?.id || 0);
    if (currentUserId && currentUserId === empId) {
      return res.status(400).json({ error: 'No puedes eliminar el usuario con el que tienes la sesión iniciada.' });
    }

    if (existing.role === 'ADMIN' && existing.active === 1) {
      const otherAdmins = db.prepare(`SELECT COUNT(*) as total FROM employees WHERE role = 'ADMIN' AND active = 1 AND id != ?`).get(empId);
      if (!otherAdmins || otherAdmins.total === 0) {
        return res.status(400).json({ error: 'No puedes eliminar al único Administrador activo del sistema.' });
      }
    }

    const openCaja = db.prepare(`SELECT id, nombre_caja FROM cash_registers WHERE employee_id = ? AND status = 'OPEN' LIMIT 1`).get(empId);
    if (openCaja) {
      return res.status(400).json({
        error: `Este empleado tiene la caja "${openCaja.nombre_caja || 'Activa'}" abierta. Cierra el turno de caja antes de eliminarlo.`
      });
    }

    const deleteTx = db.transaction(() => {
      // Preservar nombres históricos en ventas y turnos antes de desvincular FK
      db.prepare(`
        UPDATE sales
        SET employee_name_snapshot = COALESCE(NULLIF(employee_name_snapshot, ''), ?),
            employee_id = NULL
        WHERE employee_id = ?
      `).run(existing.name, empId);

      db.prepare(`
        UPDATE cash_registers
        SET usuario_apertura_nombre = COALESCE(NULLIF(usuario_apertura_nombre, ''), ?),
            employee_id = NULL
        WHERE employee_id = ?
      `).run(existing.name, empId);

      db.prepare(`UPDATE cash_registers SET usuario_cierre_id = NULL WHERE usuario_cierre_id = ?`).run(empId);
      db.prepare(`UPDATE cash_movements SET employee_id = NULL WHERE employee_id = ?`).run(empId);
      db.prepare(`UPDATE purchases SET employee_id = NULL WHERE employee_id = ?`).run(empId);
      db.prepare(`UPDATE credit_payments SET employee_id = NULL WHERE employee_id = ?`).run(empId);
      db.prepare(`UPDATE stock_movements SET employee_id = NULL WHERE employee_id = ?`).run(empId);
      try {
        db.prepare(`
          UPDATE online_orders
          SET processed_by_name = COALESCE(NULLIF(processed_by_name, ''), ?),
              processed_by_employee_id = NULL
          WHERE processed_by_employee_id = ?
        `).run(existing.name, empId);
      } catch (e) {}

      db.prepare('DELETE FROM employees WHERE id = ?').run(empId);
    });

    deleteTx();

    res.json({
      success: true,
      message: `Empleado "${existing.name}" eliminado correctamente. Su historial de facturas conserva su nombre.`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/employees/:id/permissions', requireAnyPermission('employees', 'settings'), (req, res) => {
  try {
    const { permissions, role } = req.body;
    const permsJson = Array.isArray(permissions) ? JSON.stringify(permissions) : '[]';
    if (role) {
      db.prepare('UPDATE employees SET permissions = ?, role = ? WHERE id = ?').run(permsJson, role, req.params.id);
    } else {
      db.prepare('UPDATE employees SET permissions = ? WHERE id = ?').run(permsJson, req.params.id);
    }
    res.json({ success: true, message: 'Permisos del trabajador actualizados correctamente' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/employees/:id/pin', requireAnyPermission('employees', 'settings'), (req, res) => {
  try {
    const pin = String(req.body?.pin || '').trim();
    if (!pin || pin.length < 4) {
      return res.status(400).json({ error: 'El PIN o contraseña debe contener al menos 4 caracteres o dígitos' });
    }
    db.prepare('UPDATE employees SET pin = ? WHERE id = ?').run(hashPin(pin), req.params.id);
    res.json({ success: true, message: 'PIN de acceso y caja actualizado y cifrado correctamente' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 8. CONTROL DE CAJAS Y TURNOS (ARQUITECTURA PROLAGO)
// ==========================================

function calcularMetricasCaja(caja) {
  if (!caja) return null;
  const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
  const tasaOficial = cfg ? Number(cfg.exchange_rate) || 85.0 : 85.0;
  const tasaApertura = Number(caja.tasa_bcv_apertura) || tasaOficial;
  const tasaCierre = Number(caja.tasa_bcv_cierre) || tasaApertura;
  const isCerrada = (caja.status === 'CLOSED' || caja.estado === 'cerrada');
  const tasaTurno = isCerrada ? tasaCierre : tasaOficial;

  // 1. Facturas / Ventas asociadas a la caja (excluyendo anuladas)
  const sales = db.prepare(`
    SELECT s.*, c.name as customer_name
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    WHERE s.cash_register_id = ?
      AND COALESCE(s.status, 'PAID') != 'VOIDED'
    ORDER BY s.id DESC
  `).all(caja.id);

  // Mapa completo con TODOS los métodos del sistema (ZELLE + 01..24 ACLAS PP9-PLUS)
  const methodCatalog = [
    ...FISCAL_PAYMENT_METHODS.slice(0, 14).map(m => ({
      group_key: m.code,
      fiscal_code: m.code,
      payment_method: m.key,
      label: `${m.code} · ${m.label}`,
      currency: m.currency || 'BS',
      is_primary: Boolean(m.primary)
    })),
    {
      group_key: 'ZELLE',
      fiscal_code: '14',
      payment_method: 'ZELLE_USD',
      label: 'Zelle ($ USD)',
      currency: 'USD',
      is_primary: true
    },
    ...FISCAL_PAYMENT_METHODS.slice(14).map(m => ({
      group_key: m.code,
      fiscal_code: m.code,
      payment_method: m.key,
      label: `${m.code} · ${m.label}`,
      currency: m.currency || 'BS',
      is_primary: Boolean(m.primary)
    }))
  ];

  const metodosMap = new Map();
  for (const def of methodCatalog) {
    metodosMap.set(def.group_key, {
      ...def,
      count: 0,
      ventas_usd: 0,
      ventas_bs: 0,
      abonos_usd: 0,
      abonos_bs: 0,
      total_usd: 0,
      total_bs: 0,
      _txIds: new Set()
    });
  }

  const addMethodAmount = (rawMethod, rawCurrency, amtUsd, amtBs, txTag, isAbono = false) => {
    const grp = getCanonicalPaymentGroup(rawMethod, rawCurrency || 'BS');
    if (!metodosMap.has(grp.group_key)) {
      metodosMap.set(grp.group_key, {
        group_key: grp.group_key,
        fiscal_code: grp.fiscal_code,
        payment_method: grp.payment_method,
        label: `${grp.fiscal_code} · ${grp.payment_method}`,
        currency: grp.currency || 'BS',
        is_primary: false,
        count: 0,
        ventas_usd: 0,
        ventas_bs: 0,
        abonos_usd: 0,
        abonos_bs: 0,
        total_usd: 0,
        total_bs: 0,
        _txIds: new Set()
      });
    }
    const entry = metodosMap.get(grp.group_key);
    entry._txIds.add(txTag);
    if (isAbono) {
      entry.abonos_usd += amtUsd;
      entry.abonos_bs += amtBs;
    } else {
      entry.ventas_usd += amtUsd;
      entry.ventas_bs += amtBs;
    }
    entry.total_usd += amtUsd;
    entry.total_bs += amtBs;
  };

  let ventas_efectivo = 0;
  let ventas_zelle = 0;
  let ventas_pagomovil = 0;
  let ventas_punto = 0;
  let ventas_credito = 0;
  let total_ventas = 0;

  let ventas_pagomovil_bs = 0;
  let ventas_punto_bs = 0;
  let ventas_efectivo_bs = 0;
  let total_ventas_bs = 0;

  for (const s of sales) {
    const saleRate = Number(s.exchange_rate) || tasaTurno;
    const saleTotUsd = Number(s.total) || 0;
    const saleTotBs = Number(s.total_bs) || (saleTotUsd * saleRate);

    total_ventas += saleTotUsd;
    total_ventas_bs += saleTotBs;

    const payments = db.prepare('SELECT * FROM sale_payments WHERE sale_id = ?').all(s.id);
    if (payments && payments.length > 0) {
      for (const p of payments) {
        const bucket = classifyPaymentMethod(p.payment_method);
        const amtUsd = Number(p.amount_usd) || 0;
        const amtBs = Number(p.amount_bs) || (amtUsd * saleRate);
        addMethodAmount(p.payment_method, p.currency || 'BS', amtUsd, amtBs, `sale-${s.id}`, false);

        if (bucket === 'efectivo') {
          ventas_efectivo += amtUsd;
          ventas_efectivo_bs += amtBs;
        } else if (bucket === 'zelle') {
          ventas_zelle += amtUsd;
        } else if (bucket === 'pagomovil') {
          ventas_pagomovil += amtUsd;
          ventas_pagomovil_bs += amtBs;
        } else if (bucket === 'punto') {
          ventas_punto += amtUsd;
          ventas_punto_bs += amtBs;
        } else if (bucket === 'credito') {
          ventas_credito += amtUsd;
        }
      }
    } else {
      const fallbackMethod = s.is_credit ? 'CREDITO' : s.payment_method;
      const fallbackCurrency = (fallbackMethod === 'DIVISAS' || fallbackMethod === 'CASH_USD' || fallbackMethod === 'ZELLE_USD' || s.is_credit) ? 'USD' : 'BS';
      addMethodAmount(fallbackMethod, fallbackCurrency, saleTotUsd, saleTotBs, `sale-${s.id}`, false);
      const bucket = s.is_credit ? 'credito' : classifyPaymentMethod(s.payment_method);
      if (bucket === 'efectivo') {
        ventas_efectivo += saleTotUsd;
        ventas_efectivo_bs += saleTotBs;
      } else if (bucket === 'zelle') {
        ventas_zelle += saleTotUsd;
      } else if (bucket === 'pagomovil') {
        ventas_pagomovil += saleTotUsd;
        ventas_pagomovil_bs += saleTotBs;
      } else if (bucket === 'punto') {
        ventas_punto += saleTotUsd;
        ventas_punto_bs += saleTotBs;
      } else if (bucket === 'credito') {
        ventas_credito += saleTotUsd;
      }
    }
  }

  // 2. Abonos de cuentas por cobrar (credit_payments) asociados a la caja
  const abonos = db.prepare(`
    SELECT cp.*, c.name as customer_name
    FROM credit_payments cp
    LEFT JOIN customers c ON cp.customer_id = c.id
    WHERE cp.cash_register_id = ? OR (cp.cash_register_id IS NULL AND cp.created_at >= ? AND (? IS NULL OR cp.created_at <= ?))
    ORDER BY cp.id DESC
  `).all(caja.id, caja.opened_at, caja.closed_at, caja.closed_at);

  let abonos_efectivo = 0;
  let abonos_zelle = 0;
  let abonos_pagomovil = 0;
  let abonos_punto = 0;
  let total_abonos = 0;
  let abonos_pagomovil_bs = 0;
  let abonos_punto_bs = 0;
  let abonos_efectivo_bs = 0;
  let total_abonos_bs = 0;

  for (const a of abonos) {
    const amtUsd = Number(a.amount) || 0;
    const amtBs = Number(a.amount_bs) || (amtUsd * tasaTurno);
    total_abonos += amtUsd;
    total_abonos_bs += amtBs;
    const aCurr = (a.payment_method === 'DIVISAS' || a.payment_method === 'CASH_USD' || String(a.payment_method || '').toUpperCase().includes('ZELLE')) ? 'USD' : 'BS';
    addMethodAmount(a.payment_method, aCurr, amtUsd, amtBs, `abono-${a.id}`, true);

    const bucket = classifyPaymentMethod(a.payment_method);
    if (bucket === 'efectivo') {
      abonos_efectivo += amtUsd;
      abonos_efectivo_bs += amtBs;
    } else if (bucket === 'zelle') {
      abonos_zelle += amtUsd;
    } else if (bucket === 'pagomovil') {
      abonos_pagomovil += amtUsd;
      abonos_pagomovil_bs += amtBs;
    } else if (bucket === 'punto') {
      abonos_punto += amtUsd;
      abonos_punto_bs += amtBs;
    }
  }

  const montoAperturaUsd = Number(caja.monto_apertura_usd || caja.opening_balance) || 0;
  const montoAperturaBs = Number(caja.monto_apertura_bs) || Number((montoAperturaUsd * tasaTurno).toFixed(2));

  const total_esperado_efectivo = Number((montoAperturaUsd + ventas_efectivo + abonos_efectivo).toFixed(2));
  const total_esperado_general = Number((montoAperturaUsd + (total_ventas - ventas_credito) + total_abonos).toFixed(2));

  const desglose_metodos = Array.from(metodosMap.values()).map((entry) => ({
    group_key: entry.group_key,
    fiscal_code: entry.fiscal_code,
    payment_method: entry.payment_method,
    label: entry.label,
    currency: entry.currency,
    is_primary: entry.is_primary,
    count: entry._txIds.size,
    ventas_usd: Number(entry.ventas_usd.toFixed(2)),
    ventas_bs: Number(entry.ventas_bs.toFixed(2)),
    abonos_usd: Number(entry.abonos_usd.toFixed(2)),
    abonos_bs: Number(entry.abonos_bs.toFixed(2)),
    total_usd: Number(entry.total_usd.toFixed(2)),
    total_bs: Number(entry.total_bs.toFixed(2))
  }));

  // Desglose real en gaveta física: Efectivo Bolívares (01, 13) vs Divisas USD (Fondo Base + 14, 20..24)
  let esperado_efectivo_bs = 0;
  let esperado_efectivo_bs_usd = 0;
  let ventas_efectivo_divisas = 0;
  for (const item of desglose_metodos) {
    if (item.group_key === '01' || item.group_key === '13') {
      esperado_efectivo_bs += item.total_bs;
      esperado_efectivo_bs_usd += item.total_usd;
    } else if (['14', '20', '21', '22', '23', '24'].includes(item.group_key)) {
      ventas_efectivo_divisas += item.total_usd;
    }
  }
  const esperado_efectivo_divisas = Number((montoAperturaUsd + ventas_efectivo_divisas).toFixed(2));

  return {
    ...caja,
    monto_apertura_usd: Number(montoAperturaUsd.toFixed(2)),
    monto_apertura_bs: Number(montoAperturaBs.toFixed(2)),
    tasa_bcv_apertura: tasaApertura,
    tasa_bcv_cierre: tasaCierre,
    ventas_efectivo: Number(ventas_efectivo.toFixed(2)),
    ventas_zelle: Number(ventas_zelle.toFixed(2)),
    ventas_pagomovil: Number(ventas_pagomovil.toFixed(2)),
    ventas_punto: Number(ventas_punto.toFixed(2)),
    ventas_credito: Number(ventas_credito.toFixed(2)),
    total_ventas: Number(total_ventas.toFixed(2)),
    ventas_pagomovil_bs: Number(ventas_pagomovil_bs.toFixed(2)),
    ventas_punto_bs: Number(ventas_punto_bs.toFixed(2)),
    ventas_efectivo_bs: Number(ventas_efectivo_bs.toFixed(2)),
    total_ventas_bs: Number(total_ventas_bs.toFixed(2)),
    abonos_efectivo: Number(abonos_efectivo.toFixed(2)),
    abonos_zelle: Number(abonos_zelle.toFixed(2)),
    abonos_pagomovil: Number(abonos_pagomovil.toFixed(2)),
    abonos_punto: Number(abonos_punto.toFixed(2)),
    total_abonos: Number(total_abonos.toFixed(2)),
    abonos_pagomovil_bs: Number(abonos_pagomovil_bs.toFixed(2)),
    abonos_punto_bs: Number(abonos_punto_bs.toFixed(2)),
    abonos_efectivo_bs: Number(abonos_efectivo_bs.toFixed(2)),
    total_abonos_bs: Number(total_abonos_bs.toFixed(2)),
    esperado_efectivo_bs: Number(esperado_efectivo_bs.toFixed(2)),
    esperado_efectivo_bs_usd: Number(esperado_efectivo_bs_usd.toFixed(2)),
    esperado_efectivo_divisas,
    total_esperado_efectivo,
    total_esperado_general,
    desglose_metodos,
    salesList: sales,
    abonosList: abonos
  };
}

function serializarCaja(cajaRow, detalle = false) {
  if (!cajaRow) return null;
  const m = calcularMetricasCaja(cajaRow);
  const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
  const tasaOficial = cfg ? Number(cfg.exchange_rate) || 85.0 : 85.0;

  const formatFecha = (d) => {
    if (!d) return '';
    try {
      const date = new Date(toUtcIso(d));
      return (
        date.toLocaleDateString('es-VE', { timeZone: VE_TIMEZONE }) +
        ' ' +
        date.toLocaleTimeString('en-US', { timeZone: VE_TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: true })
      );
    } catch {
      return d;
    }
  };

  const estado = (m.status === 'CLOSED' || m.estado === 'cerrada') ? 'cerrada' : 'abierta';

  const res = {
    id: m.id,
    numero: m.numero || m.id,
    nombre_caja: m.nombre_caja || 'Caja 1',
    estado,
    fecha_apertura: formatFecha(m.opened_at),
    fecha_cierre: formatFecha(m.closed_at),
    usuario_apertura_id: m.employee_id || 1,
    usuario_apertura_nombre: m.usuario_apertura_nombre || m.employee_name || 'Administrador',
    usuario_cierre_id: m.usuario_cierre_id,
    usuario_cierre_nombre: m.usuario_cierre_nombre || '',
    monto_apertura_usd: m.monto_apertura_usd,
    monto_apertura_bs: m.monto_apertura_bs,
    tasa_bcv_apertura: m.tasa_bcv_apertura,
    tasa_bcv_cierre: m.tasa_bcv_cierre,

    ventas_efectivo: m.ventas_efectivo,
    ventas_zelle: m.ventas_zelle,
    ventas_pagomovil: m.ventas_pagomovil,
    ventas_punto: m.ventas_punto,
    ventas_credito: m.ventas_credito,
    total_ventas: m.total_ventas,

    ventas_pagomovil_bs: m.ventas_pagomovil_bs,
    ventas_punto_bs: m.ventas_punto_bs,
    ventas_efectivo_bs: m.ventas_efectivo_bs,
    total_ventas_bs: m.total_ventas_bs,

    abonos_efectivo: m.abonos_efectivo,
    abonos_zelle: m.abonos_zelle,
    abonos_pagomovil: m.abonos_pagomovil,
    abonos_punto: m.abonos_punto,
    total_abonos: m.total_abonos,
    abonos_pagomovil_bs: m.abonos_pagomovil_bs,
    abonos_punto_bs: m.abonos_punto_bs,
    abonos_efectivo_bs: m.abonos_efectivo_bs,
    total_abonos_bs: m.total_abonos_bs,

    esperado_efectivo_bs: m.esperado_efectivo_bs,
    esperado_efectivo_bs_usd: m.esperado_efectivo_bs_usd,
    esperado_efectivo_divisas: m.esperado_efectivo_divisas,
    total_esperado_efectivo: m.total_esperado_efectivo,
    total_esperado_general: m.total_esperado_general,

    declarado_efectivo: Number(m.declarado_efectivo || m.closing_balance_actual || 0),
    declarado_efectivo_bs: Number(m.declarado_efectivo_bs || 0),
    declarado_efectivo_divisas: Number(m.declarado_efectivo_divisas ?? m.declarado_efectivo ?? m.closing_balance_actual ?? 0),
    declarado_zelle: Number(m.declarado_zelle || 0),
    declarado_pagomovil: Number(m.declarado_pagomovil || 0),
    declarado_pagomovil_bs: Number(m.declarado_pagomovil_bs || 0),
    declarado_punto: Number(m.declarado_punto || 0),
    declarado_punto_bs: Number(m.declarado_punto_bs || 0),
    total_declarado: Number(m.total_declarado || m.closing_balance_actual || 0),

    diferencia_efectivo: Number(m.diferencia_efectivo || m.difference || 0),
    diferencia_general: Number(m.diferencia_general || 0),

    observaciones_apertura: m.observaciones_apertura || m.notes || '',
    observaciones_cierre: m.observaciones_cierre || '',
    desglose_metodos: m.desglose_metodos || []
  };

  if (detalle) {
    res.facturas = (m.salesList || []).map(f => ({
      id: f.id,
      numero: f.invoice_number,
      cliente: f.customer_name || 'Cliente Ocasional',
      total: Number(f.total) || 0,
      condicion: f.payment_method,
      hora: formatFecha(f.created_at)
    }));
    res.abonos_lista = (m.abonosList || []).map(a => ({
      id: a.id,
      factura_id: a.sale_id,
      cliente: a.customer_name || 'Cliente',
      monto_usd: Number(a.amount) || 0,
      metodo_pago: a.payment_method,
      hora: formatFecha(a.created_at)
    }));
  }

  return res;
}

// 8.1. Consultar estado global de cajas (Consolidado + Terminales Abiertas)
app.get('/api/cajas/estado', (req, res) => {
  try {
    const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const tasa_bcv = cfg ? Number(cfg.exchange_rate) || 85.0 : 85.0;

    const abiertas = db.prepare(`
      SELECT cr.*, e.name as employee_name
      FROM cash_registers cr
      LEFT JOIN employees e ON cr.employee_id = e.id
      WHERE cr.status = 'OPEN'
      ORDER BY cr.id ASC
    `).all();

    const cajas_ocupadas_nombres = abiertas.map(c => c.nombre_caja).filter(Boolean);
    const cajas_activas_serializadas = abiertas.map(c => serializarCaja(c, false));
    const primeraCaja = abiertas.length > 0 ? serializarCaja(abiertas[0], true) : null;

    res.json({
      activa: abiertas.length > 0,
      caja: primeraCaja,
      cajas_abiertas: cajas_activas_serializadas,
      cajas_ocupadas_nombres,
      total_cajas_abiertas: abiertas.length,
      tasa_bcv
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.2. Abrir turno / caja
app.post('/api/cajas/abrir', (req, res) => {
  try {
    const { nombre_caja, monto_apertura_usd, monto_apertura_bs, observaciones, employee_id, employee_name } = req.body;
    const nom = (nombre_caja || 'Caja 1').trim();

    // Validar si el nombre_caja ya está abierto
    const yaAbierta = db.prepare("SELECT * FROM cash_registers WHERE status = 'OPEN' AND nombre_caja = ?").get(nom);
    if (yaAbierta) {
      return res.status(400).json({
        detail: `La '${nom}' ya se encuentra abierta. Seleccione otra caja o cierre el turno anterior.`
      });
    }

    const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const tasa_bcv = cfg ? Number(cfg.exchange_rate) || 85.0 : 85.0;

    const last = db.prepare('SELECT MAX(numero) as max_num, MAX(id) as max_id FROM cash_registers').get();
    const nuevoNum = ((last?.max_num || last?.max_id || 0) + 1);

    const mUsd = Math.max(0, Number(monto_apertura_usd) || 0);
    const mBs = (monto_apertura_bs && Number(monto_apertura_bs) > 0) ? Number(monto_apertura_bs) : Number((mUsd * tasa_bcv).toFixed(2));

    const empId = employee_id || 1;
    const empNombre = employee_name || (db.prepare('SELECT name FROM employees WHERE id = ?').get(empId)?.name || 'Administrador');

    const result = db.prepare(`
      INSERT INTO cash_registers (
        numero, nombre_caja, employee_id, opened_at, opening_balance,
        monto_apertura_usd, monto_apertura_bs, tasa_bcv_apertura, tasa_bcv_cierre,
        status, total_esperado_efectivo, total_esperado_general,
        observaciones_apertura, usuario_apertura_nombre
      ) VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)
    `).run(
      nuevoNum, nom, empId, mUsd,
      mUsd, mBs, tasa_bcv, tasa_bcv,
      mUsd, mUsd,
      observaciones || '', empNombre
    );

    const nuevaId = result.lastInsertRowid;
    const nuevaCaja = db.prepare('SELECT * FROM cash_registers WHERE id = ?').get(nuevaId);

    res.json({
      status: 'ok',
      caja: serializarCaja(nuevaCaja, true)
    });
  } catch (err) {
    res.status(500).json({ detail: err.message, error: err.message });
  }
});

// 8.3. Cerrar turno / caja (Arqueo Z)
function resolveDeclaredBsToUsd(declaredBs, expectedBs, expectedBsUsd, rate) {
  const safeRate = rate > 0 ? rate : 1;
  if (expectedBs > 0) {
    if (Math.abs(declaredBs - expectedBs) < 0.01) return expectedBsUsd;
    return Math.max(0, expectedBsUsd + (declaredBs - expectedBs) / safeRate);
  }
  return Math.max(0, declaredBs / safeRate);
}

app.post('/api/cajas/cerrar', (req, res) => {
  try {
    const {
      caja_id,
      declarado_efectivo,
      declarado_efectivo_bs,
      declarado_efectivo_divisas,
      declarado_zelle,
      declarado_pagomovil,
      declarado_pagomovil_bs,
      declarado_punto,
      declarado_punto_bs,
      observaciones,
      usuario_cierre_id,
      usuario_cierre_nombre
    } = req.body;

    let caja = null;
    if (caja_id) {
      caja = db.prepare("SELECT * FROM cash_registers WHERE id = ? AND status = 'OPEN'").get(caja_id);
    }
    if (!caja) {
      caja = db.prepare("SELECT * FROM cash_registers WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1").get();
    }

    if (!caja) {
      return res.status(400).json({ detail: 'No hay ninguna caja abierta actualmente para cerrar' });
    }

    const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const tasa_bcv = cfg ? Number(cfg.exchange_rate) || 85.0 : 85.0;

    const metricas = calcularMetricasCaja(caja);

    const hasCashBreakdown = declarado_efectivo_bs !== undefined || declarado_efectivo_divisas !== undefined;
    const dec_ef_bs = hasCashBreakdown ? Math.max(0, Number(declarado_efectivo_bs) || 0) : 0;
    const dec_ef_div = hasCashBreakdown
      ? Math.max(0, Number(declarado_efectivo_divisas) || 0)
      : Math.max(0, Number(declarado_efectivo) || 0);
    const dec_ef_bs_usd = hasCashBreakdown
      ? resolveDeclaredBsToUsd(dec_ef_bs, metricas.esperado_efectivo_bs, metricas.esperado_efectivo_bs_usd, tasa_bcv)
      : 0;
    const dec_ef = hasCashBreakdown
      ? Number((dec_ef_div + dec_ef_bs_usd).toFixed(2))
      : Number(dec_ef_div.toFixed(2));

    const dec_zelle = Math.max(0, Number(declarado_zelle) || 0);

    const expectedPmBs = Number((metricas.ventas_pagomovil_bs + metricas.abonos_pagomovil_bs).toFixed(2));
    const expectedPmUsd = Number((metricas.ventas_pagomovil + metricas.abonos_pagomovil).toFixed(2));
    const hasPmBs = declarado_pagomovil_bs !== undefined;
    const dec_pm_bs = hasPmBs
      ? Math.max(0, Number(declarado_pagomovil_bs) || 0)
      : Number((Math.max(0, Number(declarado_pagomovil) || 0) * tasa_bcv).toFixed(2));
    const dec_pm = hasPmBs
      ? Number(resolveDeclaredBsToUsd(dec_pm_bs, expectedPmBs, expectedPmUsd, tasa_bcv).toFixed(2))
      : Number(Math.max(0, Number(declarado_pagomovil) || 0).toFixed(2));

    const expectedPuntoBs = Number((metricas.ventas_punto_bs + metricas.abonos_punto_bs).toFixed(2));
    const expectedPuntoUsd = Number((metricas.ventas_punto + metricas.abonos_punto).toFixed(2));
    const hasPuntoBs = declarado_punto_bs !== undefined;
    const dec_punto_bs = hasPuntoBs
      ? Math.max(0, Number(declarado_punto_bs) || 0)
      : Number((Math.max(0, Number(declarado_punto) || 0) * tasa_bcv).toFixed(2));
    const dec_punto = hasPuntoBs
      ? Number(resolveDeclaredBsToUsd(dec_punto_bs, expectedPuntoBs, expectedPuntoUsd, tasa_bcv).toFixed(2))
      : Number(Math.max(0, Number(declarado_punto) || 0).toFixed(2));

    const total_dec = Number((dec_ef + dec_zelle + dec_pm + dec_punto).toFixed(2));

    const dif_efectivo = Number((dec_ef - metricas.total_esperado_efectivo).toFixed(2));
    const dif_general = Number((total_dec - metricas.total_esperado_general).toFixed(2));

    const userCierreNombre = usuario_cierre_nombre || 'Administrador';

    db.prepare(`
      UPDATE cash_registers SET
        closed_at = CURRENT_TIMESTAMP,
        status = 'CLOSED',
        tasa_bcv_cierre = ?,
        ventas_efectivo = ?,
        ventas_zelle = ?,
        ventas_pagomovil = ?,
        ventas_punto = ?,
        ventas_credito = ?,
        total_ventas = ?,
        ventas_pagomovil_bs = ?,
        ventas_punto_bs = ?,
        ventas_efectivo_bs = ?,
        total_ventas_bs = ?,
        abonos_efectivo = ?,
        abonos_zelle = ?,
        abonos_pagomovil = ?,
        abonos_punto = ?,
        total_abonos = ?,
        abonos_pagomovil_bs = ?,
        abonos_punto_bs = ?,
        abonos_efectivo_bs = ?,
        total_abonos_bs = ?,
        total_esperado_efectivo = ?,
        total_esperado_general = ?,
        declarado_efectivo = ?,
        declarado_efectivo_bs = ?,
        declarado_efectivo_divisas = ?,
        declarado_zelle = ?,
        declarado_pagomovil = ?,
        declarado_pagomovil_bs = ?,
        declarado_punto = ?,
        declarado_punto_bs = ?,
        total_declarado = ?,
        diferencia_efectivo = ?,
        diferencia_general = ?,
        observaciones_cierre = ?,
        usuario_cierre_id = ?,
        usuario_cierre_nombre = ?,
        closing_balance_system = ?,
        closing_balance_actual = ?,
        difference = ?
      WHERE id = ?
    `).run(
      tasa_bcv,
      metricas.ventas_efectivo,
      metricas.ventas_zelle,
      metricas.ventas_pagomovil,
      metricas.ventas_punto,
      metricas.ventas_credito,
      metricas.total_ventas,
      metricas.ventas_pagomovil_bs,
      metricas.ventas_punto_bs,
      metricas.ventas_efectivo_bs,
      metricas.total_ventas_bs,
      metricas.abonos_efectivo,
      metricas.abonos_zelle,
      metricas.abonos_pagomovil,
      metricas.abonos_punto,
      metricas.total_abonos,
      metricas.abonos_pagomovil_bs,
      metricas.abonos_punto_bs,
      metricas.abonos_efectivo_bs,
      metricas.total_abonos_bs,
      metricas.total_esperado_efectivo,
      metricas.total_esperado_general,
      dec_ef,
      Number(dec_ef_bs.toFixed(2)),
      Number(dec_ef_div.toFixed(2)),
      dec_zelle,
      dec_pm,
      Number(dec_pm_bs.toFixed(2)),
      dec_punto,
      Number(dec_punto_bs.toFixed(2)),
      total_dec,
      dif_efectivo,
      dif_general,
      observaciones || '',
      usuario_cierre_id || 1,
      userCierreNombre,
      metricas.total_esperado_efectivo,
      dec_ef,
      dif_efectivo,
      caja.id
    );

    const cajaCerrada = db.prepare('SELECT * FROM cash_registers WHERE id = ?').get(caja.id);

    res.json({
      status: 'ok',
      caja: serializarCaja(cajaCerrada, true)
    });
  } catch (err) {
    res.status(500).json({ detail: err.message, error: err.message });
  }
});

// 8.4. Listar historial de cajas y turnos
app.get('/api/cajas', (req, res) => {
  try {
    const { nombre_caja, limit = 100, offset = 0 } = req.query;
    let query = `
      SELECT cr.*, e.name as employee_name
      FROM cash_registers cr
      LEFT JOIN employees e ON cr.employee_id = e.id
    `;
    const params = [];

    if (nombre_caja && nombre_caja.trim() !== '' && nombre_caja.trim().toUpperCase() !== 'TODAS') {
      query += ` WHERE cr.nombre_caja = ? `;
      params.push(nombre_caja.trim());
    }

    query += ` ORDER BY cr.id DESC LIMIT ? OFFSET ? `;
    params.push(Number(limit) || 100, Number(offset) || 0);

    const cajas = db.prepare(query).all(...params);
    res.json(cajas.map(c => serializarCaja(c, false)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.5. Detalle de caja con facturas y abonos (Comprobante / Ticket 80mm)
app.get('/api/cajas/:id', (req, res) => {
  try {
    const caja = db.prepare(`
      SELECT cr.*, e.name as employee_name
      FROM cash_registers cr
      LEFT JOIN employees e ON cr.employee_id = e.id
      WHERE cr.id = ?
    `).get(req.params.id);

    if (!caja) return res.status(404).json({ detail: 'Caja no encontrada' });
    res.json(serializarCaja(caja, true));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Adapters retrocompatibles para endpoints antiguos
app.get('/api/cash-register/current', (req, res) => {
  try {
    const current = db.prepare(`
      SELECT cr.*, e.name as employee_name
      FROM cash_registers cr
      LEFT JOIN employees e ON cr.employee_id = e.id
      WHERE cr.status = 'OPEN'
      ORDER BY cr.id DESC
      LIMIT 1
    `).get();

    if (!current) {
      return res.json({ isOpen: false });
    }

    const s = serializarCaja(current, true);
    res.json({
      isOpen: true,
      register: current,
      openingBalance: s.monto_apertura_usd,
      cashSales: s.ventas_efectivo,
      otherSales: [
        { payment_method: 'ZELLE', total: s.ventas_zelle },
        { payment_method: 'PAGO_MOVIL', total: s.ventas_pagomovil },
        { payment_method: 'CARD', total: s.ventas_punto },
        { payment_method: 'CREDIT', total: s.ventas_credito }
      ],
      movements: [],
      incomes: s.abonos_efectivo,
      expenses: 0,
      expectedCashInDrawer: s.total_esperado_efectivo
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cash-register/open', (req, res) => {
  // Redirigir a lógica nueva
  req.url = '/api/cajas/abrir';
  app._router.handle(req, res);
});

app.post('/api/cash-register/close', (req, res) => {
  req.url = '/api/cajas/cerrar';
  app._router.handle(req, res);
});

app.get('/api/cash-register/history', (req, res) => {
  try {
    const history = db.prepare(`
      SELECT cr.*, e.name as employee_name
      FROM cash_registers cr
      LEFT JOIN employees e ON cr.employee_id = e.id
      ORDER BY cr.id DESC
      LIMIT 30
    `).all();
    res.json(history.map(c => serializarCaja(c, false)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cash-register/movement', (req, res) => {
  try {
    const { cash_register_id, type, amount, reason, employee_id } = req.body;
    const result = db.prepare(`
      INSERT INTO cash_movements (cash_register_id, type, amount, reason, employee_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(cash_register_id || 1, type, Number(amount), reason || '', employee_id || 1);
    res.status(201).json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 9. TIENDA ONLINE Y GESTIÓN DE PEDIDOS
// ==========================================
app.get('/api/orders', (req, res) => {
  try {
    const orders = db.prepare(`
      SELECT * FROM online_orders
      ORDER BY id DESC
    `).all();

    for (const ord of orders) {
      ord.items = db.prepare(`
        SELECT oi.*, p.image_url, p.code as product_code
        FROM online_order_items oi
        JOIN products p ON oi.product_id = p.id
        WHERE oi.order_id = ?
      `).all(ord.id);
    }

    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create order from the public store (precios y tasas verificados estrictamente desde BD)
app.post('/api/orders', (req, res) => {
  const transaction = db.transaction(() => {
    const {
      customer_name, customer_phone, customer_email,
      delivery_type, delivery_address, payment_method,
      items, notes,
      payment_currency = 'BS', payment_reference = '',
      proof_image = ''
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('El pedido debe contener al menos un producto.');
    }
    if (!String(customer_name || '').trim() || !String(customer_phone || '').trim()) {
      throw new Error('Nombre y teléfono del cliente son obligatorios.');
    }

    const currentSettings = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const rate = Number(currentSettings?.exchange_rate) || 85.0;

    let subtotal = 0;
    const normalizedItems = [];

    for (const item of items) {
      const qty = Math.floor(Number(item?.quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Cantidad de producto inválida.');
      }

      const prodRow = db.prepare(`
        SELECT p.id, p.name, p.selling_price, p.has_iva, p.iva_percent,
               COALESCE((SELECT SUM(b.stock) FROM batches b WHERE b.product_id = p.id), 0) as total_stock
        FROM products p
        WHERE p.id = ?
      `).get(item.product_id);

      if (!prodRow || prodRow.total_stock < qty) {
        throw new Error(`Stock insuficiente para "${prodRow ? prodRow.name : 'Producto'}". Disponibles: ${prodRow ? prodRow.total_stock : 0}`);
      }

      const unitPrice = Number(prodRow.selling_price) || 0;
      const taxFactor = prodRow.has_iva === 1 ? (1 + ((Number(prodRow.iva_percent ?? 16)) / 100)) : 1;
      const itemSubtotal = Number((unitPrice * taxFactor * qty).toFixed(4));
      subtotal += itemSubtotal;

      normalizedItems.push({
        product_id: prodRow.id,
        product_name: prodRow.name,
        quantity: qty,
        unit_price: unitPrice,
        subtotal: itemSubtotal
      });
    }

    subtotal = Number(subtotal.toFixed(2));

    // Regla de Delivery verificada en servidor:
    // - Delivery GRATIS si la factura / subtotal es de $10+
    // - Delivery de $1.00 dólar si es menor a $10
    // - $0.00 si el cliente selecciona Retiro en Farmacia (PICKUP)
    let calculatedDeliveryFee = 0;
    if (delivery_type === 'DELIVERY') {
      calculatedDeliveryFee = subtotal >= 10.0 ? 0.00 : 1.00;
    }

    const total = Number((subtotal + calculatedDeliveryFee).toFixed(2));
    const totalBs = Number((total * rate).toFixed(2));

    const countOrders = db.prepare(`SELECT id FROM online_orders ORDER BY id DESC LIMIT 1`).get();
    const nextNum = (countOrders ? countOrders.id : 0) + 1;
    const orderNumber = `ORD-${String(nextNum).padStart(4, '0')}`;

    const orderRes = db.prepare(`
      INSERT INTO online_orders (
        order_number, customer_name, customer_phone, customer_email,
        delivery_type, delivery_address, payment_method, status,
        subtotal, delivery_fee, total, notes,
        payment_currency, payment_reference, proof_image, exchange_rate, total_bs
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderNumber, String(customer_name).trim(), String(customer_phone).trim(), String(customer_email || '').trim(),
      delivery_type || 'DELIVERY', String(delivery_address || '').trim(), payment_method || 'PAGO_MOVIL',
      subtotal, calculatedDeliveryFee, total, String(notes || '').trim(),
      payment_currency, String(payment_reference || '').trim(), proof_image || '', rate, totalBs
    );

    const orderId = orderRes.lastInsertRowid;

    for (const ni of normalizedItems) {
      db.prepare(`
        INSERT INTO online_order_items (order_id, product_id, product_name, quantity, unit_price, subtotal)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(orderId, ni.product_id, ni.product_name, ni.quantity, ni.unit_price, ni.subtotal);
    }

    return { orderId, orderNumber, total, totalBs };
  });

  try {
    const result = transaction.immediate();

    // Fetch full order for authenticated staff socket broadcast only
    const fullOrder = db.prepare('SELECT * FROM online_orders WHERE id = ?').get(result.orderId);
    fullOrder.items = db.prepare('SELECT * FROM online_order_items WHERE order_id = ?').all(result.orderId);

    // Notify authenticated staff panel ONLY
    io.to('staff').emit('new_online_order', fullOrder);

    res.status(201).json({
      success: true,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      total: result.total
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/orders/:id/status', (req, res) => {
  try {
    const { status } = req.body;
    db.prepare('UPDATE online_orders SET status = ? WHERE id = ?').run(status, req.params.id);
    io.to('staff').emit('order_status_updated', { orderId: req.params.id, status });
    res.json({ success: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Convert online order into finalized POS sale
app.post('/api/orders/:id/convert-to-sale', (req, res) => {
  const transaction = db.transaction(() => {
    const order = db.prepare('SELECT * FROM online_orders WHERE id = ?').get(req.params.id);
    if (!order) throw new Error('Pedido no encontrado');
    if (order.status === 'DELIVERED') throw new Error('Este pedido ya fue despachado y facturado');

    const orderItems = db.prepare('SELECT * FROM online_order_items WHERE order_id = ?').all(req.params.id);

    // 1. Identificar o validar la caja abierta donde ingresar el cobro
    let openCash = null;
    if (req.body.cash_register_id) {
      openCash = db.prepare("SELECT * FROM cash_registers WHERE id = ? AND status = 'OPEN'").get(req.body.cash_register_id);
    }
    if (!openCash && req.body.employee_id) {
      openCash = db.prepare("SELECT * FROM cash_registers WHERE employee_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1").get(req.body.employee_id);
    }
    if (!openCash) {
      openCash = db.prepare("SELECT * FROM cash_registers WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1").get();
    }

    if (!openCash) {
      throw new Error('No hay ninguna caja abierta en este momento. Por favor abra una caja en el Módulo de Ventas o Control de Caja para poder facturar y cuadrar el cobro.');
    }

    // 2. Identificar el empleado responsable que despacha / recibe
    let employeeId = req.body.employee_id || openCash.employee_id || 1;
    let employeeRow = db.prepare('SELECT id, name FROM employees WHERE id = ?').get(employeeId);
    let employeeName = req.body.employee_name || (employeeRow ? employeeRow.name : 'Administrador');

    // 3. Cliente: buscar por teléfono/nombre o crearlo automáticamente
    let customer = db.prepare('SELECT id FROM customers WHERE phone = ? OR name = ?').get(order.customer_phone, order.customer_name);
    let customerId = customer ? customer.id : null;
    if (!customerId && order.customer_name) {
      try {
        const newCust = db.prepare(`
          INSERT INTO customers (name, phone, address, email)
          VALUES (?, ?, ?, ?)
        `).run(order.customer_name, order.customer_phone || '', order.delivery_address || '', order.customer_email || '');
        customerId = newCust.lastInsertRowid;
      } catch(e) {
        customerId = 1;
      }
    }
    if (!customerId) customerId = 1;

    // 4. Mapeo de método de pago y tasa de cambio
    const cfg = db.prepare('SELECT exchange_rate FROM settings WHERE id = 1').get();
    const rate = Number(order.exchange_rate) || Number(cfg?.exchange_rate) || 85.0;
    const totalBs = Number(order.total_bs) || Number((order.total * rate).toFixed(2));

    const rawMethod = (order.payment_method || 'PAGO_MOVIL').toUpperCase();
    let cleanPaymentMethod = 'PAGO_MOVIL';
    if (rawMethod.includes('PAGO_MOVIL') || rawMethod.includes('PAGOMOVIL')) {
      cleanPaymentMethod = 'PAGO_MOVIL';
    } else if (rawMethod.includes('TRAN_BANCARIA') || rawMethod.includes('TRANSFER')) {
      cleanPaymentMethod = 'TRAN_BANCARIA';
    } else if (rawMethod.includes('ZELLE')) {
      cleanPaymentMethod = 'ZELLE_USD';
    } else if (rawMethod.includes('DIVISA')) {
      cleanPaymentMethod = 'DIVISAS';
    } else if (rawMethod.includes('EFECTIVO') || rawMethod.includes('CASH')) {
      cleanPaymentMethod = (order.payment_currency || 'USD') === 'USD' ? 'DIVISAS' : 'EFECTIVO';
    } else if (rawMethod.includes('BIOPAGO')) {
      cleanPaymentMethod = 'BIOPAGO';
    } else if (rawMethod.includes('T_CREDITO')) {
      cleanPaymentMethod = 'T_CREDITO';
    } else if (rawMethod.includes('CARD') || rawMethod.includes('PUNTO') || rawMethod.includes('DEBITO') || rawMethod.includes('TARJETA')) {
      cleanPaymentMethod = 'T_DEBITO';
    } else {
      cleanPaymentMethod = rawMethod;
    }

    // 5. Generar número de factura correlativo
    const invoiceNumber = generateNextInvoiceNumber();

    // 6. Insertar venta asociada a la caja abierta
    const saleRes = db.prepare(`
      INSERT INTO sales (
        invoice_number, customer_id, employee_id, cash_register_id,
        sale_type, payment_method, subtotal, discount, tax, total,
        amount_paid, change_given, is_credit, notes,
        exchange_rate, total_bs, change_currency, change_amount
      ) VALUES (?, ?, ?, ?, 'ONLINE_ORDER', ?, ?, 0, 0, ?, ?, 0, 0, ?, ?, ?, 'USD', 0)
    `).run(
      invoiceNumber, customerId, employeeId, openCash.id,
      cleanPaymentMethod, order.subtotal, order.total, order.total,
      `Facturación Pedido Web #${order.order_number} (${order.delivery_type === 'DELIVERY' ? 'Delivery' : 'Retiro'})`,
      rate, totalBs
    );

    const saleId = saleRes.lastInsertRowid;

    // 7. Insertar desglose de pago en sale_payments para cuadre multimoneda en caja
    const paymentCurrency = order.payment_currency || ((cleanPaymentMethod === 'ZELLE_USD' || cleanPaymentMethod === 'DIVISAS') ? 'USD' : 'BS');
    const paymentAmount = paymentCurrency === 'BS' ? totalBs : order.total;
    db.prepare(`
      INSERT INTO sale_payments (sale_id, payment_method, currency, amount, amount_usd, amount_bs, reference)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      saleId, cleanPaymentMethod, paymentCurrency,
      paymentAmount, order.total, totalBs,
      order.payment_reference || ''
    );

    // Si fue en efectivo, asentar movimiento en caja
    if (isCashDrawerMethod(cleanPaymentMethod)) {
      db.prepare(`
        INSERT INTO cash_movements (cash_register_id, type, amount, reason, employee_id)
        VALUES (?, 'INCOME', ?, ?, ?)
      `).run(openCash.id, order.total, `Cobro Pedido Online #${order.order_number}`, employeeId);
    }

    // 8. Rebajar inventario por FEFO (First Expired, First Out)
    for (const item of orderItems) {
      let qtyNeeded = item.quantity;
      const batches = db.prepare(`
        SELECT * FROM batches WHERE product_id = ? AND stock > 0 ORDER BY expiry_date ASC
      `).all(item.product_id);

      for (const batch of batches) {
        if (qtyNeeded <= 0) break;
        const take = Math.min(batch.stock, qtyNeeded);
        db.prepare(`UPDATE batches SET stock = stock - ? WHERE id = ?`).run(take, batch.id);

        db.prepare(`
          INSERT INTO sale_items (sale_id, product_id, batch_id, quantity, unit_price, unit_cost, subtotal)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, item.product_id, batch.id, take, item.unit_price, batch.cost_price, take * item.unit_price);

        db.prepare(`
          INSERT INTO stock_movements (product_id, batch_id, type, quantity, reason, reference_id, employee_id)
          VALUES (?, ?, 'SALE', ?, 'Facturación Pedido Web', ?, ?)
        `).run(item.product_id, batch.id, -take, invoiceNumber, employeeId);

        qtyNeeded -= take;
      }
    }

    // 9. Actualizar pedido online con estatus DELIVERED, cajero que recibió y caja
    db.prepare(`
      UPDATE online_orders 
      SET status = 'DELIVERED', 
          sale_id = ?, 
          processed_by_employee_id = ?, 
          processed_by_name = ?, 
          cash_register_id = ?,
          invoice_number = ?
      WHERE id = ?
    `).run(saleId, employeeId, employeeName, openCash.id, invoiceNumber, req.params.id);

    return {
      saleId,
      invoiceNumber,
      orderItems,
      employeeId,
      employeeName,
      cashRegisterId: openCash.id,
      cashRegisterName: openCash.nombre_caja,
      total: order.total,
      totalBs,
      exchangeRate: rate,
      paymentMethod: cleanPaymentMethod,
      paymentReference: order.payment_reference || '',
      customerName: order.customer_name,
      customerPhone: order.customer_phone,
      deliveryType: order.delivery_type,
      deliveryAddress: order.delivery_address || '',
      orderNumber: order.order_number
    };
  });

  try {
    const result = transaction.immediate();

    // Broadcast stock updates
    for (const it of result.orderItems) {
      broadcastStockUpdate(it.product_id);
    }
    io.to('staff').emit('order_status_updated', { 
      orderId: req.params.id, 
      status: 'DELIVERED', 
      invoiceNumber: result.invoiceNumber,
      employeeName: result.employeeName,
      cashRegisterName: result.cashRegisterName
    });
    io.to('staff').emit('sale_completed', { invoiceNumber: result.invoiceNumber, total: result.total });
    io.to('staff').emit('caja_movimiento', { cajaId: result.cashRegisterId, tipo: 'VENTA_ONLINE' });

    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 10. REPORTES Y ANALÍTICA COMPLETA
// ==========================================
app.get('/api/reports/dashboard', requireAnyPermission('reports', 'dashboard'), (req, res) => {
  try {
    const today = getVeDateStr();

    // Today sales (en horario Venezuela UTC-4)
    const todaySales = db.prepare(`
      SELECT 
        COALESCE(SUM(total), 0) as total,
        COUNT(*) as count
      FROM sales
      WHERE ${veDateSql('created_at')} = date(?)
    `).get(today);

    // Total products & low stock
    const productsStats = db.prepare(`
      SELECT 
        COUNT(p.id) as total_products,
        COUNT(CASE WHEN COALESCE((SELECT SUM(stock) FROM batches WHERE product_id = p.id), 0) <= p.min_stock THEN 1 ELSE NULL END) as low_stock_count
      FROM products p
    `).get();

    // Pending orders
    const pendingOrders = db.prepare(`
      SELECT COUNT(*) as count FROM online_orders WHERE status = 'PENDING'
    `).get().count;

    // Total customer debt
    const totalDebt = db.prepare(`
      SELECT COALESCE(SUM(current_debt), 0) as total FROM customers
    `).get().total;

    // Expiring in next 60 days
    const in60Days = getVeDateStr(new Date(Date.now() + 60 * 24 * 60 * 60 * 1000));
    const expiringCount = db.prepare(`
      SELECT COUNT(*) as count FROM batches WHERE stock > 0 AND expiry_date <= ?
    `).get(in60Days).count;

    res.json({
      todaySales: todaySales.total,
      todaySalesCount: todaySales.count,
      totalProducts: productsStats.total_products,
      lowStockCount: productsStats.low_stock_count,
      pendingOrders,
      totalDebt,
      expiringCount: expiringCount || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 10.0 PANEL DE CONTROL EJECUTIVO (INICIO)
// ==========================================
app.get('/api/dashboard/overview', requireAnyPermission('dashboard'), (req, res) => {
  try {
    const { daysInMonth, firstDayOfMonth, in90Days } = getVeMonthBounds();

    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
    const rate = Number(settings.exchange_rate) || 85.0;

    // 1. Core KPIs
    const productsCount = db.prepare(`SELECT COUNT(*) as count FROM products`).get().count;
    const inventoryUnits = db.prepare(`SELECT COALESCE(SUM(stock), 0) as total FROM batches`).get().total;

    const monthSales = db.prepare(`
      SELECT 
        COUNT(*) as count,
        COALESCE(SUM(total), 0) as total_usd,
        COALESCE(SUM(total_bs), 0) as total_bs
      FROM sales
      WHERE ${veDateSql('created_at')} >= date(?)
    `).get(firstDayOfMonth);

    const customersStats = db.prepare(`
      SELECT 
        COUNT(*) as total_customers,
        COALESCE(SUM(current_debt), 0) as total_debt,
        COUNT(CASE WHEN current_debt > 0 THEN 1 END) as debtors_count
      FROM customers
    `).get();

    const monthSalesUsd = monthSales.total_usd;
    const monthSalesBs = monthSales.total_bs > 0 ? monthSales.total_bs : (monthSalesUsd * rate);
    const avgTicket = monthSales.count > 0 ? (monthSalesUsd / monthSales.count) : 0;

    // 2. Cost & Profit (P&L) for current month
    const monthItems = db.prepare(`
      SELECT 
        COALESCE(SUM(si.quantity * CASE WHEN si.unit_cost > 0 THEN si.unit_cost ELSE p.cost_price END), 0) as total_cogs,
        COALESCE(SUM(CASE WHEN p.has_iva = 1 THEN (si.quantity * si.unit_price * 0.16) ELSE 0 END), 0) as total_tax
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      WHERE ${veDateSql('s.created_at')} >= date(?)
    `).get(firstDayOfMonth);

    const monthCogs = monthItems.total_cogs;
    const monthTax = monthItems.total_tax;
    const netRevenue = Math.max(0, monthSalesUsd - monthTax);
    const grossProfit = Math.max(0, netRevenue - monthCogs);
    const grossMarginPct = monthCogs > 0 ? Number(((grossProfit / monthCogs) * 100).toFixed(1)) : 0;
    const netMarginPct = monthSalesUsd > 0 ? Number(((grossProfit / monthSalesUsd) * 100).toFixed(1)) : 0;

    // 3. Cash Register Reconciliation
    const openRegister = db.prepare(`
      SELECT * FROM cash_registers 
      WHERE status = 'OPEN' 
      ORDER BY id DESC LIMIT 1
    `).get() || db.prepare(`
      SELECT * FROM cash_registers 
      ORDER BY id DESC LIMIT 1
    `).get();

    let cashReconciliation = {
      status: openRegister ? openRegister.status : 'CLOSED',
      openingBalance: openRegister ? openRegister.opening_balance : 0,
      cashSales: 0,
      incomes: 0,
      expenses: 0,
      expectedCashUsd: 0,
      expectedCashBs: 0
    };

    if (openRegister) {
      const movements = db.prepare(`
        SELECT 
          COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0) as incomes,
          COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0) as expenses
        FROM cash_movements WHERE cash_register_id = ?
      `).get(openRegister.id);

      const cashMethodPlaceholders = CASH_DRAWER_METHODS.map(() => '?').join(',');
      const cashSalesRow = db.prepare(`
        SELECT COALESCE(SUM(amount_usd), 0) as total_cash_sales
        FROM sale_payments sp
        JOIN sales s ON sp.sale_id = s.id
        WHERE UPPER(sp.payment_method) IN (${cashMethodPlaceholders})
          AND s.cash_register_id = ?
      `).get(...CASH_DRAWER_METHODS, openRegister.id);

      cashReconciliation.cashSales = cashSalesRow ? cashSalesRow.total_cash_sales : 0;
      cashReconciliation.incomes = movements.incomes;
      cashReconciliation.expenses = movements.expenses;
      cashReconciliation.expectedCashUsd = Math.max(0, openRegister.opening_balance + cashReconciliation.cashSales + movements.incomes - movements.expenses);
      cashReconciliation.expectedCashBs = cashReconciliation.expectedCashUsd * rate;
    }

    // 4. Daily timeline historical metrics (Days of current month in Venezuela UTC-4)
    const salesByDayRaw = db.prepare(`
      SELECT 
        ${veDaySql('created_at')} as day_num,
        COALESCE(SUM(total), 0) as sales_usd,
        COUNT(*) as trans_count
      FROM sales
      WHERE ${veDateSql('created_at')} >= date(?)
      GROUP BY ${veDaySql('created_at')}
    `).all(firstDayOfMonth);

    const salesByDayMap = {};
    salesByDayRaw.forEach(r => { salesByDayMap[r.day_num] = r.sales_usd; });

    const timelineDays = [];
    for (let d = 1; d <= daysInMonth; d++) {
      timelineDays.push({
        day: d,
        label: `Día ${d}`,
        sales: salesByDayMap[d] || 0,
        credit: d === 15 || d === 20 ? 120 : (d % 5 === 0 ? 60 : 0),
        clients: Math.min(customersStats.total_customers, Math.floor(d * 1.5) + 3),
        inventory: productsCount
      });
    }

    // 5. Critical Alerts
    const lowStockList = db.prepare(`
      SELECT 
        p.id, p.name, p.code, p.category, p.min_stock, p.image_url,
        COALESCE(SUM(b.stock), 0) as total_stock
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.id
      HAVING total_stock <= p.min_stock
      ORDER BY total_stock ASC
      LIMIT 6
    `).all();

    const expiringBatchesList = db.prepare(`
      SELECT 
        b.id, b.batch_number, b.expiry_date, b.stock,
        p.name as product_name, p.code as product_code
      FROM batches b
      JOIN products p ON b.product_id = p.id
      WHERE b.stock > 0 AND date(b.expiry_date) <= date(?)
      ORDER BY b.expiry_date ASC
      LIMIT 6
    `).all(in90Days);

    const pendingOrdersList = db.prepare(`
      SELECT id, order_number, customer_name, total, delivery_type, created_at
      FROM online_orders
      WHERE status = 'PENDING'
      ORDER BY id DESC
      LIMIT 5
    `).all();

    res.json({
      kpi: {
        inventoryCount: productsCount,
        inventoryUnits,
        monthSalesUsd,
        monthSalesBs,
        monthSalesCount: monthSales.count,
        pendingCreditsUsd: customersStats.total_debt,
        debtorsCount: customersStats.debtors_count,
        totalCustomers: customersStats.total_customers,
        avgTicket,
        rate
      },
      pnl: {
        grossRevenue: monthSalesUsd,
        cogs: monthCogs,
        tax: monthTax,
        netProfit: grossProfit,
        grossMarginPct,
        netMarginPct
      },
      cashReconciliation,
      timelineDays,
      alerts: {
        lowStockList,
        lowStockCount: lowStockList.length,
        expiringBatchesList,
        expiringCount: expiringBatchesList.length,
        pendingOrdersList,
        pendingOrdersCount: pendingOrdersList.length
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports/sales-detailed', requireAnyPermission('reports'), (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    let query = `
      SELECT s.*, c.name as customer_name, COALESCE(NULLIF(e.name, ''), s.employee_name_snapshot) as employee_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN employees e ON s.employee_id = e.id
    `;
    const params = [];

    if (startDate && endDate) {
      query += ` WHERE ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?) `;
      params.push(startDate, endDate);
    }
    query += ` ORDER BY s.id DESC LIMIT 200`;

    const sales = attachSalePayments(db.prepare(query).all(...params));

    // Payment methods summary
    const methods = db.prepare(`
      SELECT payment_method, COUNT(*) as count, SUM(total) as total
      FROM sales
      GROUP BY payment_method
    `).all();

    // Top selling products
    const topProducts = db.prepare(`
      SELECT p.name, SUM(si.quantity) as total_qty, SUM(si.subtotal) as total_revenue
      FROM sale_items si
      JOIN products p ON si.product_id = p.id
      GROUP BY p.id
      ORDER BY total_revenue DESC
      LIMIT 10
    `).all();

    res.json({ sales, methods, topProducts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/reports/inventory-valuation', requireAnyPermission('reports', 'inventory'), (req, res) => {
  try {
    const valuation = db.prepare(`
      SELECT 
        COUNT(DISTINCT p.id) as total_items,
        COALESCE(SUM(b.stock), 0) as total_units,
        COALESCE(SUM(b.stock * CASE WHEN b.cost_price >= 0 AND b.cost_price < 50000 THEN b.cost_price WHEN p.cost_price >= 0 AND p.cost_price < 50000 THEN p.cost_price ELSE 0 END), 0) as valuation_at_cost,
        COALESCE(SUM(b.stock * p.selling_price), 0) as valuation_at_retail
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
    `).get();

    valuation.projected_profit = valuation.valuation_at_retail - valuation.valuation_at_cost;
    valuation.margin_percentage = valuation.valuation_at_retail > 0 
      ? ((valuation.projected_profit / valuation.valuation_at_retail) * 100).toFixed(1) 
      : 0;

    res.json(valuation);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 10.1 REPORTE COMPLETO DE INVENTARIO Y EXISTENCIAS
// ==========================================
app.get('/api/reports/inventory', requireAnyPermission('reports', 'inventory'), (req, res) => {
  try {
    // 1. Tasa oficial BCV y rango de fechas (por defecto: Hoy en America/Caracas)
    const settings = db.prepare('SELECT exchange_rate FROM settings LIMIT 1').get() || { exchange_rate: 85.0 };
    const bcvRate = Number(settings.exchange_rate) || 85.0;

    const veToday = getVeDateStr();
    const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim());
    let startDate = isIsoDate(req.query.startDate) ? String(req.query.startDate).trim() : veToday;
    let endDate = isIsoDate(req.query.endDate) ? String(req.query.endDate).trim() : startDate;
    if (startDate > endDate) {
      const tmp = startDate;
      startDate = endDate;
      endDate = tmp;
    }

    const safeBatchCostExpr = `CASE WHEN b.cost_price >= 0 AND b.cost_price < 50000 THEN b.cost_price WHEN p.cost_price >= 0 AND p.cost_price < 50000 THEN p.cost_price ELSE 0 END`;
    const safeItemCostExpr = `CASE WHEN si.unit_cost > 0 AND si.unit_cost < 50000 THEN si.unit_cost WHEN p.cost_price > 0 AND p.cost_price < 50000 THEN p.cost_price ELSE 0 END`;
    const safeRateExpr = `CASE WHEN s.exchange_rate > 0 THEN s.exchange_rate ELSE ${Number(bcvRate)} END`;

    // 2. Conteo total de artículos
    const countRow = db.prepare('SELECT COUNT(*) as total FROM products').get();
    const totalProducts = countRow ? countRow.total : 0;

    // 3. Valoración general a costo y precio venta (con blindaje contra costos corruptos)
    const valuation = db.prepare(`
      SELECT 
        COUNT(DISTINCT p.id) as products_with_batches,
        COALESCE(SUM(b.stock), 0) as total_units,
        COALESCE(SUM(b.stock * (${safeBatchCostExpr})), 0) as total_cost_usd,
        COALESCE(SUM(b.stock * p.selling_price), 0) as total_retail_usd
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
    `).get();

    const totalUnits = Number(valuation.total_units) || 0;
    const totalCostUsd = Number((Number(valuation.total_cost_usd) || 0).toFixed(2));
    const totalRetailUsd = Number((Number(valuation.total_retail_usd) || 0).toFixed(2));
    const projectedProfitUsd = Number((totalRetailUsd - totalCostUsd).toFixed(2));
    const marginPct = totalRetailUsd > 0 ? ((projectedProfitUsd / totalRetailUsd) * 100).toFixed(1) : '0.0';

    // 4. Artículos con poco stock o agotados (total_stock <= min_stock)
    const lowStockItems = db.prepare(`
      SELECT 
        p.id, p.code, p.name, p.generic_name, p.category, p.presentation, p.laboratory,
        p.min_stock, p.cost_price, p.selling_price, p.warehouse_location,
        COALESCE(SUM(b.stock), 0) as total_stock,
        CASE 
          WHEN COALESCE(SUM(b.stock), 0) <= 0 THEN 'OUT'
          ELSE 'LOW'
        END as stock_status
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.id
      HAVING total_stock <= p.min_stock
      ORDER BY total_stock ASC, p.name ASC
    `).all();

    // 5. Ventas del período por artículo (excluyendo facturas anuladas, hora Venezuela)
    const salesByProductRaw = db.prepare(`
      SELECT 
        p.id, p.code, p.name, p.generic_name, p.category, p.presentation,
        p.selling_price, p.cost_price,
        COALESCE(SUM(si.quantity), 0) as units_sold,
        COUNT(DISTINCT s.id) as invoices_count,
        COALESCE(SUM(si.subtotal), 0) as revenue_usd,
        COALESCE(SUM(si.subtotal * (${safeRateExpr})), 0) as revenue_bs,
        COALESCE(SUM(si.quantity * (${safeItemCostExpr})), 0) as cost_usd,
        COALESCE((SELECT SUM(stock) FROM batches WHERE product_id = p.id), 0) as current_stock
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      WHERE COALESCE(s.status, 'PAID') != 'VOIDED'
        AND ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?)
      GROUP BY p.id
      HAVING units_sold > 0
      ORDER BY units_sold DESC, revenue_usd DESC
    `).all(startDate, endDate);

    const salesByProduct = salesByProductRaw.map((r) => {
      const revUsd = Number((Number(r.revenue_usd) || 0).toFixed(2));
      const revBs = Number((Number(r.revenue_bs) || 0).toFixed(2));
      const costUsd = Number((Number(r.cost_usd) || 0).toFixed(2));
      const profitUsd = Number((revUsd - costUsd).toFixed(2));
      const margin = revUsd > 0 ? Number(((profitUsd / revUsd) * 100).toFixed(1)) : 0;
      return {
        ...r,
        units_sold: Number(r.units_sold) || 0,
        invoices_count: Number(r.invoices_count) || 0,
        revenue_usd: revUsd,
        revenue_bs: revBs,
        cost_usd: costUsd,
        profit_usd: profitUsd,
        margin_pct: margin,
        current_stock: Number(r.current_stock) || 0
      };
    });

    // Top 25 más vendidos en el período
    const topSellers = salesByProduct.slice(0, 25).map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      generic_name: r.generic_name,
      category: r.category,
      presentation: r.presentation,
      selling_price: r.selling_price,
      cost_price: r.cost_price,
      total_units_sold: r.units_sold,
      total_revenue_usd: r.revenue_usd,
      total_revenue_bs: r.revenue_bs,
      current_stock: r.current_stock
    }));

    // 5B. Ventas del período por categoría
    const salesByCategoryRaw = db.prepare(`
      SELECT 
        COALESCE(NULLIF(TRIM(p.category), ''), 'Sin Categoría') as category,
        COUNT(DISTINCT p.id) as products_count,
        COALESCE(SUM(si.quantity), 0) as units_sold,
        COALESCE(SUM(si.subtotal), 0) as revenue_usd,
        COALESCE(SUM(si.subtotal * (${safeRateExpr})), 0) as revenue_bs,
        COALESCE(SUM(si.quantity * (${safeItemCostExpr})), 0) as cost_usd
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      WHERE COALESCE(s.status, 'PAID') != 'VOIDED'
        AND ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?)
      GROUP BY COALESCE(NULLIF(TRIM(p.category), ''), 'Sin Categoría')
      ORDER BY revenue_usd DESC, units_sold DESC
    `).all(startDate, endDate);

    const salesByCategory = salesByCategoryRaw.map((r) => {
      const revUsd = Number((Number(r.revenue_usd) || 0).toFixed(2));
      const revBs = Number((Number(r.revenue_bs) || 0).toFixed(2));
      const costUsd = Number((Number(r.cost_usd) || 0).toFixed(2));
      const profitUsd = Number((revUsd - costUsd).toFixed(2));
      const margin = revUsd > 0 ? Number(((profitUsd / revUsd) * 100).toFixed(1)) : 0;
      return {
        category: r.category,
        products_count: Number(r.products_count) || 0,
        units_sold: Number(r.units_sold) || 0,
        revenue_usd: revUsd,
        revenue_bs: revBs,
        cost_usd: costUsd,
        profit_usd: profitUsd,
        margin_pct: margin
      };
    });

    // 5C. Ventas del período por lote
    const salesByBatchRaw = db.prepare(`
      SELECT 
        si.batch_id,
        COALESCE(b.batch_number, 'SIN LOTE') as batch_number,
        COALESCE(b.expiry_date, '') as expiry_date,
        COALESCE(b.stock, 0) as remaining_stock,
        p.id as product_id,
        p.code as product_code,
        p.name as product_name,
        COALESCE(NULLIF(TRIM(p.category), ''), 'General') as category,
        COALESCE(SUM(si.quantity), 0) as units_sold,
        COALESCE(SUM(si.subtotal), 0) as revenue_usd,
        COALESCE(SUM(si.subtotal * (${safeRateExpr})), 0) as revenue_bs,
        COALESCE(SUM(si.quantity * (${safeItemCostExpr})), 0) as cost_usd
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      LEFT JOIN batches b ON si.batch_id = b.id
      WHERE COALESCE(s.status, 'PAID') != 'VOIDED'
        AND ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?)
      GROUP BY p.id, si.batch_id
      ORDER BY revenue_usd DESC, units_sold DESC
    `).all(startDate, endDate);

    const salesByBatch = salesByBatchRaw.map((r) => {
      const units = Number(r.units_sold) || 0;
      const revUsd = Number((Number(r.revenue_usd) || 0).toFixed(2));
      const revBs = Number((Number(r.revenue_bs) || 0).toFixed(2));
      const costUsd = Number((Number(r.cost_usd) || 0).toFixed(2));
      const profitUsd = Number((revUsd - costUsd).toFixed(2));
      const margin = revUsd > 0 ? Number(((profitUsd / revUsd) * 100).toFixed(1)) : 0;
      return {
        batch_id: r.batch_id,
        batch_number: r.batch_number,
        expiry_date: r.expiry_date,
        product_id: r.product_id,
        product_code: r.product_code,
        product_name: r.product_name,
        category: r.category,
        units_sold: units,
        revenue_usd: revUsd,
        revenue_bs: revBs,
        unit_cost_usd: units > 0 ? Number((costUsd / units).toFixed(2)) : 0,
        cost_usd: costUsd,
        profit_usd: profitUsd,
        margin_pct: margin,
        remaining_stock: Number(r.remaining_stock) || 0
      };
    });

    // Totales de ventas del período
    const periodInvoicesRow = db.prepare(`
      SELECT COUNT(*) as cnt
      FROM sales s
      WHERE COALESCE(s.status, 'PAID') != 'VOIDED'
        AND ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?)
    `).get(startDate, endDate);

    const periodUnitsSold = salesByProduct.reduce((acc, r) => acc + r.units_sold, 0);
    const periodRevenueUsd = Number(salesByProduct.reduce((acc, r) => acc + r.revenue_usd, 0).toFixed(2));
    const periodRevenueBs = Number(salesByProduct.reduce((acc, r) => acc + r.revenue_bs, 0).toFixed(2));
    const periodCostUsd = Number(salesByProduct.reduce((acc, r) => acc + r.cost_usd, 0).toFixed(2));
    const periodProfitUsd = Number((periodRevenueUsd - periodCostUsd).toFixed(2));
    const periodMarginPct = periodRevenueUsd > 0 ? ((periodProfitUsd / periodRevenueUsd) * 100).toFixed(1) : '0.0';

    // 6. Artículos que no se han vendido ("Huesos" / Cero rotación histórica real)
    const deadStock = db.prepare(`
      SELECT 
        p.id, p.code, p.name, p.generic_name, p.category, p.presentation, p.laboratory,
        p.cost_price, p.selling_price, p.warehouse_location, p.created_at,
        COALESCE(SUM(b.stock), 0) as current_stock,
        COALESCE(SUM(b.stock * (${safeBatchCostExpr})), 0) as locked_capital_usd
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      WHERE NOT EXISTS (
        SELECT 1
        FROM sale_items si
        JOIN sales s ON s.id = si.sale_id
        WHERE si.product_id = p.id
          AND COALESCE(s.status, 'PAID') != 'VOIDED'
      )
      GROUP BY p.id
      ORDER BY current_stock DESC, locked_capital_usd DESC, p.name ASC
      LIMIT 50
    `).all().map((r) => ({
      ...r,
      locked_capital_usd: Number((Number(r.locked_capital_usd) || 0).toFixed(2))
    }));

    // 7. Resumen de inventario por categoría (valoración actual)
    const categories = db.prepare(`
      SELECT 
        p.category,
        COUNT(DISTINCT p.id) as products_count,
        COALESCE(SUM(b.stock), 0) as units_count,
        COALESCE(SUM(b.stock * (${safeBatchCostExpr})), 0) as cost_usd,
        COALESCE(SUM(b.stock * p.selling_price), 0) as retail_usd
      FROM products p
      LEFT JOIN batches b ON p.id = b.product_id
      GROUP BY p.category
      ORDER BY cost_usd DESC
    `).all().map((r) => ({
      ...r,
      cost_usd: Number((Number(r.cost_usd) || 0).toFixed(2)),
      retail_usd: Number((Number(r.retail_usd) || 0).toFixed(2))
    }));

    // 8. Lotes próximos a vencer (< 60 días) o vencidos en horario Venezuela
    const todayStr = veToday;
    const in60Days = getVeDateStr(new Date(Date.now() + 60 * 24 * 60 * 60 * 1000));

    const expiringBatches = db.prepare(`
      SELECT 
        b.id, b.batch_number, b.expiry_date, b.stock,
        (${safeBatchCostExpr}) as cost_price,
        p.id as product_id, p.name as product_name, p.code as product_code, p.category,
        CASE 
          WHEN b.expiry_date < ? THEN 'EXPIRED'
          ELSE 'EXPIRING'
        END as status
      FROM batches b
      JOIN products p ON b.product_id = p.id
      WHERE b.stock > 0 AND b.expiry_date <= ?
      ORDER BY b.expiry_date ASC
      LIMIT 30
    `).all(todayStr, in60Days);

    res.json({
      date_range: { startDate, endDate },
      summary: {
        total_products: totalProducts,
        total_units: totalUnits,
        valuation_cost_usd: totalCostUsd,
        valuation_cost_bs: Number((totalCostUsd * bcvRate).toFixed(2)),
        valuation_retail_usd: totalRetailUsd,
        valuation_retail_bs: Number((totalRetailUsd * bcvRate).toFixed(2)),
        projected_profit_usd: projectedProfitUsd,
        projected_profit_bs: Number((projectedProfitUsd * bcvRate).toFixed(2)),
        margin_percentage: marginPct,
        low_stock_count: lowStockItems.length,
        out_of_stock_count: lowStockItems.filter(i => i.stock_status === 'OUT').length,
        dead_stock_count: deadStock.length,
        bcv_rate: bcvRate,
        period_invoices_count: Number(periodInvoicesRow?.cnt) || 0,
        period_products_sold_count: salesByProduct.length,
        period_units_sold: periodUnitsSold,
        period_revenue_usd: periodRevenueUsd,
        period_revenue_bs: periodRevenueBs,
        period_cost_usd: periodCostUsd,
        period_profit_usd: periodProfitUsd,
        period_margin_pct: periodMarginPct
      },
      low_stock_items: lowStockItems,
      top_sellers: topSellers,
      sales_by_product: salesByProduct,
      sales_by_category: salesByCategory,
      sales_by_batch: salesByBatch,
      dead_stock: deadStock,
      categories: categories,
      expiring_batches: expiringBatches
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 10.1 REPORTE FINANCIERO Y FISCAL (SENIAT)
// ==========================================
app.get('/api/reports/financial', requireAnyPermission('reports'), (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    let dateFilter = '';
    const params = [];

    if (startDate && endDate) {
      dateFilter = `WHERE ${veDateSql('s.created_at')} BETWEEN date(?) AND date(?)`;
      params.push(startDate, endDate);
    } else if (startDate) {
      dateFilter = `WHERE ${veDateSql('s.created_at')} >= date(?)`;
      params.push(startDate);
    } else if (endDate) {
      dateFilter = `WHERE ${veDateSql('s.created_at')} <= date(?)`;
      params.push(endDate);
    }

    // 1. Overall Sales and Invoices Totals
    const salesSummary = db.prepare(`
      SELECT 
        COUNT(*) as total_invoices,
        COALESCE(SUM(s.subtotal), 0) as gross_subtotal,
        COALESCE(SUM(s.discount), 0) as total_discounts,
        COALESCE(SUM(s.tax), 0) as total_tax,
        COALESCE(SUM(s.total), 0) as total_revenue_usd,
        COALESCE(SUM(s.total_bs), 0) as total_revenue_bs,
        COALESCE(AVG(s.exchange_rate), 85.0) as avg_rate
      FROM sales s
      ${dateFilter}
    `).get(...params);

    // 2. Cost of Goods Sold & Tax Classification from sale_items
    const itemsSummary = db.prepare(`
      SELECT 
        COALESCE(SUM(si.quantity), 0) as total_units_sold,
        COALESCE(SUM(si.quantity * CASE WHEN si.unit_cost > 0 THEN si.unit_cost ELSE p.cost_price END), 0) as total_cogs,
        COALESCE(SUM(CASE WHEN p.has_iva = 1 THEN (si.quantity * si.unit_price) ELSE 0 END), 0) as taxed_base_amount,
        COALESCE(SUM(CASE WHEN p.has_iva = 0 OR p.has_iva IS NULL THEN (si.quantity * si.unit_price) ELSE 0 END), 0) as exempt_amount
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      ${dateFilter}
    `).get(...params);

    const avgRate = Number(salesSummary.avg_rate) || 85.0;
    const totalRevenue = salesSummary.total_revenue_usd;
    const totalTax = salesSummary.total_tax > 0 ? salesSummary.total_tax : (itemsSummary.taxed_base_amount * 0.16);
    const netRevenue = Math.max(0, totalRevenue - totalTax);
    const totalCogs = itemsSummary.total_cogs;
    const grossProfit = Math.max(0, netRevenue - totalCogs);
    const profitMarginPercent = totalCogs > 0 ? ((grossProfit / totalCogs) * 100) : 0;

    // 3. Payment Methods Breakdown (Consolidado por código fiscal canónico, sin duplicados legacy)
    const rawPayments = db.prepare(`
      SELECT 
        sp.sale_id,
        sp.payment_method,
        sp.currency,
        COALESCE(sp.amount, 0) as amount,
        COALESCE(sp.amount_usd, 0) as amount_usd,
        COALESCE(sp.amount_bs, 0) as amount_bs
      FROM sale_payments sp
      JOIN sales s ON sp.sale_id = s.id
      ${dateFilter}
    `).all(...params);

    const groupedPaymentsMap = new Map();
    for (const rp of rawPayments) {
      const grp = getCanonicalPaymentGroup(rp.payment_method, rp.currency);
      if (!groupedPaymentsMap.has(grp.group_key)) {
        groupedPaymentsMap.set(grp.group_key, {
          group_key: grp.group_key,
          fiscal_code: grp.fiscal_code,
          payment_method: grp.payment_method,
          currency: grp.currency,
          saleIds: new Set(),
          total_native: 0,
          total_usd: 0,
          total_bs: 0
        });
      }
      const bucket = groupedPaymentsMap.get(grp.group_key);
      bucket.saleIds.add(rp.sale_id);
      bucket.total_native += Number(rp.amount) || 0;
      bucket.total_usd += Number(rp.amount_usd) || 0;
      bucket.total_bs += Number(rp.amount_bs) || 0;
    }

    const paymentsBreakdown = Array.from(groupedPaymentsMap.values())
      .map((b) => ({
        group_key: b.group_key,
        fiscal_code: b.fiscal_code,
        payment_method: b.payment_method,
        currency: b.currency,
        count: b.saleIds.size,
        total_native: b.total_native,
        total_usd: b.total_usd,
        total_bs: b.total_bs
      }))
      .sort((a, b) => b.total_usd - a.total_usd);

    // 4. Daily timeline for chronological trend charts (en hora Venezuela UTC-4)
    const dailyTimeline = db.prepare(`
      SELECT 
        ${veDateSql('s.created_at')} as sale_date,
        COUNT(s.id) as count,
        COALESCE(SUM(s.total), 0) as total_sales,
        COALESCE(SUM(s.tax), 0) as total_tax,
        COALESCE(SUM(s.total_bs), 0) as total_bs,
        COALESCE((
          SELECT SUM(si2.quantity * CASE WHEN si2.unit_cost > 0 THEN si2.unit_cost ELSE p2.cost_price END)
          FROM sale_items si2
          JOIN products p2 ON si2.product_id = p2.id
          WHERE si2.sale_id IN (SELECT id FROM sales WHERE ${veDateSql('created_at')} = ${veDateSql('s.created_at')})
        ), 0) as daily_cogs
      FROM sales s
      ${dateFilter}
      GROUP BY ${veDateSql('s.created_at')}
      ORDER BY ${veDateSql('s.created_at')} ASC
    `).all(...params);

    // 5. Top Profitable Products in period
    const topProfitableProducts = db.prepare(`
      SELECT 
        p.id,
        p.name,
        p.category,
        p.has_iva,
        SUM(si.quantity) as qty_sold,
        SUM(si.subtotal) as total_revenue,
        SUM(si.quantity * CASE WHEN si.unit_cost > 0 THEN si.unit_cost ELSE p.cost_price END) as total_cost,
        (SUM(si.subtotal) - SUM(si.quantity * CASE WHEN si.unit_cost > 0 THEN si.unit_cost ELSE p.cost_price END)) as net_profit
      FROM sale_items si
      JOIN sales s ON si.sale_id = s.id
      JOIN products p ON si.product_id = p.id
      ${dateFilter}
      GROUP BY p.id
      ORDER BY net_profit DESC
      LIMIT 15
    `).all(...params);

    // 6. All invoices in period for fiscal audit & payment drilldown
    const rawInvoices = db.prepare(`
      SELECT 
        s.id, s.invoice_number, s.created_at, s.payment_method,
        s.subtotal, s.discount, s.tax, s.total, s.total_bs, s.exchange_rate,
        s.status, s.fiscal_invoice_number, s.fiscal_serial, s.void_reason, s.credit_note_number, s.voided_at,
        c.name as customer_name, c.id_number as customer_id_number,
        COALESCE(NULLIF(e.name, ''), s.employee_name_snapshot) as employee_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN employees e ON s.employee_id = e.id
      ${dateFilter}
      ORDER BY s.id DESC
      LIMIT 5000
    `).all(...params);
    const invoices = attachSalePayments(rawInvoices);

    res.json({
      period: { startDate: startDate || '', endDate: endDate || '' },
      summary: {
        totalInvoices: salesSummary.total_invoices,
        totalUnitsSold: itemsSummary.total_units_sold,
        totalRevenueUsd: totalRevenue,
        totalRevenueBs: totalRevenue * avgRate,
        grossSubtotal: salesSummary.gross_subtotal,
        totalDiscounts: salesSummary.total_discounts,
        totalTaxUsd: totalTax,
        totalTaxBs: totalTax * avgRate,
        netRevenueUsd: netRevenue,
        netRevenueBs: netRevenue * avgRate,
        totalCogsUsd: totalCogs,
        totalCogsBs: totalCogs * avgRate,
        grossProfitUsd: grossProfit,
        grossProfitBs: grossProfit * avgRate,
        profitMarginPercent: Number(profitMarginPercent.toFixed(1)),
        exemptSalesUsd: itemsSummary.exempt_amount,
        exemptSalesBs: itemsSummary.exempt_amount * avgRate,
        taxedSalesBaseUsd: itemsSummary.taxed_base_amount,
        taxedSalesBaseBs: itemsSummary.taxed_base_amount * avgRate,
        avgRate
      },
      paymentsBreakdown,
      dailyTimeline: dailyTimeline.map(d => ({
        ...d,
        daily_profit: Math.max(0, (d.total_sales - d.total_tax) - d.daily_cogs)
      })),
      topProfitableProducts,
      invoices
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Dedicated Sales & Dispatch Report for Web Store & Delivery
app.get('/api/reports/online-sales', requireAnyPermission('reports', 'online_reports'), (req, res) => {
  try {
    const { startDate, endDate, status, deliveryType } = req.query;

    let whereClauses = [];
    let params = [];

    if (startDate && endDate) {
      whereClauses.push(`${veDateSql('o.created_at')} BETWEEN date(?) AND date(?)`);
      params.push(startDate, endDate);
    }

    if (status && status !== 'ALL') {
      whereClauses.push('o.status = ?');
      params.push(status);
    }

    if (deliveryType && deliveryType !== 'ALL') {
      whereClauses.push('o.delivery_type = ?');
      params.push(deliveryType);
    }

    const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // Fetch all matching orders
    const orders = db.prepare(`
      SELECT o.*
      FROM online_orders o
      ${whereStr}
      ORDER BY o.id DESC
    `).all(...params);

    // Fetch items for each order
    const getItems = db.prepare(`
      SELECT oi.*, p.category, p.prescription_required as requires_prescription
      FROM online_order_items oi
      LEFT JOIN products p ON oi.product_id = p.id
      WHERE oi.order_id = ?
    `);

    orders.forEach(order => {
      order.created_at = toUtcIso(order.created_at);
      order.items = getItems.all(order.id);
    });

    // Summary statistics
    const totals = db.prepare(`
      SELECT 
        COUNT(*) as total_orders,
        COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN total ELSE 0 END), 0) as total_revenue_usd,
        COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN total_bs ELSE 0 END), 0) as total_revenue_bs,
        COALESCE(SUM(CASE WHEN status = 'DELIVERED' AND delivery_type = 'DELIVERY' THEN 1 ELSE 0 END), 0) as delivered_count,
        COALESCE(SUM(CASE WHEN status = 'DELIVERED' AND delivery_type = 'PICKUP' THEN 1 ELSE 0 END), 0) as pickup_count,
        COALESCE(SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END), 0) as pending_count,
        COALESCE(SUM(CASE WHEN status = 'PREPARING' THEN 1 ELSE 0 END), 0) as preparing_count,
        COALESCE(SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END), 0) as cancelled_count
      FROM online_orders
    `).get();

    // Payment methods breakdown for delivered/completed orders
    const paymentMethods = db.prepare(`
      SELECT 
        payment_method, 
        COUNT(*) as count, 
        COALESCE(SUM(total), 0) as total_usd,
        COALESCE(SUM(total_bs), 0) as total_bs
      FROM online_orders
      WHERE status = 'DELIVERED'
      GROUP BY payment_method
    `).all();

    // Top medicines sold via Web/Delivery
    const topMedicines = db.prepare(`
      SELECT 
        oi.product_name,
        SUM(oi.quantity) as total_units_sold,
        SUM(oi.subtotal) as total_usd,
        COUNT(DISTINCT oi.order_id) as orders_count
      FROM online_order_items oi
      JOIN online_orders o ON oi.order_id = o.id
      WHERE o.status = 'DELIVERED'
      GROUP BY oi.product_id, oi.product_name
      ORDER BY total_units_sold DESC
      LIMIT 10
    `).all();

    res.json({
      orders,
      summary: totals,
      paymentMethods,
      topMedicines
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 12. ENDPOINTS DE SINCRONIZACIÓN CAJA LOCAL - NUBE (OFFLINE-FIRST)
// =========================================================================

// 1. Exportar snapshot completo de la nube (SOLO ADMIN, sin exponer PINes)
app.get('/api/sync/export-full', requireAdmin, (req, res) => {
  try {
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
    const categories = db.prepare('SELECT * FROM categories').all();
    const employees = db.prepare('SELECT id, name, id_number, phone, role, shift, active, username, permissions FROM employees').all();
    const customers = db.prepare('SELECT * FROM customers').all();
    const suppliers = db.prepare('SELECT * FROM suppliers').all();
    const warehouses = db.prepare('SELECT * FROM warehouses').all();
    const products = db.prepare('SELECT * FROM products').all();
    const batches = db.prepare('SELECT * FROM batches').all();

    res.json({
      timestamp: new Date().toISOString(),
      counts: {
        products: products.length,
        batches: batches.length,
        categories: categories.length,
        employees: employees.length
      },
      settings,
      categories,
      employees,
      customers,
      suppliers,
      warehouses,
      products,
      batches
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Recibir ventas hechas offline en la Caja Local e importarlas en la nube (SOLO ADMIN)
app.post('/api/sync/push-sales', requireAdmin, (req, res) => {
  try {
    const { sales } = req.body;
    if (!Array.isArray(sales) || sales.length === 0) {
      return res.json({ success: true, count: 0, message: 'No hay ventas para sincronizar' });
    }

    let importedCount = 0;
    const insertTx = db.transaction(() => {
      for (const sale of sales) {
        // Verificar si la venta ya existe por número de factura
        const existing = db.prepare('SELECT id FROM sales WHERE invoice_number = ?').get(sale.invoice_number);
        if (existing) continue;

        // Insertar venta en la nube
        const saleResult = db.prepare(`
          INSERT INTO sales (
            invoice_number, customer_id, employee_id, cash_register_id,
            sale_type, payment_method, subtotal, discount, tax, total,
            amount_paid, change_given, is_credit, notes, created_at, sync_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SYNCED')
        `).run(
          sale.invoice_number,
          sale.customer_id || null,
          sale.employee_id || null,
          sale.cash_register_id || null,
          sale.sale_type || 'DIRECT',
          sale.payment_method || 'CASH',
          sale.subtotal || 0,
          sale.discount || 0,
          sale.tax || 0,
          sale.total || 0,
          sale.amount_paid || sale.total || 0,
          sale.change_given || 0,
          sale.is_credit ? 1 : 0,
          sale.notes || 'Venta sincronizada desde Caja Local Offline',
          sale.created_at || new Date().toISOString()
        );

        const newSaleId = saleResult.lastInsertRowid;

        // Insertar items y descontar inventario
        if (Array.isArray(sale.items)) {
          for (const item of sale.items) {
            db.prepare(`
              INSERT INTO sale_items (sale_id, product_id, batch_id, quantity, unit_price, unit_cost, subtotal)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
              newSaleId,
              item.product_id,
              item.batch_id || null,
              item.quantity,
              item.unit_price,
              item.unit_cost || 0,
              item.subtotal
            );

            // Descontar del lote si existe
            if (item.batch_id) {
              db.prepare('UPDATE batches SET stock = MAX(0, stock - ?) WHERE id = ?').run(item.quantity, item.batch_id);
            } else if (item.product_id) {
              // Descontar del lote más próximo a vencer
              const batch = db.prepare('SELECT id, stock FROM batches WHERE product_id = ? AND stock > 0 ORDER BY expiry_date ASC LIMIT 1').get(item.product_id);
              if (batch) {
                db.prepare('UPDATE batches SET stock = MAX(0, stock - ?) WHERE id = ?').run(item.quantity, batch.id);
              }
            }
          }
        }
        importedCount++;
      }
    });

    insertTx();

    res.json({
      success: true,
      imported_count: importedCount,
      message: `${importedCount} ventas sincronizadas exitosamente en la nube`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Estado de sincronización del nodo actual
app.get('/api/sync/status', requireAdmin, (req, res) => {
  try {
    const isCloud = !!process.env.RAILWAY_ENVIRONMENT;
    let pendingCount = 0;
    try {
      const row = db.prepare("SELECT COUNT(*) as count FROM sales WHERE sync_status = 'PENDING'").get();
      pendingCount = row ? row.count : 0;
    } catch (e) {}

    res.json({
      node_type: isCloud ? 'CLOUD' : 'LOCAL_POS',
      is_cloud: isCloud,
      pending_sales_to_sync: pendingCount,
      cloud_url: 'https://expendiodemedicinaamandabv.com'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Serve production frontend assets if dist exists
if (fs.existsSync(distPath)) {
  // Caché inmutable de 1 año para assets versionados por Vite (JS, CSS, imágenes con hash)
  app.use('/assets', express.static(path.join(distPath, 'assets'), {
    maxAge: '1y',
    immutable: true
  }));

  // Caché de 1 hora para otros recursos estáticos (emblem, logos)
  app.use(express.static(distPath, {
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    }
  }));

  // SPA fallback: index.html siempre fresco para actualizaciones inmediatas
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
      return next();
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Pharmacy ERP & E-commerce server running on http://localhost:${PORT}`);
});
