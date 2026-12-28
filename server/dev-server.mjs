import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import { handleFeedRequest } from './feed-engine.mjs';

const brotli = promisify(brotliCompress);
const gzipCompress = promisify(gzip);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(root, 'public');
const port = Number(process.env.PORT || 3000);
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};
const compressibleTypes = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt']);

async function readBody(req, maxBytes = 2_000_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function sendCompressed(req, res, status, headers, bodyBuffer, allowCompress = true) {
  const accept = String(req.headers['accept-encoding'] || '');
  const finalHeaders = { ...headers, Vary: 'Accept-Encoding' };
  let payload = bodyBuffer;

  if (allowCompress && bodyBuffer.length >= 512) {
    if (accept.includes('br')) {
      payload = await brotli(bodyBuffer, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 }
      });
      finalHeaders['Content-Encoding'] = 'br';
    } else if (accept.includes('gzip')) {
      payload = await gzipCompress(bodyBuffer);
      finalHeaders['Content-Encoding'] = 'gzip';
    }
  }
  res.writeHead(status, finalHeaders);
  res.end(payload);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const clientIp = req.socket?.remoteAddress || '127.0.0.1';

  if (url.pathname === '/api/feed') {
    if (!['GET', 'POST'].includes(req.method || 'GET')) {
      res.writeHead(405, { Allow: 'GET, POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed.' }));
      return;
    }
    try {
      const body = req.method === 'POST' ? await readBody(req) : null;
      const result = await handleFeedRequest(url, req.headers, {
        method: req.method,
        body,
        clientIp
      });
      const payload = Buffer.from(JSON.stringify(result.body));
      await sendCompressed(req, res, result.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(result.headers || {})
      }, payload, true);
    } catch (error) {
      console.error('[Curio dev API]', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Curio could not build this feed right now. Please retry.' }));
    }
    return;
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(publicRoot, `.${pathname}`);
  if (!filePath.startsWith(`${publicRoot}${path.sep}`) && filePath !== path.join(publicRoot, 'index.html')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try {
    const ext = path.extname(filePath).toLowerCase();
    const content = await readFile(filePath);
    await sendCompressed(req, res, 200, {
      'Content-Type': mime[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    }, content, compressibleTypes.has(ext));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(port, () => {
  console.log(`Curio is running at http://localhost:${port}`);
  console.log('AI summaries are', process.env.OPENAI_API_KEY && String(process.env.AI_SUMMARIES_ENABLED).toLowerCase() !== 'false' ? 'enabled' : 'off (source-based fallback active)');
});
