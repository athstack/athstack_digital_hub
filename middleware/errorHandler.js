/**
 * Custom application error class
 */
class AppError extends Error {
  /**
   * @param {string} message
   * @param {number} statusCode
   */
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Handle Sequelize/MySQL duplicate key errors
 * @param {Object} err
 * @returns {AppError}
 */
function handleDuplicateKey(err) {
  const field = err.message.match(/for key '(.+?)'/)?.[1] || 'field';
  return new AppError(`Duplicate value for ${field}. This value already exists.`, 400);
}

/**
 * Handle validation errors
 * @param {Object} err
 * @returns {AppError}
 */
function handleValidationError(err) {
  if (err.errors && Array.isArray(err.errors)) {
    const messages = err.errors.map(e => e.message).join('. ');
    return new AppError(messages, 400);
  }
  return new AppError(err.message || 'Validation failed', 400);
}

/**
 * Determine whether the request comes from a browser expecting HTML,
 * or from an API/AJAX caller expecting JSON.
 */
function wantsJson(req) {
  if (!req) return false;
  if (req.xhr) return true;
  if (req.path && req.path.startsWith('/api')) return true;
  const accept = req.headers && req.headers.accept;
  if (accept && accept.includes('application/json')) return true;
  return false;
}

// Connection, TLS, authentication and pool failures mean the service is
// temporarily unavailable; they are not bugs in the request itself.
const UNAVAILABLE_DB_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'POOL_CLOSED',
  'HANDSHAKE_SSL_ERROR',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_CON_COUNT_ERROR',
  'ER_TOO_MANY_USER_CONNECTIONS',
  'ER_SERVER_SHUTDOWN',
  'ER_LOCK_WAIT_TIMEOUT',
  'HOME_DATA_TIMEOUT'
]);

function isUnavailableDatabaseError(err) {
  return Boolean(err && UNAVAILABLE_DB_CODES.has(err.code));
}

function safeRedirectTarget(req) {
  const referrer = req.get('Referrer') || req.get('Referer');
  if (!referrer) return '/';

  try {
    const parsed = new URL(referrer, `${req.protocol}://${req.get('host') || 'localhost'}`);
    const currentHost = req.get('host');
    if (currentHost && parsed.host !== currentHost) return '/';
    return `${parsed.pathname}${parsed.search}`;
  } catch (err) {
    return '/';
  }
}

function fallbackErrorHtml(statusCode, message) {
  const safeMessage = String(message)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${statusCode} - TechBridge</title></head>`
    + `<body style="margin:0;background:#0b1120;color:#e2e8f0;font-family:system-ui,sans-serif">`
    + `<main style="min-height:100vh;display:grid;place-items:center;padding:24px">`
    + `<div style="max-width:560px;text-align:center">`
    + `<h1 style="font-size:clamp(48px,10vw,96px);margin:0;color:#38bdf8">${statusCode}</h1>`
    + `<p style="font-size:18px;line-height:1.6">${safeMessage}</p>`
    + `<a href="/" style="display:inline-block;margin-top:16px;padding:12px 24px;border-radius:999px;background:#38bdf8;color:#0b1120;text-decoration:none;font-weight:700">Return home</a>`
    + `</div></main></body></html>`;
}

function sendErrorPage(res, statusCode, message, retryAfter) {
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) res.end();
    return;
  }

  if (retryAfter) res.set('Retry-After', String(retryAfter));
  res.status(statusCode);

  res.render('500', {
    title: statusCode === 503 ? 'Temporarily unavailable' : 'Something went wrong',
    statusCode,
    message,
    retryAfter
  }, (renderErr, html) => {
    if (renderErr) {
      console.error('[Error] Failed to render error page:', renderErr.message);
      res.type('html').send(fallbackErrorHtml(statusCode, message));
      return;
    }
    res.send(html);
  });
}

/**
 * Global error handling middleware.
 *
 * Browser GETs get a real error page (never a redirect back to the page that
 * just failed). State-changing form posts redirect back with a flash message.
 * API/AJAX callers always get JSON.
 */
function errorHandler(err, req, res, next) {
  err = err || new Error('Unknown error');
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  // MySQL duplicate entry
  if (err.code === 'ER_DUP_ENTRY') {
    err = handleDuplicateKey(err);
  }

  // MySQL validation error
  if (err.code === 'ER_WRONG_VALUE' || err.name === 'ValidationError') {
    err = handleValidationError(err);
  }

  const unavailable = isUnavailableDatabaseError(err);
  const statusCode = unavailable ? 503 : (err.statusCode || 500);
  const retryAfter = statusCode === 503 ? 30 : null;
  const publicMessage = unavailable
    ? 'The service is temporarily unavailable. Please try again shortly.'
    : (err.isOperational ? err.message : 'Something went wrong. Please try again.');

  console.error('[Error]', statusCode, req.method, req.originalUrl, err.code || '', err.message);

  if (res.headersSent || res.writableEnded) {
    // A response (or its headers) already left the app. Never attempt a
    // redirect or second send here; doing so is what produced
    // ERR_HTTP_HEADERS_SENT and empty 500 responses in production.
    if (!res.writableEnded) res.end();
    return;
  }

  if (wantsJson(req)) {
    if (retryAfter) res.set('Retry-After', String(retryAfter));
    return res.status(statusCode).json({
      success: false,
      message: publicMessage,
      statusCode
    });
  }

  // Form submissions should return to the form so the user can retry.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try { req.flash('error', publicMessage); } catch (e) { /* session may be unavailable */ }
    return res.redirect(safeRedirectTarget(req));
  }

  return sendErrorPage(res, statusCode, publicMessage, retryAfter);
}

module.exports = { AppError, errorHandler };
