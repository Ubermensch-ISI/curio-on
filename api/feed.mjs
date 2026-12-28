import { handleFeedRequest } from '../server/feed-engine.mjs';

export default async function handler(req, res) {
  if (!['GET', 'POST'].includes(req.method || 'GET')) {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  try {
    const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
    const result = await handleFeedRequest(url, req.headers, {
      method: req.method,
      body: req.body
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Cache-Control',
      req.method === 'POST' ? 'no-store' : 'public, s-maxage=120, stale-while-revalidate=300'
    );
    for (const [key, value] of Object.entries(result.headers || {})) {
      res.setHeader(key, value);
    }
    res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[Curio API]', error);
    res.status(500).json({ error: 'Curio could not build this feed right now. Please retry.' });
  }
}
