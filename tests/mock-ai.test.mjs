import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Stage2VerdictSchema } from '../packages/contracts/dist/index.js';
import { MockAIProvider } from '../plugins/ai/mock/dist/index.js';

describe('MockAIProvider', () => {
  it('should return a default schema-valid Stage2Verdict from completeText when no textHandler is provided', async () => {
    const provider = new MockAIProvider();
    const res = await provider.completeText('Classify listing', Stage2VerdictSchema);

    assert.equal(provider.textCallCount, 1);
    assert.equal(res.providerId, 'mock-ai');
    assert.equal(res.model, 'mock-local-v1');
    assert.equal(res.value.verdict, 'MATCH_HIGH');
    assert.equal(res.value.confidence, 0.85);
    assert.deepEqual(res.value.clarifyingQuestions, []);
  });

  it('should throw from analyzeMultimodal when supportsVision is false', async () => {
    const provider = new MockAIProvider({
      id: 'no-vision',
      capabilities: { supportsVision: false },
    });

    await assert.rejects(
      () => provider.analyzeMultimodal('Check photo', [{ mimeType: 'image/jpeg', url: 'https://example.org/a.jpg' }]),
      /does not support vision/,
    );
    assert.equal(provider.visionCallCount, 1);
  });

  it('should return a default Stage2Verdict from analyzeMultimodal when no visionHandler is provided', async () => {
    const provider = new MockAIProvider();
    const res = await provider.analyzeMultimodal(
      'Check photo',
      [{ mimeType: 'image/jpeg', url: 'https://example.org/a.jpg' }],
      Stage2VerdictSchema,
    );

    assert.equal(provider.visionCallCount, 1);
    assert.equal(res.value.verdict, 'MATCH_HIGH');
    assert.equal(res.value.confidence, 0.88);
    assert.equal(res.inputTokens, 450);
    assert.equal(res.outputTokens, 55);
  });
});
