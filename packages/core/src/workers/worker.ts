import { createHash } from 'node:crypto';
import { parentPort } from 'node:worker_threads';

export interface WorkerRequest {
  id: number;
  task: 'normalize_and_signature' | 'dhash_from_bytes';
  payload: Record<string, unknown>;
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

function normalizeAndSignature(title: string, description: string): {
  normalizedText: string;
  signature: string;
} {
  const combined = `${title} ${description}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = [...new Set(combined.split(' ').filter((t) => t.length >= 3))].sort();
  const signature = createHash('sha256').update(tokens.join(' ')).digest('hex').slice(0, 16);
  return { normalizedText: combined, signature };
}

/**
 * Simple deterministic 64-bit difference hash over raw grayscale byte grid (e.g. 9x8 or any buffer >= 72 bytes).
 */
function computeDHash(bytes: number[]): string {
  const width = 9;
  const height = 8;
  const grid = bytes.length >= width * height
    ? bytes.slice(0, width * height)
    : Array.from({ length: width * height }, (_, i) => bytes[i % Math.max(1, bytes.length)] ?? 0);

  let bits = '';
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const left = grid[y * width + x] ?? 0;
      const right = grid[y * width + x + 1] ?? 0;
      bits += left > right ? '1' : '0';
    }
  }
  return BigInt(`0b${bits}`).toString(16).padStart(16, '0');
}

parentPort?.on('message', (req: WorkerRequest) => {
  try {
    let result: unknown;
    if (req.task === 'normalize_and_signature') {
      result = normalizeAndSignature(
        String(req.payload.title ?? ''),
        String(req.payload.description ?? ''),
      );
    } else if (req.task === 'dhash_from_bytes') {
      const bytes = Array.isArray(req.payload.bytes)
        ? (req.payload.bytes as number[])
        : [];
      result = { hash: computeDHash(bytes) };
    } else {
      throw new Error(`Unknown worker task: ${String(req.task)}`);
    }
    const response: WorkerResponse = { id: req.id, ok: true, result };
    parentPort?.postMessage(response);
  } catch (err) {
    const response: WorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    parentPort?.postMessage(response);
  }
});
