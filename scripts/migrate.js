#!/usr/bin/env node
const path = require('path');

// Defaults to .env, but allows a one-off production env file:
//   DOTENV_CONFIG_PATH=.env.production npm run db:migrate
require('dotenv').config({
  path: process.env.DOTENV_CONFIG_PATH || path.join(__dirname, '..', '.env')
});

// The script controls migration execution itself; prevent config/db.js from
// starting a second, concurrent migration when it is required.
process.env.DB_RUN_MIGRATIONS = 'false';

const db = require('../config/db');

(async () => {
  let exitCode = 0;
  try {
    console.log('Running database migrations...');
    const ok = await db.runMigrations({ force: true });
    if (!ok) {
      console.error('Migrations did not complete.');
      exitCode = 1;
    }
  } catch (err) {
    console.error('Migration failed:', err.message);
    exitCode = 1;
  } finally {
    await db.closePool();
  }
  process.exit(exitCode);
})();
