import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, now, getJwtSecret } from '../db';

const router = Router();
// Dynamic JWT Secret stored securely in SQLite settings
const getSecret = () => getJwtSecret();
const JWT_EXPIRES_IN = '24h';

/**
 * Build a synthetic "tenant" object from local settings.
 * FloDesktop is single-tenant — there is always exactly one "business".
 * The frontend expects this shape to determine routing (chef → KDS, others → POS).
 */
function buildLocalTenant(db: ReturnType<typeof getDatabase>, userRole: string) {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const s: Record<string, string> = Object.fromEntries(rows.map(r => [r.key, r.value]));

  return {
    id: 1,
    shop_id: s.cloud_shop_id ? Number(s.cloud_shop_id) : null,
    business_name:  s.business_name  || s.cloud_shop_name || 'Sole-What',
    slug:           s.cloud_shop_slug || 'local',
    database_name:  'local',
    business_type:  s.business_type  || 'restaurant',
    country:        s.country        || 'PK',
    currency:       s.currency       || 'PKR',
    currency_symbol: s.currency_symbol || 'Rs',
    timezone:       s.timezone       || 'Asia/Karachi',
    plan:           'desktop',
    status:         'active',
    role:           userRole,  // user's role — AuthGuard uses this for routing
  };
}

// ── POST /api/auth/login ──────────────────────────────────────────────────────

router.post('/login', async (req: Request, res: Response) => {
  try {
    const { email, username, password } = req.body;
    const identifier = (email || username || '').trim();

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Email/Username and password are required' });
    }

    const db = getDatabase();
    let user = db.prepare('SELECT * FROM users WHERE (email = ? OR name = ?) AND is_active = 1').get(identifier, identifier) as any;

    // If not found locally, try live staff sync from Pizza System Supabase
    if (!user) {
      try {
        const { syncStaffFromCloud } = await import('../services/cloud-sync');
        await syncStaffFromCloud();
        user = db.prepare('SELECT * FROM users WHERE (email = ? OR name = ?) AND is_active = 1').get(identifier, identifier) as any;
      } catch (e) {
        console.warn('[Auth] Live cloud sync fallback error on login:', e);
      }
    }

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials or user deactivated' });
    }

    const passwordMatches = bcrypt.compareSync(password, user.password) ||
      (user.pin && String(user.pin) === String(password)) ||
      user.password === password;

    if (!passwordMatches) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Auto-switch branch if user belongs to another branch
    const currentShopRow = db.prepare("SELECT value FROM settings WHERE key = 'cloud_shop_id'").get() as any;
    const currentShopId = currentShopRow?.value ? Number(currentShopRow.value) : null;
    const targetShopId = user.shop_id ? Number(user.shop_id) : currentShopId;

    if (targetShopId) {
      try {
        const { checkShopSessionValidity } = await import('../services/cloud-sync');
        const validity = await checkShopSessionValidity(targetShopId);
        if (!validity.valid && validity.reason === 'suspended') {
          return res.status(403).json({
            error: 'Access Suspended: This branch has been paused by the administrator. Please contact support.',
          });
        }
      } catch (vErr) {
        console.warn('[Auth] Shop status check warning on login:', vErr);
      }
    }

    if (user.shop_id && (!currentShopId || Number(user.shop_id) !== Number(currentShopId))) {
      try {
        console.log(`[Auth] User ${user.name} belongs to Shop #${user.shop_id} (active: #${currentShopId}). Switching branch automatically...`);
        const { selectCloudShop } = await import('../services/cloud-sync');
        await selectCloudShop(user.shop_id);
      } catch (switchErr) {
        console.warn('[Auth] Auto branch switch on login error:', switchErr);
      }
    }

    const issuedAtMs = Date.now();
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role, shopId: targetShopId || null, issuedAtMs },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    const tenant = buildLocalTenant(db, user.role);

    res.json({
      access_token: token,
      token_type: 'bearer',
      expires_in: 86400,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        shop_id: user.shop_id,
        category_ids: user.category_ids ? JSON.parse(user.category_ids) : [],
      },
      tenants: [tenant],
    });
  } catch (error: any) {
    console.error('[Auth] Login error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── POST /api/auth/pin-login ──────────────────────────────────────────────────
// Quick 4-digit PIN authentication for counter cashiers, waiters, chefs, and owners

router.post('/pin-login', async (req: Request, res: Response) => {
  try {
    const { pin, userId } = req.body;
    if (!pin) {
      return res.status(400).json({ error: 'PIN is required' });
    }

    const trimmedPin = String(pin).trim();
    const db = getDatabase();
    const currentShopRow = db.prepare("SELECT value FROM settings WHERE key = 'cloud_shop_id'").get() as any;
    const currentShopId = currentShopRow?.value ? Number(currentShopRow.value) : null;

    const findLocalUserByPin = (): any => {
      if (userId) {
        const byId = db.prepare('SELECT * FROM users WHERE id = ? AND pin = ? AND is_active = 1').get(String(userId), trimmedPin);
        if (byId) return byId;
      }
      if (currentShopId) {
        const inShop = db.prepare('SELECT * FROM users WHERE pin = ? AND is_active = 1 AND shop_id = ?').get(trimmedPin, currentShopId);
        if (inShop) return inShop;
      }
      const anyShop = db.prepare('SELECT * FROM users WHERE pin = ? AND is_active = 1 AND shop_id IS NOT NULL').get(trimmedPin);
      if (anyShop) return anyShop;
      return db.prepare('SELECT * FROM users WHERE pin = ? AND is_active = 1').get(trimmedPin);
    };

    // Fast Local-First lookup (<2ms): instant login for returning staff, online or offline!
    let user: any = findLocalUserByPin();
    let verifiedWithCloud = false;

    // Only wait for cloud if PIN is NOT in local SQLite yet (e.g. brand-new PC, new staff PIN, or PIN changed in Admin)
    if (!user) {
      try {
        const { findStaffByPinInCloud, selectCloudShop, syncStaffFromCloud } = await import('../services/cloud-sync');
        const cloudCheckPromise = (async () => {
          await syncStaffFromCloud();
          const cloudMatch = await findStaffByPinInCloud(trimmedPin);
          return cloudMatch;
        })();
        const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500));
        const cloudMatch: any = await Promise.race([cloudCheckPromise, timeoutPromise]);

        if (cloudMatch?.suspended) {
          return res.status(403).json({
            error: 'Access Suspended: This branch has been paused by the administrator. Please contact support.',
          });
        }
        if (cloudMatch && cloudMatch.shop_id && (!currentShopId || Number(cloudMatch.shop_id) !== Number(currentShopId))) {
          await selectCloudShop(cloudMatch.shop_id);
        }
        verifiedWithCloud = Boolean(cloudMatch);
        user = findLocalUserByPin();
      } catch (liveSyncErr) {
        console.warn('[Auth] Live cloud sync skipped on PIN login (offline mode):', liveSyncErr);
      }
    }

    if (!user) {
      return res.status(401).json({ error: 'Invalid PIN or user is deactivated' });
    }

    const targetShopId = user.shop_id ? Number(user.shop_id) : currentShopId;

    // Instant local suspension check (zero network wait)
    if (targetShopId) {
      const cachedStatus = db.prepare('SELECT value FROM settings WHERE key = ?').get(`cloud_shop_status_${targetShopId}`) as any;
      if (cachedStatus?.value === 'suspended') {
        return res.status(403).json({
          error: 'Access Suspended: This branch has been paused by the administrator. Please contact support.',
        });
      }
    }

    // If the authenticated user belongs to another shop than active terminal shop, auto-switch branch!
    if (user.shop_id && (!currentShopId || Number(user.shop_id) !== Number(currentShopId))) {
      try {
        console.log(`[Auth] User ${user.name} belongs to Shop #${user.shop_id} (active: #${currentShopId}). Switching branch automatically...`);
        const { selectCloudShop } = await import('../services/cloud-sync');
        await selectCloudShop(user.shop_id);
      } catch (switchErr) {
        console.warn('[Auth] Auto branch switch error:', switchErr);
      }
    }

    // Background cloud verification (non-blocking): refreshes staff PINs & branch suspension status;
    // live AuthGuard enforces any revocation/suspension within ~1-2s if anything changed!
    if (!verifiedWithCloud) {
      import('../services/cloud-sync')
        .then(({ syncStaffFromCloud, checkShopSessionValidity }) => {
          syncStaffFromCloud().catch(() => {});
          if (targetShopId) {
            checkShopSessionValidity(targetShopId).catch(() => {});
          }
        })
        .catch(() => {});
    }

    const issuedAtMs = Date.now();
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role, shopId: targetShopId || null, issuedAtMs },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    const tenant = buildLocalTenant(db, user.role);

    res.json({
      access_token: token,
      token_type: 'bearer',
      expires_in: 86400,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        shop_id: user.shop_id,
        category_ids: user.category_ids ? JSON.parse(user.category_ids) : [],
      },
      tenants: [tenant],
    });
  } catch (error: any) {
    console.error('[Auth] PIN login error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── GET /api/auth/staff-pins ──────────────────────────────────────────────────
// Returns active staff members for quick login selection

router.get('/staff-pins', async (_req: Request, res: Response) => {
  try {
    const db = getDatabase();

    // Proactively pull latest staff from cloud in background so login screen has latest updates
    try {
      const { syncStaffFromCloud } = await import('../services/cloud-sync');
      syncStaffFromCloud().catch(() => {});
    } catch {}

    const currentShopRow = db.prepare("SELECT value FROM settings WHERE key = 'cloud_shop_id'").get() as any;
    const currentShopId = currentShopRow?.value ? Number(currentShopRow.value) : null;
    const staff = currentShopId
      ? db.prepare(
          "SELECT id, name, role, email, (pin IS NOT NULL AND pin != '') as has_pin, shop_id FROM users WHERE is_active = 1 AND (shop_id = ? OR shop_id IS NULL) ORDER BY role, name"
        ).all(currentShopId)
      : db.prepare(
          "SELECT id, name, role, email, (pin IS NOT NULL AND pin != '') as has_pin, shop_id FROM users WHERE is_active = 1 ORDER BY role, name"
        ).all();
    res.json({ staff });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ── POST /api/auth/register ───────────────────────────────────────────────────

router.post('/register', (req: Request, res: Response) => {
  try {
    const { name, email, password, business_name, business_type, country } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }

    const db = getDatabase();

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(400).json({ error: 'A user with this email already exists' });
    }

    const userId = uuidv4();
    const hashedPassword = bcrypt.hashSync(password, 10);

    const countRow = db.prepare('SELECT COUNT(*) as c FROM users').get() as any;
    const role = countRow.c === 0 ? 'owner' : 'cashier';

    db.prepare(`
      INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))
    `).run(userId, name, email, hashedPassword, role);

    if (business_name) {
      db.prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES ('business_name', ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(business_name);
    }
    if (business_type) {
      db.prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES ('business_type', ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(business_type);
    }
    if (country) {
      db.prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES ('country', ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(country);
    }

    const token = jwt.sign(
      { userId, email, role },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    const tenant = buildLocalTenant(db, role);

    res.json({
      token,
      access_token: token,
      token_type: 'bearer',
      user: { id: userId, name, email, role },
      tenant,
      tenants: [tenant],
    });
  } catch (error: any) {
    console.error('[Auth] Register error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── POST /api/auth/tenants/select ─────────────────────────────────────────────
// Frontend calls this after login (even when auto-selecting the single tenant).

router.post('/tenants/select', (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;

    const db = getDatabase();
    let user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE id = ?').get(decoded.userId) as any;
    if (!user && decoded.email) {
      user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE email = ?').get(decoded.email) as any;
    }
    if (!user) {
      user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE is_active = 1 LIMIT 1').get() as any;
    }
    if (!user) return res.status(404).json({ error: 'User not found' });

    const tenant = buildLocalTenant(db, user.role);

    // Re-issue token preserving original issuedAtMs so session revocation still applies
    const preservedIssuedAtMs = decoded.issuedAtMs || (decoded.iat ? decoded.iat * 1000 : Date.now());
    const newToken = jwt.sign(
      { userId: user.id, email: user.email, role: user.role, shopId: user.shop_id || decoded.shopId || tenant.shop_id || null, issuedAtMs: preservedIssuedAtMs, tenantId: 1 },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    res.json({
      access_token: newToken,
      token_type: 'bearer',
      tenant,
    });
  } catch (error: any) {
    res.status(401).json({ error: 'Invalid token' });
  }
});

// ── POST /api/auth/logout ─────────────────────────────────────────────────────

router.post('/logout', (_req: Request, res: Response) => {
  res.json({ message: 'Logged out successfully' });
});

// ── POST /api/auth/refresh ────────────────────────────────────────────────────

router.post('/refresh', (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;
    const preservedIssuedAtMs = decoded.issuedAtMs || (decoded.iat ? decoded.iat * 1000 : Date.now());
    const newToken = jwt.sign(
      { userId: decoded.userId, email: decoded.email, role: decoded.role, shopId: decoded.shopId || null, issuedAtMs: preservedIssuedAtMs, tenantId: decoded.tenantId },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    res.json({
      access_token: newToken,
      token_type: 'bearer',
      expires_in: 86400,
    });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});

// ── GET /api/auth/session-status ─────────────────────────────────────────────
// Live cloud + local session check for Force Logout & Branch Suspension enforcement

router.get('/session-status', async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.json({ valid: false, reason: 'expired' });
    }

    const token = authHeader.split(' ')[1];
    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      return res.json({ valid: false, reason: 'expired' });
    }

    const db = getDatabase();
    const user = db.prepare('SELECT id, is_active, shop_id FROM users WHERE id = ?').get(decoded.userId) as any;
    if (user && Number(user.is_active) === 0) {
      return res.json({ valid: false, reason: 'deactivated' });
    }

    const currentShopRow = db.prepare("SELECT value FROM settings WHERE key = 'cloud_shop_id'").get() as any;
    const targetShopId = decoded.shopId || user?.shop_id || (currentShopRow?.value ? Number(currentShopRow.value) : null);
    const issuedAtMs = decoded.issuedAtMs || (decoded.iat ? decoded.iat * 1000 : 0);

    if (targetShopId) {
      const { checkShopSessionValidity } = await import('../services/cloud-sync');
      const result = await checkShopSessionValidity(targetShopId, issuedAtMs);
      if (!result.valid) {
        return res.json({ valid: false, reason: result.reason || 'revoked', shopId: targetShopId });
      }
    }

    return res.json({ valid: true, shopId: targetShopId });
  } catch (err: any) {
    console.warn('[Auth] session-status check warning:', err?.message);
    return res.json({ valid: true });
  }
});

// ── GET /api/auth/me ──────────────────────────────────────────────────────────

router.get('/me', (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;

    const db = getDatabase();
    let user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE id = ?').get(decoded.userId) as any;
    if (!user && decoded.email) {
      user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE email = ?').get(decoded.email) as any;
    }
    if (!user) {
      user = db.prepare('SELECT id, name, email, role, shop_id FROM users WHERE is_active = 1 LIMIT 1').get() as any;
    }
    if (!user) return res.status(404).json({ error: 'User not found' });

    const tenant = buildLocalTenant(db, user.role);

    res.json({
      user,
      tenants: [tenant],
    });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});

// ── POST /api/auth/password/change ────────────────────────────────────────────

router.post('/password/change', (req: Request, res: Response) => {
  try {
    const { current_password, password } = req.body;
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, getJwtSecret()) as any;

    const db = getDatabase();
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.userId) as any;
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (!bcrypt.compareSync(current_password, user.password)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const hashedPassword = bcrypt.hashSync(password, 10);
    db.prepare('UPDATE users SET password = ?, updated_at = ? WHERE id = ?').run(hashedPassword, now(), decoded.userId);

    res.json({ message: 'Password changed successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ── GET /api/auth/setup/status ──────────────────────────────────────────────────
// Returns whether the app needs setup (no users exist yet)

router.get('/setup/status', (_req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    const needsSetup = userCount.count === 0;
    res.json({ needsSetup });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ── POST /api/auth/setup/initialize ─────────────────────────────────────────────
// Creates the initial admin user and sets business type

router.post('/setup/initialize', (req: Request, res: Response) => {
  try {
    const { name, email, password, business_type, business_name } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }

    if (!['retail', 'restaurant', 'salon'].includes(business_type)) {
      return res.status(400).json({ error: 'Invalid business type' });
    }

    const db = getDatabase();

    const existingUser = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existingUser) {
      return res.status(400).json({ error: 'User with this email already exists' });
    }

    const userId = uuidv4();
    const hashedPassword = bcrypt.hashSync(password, 10);

    db.prepare(`
      INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, name, email, hashedPassword, 'owner', 1, now(), now());

    db.prepare(`
      INSERT OR REPLACE INTO settings (key, value, updated_at)
      VALUES ('business_type', ?, ?)
    `).run(business_type, now());

    if (business_name) {
      db.prepare(`
        INSERT OR REPLACE INTO settings (key, value, updated_at)
        VALUES ('business_name', ?, ?)
      `).run(business_name, now());
    }

    const token = jwt.sign(
      { userId, email, role: 'owner' },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    const tenant = {
      id: 1,
      business_name: business_name || 'Sole-What',
      slug: 'local',
      database_name: 'local',
      business_type,
      country: 'PK',
      currency: 'PKR',
      currency_symbol: 'Rs',
      timezone: 'Asia/Karachi',
      plan: 'desktop',
      status: 'active',
      role: 'owner',
    };

    res.json({
      access_token: token,
      token_type: 'bearer',
      expires_in: 86400,
      user: { id: userId, name, email, role: 'owner' },
      tenants: [tenant],
    });
  } catch (error: any) {
    console.error('[Auth] Setup error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── POST /api/auth/setup/seed ───────────────────────────────────────────────────
// Seeds demo data for the selected business type

router.post('/setup/seed', (req: Request, res: Response) => {
  try {
    const { business_type, business_name } = req.body;

    if (!['retail', 'restaurant', 'salon'].includes(business_type)) {
      return res.status(400).json({ error: 'Invalid business type' });
    }

    const db = getDatabase();

    if (business_name) {
      db.prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('business_name', ?, ?)`).run(business_name, now());
    }
    db.prepare(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('business_type', ?, ?)`).run(business_type, now());

    const hashedPassword = bcrypt.hashSync('admin123', 10);
    const ownerId = uuidv4();
    db.prepare(`
      INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(ownerId, 'Owner', 'admin@flo.local', hashedPassword, 'owner', 1, now(), now());

    if (business_type === 'restaurant') {
      const cats = [
        ['cat-1', 'Starters', '#FF6B6B', '🍔', 1],
        ['cat-2', 'Main Course', '#4ECDC4', '🍛', 2],
        ['cat-3', 'Beverages', '#45B7D1', '🥤', 3],
        ['cat-4', 'Desserts', '#96CEB4', '🍰', 4],
      ];
      for (const [id, name, color, icon, sort] of cats) {
        db.prepare(`INSERT OR IGNORE INTO categories (id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)`).run(id, name, color, icon, sort);
      }
      const products = [
        ['prod-1', 'cat-1', 'Paneer Tikka', 250, 1],
        ['prod-2', 'cat-1', 'Chicken Wings', 280, 2],
        ['prod-3', 'cat-2', 'Butter Chicken', 320, 1],
        ['prod-4', 'cat-2', 'Dal Makhani', 220, 2],
        ['prod-5', 'cat-2', 'Jeera Rice', 150, 3],
        ['prod-6', 'cat-3', 'Cola', 60, 1],
        ['prod-7', 'cat-3', 'Lemon Soda', 70, 2],
        ['prod-8', 'cat-4', 'Gulab Jamun', 80, 1],
      ];
      for (const [id, catId, name, price, sort] of products) {
        db.prepare(`INSERT OR IGNORE INTO products (id, category_id, name, price, sort_order, is_active) VALUES (?, ?, ?, ?, ?, 1)`).run(id, catId, name, price, sort);
      }
      const tables = [['tbl-1', 'T1', 4], ['tbl-2', 'T2', 4], ['tbl-3', 'T3', 6]];
      for (const [id, number, capacity] of tables) {
        db.prepare(`INSERT OR IGNORE INTO tables (id, number, capacity) VALUES (?, ?, ?)`).run(id, number, capacity);
      }
    } else if (business_type === 'retail') {
      const cats = [
        ['cat-1', 'Electronics', '#3B82F6', '📱', 1],
        ['cat-2', 'Clothing', '#8B5CF6', '👕', 2],
        ['cat-3', 'Groceries', '#10B981', '🛒', 3],
      ];
      for (const [id, name, color, icon, sort] of cats) {
        db.prepare(`INSERT OR IGNORE INTO categories (id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)`).run(id, name, color, icon, sort);
      }
      const products = [
        ['prod-1', 'cat-1', 'USB Cable', 199, 1],
        ['prod-2', 'cat-1', 'Phone Case', 349, 2],
        ['prod-3', 'cat-2', 'T-Shirt', 599, 1],
        ['prod-4', 'cat-2', 'Jeans', 1299, 2],
        ['prod-5', 'cat-3', 'Rice 5kg', 450, 1],
        ['prod-6', 'cat-3', 'Cooking Oil 1L', 180, 2],
      ];
      for (const [id, catId, name, price, sort] of products) {
        db.prepare(`INSERT OR IGNORE INTO products (id, category_id, name, price, sort_order, is_active) VALUES (?, ?, ?, ?, ?, 1)`).run(id, catId, name, price, sort);
      }
    } else if (business_type === 'salon') {
      const cats = [
        ['cat-1', 'Hair', '#EC4899', '✂️', 1],
        ['cat-2', 'Facial', '#F59E0B', '💆', 2],
        ['cat-3', 'Massage', '#6366F1', '🧘', 3],
      ];
      for (const [id, name, color, icon, sort] of cats) {
        db.prepare(`INSERT OR IGNORE INTO categories (id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)`).run(id, name, color, icon, sort);
      }
      const products = [
        ['prod-1', 'cat-1', 'Haircut', 250, 1],
        ['prod-2', 'cat-1', 'Hair Coloring', 1500, 2],
        ['prod-3', 'cat-2', 'Classic Facial', 800, 1],
        ['prod-4', 'cat-2', 'Gold Facial', 2000, 2],
        ['prod-5', 'cat-3', 'Body Massage', 1200, 1],
      ];
      for (const [id, catId, name, price, sort] of products) {
        db.prepare(`INSERT OR IGNORE INTO products (id, category_id, name, price, sort_order, is_active) VALUES (?, ?, ?, ?, ?, 1)`).run(id, catId, name, price, sort);
      }
    }

    res.json({ message: 'Demo data seeded successfully' });
  } catch (error: any) {
    console.error('[Auth] Seed error:', error);
    res.status(500).json({ error: error.message });
  }
});

export const authRoutes = router;
