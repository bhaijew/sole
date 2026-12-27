import { Router, Request, Response } from 'express';
import { getDatabase, now } from '../db';
import { printDailyClosingReport } from '../printers/thermal';

const router = Router();

function ensureDailyClosingsTable(db: any) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_closings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id INTEGER,
      business_date TEXT NOT NULL,
      shift_start TEXT,
      shift_end TEXT,
      closed_by TEXT,
      total_orders INTEGER DEFAULT 0,
      cancelled_orders INTEGER DEFAULT 0,
      cancelled_total REAL DEFAULT 0,
      cash_orders INTEGER DEFAULT 0,
      cash_total REAL DEFAULT 0,
      cod_orders INTEGER DEFAULT 0,
      cod_total REAL DEFAULT 0,
      online_orders INTEGER DEFAULT 0,
      online_total REAL DEFAULT 0,
      already_paid_orders INTEGER DEFAULT 0,
      already_paid_total REAL DEFAULT 0,
      dine_in_orders INTEGER DEFAULT 0,
      dine_in_total REAL DEFAULT 0,
      takeaway_orders INTEGER DEFAULT 0,
      takeaway_total REAL DEFAULT 0,
      delivery_orders INTEGER DEFAULT 0,
      delivery_total REAL DEFAULT 0,
      delivery_fees REAL DEFAULT 0,
      discounts REAL DEFAULT 0,
      net_total REAL DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

function classifyPayment(methodRaw?: string | null): 'cash' | 'cod' | 'online' | 'already_paid' {
  const m = String(methodRaw || 'cash').toLowerCase().trim();
  if (m.includes('already') || m === 'paid' || m.includes('advance')) return 'already_paid';
  if (m.includes('online') || m.includes('bank') || m.includes('card') || m.includes('easypaisa') || m.includes('jazzcash') || m.includes('raast') || m.includes('upi') || m.includes('transfer') || m.includes('digital')) return 'online';
  if (m.includes('unpaid') || m.includes('cod')) return 'cod';
  return 'cash';
}

function buildOfflineClosingSummary(db: any, opts: { shopId: number | null; mode: 'shift' | 'today' | 'date'; date?: string }) {
  ensureDailyClosingsTable(db);
  const { shopId, mode, date } = opts;

  let whereClause = 'WHERE 1=1';
  const params: any[] = [];
  if (shopId) {
    whereClause += ' AND (shop_id = ? OR shop_id IS NULL OR shop_id = 0)';
    params.push(shopId);
  }

  let shiftStart: string | null = null;
  let businessDate = new Date().toISOString().slice(0, 10);

  if (mode === 'date' && date) {
    businessDate = date;
    whereClause += " AND (date(created_at, 'localtime') = date(?) OR date(created_at) = date(?))";
    params.push(date, date);
  } else if (mode === 'today') {
    const shiftRange = getOperationalDateRange();
    businessDate = shiftRange.businessDate;
    shiftStart = shiftRange.startDate;
    whereClause += " AND (created_at >= ? OR date(created_at, 'localtime') = date('now', 'localtime'))";
    params.push(shiftRange.startDate);
  } else {
    // mode === 'shift' (Current Open Shift since last_closing_at or today 6 AM)
    const lastClosingRow = db.prepare("SELECT value FROM settings WHERE key = 'last_closing_at' LIMIT 1").get() as any;
    if (lastClosingRow?.value) {
      shiftStart = lastClosingRow.value;
      whereClause += ' AND created_at > ?';
      params.push(lastClosingRow.value);
    } else {
      const shiftRange = getOperationalDateRange();
      businessDate = shiftRange.businessDate;
      shiftStart = shiftRange.startDate;
      whereClause += " AND (created_at >= ? OR date(created_at, 'localtime') = date('now', 'localtime'))";
      params.push(shiftRange.startDate);
    }
  }

  const rawOrders = db.prepare(`SELECT * FROM orders ${whereClause} ORDER BY created_at DESC`).all(...params) as any[];

  let totalOrders = 0;
  let cancelledOrders = 0;
  let cancelledTotal = 0;
  let cashOrders = 0;
  let cashTotal = 0;
  let codOrders = 0;
  let codTotal = 0;
  let onlineOrders = 0;
  let onlineTotal = 0;
  let alreadyPaidOrders = 0;
  let alreadyPaidTotal = 0;
  let dineInOrders = 0;
  let dineInTotal = 0;
  let takeawayOrders = 0;
  let takeawayTotal = 0;
  let deliveryOrders = 0;
  let deliveryTotal = 0;
  let deliveryFees = 0;
  let discounts = 0;
  let netTotal = 0;

  const activeOrderIds: number[] = [];

  for (const o of rawOrders) {
    const amt = Number(o.total) || 0;
    const status = String(o.status || '').toLowerCase();
    if (status === 'cancelled') {
      cancelledOrders++;
      cancelledTotal += amt;
      continue;
    }

    totalOrders++;
    netTotal += amt;
    activeOrderIds.push(o.id);
    deliveryFees += Number(o.delivery_fee || o.delivery_charge || 0);
    discounts += Number(o.discount_amount || 0);

    const payKind = classifyPayment(o.payment_method);
    if (payKind === 'online') {
      onlineOrders++;
      onlineTotal += amt;
    } else if (payKind === 'already_paid') {
      alreadyPaidOrders++;
      alreadyPaidTotal += amt;
    } else if (payKind === 'cod') {
      codOrders++;
      codTotal += amt;
    } else {
      cashOrders++;
      cashTotal += amt;
    }

    const oType = String(o.type || 'takeaway').toLowerCase();
    if (oType === 'dine_in') {
      dineInOrders++;
      dineInTotal += amt;
    } else if (oType === 'delivery') {
      deliveryOrders++;
      deliveryTotal += amt;
    } else {
      takeawayOrders++;
      takeawayTotal += amt;
    }
  }

  // Top selling items for this shift/period (offline SQLite)
  let topItems: any[] = [];
  if (activeOrderIds.length > 0) {
    const placeholders = activeOrderIds.map(() => '?').join(',');
    topItems = db.prepare(`
      SELECT product_name, SUM(quantity) as qty, SUM(total) as revenue
      FROM order_items
      WHERE order_id IN (${placeholders})
      GROUP BY lower(product_name)
      ORDER BY qty DESC, revenue DESC
      LIMIT 15
    `).all(...activeOrderIds);
  }

  const businessNameRow = db.prepare(
    "SELECT value FROM settings WHERE key IN ('business_name', 'cloud_shop_name', 'shop_name') AND value != '' LIMIT 1"
  ).get() as any;

  const lastClosingRow = db.prepare("SELECT value FROM settings WHERE key = 'last_closing_at' LIMIT 1").get() as any;

  const historyQuery = shopId
    ? 'SELECT * FROM daily_closings WHERE shop_id = ? OR shop_id IS NULL ORDER BY id DESC LIMIT 30'
    : 'SELECT * FROM daily_closings ORDER BY id DESC LIMIT 30';
  const closings = shopId ? db.prepare(historyQuery).all(shopId) : db.prepare(historyQuery).all();

  return {
    businessName: businessNameRow?.value || 'Sole What POS',
    businessDate,
    mode,
    shiftStart,
    lastClosingAt: lastClosingRow?.value || null,
    totalOrders,
    cancelledOrders,
    cancelledTotal,
    cashOrders,
    cashTotal,
    codOrders,
    codTotal,
    totalCashHand: cashTotal + codTotal,
    onlineOrders,
    onlineTotal,
    alreadyPaidOrders,
    alreadyPaidTotal,
    totalDigital: onlineTotal + alreadyPaidTotal,
    dineInOrders,
    dineInTotal,
    takeawayOrders,
    takeawayTotal,
    deliveryOrders,
    deliveryTotal,
    deliveryFees,
    discounts,
    netTotal,
    topItems,
    orders: rawOrders.slice(0, 150).map((o) => ({
      id: o.id,
      order_number: o.order_number,
      type: o.type,
      payment_method: o.payment_method || 'cash',
      payment_group: classifyPayment(o.payment_method),
      status: o.status,
      total: Number(o.total) || 0,
      delivery_fee: Number(o.delivery_fee || o.delivery_charge || 0),
      customer_name: o.customer_name || '',
      customer_phone: o.customer_phone || '',
      created_at: o.created_at,
    })),
    closings,
  };
}

function getActiveShopId(db: any, reqQueryShopId?: any): number | null {
  const shop = reqQueryShopId || (db.prepare("SELECT value FROM settings WHERE key = 'cloud_shop_id'").get() as any)?.value;
  return shop ? parseInt(shop, 10) : null;
}

/**
 * Calculates operational business shift range (05:00 AM to 04:59:59 AM next day)
 * Prevents midnight orders (12:00 AM - 04:00 AM) from getting severed or zeroing sales stats.
 */
function getOperationalDateRange(requestedDate?: string): { startDate: string; endDate: string; businessDate: string } {
  const now = new Date();
  let targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (!requestedDate) {
    if (now.getHours() < 5) {
      targetDate.setDate(targetDate.getDate() - 1);
    }
  } else {
    const parts = requestedDate.split('-').map(Number);
    if (parts.length === 3) {
      targetDate = new Date(parts[0], parts[1] - 1, parts[2]);
    }
  }

  const y = targetDate.getFullYear();
  const m = String(targetDate.getMonth() + 1).padStart(2, '0');
  const d = String(targetDate.getDate()).padStart(2, '0');
  const businessDate = `${y}-${m}-${d}`;

  const startD = new Date(targetDate);
  startD.setHours(5, 0, 0, 0);

  const endD = new Date(targetDate);
  endD.setDate(endD.getDate() + 1);
  endD.setHours(4, 59, 59, 999);

  const formatSqlite = (dt: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  };

  return {
    startDate: formatSqlite(startD),
    endDate: formatSqlite(endD),
    businessDate,
  };
}

router.get('/daily-stats', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const shiftRange = getOperationalDateRange(req.query.date as string);
    const shopId = getActiveShopId(db, req.query.shop_id);

    let salesQuery = `
      SELECT COALESCE(SUM(b.paid_amount), 0) as sales
      FROM bills b
      JOIN orders o ON b.order_id = o.id
      WHERE (b.created_at >= ? AND b.created_at <= ?)
    `;
    const salesParams: any[] = [shiftRange.startDate, shiftRange.endDate];
    if (shopId) {
      salesQuery += ' AND o.shop_id = ?';
      salesParams.push(shopId);
    }
    const salesToday = db.prepare(salesQuery).get(...salesParams) as { sales: number };

    let runningQuery = `SELECT COUNT(*) as count FROM orders WHERE status IN ('pending', 'preparing')`;
    const runningParams: any[] = [];
    if (shopId) {
      runningQuery += ' AND shop_id = ?';
      runningParams.push(shopId);
    }
    const runningOrders = db.prepare(runningQuery).get(...runningParams) as { count: number };

    let pendingQuery = `SELECT COUNT(*) as count FROM orders WHERE status = 'pending'`;
    const pendingParams: any[] = [];
    if (shopId) {
      pendingQuery += ' AND shop_id = ?';
      pendingParams.push(shopId);
    }
    const pendingOrders = db.prepare(pendingQuery).get(...pendingParams) as { count: number };

    const tablesOccupied = db.prepare(`
      SELECT COUNT(*) as count FROM tables WHERE status = 'occupied'
    `).get() as { count: number };

    res.json({
      sales: salesToday.sales,
      runningOrders: runningOrders.count,
      pendingOrders: pendingOrders.count,
      tablesOccupied: tablesOccupied.count,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/summary', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const date = req.query.date as string || new Date().toISOString().slice(0, 10);
    const shopId = getActiveShopId(db, req.query.shop_id);

    let ordersTodayQuery = `
      SELECT COUNT(*) as count, COALESCE(SUM(total), 0) as total
      FROM orders WHERE date(created_at) = date(?)
    `;
    const ordersParams: any[] = [date];
    if (shopId) {
      ordersTodayQuery += ' AND shop_id = ?';
      ordersParams.push(shopId);
    }
    const ordersToday = db.prepare(ordersTodayQuery).get(...ordersParams) as { count: number; total: number };

    let billsTodayQuery = `
      SELECT COUNT(*) as count, COALESCE(SUM(b.total), 0) as total, COALESCE(SUM(b.paid_amount), 0) as collected
      FROM bills b
      JOIN orders o ON b.order_id = o.id
      WHERE date(b.created_at) = date(?)
    `;
    const billsParams: any[] = [date];
    if (shopId) {
      billsTodayQuery += ' AND o.shop_id = ?';
      billsParams.push(shopId);
    }
    const billsToday = db.prepare(billsTodayQuery).get(...billsParams) as { count: number; total: number; collected: number };

    const customersToday = db.prepare(`
      SELECT COUNT(*) as count FROM customers WHERE date(created_at) = date(?)
    `).get(date) as { count: number };

    let ordersByStatusQuery = `
      SELECT status, COUNT(*) as count FROM orders WHERE date(created_at) = date(?)
    `;
    const obsParams: any[] = [date];
    if (shopId) {
      ordersByStatusQuery += ' AND shop_id = ?';
      obsParams.push(shopId);
    }
    ordersByStatusQuery += ' GROUP BY status';
    const ordersByStatus = db.prepare(ordersByStatusQuery).all(...obsParams);

    let topPaymentMethodsQuery = `
      SELECT b.payment_details, COUNT(*) as count, SUM(b.paid_amount) as total
      FROM bills b
      JOIN orders o ON b.order_id = o.id
      WHERE b.payment_status = 'paid' AND date(b.paid_at) = date(?)
    `;
    const tpmParams: any[] = [date];
    if (shopId) {
      topPaymentMethodsQuery += ' AND o.shop_id = ?';
      tpmParams.push(shopId);
    }
    topPaymentMethodsQuery += ` GROUP BY json_extract(b.payment_details, '$.method')`;
    const topPaymentMethods = db.prepare(topPaymentMethodsQuery).all(...tpmParams);

    res.json({
      summary: {
        date,
        orders: { count: ordersToday.count, total: ordersToday.total },
        bills: { count: billsToday.count, total: billsToday.total, collected: billsToday.collected },
        customers: { new: customersToday.count },
        ordersByStatus,
        topPaymentMethods,
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/sales', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const startDate = req.query.start_date as string || new Date().toISOString().slice(0, 10);
    const endDate = req.query.end_date as string || new Date().toISOString().slice(0, 10);
    const shopId = getActiveShopId(db, req.query.shop_id);

    let dailySalesQuery = `
      SELECT date(created_at) as date, COUNT(*) as orders, SUM(total) as sales
      FROM orders
      WHERE date(created_at) BETWEEN date(?) AND date(?)
    `;
    const dsParams: any[] = [startDate, endDate];
    if (shopId) {
      dailySalesQuery += ' AND shop_id = ?';
      dsParams.push(shopId);
    }
    dailySalesQuery += ' GROUP BY date(created_at) ORDER BY date';
    const dailySales = db.prepare(dailySalesQuery).all(...dsParams);

    let byPaymentMethodQuery = `
      SELECT json_extract(b.payment_details, '$.method') as method,
        COUNT(*) as count, SUM(b.paid_amount) as total
      FROM bills b
      JOIN orders o ON b.order_id = o.id
      WHERE b.payment_status = 'paid'
        AND date(b.paid_at) BETWEEN date(?) AND date(?)
    `;
    const bpmParams: any[] = [startDate, endDate];
    if (shopId) {
      byPaymentMethodQuery += ' AND o.shop_id = ?';
      bpmParams.push(shopId);
    }
    byPaymentMethodQuery += ` GROUP BY json_extract(b.payment_details, '$.method')`;
    const byPaymentMethod = db.prepare(byPaymentMethodQuery).all(...bpmParams);

    let byOrderTypeQuery = `
      SELECT type, COUNT(*) as count, SUM(total) as total
      FROM orders
      WHERE date(created_at) BETWEEN date(?) AND date(?)
    `;
    const botParams: any[] = [startDate, endDate];
    if (shopId) {
      byOrderTypeQuery += ' AND shop_id = ?';
      botParams.push(shopId);
    }
    byOrderTypeQuery += ' GROUP BY type';
    const byOrderType = db.prepare(byOrderTypeQuery).all(...botParams);

    res.json({
      sales: {
        startDate,
        endDate,
        dailySales,
        byPaymentMethod,
        byOrderType,
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/topProducts', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const startDate = req.query.start_date as string || new Date().toISOString().slice(0, 10);
    const endDate = req.query.end_date as string || new Date().toISOString().slice(0, 10);
    const limit = parseInt(req.query.limit as string) || 10;
    const shopId = getActiveShopId(db, req.query.shop_id);

    let topProductsQuery = `
      SELECT oi.product_id, oi.product_name,
        SUM(oi.quantity) as total_quantity,
        SUM(oi.subtotal) as total_revenue,
        COUNT(DISTINCT oi.order_id) as order_count
      FROM order_items oi
      JOIN orders o ON oi.order_id = o.id
      WHERE date(o.created_at) BETWEEN date(?) AND date(?)
    `;
    const tpParams: any[] = [startDate, endDate];
    if (shopId) {
      topProductsQuery += ' AND o.shop_id = ?';
      tpParams.push(shopId);
    }
    topProductsQuery += `
      GROUP BY oi.product_id
      ORDER BY total_quantity DESC
      LIMIT ?
    `;
    tpParams.push(limit);

    const topProducts = db.prepare(topProductsQuery).all(...tpParams);

    res.json({ topProducts });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/recentOrders', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const limit = parseInt(req.query.limit as string) || 20;
    const shopId = getActiveShopId(db, req.query.shop_id);

    let recentOrdersQuery = `
      SELECT o.*, t.name as table_name, COALESCE(NULLIF(o.customer_name, ''), c.name) as customer_name
      FROM orders o
      LEFT JOIN tables t ON o.table_id = t.id
      LEFT JOIN customers c ON o.customer_id = c.id
      WHERE 1=1
    `;
    const roParams: any[] = [];
    if (shopId) {
      recentOrdersQuery += ' AND o.shop_id = ?';
      roParams.push(shopId);
    }
    recentOrdersQuery += ' ORDER BY o.created_at DESC LIMIT ?';
    roParams.push(limit);

    const recentOrders = db.prepare(recentOrdersQuery).all(...roParams);

    const ordersWithItems = recentOrders.map((order: any) => {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
      return { ...order, items };
    });

    res.json({ recentOrders: ordersWithItems });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/tables', (req: Request, res: Response) => {
  try {
    const db = getDatabase();

    const tableStats = db.prepare(`
      SELECT t.*,
        COUNT(DISTINCT o.id) as total_orders,
        COALESCE(SUM(o.total), 0) as total_revenue,
        MAX(o.created_at) as last_order_at
      FROM tables t
      LEFT JOIN orders o ON t.id = o.table_id
      WHERE date(o.created_at) = date('now') OR o.id IS NULL
      GROUP BY t.id
    `).all();

    const tableUtilization = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) as occupied,
        SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) as available,
        SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) as reserved,
        SUM(CASE WHEN status = 'cleaning' THEN 1 ELSE 0 END) as cleaning,
        COUNT(*) as total
      FROM tables
    `).get();

    res.json({
      tableStats,
      tableUtilization
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ── OFFLINE DAILY CLOSING & CASH/ONLINE REPORTS ─────────────────────────────

router.get('/daily-closing', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const shopId = getActiveShopId(db, req.query.shop_id);
    const rawMode = String(req.query.mode || 'shift').toLowerCase();
    const mode: 'shift' | 'today' | 'date' =
      rawMode === 'today' ? 'today' : rawMode === 'date' ? 'date' : 'shift';
    const date = req.query.date ? String(req.query.date) : undefined;

    const report = buildOfflineClosingSummary(db, { shopId, mode, date });
    res.json({ success: true, report });
  } catch (error: any) {
    console.error('[Reports] daily-closing error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/daily-closing/close', async (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    ensureDailyClosingsTable(db);
    const shopId = getActiveShopId(db, req.body?.shop_id);
    const closedBy = String(req.body?.closedBy || 'Cashier').trim();
    const notes = String(req.body?.notes || '').trim();
    const shouldPrint = req.body?.printSlip !== false;

    const summary = buildOfflineClosingSummary(db, { shopId, mode: 'shift' });
    const closedAt = now();

    const insertRes = db.prepare(`
      INSERT INTO daily_closings (
        shop_id, business_date, shift_start, shift_end, closed_by,
        total_orders, cancelled_orders, cancelled_total,
        cash_orders, cash_total, cod_orders, cod_total,
        online_orders, online_total, already_paid_orders, already_paid_total,
        dine_in_orders, dine_in_total, takeaway_orders, takeaway_total,
        delivery_orders, delivery_total, delivery_fees, discounts, net_total,
        notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      shopId,
      summary.businessDate,
      summary.shiftStart || closedAt,
      closedAt,
      closedBy,
      summary.totalOrders,
      summary.cancelledOrders,
      summary.cancelledTotal,
      summary.cashOrders,
      summary.cashTotal,
      summary.codOrders,
      summary.codTotal,
      summary.onlineOrders,
      summary.onlineTotal,
      summary.alreadyPaidOrders,
      summary.alreadyPaidTotal,
      summary.dineInOrders,
      summary.dineInTotal,
      summary.takeawayOrders,
      summary.takeawayTotal,
      summary.deliveryOrders,
      summary.deliveryTotal,
      summary.deliveryFees,
      summary.discounts,
      summary.netTotal,
      notes || null,
      closedAt
    );

    // Advance shift start marker so next shift starts fresh at Rs 0 (works 100% offline)
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('last_closing_at', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(closedAt, closedAt);

    let printed = false;
    if (shouldPrint) {
      printed = await printDailyClosingReport(
        { ...summary, id: insertRes.lastInsertRowid, isFinalClosing: true, closedBy, notes },
        { name: summary.businessName }
      );
    }

    const closingRecord = db.prepare('SELECT * FROM daily_closings WHERE id = ?').get(insertRes.lastInsertRowid);
    res.json({
      success: true,
      closing: closingRecord,
      printed,
      message: printed
        ? 'Daily closing saved & slip printed!'
        : 'Daily closing saved offline!',
    });
  } catch (error: any) {
    console.error('[Reports] daily-closing/close error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/daily-closing/print', async (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    ensureDailyClosingsTable(db);
    const shopId = getActiveShopId(db, req.body?.shop_id);
    const closingId = req.body?.closingId;

    let reportData: any = null;
    if (closingId) {
      const row = db.prepare('SELECT * FROM daily_closings WHERE id = ?').get(closingId) as any;
      if (!row) return res.status(404).json({ success: false, error: 'Closing record not found' });
      const bizRow = db.prepare("SELECT value FROM settings WHERE key IN ('business_name', 'cloud_shop_name', 'shop_name') AND value != '' LIMIT 1").get() as any;
      reportData = {
        id: row.id,
        isFinalClosing: true,
        businessName: bizRow?.value || 'Sole What POS',
        businessDate: row.business_date,
        shiftStart: row.shift_start,
        closedBy: row.closed_by,
        totalOrders: row.total_orders,
        cancelledOrders: row.cancelled_orders,
        cancelledTotal: row.cancelled_total,
        cashOrders: row.cash_orders,
        cashTotal: row.cash_total,
        codOrders: row.cod_orders,
        codTotal: row.cod_total,
        totalCashHand: (Number(row.cash_total) || 0) + (Number(row.cod_total) || 0),
        onlineOrders: row.online_orders,
        onlineTotal: row.online_total,
        alreadyPaidOrders: row.already_paid_orders,
        alreadyPaidTotal: row.already_paid_total,
        totalDigital: (Number(row.online_total) || 0) + (Number(row.already_paid_total) || 0),
        dineInOrders: row.dine_in_orders,
        dineInTotal: row.dine_in_total,
        takeawayOrders: row.takeaway_orders,
        takeawayTotal: row.takeaway_total,
        deliveryOrders: row.delivery_orders,
        deliveryTotal: row.delivery_total,
        deliveryFees: row.delivery_fees,
        discounts: row.discounts,
        netTotal: row.net_total,
        notes: row.notes,
      };
    } else {
      const rawMode = String(req.body?.mode || 'shift').toLowerCase();
      const mode: 'shift' | 'today' | 'date' =
        rawMode === 'today' ? 'today' : rawMode === 'date' ? 'date' : 'shift';
      const date = req.body?.date ? String(req.body.date) : undefined;
      reportData = buildOfflineClosingSummary(db, { shopId, mode, date });
    }

    const ok = await printDailyClosingReport(reportData, { name: reportData.businessName });
    if (ok) {
      res.json({ success: true, message: 'Closing report slip sent to printer!' });
    } else {
      res.status(502).json({ success: false, error: 'Print failed — check Counter Printer in Settings.' });
    }
  } catch (error: any) {
    console.error('[Reports] daily-closing/print error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

export const reportRoutes = router;
