import crypto from 'node:crypto';

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutos
const MAX_ATTEMPTS_PER_USER_IP = 5;
const MAX_ATTEMPTS_PER_IP = 15;

// Limite de fuerza bruta en memoria
const userIpAttempts = new Map();
const ipAttempts = new Map();

export function isHashedPin(stored) {
  return typeof stored === 'string' && stored.startsWith('scrypt$') && stored.split('$').length === 3;
}

export function hashPin(plainPin) {
  const raw = String(plainPin ?? '').trim();
  if (!raw) throw new Error('PIN vacío no permitido');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPin(plainPin, storedValue) {
  const raw = String(plainPin ?? '').trim();
  if (!raw || !storedValue) return false;

  if (isHashedPin(storedValue)) {
    const parts = storedValue.split('$');
    const salt = parts[1];
    const expectedHex = parts[2];
    try {
      const actualBuf = crypto.scryptSync(raw, salt, 64);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (actualBuf.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(actualBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  // Fallback legacy solo si algún registro previo no pasó migración
  const a = Buffer.from(raw, 'utf8');
  const b = Buffer.from(String(storedValue), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeEmployee(emp) {
  if (!emp) return emp;
  const { pin: _removed, ...rest } = emp;
  let perms = rest.permissions;
  if (typeof perms === 'string') {
    try {
      perms = JSON.parse(perms);
    } catch {
      perms = [];
    }
  }
  return {
    ...rest,
    permissions: Array.isArray(perms) ? perms : [],
    has_pin: true
  };
}

let cachedSecret = null;

export function getAuthSecret(db) {
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 32) {
    return process.env.AUTH_SECRET;
  }
  if (cachedSecret) return cachedSecret;

  db.exec(`
    CREATE TABLE IF NOT EXISTS system_security (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  const row = db.prepare(`SELECT value FROM system_security WHERE key = 'auth_secret'`).get();
  if (row && row.value) {
    cachedSecret = row.value;
    return cachedSecret;
  }

  const generated = crypto.randomBytes(48).toString('hex');
  db.prepare(`INSERT OR REPLACE INTO system_security (key, value) VALUES ('auth_secret', ?)`).run(generated);
  cachedSecret = generated;
  return cachedSecret;
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signAuthToken(db, user) {
  const secret = getAuthSecret(db);
  const now = Date.now();
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({
    uid: Number(user.id),
    role: String(user.role || ''),
    username: String(user.username || ''),
    iat: now,
    exp: now + TOKEN_TTL_MS
  }));
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function verifyAuthToken(db, token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const secret = getAuthSecret(db);

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(payload));
    if (!decoded || !decoded.uid || !decoded.exp || Date.now() > Number(decoded.exp)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function extractClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneMap(map, now) {
  for (const [k, entry] of map.entries()) {
    if (now > entry.resetAt) map.delete(k);
  }
}

export function checkLoginRateLimit(ip, username) {
  const now = Date.now();
  pruneMap(userIpAttempts, now);
  pruneMap(ipAttempts, now);

  const userKey = `${ip}::${String(username || '').trim().toLowerCase()}`;
  const uEntry = userIpAttempts.get(userKey);
  if (uEntry && uEntry.count >= MAX_ATTEMPTS_PER_USER_IP && now <= uEntry.resetAt) {
    const waitSec = Math.max(1, Math.ceil((uEntry.resetAt - now) / 1000));
    return { blocked: true, waitSec };
  }

  const ipEntry = ipAttempts.get(ip);
  if (ipEntry && ipEntry.count >= MAX_ATTEMPTS_PER_IP && now <= ipEntry.resetAt) {
    const waitSec = Math.max(1, Math.ceil((ipEntry.resetAt - now) / 1000));
    return { blocked: true, waitSec };
  }

  return { blocked: false, waitSec: 0 };
}

export function recordLoginFailure(ip, username) {
  const now = Date.now();
  const userKey = `${ip}::${String(username || '').trim().toLowerCase()}`;

  const uPrev = userIpAttempts.get(userKey);
  if (!uPrev || now > uPrev.resetAt) {
    userIpAttempts.set(userKey, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    uPrev.count += 1;
  }

  const iPrev = ipAttempts.get(ip);
  if (!iPrev || now > iPrev.resetAt) {
    ipAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    iPrev.count += 1;
  }
}

export function clearLoginRateLimit(ip, username) {
  const userKey = `${ip}::${String(username || '').trim().toLowerCase()}`;
  userIpAttempts.delete(userKey);
}

const DEFAULT_ROLE_MODULES = {
  ADMIN: ['dashboard', 'pos', 'inventory', 'expiries', 'purchases', 'customers', 'credits', 'suppliers', 'warehouse', 'employees', 'cash', 'orders', 'online_reports', 'reports', 'settings'],
  CAJERO: ['dashboard', 'pos', 'customers', 'cash', 'orders'],
  FARMACEUTICO: ['pos', 'inventory', 'expiries'],
  BODEGUERO: ['inventory', 'warehouse']
};

export function userHasModuleAccess(user, moduleId) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (Array.isArray(user.permissions) && user.permissions.length > 0) {
    return user.permissions.includes(moduleId);
  }
  const roleAllowed = DEFAULT_ROLE_MODULES[user.role] || [];
  return roleAllowed.includes(moduleId);
}
