#!/usr/bin/env node
/**
 * Daily local SQLite backup script (Phase 0).
 * Uses Node built-in `node:sqlite` VACUUM INTO for safe hot backups in WAL mode.
 *
 * Usage:
 *   node scripts/backup-db.mjs [sourceDbPath] [backupDir]
 */
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sourcePath = resolve(process.argv[2] ?? process.env.MAGPIE_DB_PATH ?? './data/magpie.db');
const backupDir = resolve(process.argv[3] ?? './backups');
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const destinationPath = join(backupDir, `magpie-${timestamp}.db`);

mkdirSync(backupDir, { recursive: true });

const db = new DatabaseSync(sourcePath, { readOnly: true });
try {
  const escaped = destinationPath.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${escaped}';`);
  console.log(`Backup written to ${destinationPath}`);
} finally {
  db.close();
}
