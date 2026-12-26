import { resolve } from 'node:path';
import {
  AIProviderRouter,
  loadPluginsConfig,
  QuotaGovernor,
} from '../../packages/core/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';

export const DEFAULT_TIMESTAMP = '2026-12-25T10:00:00.000Z';

export function makeBaseConfig(overrides = {}) {
  const baseCfg = loadPluginsConfig(resolve('config/plugins.config.yaml'));
  return {
    ...baseCfg,
    core: {
      ...baseCfg.core,
      dryRun: false,
      undoGraceWindowSeconds: 180,
      ...(overrides.core ?? {}),
    },
    connectors: {
      ...baseCfg.connectors,
      ...(overrides.connectors ?? {}),
    },
  };
}

export function makeUserProfile(overrides = {}) {
  return {
    id: 'user-1',
    firstName: 'Alex',
    originOutcode: 'E8',
    defaultMaxTravelMinutes: 40,
    defaultTransportMode: 'Bus/Tube/Overground',
    defaultAutonomyMode: 'Semi-Auto',
    weeklyWindows: [],
    quietHours: { enabled: true, startHHMM: '23:00', endHHMM: '07:00', tz: 'Europe/London' },
    ...overrides,
  };
}

export function makeWantedItem(overrides = {}) {
  return {
    id: 'item-1',
    rawPrompt: 'ThinkPad T480 LCD',
    title: 'ThinkPad T480 LCD',
    category: 'Electronics',
    inclusionKeywords: ['thinkpad t480'],
    strongKeywords: ['t480'],
    donorDeviceSuggestions: [],
    exclusionKeywords: [],
    conditionRules: '',
    quantityNeeded: 1,
    quantityCollected: 0,
    haulageRequirement: 'fits_in_backpack',
    autonomyMode: 'Semi-Auto',
    status: 'Searching',
    createdAt: DEFAULT_TIMESTAMP,
    updatedAt: DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

export function makeRawListing(externalId, overrides = {}) {
  return {
    externalId,
    url: `https://example.org/${externalId}`,
    title: 'Free ThinkPad T480 laptop',
    description: 'Clean display. Hackney E8.',
    price: 0,
    isFree: true,
    photos: [],
    approximateLocation: 'E8',
    locationPrecision: 'outcode',
    postedAt: DEFAULT_TIMESTAMP,
    status: 'available',
    ...overrides,
  };
}

export function makeListing(id = 'listing-1', overrides = {}) {
  const externalId = overrides.externalId ?? `ext-${id}`;
  return {
    id,
    platform: 'mock',
    ...makeRawListing(externalId, overrides),
    travelBorderline: overrides.travelBorderline ?? false,
    createdAt: overrides.createdAt ?? DEFAULT_TIMESTAMP,
    updatedAt: overrides.updatedAt ?? DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

export function makeLead(id = 'lead-1', wantedItemId = 'item-1', listingId = 'listing-1', overrides = {}) {
  return {
    id,
    wantedItemId,
    listingId,
    platform: 'mock',
    state: 'Detected',
    isManual: false,
    aiPaused: false,
    draftVersion: 0,
    version: 0,
    createdAt: DEFAULT_TIMESTAMP,
    updatedAt: DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

export function makeMockRouter(storage, providersOrHandler, options = {}) {
  const providers = Array.isArray(providersOrHandler)
    ? providersOrHandler
    : [
        new MockAIProvider({
          id: 'mock-ai',
          capabilities: { supportsVision: true },
          textHandler:
            providersOrHandler ??
            (() => ({
              verdict: 'MATCH_HIGH',
              confidence: 0.9,
              reasoning: 'Strong match',
            })),
        }),
      ];

  const ids = providers.map((p) => p.id);
  return new AIProviderRouter({
    providers: new Map(providers.map((p) => [p.id, p])),
    routing: options.routing ?? {
      intake: ids,
      stage2_match_vision: ids,
      stage2_match_text: ids,
      outreach: ids,
    },
    quotaGovernor: options.quotaGovernor ?? new QuotaGovernor(storage, 0.85),
    onQueuePaused: options.onQueuePaused,
  });
}
