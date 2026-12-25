import { getReelNumber, isSaved } from './storage.js';

export function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function safeUrl(value = '') {
  try {
    const url = new URL(value, window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}
function sourceModeLabel(item) {
  if (item.sourceType === 'ai-knowledge') return 'AI-designed learning card';
  if (item.aiGenerated) return 'AI-assisted · source checked';
  if (item.summaryMode === 'headline-only') return 'Headline preview';
  if (item.sourceType?.startsWith('wikipedia')) return 'Open knowledge';
  return 'Publisher preview';
}

export function renderReel(item, index, total) {
  const accent = escapeHtml(item.accent || 'coral');
  const title = escapeHtml(item.title || 'A story worth knowing');
  const category = escapeHtml(item.categoryLabel || item.category || 'Discovery');
  const period = escapeHtml(item.period || item.sourceLabel || 'Curio discovery');
  const hook = escapeHtml(item.hook || 'A little-known idea worth exploring.');
  const gist = escapeHtml(item.gist || 'Open the source to explore the full story.');
  const source = escapeHtml(item.sourceLabel || item.sourceDomain || 'Original source');
  const date = formatDate(item.publishedAt);
  const sourceUrl = safeUrl(item.sourceUrl);
  const imageUrl = safeUrl(item.imageUrl);
  const emoji = escapeHtml(item.emoji || '✨');
  const save = isSaved(item.id);
  const takeaways = Array.isArray(item.takeaways) ? item.takeaways.slice(0, 2) : [];
  const chips = takeaways.map((point) => `<span class="reel-takeaway-chip">${escapeHtml(point)}</span>`).join('');
  const headlineOnly = item.summaryMode === 'headline-only';
  const imageMarkup = imageUrl
    ? `<img class="art-image" src="${escapeHtml(imageUrl)}" alt="Illustration for ${title}" loading="lazy" referrerpolicy="no-referrer"><span class="art-emoji" hidden>${emoji}</span>`
    : `<img class="art-image" alt="" hidden><span class="art-emoji">${emoji}</span>`;
  const serial = String(getReelNumber(item.id) || index + 1).padStart(2, '0');
  const displayDate = date ? `<span class="reel-date">${escapeHtml(date)}</span>` : '';

  return `<article class="reel" data-reel-id="${escapeHtml(item.id)}" data-accent="${accent}" aria-label="${title}">
    <div class="reel-number" aria-hidden="true">${serial}</div>
    <div class="reel-copy">
      <div class="reel-topline"><span class="reel-category">${category}</span><span class="reel-period">${period}</span>${displayDate}</div>
      <h1 class="reel-title">${title}<span class="title-mark">.</span></h1>
      <p class="reel-hook">${hook}</p>
      <p class="reel-gist">${gist}</p>
      ${chips ? `<div class="reel-takeaways">${chips}</div>` : ''}
      ${headlineOnly ? '<span class="headline-only-note">Headline only · open source for details</span>' : ''}
      <div class="reel-bottom">
        <button class="read-more-button" type="button" data-action="read" data-id="${escapeHtml(item.id)}">${escapeHtml(item.readMoreLabel || 'Read more')} <span>↗</span></button>
        <span class="reel-source">${source} · ${escapeHtml(sourceModeLabel(item))}</span>
      </div>
    </div>
    <div class="reel-art" aria-hidden="true">
      <div class="art-orbit"></div>
      <div class="art-frame">
        ${imageMarkup}
        <span class="art-index">CURIO / ${serial}</span>
        <span class="art-lettering">A thought to take with you</span>
      </div>
      <div class="art-sticker">One more<br>thing!</div>
    </div>
    <aside class="reel-action-rail" aria-label="Reel actions">
      <button class="rail-action ${save ? 'is-saved' : ''}" type="button" data-action="save" data-id="${escapeHtml(item.id)}" aria-label="${save ? 'Remove bookmark' : 'Save reel'}"><span class="rail-icon">${save ? '♥' : '♡'}</span><small>${save ? 'Saved' : 'Save'}</small></button>
      <button class="rail-action" type="button" data-action="share" data-id="${escapeHtml(item.id)}" aria-label="Share source"><span class="rail-icon">↗</span><small>Share</small></button>
      ${sourceUrl ? `<a class="rail-action" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open source"><span class="rail-icon">⌕</span><small>Source</small></a>` : ''}
    </aside>
  </article>`;
}

export function renderFeed(items, startIndex = 0) {
  return items.map((item, index) => renderReel(item, startIndex + index, items.length + startIndex)).join('');
}

export function updateSavedButtons(root) {
  root.querySelectorAll('[data-action="save"]').forEach((button) => {
    const id = button.dataset.id;
    const saved = isSaved(id);
    button.classList.toggle('is-saved', saved);
    button.setAttribute('aria-label', saved ? 'Remove bookmark' : 'Save reel');
    const icon = button.querySelector('.rail-icon');
    const label = button.querySelector('small');
    if (icon) icon.textContent = saved ? '♥' : '♡';
    if (label) label.textContent = saved ? 'Saved' : 'Save';
  });
}
