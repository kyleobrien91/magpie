import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

function sendWorkerMessage(message) {
  const workerPath = resolve('packages/core/dist/workers/worker.js');
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(workerPath);
    worker.once('message', async (res) => {
      await worker.terminate();
      resolvePromise(res);
    });
    worker.once('error', async (err) => {
      await worker.terminate();
      rejectPromise(err);
    });
    worker.postMessage(message);
  });
}

describe('worker.ts message handler', () => {
  it('should respond with ok false and error message for an unknown task', async () => {
    const response = await sendWorkerMessage({
      id: 42,
      task: 'unknown_task',
      payload: {},
    });

    assert.equal(response.id, 42);
    assert.equal(response.ok, false);
    assert.match(response.error, /Unknown worker task: unknown_task/);
  });

  it('should compute a 16-hex-char dhash when given fewer than 72 bytes', async () => {
    const response = await sendWorkerMessage({
      id: 7,
      task: 'dhash_from_bytes',
      payload: { bytes: [10, 20, 5, 30] },
    });

    assert.equal(response.id, 7);
    assert.equal(response.ok, true);
    assert.match(response.result.hash, /^[0-9a-f]{16}$/);
  });

  it('should compute a zero dhash when bytes payload is missing or empty', async () => {
    const response = await sendWorkerMessage({
      id: 8,
      task: 'dhash_from_bytes',
      payload: {},
    });

    assert.equal(response.id, 8);
    assert.equal(response.ok, true);
    assert.equal(response.result.hash, '0000000000000000');
  });
});
