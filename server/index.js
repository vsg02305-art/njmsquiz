import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { store, DATA_DIR, UPLOADS_DIR } from './store.js';
import { registerApi } from './api.js';
import { registerAdminApi } from './admin.js';
import { errorHandler } from './http.js';
import { startTickLoop, publicLiveSummary } from './live.js';
import { closeAllClients } from './hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

export function createApp() {
  store.load();
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const url = req.originalUrl || '';
    const lower = url.toLowerCase();
    if (req.method === 'GET' && (lower.startsWith('/healthz') || url === '/' || url.startsWith('/?'))) {
      const h = req.headers || {};
      const picked = {};
      for (const k of [
        'host',
        'user-agent',
        'x-forwarded-uri',
        'x-original-uri',
        'x-original-url',
        'x-rewrite-url',
        'x-forwarded-prefix',
        'x-forwarded-host',
        'x-request-uri',
        'forwarded'
      ]) {
        if (h[k] !== undefined) picked[k] = String(h[k]).slice(0, 120);
      }
      console.log('[njms-quiz][trace]', JSON.stringify({ url, path: req.path, picked, headerNames: Object.keys(h).sort() }));
    }
    next();
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  app.get('/healthz', (req, res) => {
    res.json({ ok: true, app: 'NJMS Quiz Up' });
  });

  registerApi(app);
  registerAdminApi(app);

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use(
    '/uploads',
    express.static(UPLOADS_DIR, {
      fallthrough: false,
      setHeaders(res) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    })
  );

  app.use(
    express.static(PUBLIC_DIR, {
      index: 'index.html',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      }
    })
  );

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use(errorHandler);
  return app;
}

export function startServer({ port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0' } = {}) {
  const app = createApp();
  const server = app.listen(port, host, () => {
    console.log(`[NJMS Quiz Up] listening on http://${host}:${port} (data dir: ${DATA_DIR})`);
  });
  startTickLoop(200);
  return { app, server };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server } = startServer();
  const shutdown = () => {
    try {
      closeAllClients();
      store.flush();
    } catch {
      /* ignore */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
