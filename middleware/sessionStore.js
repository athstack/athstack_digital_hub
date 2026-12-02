/**
 * Session store resiliency wrapper.
 *
 * express-session propagates store failures after a response has already been
 * sent, which turns a recoverable database outage into `ERR_HTTP_HEADERS_SENT`
 * and an empty 500 from the serverless runtime. Session persistence is
 * important, but it must never take down a page that has already rendered.
 *
 * This wrapper logs failures (rate-limited) and degrades to an empty session:
 *   get -> null, all -> {}, length -> 0, writes -> no-op
 */
const FALLBACKS = {
  get: null,
  all: {},
  length: 0
};

const METHODS = [
  'get',
  'set',
  'touch',
  'destroy',
  'clear',
  'length',
  'all',
  'close',
  'clearExpiredSessions'
];

function createResilientStore(store, { logger = console, label = 'session-store' } = {}) {
  if (!store) return store;

  let lastLoggedAt = 0;
  let lastMethod = null;

  const logFailure = (method, err) => {
    const now = Date.now();
    if (method === lastMethod && now - lastLoggedAt < 60000) return;
    lastMethod = method;
    lastLoggedAt = now;
    const message = err && err.message ? err.message : String(err);
    logger.error(`[${label}] ${method} failed; continuing without persistence: ${message}`);
  };

  // EventEmitter-based stores (including express-mysql-session) may emit an
  // 'error' event when their internal connection fails. Without a listener,
  // Node treats that as an uncaught exception and terminates the invocation.
  if (typeof store.on === 'function') {
    store.on('error', (err) => logFailure('event', err));
  }

  for (const method of METHODS) {
    if (typeof store[method] !== 'function') continue;
    const original = store[method].bind(store);

    store[method] = function resilientSessionStoreMethod(...args) {
      let callback = null;
      if (typeof args[args.length - 1] === 'function') {
        callback = args.pop();
      }

      let operation;
      try {
        operation = Promise.resolve(original(...args));
      } catch (err) {
        operation = Promise.reject(err);
      }

      operation = operation.catch((err) => {
        logFailure(method, err);
        return Object.prototype.hasOwnProperty.call(FALLBACKS, method)
          ? FALLBACKS[method]
          : undefined;
      });

      if (callback) {
        operation.then(
          (result) => callback(null, result),
          // The catch above should make this branch unreachable, but keeping it
          // ensures a callback is always invoked exactly once.
          (err) => {
            logFailure(method, err);
            callback(null, Object.prototype.hasOwnProperty.call(FALLBACKS, method)
              ? FALLBACKS[method]
              : undefined);
          }
        );
      }

      return operation;
    };
  }

  return store;
}

module.exports = { createResilientStore };
