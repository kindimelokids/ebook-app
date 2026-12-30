// The demo page. Listens on this machine only.
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { checkOrder, fillOrder, sampleText } from './order.js';

const PORT = Number(process.env.PORT ?? 4310);
const PAGE = new URL('../public/index.html', import.meta.url);

// `fill` makes a book. The page passes the real `fillOrder`; a test passes its own, so no test reaches the real one by leaving it out.
export function createApp({ fill } = {}) {
  if (typeof fill !== 'function') throw new Error('createApp needs a fill function. The demo passes fillOrder; a test passes a fake.');
  const jobs = new Map();
  let busy = false;
  let latest = null;

  const start = (order) => {
    const id = randomUUID();
    const job = { status: 'working', step: 'Starting', share: 0, order };
    jobs.set(id, job);
    latest = id;
    busy = true;
    fill(order, { id, progress: (step, share) => Object.assign(job, { step, share }) })
      .then(({ pdf, record }) => Object.assign(job, { status: 'ready', share: 1, pdf, record }))
      .catch((e) => Object.assign(job, { status: 'failed', error: e.message }))
      .finally(() => { busy = false; });
    return id;
  };

  return createServer(async (req, res) => {
    const json = (code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    // Another website must not be able to spend the owner's key through this page.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return json(403, { error: 'Open this page as localhost.' });
    const [, area, id, file] = req.url.split('?')[0].split('/');
    if (req.method === 'GET' && area === '') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return createReadStream(PAGE).pipe(res);
    }
    if (area !== 'books') return json(404, { error: 'Not found.' });
    if (req.method === 'POST' && !id) {
      // A JSON body cannot be sent from another site without a preflight, and this server answers none.
      if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Send JSON.' });
      if (busy) return json(409, { error: 'A book is already being made. Wait for it to finish.' });
      try {
        let body = '';
        for await (const chunk of req) if ((body += chunk).length > 5000) throw new Error('The order is too long.');
        const order = checkOrder(JSON.parse(body));
        if (busy) return json(409, { error: 'A book is already being made. Wait for it to finish.' });
        return json(202, { id: start(order) });
      } catch (e) {
        return json(400, { error: e instanceof SyntaxError ? 'The order was not valid JSON.' : e.message });
      }
    }
    // A reloaded page asks which book it was following.
    if (req.method === 'GET' && !id) return json(200, { id: latest });
    const job = jobs.get(id);
    if (req.method !== 'GET' || !job) return json(404, { error: 'That book is not here. The server may have been restarted.' });
    if (file === 'pdf' && job.status === 'ready') {
      const name = `${job.record.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'book'}.pdf`;
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"` });
      return createReadStream(job.pdf).pipe(res);
    }
    const { status, step, share, error, record } = job;
    return json(200, { status, step, share, error, sampleText, book: record && { title: record.title, check: record.check, seconds: record.seconds, tokens: record.tokens, costUsd: record.costUsd } });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createApp({ fill: fillOrder });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Try PORT=4311 npm run demo` : e.message);
    process.exitCode = 1;
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}${sampleText ? ' (sample text, no API calls)' : ''}`));
}
