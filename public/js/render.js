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
  if (item.sourceType === 'ai-knowledge') return 'AI-assisted · source checked';
  if (item.aiGenerated) return 'AI-assisted · source checked';
  if (item.summaryMode === 'headline-only') return 'Headline preview';
  if (item.sourceType?.startsWith('wikipedia')) return 'Open knowledge';
  return 'Publisher preview';
}

function stickerFor(category, index) {
  const byCategory = {
    history: ['🕰️', '📜'],
    science: ['🔬', '⚗️'],
    discovery: ['🕳️', '💫'],
    india: ['🇮🇳', '📿'],
    sports: ['⚽', '🏆'],
    world: ['🌍', '🗺️']
  };
  const choices = byCategory[category] || ['📖', '🔍'];
  return choices[index % choices.length];
}

function frameCaptionFor(item) {
  if (item.sourceType === 'ai-knowledge' || item.sourceType?.startsWith('wikipedia')) {
    return 'Distilled from open knowledge';
  }
  if (item.summaryMode === 'headline-only') {
    return 'Headline · open report for more';
  }
  return 'Fresh story from the feed';
}

export function renderSkeletonReel() {
  return `<article class="reel skeleton-reel" aria-label="Loading learning reels" aria-busy="true">
    <div class="reel-copy">
      <div class="skel-block skel-pill"></div>
      <div class="skel-block skel-title"></div>
      <div class="skel-block skel-title short"></div>
      <div class="skel-block skel-hook"></div>
      <div class="skel-block skel-line"></div>
      <div class="skel-block skel-line short"></div>
      <div class="skel-block skel-cta"></div>
    </div>
    <div class="reel-art" aria-hidden="true">
      <div class="skel-block skel-frame"></div>
    </div>
  </article>`;
}

// Lazy load observer
let lazyLoadObserver = null;

function initLazyLoading() {
  if (lazyLoadObserver) return;
  lazyLoadObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const img = entry.target;
        if (img.classList.contains('lazy-load')) {
          const src = img.getAttribute('data-src');
          if (src && !img.src.includes(src)) {
            img.src = src;
          }
          img.classList.add('is-loaded');
        }
        img.removeAttribute('data-src');
      }
    });
  }, {
    rootMargin: '0px 0px 200px 0px',
    threshold: 0.01
  });
}

// Observe all lazy images on page load
document.addEventListener('DOMContentLoaded', () => {
  const imgs = document.querySelectorAll('.lazy-load');
  imgs.forEach(img => lazyLoadObserver.observe(img));
});

export function renderReel(item, index) {
  const accent = escapeHtml(item.accent || 'coral');
  const title = escapeHtml(item.title || 'A story worth knowing');
  const category = escapeHtml(item.categoryLabel || item.category || 'Discovery');
  const period = escapeHtml(item.period || item.sourceLabel || 'Curio discovery');
  const hook = escapeHtml(item.hook || 'A little-known idea worth exploring.');
  const gist = escapeHtml(item.gist || 'Open the source to explore the full story.');
  const source = escapeHtml(item.sourceLabel || item.sourceDomain || 'Original source');
  const date = formatDate(item.publishedAt);
  const sourceUrl = safeUrl(item.sourceUrl);
  const imageUrl = item.imageUrl ? item.imageUrl : '';
  const emoji = escapeHtml(item.emoji || '✨');
  const save = isSaved(item.id);
  const takeaways = Array.isArray(item.takeaways) ? item.takeaways.slice(0, 2) : [];
  const chips = takeaways.map((point) => `<span class="reel-takeaway-chip">${escapeHtml(point)}</span>`).join('');
  const headlineOnly = item.summaryMode === 'headline-only';
  // For image: use data-src for lazy loading, actual src set after load
  const imageMarkup = imageUrl
    ? `<img class="lazy-load art-image" data-src="${escapeHtml(imageUrl)}" alt="Illustration for ${title}" loading="lazy" referrerpolicy="no-referrer"><span class="art-emoji hidden">${emoji}</span>`
    : `<img class="lazy-load art-image" alt="" hidden><span class="art-emoji">${emoji}</span>`;
  const serial = String(getReelNumber(item.id) || index + 1).padStart(2, '0');
  const displayDate = date ? `<span class="reel-date">${escapeHtml(date)}</span>` : '';

  // Interpretation field for book reels
  const interpretation = item.interpretation || '';
  const hasInterpretation = Boolean(interpretation);

  return `<article class="reel" data-reel-id="${escapeHtml(item.id)}" data-accent="${accent}" aria-label="${title}">
    <div class="reel-number" aria-hidden="true">${serial}</div>
    <div class="reel-copy">
      <div class="reel-topline"><span class="reel-category">${category}</span><span class="reel-period">${period}</span>${displayDate}</div>
      <h1 class="reel-title">${title}<span class="title-mark">.</span></h1>
      <p class="reel-hook">${hook}</p>
      <p class="reel-gist">${gist}</p>
      ${hasInterpretation ? `<p class="reel-interpretation">${escapeHtml(interpretation)}</p>` : ''}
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
        <span class="art-lettering">${escapeHtml(frameCaptionFor(item))}</span>
      </div>
      <div class="art-sticker">${stickerFor(item.category, index)}</div>
    </div>
    <aside class="reel-action-rail" aria-label="Reel actions">
      <button class="rail-action ${save ? 'is-saved' : ''}" type="button" data-action="save" data-id="${escapeHtml(item.id)}" aria-label="${save ? 'Remove bookmark' : 'Save reel'}"><span class="rail-icon">${save ? '♥' : '♡'}</span><small>${save ? 'Saved' : 'Save'}</small></button>
      <button class="rail-action" type="button" data-action="share" data-id="${escapeHtml(item.id)}" aria-label="Share reel"><span class="rail-icon">↗</span><small>Share</small></button>
      ${sourceUrl ? `<a class="rail-action" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Open original source"><span class="rail-icon">⌕</span><small>Source</small></a>` : ''}
    </aside>
  </article>`;
}

export function renderFeed(items, startIndex = 0) {
  return items.map((item, index) => renderReel(item, startIndex + index)).join('');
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

// Initialize lazy loading on first user interaction
document.addEventListener('click', initLazyLoading);
