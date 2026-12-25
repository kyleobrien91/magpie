import type { z } from 'zod';
import type {
  AICompletionResult,
  AIProviderCapabilities,
  IAIProvider,
  ImageInput,
  Stage2Verdict,
} from '@magpie/contracts';

export interface MockAIProviderOptions {
  id?: string;
  model?: string;
  capabilities?: Partial<AIProviderCapabilities>;
  textHandler?: (prompt: string) => unknown;
  visionHandler?: (prompt: string, imageInputs: ImageInput[]) => unknown;
}

export class MockAIProvider implements IAIProvider {
  readonly id: string;
  readonly model: string;
  readonly capabilities: AIProviderCapabilities;
  textCallCount = 0;
  visionCallCount = 0;

  private readonly textHandler?: (prompt: string) => unknown;
  private readonly visionHandler?: (prompt: string, imageInputs: ImageInput[]) => unknown;

  constructor(options?: MockAIProviderOptions) {
    this.id = options?.id ?? 'mock-ai';
    this.model = options?.model ?? 'mock-local-v1';
    this.capabilities = {
      supportsVision: options?.capabilities?.supportsVision ?? true,
      supportsNativeJsonSchema: options?.capabilities?.supportsNativeJsonSchema ?? true,
      dailyQuotaLimit: options?.capabilities?.dailyQuotaLimit ?? 10000,
      dailyTokenLimit: options?.capabilities?.dailyTokenLimit,
      requestsPerMinuteLimit: options?.capabilities?.requestsPerMinuteLimit ?? 600,
    };
    this.textHandler = options?.textHandler;
    this.visionHandler = options?.visionHandler;
  }

  async completeText<T = string>(
    prompt: string,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>> {
    this.textCallCount += 1;
    const rawValue = this.textHandler
      ? this.textHandler(prompt)
      : schema
        ? {
            verdict: 'MATCH_HIGH',
            confidence: 0.85,
            reasoning: 'Mock text match',
            clarifyingQuestions: [],
          }
        : 'Screen must have no cracks, dead pixels, or lines.';

    const value = schema ? schema.parse(rawValue) : (rawValue as T);
    return {
      value,
      rawText: typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue),
      inputTokens: 120,
      outputTokens: 45,
      providerId: this.id,
      model: this.model,
    };
  }

  async analyzeMultimodal<T = Stage2Verdict>(
    prompt: string,
    imageInputs: ImageInput[],
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>> {
    this.visionCallCount += 1;
    if (!this.capabilities.supportsVision) {
      throw new Error(`Provider ${this.id} does not support vision`);
    }
    const rawValue = this.visionHandler
      ? this.visionHandler(prompt, imageInputs)
      : {
          verdict: 'MATCH_HIGH',
          confidence: 0.88,
          reasoning: 'Mock vision match: screen appears intact.',
          clarifyingQuestions: [],
        };

    const value = schema ? schema.parse(rawValue) : (rawValue as T);
    return {
      value,
      rawText: typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue),
      inputTokens: 450,
      outputTokens: 55,
      providerId: this.id,
      model: this.model,
    };
  }
}
