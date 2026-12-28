import type {
  INotificationProvider,
  NotificationAction,
  NotificationEvent,
} from '@magpie/contracts';

export type NtfyMode = 'public-redacted' | 'private';

export interface NtfyQuietHoursConfig {
  enabled: boolean;
  startHHMM: string;
  endHHMM: string;
  tz: string;
}

export interface NtfyNotificationProviderOptions {
  topic: string;
  serverUrl?: string;
  pwaBaseUrl?: string;
  mode?: NtfyMode;
  dedupTtlMs?: number;
  quietHours?: NtfyQuietHoursConfig;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}

const DEFAULT_SERVER_URL = 'https://ntfy.sh';
const DEFAULT_DEDUP_TTL_MS = 30 * 60 * 1000;
const DEFAULT_QUIET_HOURS: NtfyQuietHoursConfig = {
  enabled: true,
  startHHMM: '23:00',
  endHHMM: '07:00',
  tz: 'Europe/London',
};

const UK_POSTCODE_FULL = /\b[A-Z]{1,2}[0-9R][0-9A-Z]?\s*[0-9][A-Z]{2}\b/gi;
const UK_POSTCODE_OUTCODE = /\b[A-Z]{1,2}[0-9R][0-9A-Z]?\b/g;
const STREET_ADDRESS = /\b\d{1,3}\s+(?:High Street|High St|Road|Rd|Street|St|Avenue|Ave|Lane|Drive|Close|Court|Gardens|Grove|Hill|Way|Place|Terrace|Mews|Square|Crescent|Parade|End)\b/gi;
const PHONE =
  /(?:\+?44\s?)?7\d{3}\s?\d{3}\s?\d{3}|\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}|0\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}/g;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const EXTERNAL_URL = /\bhttps?:\/\/[^\s<>"'()]+/gi;

export function redactSensitiveText(text: string): string {
  if (!text) return text;
  return text
    .replace(EXTERNAL_URL, '[link in Magpie]')
    .replace(UK_POSTCODE_FULL, '[redacted]')
    .replace(UK_POSTCODE_OUTCODE, '[redacted]')
    .replace(STREET_ADDRESS, '[redacted]')
    .replace(PHONE, '[redacted]')
    .replace(EMAIL, '[redacted]');
}

interface NtfyActionView {
  action: 'view';
  label: string;
  url: string;
}

interface NtfyActionHttp {
  action: 'http';
  label: string;
  url: string;
  method: 'POST';
  headers?: { Authorization: string };
}

type NtfyAction = NtfyActionView | NtfyActionHttp;

interface NtfyPayload {
  topic: string;
  title: string;
  message: string;
  priority: number;
  click: string;
  actions: NtfyAction[];
}

function stripQueryParams(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export class NtfyNotificationProvider implements INotificationProvider {
  readonly id = 'ntfy';

  private readonly topic: string;
  private readonly serverUrl: string;
  private readonly pwaBaseUrl: string | undefined;
  private readonly mode: NtfyMode;
  private readonly dedupTtlMs: number;
  private readonly quietHours: NtfyQuietHoursConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => Date;
  private readonly dedup = new Map<string, number>();

  constructor(options: NtfyNotificationProviderOptions) {
    if (!options.topic) {
      throw new Error('ntfy topic is required');
    }
    this.topic = options.topic;
    this.serverUrl = options.serverUrl ?? DEFAULT_SERVER_URL;
    this.pwaBaseUrl = options.pwaBaseUrl;
    this.mode = options.mode ?? 'public-redacted';
    this.dedupTtlMs = options.dedupTtlMs ?? DEFAULT_DEDUP_TTL_MS;
    this.quietHours = options.quietHours ?? DEFAULT_QUIET_HOURS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.clock = options.clock ?? (() => new Date());
  }

  async sendAlert(event: NotificationEvent, actions: NotificationAction[]): Promise<void> {
    const now = this.clock();
    const nowMs = now.getTime();

    const expiry = this.dedup.get(event.dedupKey);
    if (expiry !== undefined && nowMs < expiry) {
      return;
    }
    this.dedup.set(event.dedupKey, nowMs + this.dedupTtlMs);

    if (this.isQuietHours(now) && !this.isAlwaysAllowed(event)) {
      return;
    }

    const payload = this.buildPayload(event, actions);
    const res = await this.fetchImpl(this.serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch {
        // ignore unreadable error bodies
      }
      throw new Error(`ntfy publish failed (${res.status} ${res.statusText}): ${detail}`);
    }
  }

  private isQuietHours(now: Date): boolean {
    const { enabled, startHHMM, endHHMM, tz } = this.quietHours;
    if (!enabled) {
      return false;
    }
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hourPart = parts.find((p) => p.type === 'hour');
    const minutePart = parts.find((p) => p.type === 'minute');
    if (!hourPart || !minutePart) {
      return false;
    }
    const nowMinutes = Number(hourPart.value) * 60 + Number(minutePart.value);
    const startParts = startHHMM.split(':');
    const endParts = endHHMM.split(':');
    const start = Number(startParts[0]) * 60 + Number(startParts[1]);
    const end = Number(endParts[0]) * 60 + Number(endParts[1]);
    if (start < end) {
      return nowMinutes >= start && nowMinutes < end;
    }
    return nowMinutes >= start || nowMinutes < end;
  }

  private isAlwaysAllowed(event: NotificationEvent): boolean {
    return event.urgent === true || event.category === 'pickup_reminder';
  }

  private buildPayload(event: NotificationEvent, actions: NotificationAction[]): NtfyPayload {
    const redact = this.mode === 'public-redacted';
    return {
      topic: this.topic,
      title: redact ? redactSensitiveText(event.title) : event.title,
      message: redact ? redactSensitiveText(event.body) : event.body,
      priority: event.urgent ? 5 : 3,
      click: this.resolveClickUrl(event),
      actions: actions
        .map((action) => this.mapAction(action))
        .filter((action): action is NtfyAction => action !== null),
    };
  }

  private resolveClickUrl(event: NotificationEvent): string {
    if (this.mode === 'private') {
      return event.deepLinkUrl ?? this.pwaBaseUrl ?? DEFAULT_SERVER_URL;
    }
    if (
      event.deepLinkUrl &&
      this.pwaBaseUrl !== undefined &&
      sameOrigin(event.deepLinkUrl, this.pwaBaseUrl)
    ) {
      return event.deepLinkUrl;
    }
    return this.pwaBaseUrl ?? DEFAULT_SERVER_URL;
  }

  private mapAction(action: NotificationAction): NtfyAction | null {
    if (action.type === 'view') {
      return this.mapViewAction(action);
    }
    return this.mapHttpAction(action);
  }

  private mapViewAction(action: NotificationAction): NtfyAction | null {
    let url = action.url;
    if (this.mode === 'public-redacted') {
      if (this.pwaBaseUrl !== undefined && sameOrigin(action.url, this.pwaBaseUrl)) {
        // private PWA origin: keep as-is
      } else if (this.pwaBaseUrl !== undefined) {
        url = this.pwaBaseUrl;
      } else {
        return null;
      }
    }
    return { action: 'view', label: action.label, url };
  }

  private mapHttpAction(action: NotificationAction): NtfyActionHttp {
    if (action.bearerToken && action.url.includes(action.bearerToken)) {
      throw new Error(
        `http action "${action.label}" must not embed the bearer token in its URL`,
      );
    }
    const httpAction: NtfyActionHttp = {
      action: 'http',
      label: action.label,
      url: stripQueryParams(action.url),
      method: 'POST',
    };
    if (action.bearerToken) {
      httpAction.headers = { Authorization: `Bearer ${action.bearerToken}` };
    }
    return httpAction;
  }
}
