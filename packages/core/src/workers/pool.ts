import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { WorkerRequest, WorkerResponse } from './worker.js';

interface PendingTask {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class WorkerPool {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, PendingTask>();

  constructor(workerUrl?: URL) {
    const resolvedUrl = workerUrl ?? new URL('./worker.js', import.meta.url);
    this.worker = new Worker(fileURLToPath(resolvedUrl));
    this.worker.on('message', (msg: WorkerResponse) => {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error ?? 'Worker task failed'));
      }
    });
    this.worker.on('error', (err) => {
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
    });
  }

  normalizeAndSignature(
    title: string,
    description: string,
  ): Promise<{ normalizedText: string; signature: string }> {
    return this.runTask('normalize_and_signature', { title, description }) as Promise<{
      normalizedText: string;
      signature: string;
    }>;
  }

  computeDHash(bytes: number[]): Promise<{ hash: string }> {
    return this.runTask('dhash_from_bytes', { bytes }) as Promise<{ hash: string }>;
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }

  private runTask(
    task: WorkerRequest['task'],
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: WorkerRequest = { id, task, payload };
      this.worker.postMessage(req);
    });
  }
}
