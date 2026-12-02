const app = require('../app');
const { whenReady } = require('../config/db');

// Migrations are best-effort in serverless. Never gate a request on them: a
// database outage (or a slow migration) would otherwise make every cold start
// time out before the app gets a chance to render a graceful fallback.
whenReady.catch(() => { /* already logged in config/db */ });

module.exports = (req, res) => {
  try {
    return app(req, res);
  } catch (err) {
    console.error('[Fatal] Unhandled serverless error:', err && err.message ? err.message : err);

    if (res.headersSent || res.writableEnded) {
      if (!res.writableEnded) res.end();
      return;
    }

    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Something went wrong</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1120;color:#e2e8f0;font-family:system-ui,sans-serif;text-align:center;padding:24px"><div><h1 style="color:#38bdf8;font-size:72px;margin:0">500</h1><p>Something went wrong. Please try again shortly.</p><a href="/" style="display:inline-block;margin-top:12px;padding:12px 24px;border-radius:999px;background:#38bdf8;color:#082f49;text-decoration:none;font-weight:700">Return home</a></div></body></html>');
  }
};
