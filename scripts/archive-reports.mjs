import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const archivePath = new URL('../data/report-archive.json', import.meta.url);
const feedUrl = process.env.CURIO_FEED_URL;
const archiveToken = process.env.CURIO_ARCHIVE_TOKEN;
const writeLocal = process.env.CURIO_WRITE_LOCAL === '1';
const maxArchiveItems = 5000;
const sixtyDaysMs = 60 * 24 * 60 * 60 * 1000;

if (!feedUrl) throw new Error('Set CURIO_FEED_URL to the deployed /api/feed endpoint.');
if (!archiveToken) throw new Error('Set the CURIO_ARCHIVE_TOKEN GitHub Actions secret.');

async function syncBackendArchive() {
  const url = new URL(feedUrl);
  url.searchParams.set('action', 'archive-sync');
  const hourBucket = new Date().toISOString().slice(0, 13);
  const idempotencyKey = `archive-${hourBucket}-${randomUUID().slice(0, 8)}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${archiveToken}`,
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({ trigger: 'scheduled-archive' }),
    signal: AbortSignal.timeout(45000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Backend archive-sync failed (${response.status}): ${payload.error || 'unknown error'}`);
  }
  console.log(
    `Backend archive synced via ${payload.backend || 'store'}: ${payload.total ?? 0} retained (${payload.added ?? 0} new, ${payload.pruned ?? 0} auto-deleted > 60 days).`
  );
  return payload;
}

async function fetchSnapshotForLocalBackup() {
  const url = new URL(feedUrl);
  url.searchParams.set('action', 'archive-snapshot');
  url.searchParams.set('fresh', '1');
  const response = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${archiveToken}` },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`Archive snapshot request failed (${response.status}).`);
  return response.json();
}

function archiveable(item) {
  if (!item || typeof item.id !== 'string' || typeof item.title !== 'string' || !/^https?:\/\//i.test(item.sourceUrl || '')) return null;
  return {
    id: item.id,
    title: item.title.slice(0, 240),
    hook: String(item.hook || '').slice(0, 400),
    gist: String(item.gist || '').slice(0, 1200),
    takeaways: Array.isArray(item.takeaways) ? item.takeaways.slice(0, 3).map((text) => String(text).slice(0, 240)) : [],
    category: item.category || 'discovery',
    categoryLabel: item.categoryLabel || item.category || 'Discovery',
    period: String(item.period || '').slice(0, 160),
    sourceLabel: String(item.sourceLabel || item.sourceDomain || 'Original source').slice(0, 160),
    sourceUrl: item.sourceUrl,
    sourceDomain: String(item.sourceDomain || '').slice(0, 160),
    publishedAt: item.publishedAt || null,
    imageUrl: /^https?:\/\//i.test(item.imageUrl || '') ? item.imageUrl : '',
    emoji: String(item.emoji || '✨').slice(0, 16),
    accent: String(item.accent || 'coral').slice(0, 32),
    sourceLicense: String(item.sourceLicense || '').slice(0, 500),
    sourceType: item.sourceType || 'rss',
    summaryMode: item.summaryMode || 'rss-description',
    readMoreLabel: String(item.readMoreLabel || 'Read the original story').slice(0, 80),
    archivedAt: new Date().toISOString()
  };
}

await syncBackendArchive();

if (writeLocal) {
  let existing = { version: 1, items: [] };
  try {
    existing = JSON.parse(await readFile(archivePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const cutoff = Date.now() - sixtyDaysMs;
  const byId = new Map(
    (existing.items || [])
      .filter((item) => {
        const ts = Date.parse(item.publishedAt || item.archivedAt || '');
        return !Number.isFinite(ts) || ts >= cutoff;
      })
      .map((item) => [item.id, item])
  );
  const snapshot = await fetchSnapshotForLocalBackup();
  for (const item of snapshot.items || []) {
    const saved = archiveable(item);
    if (saved) {
      const previous = byId.get(saved.id);
      byId.set(saved.id, { ...previous, ...saved, archivedAt: previous?.archivedAt || saved.archivedAt });
    }
  }
  const items = [...byId.values()]
    .sort((a, b) => Date.parse(b.publishedAt || b.archivedAt || 0) - Date.parse(a.publishedAt || a.archivedAt || 0))
    .slice(0, maxArchiveItems);
  const result = { version: 1, retentionDays: 60, updatedAt: new Date().toISOString(), items };
  const temporaryPath = new URL('../data/report-archive.json.tmp', import.meta.url);
  await writeFile(temporaryPath, `${JSON.stringify(result, null, 2)}\n`);
  await rename(temporaryPath, archivePath);
  console.log(`Updated local archive file with ${items.length} records (${fileURLToPath(archivePath)}).`);
}
