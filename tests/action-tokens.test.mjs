import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  ActionTokenError,
  ActionTokenService,
  SqliteStorageProvider,
} from '../packages/core/dist/index.js';

const SECRET = 'test-hmac-secret-at-least-16-bytes-long';

function signRaw(payloadStr, secret = SECRET) {
  const encoded = Buffer.from(payloadStr, 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

describe('ActionTokenService', () => {
  it('should reject secrets shorter than 16 characters', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      assert.throws(
        () => new ActionTokenService({ secret: 'too-short', storage: store, undoGraceWindowSeconds: 180 }),
        /at least 16 characters/,
      );
    } finally {
      store.close();
    }
  });

  it('should reject malformed tokens with wrong segment count or empty segments', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const svc = new ActionTokenService({ secret: SECRET, storage: store, undoGraceWindowSeconds: 180 });
      assert.throws(() => svc.verifyAndConsume('no-dot-here'), ActionTokenError);
      assert.throws(() => svc.verifyAndConsume('a.b.c'), ActionTokenError);
      assert.throws(() => svc.verifyAndConsume('.sig'), ActionTokenError);
      assert.throws(() => svc.verifyAndConsume('payload.'), ActionTokenError);
    } finally {
      store.close();
    }
  });

  it('should reject a validly signed token whose payload is not valid JSON', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const svc = new ActionTokenService({ secret: SECRET, storage: store, undoGraceWindowSeconds: 180 });
      const badJsonToken = signRaw('{not json');

      assert.throws(
        () => svc.verifyAndConsume(badJsonToken),
        (err) => err instanceof ActionTokenError && /payload encoding/i.test(err.message),
      );
    } finally {
      store.close();
    }
  });

  it('should reject a validly signed token whose payload fails schema validation', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const svc = new ActionTokenService({ secret: SECRET, storage: store, undoGraceWindowSeconds: 180 });
      const badSchemaToken = signRaw(JSON.stringify({ action: 'not_a_real_action' }));

      assert.throws(
        () => svc.verifyAndConsume(badSchemaToken),
        (err) => err instanceof ActionTokenError && /payload schema/i.test(err.message),
      );
    } finally {
      store.close();
    }
  });

  it('should issue confirm_pickup tokens with a 2-hour TTL', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const svc = new ActionTokenService({ secret: SECRET, storage: store, undoGraceWindowSeconds: 180 });
      const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
      const issued = svc.issue({ action: 'confirm_pickup', leadId: 'lead-1' }, nowMs);

      assert.equal(issued.payload.expiresAt - issued.payload.issuedAt, 7200);
    } finally {
      store.close();
    }
  });

  it('should return undefined from extractBearerToken when header is missing or non-Bearer', () => {
    assert.equal(ActionTokenService.extractBearerToken(undefined), undefined);
    assert.equal(ActionTokenService.extractBearerToken('Basic abc123'), undefined);
  });
});
