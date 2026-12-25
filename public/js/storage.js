const STORAGE_KEY = 'curio.saved.v1';
const SEEN_KEY_PREFIX = 'curio.seen.v1:';
const NUMBER_KEY_PREFIX = 'curio.reel-number.v1:';
const NUMBER_COUNTER_KEY = 'curio.reel-number-counter.v1';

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
export function mergeSavedItems(items) {
  const merged = new Map([...readAll(), ...items].filter((item) => item?.id).map((item) => [item.id, item]));
  const result = [...merged.values()].slice(0, 250);
  writeAll(result);
  return result;
}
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

export function markReelsUnseen(ids) {
  for (const id of ids) {
    if (typeof id !== 'string' || !id) continue;
    try {
      localStorage.removeItem(`${SEEN_KEY_PREFIX}${encodeURIComponent(id)}`);
    } catch { /* The in-memory session can still cycle if storage is unavailable. */ }
  }
}

export function getReelNumber(id) {
  if (typeof id !== 'string' || !id) return 0;
  const key = `${NUMBER_KEY_PREFIX}${encodeURIComponent(id)}`;
  try {
    const existing = Number.parseInt(localStorage.getItem(key) || '', 10);
    if (Number.isSafeInteger(existing) && existing > 0) return existing;

    let next = Number.parseInt(localStorage.getItem(NUMBER_COUNTER_KEY) || '', 10);
    if (!Number.isSafeInteger(next) || next < 1) {
      let highest = 0;
      for (let index = 0; index < localStorage.length; index += 1) {
        const currentKey = localStorage.key(index);
        if (!currentKey?.startsWith(NUMBER_KEY_PREFIX)) continue;
        const number = Number.parseInt(localStorage.getItem(currentKey) || '', 10);
        if (Number.isSafeInteger(number)) highest = Math.max(highest, number);
      }
      next = highest + 1;
    }
    localStorage.setItem(key, String(next));
    localStorage.setItem(NUMBER_COUNTER_KEY, String(next + 1));
    return next;
  } catch {
    return 0;
  }
}
