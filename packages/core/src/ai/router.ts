import type { z } from 'zod';
import type {
  AICompletionResult,
  AITaskClass,
  IAIProvider,
  ImageInput,
} from '@magpie/contracts';
import type { QuotaGovernor } from '../quota/quota-governor.js';

export class AIQueuePausedError extends Error {
  readonly taskClass: AITaskClass;

  constructor(taskClass: AITaskClass, message: string) {
    super(message);
    this.name = 'AIQueuePausedError';
    this.taskClass = taskClass;
  }
}

export interface AIProviderRouterOptions {
  providers: Map<string, IAIProvider>;
  routing: Record<AITaskClass, string[]>;
  quotaGovernor: QuotaGovernor;
  onQueuePaused?: (taskClass: AITaskClass, reason: string) => void;
}

export class AIProviderRouter {
  private readonly providers: Map<string, IAIProvider>;
  private readonly routing: Record<AITaskClass, string[]>;
  private readonly quotaGovernor: QuotaGovernor;
  private readonly onQueuePaused?: (taskClass: AITaskClass, reason: string) => void;

  constructor(options: AIProviderRouterOptions) {
    this.providers = options.providers;
    this.routing = options.routing;
    this.quotaGovernor = options.quotaGovernor;
    this.onQueuePaused = options.onQueuePaused;
  }

  async completeText<T = string>(
    taskClass: Exclude<AITaskClass, 'stage2_match_vision'>,
    prompt: string,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>> {
    const chain = this.routing[taskClass] ?? [];
    const errors: string[] = [];

    for (const providerId of chain) {
      const provider = this.providers.get(providerId);
      if (!provider) continue;

      const quotaCheck = this.quotaGovernor.canInvoke(provider.id, provider.capabilities);
      if (!quotaCheck.allowed) {
        errors.push(`${providerId}:${quotaCheck.reason}`);
        continue;
      }

      try {
        const result = await this.invokeWithJsonRepair(
          prompt,
          () => provider.completeText(prompt, schema),
          (repairPrompt) => provider.completeText(repairPrompt, schema),
          schema,
        );
        this.quotaGovernor.record(
          provider.id,
          result.inputTokens + result.outputTokens,
        );
        return result;
      } catch (err) {
        errors.push(`${providerId}:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const msg = `No available AI provider for task ${taskClass} (${errors.join('; ') || 'empty chain'})`;
    this.onQueuePaused?.(taskClass, msg);
    throw new AIQueuePausedError(taskClass, msg);
  }

  /**
   * Strictly enforces NO silent vision degradation: only providers declaring
   * `supportsVision === true` are eligible for `stage2_match_vision`.
   */
  async analyzeMultimodal<T>(
    prompt: string,
    imageInputs: ImageInput[],
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>> {
    const chain = this.routing.stage2_match_vision ?? [];
    const errors: string[] = [];

    for (const providerId of chain) {
      const provider = this.providers.get(providerId);
      if (!provider) continue;

      if (!provider.capabilities.supportsVision) {
        // Hard boundary: never degrade vision task to a text-only provider
        errors.push(`${providerId}:no_vision_support`);
        continue;
      }

      const quotaCheck = this.quotaGovernor.canInvoke(provider.id, provider.capabilities);
      if (!quotaCheck.allowed) {
        errors.push(`${providerId}:${quotaCheck.reason}`);
        continue;
      }

      try {
        const result = await this.invokeWithJsonRepair(
          prompt,
          () => provider.analyzeMultimodal(prompt, imageInputs, schema),
          (repairPrompt) => provider.analyzeMultimodal(repairPrompt, imageInputs, schema),
          schema,
        );
        this.quotaGovernor.record(
          provider.id,
          result.inputTokens + result.outputTokens,
        );
        return result;
      } catch (err) {
        errors.push(`${providerId}:${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const msg = `Vision queue paused: no available vision-capable AI provider (${errors.join('; ') || 'empty chain'})`;
    this.onQueuePaused?.('stage2_match_vision', msg);
    throw new AIQueuePausedError('stage2_match_vision', msg);
  }

  /**
   * Per Phase 0 OpenCode spike finding: perform at most 1 JSON-repair retry
   * when structured output fails schema/JSON parsing.
   */
  private async invokeWithJsonRepair<T>(
    originalPrompt: string,
    call: () => Promise<AICompletionResult<T>>,
    repairCall: (repairPrompt: string) => Promise<AICompletionResult<T>>,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>> {
    try {
      return await call();
    } catch (err) {
      if (!schema) throw err;
      const errMessage = err instanceof Error ? err.message : String(err);
      if (!/json|schema|parse|validation/i.test(errMessage)) {
        throw err;
      }
      return await repairCall(
        `${originalPrompt}\n\n[FORMAT REPAIR] Your previous output failed JSON/schema validation (${errMessage}). Return ONLY valid JSON matching the required schema.`,
      );
    }
  }
}
