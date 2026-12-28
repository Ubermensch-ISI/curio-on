import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isQuotaExceeded, localDateKey, runGeneration, TOPIC_POOL, validateCard } from './generate-knowledge.mjs';

test('local generation date follows India time', () => {
  assert.equal(localDateKey(new Date('2026-12-25T18:31:00Z')), '2026-12-26');
});

test('topic pool spans broad non-history subjects', () => {
  const categories = new Set(TOPIC_POOL.map((t) => t.category));
  assert.ok(categories.has('science'));
  assert.ok(categories.has('discovery'));
  assert.ok(categories.has('world'));
  assert.ok(categories.has('india'));
  assert.ok(categories.has('sports'));
  assert.ok(categories.has('history'));
});

test('quota and rate-limit responses pause generation', () => {
  assert.equal(isQuotaExceeded(429), true);
  assert.equal(isQuotaExceeded(403, 'RESOURCE_EXHAUSTED: daily quota exceeded'), true);
  assert.equal(isQuotaExceeded(403, 'API key is invalid'), false);
  assert.equal(isQuotaExceeded(500, 'Internal server error'), false);
});

test('generated reels must fill every placeholder with three takeaways', () => {
  const card = {
    title: 'A title',
    hook: 'A factual hook.',
    gist: 'A concise source-grounded summary.',
    takeaways: ['One', 'Two', 'Three'],
    period: 'Ancient history'
  };
  assert.deepEqual(validateCard(card), card);
  assert.throws(() => validateCard({ ...card, takeaways: ['Only one'] }), /required reel template fields/);
  assert.throws(() => validateCard({ ...card, gist: ' ' }), /required reel template fields/);
});

test('generation saves thumbnails, category emoji, and uses sroffset pagination', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'curio-gemini-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = {
    knowledgePath: join(directory, 'generated.json'),
    statePath: join(directory, 'generation-state.json'),
    templatePath: fileURLToPath(new URL('../knowledge-base/reel-template.json', import.meta.url))
  };
  const card = {
    title: 'Exoplanet Atmospheres',
    hook: 'How do telescopes read the air of planets light-years away?',
    gist: 'A source-grounded summary of transmission spectroscopy.',
    takeaways: ['Starlight filters through atmospheres', 'Spectra reveal molecules', 'Infrared widens detection'],
    period: 'Modern astrophysics'
  };
  const current = new Date('2026-12-26T18:59:00Z');
  await writeFile(paths.statePath, JSON.stringify({
    version: 1,
    timezone: 'Asia/Kolkata',
    lastRunDate: '2026-12-27',
    lastOutcome: 'window-ended',
    generatedToday: 0
  }));
  let sawTemplate = false;
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === 'en.wikipedia.org' && url.searchParams.get('list') === 'search') {
      return Response.json({ query: { search: [{ title: 'Unique test page', pageid: 123 }] } });
    }
    if (url.hostname === 'en.wikipedia.org') {
      return Response.json({
        query: {
          pages: {
            123: {
              extract: 'Source fact. '.repeat(80),
              fullurl: 'https://en.wikipedia.org/wiki/Unique_test_page',
              lastrevid: 5,
              thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Test.jpg/720px-Test.jpg' }
            }
          }
        }
      });
    }
    sawTemplate = JSON.parse(options.body).contents[0].parts[0].text.includes('{{takeaway_1}}');
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(card) }] } }] });
  };

  await runGeneration({
    apiKey: 'test-key',
    remoteFeedUrl: '',
    remoteToken: '',
    fetchImpl,
    now: () => current,
    sleep: async () => {},
    paths
  });

  const saved = JSON.parse(await readFile(paths.knowledgePath, 'utf8'));
  assert.equal(sawTemplate, true);
  assert.equal(saved.items[0].title, card.title);
  assert.equal(saved.items[0].takeaways.length, 3);
  assert.equal(saved.items[0].category, 'science');
  assert.equal(saved.items[0].emoji, '🔭');
  assert.match(saved.items[0].imageUrl, /720px-Test\.jpg/);
  assert.equal(JSON.parse(await readFile(paths.statePath, 'utf8')).lastOutcome, 'no-new-pages');
});

test('a Gemini quota response is saved as a daily pause', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'curio-gemini-quota-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = {
    knowledgePath: join(directory, 'generated.json'),
    statePath: join(directory, 'generation-state.json'),
    templatePath: fileURLToPath(new URL('../knowledge-base/reel-template.json', import.meta.url))
  };
  const current = new Date('2026-12-25T14:30:00Z');
  let geminiCalls = 0;
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.hostname === 'en.wikipedia.org' && url.searchParams.get('list') === 'search') {
      return Response.json({ query: { search: [{ title: 'Quota test page', pageid: 456 }] } });
    }
    if (url.hostname === 'en.wikipedia.org') {
      return Response.json({ query: { pages: { 456: { extract: 'Source fact. '.repeat(80) } } } });
    }
    geminiCalls += 1;
    return Response.json({ error: { message: 'Daily quota exceeded' } }, { status: 429 });
  };
  const options = { apiKey: 'test-key', remoteFeedUrl: '', remoteToken: '', fetchImpl, now: () => current, paths };

  await runGeneration(options);
  await runGeneration(options);

  const state = JSON.parse(await readFile(paths.statePath, 'utf8'));
  assert.equal(state.quotaPausedOn, '2026-12-25');
  assert.equal(state.lastOutcome, 'quota-paused');
  assert.equal(geminiCalls, 1);
});

test('remote backend mode syncs generated reels without touching local files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'curio-gemini-remote-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = {
    knowledgePath: join(directory, 'generated.json'),
    statePath: join(directory, 'generation-state.json'),
    templatePath: fileURLToPath(new URL('../knowledge-base/reel-template.json', import.meta.url))
  };
  const syncedPayloads = [];
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === 'curio.example') {
      const action = url.searchParams.get('action');
      if (action === 'backup-export') {
        return Response.json({ generated: { items: [], state: { version: 1, timezone: 'Asia/Kolkata', topicOffsets: {} } } });
      }
      if (action === 'generate-sync') {
        syncedPayloads.push(JSON.parse(options.body));
        return Response.json({ ok: true, total: 1, added: 1 });
      }
    }
    if (url.hostname === 'en.wikipedia.org' && url.searchParams.get('list') === 'search') {
      return Response.json({ query: { search: [{ title: 'Remote Page', pageid: 789 }] } });
    }
    if (url.hostname === 'en.wikipedia.org') {
      return Response.json({ query: { pages: { 789: { extract: 'Remote source fact. '.repeat(80) } } } });
    }
    return Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              title: 'Remote Card',
              hook: 'Remote factual hook.',
              gist: 'Remote factual summary.',
              takeaways: ['A', 'B', 'C'],
              period: 'Discovery'
            })
          }]
        }
      }]
    });
  };

  await runGeneration({
    apiKey: 'test-key',
    remoteFeedUrl: 'https://curio.example/api/feed',
    remoteToken: 'secret-token',
    fetchImpl,
    now: () => new Date('2026-12-28T10:00:00Z'),
    sleep: async () => {},
    paths
  });

  assert.equal(syncedPayloads.length, 2); // 1 reel sync + 1 final no-new-pages state sync
  assert.equal(syncedPayloads[0].items[0].title, 'Remote Card');
  await assert.rejects(() => readFile(paths.knowledgePath, 'utf8'));
});
