import type { IStorageProvider } from '@magpie/contracts';

export interface ProviderQuotaLimits {
  dailyQuotaLimit: number;
  requestsPerMinuteLimit: number;
  dailyTokenLimit?: number;
}

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: 'daily_cap_reached' | 'daily_token_cap_reached' | 'rpm_cap_reached';
  dailyCalls: number;
  effectiveDailyCap: number;
  dailyTokens: number;
  effectiveDailyTokenCap?: number;
  minuteCalls: number;
  effectiveMinuteCap: number;
}

export class QuotaGovernor {
  private readonly storage: IStorageProvider;
  private readonly hardCapRatio: number;

  constructor(storage: IStorageProvider, hardCapRatio = 0.85) {
    this.storage = storage;
    this.hardCapRatio = Math.min(1, Math.max(0.1, hardCapRatio));
  }

  canInvoke(
    providerId: string,
    limits: ProviderQuotaLimits,
    nowIso?: string,
  ): QuotaCheckResult {
    const effectiveDailyCap = Math.floor(limits.dailyQuotaLimit * this.hardCapRatio);
    const effectiveDailyTokenCap =
      limits.dailyTokenLimit !== undefined
        ? Math.floor(limits.dailyTokenLimit * this.hardCapRatio)
        : undefined;
    const effectiveMinuteCap = Math.max(
      1,
      Math.floor(limits.requestsPerMinuteLimit * this.hardCapRatio),
    );

    const daily = this.storage.quota.getWindowUsage(providerId, 86_400, nowIso);
    const minute = this.storage.quota.getWindowUsage(providerId, 60, nowIso);

    if (daily.calls >= effectiveDailyCap) {
      return {
        allowed: false,
        reason: 'daily_cap_reached',
        dailyCalls: daily.calls,
        effectiveDailyCap,
        dailyTokens: daily.tokens,
        effectiveDailyTokenCap,
        minuteCalls: minute.calls,
        effectiveMinuteCap,
      };
    }

    if (effectiveDailyTokenCap !== undefined && daily.tokens >= effectiveDailyTokenCap) {
      return {
        allowed: false,
        reason: 'daily_token_cap_reached',
        dailyCalls: daily.calls,
        effectiveDailyCap,
        dailyTokens: daily.tokens,
        effectiveDailyTokenCap,
        minuteCalls: minute.calls,
        effectiveMinuteCap,
      };
    }

    if (minute.calls >= effectiveMinuteCap) {
      return {
        allowed: false,
        reason: 'rpm_cap_reached',
        dailyCalls: daily.calls,
        effectiveDailyCap,
        dailyTokens: daily.tokens,
        effectiveDailyTokenCap,
        minuteCalls: minute.calls,
        effectiveMinuteCap,
      };
    }

    return {
      allowed: true,
      dailyCalls: daily.calls,
      effectiveDailyCap,
      dailyTokens: daily.tokens,
      effectiveDailyTokenCap,
      minuteCalls: minute.calls,
      effectiveMinuteCap,
    };
  }

  record(providerId: string, totalTokens: number, nowIso?: string): void {
    this.storage.quota.recordUsage(providerId, totalTokens, nowIso);
  }
}
