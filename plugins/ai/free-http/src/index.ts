import type { z } from 'zod';
import type {
  AICompletionResult,
  AIProviderCapabilities,
  IAIProvider,
  ImageInput,
  Stage2Verdict,
} from '@magpie/contracts';

export interface GeminiFreeHttpProviderOptions {
  id?: string;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  dailyQuotaLimit?: number;
  dailyTokenLimit?: number;
  requestsPerMinuteLimit?: number;
  requestTimeoutMs?: number;
  imageFetchTimeoutMs?: number;
  maxImageBytes?: number;
  fetchImpl?: typeof fetch;
}

export class GeminiHttpError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly providerId: string;

  constructor(statusCode: number, providerId: string, message: string) {
    super(message);
    this.name = 'GeminiHttpError';
    this.statusCode = statusCode;
    this.retryable = statusCode === 429 || statusCode === 503 || statusCode >= 500;
    this.providerId = providerId;
  }
}

interface GeminiContentPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

interface GeminiCandidate {
  content: {
    parts: GeminiContentPart[];
    role: string;
  };
}

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
}

interface GeminiGenerateContentResponse {
  candidates?: GeminiCandidate[];
  usageMetadata?: GeminiUsageMetadata;
}

const DEFAULT_ID = 'gemini-free-http';
const DEFAULT_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_DAILY_QUOTA_LIMIT = 1000;
const DEFAULT_REQUESTS_PER_MINUTE_LIMIT = 15;
const DEFAULT_REQUEST_TIMEOUT_MS = 20000;
const DEFAULT_IMAGE_FETCH_TIMEOUT_MS = 8000;
const DEFAULT_MAX_IMAGE_BYTES = 2 * 1024 * 1024;

function stripMarkdownCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(\w+)?\n([\s\S]*?)\n```\s*$/s);
  return match ? (match[2] ?? trimmed) : trimmed;
}

export class GeminiFreeHttpProvider implements IAIProvider {
  readonly id: string;
  readonly model: string;
  readonly capabilities: AIProviderCapabilities;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly imageFetchTimeoutMs: number;
  private readonly maxImageBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiFreeHttpProviderOptions) {
    this.id = options.id ?? DEFAULT_ID;
    this.model = options.model ?? DEFAULT_MODEL;
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.imageFetchTimeoutMs = options.imageFetchTimeoutMs ?? DEFAULT_IMAGE_FETCH_TIMEOUT_MS;
    this.maxImageBytes = options.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;

    this.capabilities = {
      supportsVision: true,
      supportsNativeJsonSchema: true,
      dailyQuotaLimit: options.dailyQuotaLimit ?? DEFAULT_DAILY_QUOTA_LIMIT,
      dailyTokenLimit: options.dailyTokenLimit,
      requestsPerMinuteLimit: options.requestsPerMinuteLimit ?? DEFAULT_REQUESTS_PER_MINUTE_LIMIT,
    };
  }

  private get generateContentUrl(): string {
    return `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`;
  }

  private requestInit(body: unknown, signal: AbortSignal): RequestInit {
    return {
      method: 'POST',
      headers: {
        'x-goog-api-key': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    };
  }

  private async httpError(res: Response): Promise<GeminiHttpError> {
    let snippet = '';
    try {
      snippet = await res.text();
    } catch {
      // Ignore failures reading the error body.
    }
    return new GeminiHttpError(res.status, this.id, `Gemini API error (${res.status}): ${snippet}`);
  }

  private extractText(data: GeminiGenerateContentResponse): string {
    return data.candidates?.[0]?.content.parts.map((part) => part.text ?? '').join('') ?? '';
  }

  private async generateContent<T = string>(
    parts: GeminiContentPart[],
    schema?: z.ZodType<T>,
  ): Promise<{ value: T; rawText: string; inputTokens: number; outputTokens: number }> {
    const body = {
      contents: [{ role: 'user', parts }],
      generationConfig: schema ? { responseMimeType: 'application/json' } : undefined,
    };
    const res = await this.fetchImpl(this.generateContentUrl, this.requestInit(body, AbortSignal.timeout(this.requestTimeoutMs)));

    if (!res.ok) {
      throw await this.httpError(res);
    }

    const data = (await res.json()) as GeminiGenerateContentResponse;
    const rawText = this.extractText(data);
    const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;

    if (schema) {
      const parsed = JSON.parse(stripMarkdownCodeFences(rawText)); // SyntaxError propagates
      const value = schema.parse(parsed); // ZodError propagates
      return { value, rawText, inputTokens, outputTokens };
    }

    return { value: rawText as T, rawText, inputTokens, outputTokens };
  }

  async completeText<T = string>(
    prompt: string,
    schema?: z.ZodType<T>,
  ): Promise<AICompletionResult<T>> {
    const { value, rawText, inputTokens, outputTokens } = await this.generateContent(
      [{ text: prompt }],
      schema,
    );
    return {
      value,
      rawText,
      inputTokens,
      outputTokens,
      providerId: this.id,
      model: this.model,
    };
  }

  async analyzeMultimodal<T = Stage2Verdict>(
    prompt: string,
    imageInputs: ImageInput[],
    schema?: z.ZodType<T>,
  ): Promise<AICompletionResult<T>> {
    const parts: GeminiContentPart[] = [{ text: prompt }];

    for (const img of imageInputs) {
      if (img.dataBase64) {
        parts.push({ inline_data: { mime_type: img.mimeType, data: img.dataBase64 } });
        continue;
      }

      if (img.url) {
        const res = await this.fetchImpl(img.url, {
          signal: AbortSignal.timeout(this.imageFetchTimeoutMs),
        });
        if (!res.ok) {
          throw await this.httpError(res);
        }

        const contentLength = res.headers.get('content-length');
        if (contentLength !== null && Number(contentLength) > this.maxImageBytes) {
          throw new Error(
            `Image ${img.url} exceeds maxImageBytes (content-length ${contentLength} > ${this.maxImageBytes})`,
          );
        }

        const arrayBuffer = await res.arrayBuffer();
        if (arrayBuffer.byteLength > this.maxImageBytes) {
          throw new Error(
            `Image ${img.url} exceeds maxImageBytes (${arrayBuffer.byteLength} > ${this.maxImageBytes})`,
          );
        }

        const contentType = res.headers.get('content-type') ?? img.mimeType;
        const mimeType = contentType.split(';')[0]?.trim() ?? img.mimeType;
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: Buffer.from(arrayBuffer).toString('base64'),
          },
        });
        continue;
      }

      throw new Error(`ImageInput for ${img.mimeType} provides neither dataBase64 nor url`);
    }

    const { value, rawText, inputTokens, outputTokens } = await this.generateContent(parts, schema);
    return {
      value,
      rawText,
      inputTokens,
      outputTokens,
      providerId: this.id,
      model: this.model,
    };
  }
}
