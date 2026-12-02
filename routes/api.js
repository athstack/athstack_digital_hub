const express = require('express');
const router = express.Router();
const shopController = require('../controllers/shopController');
const repairController = require('../controllers/repairController');
const reviewController = require('../controllers/reviewController');
const NotificationModel = require('../models/NotificationModel');
const { isAuthenticated, isActive } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { validateCsrf } = require('../middleware/csrf');
const { uploadProductImages, withUpload } = require('../middleware/upload');
const db = require('../config/db');

// Safe, actionable hints for the most common connection/schema failures.
// These never include credentials, SQL, usernames, or raw server messages.
const DB_ERROR_HINTS = {
  ER_ACCESS_DENIED_ERROR:
    'Authentication failed. Verify DB_USER and DB_PASSWORD in the Vercel project settings. TiDB Cloud usernames usually include a cluster prefix (for example, "3xxxxxxx.root"), and the password must be copied exactly.',
  ER_DBACCESS_DENIED_ERROR:
    'The database user cannot access DB_NAME. Verify DB_NAME and the user privileges in the database provider.',
  ER_BAD_DB_ERROR:
    'The database named by DB_NAME does not exist. Verify DB_NAME in the Vercel project settings.',
  HANDSHAKE_SSL_ERROR:
    'The TLS handshake failed. Set DB_SSL=true and, if the provider requires a private CA, set DB_SSL_CA.',
  CERT_HAS_EXPIRED:
    'The database TLS certificate has expired or cannot be verified. Check DB_SSL_CA.',
  ECONNREFUSED:
    'The database refused the connection. Verify DB_HOST/DB_PORT and the provider firewall or IP allowlist.',
  ETIMEDOUT:
    'The database connection timed out. Verify DB_HOST/DB_PORT and the provider firewall or IP allowlist.',
  ENOTFOUND:
    'The database hostname could not be resolved. Verify DB_HOST.',
  EAI_AGAIN:
    'The database hostname could not be resolved temporarily. Retry shortly or verify DB_HOST.',
  ER_BAD_FIELD_ERROR:
    'The database schema is out of date. Run npm run db:migrate against the production database.',
  ER_NO_SUCH_TABLE:
    'A required table is missing. Run npm run db:migrate against the production database.'
};

// Health check for uptime monitoring. Returns 503 while the database is down,
// but never exposes credentials or raw connection errors.
router.get('/health', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const database = db.getDatabaseInfo();
  const probe = await db.checkDatabase({ timeoutMs: 2000 });

  // A working connection does not prove the schema is present. Only run the
  // read-only schema checks when the connection itself is healthy.
  const schema = probe.ok ? await db.checkSchema({ timeoutMs: 2000 }) : null;
  const healthy = probe.ok && Boolean(schema && schema.ok);
  const errorCode = probe.code || (schema && !schema.ok ? schema.code : null);
  const hint = errorCode ? DB_ERROR_HINTS[errorCode] || null : null;

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    ...(errorCode ? { errorCode } : {}),
    ...(hint ? { hint } : {}),
    database: {
      ...database,
      status: probe.ok ? 'up' : 'down',
      latencyMs: probe.latencyMs,
      ...(probe.code ? { code: probe.code } : {})
    },
    ...(schema ? { schema } : {})
  });
});

// Public endpoints (no auth required)
router.get('/search', shopController.searchSuggestions);
router.get('/repair/status/:ref', repairController.checkRepairStatus);
router.get('/reviews/product/:id', reviewController.getProductReviewsApi);

// Authenticated customer actions
router.post('/reviews', isAuthenticated, requirePermission('manage_reviews'), withUpload(uploadProductImages.array('images', 3)), reviewController.submitProductReviewApi);
router.post('/reviews/:id/helpful', isAuthenticated, requirePermission('manage_reviews'), validateCsrf, reviewController.toggleHelpful);
router.post('/reviews/:id/report', isAuthenticated, requirePermission('manage_reviews'), validateCsrf, reviewController.reportReview);

router.get('/notifications', async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    const notifications = await NotificationModel.getByUser(req.user.id, 20);
    const unread = await NotificationModel.countUnread(req.user.id);
    res.json({ notifications, unread });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/notifications/read', isAuthenticated, validateCsrf, async (req, res) => {
  try {
    const { id } = req.body;
    if (id) {
      await NotificationModel.markAsRead(id);
    } else {
      await NotificationModel.markAllAsRead(req.user.id);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

const ContactModel = require('../models/ContactModel');

router.get('/messages/unread-count', requirePermission('manage_messages'), async (req, res) => {
  try {
    const count = await ContactModel.getUnreadRepliesCountByUser(req.user.id);
    res.json({ count });
  } catch (err) {
    res.status(500).json({ count: 0 });
  }
});

router.post('/messages/:id/read', requirePermission('manage_messages'), validateCsrf, async (req, res) => {
  try {
    const message = await ContactModel.getById(req.params.id);
    if (!message || Number(message.user_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    await ContactModel.markAsReadByCustomer(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
