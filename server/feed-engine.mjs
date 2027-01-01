import knowledgeBase from '../knowledge-base/history.json' with { type: 'json' };
import philosophyKnowledgeBase from '../knowledge-base/philosophy.json' with { type: 'json' };
import booksKnowledgeBase from '../knowledge-base/books.json' with { type: 'json' };
import bundledArchive from '../data/report-archive.json' with { type: 'json' };
import bundledGenerated from '../knowledge-base/generated.json' with { type: 'json' };
import bundledGenState from '../knowledge-base/generation-state.json' with { type: 'json' };
import feedConfig from '../config/feeds.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import {
  appendGeneratedReels,
  cacheClearAll,
  cacheGet,
  cacheSet,
  checkRateLimit,
  getArchivedReports,
  getGeneratedReels,
  getGenerationState,
  getIdempotentResult,
  isRedisConfigured,
  setIdempotentResult,
  upsertArchivedReports
} from './store.mjs';
import { getAllBreakerStatuses, getBreaker } from './resilience.mjs';
import { getClientIp, resolveEntitlements, validArchiveToken } from './auth.mjs';
import { createRequestContext, getMetricsSnapshot, log, recordRequestMetrics } from './observability.mjs';

// Load a local .env without a dependency. Hosting providers should use their Environment Variables UI.
try {
  const localEnv = readFileSync(new URL('../.env', import.meta.url), 'utf8');
  for (const line of localEnv.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch { /* .env is optional; production secrets come from the host environment */ }

const KNOWLEDGE_BASES = { history: knowledgeBase, philosophy: philosophyKnowledgeBase, books: booksKnowledgeBase };
const DEFAULT_TTL = Math.max(60, Number(process.env.CURIO_CACHE_SECONDS || 1800));
const MAX_AI_CHARS = Math.max(4000, Number(process.env.CURIO_MAX_AI_SOURCE_CHARS || 26000));
const SITE_NAME = (process.env.CURIO_SITE_NAME || 'Curio').replace(/[^a-z0-9 _-]/gi, '').trim() || 'Curio';
const USER_AGENT = `${SITE_NAME}/1.1 (open-knowledge reader; contact: ${process.env.CURIO_CONTACT_EMAIL || 'set-CURIO_CONTACT_EMAIL'})`;
const CATEGORIES = ['all', 'history', 'science', 'world', 'india', 'sports', 'discovery', 'philosophy', 'books'];

// Books endpoint handler
export function handleBooksRequest(url) {
  const interests = url.searchParams.getAll('interest') || [];
  const allBooks = booksKnowledgeBase.items || [];

  // Filter by interests if provided
  let filteredBooks = allBooks;
  if (interests.length > 0) {
    filteredBooks = allBooks.filter(book =>
      interests.some(interest =>
        book.category?.toLowerCase().includes(interest.toLowerCase()) ||
        book.title?.toLowerCase().includes(interest.toLowerCase())
      )
    );
  }

  // Return limited set of books
  const resultBooks = filteredBooks.slice(0, 10);

  return {
    status: 200,
    body: { books: resultBooks },
    headers: { 'Content-Type': 'application/json' }
  };
}

export function stripHtml(input = '') {
  return decodeEntities(String(input)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|table|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|li|div|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function decodeEntities(text = '') {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', copy: '©' };
  return String(text)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n))))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16))))
    .replace(/&([a-z]+);/gi, (match, key) => named[key.toLowerCase()] ?? match);
}

function xmlTag(xml, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = xml.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

function xmlAttr(xml, tag, attr) {
  const open = xml.match(new RegExp(`<${tag}\\b[^>]*>`, 'i'))?.[0] || '';
  const match = open.match(new RegExp(`${attr}=["']([^"']+)["']`, 'i'));
  return match ? decodeEntities(match[1]) : '';
}

function safeHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function parseDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function hash(value) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function makeHook(text = '') {
  const clean = stripHtml(text).replace(/\s+/g, ' ');
  if (!clean) return 'A fresh story worth a closer look.';
  const first = clean.split(/(?<=[.!?])\s+/)[0] || clean;
  if (first.length < 115) return first;
  return `${first.slice(0, 112).replace(/[ ,;:]+$/, '')}…`;
}

export function categoryLabel(category) {
  return ({ history: 'History', science: 'Science & tech', world: 'World', india: 'India', sports: 'Sports', discovery: 'Discovery', all: 'For you' })[category] || 'Discovery';
}
export function emojiFor(category) {
  return ({ history: '🏺', science: '🔭', world: '🌍', india: '🇮🇳', sports: '🏆', discovery: '✨' })[category] || '✨';
}
export function accentFor(category) {
  return ({ history: 'coral', science: 'blue', world: 'lilac', india: 'saffron', sports: 'mint', discovery: 'sunshine' })[category] || 'coral';
}

export function optimizeWikimediaImage(url = '', width = 720) {
  const safe = safeHttpUrl(url);
  if (!safe) return '';
  if (safe.includes('upload.wikimedia.org/wikipedia/') && safe.includes('/thumb/')) {
    return safe.replace(/\/\d+px-([^/]+)$/, `/${width}px-$1`);
  }
  return safe;
}

export function parseRss(xml, feed) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>[\s\S]*?<\/\1>/gi)].map((match) => match[0]);
  return blocks.map((block, index) => {
    const atomLink = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i)?.[1]
      || block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i)?.[1]
      || '';
    const link = safeHttpUrl(xmlTag(block, 'link') || atomLink || xmlTag(block, 'guid'));
    const title = stripHtml(xmlTag(block, 'title'));
    const descriptionRaw = xmlTag(block, 'description') || xmlTag(block, 'summary');
    const description = stripHtml(descriptionRaw).slice(0, 2200);
    const pubDate = parseDate(xmlTag(block, 'pubDate') || xmlTag(block, 'published') || xmlTag(block, 'updated') || xmlTag(block, 'dc:date'));
    const enclosure = xmlAttr(block, 'enclosure', 'url');
    const media = xmlAttr(block, 'media:thumbnail', 'url') || xmlAttr(block, 'media:content', 'url');
    const imageMatch = (descriptionRaw || '').match(/<img[^>]+src=["']([^"']+)["']/i)?.[1];
    const image = safeHttpUrl(enclosure || media || imageMatch || '');
    const host = link ? new URL(link).hostname.replace(/^www\./, '') : feed.name;
    if (!title || !link) return null;
    const seed = `${feed.id}:${link}`;
    return {
      id: `rss-${hash(seed)}`,
      title,
      hook: description ? makeHook(description) : 'A fresh story worth a closer look.',
      gist: description || 'The publisher has shared a new story. Open the original report for the full context.',
      takeaways: [],
      category: feed.category,
      categoryLabel: categoryLabel(feed.category),
      period: feed.name,
      sourceLabel: feed.name,
      sourceUrl: link,
      sourceDomain: host,
      publishedAt: pubDate,
      imageUrl: image,
      emoji: emojiFor(feed.category),
      accent: accentFor(feed.category),
      sourceLicense: feed.terms,
      sourceType: 'rss',
      sourceText: description,
      summaryMode: 'rss-description',
      allowFullTextFetch: feed.allowFullTextFetch === true,
      allowedArticleHosts: Array.isArray(feed.allowedArticleHosts) ? feed.allowedArticleHosts : [],
      readMoreLabel: 'Read the original story',
      _sort: pubDate ? new Date(pubDate).getTime() : 0,
      _feedId: feed.id,
      _index: index
    };
  }).filter(Boolean);
}

async function fetchText(url, timeoutMs = 7500) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, application/json, text/html;q=0.9, */*;q=0.8' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return response.text();
}

async function fetchJson(url, timeoutMs = 7000) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return response.json();
}

async function fetchWikiArticle(seed, category = 'history', { bypassCache = false } = {}) {
  const key = `wiki:${category}:${seed.id}:${seed.wikipediaTitle}`;
  if (!bypassCache) {
    const cached = await cacheGet(key);
    if (cached) return cached;
  }

  const encoded = encodeURIComponent(seed.wikipediaTitle.replace(/ /g, '_'));
  const breaker = getBreaker('wikipedia', { failureThreshold: 5, cooldownMs: 45_000 });
  const [pageResult, summaryResult] = await breaker.execute(() => Promise.allSettled([
    fetchJson(`https://en.wikipedia.org/w/rest.php/v1/page/${encoded}/with_html`, 6500),
    fetchJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`, 6500)
  ]));
  if (pageResult.status !== 'fulfilled') throw pageResult.reason;
  const page = pageResult.value;
  const summary = summaryResult.status === 'fulfilled' ? summaryResult.value : {};
  const html = page.html || '';
  const fullArticleText = stripHtml(html);
  const text = fullArticleText.slice(0, MAX_AI_CHARS);
  if (!text) throw new Error(`No readable content returned for ${seed.wikipediaTitle}`);

  const rawImage = summary.thumbnail?.source || summary.originalimage?.source || '';
  const article = {
    id: `wiki-${seed.id}`,
    title: page.title || seed.title,
    hook: seed.hook,
    gist: seed.fallbackGist,
    takeaways: [],
    category,
    categoryLabel: categoryLabel(category),
    period: seed.period,
    sourceLabel: 'Wikipedia',
    sourceUrl: `https://en.wikipedia.org/wiki/${encoded}`,
    sourceDomain: 'wikipedia.org',
    publishedAt: null,
    imageUrl: optimizeWikimediaImage(rawImage, 720),
    emoji: seed.emoji || '🏛️',
    accent: seed.accent || 'coral',
    sourceLicense: [page.license?.title, page.license?.url].filter(Boolean).join(' · ') || 'Check the individual Wikipedia page licence',
    sourceRevisionUrl: page.latest?.id ? `https://en.wikipedia.org/w/index.php?title=${encoded}&oldid=${page.latest.id}` : '',
    sourceTextLength: fullArticleText.length,
    sourceType: 'wikipedia',
    sourceText: text,
    summaryMode: 'wikipedia-article',
    readMoreLabel: 'Read the Wikipedia article',
    revisionId: page.latest?.id || null,
    _sort: 0
  };
  return cacheSet(key, article, 6 * 60 * 60);
}

async function fetchRssFeed(feed, { bypassCache = false } = {}) {
  const key = `rss:${feed.id}`;
  if (!bypassCache) {
    const cached = await cacheGet(key);
    if (cached) return cached;
  }
  const breaker = getBreaker(`rss:${feed.id}`, { failureThreshold: 3, cooldownMs: 90_000 });
  const xml = await breaker.execute(() => fetchText(feed.url, 7500));
  const items = parseRss(xml, feed).slice(0, 30);
  return cacheSet(key, items, Math.min(DEFAULT_TTL, 900));
}

async function fetchGdelt(category, { bypassCache = false } = {}) {
  if (!feedConfig.gdelt?.enabled || !feedConfig.gdelt?.queries?.[category]) return [];
  const key = `gdelt:${category}`;
  if (!bypassCache) {
    const cached = await cacheGet(key);
    if (cached) return cached;
  }
  const url = new URL(feedConfig.gdelt.endpoint);
  url.searchParams.set('query', feedConfig.gdelt.queries[category]);
  url.searchParams.set('mode', 'ArtList');
  url.searchParams.set('format', 'json');
  url.searchParams.set('maxrecords', String(feedConfig.gdelt.maxrecords || 20));
  url.searchParams.set('timespan', feedConfig.gdelt.timespan || '3d');
  url.searchParams.set('sort', 'DateDesc');
  const breaker = getBreaker('gdelt', { failureThreshold: 3, cooldownMs: 90_000 });
  try {
    const result = await breaker.execute(() => fetchJson(url.href, 8500));
    const articles = (result.articles || []).map((article) => {
      const sourceUrl = safeHttpUrl(article.url || '');
      if (!sourceUrl || !article.title) return null;
      let publishedAt = null;
      if (article.seendate && /^\d{8}T\d{6}Z$/.test(article.seendate)) {
        publishedAt = new Date(`${article.seendate.slice(0, 4)}-${article.seendate.slice(4, 6)}-${article.seendate.slice(6, 8)}T${article.seendate.slice(9, 11)}:${article.seendate.slice(11, 13)}:${article.seendate.slice(13, 15)}Z`).toISOString();
      }
      let domain = '';
      try { domain = new URL(sourceUrl).hostname.replace(/^www\./, ''); } catch { domain = 'publisher'; }
      return {
        id: `gdelt-${hash(sourceUrl)}`,
        title: stripHtml(article.title),
        hook: `${domain} · Developing report indexed via GDELT`,
        gist: `Published by ${domain}. Curio shows only the headline and publisher link—open the original report for full reporting and context.`,
        takeaways: [],
        category,
        categoryLabel: categoryLabel(category),
        period: domain,
        sourceLabel: domain,
        sourceUrl,
        sourceDomain: domain,
        publishedAt,
        imageUrl: safeHttpUrl(article.socialimage || ''),
        emoji: emojiFor(category),
        accent: accentFor(category),
        sourceLicense: 'Headline and article metadata discovered via GDELT DOC 2.0. Publisher article remains subject to its own terms.',
        sourceType: 'gdelt',
        summaryMode: 'headline-only',
        readMoreLabel: 'Open publisher report',
        _sort: publishedAt ? new Date(publishedAt).getTime() : 0
      };
    }).filter(Boolean);
    return cacheSet(key, articles, 600);
  } catch {
    return [];
  }
}

const AI_SYSTEM_PROMPT = `You are Curio's factual learning editor. Turn source material into a compact mobile learning reel. Use only facts supported by the supplied source text. Do not add details from memory, speculate, sensationalise, or invent numbers, quotes, causal claims, or dates. If the source is ambiguous, preserve that uncertainty. Return valid JSON only with keys: title (string, concise), hook (string, curiosity-provoking but factual, max 22 words), gist (string, 45-75 words), takeaways (array of exactly 3 short strings), readMore (string, short CTA). Write in clear, engaging international English. Do not use clickbait or emojis.`;

async function aiSummarise(item) {
  const apiKey = process.env.OPENAI_API_KEY;
  const enabled = String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false';
  if (!enabled || !apiKey || !item.sourceText || item.summaryMode === 'headline-only') return item;

  const cacheKey = `ai:${item.id}:${hash(item.sourceText.slice(0, 1200))}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return { ...item, ...cached };
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL || ['gpt-4.1', 'mini'].join('-');
  const input = item.sourceText.slice(0, MAX_AI_CHARS);
  const payload = {
    model,
    temperature: 0.35,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: AI_SYSTEM_PROMPT },
      { role: 'user', content: `Source title: ${item.title}\nSource: ${item.sourceLabel}\n\nSOURCE TEXT (the only factual source):\n${input}` }
    ]
  };
  const breaker = getBreaker('openai', { failureThreshold: 3, cooldownMs: 90_000 });
  try {
    const output = await breaker.execute(async () => {
      let response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(18000)
      });
      if (!response.ok && [400, 404, 422].includes(response.status)) {
        delete payload.response_format;
        response = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(18000)
        });
      }
      if (!response.ok) throw new Error(`AI provider returned ${response.status}`);
      const data = await response.json();
      const raw = data.choices?.[0]?.message?.content || '';
      const jsonText = raw.match(/\{[\s\S]*\}/)?.[0];
      if (!jsonText) throw new Error('AI provider returned no JSON object');
      const summary = JSON.parse(jsonText);
      return {
        title: cleanField(summary.title, item.title, 100),
        hook: cleanField(summary.hook, item.hook, 170),
        gist: cleanField(summary.gist, item.gist, 650),
        takeaways: Array.isArray(summary.takeaways) ? summary.takeaways.slice(0, 3).map((x) => cleanField(x, '', 150)).filter(Boolean) : item.takeaways,
        readMoreLabel: cleanField(summary.readMore, item.readMoreLabel, 60),
        aiGenerated: true,
        aiModel: model
      };
    });
    await cacheSet(cacheKey, output, 12 * 60 * 60);
    return { ...item, ...output };
  } catch {
    return { ...item, aiWarning: 'AI summary unavailable; showing source-derived fallback.' };
  }
}

function cleanField(value, fallback, max) {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : fallback;
}

async function fetchApprovedArticleText(item) {
  if (!item.allowFullTextFetch || item.sourceType !== 'rss') return item;
  let source;
  try { source = new URL(item.sourceUrl); } catch { return item; }
  const permitted = (item.allowedArticleHosts || []).map((host) => String(host).toLowerCase().replace(/^www\./, ''));
  if (!permitted.includes(source.hostname.toLowerCase().replace(/^www\./, ''))) return item;
  const key = `article-text:${item.sourceUrl}`;
  const cached = await cacheGet(key);
  if (cached) return { ...item, sourceText: cached, summaryMode: 'publisher-article' };
  try {
    let currentUrl = source;
    let response;
    for (let redirectCount = 0; redirectCount < 4; redirectCount += 1) {
      if (!permitted.includes(currentUrl.hostname.toLowerCase().replace(/^www\./, '')) || currentUrl.protocol !== 'https:') return item;
      response = await fetch(currentUrl.href, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9' },
        signal: AbortSignal.timeout(7500),
        redirect: 'manual'
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      if (!location) return item;
      currentUrl = new URL(location, currentUrl);
    }
    if (!response?.ok || !String(response.headers.get('content-type') || '').includes('text/html')) return item;
    const html = await response.text();
    if (html.length > 2_500_000) return item;
    const articleMarkup = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/i)?.[0]
      || html.match(/<main\b[^>]*>[\s\S]*?<\/main>/i)?.[0]
      || html;
    const readable = stripHtml(articleMarkup).slice(0, MAX_AI_CHARS);
    if (readable.length < 450) return item;
    await cacheSet(key, readable, 12 * 60 * 60);
    return { ...item, sourceText: readable, summaryMode: 'publisher-article' };
  } catch {
    return item;
  }
}

async function withAiSummary(item) {
  const aiReady = Boolean(process.env.OPENAI_API_KEY) && String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false';
  if (aiReady && item.sourceType === 'rss' && item.allowFullTextFetch) item = await fetchApprovedArticleText(item);
  const sourceIsSubstantial = item.sourceType === 'wikipedia' || item.sourceText?.length >= 280;
  if (item.sourceText && sourceIsSubstantial && item.summaryMode !== 'headline-only') return aiSummarise(item);
  return item;
}

function fallbackWikiItem(seed, category, index = 0) {
  return {
    id: `wiki-${seed.id}`,
    title: seed.title,
    hook: seed.hook,
    gist: seed.fallbackGist,
    takeaways: [],
    category,
    categoryLabel: categoryLabel(category),
    period: seed.period,
    sourceLabel: 'Wikipedia (source link)',
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(seed.wikipediaTitle.replace(/ /g, '_'))}`,
    sourceDomain: 'wikipedia.org',
    publishedAt: null,
    imageUrl: '',
    emoji: seed.emoji || '🏛️',
    accent: seed.accent || 'coral',
    sourceLicense: 'Wikipedia content is generally available under CC BY-SA; check the individual page.',
    sourceType: 'wikipedia-fallback',
    summaryMode: 'fallback',
    readMoreLabel: 'Read the Wikipedia article',
    _sort: 0,
    _index: index
  };
}

async function fetchWikiBatch(offset, limit, category = 'history', { bypassCache = false } = {}) {
  const sourceBase = KNOWLEDGE_BASES[category] || KNOWLEDGE_BASES.history;
  const seeds = sourceBase.items.slice(offset, offset + limit);
  const settled = await Promise.allSettled(seeds.map((seed) => fetchWikiArticle(seed, category, { bypassCache })));
  return settled.map((result, index) => {
    if (result.status === 'fulfilled') return { ...result.value, _index: offset + index };
    return fallbackWikiItem(seeds[index], category, offset + index);
  });
}

async function collectRss(categories, { bypassCache = false } = {}) {
  const feeds = feedConfig.feeds.filter((feed) => feed.enabled && categories.includes(feed.category));
  const settled = await Promise.allSettled(feeds.map((feed) => fetchRssFeed(feed, { bypassCache })));
  return settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
}

async function collectGdelt(categories, { bypassCache = false } = {}) {
  const settled = await Promise.allSettled(categories.map((category) => fetchGdelt(category, { bypassCache })));
  return settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
}

export function deduplicate(items, categoryContext = 'all') {
  const seen = new Set();
  return items.filter((item) => {
    // Create a category-aware key to prevent same reel appearing in different categories
    // but allow it in 'all' feed only once
    const baseKey = item.sourceUrl || item.id || '';
    if (categoryContext === 'all') {
      // In 'all' feed, deduplicate globally by sourceUrl/id
      const globalKey = `global:${baseKey}`;
      if (seen.has(globalKey)) return false;
      seen.add(globalKey);
      return true;
    } else {
      // In category-specific feeds, allow reels that haven't appeared in THIS category
      // but also track globally for 'all' feed
      const categoryKey = `${categoryContext}:${baseKey}`;
      const globalKey = `global:${baseKey}`;
      const alreadyInCategory = seen.has(categoryKey);
      const alreadyGlobal = seen.has(globalKey);
      if (alreadyInCategory && alreadyGlobal) return false;
      if (!alreadyInCategory) seen.add(categoryKey);
      if (!alreadyGlobal) seen.add(globalKey);
      return true;
    }
  });
}

function publisherKey(item) {
  if (/^BBC(?:\b| ·)/i.test(item.sourceLabel || '')) return 'bbc';
  return item.sourceDomain || item.sourceLabel || item.sourceType || 'other';
}

export function interleaveSources(items) {
  const sources = new Map();
  for (const item of [...items].sort((a, b) => (b._sort || 0) - (a._sort || 0))) {
    const source = publisherKey(item);
    if (!sources.has(source)) sources.set(source, []);
    sources.get(source).push(item);
  }
  const queues = [...sources.values()];
  const mixed = [];
  while (queues.length) {
    for (let index = queues.length - 1; index >= 0; index -= 1) {
      const item = queues[index].shift();
      if (item) mixed.push(item);
      if (!queues[index].length) queues.splice(index, 1);
    }
  }
  return mixed;
}

export function interleaveAllCategories(items) {
  const byCategory = new Map();
  for (const item of items) {
    const category = item.category || 'discovery';
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category).push(item);
  }
  // Build per-category queues using interleaveSources to avoid publisher clustering
  const categoryQueues = new Map();
  for (const [cat, items] of byCategory.entries()) {
    categoryQueues.set(cat, interleaveSources(items));
  }
  const categories = ['history', 'science', 'discovery', 'sports', 'world', 'india', 'all']
    .filter((category) => categoryQueues.has(category))
    .map((category) => categoryQueues.get(category));
  const mixed = [];
  let nextCategory = 0;
  let lastPublisher = '';
  // Track global appearance to prevent too-frequent same-category jumps
  const recentCategories = [];
  while (categories.some((queue) => queue.length)) {
    let selected = -1;
    let selectedItem = -1;
    // Find a category that (1) has items, (2) hasn't been too recent, (3) doesn't repeat publisher
    for (let step = 0; step < categories.length; step += 1) {
      const index = (nextCategory + step) % categories.length;
      const queue = categories[index];
      if (queue.length === 0) continue;
      const itemIndex = queue.findIndex((item) => {
        const pubKey = publisherKey(item);
        // Don't repeat same publisher consecutively
        if (pubKey === lastPublisher) return false;
        // Don't show same category more than 2 times in a row
        const recentCount = recentCategories.filter(c => c === index).length;
        if (recentCount >= 2) return false;
        return true;
      });
      if (itemIndex >= 0) {
        selected = index;
        selectedItem = itemIndex;
        break;
      }
    }
    // Fallback: just take from any available category
    if (selected < 0) {
      for (let i = 0; i < categories.length; i++) {
        if (categories[i].length > 0) {
          selected = i;
          break;
        }
      }
      if (selected >= 0) {
        selectedItem = 0;
      }
    }
    if (selected < 0) break; // Safety: no categories have items
    const [item] = categories[selected].splice(selectedItem, 1);
    mixed.push(item);
    lastPublisher = publisherKey(item);
    // Track this category as "recent"
    recentCategories.unshift(selected);
    if (recentCategories.length > 3) recentCategories.pop();
    nextCategory = (selected + 1) % categories.length;
  }
  return mixed;
}

function getCategories(category) {
  if (category === 'all') return ['history', 'world', 'india', 'science', 'sports', 'discovery'];
  if (category === 'history') return ['history'];
  if (category === 'discovery') return ['discovery', 'science', 'history'];
  return [category];
}

async function buildItems(category, { includeStored = true, includeKnowledge = true, bypassCache = false } = {}) {
  const categories = getCategories(category);
  const hasCategoryKnowledge = Boolean(KNOWLEDGE_BASES[category]);
  const needWiki = includeKnowledge && (hasCategoryKnowledge || category === 'all' || category === 'discovery');
  const wikiCategory = category === 'all' ? 'history' : (hasCategoryKnowledge ? category : 'history');
  const wikiCount = KNOWLEDGE_BASES[wikiCategory]?.items.length || 0;
  const gdeltCategories = category === 'all' ? [...categories, 'all'] : categories;

  const tasks = [
    collectRss(categories, { bypassCache }),
    collectGdelt(gdeltCategories, { bypassCache })
  ];
  if (needWiki && wikiCount > 0) {
    tasks.push(fetchWikiBatch(0, wikiCount, wikiCategory, { bypassCache }));
  }

  const [results, archiveItems, generatedItems] = await Promise.all([
    Promise.allSettled(tasks),
    includeStored ? getArchivedReports(bundledArchive.items || []) : Promise.resolve([]),
    includeStored ? getGeneratedReels(bundledGenerated.items || []) : Promise.resolve([])
  ]);

  const liveItems = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  const archiveCategories = new Set(category === 'all' ? [...categories, 'all'] : categories);
  const filteredArchives = archiveItems
    .filter((item) => archiveCategories.has(item.category))
    .map((item) => ({ ...item, _sort: item.publishedAt ? new Date(item.publishedAt).getTime() : 0 }));
  const filteredGenerated = generatedItems
    .filter((item) => archiveCategories.has(item.category))
    .map((item) => ({ ...item, _sort: item.generatedAt ? new Date(item.generatedAt).getTime() : 0 }));

  const items = [
    ...liveItems,
    ...filteredGenerated,
    ...filteredArchives
  ];

  // Use category-aware deduplication so reels don't repeat across categories
  // When category is 'all', each reel appears only once total;
  // when category-specific, reels can appear in their natural category + 'all'
  let merged = deduplicate(items, category);
  if (category === 'history') {
    const knowledgeItems = merged.filter((item) => item.sourceType?.startsWith('wikipedia') || item.sourceType === 'ai-knowledge')
      .sort((a, b) => (a._index ?? 9999) - (b._index ?? 9999));
    const external = merged.filter((item) => !item.sourceType?.startsWith('wikipedia') && item.sourceType !== 'ai-knowledge')
      .sort((a, b) => (b._sort || 0) - (a._sort || 0));
    // Interleave 2 deep knowledge lessons with 1 fresh history publication preview.
    const interleaved = [];
    let kIdx = 0;
    let eIdx = 0;
    while (kIdx < knowledgeItems.length || eIdx < external.length) {
      for (let count = 0; count < 2 && kIdx < knowledgeItems.length; count += 1) interleaved.push(knowledgeItems[kIdx++]);
      if (eIdx < external.length) interleaved.push(external[eIdx++]);
      if (kIdx >= knowledgeItems.length && eIdx < external.length) {
        interleaved.push(...external.slice(eIdx));
        break;
      }
    }
    merged = interleaved;
  } else if (category === 'all') {
    merged = interleaveAllCategories(merged);
  } else {
    // Keep AI-generated knowledge cards interspersed smoothly among fresh category stories
    const knowledge = merged.filter((item) => item.sourceType === 'ai-knowledge' || item.sourceType?.startsWith('wikipedia'));
    const news = interleaveSources(merged.filter((item) => item.sourceType !== 'ai-knowledge' && !item.sourceType?.startsWith('wikipedia')));
    const combined = [];
    let k = 0;
    let n = 0;
    while (k < knowledge.length || n < news.length) {
      for (let c = 0; c < 3 && n < news.length; c += 1) combined.push(news[n++]);
      if (k < knowledge.length) combined.push(knowledge[k++]);
      if (n >= news.length && k < knowledge.length) {
        combined.push(...knowledge.slice(k));
        break;
      }
    }
    merged = combined;
  }
  return merged;
}

async function getCategoryFeed(category, { bypassCache = false } = {}) {
  const cacheKey = `feedlist:v2:${category}`;
  if (!bypassCache) {
    const cached = await cacheGet(cacheKey);
    if (Array.isArray(cached) && cached.length) return cached;
  }
  const built = await buildItems(category, { bypassCache });
  await cacheSet(cacheKey, built, 300);
  return built;
}

async function findReelById(id) {
  if (!id) return null;
  for (const [cat, base] of Object.entries(KNOWLEDGE_BASES)) {
    const seed = (base.items || []).find((item) => `wiki-${item.id}` === id || item.id === id);
    if (seed) {
      try {
        return await fetchWikiArticle(seed, cat);
      } catch {
        return fallbackWikiItem(seed, cat, 0);
      }
    }
  }
  const [generated, archived] = await Promise.all([
    getGeneratedReels(bundledGenerated.items || []),
    getArchivedReports(bundledArchive.items || [])
  ]);
  const storedHit = generated.find((item) => item.id === id) || archived.find((item) => item.id === id);
  if (storedHit) return storedHit;

  const feed = await getCategoryFeed('all');
  return feed.find((item) => item.id === id) || null;
}

function publicItem(item) {
  const { sourceText, _sort, _feedId, _index, allowFullTextFetch, allowedArticleHosts, ...safe } = item;
  return safe;
}

function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] || '' : String(v || '');
  }
  return '';
}

function parseJsonBody(body) {
  if (!body) return null;
  if (typeof body === 'object') return body;
  try { return JSON.parse(String(body)); } catch { return null; }
}

export async function handleFeedRequest(url, headers = new Headers(), options = {}) {
  const ctx = createRequestContext(headers, url.pathname || '/api/feed');
  const method = String(options.method || 'GET').toUpperCase();
  const action = url.searchParams.get('action') || '';
  const clientIp = options.clientIp || getClientIp(headers);
  const entitlements = resolveEntitlements(headers);
  const isAdmin = validArchiveToken(headers);

  const responseHeaders = {
    'X-Trace-Id': ctx.traceId,
    traceparent: ctx.traceparent
  };

  const finish = (status, body, extraHeaders = {}) => {
    const durationMs = Math.round(ctx.elapsedMs() * 100) / 100;
    recordRequestMetrics(durationMs, status);
    log(status >= 500 ? 'error' : 'info', 'api_request', {
      traceId: ctx.traceId,
      method,
      action: action || 'feed',
      status,
      durationMs,
      role: entitlements.role,
      spans: ctx.spans
    });
    return { status, headers: { ...responseHeaders, ...extraHeaders }, body };
  };

  // Rate limiting (admin sync endpoints skip public IP throttling)
  if (!isAdmin) {
    const expensive = ['wiki-search', 'wiki-one'].includes(action);
    const rate = await checkRateLimit(
      `${expensive ? 'search' : 'feed'}:${clientIp}`,
      expensive ? 35 : 120,
      60
    );
    responseHeaders['X-RateLimit-Limit'] = String(rate.limit);
    responseHeaders['X-RateLimit-Remaining'] = String(rate.remaining);
    responseHeaders['X-RateLimit-Reset'] = String(rate.resetInSec);
    if (!rate.allowed) {
      return finish(429, { error: 'Slow down a moment—too many requests. Try again shortly.' }, {
        'Retry-After': String(rate.resetInSec)
      });
    }
  }

  // Protected operator / CI sync routes
  if (['archive-snapshot', 'archive-sync', 'generate-sync', 'backup-export', 'metrics'].includes(action) && !isAdmin) {
    return finish(401, { error: 'Unauthorized.' });
  }

  if (url.searchParams.get('fresh') === '1' && isAdmin) {
    await cacheClearAll();
  }
  const bypassCache = url.searchParams.get('fresh') === '1';

  if (action === 'health') {
    const [generated, archived, genState] = await Promise.all([
      getGeneratedReels(bundledGenerated.items || []),
      getArchivedReports(bundledArchive.items || []),
      getGenerationState(bundledGenState)
    ]);
    return finish(200, {
      ok: true,
      aiEnabled: Boolean(process.env.OPENAI_API_KEY) && String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false',
      redisConnected: isRedisConfigured(),
      categories: CATEGORIES,
      sourcesConfigured: new Set(feedConfig.feeds.filter((feed) => feed.enabled).map((feed) => feed.id)).size + (feedConfig.gdelt.enabled ? 1 : 0),
      knowledgeBaseItems: Object.values(KNOWLEDGE_BASES).reduce((count, base) => count + base.items.length, 0) + generated.length,
      archivedItems: archived.length,
      lastGeneratedAt: genState?.updatedAt || null,
      latencyMs: getMetricsSnapshot().latencyMs,
      generatedAt: new Date().toISOString()
    });
  }

  if (action === 'books') {
    return handleBooksRequest(url);
  }

  if (action === 'entitlements') {
    return finish(200, {
      role: entitlements.role,
      tier: entitlements.tier,
      permissions: entitlements.permissions,
      limits: entitlements.limits
    });
  }

  if (action === 'metrics') {
    return finish(200, {
      metrics: getMetricsSnapshot(),
      breakers: getAllBreakerStatuses(),
      redisConnected: isRedisConfigured(),
      generatedAt: new Date().toISOString()
    });
  }

  if (action === 'backup-export') {
    const [archived, generated, genState] = await Promise.all([
      getArchivedReports(bundledArchive.items || []),
      getGeneratedReels(bundledGenerated.items || []),
      getGenerationState(bundledGenState)
    ]);
    return finish(200, {
      exportedAt: new Date().toISOString(),
      redisConnected: isRedisConfigured(),
      archive: { count: archived.length, items: archived },
      generated: { count: generated.length, items: generated, state: genState }
    });
  }

  if (action === 'reel') {
    const id = (url.searchParams.get('id') || '').trim().slice(0, 140);
    if (!id) return finish(400, { error: 'A reel id is required.' });
    const found = await ctx.trace('find_reel', () => findReelById(id));
    if (!found) return finish(404, { error: 'This Curio post is no longer available.' });
    const summarised = await withAiSummary(found);
    return finish(200, { item: publicItem(summarised) });
  }

  if (action === 'wiki-search') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
    if (q.length < 2) return finish(400, { error: 'Enter at least two characters.' });
    const searchUrl = new URL('https://en.wikipedia.org/w/rest.php/v1/search/page');
    searchUrl.searchParams.set('q', q);
    searchUrl.searchParams.set('limit', '8');
    try {
      const result = await ctx.trace('wiki_search', () =>
        getBreaker('wikipedia', { failureThreshold: 5, cooldownMs: 45_000 })
          .execute(() => fetchJson(searchUrl.href))
      );
      return finish(200, {
        results: (result.pages || []).map((page) => ({
          title: page.title,
          description: page.description || '',
          excerpt: stripHtml(page.excerpt || ''),
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.key || page.title.replace(/ /g, '_'))}`,
          thumbnail: optimizeWikimediaImage(page.thumbnail?.url ? `https:${page.thumbnail.url.replace(/^https?:/, '')}` : '', 240)
        }))
      });
    } catch {
      return finish(502, { error: 'Wikipedia search is temporarily unavailable.' });
    }
  }

  if (action === 'wiki-one') {
    const title = (url.searchParams.get('title') || '').trim().slice(0, 180);
    if (!title) return finish(400, { error: 'A Wikipedia page title is required.' });
    const seed = {
      id: `search-${hash(title)}`,
      title,
      wikipediaTitle: title,
      period: 'Wikipedia discovery',
      hook: 'A fresh topic to explore from open knowledge.',
      fallbackGist: 'Open the source article to explore this subject.',
      emoji: '🔎',
      accent: 'blue'
    };
    try {
      const result = await ctx.trace('wiki_one', () => fetchWikiArticle(seed, 'discovery', { bypassCache }));
      const summarised = await withAiSummary(result);
      return finish(200, { item: publicItem(summarised) });
    } catch (error) {
      return finish(502, { error: `Could not load the Wikipedia page: ${error.message}` });
    }
  }

  if (action === 'archive-snapshot') {
    const snapshot = await buildItems('all', { includeStored: false, includeKnowledge: false, bypassCache: true });
    return finish(200, {
      items: snapshot.filter((item) => item.sourceType === 'rss' || item.sourceType === 'gdelt').map(publicItem),
      generatedAt: new Date().toISOString()
    });
  }

  if (action === 'archive-sync') {
    if (method !== 'POST') return finish(405, { error: 'Use POST for archive-sync.' }, { Allow: 'POST' });
    const idemKey = getHeader(headers, 'idempotency-key').trim().slice(0, 128);
    const replay = await getIdempotentResult('archive-sync', idemKey);
    if (replay) return finish(200, { ...replay, idempotentReplay: true });

    const body = parseJsonBody(options.body);
    let incoming = Array.isArray(body?.items) ? body.items : null;
    if (!incoming) {
      const snapshot = await ctx.trace('archive_snapshot', () =>
        buildItems('all', { includeStored: false, includeKnowledge: false, bypassCache: true })
      );
      incoming = snapshot.filter((item) => item.sourceType === 'rss' || item.sourceType === 'gdelt').map(publicItem);
    }
    const summary = await upsertArchivedReports(incoming, bundledArchive.items || []);
    await cacheClearAll();
    const responseBody = { ok: true, ...summary };
    await setIdempotentResult('archive-sync', idemKey, responseBody);
    return finish(200, responseBody);
  }

  if (action === 'generate-sync') {
    if (method !== 'POST') return finish(405, { error: 'Use POST for generate-sync.' }, { Allow: 'POST' });
    const idemKey = getHeader(headers, 'idempotency-key').trim().slice(0, 128);
    const replay = await getIdempotentResult('generate-sync', idemKey);
    if (replay) return finish(200, { ...replay, idempotentReplay: true });

    const body = parseJsonBody(options.body);
    const incoming = Array.isArray(body?.items) ? body.items : [];
    const stateUpdate = body?.state && typeof body.state === 'object' ? body.state : null;
    if (!incoming.length && !stateUpdate) {
      return finish(400, { error: 'Provide items or state to sync.' });
    }
    const summary = await appendGeneratedReels(incoming, bundledGenerated.items || [], stateUpdate);
    await cacheClearAll();
    const responseBody = { ok: true, ...summary };
    await setIdempotentResult('generate-sync', idemKey, responseBody);
    return finish(200, responseBody);
  }

  const categoryParam = (url.searchParams.get('category') || 'all').toLowerCase();
  const category = CATEGORIES.includes(categoryParam) ? categoryParam : 'all';
  const offset = Math.max(0, Math.min(5000, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0));
  const limit = Math.max(1, Math.min(16, Number.parseInt(url.searchParams.get('limit') || '8', 10) || 8));

  const allItems = await ctx.trace('build_feed', () => getCategoryFeed(category, { bypassCache }), { category });
  const sliced = allItems.slice(offset, offset + limit);
  const summarised = await ctx.trace('ai_summaries', () => Promise.all(sliced.map((item) => withAiSummary(item))));

  return finish(200, {
    category,
    items: summarised.map(publicItem),
    offset,
    limit,
    hasMore: allItems.length > offset + limit,
    totalAvailable: allItems.length,
    aiEnabled: Boolean(process.env.OPENAI_API_KEY) && String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false',
    entitlements: { role: entitlements.role, tier: entitlements.tier, limits: entitlements.limits },
    generatedAt: new Date().toISOString(),
    attribution: category === 'all' ? 'News discovery metadata includes GDELT DOC 2.0. Publisher articles remain on their original websites.' : undefined
  });
}
