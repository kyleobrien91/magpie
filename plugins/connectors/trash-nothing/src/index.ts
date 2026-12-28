import {
  ConnectorError,
  type ConnectorCapabilities,
  type ConnectorErrorCode,
  type DiscoverResult,
  type HealthCheckResult,
  type IPlatformConnector,
  type PollConversationsResult,
  type RawListing,
  type SendMessageResult,
  type WantedItem,
} from '@magpie/contracts';

export interface TrashNothingConnectorOptions {
  id?: string;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  resolveOriginCoords?: (outcode: string) => { lat: number; lon: number } | undefined;
}

const DEFAULT_ID = 'trash-nothing';
const DEFAULT_BASE_URL = 'https://trashnothing.com';
const DEFAULT_LATITUDE = 51.5074;
const DEFAULT_LONGITUDE = -0.1278;
const DEFAULT_RADIUS_METERS = 5000;
const DEFAULT_PER_PAGE = 25;

const LONDON_CENTROIDS: Record<string, { lat: number; lon: number }> = {
  E1: { lat: 51.5219, lon: -0.0719 },
  E2: { lat: 51.5295, lon: -0.0773 },
  E8: { lat: 51.545, lon: -0.055 },
  N1: { lat: 51.5328, lon: -0.1022 },
  N4: { lat: 51.5739, lon: -0.1031 },
  NW1: { lat: 51.539, lon: -0.145 },
  NW3: { lat: 51.5545, lon: -0.1714 },
  SE1: { lat: 51.5045, lon: -0.0876 },
  SE5: { lat: 51.4797, lon: -0.0872 },
  SW3: { lat: 51.489, lon: -0.168 },
  SW7: { lat: 51.4957, lon: -0.1739 },
  SW9: { lat: 51.518, lon: -0.112 },
  W1: { lat: 51.515, lon: -0.145 },
  W2: { lat: 51.514, lon: -0.172 },
  WC1: { lat: 51.519, lon: -0.124 },
  WC2: { lat: 51.511, lon: -0.123 },
  EC1: { lat: 51.522, lon: -0.102 },
  E14: { lat: 51.5106, lon: -0.0068 },
  SE10: { lat: 51.4751, lon: -0.006 },
};

const OUTCODE_RE = /\b([A-Za-z]{1,2}[0-9][A-Za-z0-9]?)\s*[0-9][A-Za-z]{2}\b/;
const OUTCODE_ONLY_RE = /\b([A-Za-z]{1,2}[0-9][A-Za-z0-9]?)\b/;

function toFiniteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function detectOutcode(text: string): string | undefined {
  const full = text.match(OUTCODE_RE);
  if (full) return (full[1] ?? '').toUpperCase();
  const only = text.match(OUTCODE_ONLY_RE);
  if (only) return (only[1] ?? '').toUpperCase();
  return undefined;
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

function extractPhotos(photos: unknown): string[] {
  const items = Array.isArray(photos) ? photos : [];
  const urls: string[] = [];
  for (const item of items) {
    let candidate: string | undefined;
    if (typeof item === 'string') {
      candidate = item;
    } else if (item && typeof item === 'object') {
      const obj = item as { url?: string; thumbnail?: string };
      candidate = obj.url ?? obj.thumbnail;
    }
    if (isHttpUrl(candidate)) urls.push(candidate);
  }
  return urls;
}

function normalizeIso(value: unknown): string {
  if (value === null || value === undefined) return new Date().toISOString();
  const d = new Date(value as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

function mapOutcome(outcome: unknown): RawListing['status'] {
  const value = String(outcome ?? '').toLowerCase().trim();
  if (value === 'taken') return 'taken';
  if (value === 'promised') return 'pending';
  if (value === 'withdrawn') return 'removed';
  return 'available';
}

function extractGiverHandle(post: Record<string, unknown>): string | undefined {
  if (typeof post.giverHandle === 'string') return post.giverHandle;
  const user = post.user;
  if (user && typeof user === 'object') {
    const handle = (user as { handle?: unknown }).handle;
    if (typeof handle === 'string') return handle;
  }
  return undefined;
}

function resolvePostLocation(
  post: Record<string, unknown>,
  title: string,
  description: string,
): Pick<RawListing, 'approximateLocation' | 'locationPrecision' | 'latitude' | 'longitude'> {
  const latitude = toFiniteNumber(post.latitude);
  const longitude = toFiniteNumber(post.longitude);
  const hasCoords = latitude != null && longitude != null;
  const outcode = detectOutcode(`${title} ${description}`);
  const locationPrecision: RawListing['locationPrecision'] = hasCoords
    ? 'exact'
    : outcode
      ? 'outcode'
      : 'unknown';
  return {
    approximateLocation: outcode ?? '',
    locationPrecision,
    ...(latitude != null ? { latitude } : {}),
    ...(longitude != null ? { longitude } : {}),
  };
}

function mapPost(post: unknown, baseUrl: string): RawListing {
  const p = post as Record<string, unknown>;
  const postId = p.post_id ?? p.id;
  const externalId = postId == null ? '' : String(postId);
  const url = typeof p.url === 'string' && p.url ? p.url : `${baseUrl}/beta/post/${externalId}`;
  const title = String(p.title ?? p.subject ?? '');
  const description = String(p.content ?? p.description ?? '');
  const giverHandle = extractGiverHandle(p);
  return {
    externalId,
    url,
    title,
    description,
    price: 0,
    isFree: true,
    photos: extractPhotos(p.photos),
    ...resolvePostLocation(p, title, description),
    postedAt: normalizeIso(p.date),
    ...(giverHandle ? { giverHandle } : {}),
    status: mapOutcome(p.outcome),
  };
}

function extractPostsArray(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    for (const key of ['posts', 'data', 'results', 'items']) {
      if (Array.isArray(obj[key])) return obj[key];
    }
  }
  return [];
}

function statusToConnectorErrorCode(status: number): ConnectorErrorCode {
  if (status === 401 || status === 403) return 'AUTH_EXPIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 404) return 'LISTING_GONE';
  if (status >= 500) return 'TRANSIENT_NETWORK';
  return 'TRANSIENT_NETWORK';
}

export class TrashNothingConnector implements IPlatformConnector {
  readonly id: string;
  readonly capabilities: ConnectorCapabilities;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveOriginCoords: TrashNothingConnectorOptions['resolveOriginCoords'];

  constructor(options: TrashNothingConnectorOptions = {}) {
    this.id = options.id ?? DEFAULT_ID;
    this.apiKey = options.apiKey ?? '';
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.resolveOriginCoords = options.resolveOriginCoords;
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
      const url = new URL(`${this.baseUrl}/api/v1.4/posts/search`);
      url.searchParams.set('api_key', this.apiKey);
      url.searchParams.set('types', 'offer');
      url.searchParams.set('sources', 'trashnothing,open_archive_groups');
      url.searchParams.set('latitude', String(DEFAULT_LATITUDE));
      url.searchParams.set('longitude', String(DEFAULT_LONGITUDE));
      url.searchParams.set('radius', String(DEFAULT_RADIUS_METERS));
      url.searchParams.set('per_page', '1');
      await this.fetchJson(url.toString(), { method: 'GET' });
      return { status: 'ok', lastSyncAt: now };
    } catch (err) {
      if (err instanceof ConnectorError) {
        const status =
          err.code === 'AUTH_EXPIRED'
            ? 'auth_expired'
            : err.code === 'RATE_LIMITED'
              ? 'rate_limited'
              : 'degraded';
        return { status, lastSyncAt: now, detail: err.message };
      }
      return { status: 'degraded', lastSyncAt: now, detail: String(err) };
    }
  }

  async refreshAuth(): Promise<boolean> {
    return false;
  }

  getAuthInstructions(): string {
    return 'Obtain a Trash Nothing API key and pass it via the apiKey connector option. The connector is read-only and calls GET /api/v1.4/posts/search with api_key, types=offer, and sources=trashnothing,open_archive_groups; messaging is not supported.';
  }

  async discoverListings(
    querySpec: WantedItem,
    location: { originOutcode: string; maxTravelMinutes: number },
    sinceCursor?: string,
  ): Promise<DiscoverResult> {
    const coords = this.resolveOrigin(location.originOutcode);
    const radius = Math.min(40000, Math.max(5000, Math.round(location.maxTravelMinutes * 350)));
    const searchTerm = querySpec.strongKeywords[0] ?? querySpec.inclusionKeywords[0] ?? querySpec.title;
    const url = new URL(`${this.baseUrl}/api/v1.4/posts/search`);
    url.searchParams.set('api_key', this.apiKey);
    url.searchParams.set('types', 'offer');
    url.searchParams.set('sources', 'trashnothing,open_archive_groups');
    url.searchParams.set('latitude', String(coords.lat));
    url.searchParams.set('longitude', String(coords.lon));
    url.searchParams.set('radius', String(radius));
    if (searchTerm) url.searchParams.set('search', String(searchTerm));
    url.searchParams.set('per_page', String(DEFAULT_PER_PAGE));
    if (sinceCursor) url.searchParams.set('date_min', sinceCursor);

    const data = await this.fetchJson(url.toString(), { method: 'GET' });
    const posts = extractPostsArray(data);
    const listings = posts.map((post) => mapPost(post, this.baseUrl));
    const last = listings[listings.length - 1];
    const nextCursor = last ? last.postedAt : undefined;
    return { listings, nextCursor };
  }

  async getListingDetails(externalId: string): Promise<RawListing> {
    const url = new URL(`${this.baseUrl}/api/v1.4/posts/${externalId}`);
    url.searchParams.set('api_key', this.apiKey);
    const data = await this.fetchJson(url.toString(), { method: 'GET' });
    return mapPost(data, this.baseUrl);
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

  private resolveOrigin(outcode: string): { lat: number; lon: number } {
    if (this.resolveOriginCoords) {
      const custom = this.resolveOriginCoords(outcode);
      if (custom) return custom;
    }
    const key = outcode.toUpperCase().trim();
    return LONDON_CENTROIDS[key] ?? { lat: DEFAULT_LATITUDE, lon: DEFAULT_LONGITUDE };
  }

  private async fetchJson(input: string, init?: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(input, init);
    } catch (cause) {
      throw new ConnectorError('TRANSIENT_NETWORK', 'Trash Nothing network error', { cause });
    }
    if (res.status === 404) {
      throw new ConnectorError('LISTING_GONE', `Trash Nothing API returned 404 for ${input}`);
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch {
        // Ignore failures reading the error body.
      }
      const code = statusToConnectorErrorCode(res.status);
      throw new ConnectorError(code, `Trash Nothing API error ${res.status}`, {
        causeDetail: detail,
        retryable: code === 'TRANSIENT_NETWORK',
      });
    }
    try {
      return await res.json();
    } catch (cause) {
      throw new ConnectorError('TRANSIENT_NETWORK', 'Trash Nothing API returned invalid JSON', { cause });
    }
  }
}
