import { randomUUID } from 'node:crypto';

const MAX_SAMPLES = 500;
const latencySamples = [];
let totalRequests = 0;
let totalErrors = 0;
let cacheHits = 0;
let cacheMisses = 0;

function redactValue(key, value) {
  if (/token|key|secret|authorization|cookie|password/i.test(key)) return '[REDACTED]';
  return value;
}

export function log(level, event, fields = {}) {
  if (process.env.CURIO_SILENT_LOGS === '1') return;
  const safe = {};
  for (const [k, v] of Object.entries(fields)) {
    safe[k] = redactValue(k, v);
  }
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...safe
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function parseTraceparent(headerValue = '') {
  const match = String(headerValue).trim().match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i);
  if (!match) return null;
  return { traceId: match[1].toLowerCase(), parentSpanId: match[2].toLowerCase() };
}

export function createRequestContext(headers = new Headers(), route = '/api/feed') {
  const rawTrace = headers.get?.('traceparent') || headers.traceparent || '';
  const parsed = parseTraceparent(rawTrace);
  const traceId = parsed?.traceId || randomUUID().replaceAll('-', '');
  const spanId = randomUUID().replaceAll('-', '').slice(0, 16);
  const startedAt = process.hrtime.bigint();
  const spans = [];

  return {
    traceId,
    spanId,
    traceparent: `00-${traceId}-${spanId}-01`,
    route,
    spans,
    elapsedMs() {
      return Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    },
    async trace(name, fn, attributes = {}) {
      const spanStart = process.hrtime.bigint();
      let status = 'ok';
      try {
        return await fn();
      } catch (error) {
        status = 'error';
        throw error;
      } finally {
        const durationMs = Math.round((Number(process.hrtime.bigint() - spanStart) / 1_000_000) * 100) / 100;
        spans.push({ name, durationMs, status, ...attributes });
      }
    }
  };
}

export function recordCacheEvent(hit) {
  if (hit) cacheHits += 1;
  else cacheMisses += 1;
}

export function recordRequestMetrics(durationMs, statusCode) {
  totalRequests += 1;
  if (statusCode >= 500) totalErrors += 1;
  latencySamples.push(Math.round(durationMs * 100) / 100);
  if (latencySamples.length > MAX_SAMPLES) latencySamples.shift();
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function getMetricsSnapshot() {
  const sorted = [...latencySamples].sort((a, b) => a - b);
  const cacheTotal = cacheHits + cacheMisses;
  return {
    requests: totalRequests,
    errors: totalErrors,
    errorRate: totalRequests ? Math.round((totalErrors / totalRequests) * 10000) / 10000 : 0,
    sampleCount: sorted.length,
    latencyMs: {
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted.length ? sorted[sorted.length - 1] : 0
    },
    cache: {
      hits: cacheHits,
      misses: cacheMisses,
      hitRate: cacheTotal ? Math.round((cacheHits / cacheTotal) * 10000) / 10000 : 0
    }
  };
}

export function resetMetrics() {
  latencySamples.length = 0;
  totalRequests = 0;
  totalErrors = 0;
  cacheHits = 0;
  cacheMisses = 0;
}
