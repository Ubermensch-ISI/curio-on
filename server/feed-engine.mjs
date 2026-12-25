import knowledgeBase from '../knowledge-base/history.json' with { type: 'json' };
import archivedReports from '../data/report-archive.json' with { type: 'json' };
import generatedKnowledge from '../knowledge-base/generated.json' with { type: 'json' };
import feedConfig from '../config/feeds.json' with { type: 'json' };
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

// Load a local .env without a dependency. Hosting providers should use their Environment Variables UI.
try {
  // Synchronous local .env loading avoids top-level await, keeping the shared engine
  // bundle-compatible with Netlify's CommonJS function packaging.
  const localEnv = readFileSync(new URL('../.env', import.meta.url), 'utf8');
  for (const line of localEnv.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch { /* .env is optional; production secrets come from the host environment */ }

const KNOWLEDGE_BASES = { history: knowledgeBase };
const cache = new Map();
const DEFAULT_TTL = Math.max(60, Number(process.env.CURIO_CACHE_SECONDS || 1800));
const MAX_AI_CHARS = Math.max(4000, Number(process.env.CURIO_MAX_AI_SOURCE_CHARS || 26000));
const SITE_NAME = (process.env.CURIO_SITE_NAME || 'Curio').replace(/[^a-z0-9 _-]/gi, '').trim() || 'Curio';
const USER_AGENT = `${SITE_NAME}/1.0 (open-knowledge reader; contact: ${process.env.CURIO_CONTACT_EMAIL || 'set-CURIO_CONTACT_EMAIL'})`;
const CATEGORIES = ['all', 'history', 'science', 'world', 'india', 'sports', 'discovery'];

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry || entry.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}
function cacheSet(key, value, seconds = DEFAULT_TTL) {
  cache.set(key, { value, expiresAt: Date.now() + seconds * 1000 });
  if (cache.size > 250) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  return value;
}

function stripHtml(input = '') {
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

function decodeEntities(text = '') {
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

function parseRss(xml, feed) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[^>]*>[\s\S]*?<\/\1>/gi)].map((match) => match[0]);
  return blocks.map((block, index) => {
    const atomLink = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i)?.[1] || '';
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

function hash(value) {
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

function categoryLabel(category) {
  return ({ history: 'History', science: 'Science & tech', world: 'World', india: 'India', sports: 'Sports', discovery: 'Discovery', all: 'For you' })[category] || 'Discovery';
}
function emojiFor(category) {
  return ({ history: '🏺', science: '🔭', world: '🌍', india: '🇮🇳', sports: '🏆', discovery: '✨' })[category] || '✨';
}
function accentFor(category) {
  return ({ history: 'coral', science: 'blue', world: 'lilac', india: 'saffron', sports: 'mint', discovery: 'sunshine' })[category] || 'coral';
}

async function fetchText(url, timeoutMs = 9000) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/rss+xml, application/atom+xml, application/json, text/html;q=0.9, */*;q=0.8' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return response.text();
}
async function fetchJson(url, timeoutMs = 8000) {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
  return response.json();
}

async function fetchWikiArticle(seed, category = 'history') {
  const key = `wiki:${category}:${seed.id}:${seed.wikipediaTitle}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const encoded = encodeURIComponent(seed.wikipediaTitle.replace(/ /g, '_'));
  const [pageResult, summaryResult] = await Promise.allSettled([
    fetchJson(`https://en.wikipedia.org/w/rest.php/v1/page/${encoded}/with_html`, 6500),
    fetchJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`, 6500)
  ]);
  if (pageResult.status !== 'fulfilled') throw pageResult.reason;
  const page = pageResult.value;
  const summary = summaryResult.status === 'fulfilled' ? summaryResult.value : {};
  const html = page.html || '';
  const fullArticleText = stripHtml(html);
  const text = fullArticleText.slice(0, MAX_AI_CHARS);
  if (!text) throw new Error(`No readable content returned for ${seed.wikipediaTitle}`);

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
    // A Wikipedia revision timestamp is not an article publication date. Keep it out of the feed date.
    publishedAt: null,
    imageUrl: summary.thumbnail?.source || summary.originalimage?.source || '',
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

async function fetchRssFeed(feed) {
  const key = `rss:${feed.id}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  const xml = await fetchText(feed.url, 8000);
  const items = parseRss(xml, feed).slice(0, 30);
  return cacheSet(key, items, Math.min(DEFAULT_TTL, 900));
}

async function fetchGdelt(category) {
  if (!feedConfig.gdelt?.enabled || !feedConfig.gdelt?.queries?.[category]) return [];
  const key = `gdelt:${category}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  const url = new URL(feedConfig.gdelt.endpoint);
  url.searchParams.set('query', feedConfig.gdelt.queries[category]);
  url.searchParams.set('mode', 'ArtList');
  url.searchParams.set('format', 'json');
  url.searchParams.set('maxrecords', String(feedConfig.gdelt.maxrecords || 20));
  url.searchParams.set('timespan', feedConfig.gdelt.timespan || '3d');
  url.searchParams.set('sort', 'DateDesc');
  try {
    const result = await fetchJson(url.href, 10000);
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
        hook: 'A developing story from the wider news landscape.',
        gist: 'Curio has the headline and publisher link from the GDELT news index. Open the original report for its full context; no article text is reproduced here.',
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
  } catch (error) {
    return [];
  }
}

const AI_SYSTEM_PROMPT = `You are Curio's factual learning editor. Turn source material into a compact mobile learning reel. Use only facts supported by the supplied source text. Do not add details from memory, speculate, sensationalise, or invent numbers, quotes, causal claims, or dates. If the source is ambiguous, preserve that uncertainty. Return valid JSON only with keys: title (string, concise), hook (string, curiosity-provoking but factual, max 22 words), gist (string, 45-75 words), takeaways (array of exactly 3 short strings), readMore (string, short CTA). Write in clear, engaging international English. Do not use clickbait or emojis.`;

async function aiSummarise(item) {
  const apiKey = process.env.OPENAI_API_KEY;
  const enabled = String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false';
  if (!enabled || !apiKey || !item.sourceText || item.summaryMode === 'headline-only') return item;

  const cacheKey = `ai:${item.id}:${hash(item.sourceText.slice(0, 1200))}`;
  const cached = cacheGet(cacheKey);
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
  try {
    let response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(22000)
    });
    if (!response.ok && [400, 404, 422].includes(response.status)) {
      delete payload.response_format;
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(22000)
      });
    }
    if (!response.ok) throw new Error(`AI provider returned ${response.status}`);
    const data = await response.json();
    const raw = data.choices?.[0]?.message?.content || '';
    const jsonText = raw.match(/\{[\s\S]*\}/)?.[0];
    if (!jsonText) throw new Error('AI provider returned no JSON object');
    const summary = JSON.parse(jsonText);
    const output = {
      title: cleanField(summary.title, item.title, 100),
      hook: cleanField(summary.hook, item.hook, 170),
      gist: cleanField(summary.gist, item.gist, 650),
      takeaways: Array.isArray(summary.takeaways) ? summary.takeaways.slice(0, 3).map((x) => cleanField(x, '', 150)).filter(Boolean) : item.takeaways,
      readMoreLabel: cleanField(summary.readMore, item.readMoreLabel, 60),
      aiGenerated: true,
      aiModel: model
    };
    cacheSet(cacheKey, output, 12 * 60 * 60);
    return { ...item, ...output };
  } catch (error) {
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
  const cached = cacheGet(key);
  if (cached) return { ...item, sourceText: cached, summaryMode: 'publisher-article' };
  try {
    let currentUrl = source;
    let response;
    for (let redirectCount = 0; redirectCount < 4; redirectCount += 1) {
      if (!permitted.includes(currentUrl.hostname.toLowerCase().replace(/^www\./, '')) || currentUrl.protocol !== 'https:') return item;
      response = await fetch(currentUrl.href, {
        headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html,application/xhtml+xml;q=0.9' },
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
    cacheSet(key, readable, 12 * 60 * 60);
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

async function fetchWikiBatch(offset, limit, category = 'history') {
  const sourceBase = KNOWLEDGE_BASES[category] || KNOWLEDGE_BASES.history;
  const seeds = sourceBase.items.slice(offset, offset + limit);
  const settled = await Promise.allSettled(seeds.map((seed) => fetchWikiArticle(seed, category)));
  return settled.map((result, index) => {
    if (result.status === 'fulfilled') return { ...result.value, _index: offset + index };
    const seed = seeds[index];
    return {
      id: `wiki-fallback-${seed.id}`,
      title: seed.title,
      hook: seed.hook,
      gist: seed.fallbackGist,
      takeaways: [],
      category, categoryLabel: categoryLabel(category), period: seed.period,
      sourceLabel: 'Wikipedia (source link)',
      sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(seed.wikipediaTitle.replace(/ /g, '_'))}`,
      sourceDomain: 'wikipedia.org', publishedAt: null, imageUrl: '',
      emoji: seed.emoji || '🏛️', accent: seed.accent || 'coral',
      sourceLicense: 'Wikipedia content is generally available under CC BY-SA; check the individual page.',
      sourceType: 'wikipedia-fallback', summaryMode: 'fallback',
      readMoreLabel: 'Read the Wikipedia article', _sort: 0, _index: offset + index
    };
  });
}

async function collectRss(categories) {
  const feeds = feedConfig.feeds.filter((feed) => feed.enabled && categories.includes(feed.category));
  const settled = await Promise.allSettled(feeds.map((feed) => fetchRssFeed(feed)));
  return settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
}

async function collectGdelt(categories) {
  const settled = await Promise.allSettled(categories.map((category) => fetchGdelt(category)));
  return settled.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
}

function deduplicate(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.sourceUrl || item.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function publisherKey(item) {
  if (/^BBC(?:\b| ·)/i.test(item.sourceLabel || '')) return 'bbc';
  return item.sourceDomain || item.sourceLabel || item.sourceType || 'other';
}

function interleaveSources(items) {
  const sources = new Map();
  for (const item of items.sort((a, b) => (b._sort || 0) - (a._sort || 0))) {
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

function interleaveAllCategories(items) {
  const byCategory = new Map();
  for (const item of items) {
    const category = item.category || 'discovery';
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category).push(item);
  }
  const categories = ['history', 'sports', 'discovery', 'science', 'world', 'india', 'all']
    .filter((category) => byCategory.has(category))
    .map((category) => interleaveSources(byCategory.get(category)));
  const mixed = [];
  let nextCategory = 0;
  let lastPublisher = '';
  while (categories.some((queue) => queue.length)) {
    let selected = -1;
    let selectedItem = -1;
    for (let step = 0; step < categories.length; step += 1) {
      const index = (nextCategory + step) % categories.length;
      const itemIndex = categories[index].findIndex((item) => publisherKey(item) !== lastPublisher);
      if (itemIndex >= 0) {
        selected = index;
        selectedItem = itemIndex;
        break;
      }
    }
    if (selected < 0) {
      selected = categories.findIndex((queue) => queue.length);
      selectedItem = 0;
    }
    const [item] = categories[selected].splice(selectedItem, 1);
    mixed.push(item);
    lastPublisher = publisherKey(item);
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

async function buildItems(category, offset, limit, { includeStored = true, includeKnowledge = true } = {}) {
  const categories = getCategories(category);
  const hasCategoryKnowledge = Boolean(KNOWLEDGE_BASES[category]);
  const needWiki = includeKnowledge && (hasCategoryKnowledge || category === 'all' || category === 'discovery');
  const wikiCategory = category === 'all' ? 'history' : (hasCategoryKnowledge ? category : 'history');
  const wikiCount = KNOWLEDGE_BASES[wikiCategory]?.items.length || 0;
  const wikiLimit = needWiki
    ? category === 'all' ? wikiCount : Math.min(wikiCount, category === 'history' ? limit : 3)
    : 0;
  const wikiOffset = category === 'all' ? 0 : category === wikiCategory ? offset : 0;
  const gdeltCategories = category === 'all' ? [...categories, 'all'] : categories;
  const tasks = [collectRss(categories), collectGdelt(gdeltCategories)];
  if (needWiki && wikiLimit > 0) {
    const fetchLimit = category === 'all' ? wikiLimit : Math.min(wikiLimit, limit);
    tasks.push(fetchWikiBatch(wikiOffset, fetchLimit, wikiCategory));
  }
  const results = await Promise.allSettled(tasks);
  const liveItems = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  const archiveCategories = new Set(category === 'all' ? [...categories, 'all'] : categories);
  const archiveItems = includeStored ? (archivedReports.items || []).filter((item) => archiveCategories.has(item.category)) : [];
  const generatedItems = includeStored ? (generatedKnowledge.items || []).filter((item) => archiveCategories.has(item.category)) : [];
  const items = [
    ...liveItems,
    ...archiveItems.map((item) => ({ ...item, _sort: item.publishedAt ? new Date(item.publishedAt).getTime() : 0 })),
    ...generatedItems.map((item) => ({ ...item, _sort: item.publishedAt ? new Date(item.publishedAt).getTime() : 0 }))
  ];
  let merged = deduplicate(items);
  if (category === 'history') {
    const wiki = merged.filter((item) => item.sourceType?.startsWith('wikipedia'))
      .sort((a, b) => (a._index || 0) - (b._index || 0));
    const external = merged.filter((item) => !item.sourceType?.startsWith('wikipedia'))
      .sort((a, b) => (b._sort || 0) - (a._sort || 0));
    // Mix two curated lessons with one fresh publication preview so History feels like a living feed.
    const interleaved = [];
    let wikiIndex = 0;
    let externalIndex = 0;
    while (wikiIndex < wiki.length || externalIndex < external.length) {
      for (let count = 0; count < 2 && wikiIndex < wiki.length; count += 1) interleaved.push(wiki[wikiIndex++]);
      if (externalIndex < external.length) interleaved.push(external[externalIndex++]);
      if (wikiIndex >= wiki.length && externalIndex < external.length) {
        interleaved.push(...external.slice(externalIndex));
        break;
      }
    }
    merged = interleaved;
  } else if (category === 'all') {
    merged = interleaveAllCategories(merged);
  } else {
    merged.sort((a, b) => (b._sort || 0) - (a._sort || 0));
  }
  return merged;
}

function publicItem(item) {
  const { sourceText, _sort, _feedId, _index, allowFullTextFetch, allowedArticleHosts, ...safe } = item;
  return safe;
}

function validArchiveToken(headers) {
  const expected = process.env.CURIO_ARCHIVE_TOKEN || '';
  const authorization = headers.get?.('authorization') || headers.authorization || headers.Authorization || '';
  const supplied = authorization.replace(/^Bearer\s+/i, '');
  if (!expected || !supplied) return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

export async function handleFeedRequest(url, headers = new Headers()) {
  const categoryParam = (url.searchParams.get('category') || 'all').toLowerCase();
  const category = CATEGORIES.includes(categoryParam) ? categoryParam : 'all';
  const offset = Math.max(0, Math.min(5000, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0));
  const limit = Math.max(1, Math.min(16, Number.parseInt(url.searchParams.get('limit') || '8', 10) || 8));
  const action = url.searchParams.get('action') || '';

  if (action === 'archive-snapshot' && !validArchiveToken(headers)) {
    return { status: 401, body: { error: 'Unauthorized.' } };
  }
  if (url.searchParams.get('fresh') === '1') cache.clear();

  if (action === 'health') {
    return {
      status: 200,
      body: {
        ok: true,
        aiEnabled: Boolean(process.env.OPENAI_API_KEY) && String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false',
        categories: CATEGORIES,
        sourcesConfigured: new Set(feedConfig.feeds.filter((feed) => feed.enabled).map((feed) => feed.id)).size + (feedConfig.gdelt.enabled ? 1 : 0),
        knowledgeBaseItems: Object.values(KNOWLEDGE_BASES).reduce((count, base) => count + base.items.length, 0) + (generatedKnowledge.items || []).length,
        generatedAt: new Date().toISOString()
      }
    };
  }

  if (action === 'wiki-search') {
    const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
    if (q.length < 2) return { status: 400, body: { error: 'Enter at least two characters.' } };
    const searchUrl = new URL('https://en.wikipedia.org/w/rest.php/v1/search/page');
    searchUrl.searchParams.set('q', q);
    searchUrl.searchParams.set('limit', '8');
    try {
      const result = await fetchJson(searchUrl.href);
      return { status: 200, body: { results: (result.pages || []).map((page) => ({ title: page.title, description: page.description || '', excerpt: stripHtml(page.excerpt || ''), url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.key || page.title.replace(/ /g, '_'))}`, thumbnail: page.thumbnail?.url || '' })) } };
    } catch (error) {
      return { status: 502, body: { error: 'Wikipedia search is temporarily unavailable.' } };
    }
  }

  if (action === 'wiki-one') {
    const title = (url.searchParams.get('title') || '').trim().slice(0, 180);
    if (!title) return { status: 400, body: { error: 'A Wikipedia page title is required.' } };
    const seed = { id: `search-${hash(title)}`, title, wikipediaTitle: title, period: 'Wikipedia discovery', hook: 'A new topic to explore.', fallbackGist: 'Open the source article to explore this subject.', emoji: '🔎', accent: 'blue' };
    try {
      const result = await fetchWikiArticle(seed, 'discovery');
      const summarised = await withAiSummary(result);
      return { status: 200, body: { item: publicItem(summarised) } };
    } catch (error) {
      return { status: 502, body: { error: `Could not load the Wikipedia page: ${error.message}` } };
    }
  }

  if (action === 'archive-snapshot') {
    const snapshot = await buildItems('all', 0, 16, { includeStored: false, includeKnowledge: false });
    return {
      status: 200,
      body: {
        items: snapshot.filter((item) => item.sourceType === 'rss' || item.sourceType === 'gdelt').map(publicItem),
        generatedAt: new Date().toISOString()
      }
    };
  }

  const cacheKey = `feed:${category}:${offset}:${limit}`;
  const cached = cacheGet(cacheKey);
  if (cached) return { status: 200, body: cached };

  const allItems = await buildItems(category, category === 'history' ? 0 : offset, Math.max(limit + offset, 1));
  let sliced;
  if (category === 'history') {
    // The knowledge base is a sequential course; page it independently from external history feeds.
    const wiki = allItems.filter((item) => item.sourceType?.startsWith('wikipedia'));
    const external = allItems.filter((item) => !item.sourceType?.startsWith('wikipedia'));
    const primary = [...wiki, ...external];
    sliced = primary.slice(offset, offset + limit);
  } else {
    sliced = allItems.slice(offset, offset + limit);
  }
  const summarised = await Promise.all(sliced.map((item) => withAiSummary(item)));
  const response = {
    category,
    items: summarised.map(publicItem),
    offset,
    limit,
    hasMore: allItems.length > offset + limit || (Boolean(KNOWLEDGE_BASES[category]) && offset + limit < KNOWLEDGE_BASES[category].items.length),
    totalAvailable: allItems.length,
    aiEnabled: Boolean(process.env.OPENAI_API_KEY) && String(process.env.AI_SUMMARIES_ENABLED ?? 'true').toLowerCase() !== 'false',
    generatedAt: new Date().toISOString(),
    attribution: category === 'all' ? 'News discovery metadata includes GDELT DOC 2.0. Publisher articles remain on their original websites.' : undefined
  };
  cacheSet(cacheKey, response, 300);
  return { status: 200, body: response };
}
