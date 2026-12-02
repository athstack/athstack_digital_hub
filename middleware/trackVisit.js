const crypto = require('crypto');
const { query } = require('../config/db');

const MAX_PAGE_PATH_LENGTH = 500;

function shouldSkip(req) {
  const path = String(req.path || '');
  return (
    path === '/api' ||
    path.startsWith('/api/') ||
    path === '/health' ||
    path.startsWith('/health/') ||
    path === '/favicon.ico'
  );
}

/**
 * Records a unique daily visitor (by IP) so marketing analytics can report
 * website visitors. Uses INSERT IGNORE + a unique (date, visitor_key) key so a
 * repeat visitor in the same day is not double counted.
 */
async function recordVisit(req) {
  const ip = req.ip || req.connection.remoteAddress || 'unknown';
  const visitorKey = crypto.createHash('sha1').update(ip).digest('hex').slice(0, 32);
  const today = new Date().toISOString().slice(0, 10);
  const pagePath = String(req.originalUrl || '/').slice(0, MAX_PAGE_PATH_LENGTH);

  await query(
    'INSERT IGNORE INTO website_visits (visit_date, visitor_key, page_path) VALUES (?, ?, ?)',
    [today, visitorKey, pagePath]
  );
}

function trackVisit(req, res, next) {
  if (req.method !== 'GET' || shouldSkip(req)) return next();

  // Analytics are best-effort and must never delay or break the response.
  recordVisit(req).catch((err) => {
    console.error('Visit tracking failed:', err.message);
  });

  next();
}

module.exports = { trackVisit, recordVisit };
