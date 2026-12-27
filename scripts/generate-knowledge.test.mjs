import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isQuotaExceeded, localDateKey, runGeneration, validateCard } from './generate-knowledge.mjs';

test('local generation date follows India time', () => {
  assert.equal(localDateKey(new Date('2026-12-25T18:31:00Z')), '2026-12-26');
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

test('generation runs outside the old time window and saves a reel for the feed', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'curio-gemini-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = {
    knowledgePath: join(directory, 'generated.json'),
    statePath: join(directory, 'generation-state.json'),
    templatePath: fileURLToPath(new URL('../knowledge-base/reel-template.json', import.meta.url))
  };
  const card = {
    title: 'An unexpected discovery',
    hook: 'What made this discovery important?',
    gist: 'A source-grounded summary of a fascinating subject.',
    takeaways: ['First fact', 'Second fact', 'Third fact'],
    period: 'Ancient history'
  };
  let current = new Date('2026-12-26T18:59:00Z');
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
        query: { pages: { 123: { extract: 'Source fact. '.repeat(80), fullurl: 'https://en.wikipedia.org/wiki/Unique_test_page', lastrevid: 5 } } }
      });
    }
    sawTemplate = JSON.parse(options.body).contents[0].parts[0].text.includes('{{takeaway_1}}');
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(card) }] } }] });
  };

  await runGeneration({
    apiKey: 'test-key',
    fetchImpl,
    now: () => current,
    sleep: async () => {},
    paths
  });

  const saved = JSON.parse(await readFile(paths.knowledgePath, 'utf8'));
  assert.equal(sawTemplate, true);
  assert.equal(saved.items[0].title, card.title);
  assert.equal(saved.items[0].takeaways.length, 3);
  assert.equal(saved.items[0].category, 'history');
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
  const options = { apiKey: 'test-key', fetchImpl, now: () => current, paths };

  await runGeneration(options);
  await runGeneration(options);

  const state = JSON.parse(await readFile(paths.statePath, 'utf8'));
  assert.equal(state.quotaPausedOn, '2026-12-25');
  assert.equal(state.lastOutcome, 'quota-paused');
  assert.equal(geminiCalls, 1);
});
