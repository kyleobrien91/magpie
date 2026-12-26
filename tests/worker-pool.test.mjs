import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorkerPool } from '../packages/core/dist/index.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function makeFakeWorkerUrl(code) {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-pool-test-'));
  tempDirs.push(dir);
  const filePath = join(dir, 'worker.mjs');
  writeFileSync(filePath, code, 'utf8');
  return pathToFileURL(filePath);
}

describe('WorkerPool error handling', () => {
  it('should reject pending task with worker error message when ok is false', async () => {
    const workerUrl = makeFakeWorkerUrl(`
      import { parentPort } from 'node:worker_threads';
      parentPort.on('message', (req) => {
        parentPort.postMessage({ id: req.id, ok: false, error: 'boom from worker' });
      });
    `);
    const pool = new WorkerPool(workerUrl);
    try {
      await assert.rejects(() => pool.computeDHash([1, 2, 3]), /boom from worker/);
    } finally {
      await pool.close();
    }
  });

  it('should reject pending tasks when the worker thread emits an unhandled error', async () => {
    const workerUrl = makeFakeWorkerUrl(`
      import { parentPort } from 'node:worker_threads';
      parentPort.on('message', () => {
        setTimeout(() => { throw new Error('worker crashed'); }, 5);
      });
    `);
    const pool = new WorkerPool(workerUrl);
    try {
      await assert.rejects(() => pool.computeDHash([1, 2, 3]), /worker crashed/);
    } finally {
      await pool.close();
    }
  });
});
