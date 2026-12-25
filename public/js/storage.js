const STORAGE_KEY = 'curio.saved.v1';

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
