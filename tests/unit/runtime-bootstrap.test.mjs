import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  loadDotEnv,
  createRotatingLogger,
  createDefaultProfile,
  resolveActionHmacSecret,
  MAX_LOG_BYTES,
} from '../../packages/core/dist/index.js';

describe('runtime bootstrap', () => {
  let tmpDir;
  let origEnv;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'magpie-bootstrap-test-'));
    origEnv = { ...process.env };
  });

  after(() => {
    process.env = origEnv;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function envVar(name) {
    return process.env[name];
  }

  function clearEnv(...names) {
    for (const name of names) delete process.env[name];
  }

  it('loadDotEnv parses a .env file, ignores comments/blanks/malformed lines, and does not overwrite existing vars', () => {
    const envPath = join(tmpDir, '.env');
    writeFileSync(
      envPath,
      [
        '# a comment',
        '',
        'MAGPIE_FIRST_NAME=Sam',
        'MAGPIE_ORIGIN_OUTCODE=E1',
        'MALFORMED_LINE_NO_EQUALS',
        'QUOTED="hello world"',
        'MAGPIE_FIRST_NAME=should-not-overwrite',
      ].join('\n'),
    );
    process.env.MAGPIE_FIRST_NAME = 'PreExisting';

    loadDotEnv(envPath);

    assert.equal(envVar('MAGPIE_FIRST_NAME'), 'PreExisting');
    assert.equal(envVar('MAGPIE_ORIGIN_OUTCODE'), 'E1');
    assert.equal(envVar('QUOTED'), 'hello world');
    assert.equal(envVar('MALFORMED_LINE_NO_EQUALS'), undefined);

    clearEnv('MAGPIE_FIRST_NAME', 'MAGPIE_ORIGIN_OUTCODE', 'QUOTED');
  });

  it('loadDotEnv is a no-op for a missing env file', () => {
    const envPath = join(tmpDir, 'does-not-exist.env');
    const beforeKeys = Object.keys(process.env).sort();
    loadDotEnv(envPath);
    assert.deepEqual(Object.keys(process.env).sort(), beforeKeys);
  });

  it('createRotatingLogger writes info/warn/error lines to the log file', () => {
    const logPath = join(tmpDir, 'magpie.log');
    const logger = createRotatingLogger(logPath);
    logger.info('startup complete');
    logger.warn('slow query');
    logger.error('boom');

    const contents = readFileSync(logPath, 'utf8');
    assert.match(contents, /\[INFO\] startup complete/);
    assert.match(contents, /\[WARN\] slow query/);
    assert.match(contents, /\[ERROR\] boom/);
  });

  it('createRotatingLogger rotates the log when it exceeds MAX_LOG_BYTES', () => {
    const logPath = join(tmpDir, 'big.log');
    // Pre-size the log beyond the rotation threshold.
    writeFileSync(logPath, Buffer.alloc(MAX_LOG_BYTES + 1));
    const logger = createRotatingLogger(logPath);
    logger.info('after rotation');

    assert.ok(existsSync(`${logPath}.1`), 'rotated .1 file should exist');
    const contents = readFileSync(logPath, 'utf8');
    assert.match(contents, /\[INFO\] after rotation/);
    assert.equal(contents.split('\n').filter(Boolean).length, 1);
  });

  it('createDefaultProfile uses environment defaults with sensible fallbacks', () => {
    process.env.MAGPIE_FIRST_NAME = 'Alex';
    process.env.MAGPIE_ORIGIN_OUTCODE = 'E8';
    process.env.MAGPIE_MAX_TRAVEL_MINUTES = '40';

    const profile = createDefaultProfile();
    assert.equal(profile.id, 'owner');
    assert.equal(profile.firstName, 'Alex');
    assert.equal(profile.originOutcode, 'E8');
    assert.equal(profile.defaultMaxTravelMinutes, 40);
    assert.equal(profile.defaultTransportMode, 'Bus/Tube/Overground');
    assert.equal(profile.defaultAutonomyMode, 'Semi-Auto');
    assert.equal(profile.weeklyWindows.length, 7);
    assert.equal(profile.quietHours.enabled, true);

    clearEnv('MAGPIE_FIRST_NAME', 'MAGPIE_ORIGIN_OUTCODE', 'MAGPIE_MAX_TRAVEL_MINUTES');

    const fallback = createDefaultProfile();
    assert.equal(fallback.firstName, 'Owner');
    assert.equal(fallback.originOutcode, 'SW4');
    assert.equal(fallback.defaultMaxTravelMinutes, 35);
  });

  it('resolveActionHmacSecret fails closed in live mode and generates random ephemeral secrets in dry-run', () => {
    const warnings = [];
    const logger = { info: () => {}, warn: (m) => warnings.push(m), error: () => {} };

    // Valid configured secret is returned verbatim
    const configured = 'a'.repeat(32);
    assert.equal(
      resolveActionHmacSecret({ MAGPIE_ACTION_HMAC_SECRET: configured }, false, logger),
      configured,
    );
    assert.equal(warnings.length, 0);

    // Live mode (dryRun=false) rejects missing or short secret
    assert.throws(
      () => resolveActionHmacSecret({}, false, logger),
      /MAGPIE_ACTION_HMAC_SECRET/,
    );
    assert.throws(
      () => resolveActionHmacSecret({ MAGPIE_ACTION_HMAC_SECRET: 'short' }, false, logger),
      /MAGPIE_ACTION_HMAC_SECRET/,
    );

    // Dry-run mode generates unique random 64-hex-char ephemeral secrets and warns
    const s1 = resolveActionHmacSecret({}, true, logger);
    const s2 = resolveActionHmacSecret({}, true, logger);
    assert.match(s1, /^[0-9a-f]{64}$/);
    assert.match(s2, /^[0-9a-f]{64}$/);
    assert.notEqual(s1, s2);
    assert.equal(warnings.length, 2);
  });
});
