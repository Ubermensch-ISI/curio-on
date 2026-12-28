const API_ENDPOINT = '/api/feed';

async function getJson(params = {}, { signal } = {}) {
  const url = new URL(API_ENDPOINT, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  const response = await fetch(url.href, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal
  });
  let payload;
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

export function fetchFeed(category = 'all', offset = 0, limit = 8, fresh = false) {
  return getJson({ category, offset, limit, ...(fresh ? { fresh: 1 } : {}) });
}
export function fetchReelById(id) { return getJson({ action: 'reel', id }); }
export function fetchHealth() { return getJson({ action: 'health' }); }
export function searchWikipedia(query, signal) { return getJson({ action: 'wiki-search', q: query }, { signal }); }
export function fetchWikipediaReel(title) { return getJson({ action: 'wiki-one', title }); }
