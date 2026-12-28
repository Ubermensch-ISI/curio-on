'use strict';

let feedEnginePromise;
function getFeedEngine() {
  if (!feedEnginePromise) {
    feedEnginePromise = import('../../server/feed-engine.mjs');
  }
  return feedEnginePromise;
}

exports.handler = async function handler(event) {
  const method = (event.httpMethod || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) {
    return {
      statusCode: 405,
      headers: { Allow: 'GET, POST', 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'Method not allowed.' })
    };
  }

  try {
    const { handleFeedRequest } = await getFeedEngine();
    const url = new URL(
      event.rawUrl || `https://${event.headers?.host || 'localhost'}${event.path || '/api/feed'}`
    );
    const result = await handleFeedRequest(url, event.headers, {
      method,
      body: event.body
    });

    return {
      statusCode: result.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': method === 'POST' ? 'no-store' : 'public, s-maxage=120, stale-while-revalidate=300',
        ...(result.headers || {})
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
