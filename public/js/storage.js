const STORAGE_KEY = 'curio.saved.v1';
const SEEN_LIST_KEY = 'curio.seen-list.v1';
const NUMBERS_MAP_KEY = 'curio.reel-numbers.v1';
const NUMBER_COUNTER_KEY = 'curio.reel-number-counter.v1';
const LEGACY_SEEN_PREFIX = 'curio.seen.v1:';
const LEGACY_NUMBER_PREFIX = 'curio.reel-number.v1:';
const MAX_SEEN_IDS = 1500;
const MAX_NUMBERED_IDS = 1500;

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

function readSeenList() {
  try {
    const raw = localStorage.getItem(SEEN_LIST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : [];
    }
    // One-time migration from legacy per-key storage
    const migrated = [];
    const legacyKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(LEGACY_SEEN_PREFIX)) {
        migrated.push(decodeURIComponent(key.slice(LEGACY_SEEN_PREFIX.length)));
        legacyKeys.push(key);
      }
    }
    if (legacyKeys.length) {
      const bounded = migrated.slice(-MAX_SEEN_IDS);
      localStorage.setItem(SEEN_LIST_KEY, JSON.stringify(bounded));
      for (const k of legacyKeys) localStorage.removeItem(k);
      return bounded;
    }
    return [];
  } catch {
    return [];
  }
}

function writeSeenList(list) {
  try {
    localStorage.setItem(SEEN_LIST_KEY, JSON.stringify(list.slice(-MAX_SEEN_IDS)));
  } catch { /* Keep the in-memory seen list when browser storage is unavailable. */ }
}

export function getSeenReelIds() {
  return readSeenList();
}

export function markReelSeen(id) {
  if (typeof id !== 'string' || !id) return;
  const list = readSeenList();
  const filtered = list.filter((existing) => existing !== id);
  filtered.push(id);
  writeSeenList(filtered);
}

export function markReelsUnseen(ids) {
  const removeSet = new Set([...ids].filter((id) => typeof id === 'string' && id));
  if (!removeSet.size) return;
  const list = readSeenList().filter((id) => !removeSet.has(id));
  writeSeenList(list);
}

export function getReelNumber(id) {
  if (typeof id !== 'string' || !id) return 0;
  try {
    let map = {};
    const raw = localStorage.getItem(NUMBERS_MAP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') map = parsed;
    } else {
      // One-time migration from legacy per-key reel numbers
      let highest = 0;
      const legacyKeys = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k?.startsWith(LEGACY_NUMBER_PREFIX)) {
          const itemId = decodeURIComponent(k.slice(LEGACY_NUMBER_PREFIX.length));
          const num = Number.parseInt(localStorage.getItem(k) || '', 10);
          if (Number.isSafeInteger(num) && num > 0) {
            map[itemId] = num;
            highest = Math.max(highest, num);
          }
          legacyKeys.push(k);
        }
      }
      if (legacyKeys.length) {
        localStorage.setItem(NUMBERS_MAP_KEY, JSON.stringify(map));
        if (!localStorage.getItem(NUMBER_COUNTER_KEY)) {
          localStorage.setItem(NUMBER_COUNTER_KEY, String(highest + 1));
        }
        for (const k of legacyKeys) localStorage.removeItem(k);
      }
    }

    if (Number.isSafeInteger(map[id]) && map[id] > 0) return map[id];

    let next = Number.parseInt(localStorage.getItem(NUMBER_COUNTER_KEY) || '', 10);
    if (!Number.isSafeInteger(next) || next < 1) {
      const values = Object.values(map).filter((v) => Number.isSafeInteger(v));
      next = (values.length ? Math.max(...values) : 0) + 1;
    }
    map[id] = next;
    const keys = Object.keys(map);
    if (keys.length > MAX_NUMBERED_IDS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_NUMBERED_IDS)) {
        delete map[oldKey];
      }
    }
    localStorage.setItem(NUMBERS_MAP_KEY, JSON.stringify(map));
    localStorage.setItem(NUMBER_COUNTER_KEY, String(next + 1));
    return next;
  } catch {
    return 0;
  }
}
