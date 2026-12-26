import { z } from 'zod';

export const AutonomyModeSchema = z.enum(['Draft-Only', 'Semi-Auto', 'Full Autopilot']);
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>;

export const TransportModeSchema = z.enum([
  'Walk',
  'Cycle',
  'Bus/Tube/Overground',
  'Car',
]);
export type TransportMode = z.infer<typeof TransportModeSchema>;

export const HaulageRequirementSchema = z.enum([
  'fits_in_backpack',
  'tube_portable',
  'car_or_trolley_required',
]);
export type HaulageRequirement = z.infer<typeof HaulageRequirementSchema>;

export const WantedItemStatusSchema = z.enum([
  'DraftIntake',
  'Searching',
  'Paused',
  'Fulfilled',
  'Archived',
]);
export type WantedItemStatus = z.infer<typeof WantedItemStatusSchema>;

export const DonorDeviceSuggestionSchema = z.object({
  name: z.string().min(1),
  partNumber: z.string().min(1).optional(),
  approved: z.boolean().default(false),
});
export type DonorDeviceSuggestion = z.infer<typeof DonorDeviceSuggestionSchema>;

export const WantedItemSchema = z.object({
  id: z.string().min(1),
  rawPrompt: z.string().min(1),
  title: z.string().min(1),
  category: z.string().min(1),
  inclusionKeywords: z.array(z.string().min(1)).default([]),
  strongKeywords: z.array(z.string().min(1)).default([]),
  donorDeviceSuggestions: z.array(DonorDeviceSuggestionSchema).default([]),
  exclusionKeywords: z.array(z.string().min(1)).default([]),
  conditionRules: z.string().default(''),
  quantityNeeded: z.number().int().positive().default(1),
  quantityCollected: z.number().int().nonnegative().default(0),
  maxTravelMinutesOverride: z.number().int().positive().optional(),
  transportModeOverride: TransportModeSchema.optional(),
  haulageRequirement: HaulageRequirementSchema.default('fits_in_backpack'),
  autonomyMode: AutonomyModeSchema.default('Semi-Auto'),
  status: WantedItemStatusSchema.default('DraftIntake'),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type WantedItem = z.infer<typeof WantedItemSchema>;

export const LocationPrecisionSchema = z.enum(['exact', 'outcode', 'borough', 'unknown']);
export type LocationPrecision = z.infer<typeof LocationPrecisionSchema>;

export const ListingStatusSchema = z.enum(['available', 'pending', 'taken', 'removed']);
export type ListingStatus = z.infer<typeof ListingStatusSchema>;

export const ListingSchema = z.object({
  id: z.string().min(1),
  platform: z.string().min(1),
  externalId: z.string().min(1),
  url: z.string().url(),
  title: z.string().min(1),
  description: z.string().default(''),
  price: z.number().nonnegative(),
  isFree: z.boolean(),
  photos: z.array(z.string().url()).default([]),
  approximateLocation: z.string().default(''),
  locationPrecision: LocationPrecisionSchema.default('unknown'),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  estimatedDistanceMiles: z.number().nonnegative().optional(),
  estimatedTravelMinutes: z.number().nonnegative().optional(),
  travelBorderline: z.boolean().default(false),
  postedAt: z.string().datetime(),
  giverHandle: z.string().optional(),
  status: ListingStatusSchema.default('available'),
  duplicateOfListingId: z.string().optional(),
  perceptualHash: z.string().optional(),
  normalizedSignature: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Listing = z.infer<typeof ListingSchema>;

export const LeadStateSchema = z.enum([
  'Detected',
  'ManualOutreachPending',
  'OutreachPending',
  'OutreachSent',
  'Clarifying',
  'Coordinating',
  'HumanTakeover',
  'Escalated',
  'PickupScheduled',
  'Collected',
  'FellThrough',
  'Dismissed',
  'CancelPending',
  'AutoCancelled',
  'ManualCancelRequired',
]);
export type LeadState = z.infer<typeof LeadStateSchema>;

export const Stage2VerdictCodeSchema = z.enum(['MATCH_HIGH', 'MATCH_UNCERTAIN', 'NO_MATCH']);
export type Stage2VerdictCode = z.infer<typeof Stage2VerdictCodeSchema>;

// Note: `.default([])` on clarifyingQuestions reflects Phase 0 OpenCode spike hardening.
export const Stage2VerdictSchema = z.object({
  verdict: Stage2VerdictCodeSchema,
  confidence: z.number().min(0).max(1),
  reasoning: z.string().min(1),
  clarifyingQuestions: z.array(z.string()).default([]),
});
export type Stage2Verdict = z.infer<typeof Stage2VerdictSchema>;

export const ReplyDecisionSchema = z.object({
  action: z.enum(['reply', 'escalate']),
  escalationReason: z.string().optional(),
  draft: z.string().optional(),
});
export type ReplyDecision = z.infer<typeof ReplyDecisionSchema>;

export const PendingDraftSchema = z.object({
  draftId: z.string().min(1),
  draftVersion: z.number().int().positive(),
  text: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type PendingDraft = z.infer<typeof PendingDraftSchema>;

export const LeadSchema = z.object({
  id: z.string().min(1),
  wantedItemId: z.string().min(1),
  listingId: z.string().min(1),
  platform: z.string().min(1),
  state: LeadStateSchema,
  priorState: LeadStateSchema.optional(),
  isManual: z.boolean().default(false),
  aiPaused: z.boolean().default(false),
  externalThreadId: z.string().optional(),
  fulfilmentEventId: z.string().optional(),
  stage2Verdict: Stage2VerdictSchema.optional(),
  draftVersion: z.number().int().nonnegative().default(0),
  pendingDraft: PendingDraftSchema.optional(),
  version: z.number().int().nonnegative().default(0),
  scheduledPickupStart: z.string().datetime().optional(),
  scheduledPickupEnd: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Lead = z.infer<typeof LeadSchema>;

export const MessageDirectionSchema = z.enum(['outbound', 'inbound', 'system']);
export type MessageDirection = z.infer<typeof MessageDirectionSchema>;

export const MessageSendStatusSchema = z.enum(['sending', 'sent', 'ambiguous', 'failed']);
export type MessageSendStatus = z.infer<typeof MessageSendStatusSchema>;

export const MessageSchema = z.object({
  id: z.string().min(1),
  leadId: z.string().min(1),
  direction: MessageDirectionSchema,
  body: z.string(),
  idempotencyKey: z.string().min(1).optional(),
  externalMessageId: z.string().optional(),
  sendStatus: MessageSendStatusSchema.default('sent'),
  createdAt: z.string().datetime(),
});
export type Message = z.infer<typeof MessageSchema>;

export const WeeklyAvailabilityWindowSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6), // 0 = Sunday .. 6 = Saturday
  startHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  tz: z.literal('Europe/London').default('Europe/London'),
});
export type WeeklyAvailabilityWindow = z.infer<typeof WeeklyAvailabilityWindowSchema>;

export const UserProfileSchema = z.object({
  id: z.string().min(1),
  firstName: z.string().min(1),
  originOutcode: z.string().min(2).max(4),
  defaultMaxTravelMinutes: z.number().int().positive().default(45),
  defaultTransportMode: TransportModeSchema.default('Bus/Tube/Overground'),
  defaultAutonomyMode: AutonomyModeSchema.default('Semi-Auto'),
  weeklyWindows: z.array(WeeklyAvailabilityWindowSchema).default([]),
  quietHours: z
    .object({
      enabled: z.boolean().default(true),
      startHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('23:00'),
      endHHMM: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('07:00'),
      tz: z.literal('Europe/London').default('Europe/London'),
    })
    .prefault({}),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const PluginManifestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(['connector', 'ai', 'notification', 'availability', 'storage']),
  version: z.string().min(1),
  enabled: z.boolean().default(true),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const ConfidenceThresholdsSchema = z.object({
  minAutoClaimConfidence: z.number().min(0).max(1).default(0.75),
  minUncertainConfidence: z.number().min(0).max(1).default(0.45),
});
export type ConfidenceThresholds = z.infer<typeof ConfidenceThresholdsSchema>;

export const ActionTokenBaseSchema = z.object({
  actionId: z.string().min(1),
  leadId: z.string().min(1),
  issuedAt: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
});

export const ActionTokenPayloadSchema = z.discriminatedUnion('action', [
  ActionTokenBaseSchema.extend({
    action: z.literal('approve_draft'),
    draftId: z.string().min(1),
    draftVersion: z.number().int().positive(),
  }),
  ActionTokenBaseSchema.extend({
    action: z.literal('skip_lead'),
  }),
  ActionTokenBaseSchema.extend({
    action: z.literal('confirm_pickup'),
  }),
  ActionTokenBaseSchema.extend({
    action: z.literal('fell_through'),
  }),
  ActionTokenBaseSchema.extend({
    action: z.literal('undo'),
    fulfilmentEventId: z.string().min(1),
  }),
]);
export type ActionTokenPayload = z.infer<typeof ActionTokenPayloadSchema>;

export const RateLimitPolicySchema = z.object({
  maxRequestsPerWindow: z.number().int().positive(),
  windowSeconds: z.number().int().positive(),
  minPollIntervalSeconds: z.number().int().nonnegative(),
});
export type RateLimitPolicy = z.infer<typeof RateLimitPolicySchema>;

export const PluginsConfigSchema = z.object({
  version: z.literal(1),
  core: z.object({
    timezone: z.literal('Europe/London').default('Europe/London'),
    dryRun: z.boolean().default(true),
    undoGraceWindowSeconds: z.number().int().positive().default(180),
    purgeRetentionDays: z.number().int().positive().default(30),
    borderlineTravelMarginPercent: z.number().nonnegative().default(25),
    unknownLocationDailyCapPhase1: z.number().int().nonnegative().default(20),
    unknownLocationQuotaSharePercent: z.number().min(0).max(100).default(20),
    confidenceThresholds: ConfidenceThresholdsSchema.prefault({}),
    timeouts: z
      .object({
        pendingLeadExpiryHours: z.number().positive().default(48),
        noReplyFellThroughHours: z.number().positive().default(72),
        escalatedExpiryHours: z.number().positive().default(72),
        coordinatingStaleWarningHours: z.number().positive().default(48),
        coordinatingInactivityHours: z.number().positive().default(96),
        postPickupReminderHours: z.number().positive().default(2),
        postPickupAutoCloseHours: z.number().positive().default(24),
      })
      .prefault({}),
    quota: z
      .object({
        hardCapRatio: z.number().min(0.1).max(1).default(0.85),
      })
      .prefault({}),
  }),
  ai: z.object({
    routing: z.object({
      intake: z.array(z.string().min(1)).default([]),
      stage2_match_vision: z.array(z.string().min(1)).default([]),
      stage2_match_text: z.array(z.string().min(1)).default([]),
      outreach: z.array(z.string().min(1)).default([]),
    }),
    providers: z.record(
      z.string(),
      z
        .object({
          enabled: z.boolean().default(false),
          plugin: z.string().min(1),
          model: z.string().min(1),
          supportsVision: z.boolean().default(false),
          supportsNativeJsonSchema: z.boolean().default(false),
          dailyQuotaLimit: z.number().int().nonnegative().default(1000),
          dailyTokenLimit: z.number().int().positive().optional(),
          requestsPerMinuteLimit: z.number().int().positive().default(15),
        })
        .passthrough(),
    ),
  }),
  notifications: z.object({
    default: z.string().min(1),
    providers: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
  availability: z.object({
    default: z.string().min(1),
    providers: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
  connectors: z.record(
    z.string(),
    z.object({
      enabled: z.boolean().default(false),
      plugin: z.string().min(1),
      dryRun: z.boolean().default(true),
      supportsMessaging: z.boolean().default(false),
      messagingTransport: z.enum(['api', 'email-relay', 'browser-session', 'none']),
      rateLimitPolicy: RateLimitPolicySchema,
    }),
  ),
});
export type PluginsConfig = z.infer<typeof PluginsConfigSchema>;
