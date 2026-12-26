import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { QuotaGovernor, SqliteStorageProvider } from '../packages/core/dist/index.js';

describe('QuotaGovernor', () => {
  it('should block invocation with rpm_cap_reached once per-minute cap is hit', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const gov = new QuotaGovernor(store, 0.85);
      const limits = { dailyQuotaLimit: 100, requestsPerMinuteLimit: 4 }; // effectiveMinuteCap = 3
      const nowIso = '2026-12-25T10:00:00.000Z';

      gov.record('p1', 10, '2026-12-25T09:59:30.000Z');
      gov.record('p1', 10, '2026-12-25T09:59:45.000Z');
      gov.record('p1', 10, '2026-12-25T09:59:59.000Z');

      const blocked = gov.canInvoke('p1', limits, nowIso);
      assert.equal(blocked.allowed, false);
      assert.equal(blocked.reason, 'rpm_cap_reached');
      assert.equal(blocked.minuteCalls, 3);
      assert.equal(blocked.effectiveMinuteCap, 3);
    } finally {
      store.close();
    }
  });

  it('should allow invocation again once prior calls fall outside the 60-second window', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const gov = new QuotaGovernor(store, 0.85);
      const limits = { dailyQuotaLimit: 100, requestsPerMinuteLimit: 2 }; // effectiveMinuteCap = 1

      gov.record('p1', 10, '2026-12-25T09:58:00.000Z');
      const allowed = gov.canInvoke('p1', limits, '2026-12-25T10:00:00.000Z');
      assert.equal(allowed.allowed, true);
      assert.equal(allowed.dailyCalls, 1);
      assert.equal(allowed.minuteCalls, 0);
    } finally {
      store.close();
    }
  });
});
