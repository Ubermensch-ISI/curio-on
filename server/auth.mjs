import { createHmac, timingSafeEqual } from 'node:crypto';

export const ROLES = Object.freeze({
  guest: {
    tier: 'free',
    permissions: ['feed:read', 'wiki:search', 'wiki:reel', 'bookmarks:local'],
    limits: { dailyReels: null, dailyWikiSearch: 30, savedLimit: 250 }
  },
  free: {
    tier: 'free',
    permissions: ['feed:read', 'wiki:search', 'wiki:reel', 'bookmarks:local', 'bookmarks:cloud'],
    limits: { dailyReels: null, dailyWikiSearch: 50, savedLimit: 250 }
  },
  pro: {
    tier: 'pro',
    permissions: ['feed:read', 'wiki:search', 'wiki:reel', 'bookmarks:local', 'bookmarks:cloud', 'ai:on-demand', 'archive:deep'],
    limits: { dailyReels: null, dailyWikiSearch: 500, savedLimit: 5000 }
  },
  admin: {
    tier: 'admin',
    permissions: ['*'],
    limits: { dailyReels: null, dailyWikiSearch: null, savedLimit: null }
  }
});

function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] || '' : String(v || '');
  }
  return '';
}

export function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const pair of String(cookieHeader).split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function signSessionToken(payload, secret, maxAgeSeconds = 7 * 24 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + maxAgeSeconds;
  const encoded = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (!token || !secret || !token.includes('.')) return null;
  const [encoded, suppliedSig] = token.split('.');
  if (!encoded || !suppliedSig) return null;
  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(suppliedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!data || typeof data.exp !== 'number' || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

export function buildSessionCookieHeader(payload, secret, maxAgeSeconds = 7 * 24 * 3600) {
  const value = signSessionToken(payload, secret, maxAgeSeconds);
  return `curio_session=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookieHeader() {
  return 'curio_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}

export function validArchiveToken(headers) {
  const expected = process.env.CURIO_ARCHIVE_TOKEN || '';
  const authorization = getHeader(headers, 'authorization');
  const supplied = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!expected || !supplied) return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

export function resolveEntitlements(headers) {
  if (validArchiveToken(headers)) {
    return { role: 'admin', authenticated: true, ...ROLES.admin };
  }
  const secret = process.env.CURIO_SESSION_SECRET || '';
  if (secret) {
    const cookies = parseCookies(getHeader(headers, 'cookie'));
    const session = verifySessionToken(cookies.curio_session, secret);
    if (session && ROLES[session.role]) {
      return {
        role: session.role,
        authenticated: true,
        uid: session.uid || null,
        ...ROLES[session.role]
      };
    }
  }
  const uidHint = getHeader(headers, 'x-curio-user').trim();
  if (uidHint) {
    return { role: 'free', authenticated: false, ...ROLES.free };
  }
  return { role: 'guest', authenticated: false, ...ROLES.guest };
}

export function hasPermission(entitlements, permission) {
  const perms = entitlements?.permissions || [];
  return perms.includes('*') || perms.includes(permission);
}

export function getClientIp(headers) {
  const raw = getHeader(headers, 'x-nf-client-connection-ip')
    || getHeader(headers, 'x-forwarded-for').split(',')[0]
    || getHeader(headers, 'x-real-ip')
    || '127.0.0.1';
  return raw.trim().slice(0, 64) || '127.0.0.1';
}
