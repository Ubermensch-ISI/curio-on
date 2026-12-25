'use strict';

// Netlify's Lambda-compatible wrapper can safely require this CommonJS entrypoint.
// The shared content engine is ESM, so load it with dynamic import rather than require().
let feedEnginePromise;
function getFeedEngine() {
  if (!feedEnginePromise) {
    feedEnginePromise = import('../../server/feed-engine.mjs');
  }
  return feedEnginePromise;
}

exports.handler = async function handler(event) {
  if (event.httpMethod !== 'GET') {
    return {
      statusCode: 405,
      headers: { Allow: 'GET', 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'Method not allowed.' })
    };
  }

  try {
    const { handleFeedRequest } = await getFeedEngine();
    const url = new URL(
      event.rawUrl || `https://${event.headers?.host || 'localhost'}${event.path || '/api/feed'}`
    );
    const result = await handleFeedRequest(url, event.headers);

    return {
      statusCode: result.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=300'
      },
      body: JSON.stringify(result.body)
    };
  } catch (error) {
    console.error('[Curio Netlify Function]', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'Curio could not build this feed right now. Please retry.' })
    };
  }
};
