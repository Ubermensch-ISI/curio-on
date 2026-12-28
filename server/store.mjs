import { getBreaker } from './resilience.mjs';
import { log, recordCacheEvent } from './observability.mjs';

export const ARCHIVE_MAX_AGE_DAYS = 60;
export const ARCHIVE_MAX_AGE_MS = ARCHIVE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
export const ARCHIVE_MAX_ITEMS = 5000;

const ARCHIVE_KEY = 'curio:archive:v1';
const GENERATED_KEY = 'curio:generated:v1';
const GEN_STATE_KEY = 'curio:generated:state:v1';

const l1Cache = new Map();
const memRateLimits = new Map();
const memIdempotency = new Map();
const memStore = new Map();

function redisConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token };
}

export function isRedisConfigured() {
  return Boolean(redisConfig());
}

async function redisExec(commandParts) {
  const cfg = redisConfig();
  if (!cfg) return null;
  const breaker = getBreaker('redis', { failureThreshold: 3, cooldownMs: 30_000 });
  return breaker.execute(async () => {
    const response = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(commandParts),
      signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) throw new Error(`Redis REST ${response.status}`);
    const payload = await response.json();
    if (payload.error) throw new Error(payload.error);
    return payload.result;
  });
}

async function redisPipeline(commands) {
  const cfg = redisConfig();
  if (!cfg) return null;
  const breaker = getBreaker('redis', { failureThreshold: 3, cooldownMs: 30_000 });
  return breaker.execute(async () => {
    const response = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) throw new Error(`Redis pipeline ${response.status}`);
    const payload = await response.json();
    return Array.isArray(payload) ? payload.map((entry) => entry?.result ?? null) : null;
  });
}

function l1Get(key) {
  const entry = l1Cache.get(key);
  if (!entry || entry.expiresAt < Date.now()) {
    l1Cache.delete(key);
    return null;
  }
  return entry.value;
}

function l1Set(key, value, ttlSeconds) {
  l1Cache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  if (l1Cache.size > 300) {
    const first = l1Cache.keys().next().value;
    if (first) l1Cache.delete(first);
  }
  return value;
}

export async function cacheGet(key) {
  const local = l1Get(key);
  if (local !== null) {
    recordCacheEvent(true);
    return local;
  }
  if (isRedisConfigured()) {
    try {
      const raw = await redisExec(['GET', `curio:cache:${key}`]);
      if (typeof raw === 'string' && raw) {
        const parsed = JSON.parse(raw);
        l1Set(key, parsed, 120);
        recordCacheEvent(true);
        return parsed;
      }
    } catch (error) {
      log('warn', 'redis_cache_get_failed', { key, error: error.message });
    }
  }
  recordCacheEvent(false);
  return null;
}

export async function cacheSet(key, value, ttlSeconds = 300) {
  l1Set(key, value, ttlSeconds);
  if (isRedisConfigured()) {
    try {
      await redisExec(['SET', `curio:cache:${key}`, JSON.stringify(value), 'EX', String(Math.max(10, Math.round(ttlSeconds)))]);
    } catch (error) {
      log('warn', 'redis_cache_set_failed', { key, error: error.message });
    }
  }
  return value;
}

export async function cacheClearAll() {
  l1Cache.clear();
  if (!isRedisConfigured()) return;
  try {
    let cursor = '0';
    do {
      const scan = await redisExec(['SCAN', cursor, 'MATCH', 'curio:cache:*', 'COUNT', '100']);
      cursor = String(scan?.[0] ?? '0');
      const keys = Array.isArray(scan?.[1]) ? scan[1] : [];
      if (keys.length) await redisExec(['DEL', ...keys]);
    } while (cursor !== '0');
  } catch (error) {
    log('warn', 'redis_cache_clear_failed', { error: error.message });
  }
}

export function clearLocalCache() {
  l1Cache.clear();
  memRateLimits.clear();
  memIdempotency.clear();
  memStore.clear();
}

export function pruneExpiredArchives(items = [], nowMs = Date.now(), maxAgeMs = ARCHIVE_MAX_AGE_MS) {
  const cutoff = nowMs - maxAgeMs;
  const kept = [];
  let pruned = 0;
  for (const item of items) {
    if (!item || typeof item.id !== 'string') continue;
    const timestamp = Date.parse(item.publishedAt || item.archivedAt || '');
    if (Number.isFinite(timestamp) && timestamp < cutoff) {
      pruned += 1;
      continue;
    }
    kept.push(item);
  }
  kept.sort((a, b) => {
    const ta = Date.parse(a.publishedAt || a.archivedAt || 0) || 0;
    const tb = Date.parse(b.publishedAt || b.archivedAt || 0) || 0;
    return tb - ta;
  });
  return { items: kept.slice(0, ARCHIVE_MAX_ITEMS), pruned };
}

async function storeGetJson(key, fallback = null) {
  if (isRedisConfigured()) {
    try {
      const raw = await redisExec(['GET', key]);
      if (typeof raw === 'string' && raw) return JSON.parse(raw);
    } catch (error) {
      log('warn', 'redis_store_get_failed', { key, error: error.message });
    }
  }
  if (memStore.has(key)) return memStore.get(key);
  return fallback;
}

async function storeSetJson(key, value, ttlSeconds = 0) {
  memStore.set(key, value);
  if (isRedisConfigured()) {
    const args = ['SET', key, JSON.stringify(value)];
    if (ttlSeconds > 0) args.push('EX', String(Math.round(ttlSeconds)));
    await redisExec(args);
    return 'redis';
  }
  return 'memory';
}

export async function getArchivedReports(bundledItems = [], nowMs = Date.now()) {
  const stored = await storeGetJson(ARCHIVE_KEY, null);
  const rawItems = Array.isArray(stored?.items) ? stored.items : bundledItems;
  const { items } = pruneExpiredArchives(rawItems, nowMs);
  return items;
}

export async function upsertArchivedReports(incomingItems = [], bundledItems = [], nowMs = Date.now()) {
  const existing = await getArchivedReports(bundledItems, nowMs);
  const byId = new Map(existing.map((item) => [item.id, item]));
  const nowIso = new Date(nowMs).toISOString();
  let added = 0;

  for (const item of incomingItems) {
    if (!item || typeof item.id !== 'string' || typeof item.title !== 'string') continue;
    const prev = byId.get(item.id);
    if (!prev) added += 1;
    byId.set(item.id, {
      ...prev,
      ...item,
      archivedAt: prev?.archivedAt || item.archivedAt || nowIso
    });
  }

  const { items, pruned } = pruneExpiredArchives([...byId.values()], nowMs);
  const payload = {
    version: 1,
    retentionDays: ARCHIVE_MAX_AGE_DAYS,
    updatedAt: nowIso,
    items
  };
  const backend = await storeSetJson(ARCHIVE_KEY, payload, Math.ceil(ARCHIVE_MAX_AGE_MS / 1000));
  return { total: items.length, added, pruned, backend, updatedAt: nowIso };
}

export async function getGeneratedReels(bundledItems = []) {
  const stored = await storeGetJson(GENERATED_KEY, null);
  const storedItems = Array.isArray(stored?.items) ? stored.items : [];
  if (!storedItems.length) return bundledItems;
  const merged = new Map();
  for (const item of bundledItems) if (item?.id) merged.set(item.id, item);
  for (const item of storedItems) if (item?.id) merged.set(item.id, item);
  return [...merged.values()];
}

export async function appendGeneratedReels(incomingItems = [], bundledItems = [], stateUpdate = null) {
  const existing = await getGeneratedReels(bundledItems);
  const byId = new Map(existing.map((item) => [item.id, item]));
  let added = 0;
  for (const item of incomingItems) {
    if (!item || typeof item.id !== 'string' || typeof item.title !== 'string') continue;
    if (!byId.has(item.id)) added += 1;
    byId.set(item.id, item);
  }
  const items = [...byId.values()];
  const updatedAt = new Date().toISOString();
  const backend = await storeSetJson(GENERATED_KEY, { version: 1, updatedAt, items });
  if (stateUpdate && typeof stateUpdate === 'object') {
    await storeSetJson(GEN_STATE_KEY, { ...stateUpdate, updatedAt });
  }
  return { total: items.length, added, backend, updatedAt };
}

export async function getGenerationState(bundledState = null) {
  return storeGetJson(GEN_STATE_KEY, bundledState);
}

export async function saveGenerationState(state) {
  return storeSetJson(GEN_STATE_KEY, { ...state, updatedAt: new Date().toISOString() });
}

export async function checkRateLimit(bucketKey, limit = 120, windowSeconds = 60) {
  const nowSec = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(nowSec / windowSeconds);
  const fullKey = `curio:rl:${bucketKey}:${windowId}`;
  const resetInSec = (windowId + 1) * windowSeconds - nowSec;

  if (isRedisConfigured()) {
    try {
      const results = await redisPipeline([
        ['INCR', fullKey],
        ['EXPIRE', fullKey, String(windowSeconds + 2)]
      ]);
      const count = Number(results?.[0] || 1);
      return {
        allowed: count <= limit,
        limit,
        remaining: Math.max(0, limit - count),
        resetInSec
      };
    } catch (error) {
      log('warn', 'redis_rate_limit_failed', { error: error.message });
    }
  }

  const entry = memRateLimits.get(fullKey) || { count: 0, expiresAt: Date.now() + windowSeconds * 1000 };
  entry.count += 1;
  memRateLimits.set(fullKey, entry);
  if (memRateLimits.size > 2000) {
    const now = Date.now();
    for (const [k, v] of memRateLimits.entries()) {
      if (v.expiresAt < now) memRateLimits.delete(k);
    }
  }
  return {
    allowed: entry.count <= limit,
    limit,
    remaining: Math.max(0, limit - entry.count),
    resetInSec
  };
}

export async function getIdempotentResult(scope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const fullKey = `curio:idem:${scope}:${idempotencyKey}`;
  const local = memIdempotency.get(fullKey);
  if (local && local.expiresAt > Date.now()) return local.value;
  if (isRedisConfigured()) {
    try {
      const raw = await redisExec(['GET', fullKey]);
      if (typeof raw === 'string' && raw) {
        const parsed = JSON.parse(raw);
        memIdempotency.set(fullKey, { value: parsed, expiresAt: Date.now() + 3600_000 });
        return parsed;
      }
    } catch (error) {
      log('warn', 'redis_idempotency_get_failed', { error: error.message });
    }
  }
  return null;
}

export async function setIdempotentResult(scope, idempotencyKey, value, ttlSeconds = 86400) {
  if (!idempotencyKey) return;
  const fullKey = `curio:idem:${scope}:${idempotencyKey}`;
  memIdempotency.set(fullKey, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  if (isRedisConfigured()) {
    try {
      await redisExec(['SET', fullKey, JSON.stringify(value), 'EX', String(ttlSeconds)]);
    } catch (error) {
      log('warn', 'redis_idempotency_set_failed', { error: error.message });
    }
  }
}
