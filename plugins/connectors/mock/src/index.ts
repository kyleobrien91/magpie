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

export interface MockConnectorOptions {
  id?: string;
  supportsMessaging?: boolean;
  listings?: RawListing[];
  healthStatus?: HealthCheckResult['status'];
}

export interface SentMockMessage {
  externalListingId: string;
  threadId: string;
  externalMessageId: string;
  messageText: string;
  idempotencyKey: string;
}

export class MockPlatformConnector implements IPlatformConnector {
  readonly id: string;
  readonly capabilities: ConnectorCapabilities;
  readonly sentMessages: SentMockMessage[] = [];

  private readonly listings: RawListing[];
  private readonly idempotencyMap = new Map<string, SendMessageResult>();
  private healthStatus: HealthCheckResult['status'];

  constructor(options?: MockConnectorOptions) {
    this.id = options?.id ?? 'mock';
    const supportsMessaging = options?.supportsMessaging ?? true;
    this.healthStatus = options?.healthStatus ?? 'ok';
    this.capabilities = {
      supportsSearch: true,
      supportsStreaming: false,
      supportsMessaging,
      messagingTransport: supportsMessaging ? 'api' : 'none',
      supportsImageFetch: true,
      supportsThreadPolling: supportsMessaging,
      rateLimitPolicy: {
        maxRequestsPerWindow: 60,
        windowSeconds: 60,
        minPollIntervalSeconds: 0,
      },
    };
    this.listings = options?.listings ?? createDefaultLondonFixtures();
  }

  setHealthStatus(status: HealthCheckResult['status']): void {
    this.healthStatus = status;
  }

  async healthCheck(): Promise<HealthCheckResult> {
    return {
      status: this.healthStatus,
      lastSyncAt: new Date().toISOString(),
      rateLimitRemaining: 59,
    };
  }

  async refreshAuth(): Promise<boolean> {
    return this.healthStatus === 'ok';
  }

  getAuthInstructions(): string {
    return 'Mock connector requires no authentication.';
  }

  async discoverListings(
    _querySpec: WantedItem,
    _location: { originOutcode: string; maxTravelMinutes: number },
    _sinceCursor?: string,
  ): Promise<DiscoverResult> {
    return {
      listings: this.listings,
      nextCursor: 'mock-cursor-1',
    };
  }

  async getListingDetails(externalId: string): Promise<RawListing> {
    const found = this.listings.find((l) => l.externalId === externalId);
    if (!found) {
      throw new ConnectorError('LISTING_GONE', `Mock listing not found: ${externalId}`);
    }
    return found;
  }

  async sendMessage(
    externalListingId: string,
    threadId: string | undefined,
    messageText: string,
    idempotencyKey: string,
  ): Promise<SendMessageResult> {
    if (!this.capabilities.supportsMessaging) {
      throw new ConnectorError(
        'UNSUPPORTED_CAPABILITY',
        `Connector ${this.id} is read-only and does not support messaging`,
      );
    }

    const existing = this.idempotencyMap.get(idempotencyKey);
    if (existing) {
      return existing;
    }

    const resolvedThreadId = threadId ?? `thread-${externalListingId}`;
    const externalMessageId = `msg-${this.sentMessages.length + 1}`;
    const result: SendMessageResult = {
      externalThreadId: resolvedThreadId,
      externalMessageId,
    };

    this.idempotencyMap.set(idempotencyKey, result);
    this.sentMessages.push({
      externalListingId,
      threadId: resolvedThreadId,
      externalMessageId,
      messageText,
      idempotencyKey,
    });
    return result;
  }

  async pollConversations(_sinceCursor?: string): Promise<PollConversationsResult> {
    return { updates: [], nextCursor: 'mock-poll-1' };
  }
}

export function createDefaultLondonFixtures(): RawListing[] {
  const now = new Date().toISOString();
  return [
    {
      externalId: 'ldn-t480-1',
      url: 'https://example.org/freebies/ldn-t480-1',
      title: 'Free broken ThinkPad T480 laptop for parts',
      description: 'Motherboard dead, battery gone, screen intact with no cracks. Collection from Hackney E8.',
      price: 0,
      isFree: true,
      photos: ['https://example.org/photos/t480-1.jpg'],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      latitude: 51.545,
      longitude: -0.055,
      postedAt: now,
      giverHandle: 'hackney_donor',
      status: 'available',
    },
    {
      externalId: 'ldn-t480-cracked',
      url: 'https://example.org/freebies/ldn-t480-cracked',
      title: 'Free ThinkPad T480 cracked screen',
      description: 'Display smashed, useful only for keyboard.',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'SW9',
      locationPrecision: 'outcode',
      postedAt: now,
      status: 'available',
    },
    {
      externalId: 'ldn-t480-paid',
      url: 'https://example.org/freebies/ldn-t480-paid',
      title: 'ThinkPad T480 working laptop',
      description: 'Good condition.',
      price: 120,
      isFree: false,
      photos: [],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: now,
      status: 'available',
    },
  ];
}
