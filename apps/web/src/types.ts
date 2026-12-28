// Browser-safe TypeScript interfaces mirroring the Magpie HTTP API JSON shapes.
// Intentionally has no dependency on @magpie/core (Node-only runtime).

export type TransportMode = 'Walk' | 'Cycle' | 'Bus/Tube/Overground' | 'Car';
export type AutonomyMode = 'Draft-Only' | 'Semi-Auto' | 'Full Autopilot';
export type WantedItemStatus = 'DraftIntake' | 'Searching' | 'Paused' | 'Fulfilled' | 'Archived';
export type LeadState =
  | 'Detected'
  | 'ManualOutreachPending'
  | 'OutreachPending'
  | 'OutreachSent'
  | 'Clarifying'
  | 'Coordinating'
  | 'HumanTakeover'
  | 'Escalated'
  | 'PickupScheduled'
  | 'Collected'
  | 'FellThrough'
  | 'Dismissed'
  | 'CancelPending'
  | 'AutoCancelled'
  | 'ManualCancelRequired';
export type ConnectorHealth = 'Healthy' | 'Degraded' | 'AuthRequired' | 'Disabled';
export type Stage2VerdictCode = 'MATCH_HIGH' | 'MATCH_UNCERTAIN' | 'NO_MATCH';
export type HaulageRequirement = 'fits_in_backpack' | 'tube_portable' | 'car_or_trolley_required';

export interface DonorDeviceSuggestion {
  name: string;
  partNumber?: string;
  approved: boolean;
}

export interface Stage2Verdict {
  verdict: Stage2VerdictCode;
  confidence: number;
  reasoning: string;
  clarifyingQuestions: string[];
}

export interface PendingDraft {
  draftId: string;
  draftVersion: number;
  text: string;
  createdAt: string;
}

export interface WeeklyAvailabilityWindow {
  dayOfWeek: number; // 0 = Sunday .. 6 = Saturday
  startHHMM: string; // HH:MM
  endHHMM: string; // HH:MM
  tz: 'Europe/London';
}

export interface UserProfile {
  id: string;
  firstName: string;
  originOutcode: string;
  defaultMaxTravelMinutes: number;
  defaultTransportMode: TransportMode;
  defaultAutonomyMode: AutonomyMode;
  weeklyWindows: WeeklyAvailabilityWindow[];
  quietHours: {
    enabled: boolean;
    startHHMM: string;
    endHHMM: string;
    tz: 'Europe/London';
  };
}

export interface WantedItem {
  id: string;
  rawPrompt: string;
  title: string;
  category: string;
  inclusionKeywords: string[];
  strongKeywords: string[];
  donorDeviceSuggestions: DonorDeviceSuggestion[];
  exclusionKeywords: string[];
  conditionRules: string;
  quantityNeeded: number;
  quantityCollected: number;
  maxTravelMinutesOverride?: number;
  transportModeOverride?: TransportMode;
  haulageRequirement: HaulageRequirement;
  autonomyMode: AutonomyMode;
  status: WantedItemStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Listing {
  id: string;
  platform: string;
  externalId: string;
  url: string;
  title: string;
  description: string;
  price: number;
  isFree: boolean;
  photos: string[];
  approximateLocation: string;
  locationPrecision: string;
  latitude?: number;
  longitude?: number;
  estimatedDistanceMiles?: number;
  estimatedTravelMinutes?: number;
  travelBorderline: boolean;
  postedAt: string;
  giverHandle?: string;
  status: string;
  duplicateOfListingId?: string;
  perceptualHash?: string;
  normalizedSignature?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Lead {
  id: string;
  wantedItemId: string;
  listingId: string;
  platform: string;
  state: LeadState;
  priorState?: LeadState;
  isManual: boolean;
  aiPaused: boolean;
  externalThreadId?: string;
  fulfilmentEventId?: string;
  stage2Verdict?: Stage2Verdict;
  draftVersion: number;
  pendingDraft?: PendingDraft;
  version: number;
  scheduledPickupStart?: string;
  scheduledPickupEnd?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QuotaStatus {
  allowed: boolean;
  reason?: string;
  dailyUsed: number;
  dailyCap: number;
  rpmUsed: number;
  rpmCap: number;
}

export interface HealthResponse {
  status: 'ok';
  dryRun: boolean;
  timezone: string;
  connectors: Record<string, ConnectorHealth>;
  quota: Record<string, QuotaStatus>;
  counts: { items: number; searchingItems: number; leads: number };
}

export interface ScanSummary {
  wantedItemId?: string;
  discovered: number;
  stage1Passed: number;
  stage2Matched: number;
  leadsCreated: string[];
  errors: string[];
}

export interface ScanResponse {
  summaries: ScanSummary[];
}

export interface ItemsResponse {
  items: WantedItem[];
}

export interface LeadsResponse {
  leads: Lead[];
  listings: Record<string, Listing>;
}

export interface IntakeResponse {
  item: WantedItem;
}

export interface ActivateResponse {
  item: WantedItem;
}

export interface PatchResponse {
  item: WantedItem;
}

export interface TransitionResponse {
  lead: Lead;
}

export interface ConfirmPickedUpResponse {
  item: WantedItem;
  lead: Lead;
  fulfilmentEventId?: string;
  undoToken?: string;
  cancelPendingLeads: Lead[];
  manualCancelLeads: Lead[];
  dismissedLeads: Lead[];
}

export interface UndoResponse {
  item: WantedItem;
  collectedLeadRestored: Lead;
  restoredLeads: Lead[];
  cancelledJobs: number;
}

export interface SendCancelNowResponse {
  lead: Lead | null;
}

export interface ProfileResponse {
  profile: UserProfile;
}
