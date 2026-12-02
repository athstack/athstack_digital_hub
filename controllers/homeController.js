const ProductModel = require('../models/ProductModel');
const CourseModel = require('../models/CourseModel');
const { query } = require('../config/db');

const CACHE_TTL_MS = positiveInt(process.env.HOME_CACHE_TTL_MS, 30000);
const FAILURE_TTL_MS = positiveInt(process.env.HOME_CACHE_FAILURE_TTL_MS, 15000);
const LOAD_TIMEOUT_MS = positiveInt(process.env.HOME_LOAD_TIMEOUT_MS, 2500);

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const EMPTY_STATS = Object.freeze({
  customers: 0,
  products: 0,
  courses: 0,
  repairs: 0
});

let homeCache = {
  data: null,
  expiresAt: 0
};
let retryAfter = 0;

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out`);
      err.code = 'HOME_DATA_TIMEOUT';
      reject(err);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function loadStats() {
  const rows = await query(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE role = 'customer') AS customers,
       (SELECT COUNT(*) FROM products WHERE status = 'active') AS products,
       (SELECT COUNT(*) FROM training_courses WHERE status = 'active') AS courses,
       (SELECT COUNT(*) FROM repair_requests WHERE status = 'completed') AS repairs`
  );

  const row = rows[0] || {};
  return {
    customers: Number(row.customers) || 0,
    products: Number(row.products) || 0,
    courses: Number(row.courses) || 0,
    repairs: Number(row.repairs) || 0
  };
}

function logFailure(label, reason) {
  const code = reason && reason.code ? ` (${reason.code})` : '';
  const message = reason && reason.message ? reason.message : String(reason);
  console.error(`[home] ${label} unavailable${code}: ${message}`);
}

/**
 * Load the home page data in parallel with a short timeout and independent
 * fallbacks. A database outage must not prevent the public landing page from
 * rendering its static marketing content.
 */
async function loadHomeData() {
  const [productsResult, coursesResult, statsResult] = await Promise.allSettled([
    withTimeout(ProductModel.getFiltered({ limit: 6 }), LOAD_TIMEOUT_MS, 'products'),
    withTimeout(CourseModel.getActive(), LOAD_TIMEOUT_MS, 'courses'),
    withTimeout(loadStats(), LOAD_TIMEOUT_MS, 'stats')
  ]);

  let anySuccess = false;

  let featured = [];
  if (productsResult.status === 'fulfilled') {
    anySuccess = true;
    featured = Array.isArray(productsResult.value && productsResult.value.products)
      ? productsResult.value.products
      : [];
  } else {
    logFailure('products', productsResult.reason);
  }

  let recentCourses = [];
  if (coursesResult.status === 'fulfilled') {
    anySuccess = true;
    recentCourses = Array.isArray(coursesResult.value)
      ? coursesResult.value.slice(0, 3)
      : [];
  } else {
    logFailure('courses', coursesResult.reason);
  }

  let stats = { ...EMPTY_STATS };
  if (statsResult.status === 'fulfilled') {
    anySuccess = true;
    stats = statsResult.value;
  } else {
    logFailure('stats', statsResult.reason);
  }

  return {
    anySuccess,
    data: { featured, recentCourses, stats }
  };
}

async function getHomeData() {
  const now = Date.now();

  if (homeCache.data && now < homeCache.expiresAt) {
    return homeCache.data;
  }

  // Avoid hammering an unavailable database on every page view.
  if (now < retryAfter) {
    return homeCache.data || { featured: [], recentCourses: [], stats: { ...EMPTY_STATS } };
  }

  const { anySuccess, data } = await loadHomeData();

  if (anySuccess) {
    homeCache = { data, expiresAt: now + CACHE_TTL_MS };
    retryAfter = 0;
    return data;
  }

  retryAfter = now + FAILURE_TTL_MS;
  return homeCache.data || data;
}

exports.getHome = async (req, res, next) => {
  try {
    const { featured, recentCourses, stats } = await getHomeData();

    res.render('home/index', {
      title: req.t('home:index.title'),
      featured,
      recentCourses,
      stats
    });
  } catch (err) {
    next(err);
  }
};
