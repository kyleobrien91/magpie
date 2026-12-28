import {
  ConnectorError,
  type ConnectorCapabilities,
  type DiscoverResult,
  type HealthCheckResult,
  type IPlatformConnector,
  type PollConversationsResult,
  type RawListing,
  type SendMessageResult,
  type WantedItem,
} from '@magpie/contracts';

export interface GumtreeConnectorOptions {
  id?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}

const DEFAULT_ID = 'gumtree';
const DEFAULT_BASE_URL = 'https://www.gumtree.com';
const FREEBIES_PATH = '/freebies/london';

const CHALLENGE_MARKERS = [
  'cf-turnstile',
  'just a moment',
  'attention required! | cloudflare',
  'challenges.cloudflare.com',
  'verify you are human',
];

const LONDON_BOROUGHS = [
  'city of london',
  'barking and dagenham',
  'barnet',
  'bexley',
  'brent',
  'bromley',
  'camden',
  'croydon',
  'ealing',
  'enfield',
  'hackney',
  'hammersmith',
  'fulham',
  'haringey',
  'islington',
  'kensington',
  'chelsea',
  'kingston',
  'lambeth',
  'lewisham',
  'merton',
  'new ham',
  'newham',
  'redbridge',
  'richmond',
  'southwark',
  'sutton',
  'tower hamlets',
  'waltham forest',
  'wandsworth',
  'westminster',
  'hounslow',
  'hillingdon',
  'harrow',
  'east london',
  'north london',
  'south london',
  'west london',
  'central london',
  'greater london',
];

const OUTCODE_RE = /\b([A-Za-z]{1,2}[0-9][A-Za-z0-9]?)\s*[0-9][A-Za-z]{2}\b/;
const OUTCODE_ONLY_RE = /\b([A-Za-z]{1,2}[0-9][A-Za-z0-9]?)\b/;
const PRICE_RE = /£\s*(\d+(?:,\d{3})*(?:\.\d+)?)/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ');
}

function unescapeHtml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#34;/g, '"')
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function detectOutcode(text: string): string | undefined {
  const full = text.match(OUTCODE_RE);
  if (full) return (full[1] ?? '').toUpperCase();
  const only = text.match(OUTCODE_ONLY_RE);
  if (only) return (only[1] ?? '').toUpperCase();
  return undefined;
}

function isLondonBorough(text: string): boolean {
  const lower = text.toLowerCase();
  return LONDON_BOROUGHS.some((borough) => lower.includes(borough));
}

function isChallengeHtml(html: string): boolean {
  const lower = html.toLowerCase();
  return CHALLENGE_MARKERS.some((marker) => lower.includes(marker));
}

function isZeroResultsPage(html: string): boolean {
  const text = stripTags(html).toLowerCase();
  return /\b0\s*results|no results|nothing found|couldn.t find|no listings/.test(text);
}

function extractCards(html: string): string[] {
  const cards: string[] = [];
  const re = /<article\b[^>]*\bdata-q=['"]search-result['"][^>]*>([\s\S]*?)<\/article>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    cards.push(match[1] ?? '');
  }
  return cards;
}

function lastPathSegment(href: string): string {
  return href.split('/').filter((part) => part.length > 0).pop() ?? '';
}

function extractNumericId(segment: string): string {
  const matched = segment.match(/\d+$/);
  return matched ? (matched[0] ?? segment) : segment;
}

function cardText(card: string, tag: string, className: string): string | undefined {
  const re = new RegExp(
    `<${tag}\\b[^>]*\\bclass="[^"]*\\b${escapeRegExp(className)}\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/${tag}>`,
    'i',
  );
  const match = card.match(re);
  return match ? unescapeHtml(stripTags(match[1] ?? '')).trim() : undefined;
}

function cardTagText(card: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = card.match(re);
  return match ? unescapeHtml(stripTags(match[1] ?? '')).trim() : undefined;
}

function extractPhotos(card: string): string[] {
  const urls: string[] = [];
  const re = /<img\b[^>]*?(?:src|data-src)=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(card))) {
    const src = match[1] ?? '';
    if (isHttpUrl(src)) urls.push(src);
  }
  return urls;
}

function extractPrice(card: string): { price: number; isFree: boolean } {
  const matched = card.match(PRICE_RE);
  if (matched) {
    const price = parseInt((matched[1] ?? '').replace(/,/g, ''), 10);
    if (Number.isFinite(price) && price > 0) return { price, isFree: false };
  }
  return { price: 0, isFree: true };
}

function parsePostedAt(text: string, clock: () => Date): string {
  const t = text.trim();
  if (!t) return clock().toISOString();
  if (/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) {
    const parsed = new Date(t);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  const now = clock();
  const minutes = t.match(/^(\d+)\s*(min|mins|minute|minutes)\s*ago$/i);
  if (minutes) return new Date(now.getTime() - parseInt(minutes[1] ?? '', 10) * 60 * 1000).toISOString();
  const hours = t.match(/^(\d+)\s*(hour|hours|hr|hrs)\s*ago$/i);
  if (hours) return new Date(now.getTime() - parseInt(hours[1] ?? '', 10) * 60 * 60 * 1000).toISOString();
  const days = t.match(/^(\d+)\s*(day|days)\s*ago$/i);
  if (days) return new Date(now.getTime() - parseInt(days[1] ?? '', 10) * 24 * 60 * 60 * 1000).toISOString();
  if (/^yesterday$/i.test(t)) return new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  if (/^today$/i.test(t)) return now.toISOString();
  return now.toISOString();
}

function mapCard(card: string, clock: () => Date): RawListing {
  const linkMatch = card.match(/<a\b[^>]*href=["']([^"']+)["']/i);
  const href = linkMatch ? linkMatch[1] : '';
  let url = '';
  let externalId = '';
  if (href) {
    const absolute = href.startsWith('http://') || href.startsWith('https://');
    url = absolute ? href : `https://www.gumtree.com${href.startsWith('/') ? href : '/' + href}`;
    externalId = extractNumericId(lastPathSegment(href));
  }
  const title = cardTagText(card, 'h2') ?? cardTagText(card, 'h1') ?? '';
  const description = cardText(card, 'div', 'description') ?? cardText(card, 'p', 'description') ?? '';
  const photos = extractPhotos(card);
  const locationText = cardText(card, 'span', 'location') ?? cardText(card, 'div', 'location') ?? '';
  const outcode = detectOutcode(locationText);
  let locationPrecision: RawListing['locationPrecision'] = 'unknown';
  if (outcode) {
    locationPrecision = 'outcode';
  } else if (isLondonBorough(locationText)) {
    locationPrecision = 'borough';
  }
  const { price, isFree } = extractPrice(card);
  const postedText = cardTagText(card, 'time') ?? cardText(card, 'span', 'posted') ?? cardText(card, 'div', 'posted') ?? '';
  return {
    externalId,
    url,
    title,
    description,
    price,
    isFree,
    photos,
    approximateLocation: locationText,
    locationPrecision,
    postedAt: parsePostedAt(postedText, clock),
    status: 'available',
  };
}

function parseGumtreeListingDetails(html: string, externalId: string, url: string): RawListing {
  const clock = () => new Date();
  const title = cardTagText(html, 'h1') ?? cardTagText(html, 'h2') ?? '';
  const description = cardText(html, 'div', 'description') ?? cardText(html, 'p', 'description') ?? '';
  const photos = extractPhotos(html);
  const locationText = cardText(html, 'span', 'location') ?? cardText(html, 'div', 'location') ?? '';
  const outcode = detectOutcode(locationText);
  const locationPrecision: RawListing['locationPrecision'] = outcode ? 'outcode' : 'unknown';
  const { price, isFree } = extractPrice(html);
  const postedText = cardTagText(html, 'time') ?? '';
  return {
    externalId,
    url,
    title,
    description,
    price,
    isFree,
    photos,
    approximateLocation: locationText,
    locationPrecision,
    postedAt: parsePostedAt(postedText, clock),
    status: 'available',
  };
}

export function parseGumtreeSearchHtml(
  html: string,
  options: { clock?: () => Date } = {},
): RawListing[] {
  const clock = options.clock ?? (() => new Date());
  if (isChallengeHtml(html)) {
    throw new ConnectorError('CHALLENGE_REQUIRED', 'Gumtree presented a challenge or CAPTCHA page');
  }
  if (isZeroResultsPage(html)) return [];
  const cards = extractCards(html);
  if (cards.length === 0) {
    throw new ConnectorError(
      'SCHEMA_DRIFT',
      'Gumtree search page returned no data-q="search-result" listing cards; HTML structure may have drifted',
    );
  }
  return cards.map((card) => mapCard(card, clock));
}

export class GumtreeConnector implements IPlatformConnector {
  readonly id: string;
  readonly capabilities: ConnectorCapabilities;

  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => Date;

  constructor(options: GumtreeConnectorOptions = {}) {
    this.id = options.id ?? DEFAULT_ID;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.clock = options.clock ?? (() => new Date());
    this.capabilities = {
      supportsSearch: true,
      supportsStreaming: false,
      supportsMessaging: false,
      messagingTransport: 'none',
      supportsImageFetch: true,
      supportsThreadPolling: false,
      rateLimitPolicy: {
        maxRequestsPerWindow: 60,
        windowSeconds: 60,
        minPollIntervalSeconds: 0,
      },
    };
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const now = new Date().toISOString();
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${FREEBIES_PATH}`, { method: 'GET' });
      const text = await res.text();
      if (res.status === 403 || isChallengeHtml(text)) {
        return { status: 'challenge_required', lastSyncAt: now, detail: 'Gumtree challenge/CAPTCHA detected' };
      }
      if (res.status === 429) {
        return { status: 'rate_limited', lastSyncAt: now };
      }
      if (!res.ok) {
        return { status: 'degraded', lastSyncAt: now, detail: `Gumtree HTTP ${res.status}` };
      }
      return { status: 'ok', lastSyncAt: now };
    } catch (err) {
      return { status: 'degraded', lastSyncAt: now, detail: String(err) };
    }
  }

  async refreshAuth(): Promise<boolean> {
    return false;
  }

  getAuthInstructions(): string {
    return 'Gumtree is unauthenticated for browsing. Provide no apiKey; the connector fetches https://www.gumtree.com/freebies/london with an optional q query parameter. Messaging is not supported; use the listing deep link to contact the giver.';
  }

  async discoverListings(
    querySpec: WantedItem,
    _location: { originOutcode: string; maxTravelMinutes: number },
    _sinceCursor?: string,
  ): Promise<DiscoverResult> {
    const url = new URL(`${this.baseUrl}${FREEBIES_PATH}`);
    const q = querySpec.strongKeywords[0] ?? querySpec.inclusionKeywords[0] ?? querySpec.title;
    if (q) url.searchParams.set('q', String(q));

    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), { method: 'GET' });
    } catch (cause) {
      throw new ConnectorError('TRANSIENT_NETWORK', 'Gumtree network error', { cause });
    }
    if (res.status === 403) {
      throw new ConnectorError('CHALLENGE_REQUIRED', 'Gumtree returned HTTP 403');
    }
    if (res.status === 429) {
      throw new ConnectorError('RATE_LIMITED', 'Gumtree returned HTTP 429');
    }
    if (!res.ok) {
      throw new ConnectorError('TRANSIENT_NETWORK', `Gumtree HTTP ${res.status}`, {
        retryable: true,
      });
    }
    const text = await res.text();
    if (isChallengeHtml(text)) {
      throw new ConnectorError('CHALLENGE_REQUIRED', 'Gumtree presented a challenge or CAPTCHA page');
    }
    const listings = parseGumtreeSearchHtml(text, { clock: this.clock });
    return { listings, nextCursor: undefined };
  }

  async getListingDetails(externalId: string): Promise<RawListing> {
    const url = `${this.baseUrl}/p/${externalId}`;
    let res: Response;
    let text = '';
    try {
      res = await this.fetchImpl(url, { method: 'GET' });
      text = await res.text();
    } catch (cause) {
      throw new ConnectorError('TRANSIENT_NETWORK', 'Gumtree network error', { cause });
    }
    if (res.status === 404 || res.status === 410) {
      throw new ConnectorError('LISTING_GONE', `Gumtree listing ${externalId} is gone`);
    }
    if (res.status === 403 || isChallengeHtml(text)) {
      throw new ConnectorError('CHALLENGE_REQUIRED', 'Gumtree challenge/CAPTCHA detected');
    }
    if (!res.ok) {
      throw new ConnectorError('TRANSIENT_NETWORK', `Gumtree HTTP ${res.status}`, { retryable: true });
    }
    return parseGumtreeListingDetails(text, externalId, url);
  }

  async sendMessage(
    _externalListingId: string,
    _threadId: string | undefined,
    _messageText: string,
    _idempotencyKey: string,
  ): Promise<SendMessageResult> {
    throw new ConnectorError(
      'UNSUPPORTED_CAPABILITY',
      `Connector ${this.id} is read-only and does not support messaging`,
    );
  }

  async pollConversations(_sinceCursor?: string): Promise<PollConversationsResult> {
    return { updates: [] };
  }
}
