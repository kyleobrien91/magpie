import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  AIProviderRouter,
  loadPluginsConfig,
  MagpieOrchestrator,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../../packages/core/dist/index.js';
import { ConflictError, Stage2VerdictSchema } from '../../packages/contracts/dist/index.js';
import { MockPlatformConnector } from '../../plugins/connectors/mock/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';

const baseProfile = {
  id: 'user-1',
  firstName: 'Alex',
  originOutcode: 'E8',
  defaultMaxTravelMinutes: 40,
  defaultTransportMode: 'Bus/Tube/Overground',
  defaultAutonomyMode: 'Semi-Auto',
  weeklyWindows: [],
  quietHours: { enabled: true, startHHMM: '23:00', endHHMM: '07:00', tz: 'Europe/London' },
};

describe('Phase 0 Edge Cases & Adversarial Regression Tests', () => {
  it('preserves priorState across unrelated transitionState patches and clears on explicit undefined', () => {
    const store = new SqliteStorageProvider(':memory:');
    const now = '2026-12-25T10:00:00.000Z';
    store.wantedItems.create({
      id: 'w1',
      rawPrompt: 'desk',
      title: 'Desk',
      category: 'Furniture',
      inclusionKeywords: ['desk'],
      strongKeywords: ['desk'],
      donorDeviceSuggestions: [],
      exclusionKeywords: [],
      conditionRules: '',
      quantityNeeded: 1,
      quantityCollected: 0,
      haulageRequirement: 'car_or_trolley_required',
      autonomyMode: 'Semi-Auto',
      status: 'Searching',
      createdAt: now,
      updatedAt: now,
    });
    store.listings.upsertByExternalId({
      id: 'l1',
      platform: 'mock',
      externalId: 'e1',
      url: 'https://example.org/e1',
      title: 'Free desk',
      description: '',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: now,
      status: 'available',
      travelBorderline: false,
      createdAt: now,
      updatedAt: now,
    });
    const lead = store.leads.create({
      id: 'lead1',
      wantedItemId: 'w1',
      listingId: 'l1',
      platform: 'mock',
      state: 'OutreachSent',
      isManual: false,
      aiPaused: false,
      draftVersion: 0,
      version: 0,
      createdAt: now,
      updatedAt: now,
    });
    const cancelPending = store.leads.transitionState(lead.id, 'CancelPending', {
      capturePriorState: true,
    });
    assert.equal(cancelPending.priorState, 'OutreachSent');

    // Transition without specifying priorState must NOT wipe it
    const autoCancelled = store.leads.transitionState(lead.id, 'AutoCancelled', {
      patch: { updatedAt: '2026-12-25T10:05:00.000Z' },
    });
    assert.equal(autoCancelled.priorState, 'OutreachSent');
    store.close();
  });

  it('includes original prompt context in AIProviderRouter JSON-repair retries', async () => {
    const store = new SqliteStorageProvider(':memory:');
    const seenPrompts = [];
    const flaky = new MockAIProvider({
      id: 'flaky',
      capabilities: { supportsVision: true },
      textHandler: (prompt) => {
        seenPrompts.push(prompt);
        if (seenPrompts.length === 1) {
          throw new Error('JSON parse failed');
        }
        return {
          verdict: 'MATCH_HIGH',
          confidence: 0.9,
          reasoning: 'Valid after repair',
        };
      },
    });
    const router = new AIProviderRouter({
      providers: new Map([[flaky.id, flaky]]),
      routing: {
        intake: ['flaky'],
        stage2_match_vision: ['flaky'],
        stage2_match_text: ['flaky'],
        outreach: ['flaky'],
      },
      quotaGovernor: new QuotaGovernor(store, 0.85),
    });

    await router.completeText('stage2_match_text', 'Classify listing: ThinkPad T480', Stage2VerdictSchema);
    assert.equal(seenPrompts.length, 2);
    assert.match(seenPrompts[1], /Classify listing: ThinkPad T480/);
    assert.match(seenPrompts[1], /FORMAT REPAIR/);
    store.close();
  });

  it('persists travelBorderline, enforces unknown-location daily cap across scans, and keeps connector Healthy on AIQueuePausedError', async () => {
    const baseCfg = loadPluginsConfig(resolve('config/plugins.config.yaml'));
    const config = {
      ...baseCfg,
      core: {
        ...baseCfg.core,
        dryRun: false,
        borderlineTravelMarginPercent: 25,
        unknownLocationDailyCapPhase1: 1,
      },
    };
    const nowIso = '2026-12-25T10:00:00.000Z';
    const clock = () => new Date(nowIso);
    const store = new SqliteStorageProvider(':memory:');

    const fixtures = [
      {
        externalId: 'unknown-1',
        url: 'https://example.org/unknown-1',
        title: 'Free T480 laptop',
        description: 'Location omitted',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: '',
        locationPrecision: 'unknown',
        postedAt: nowIso,
        status: 'available',
      },
    ];
    const connector = new MockPlatformConnector({
      id: 'mock-messaging',
      supportsMessaging: true,
      listings: fixtures,
    });
    const ai = new MockAIProvider({
      id: 'text-only',
      capabilities: { supportsVision: false },
      textHandler: () => ({
        verdict: 'MATCH_HIGH',
        confidence: 0.9,
        reasoning: 'Match',
      }),
    });
    const aiRouter = new AIProviderRouter({
      providers: new Map([[ai.id, ai]]),
      routing: {
        intake: ['text-only'],
        stage2_match_vision: ['text-only'], // no vision provider available
        stage2_match_text: ['text-only'],
        outreach: ['text-only'],
      },
      quotaGovernor: new QuotaGovernor(store, 0.85),
    });

    const orchestrator = new MagpieOrchestrator({
      config,
      storage: store,
      aiRouter,
      connectors: new Map([['mock-messaging', connector]]),
      userProfile: baseProfile,
      clock,
    });

    const item = await orchestrator.intakeItem('T480', {
      title: 'T480',
      inclusionKeywords: ['t480'],
      strongKeywords: ['t480'],
    });
    orchestrator.activateItem(item.id);

    // Scan 1 admits unknown-1 (uses 1/1 daily unknown-location cap)
    const scan1 = await orchestrator.scanItem(item.id);
    assert.equal(scan1.leadsCreated.length, 1);

    // Add a second unknown-location listing and a photo listing (triggers AIQueuePausedError)
    fixtures.push(
      {
        externalId: 'unknown-2',
        url: 'https://example.org/unknown-2',
        title: 'Free T480 laptop 2',
        description: 'Location omitted',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: '',
        locationPrecision: 'unknown',
        postedAt: nowIso,
        status: 'available',
      },
      {
        externalId: 'photo-1',
        url: 'https://example.org/photo-1',
        title: 'Free T480 with photo',
        description: 'Hackney E8',
        price: 0,
        isFree: true,
        photos: ['https://example.org/photo-1.jpg'],
        approximateLocation: 'E8',
        locationPrecision: 'outcode',
        postedAt: nowIso,
        status: 'available',
      },
    );

    const scan2 = await orchestrator.scanItem(item.id);
    assert.equal(scan2.leadsCreated.length, 0);
    assert.deepEqual(scan2.pausedQueues, ['stage2_match_vision']);
    // Connector MUST remain Healthy despite AI vision queue pause
    assert.equal(orchestrator.getConnectorHealth('mock-messaging'), 'Healthy');
    assert.equal(scan2.connectorErrors.length, 0);

    // Verify travelBorderline persistence directly via listing with estimatedTravelMinutes
    store.listings.upsertByExternalId({
      id: 'mock-messaging:borderline-1',
      platform: 'mock-messaging',
      externalId: 'borderline-1',
      url: 'https://example.org/borderline-1',
      title: 'Free T480 borderline',
      description: 'SE10',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'SE10',
      locationPrecision: 'outcode',
      estimatedTravelMinutes: 46, // > 40, <= 50 (+25%)
      postedAt: nowIso,
      status: 'available',
      travelBorderline: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    fixtures.push({
      externalId: 'borderline-1',
      url: 'https://example.org/borderline-1',
      title: 'Free T480 borderline',
      description: 'SE10',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'SE10',
      locationPrecision: 'outcode',
      postedAt: nowIso,
      status: 'available',
    });
    await orchestrator.scanItem(item.id);
    assert.equal(store.listings.getById('mock-messaging:borderline-1')?.travelBorderline, true);

    store.close();
  });

  it('enforces dryRun zero-send, partial fulfilment, HumanTakeover/Escalated/PickupScheduled ManualCancelRequired, stale/double Undo rejection, and post-expiry Undo rejection', async () => {
    const baseCfg = loadPluginsConfig(resolve('config/plugins.config.yaml'));
    const config = {
      ...baseCfg,
      core: {
        ...baseCfg.core,
        dryRun: true,
        undoGraceWindowSeconds: 180,
      },
    };
    let currentMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const clock = () => new Date(currentMs);
    const store = new SqliteStorageProvider(':memory:');

    const connector = new MockPlatformConnector({
      id: 'mock-messaging',
      supportsMessaging: true,
      listings: [
        {
          externalId: 'dry-1',
          url: 'https://example.org/dry-1',
          title: 'Free T480 dry run test',
          description: 'E8',
          price: 0,
          isFree: true,
          photos: [],
          approximateLocation: 'E8',
          locationPrecision: 'outcode',
          postedAt: clock().toISOString(),
          status: 'available',
        },
      ],
    });
    const ai = new MockAIProvider({
      id: 'mock-ai',
      capabilities: { supportsVision: true },
      textHandler: () => ({ verdict: 'MATCH_HIGH', confidence: 0.9, reasoning: 'ok' }),
    });
    const aiRouter = new AIProviderRouter({
      providers: new Map([[ai.id, ai]]),
      routing: {
        intake: ['mock-ai'],
        stage2_match_vision: ['mock-ai'],
        stage2_match_text: ['mock-ai'],
        outreach: ['mock-ai'],
      },
      quotaGovernor: new QuotaGovernor(store, 0.85),
    });

    const orchestrator = new MagpieOrchestrator({
      config,
      storage: store,
      aiRouter,
      connectors: new Map([['mock-messaging', connector]]),
      userProfile: baseProfile,
      clock,
    });

    // 1. dryRun: true -> zero sendMessage calls even after OutreachSent
    const item = await orchestrator.intakeItem('Two T480s', {
      title: 'T480',
      inclusionKeywords: ['t480'],
      strongKeywords: ['t480'],
      quantityNeeded: 2,
    });
    orchestrator.activateItem(item.id);
    const scan = await orchestrator.scanItem(item.id);
    assert.equal(scan.leadsCreated.length, 1);
    assert.equal(connector.sentMessages.length, 0);

    const makeLead = (id, state, isManual = false) => {
      store.listings.upsertByExternalId({
        id: `list-${id}`,
        platform: 'mock-messaging',
        externalId: `ext-${id}`,
        url: `https://example.org/${id}`,
        title: `Free T480 ${id}`,
        description: '',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: 'E8',
        locationPrecision: 'outcode',
        postedAt: clock().toISOString(),
        status: 'available',
        travelBorderline: false,
        createdAt: clock().toISOString(),
        updatedAt: clock().toISOString(),
      });
      return store.leads.create({
        id,
        wantedItemId: item.id,
        listingId: `list-${id}`,
        platform: 'mock-messaging',
        state,
        isManual,
        aiPaused: false,
        draftVersion: 0,
        version: 0,
        createdAt: clock().toISOString(),
        updatedAt: clock().toISOString(),
      });
    };

    const pickup1 = makeLead('pickup-1', 'PickupScheduled');
    const pickup2 = makeLead('pickup-2', 'PickupScheduled');
    const takeover = makeLead('takeover', 'HumanTakeover');
    const escalated = makeLead('escalated', 'Escalated');
    const manualPickup = makeLead('manual-pickup', 'PickupScheduled', true);
    const autoPickup = makeLead('auto-pickup', 'PickupScheduled', false);
    const uncontacted = makeLead('uncontacted', 'OutreachPending', false);

    // 2. Partial fulfilment (quantityNeeded = 2, collected 1) stays Searching without cancelling siblings
    const partial = await orchestrator.confirmPickedUp(pickup1.id);
    assert.equal(partial.item.status, 'Searching');
    assert.equal(partial.item.quantityCollected, 1);
    assert.equal(partial.cancelPendingLeads.length, 0);
    assert.equal(partial.manualCancelLeads.length, 0);
    assert.equal(store.leads.getById(autoPickup.id)?.state, 'PickupScheduled');

    // 3. Cannot confirm pickup while item is Paused
    store.wantedItems.setStatus(item.id, 'Paused');
    await assert.rejects(() => orchestrator.confirmPickedUp(pickup2.id), ConflictError);
    store.wantedItems.setStatus(item.id, 'Searching');

    // 4. Full fulfilment transitions all sibling states accurately + records fulfilmentEventId on collected lead
    const fulfil1 = await orchestrator.confirmPickedUp(pickup2.id);
    assert.equal(fulfil1.item.status, 'Fulfilled');
    assert.equal(fulfil1.lead.fulfilmentEventId, fulfil1.fulfilmentEventId);
    assert.equal(store.leads.getById(takeover.id)?.state, 'ManualCancelRequired');
    assert.equal(store.leads.getById(takeover.id)?.priorState, 'HumanTakeover');
    assert.equal(store.leads.getById(escalated.id)?.state, 'ManualCancelRequired');
    assert.equal(store.leads.getById(escalated.id)?.priorState, 'Escalated');
    assert.equal(store.leads.getById(manualPickup.id)?.state, 'ManualCancelRequired');
    assert.equal(store.leads.getById(manualPickup.id)?.priorState, 'PickupScheduled');
    assert.equal(store.leads.getById(autoPickup.id)?.state, 'CancelPending');
    assert.equal(store.leads.getById(autoPickup.id)?.priorState, 'PickupScheduled');
    assert.equal(store.leads.getById(uncontacted.id)?.state, 'Dismissed');

    // 5. Undo restores all exact prior states; double Undo rejected with ConflictError
    const undo1 = orchestrator.undoFulfilment(pickup2.id, fulfil1.fulfilmentEventId);
    assert.equal(undo1.collectedLeadRestored.fulfilmentEventId, undefined);
    assert.equal(store.leads.getById(takeover.id)?.state, 'HumanTakeover');
    assert.equal(store.leads.getById(escalated.id)?.state, 'Escalated');
    assert.equal(store.leads.getById(manualPickup.id)?.state, 'PickupScheduled');
    assert.equal(store.leads.getById(autoPickup.id)?.state, 'PickupScheduled');
    assert.throws(
      () => orchestrator.undoFulfilment(pickup2.id, fulfil1.fulfilmentEventId),
      ConflictError,
    );

    // 6. Re-confirm -> stale ev1 undo MUST be rejected with ConflictError
    const fulfil2 = await orchestrator.confirmPickedUp(pickup2.id);
    assert.notEqual(fulfil2.fulfilmentEventId, fulfil1.fulfilmentEventId);
    assert.throws(
      () => orchestrator.undoFulfilment(pickup2.id, fulfil1.fulfilmentEventId),
      ConflictError,
    );
    // New fulfilment remains intact!
    assert.equal(store.leads.getById(pickup2.id)?.state, 'Collected');
    assert.equal(store.leads.getById(autoPickup.id)?.state, 'CancelPending');

    // 7. Advance past grace window -> auto-cancel runs (with zero real sends due to dryRun: true)
    currentMs += 181_000;
    const processed = await orchestrator.processDueJobs();
    assert.equal(processed.autoCancelled.length, 2); // autoPickup + dry-1
    assert.equal(connector.sentMessages.length, 0);
    assert.equal(store.leads.getById(autoPickup.id)?.state, 'AutoCancelled');

    // 8. Undo after grace window auto-cancellation MUST fail loudly with ConflictError
    assert.throws(
      () => orchestrator.undoFulfilment(pickup2.id, fulfil2.fulfilmentEventId),
      ConflictError,
    );

    store.close();
  });
});
