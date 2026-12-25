import type { z } from 'zod';
import type { HealthCheckStatus } from './errors.js';
import type {
  ActionTokenPayload,
  Lead,
  LeadState,
  Listing,
  Message,
  MessageSendStatus,
  PendingDraft,
  RateLimitPolicy,
  Stage2Verdict,
  TransportMode,
  UserProfile,
  WantedItem,
  WantedItemStatus,
} from './schemas.js';

export type MessagingTransport = 'api' | 'email-relay' | 'browser-session' | 'none';

export interface ConnectorCapabilities {
  supportsSearch: boolean;
  supportsStreaming: boolean;
  supportsMessaging: boolean;
  messagingTransport: MessagingTransport;
  supportsImageFetch: boolean;
  supportsThreadPolling: boolean;
  rateLimitPolicy: RateLimitPolicy;
}

export interface HealthCheckResult {
  status: HealthCheckStatus;
  lastSyncAt: string;
  rateLimitRemaining?: number;
  detail?: string;
}

export interface RawListing {
  externalId: string;
  url: string;
  title: string;
  description: string;
  price: number;
  isFree: boolean;
  photos: string[];
  approximateLocation: string;
  locationPrecision: 'exact' | 'outcode' | 'borough' | 'unknown';
  latitude?: number;
  longitude?: number;
  estimatedTravelMinutes?: number;
  postedAt: string;
  giverHandle?: string;
  status: 'available' | 'pending' | 'taken' | 'removed';
}

export interface DiscoverResult {
  listings: RawListing[];
  nextCursor?: string;
}

export interface SendMessageResult {
  externalThreadId: string;
  externalMessageId: string;
}

export interface ConversationUpdate {
  externalThreadId: string;
  externalMessageId?: string;
  externalListingId: string;
  sender: 'giver' | 'system';
  body?: string;
  listingStatus?: 'available' | 'pending' | 'taken' | 'removed';
  receivedAt: string;
}

export interface PollConversationsResult {
  updates: ConversationUpdate[];
  nextCursor?: string;
}

export interface IPlatformConnector {
  readonly id: string;
  readonly capabilities: ConnectorCapabilities;
  healthCheck(): Promise<HealthCheckResult>;
  refreshAuth(): Promise<boolean>;
  getAuthInstructions(): string;
  discoverListings(
    querySpec: WantedItem,
    location: { originOutcode: string; maxTravelMinutes: number },
    sinceCursor?: string,
  ): Promise<DiscoverResult>;
  getListingDetails(externalId: string): Promise<RawListing>;
  sendMessage(
    externalListingId: string,
    threadId: string | undefined,
    messageText: string,
    idempotencyKey: string,
  ): Promise<SendMessageResult>;
  pollConversations(sinceCursor?: string): Promise<PollConversationsResult>;
}

export type AITaskClass =
  | 'intake'
  | 'stage2_match_vision'
  | 'stage2_match_text'
  | 'outreach';

export interface AIProviderCapabilities {
  supportsVision: boolean;
  supportsNativeJsonSchema: boolean;
  dailyQuotaLimit: number;
  dailyTokenLimit?: number;
  requestsPerMinuteLimit: number;
}

export interface ImageInput {
  mimeType: string;
  dataBase64?: string;
  url?: string;
}

export interface AICompletionResult<T = string> {
  value: T;
  rawText: string;
  inputTokens: number;
  outputTokens: number;
  providerId: string;
  model: string;
}

export interface IAIProvider {
  readonly id: string;
  readonly model: string;
  readonly capabilities: AIProviderCapabilities;
  completeText<T = string>(
    prompt: string,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>>;
  analyzeMultimodal<T = Stage2Verdict>(
    prompt: string,
    imageInputs: ImageInput[],
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<AICompletionResult<T>>;
}

export interface NotificationAction {
  label: string;
  type: 'view' | 'http';
  url: string;
  bearerToken?: string;
}

export interface NotificationEvent {
  dedupKey: string;
  category:
    | 'manual_outreach'
    | 'draft_ready'
    | 'escalation'
    | 'manual_cancel'
    | 'pickup_reminder'
    | 'auth_alert'
    | 'quota_alert';
  title: string;
  body: string;
  deepLinkUrl?: string;
  urgent?: boolean;
}

export interface INotificationProvider {
  readonly id: string;
  sendAlert(event: NotificationEvent, actions: NotificationAction[]): Promise<void>;
}

export interface TimeWindow {
  startIso: string;
  endIso: string;
}

export interface TravelEstimate {
  distanceMiles: number;
  estimatedMinutes: number;
  feasible: boolean;
  borderline: boolean;
  mode: TransportMode;
}

export interface IAvailabilityProvider {
  readonly id: string;
  getAvailableWindows(
    profile: UserProfile,
    dateRange: { startIso: string; endIso: string },
    estimatedTravelMinutes: number,
  ): Promise<TimeWindow[]>;
  estimateTravel(
    originOutcode: string,
    listing: Pick<Listing, 'approximateLocation' | 'locationPrecision' | 'latitude' | 'longitude'>,
    mode: TransportMode,
    maxTravelMinutes: number,
    borderlineMarginPercent: number,
  ): Promise<TravelEstimate>;
}

export interface StoredJob {
  id: string;
  jobKey?: string;
  type: string;
  payload: Record<string, unknown>;
  runAt: string;
  attempts: number;
  maxAttempts: number;
  status: 'pending' | 'claimed' | 'done' | 'failed' | 'cancelled';
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  entityType: 'wanted_item' | 'listing' | 'lead' | 'message' | 'system';
  entityId: string;
  event: string;
  detail?: Record<string, unknown>;
  createdAt: string;
}

export interface QuotaUsageSnapshot {
  providerId: string;
  windowStartIso: string;
  windowSeconds: number;
  calls: number;
  tokens: number;
}

export interface IStorageProvider {
  readonly wantedItems: {
    create(item: WantedItem): WantedItem;
    update(
      id: string,
      patch: Partial<WantedItem>,
      options?: { expectedVersion?: number },
    ): WantedItem;
    list(status?: WantedItemStatus): WantedItem[];
    get(id: string): WantedItem | undefined;
    setStatus(
      id: string,
      status: WantedItemStatus,
      options?: { expectedVersion?: number },
    ): WantedItem;
    adjustCollectedCount(
      id: string,
      delta: number,
      options?: { expectedVersion?: number },
    ): WantedItem;
  };
  readonly listings: {
    upsertByExternalId(listing: Listing): Listing;
    getById(id: string): Listing | undefined;
    list(): Listing[];
    findDedupCandidates(listing: Listing): Listing[];
    mergeDuplicate(duplicateId: string, canonicalId: string): void;
    unmergeDuplicate(duplicateId: string): void;
    expireImageCache(olderThanIso: string): number;
  };
  readonly leads: {
    create(lead: Lead): Lead;
    getById(id: string): Lead | undefined;
    transitionState(
      id: string,
      toState: LeadState,
      options?: {
        expectedState?: LeadState;
        expectedVersion?: number;
        capturePriorState?: boolean;
        patch?: Partial<Lead>;
      },
    ): Lead;
    listActiveByItem(wantedItemId: string): Lead[];
    listByItem(wantedItemId: string): Lead[];
    setAiPaused(
      id: string,
      paused: boolean,
      options?: { expectedVersion?: number },
    ): Lead;
    updateDraft(
      id: string,
      draft: PendingDraft,
      options?: { expectedVersion?: number },
    ): Lead;
  };
  readonly messages: {
    appendWithIdempotencyKey(message: Message): { message: Message; created: boolean };
    markSendStatus(
      id: string,
      status: MessageSendStatus,
      externalMessageId?: string,
    ): Message;
    findByIdempotencyKey(idempotencyKey: string): Message | undefined;
    listByLead(leadId: string): Message[];
  };
  readonly actionTokens: {
    create(tokenHash: string, payload: ActionTokenPayload, expiresAtIso: string): void;
    consumeAtomic(
      tokenHash: string,
      nowIso: string,
    ): ActionTokenPayload | undefined;
  };
  readonly jobs: {
    enqueue(job: {
      id: string;
      jobKey?: string;
      type: string;
      payload: Record<string, unknown>;
      runAt: string;
      maxAttempts?: number;
    }): StoredJob;
    claimNext(nowIso: string): StoredJob | undefined;
    ack(id: string): void;
    failWithBackoff(id: string, errorMessage: string, nextRunAtIso: string): void;
    cancelByKey(jobKey: string): number;
    listPending(): StoredJob[];
  };
  readonly quota: {
    recordUsage(providerId: string, tokens: number, nowIso?: string): void;
    getWindowUsage(
      providerId: string,
      windowSeconds: number,
      nowIso?: string,
    ): QuotaUsageSnapshot;
  };
  readonly auditLogs: {
    append(entry: Omit<AuditLogEntry, 'createdAt'> & { createdAt?: string }): AuditLogEntry;
    query(filter?: { entityId?: string; entityType?: AuditLogEntry['entityType'] }): AuditLogEntry[];
    purgeTerminalOlderThan(cutoffIso: string): {
      purgedItems: number;
      purgedLeads: number;
      purgedAuditLogs: number;
    };
  };
  runInTransaction?<T>(fn: () => T): T;
  backup(destinationPath: string): void;
  close(): void;
}
