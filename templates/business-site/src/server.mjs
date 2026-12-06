import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SERVICES, createInquiryStore } from './domain.mjs';

const INDEX_HTML = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) throw new Error('Payload too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export function createApp() {
  const inquiries = createInquiryStore();

  return createServer(async (req, res) => {
    const url = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
      });
      return res.end(INDEX_HTML);
    }

    if (req.method === 'GET' && url === '/api/services') {
      return json(res, 200, { services: DEFAULT_SERVICES });
    }

    if (req.method === 'GET' && url === '/api/inquiries') {
      return json(res, 200, { inquiries: inquiries.list() });
    }

    if (req.method === 'POST' && url === '/api/inquiries') {
      try {
        const body = await readJson(req);
        const created = inquiries.submit(body);
        return json(res, 201, created);
      } catch (err) {
        return json(res, 400, { error: err instanceof Error ? err.message : 'Invalid request.' });
      }
    }

    return json(res, 404, { error: 'Not found.' });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  createApp().listen(port, '127.0.0.1', () => {
    process.stdout.write(`Business site listening on http://127.0.0.1:${port}\n`);
  });
}
