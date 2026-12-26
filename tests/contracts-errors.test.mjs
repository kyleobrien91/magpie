import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConflictError,
  CONNECTOR_ERROR_CODES,
  ConnectorError,
} from '../packages/contracts/dist/index.js';

describe('ConnectorError', () => {
  it('should default retryable to true only for RATE_LIMITED and TRANSIENT_NETWORK', () => {
    for (const code of CONNECTOR_ERROR_CODES) {
      const err = new ConnectorError(code, `err:${code}`);
      const expected = code === 'RATE_LIMITED' || code === 'TRANSIENT_NETWORK';
      assert.equal(err.retryable, expected, `unexpected retryable default for ${code}`);
      assert.equal(err.name, 'ConnectorError');
      assert.equal(err.code, code);
      assert.equal(err.causeDetail, undefined);
      assert.equal(err.cause, undefined);
    }
  });

  it('should respect explicit retryable override, causeDetail, and cause options', () => {
    const rootCause = new Error('socket hang up');
    const err = new ConnectorError('SEND_AMBIGUOUS', 'Send timed out', {
      retryable: false,
      causeDetail: 'POST /messages returned EOF',
      cause: rootCause,
    });

    assert.equal(err.retryable, false);
    assert.equal(err.causeDetail, 'POST /messages returned EOF');
    assert.equal(err.cause, rootCause);
    assert.equal(err.message, 'Send timed out');
  });
});

describe('ConflictError', () => {
  it('should expose statusCode 409 and ConflictError name', () => {
    const err = new ConflictError('Version mismatch');
    assert.equal(err.statusCode, 409);
    assert.equal(err.name, 'ConflictError');
    assert.equal(err.message, 'Version mismatch');
  });
});
