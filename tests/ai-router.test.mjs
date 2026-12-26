import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Stage2VerdictSchema } from '../packages/contracts/dist/index.js';
import {
  AIProviderRouter,
  AIQueuePausedError,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../packages/core/dist/index.js';
import { MockAIProvider } from '../plugins/ai/mock/dist/index.js';

describe('AIProviderRouter fallback and error paths', () => {
  it('should skip JSON-repair retry and fall back to next provider on non-JSON errors', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const primary = new MockAIProvider({
        id: 'primary',
        capabilities: { supportsVision: true },
        textHandler: () => {
          throw new Error('HTTP 503 service unavailable');
        },
      });
      const fallback = new MockAIProvider({
        id: 'fallback',
        capabilities: { supportsVision: true },
        textHandler: () => ({
          verdict: 'MATCH_HIGH',
          confidence: 0.91,
          reasoning: 'Handled by fallback',
        }),
      });
      const router = new AIProviderRouter({
        providers: new Map([
          ['primary', primary],
          ['fallback', fallback],
        ]),
        routing: {
          intake: ['primary', 'fallback'],
          stage2_match_vision: ['primary', 'fallback'],
          stage2_match_text: ['primary', 'fallback'],
          outreach: ['primary', 'fallback'],
        },
        quotaGovernor: new QuotaGovernor(store, 0.85),
      });

      const res = await router.completeText('stage2_match_text', 'Check item', Stage2VerdictSchema);
      assert.equal(res.providerId, 'fallback');
      assert.equal(primary.textCallCount, 1);
    } finally {
      store.close();
    }
  });

  it('should pause vision queue with quota reason when vision provider quota is exhausted', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const vision = new MockAIProvider({
        id: 'vision-capped',
        capabilities: { supportsVision: true, dailyQuotaLimit: 2 }, // 85% = 1 call
      });
      const gov = new QuotaGovernor(store, 0.85);
      gov.record('vision-capped', 100);

      let pausedEvent;
      const router = new AIProviderRouter({
        providers: new Map([['vision-capped', vision]]),
        routing: {
          intake: ['vision-capped'],
          stage2_match_vision: ['vision-capped'],
          stage2_match_text: ['vision-capped'],
          outreach: ['vision-capped'],
        },
        quotaGovernor: gov,
        onQueuePaused: (taskClass, reason) => {
          pausedEvent = { taskClass, reason };
        },
      });

      await assert.rejects(
        () =>
          router.analyzeMultimodal(
            'Inspect photo',
            [{ mimeType: 'image/jpeg', url: 'https://example.org/p.jpg' }],
            Stage2VerdictSchema,
          ),
        AIQueuePausedError,
      );
      assert.equal(vision.visionCallCount, 0);
      assert.equal(pausedEvent?.taskClass, 'stage2_match_vision');
      assert.match(pausedEvent?.reason ?? '', /daily_cap_reached/);
    } finally {
      store.close();
    }
  });

  it('should fall back to a second vision provider when the first throws', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const v1 = new MockAIProvider({
        id: 'v1',
        capabilities: { supportsVision: true },
        visionHandler: () => {
          throw new Error('timeout reading image');
        },
      });
      const v2 = new MockAIProvider({
        id: 'v2',
        capabilities: { supportsVision: true },
        visionHandler: () => ({
          verdict: 'MATCH_HIGH',
          confidence: 0.89,
          reasoning: 'Second vision provider succeeded',
        }),
      });
      const router = new AIProviderRouter({
        providers: new Map([
          ['v1', v1],
          ['v2', v2],
        ]),
        routing: {
          intake: ['v1'],
          stage2_match_vision: ['v1', 'v2'],
          stage2_match_text: ['v1'],
          outreach: ['v1'],
        },
        quotaGovernor: new QuotaGovernor(store, 0.85),
      });

      const res = await router.analyzeMultimodal(
        'Inspect photo',
        [{ mimeType: 'image/jpeg', url: 'https://example.org/p.jpg' }],
        Stage2VerdictSchema,
      );
      assert.equal(res.providerId, 'v2');
      assert.equal(v1.visionCallCount, 1);
      assert.equal(v2.visionCallCount, 1);
    } finally {
      store.close();
    }
  });
});
