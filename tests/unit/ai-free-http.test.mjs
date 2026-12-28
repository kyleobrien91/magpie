import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { GeminiFreeHttpProvider, GeminiHttpError } from '../../plugins/ai/free-http/dist/index.js';

const API_KEY = 'test-api-key-123';
const PROMPT = 'Inspect the item and return a verdict.';
const IMAGE_BYTES = new Uint8Array([137, 80, 78, 67, 0, 1, 2]).buffer; // PNG-ish bytes
const IMAGE_BASE64 = Buffer.from(IMAGE_BYTES).toString('base64');

class MockResponse {
  constructor({ ok = true, status = 200, statusText = 'OK', headers = {}, json, text = '', arrayBuffer } = {}) {
    this.ok = ok;
    this.status = status;
    this.statusText = statusText;
    this.headers = new Map(Object.entries(headers));
    this._json = json;
    this._text = text;
    this._buffer = arrayBuffer;
  }
  async json() {
    return this._json;
  }
  async text() {
    return this._text;
  }
  async arrayBuffer() {
    return this._buffer ?? new ArrayBuffer(0);
  }
}

function jsonResponse(body, overrides = {}) {
  return new MockResponse({
    ...overrides,
    json: body,
    headers: { 'content-type': 'application/json', ...overrides.headers },
  });
}

function errorResponse(status, bodyText, overrides = {}) {
  return new MockResponse({ ok: false, status, text: bodyText, ...overrides });
}

function imageResponse(arrayBuffer, overrides = {}) {
  return new MockResponse({
    ...overrides,
    arrayBuffer,
    headers: { 'content-type': 'image/jpeg', ...overrides.headers },
  });
}

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const VerdictSchema = z.object({
  verdict: z.enum(['MATCH_HIGH', 'MATCH_LOW', 'MATCH_NONE']),
  confidence: z.number(),
  reasoning: z.string(),
  clarifyingQuestions: z.array(z.string()),
});

describe('GeminiFreeHttpProvider defaults', () => {
  it('applies default options', () => {
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY });
    assert.equal(provider.id, 'gemini-free-http');
    assert.equal(provider.model, 'gemini-flash-lite-latest');
    assert.equal(provider.capabilities.supportsVision, true);
    assert.equal(provider.capabilities.supportsNativeJsonSchema, true);
    assert.equal(provider.capabilities.dailyQuotaLimit, 1000);
    assert.equal(provider.capabilities.dailyTokenLimit, undefined);
    assert.equal(provider.capabilities.requestsPerMinuteLimit, 15);
  });

  it('applies custom options', () => {
    const provider = new GeminiFreeHttpProvider({
      id: 'custom-gemini',
      apiKey: API_KEY,
      model: 'gemini-custom',
      baseUrl: 'https://custom.example.com/v1',
      dailyQuotaLimit: 500,
      dailyTokenLimit: 100000,
      requestsPerMinuteLimit: 10,
      requestTimeoutMs: 5000,
      imageFetchTimeoutMs: 4000,
      maxImageBytes: 1024,
    });
    assert.equal(provider.id, 'custom-gemini');
    assert.equal(provider.model, 'gemini-custom');
    assert.equal(provider.capabilities.dailyQuotaLimit, 500);
    assert.equal(provider.capabilities.dailyTokenLimit, 100000);
    assert.equal(provider.capabilities.requestsPerMinuteLimit, 10);
  });
});

describe('completeText', () => {
  it('posts JSON body with x-goog-api-key header, extracts structured value and tokens', async () => {
    const rawText = '{"verdict":"MATCH_HIGH","confidence":0.92,"reasoning":"looks good","clarifyingQuestions":[]}';
    const fetchImpl = mockFetch((url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['x-goog-api-key'], API_KEY);
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.ok(!url.includes('key='), 'API key must not be in the URL query string');
      const body = JSON.parse(init.body);
      assert.equal(body.contents[0].parts[0].text, PROMPT);
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: rawText }], role: 'model' } }],
        usageMetadata: { promptTokenCount: 117, candidatesTokenCount: 43 },
      });
    });
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    const result = await provider.completeText(PROMPT, VerdictSchema);
    assert.deepStrictEqual(result.value, {
      verdict: 'MATCH_HIGH',
      confidence: 0.92,
      reasoning: 'looks good',
      clarifyingQuestions: [],
    });
    assert.equal(result.rawText, rawText);
    assert.equal(result.inputTokens, 117);
    assert.equal(result.outputTokens, 43);
    assert.equal(result.providerId, 'gemini-free-http');
    assert.equal(result.model, 'gemini-flash-lite-latest');
    assert.equal(fetchImpl.calls.length, 1);
    assert.ok(fetchImpl.calls[0].url.endsWith('/models/gemini-flash-lite-latest:generateContent'));
  });

  it('strips markdown code fences before parsing', async () => {
    const fetchImpl = mockFetch((_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: '```json\n{"verdict":"MATCH_LOW","confidence":0.5,"reasoning":"bad","clarifyingQuestions":["fix it"]}\n```' }], role: 'model' } }],
      });
    });
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    const result = await provider.completeText(PROMPT, VerdictSchema);
    assert.deepStrictEqual(result.value, {
      verdict: 'MATCH_LOW',
      confidence: 0.5,
      reasoning: 'bad',
      clarifyingQuestions: ['fix it'],
    });
    assert.ok(result.rawText.includes('```'), 'rawText keeps the raw fenced output');
  });

  it('returns raw text when no schema is provided', async () => {
    const plainText = 'Screen has no cracks.';
    const fetchImpl = mockFetch((_url, init) => {
      assert.equal(JSON.parse(init.body).generationConfig, undefined);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: plainText }], role: 'model' } }] });
    });
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    const result = await provider.completeText(PROMPT);
    assert.equal(result.value, plainText);
    assert.equal(result.rawText, plainText);
    assert.equal(result.inputTokens, 0);
    assert.equal(result.outputTokens, 0);
  });
});

describe('analyzeMultimodal', () => {
  it('attaches dataBase64 images as inline_data parts', async () => {
    const fetchImpl = mockFetch((_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      const parts = body.contents[0].parts;
      assert.equal(parts[0].text, PROMPT);
      assert.deepStrictEqual(parts[1], { inline_data: { mime_type: 'image/png', data: 'base64data' } });
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: '{"verdict":"MATCH_HIGH","confidence":0.8,"reasoning":"ok","clarifyingQuestions":[]}' }], role: 'model' } }],
      });
    });
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    const result = await provider.analyzeMultimodal(
      PROMPT,
      [{ mimeType: 'image/png', dataBase64: 'base64data' }],
      VerdictSchema,
    );
    assert.deepStrictEqual(result.value, { verdict: 'MATCH_HIGH', confidence: 0.8, reasoning: 'ok', clarifyingQuestions: [] });
  });

  it('fetches url images and base64-encodes them as inline_data', async () => {
    const fetchImpl = mockFetch((url, init) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        return jsonResponse({ candidates: [{ content: { parts: [{ text: '{}' }], role: 'model' } }] });
      }
      assert.ok(init.signal);
      assert.equal(init.signal.aborted, false);
      return imageResponse(IMAGE_BYTES, { headers: { 'content-type': 'image/jpeg' } });
    });
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    const result = await provider.analyzeMultimodal(
      PROMPT,
      [{ mimeType: 'image/png', url: 'https://example.org/item.jpg' }],
    );
    assert.equal(result.rawText, '{}');
    const calls = fetchImpl.calls;
    assert.equal(calls.length, 2);
    const imageCall = calls.find((c) => c.url === 'https://example.org/item.jpg');
    assert.ok(imageCall, 'image fetch call recorded');
    const genCall = calls.find((c) => c.url.includes('generateContent'));
    assert.ok(genCall, 'generateContent call recorded');
    const parts = JSON.parse(genCall.init.body).contents[0].parts;
    assert.equal(parts[1].inline_data.mime_type, 'image/jpeg', 'response content-type used');
    assert.equal(parts[1].inline_data.data, IMAGE_BASE64, 'bytes base64-encoded');
  });

  it('rejects oversized images via content-length header', async () => {
    const fetchImpl = mockFetch(() => imageResponse(IMAGE_BYTES, { headers: { 'content-length': String(3 * 1024 * 1024) } }));
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl, maxImageBytes: 2 * 1024 * 1024 });
    await assert.rejects(
      () => provider.analyzeMultimodal(PROMPT, [{ mimeType: 'image/jpeg', url: 'https://example.org/big.jpg' }]),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /exceeds maxImageBytes/);
        return true;
      },
    );
    assert.equal(fetchImpl.calls.length, 1, 'body must not be downloaded when content-length already oversized');
  });

  it('rejects oversized images via actual byte length', async () => {
    const fetchImpl = mockFetch(() => imageResponse(IMAGE_BYTES)); // no content-length header
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl, maxImageBytes: 1 });
    await assert.rejects(
      () => provider.analyzeMultimodal(PROMPT, [{ mimeType: 'image/jpeg', url: 'https://example.org/big.jpg' }]),
      (err) => {
        assert.match(err.message, /exceeds maxImageBytes/);
        return true;
      },
    );
  });
});

describe('error handling', () => {
  it('malformed JSON throws SyntaxError', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ candidates: [{ content: { parts: [{ text: '{ not json' }], role: 'model' } }] }));
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    await assert.rejects(() => provider.completeText(PROMPT, VerdictSchema), SyntaxError);
  });

  it('schema mismatch throws ZodError', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ candidates: [{ content: { parts: [{ text: '{"verdict":"nope"}' }], role: 'model' } }] }));
    const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
    await assert.rejects(() => provider.completeText(PROMPT, VerdictSchema), (err) => {
      assert.ok(err instanceof z.ZodError);
      return true;
    });
  });

  it('429 and 503 throw retryable GeminiHttpError', async () => {
    for (const status of [429, 503]) {
      const fetchImpl = mockFetch(() => errorResponse(status, 'rate limited or overloaded'));
      const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
      await assert.rejects(() => provider.completeText(PROMPT), (err) => {
        assert.ok(err instanceof GeminiHttpError);
        assert.equal(err.statusCode, status);
        assert.equal(err.providerId, 'gemini-free-http');
        assert.equal(err.retryable, true);
        assert.match(err.message, /rate limited or overloaded/);
        assert.equal(err.name, 'GeminiHttpError');
        return true;
      });
    }
  });

  it('400 and 401 throw non-retryable GeminiHttpError', async () => {
    for (const status of [400, 401]) {
      const fetchImpl = mockFetch(() => errorResponse(status, 'bad request'));
      const provider = new GeminiFreeHttpProvider({ apiKey: API_KEY, fetchImpl });
      await assert.rejects(() => provider.completeText(PROMPT), (err) => {
        assert.ok(err instanceof GeminiHttpError);
        assert.equal(err.statusCode, status);
        assert.equal(err.retryable, false);
        return true;
      });
    }
  });
});
