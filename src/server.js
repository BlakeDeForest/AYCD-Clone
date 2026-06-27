'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { ICloudClient, ICloudError } = require('./icloud/client');
const { HideMyEmail, bulkCreate } = require('./icloud/hme');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function send(res, status, payload, headers = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) reject(new Error('Request body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/** Build an authenticated HME helper from a request body containing { cookie }. */
async function authedHme(body) {
  const client = new ICloudClient(body.cookie, {
    setupUrl: body.setupUrl || undefined,
    clientBuildNumber: body.clientBuildNumber || undefined,
  });
  const account = await client.authenticate();
  return { hme: new HideMyEmail(client), account };
}

function handleError(res, err) {
  if (err instanceof ICloudError) {
    return send(res, err.status && err.status >= 400 && err.status < 600 ? err.status : 400, {
      error: err.message,
      detail: err.body || null,
    });
  }
  return send(res, 500, { error: err.message || 'Internal error' });
}

const routes = {
  // Verify cookies and report account + existing HME usage.
  'POST /api/auth': async (req, res, body) => {
    const { hme, account } = await authedHme(body);
    const existing = await hme.list().catch(() => []);
    const active = existing.filter((e) => e.isActive !== false).length;
    send(res, 200, {
      ok: true,
      email: account.email,
      dsid: account.dsid,
      total: existing.length,
      active,
      remaining: Math.max(0, 750 - existing.length),
    });
  },

  // List existing addresses.
  'POST /api/list': async (req, res, body) => {
    const { hme } = await authedHme(body);
    send(res, 200, { ok: true, addresses: await hme.list() });
  },

  // Generate a candidate without reserving.
  'POST /api/generate': async (req, res, body) => {
    const { hme } = await authedHme(body);
    send(res, 200, { ok: true, hme: await hme.generate() });
  },

  // Bulk generate + reserve. Streams NDJSON progress.
  'POST /api/bulk': async (req, res, body) => {
    const count = Math.min(Math.max(parseInt(body.count, 10) || 1, 1), 750);
    const { hme } = await authedHme(body);

    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
    });

    const result = await bulkCreate(hme, count, {
      label: body.label,
      note: body.note,
      delayMs: Number(body.delayMs) || 250,
      onProgress: (p) => {
        if (p.ok) {
          res.write(JSON.stringify({ type: 'item', email: p.record.hme, record: p.record }) + '\n');
        } else {
          res.write(JSON.stringify({ type: 'error', index: p.index, error: p.error }) + '\n');
        }
      },
    });

    res.write(
      JSON.stringify({
        type: 'done',
        created: result.created.length,
        errors: result.errors.length,
        stopped: result.stopped || null,
      }) + '\n'
    );
    res.end();
  },

  'POST /api/deactivate': async (req, res, body) => {
    const { hme } = await authedHme(body);
    send(res, 200, { ok: true, result: await hme.deactivate(body.anonymousId) });
  },

  'POST /api/delete': async (req, res, body) => {
    const { hme } = await authedHme(body);
    send(res, 200, { ok: true, result: await hme.delete(body.anonymousId) });
  },
};

function serveStatic(req, res) {
  const urlPath = req.url.split('?')[0];
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, rel);

  // Prevent path traversal outside PUBLIC_DIR.
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return send(res, 403, { error: 'Forbidden' });
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const key = `${req.method} ${req.url.split('?')[0]}`;
  const route = routes[key];

  if (route) {
    try {
      const body = await readBody(req);
      await route(req, res, body);
    } catch (err) {
      if (!res.headersSent) handleError(res, err);
      else res.end();
    }
    return;
  }

  if (req.method === 'GET') return serveStatic(req, res);
  send(res, 404, { error: 'Not found' });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`iCloud HME generator running at http://localhost:${PORT}`);
  });
}

module.exports = { server };
