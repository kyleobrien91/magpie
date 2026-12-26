import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { ConflictError } from '../packages/contracts/dist/index.js';
import {
  AIProviderRouter,
  loadPluginsConfig,
  MagpieOrchestrator,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../packages/core/dist/index.js';
import { MockAIProvider } from '../plugins/ai/mock/dist/index.js';
import { MockPlatformConnector } from '../plugins/connectors/mock/dist/index.js';

function makeBaseConfig(overrides = {}) {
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

function makeProfile(overrides = {}) {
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

function makeFixtureListing(externalId, overrides = {}) {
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
    postedAt: '2026-12-25T10:00:00.000Z',
    status: 'available',
    ...overrides,
  };
}

function makeRouter(storage, textHandler) {
  const ai = new MockAIProvider({
    id: 'mock-ai',
    capabilities: { supportsVision: true },
    textHandler:
      textHandler ??
      (() => ({
        verdict: 'MATCH_HIGH',
        confidence: 0.9,
        reasoning: 'Strong match',
      })),
  });
  return new AIProviderRouter({
    providers: new Map([[ai.id, ai]]),
    routing: {
      intake: ['mock-ai'],
      stage2_match_vision: ['mock-ai'],
      stage2_match_text: ['mock-ai'],
      outreach: ['mock-ai'],
    },
    quotaGovernor: new QuotaGovernor(storage, 0.85),
  });
}

describe('MagpieOrchestrator scanItem edge paths', () => {
  it('should return an empty summary when scanning a non-Searching item', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock', new MockPlatformConnector()]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const draft = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });

      const summary = await orch.scanItem(draft.id);
      assert.equal(summary.discovered, 0);
      assert.equal(summary.leadsCreated.length, 0);
      assert.equal(summary.connectorErrors.length, 0);
    } finally {
      store.close();
    }
  });

  it('should mark disabled connectors as Disabled and skip discovery', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({ id: 'disabled-conn' });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig({
          connectors: { 'disabled-conn': { enabled: false, dryRun: false, config: {} } },
        }),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['disabled-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(summary.discovered, 0);
      assert.equal(orch.getConnectorHealth('disabled-conn'), 'Disabled');
    } finally {
      store.close();
    }
  });

  it('should mark auth_expired connectors as AuthRequired and record connectorErrors', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({
        id: 'auth-conn',
        healthStatus: 'auth_expired',
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['auth-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(orch.getConnectorHealth('auth-conn'), 'AuthRequired');
      assert.equal(summary.discovered, 0);
      assert.equal(summary.connectorErrors.length, 1);
      assert.match(summary.connectorErrors[0].error, /requires auth/i);
    } finally {
      store.close();
    }
  });

  it('should call availabilityProvider.estimateTravel when listing has no travel estimate', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      let called = 0;
      const availabilityProvider = {
        id: 'mock-travel',
        async estimateTravel() {
          called += 1;
          return { estimatedMinutes: 25, isBorderline: false };
        },
      };
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('t1')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock-conn', connector]]),
        availabilityProvider,
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(called, 1);
      assert.equal(summary.stage1Passed, 1);
      assert.equal(store.listings.getById('mock-conn:t1')?.estimatedTravelMinutes, 25);
    } finally {
      store.close();
    }
  });

  it('should audit stage2_rejected and skip lead creation when Stage 2 verdict is NO_MATCH', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('rej-1')],
      });
      const aiRouter = makeRouter(store, () => ({
        verdict: 'NO_MATCH',
        confidence: 0.92,
        reasoning: 'Wrong model',
      }));
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter,
        connectors: new Map([['mock-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(summary.stage1Passed, 1);
      assert.equal(summary.stage2Matched, 0);
      assert.equal(summary.leadsCreated.length, 0);

      const logs = store.auditLogs.query({ entityType: 'listing', entityId: 'mock-conn:rej-1' });
      assert.equal(logs.length, 1);
      assert.equal(logs[0]?.event, 'stage2_rejected');
    } finally {
      store.close();
    }
  });

  it('should mark connector Degraded and record error when discovery throws', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({
        id: 'boom-conn',
        listings: [makeFixtureListing('boom-1')],
      });
      connector.discoverListings = async () => {
        throw new Error('upstream 500');
      };
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['boom-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(orch.getConnectorHealth('boom-conn'), 'Degraded');
      assert.equal(summary.connectorErrors.length, 1);
      assert.match(summary.connectorErrors[0].error, /upstream 500/);
    } finally {
      store.close();
    }
  });

  it('should create OutreachPending lead and notify without sending in Draft-Only mode', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const alerts = [];
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('draft-1')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock-conn', connector]]),
        notifier: {
          id: 'mock-ntfy',
          async sendAlert(event) {
            alerts.push(event);
          },
        },
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
        autonomyMode: 'Draft-Only',
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(summary.leadsCreated.length, 1);
      assert.equal(summary.leadsCreated[0]?.state, 'OutreachPending');
      assert.equal(connector.sentMessages.length, 0);
      assert.equal(alerts[0]?.category, 'draft_ready');
    } finally {
      store.close();
    }
  });

  it('should block initial draft creation when outgoing guardrails detect PII in item title', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({
        id: 'pii-conn',
        listings: [makeFixtureListing('pii-1')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['pii-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480 email me alex@example.com',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);

      const summary = await orch.scanItem(item.id);
      assert.equal(summary.leadsCreated.length, 0);
      assert.equal(connector.sentMessages.length, 0);
      assert.equal(summary.connectorErrors.length, 1);
      assert.match(summary.connectorErrors[0].error, /Guardrail blocked initial draft/);
    } finally {
      store.close();
    }
  });
});

describe('MagpieOrchestrator undo and cancellation paths', () => {
  it('should reject undoFulfilment after grace deadline even before auto-cancel jobs run', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      let currentMs = Date.UTC(2026, 11, 25, 10, 0, 0);
      const clock = () => new Date(currentMs);
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('l1')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig({ core: { undoGraceWindowSeconds: 180 } }),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock-conn', connector]]),
        userProfile: makeProfile(),
        clock,
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);
      const scan = await orch.scanItem(item.id);
      const lead = scan.leadsCreated[0];
      store.leads.transitionState(lead.id, 'Coordinating');
      store.leads.transitionState(lead.id, 'PickupScheduled');

      const fulfil = await orch.confirmPickedUp(lead.id);
      // Advance beyond grace window without calling processDueJobs()
      currentMs += 181_000;

      assert.throws(
        () => orch.undoFulfilment(lead.id, fulfil.fulfilmentEventId),
        ConflictError,
      );
    } finally {
      store.close();
    }
  });

  it('should allow sendNowCancellation on CancelPending lead and ignore non-CancelPending lead', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('l1'), makeFixtureListing('l2')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig(),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock-conn', connector]]),
        userProfile: makeProfile(),
        clock: () => new Date('2026-12-25T10:00:00.000Z'),
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);
      const scan = await orch.scanItem(item.id);
      const [lead1, lead2] = scan.leadsCreated;
      store.leads.transitionState(lead1.id, 'Coordinating');
      store.leads.transitionState(lead1.id, 'PickupScheduled');

      assert.equal(await orch.sendNowCancellation(lead1.id), undefined);

      await orch.confirmPickedUp(lead1.id);
      const cancelled = await orch.sendNowCancellation(lead2.id);
      assert.equal(cancelled?.state, 'AutoCancelled');
      assert.equal(store.jobs.listPending().length, 0);
    } finally {
      store.close();
    }
  });

  it('should back off failed auto_cancel_lead jobs inside processDueJobs', async () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      let currentMs = Date.UTC(2026, 11, 25, 10, 0, 0);
      const clock = () => new Date(currentMs);
      const connector = new MockPlatformConnector({
        id: 'mock-conn',
        listings: [makeFixtureListing('l1'), makeFixtureListing('l2')],
      });
      const orch = new MagpieOrchestrator({
        config: makeBaseConfig({ core: { undoGraceWindowSeconds: 60 } }),
        storage: store,
        aiRouter: makeRouter(store),
        connectors: new Map([['mock-conn', connector]]),
        userProfile: makeProfile(),
        clock,
      });
      const item = await orch.intakeItem('T480', {
        title: 'T480',
        inclusionKeywords: ['t480'],
        strongKeywords: ['t480'],
      });
      orch.activateItem(item.id);
      const scan = await orch.scanItem(item.id);
      const [lead1, lead2] = scan.leadsCreated;
      store.leads.transitionState(lead1.id, 'Coordinating');
      store.leads.transitionState(lead1.id, 'PickupScheduled');
      await orch.confirmPickedUp(lead1.id);

      // Force sendMessage failure during cancellation
      connector.sendMessage = async () => {
        throw new Error('connector offline');
      };

      currentMs += 61_000;
      const run = await orch.processDueJobs();
      assert.equal(run.processed, 1);
      assert.equal(run.autoCancelled.length, 0);
      assert.equal(store.leads.getById(lead2.id)?.state, 'CancelPending');
      assert.equal(store.jobs.listPending().length, 1);
      assert.match(store.jobs.listPending()[0]?.lastError ?? '', /connector offline/);
    } finally {
      store.close();
    }
  });
});
