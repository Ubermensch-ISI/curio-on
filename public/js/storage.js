const STORAGE_KEY = 'curio.saved.v1';
const SEEN_KEY_PREFIX = 'curio.seen.v1:';

function readAll() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function writeAll(items) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 250))); } catch { /* private mode or quota: bookmarks remain session-only */ }
}
export function getSavedItems() { return readAll(); }
export function isSaved(id) { return readAll().some((item) => item.id === id); }
export function toggleSaved(item) {
  const current = readAll();
  const exists = current.some((saved) => saved.id === item.id);
  const updated = exists ? current.filter((saved) => saved.id !== item.id) : [{ ...item, savedAt: new Date().toISOString() }, ...current];
  writeAll(updated);
  return !exists;
}

export function getSeenReelIds() {
  const seen = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(SEEN_KEY_PREFIX)) seen.push(decodeURIComponent(key.slice(SEEN_KEY_PREFIX.length)));
    }
  } catch {
    return [];
  }
  return seen;
}

export function markReelSeen(id) {
  if (typeof id !== 'string' || !id) return;
  try {
    localStorage.setItem(`${SEEN_KEY_PREFIX}${encodeURIComponent(id)}`, '1');
  } catch { /* Keep the in-memory seen list when browser storage is unavailable. */ }
}
