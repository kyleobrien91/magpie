import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ActionTokenService,
  MagpieOrchestrator,
  SqliteStorageProvider,
} from '../../packages/core/dist/index.js';
import { MockPlatformConnector } from '../../plugins/connectors/mock/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';
import {
  makeBaseConfig,
  makeMockRouter,
  makeRawListing,
  makeUserProfile,
} from '../helpers/fixtures.mjs';

function buildSimulationHarness() {
  const config = makeBaseConfig({ core: { dryRun: false, undoGraceWindowSeconds: 180 } });
  let currentMs = Date.UTC(2026, 11, 25, 10, 0, 0);
  const clock = () => new Date(currentMs);
  const advanceMs = (delta) => {
    currentMs += delta;
  };
  const nowIso = clock().toISOString();

  const storage = new SqliteStorageProvider(':memory:');
  const actionTokens = new ActionTokenService({
    secret: 'offline-e2e-hmac-secret-32-bytes-ok',
    storage,
    undoGraceWindowSeconds: config.core.undoGraceWindowSeconds,
  });

  const notifications = [];
  const notifier = {
    id: 'mock-ntfy',
    async sendAlert(event, actions) {
      notifications.push({ event, actions });
    },
  };

  const messagingConnector = new MockPlatformConnector({
    id: 'mock-messaging',
    supportsMessaging: true,
    listings: [
      makeRawListing('auto-1', {
        title: 'Free ThinkPad T480 broken motherboard',
        description: 'Screen intact, no cracks. Hackney E8.',
        photos: ['https://example.org/auto-1.jpg'],
        postedAt: nowIso,
      }),
      makeRawListing('auto-2', {
        title: 'Free ThinkPad T480 keyboard faulty',
        description: 'Listing mentions screen works but no close-up photo.',
        approximateLocation: 'E9',
        postedAt: nowIso,
      }),
      makeRawListing('excluded-cracked', {
        title: 'Free ThinkPad T480 cracked screen',
        description: 'Smashed display.',
        postedAt: nowIso,
      }),
      makeRawListing('paid-t480', {
        title: 'ThinkPad T480 laptop',
        description: 'Great condition',
        price: 150,
        isFree: false,
        postedAt: nowIso,
      }),
    ],
  });

  const readOnlyConnector = new MockPlatformConnector({
    id: 'mock-readonly',
    supportsMessaging: false,
    listings: [
      makeRawListing('ro-1', {
        title: 'Free ThinkPad T480 donor laptop',
        description: 'Dead battery, screen fine. Brixton SW9.',
        photos: ['https://example.org/ro-1.jpg'],
        approximateLocation: 'SW9',
        postedAt: nowIso,
      }),
    ],
  });

  const mockAI = new MockAIProvider({
    id: 'mock-ai',
    capabilities: { supportsVision: true },
    visionHandler: () => ({
      verdict: 'MATCH_HIGH',
      confidence: 0.88,
      reasoning: 'Screen appears intact in thumbnail.',
      clarifyingQuestions: [],
    }),
    textHandler: (prompt) => {
      if (prompt.includes('auto-2') || prompt.includes('keyboard faulty')) {
        return {
          verdict: 'MATCH_HIGH',
          confidence: 0.62,
          reasoning: 'No close-up photo of display.',
          clarifyingQuestions: ['Are there any dead lines or scratches on the LCD?'],
        };
      }
      return 'Screen must have no cracks, dead lines, or heavy pressure marks.';
    },
  });

  const orchestrator = new MagpieOrchestrator({
    config,
    storage,
    aiRouter: makeMockRouter(storage, [mockAI]),
    connectors: new Map([
      ['mock-messaging', messagingConnector],
      ['mock-readonly', readOnlyConnector],
    ]),
    notifier,
    actionTokens,
    userProfile: makeUserProfile({ defaultMaxTravelMinutes: 45 }),
    clock,
  });

  return {
    storage,
    actionTokens,
    notifications,
    messagingConnector,
    orchestrator,
    clock,
    advanceMs,
  };
}

async function runIntakeAndScan(harness) {
  const { orchestrator, messagingConnector, notifications } = harness;
  const draftItem = await orchestrator.intakeItem('Replacement LCD for ThinkPad T480', {
    title: 'ThinkPad T480 LCD',
    category: 'Electronics / Parts',
    inclusionKeywords: ['thinkpad t480'],
    strongKeywords: ['t480'],
    donorDeviceSuggestions: [{ name: 'ThinkPad T470', approved: true }],
    exclusionKeywords: ['cracked screen'],
    quantityNeeded: 1,
  });
  assert.equal(draftItem.status, 'DraftIntake');
  assert.equal(draftItem.donorDeviceSuggestions[0]?.approved, false);

  const activeItem = orchestrator.activateItem(draftItem.id, ['ThinkPad T470']);
  assert.equal(activeItem.status, 'Searching');
  assert.equal(activeItem.donorDeviceSuggestions[0]?.approved, true);

  const scan = await orchestrator.scanItem(activeItem.id);
  assert.equal(scan.discovered, 5);
  assert.equal(scan.stage1Passed, 3);
  assert.equal(scan.stage2Matched, 3);
  assert.equal(scan.leadsCreated.length, 3);

  const leadAuto1 = scan.leadsCreated.find((l) => l.listingId === 'mock-messaging:auto-1');
  const leadAuto2 = scan.leadsCreated.find((l) => l.listingId === 'mock-messaging:auto-2');
  const leadRo1 = scan.leadsCreated.find((l) => l.listingId === 'mock-readonly:ro-1');
  assert.ok(leadAuto1 && leadAuto2 && leadRo1);

  assert.equal(leadAuto1.state, 'OutreachSent');
  assert.equal(leadAuto2.state, 'OutreachSent');
  assert.equal(messagingConnector.sentMessages.length, 2);
  assert.match(
    messagingConnector.sentMessages[1].messageText,
    /Are there any dead lines or scratches on the LCD\?/,
  );

  assert.equal(leadRo1.state, 'ManualOutreachPending');
  assert.equal(leadRo1.isManual, true);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].event.category, 'manual_outreach');

  return { leadAuto1, leadAuto2, leadRo1 };
}

async function verifyConfirmUndoAndAutoCancel(harness, leads) {
  const { storage, orchestrator, actionTokens, messagingConnector, clock, advanceMs } = harness;
  const { leadAuto1, leadAuto2, leadRo1 } = leads;

  storage.leads.transitionState(leadAuto1.id, 'Coordinating');
  storage.leads.transitionState(leadAuto1.id, 'PickupScheduled');
  storage.leads.transitionState(leadRo1.id, 'Coordinating');

  const fulfil1 = await orchestrator.confirmPickedUp(leadAuto1.id);
  assert.equal(fulfil1.item.status, 'Fulfilled');
  assert.equal(fulfil1.item.quantityCollected, 1);
  assert.ok(fulfil1.fulfilmentEventId && fulfil1.undoToken);
  assert.equal(fulfil1.cancelPendingLeads[0]?.id, leadAuto2.id);
  assert.equal(fulfil1.cancelPendingLeads[0]?.priorState, 'OutreachSent');
  assert.equal(fulfil1.manualCancelLeads[0]?.id, leadRo1.id);
  assert.equal(fulfil1.manualCancelLeads[0]?.priorState, 'Coordinating');

  advanceMs(60_000);
  const undoPayload = actionTokens.verifyAndConsume(fulfil1.undoToken, {
    nowMs: clock().getTime(),
  }).payload;
  assert.equal(undoPayload.action, 'undo');

  const undone = orchestrator.undoFulfilment(undoPayload.leadId, undoPayload.fulfilmentEventId);
  assert.equal(undone.item.status, 'Searching');
  assert.equal(undone.item.quantityCollected, 0);
  assert.equal(undone.collectedLeadRestored.state, 'PickupScheduled');
  assert.equal(undone.cancelledJobs, 1);
  assert.equal(storage.leads.getById(leadAuto2.id)?.state, 'OutreachSent');
  assert.equal(storage.leads.getById(leadRo1.id)?.state, 'Coordinating');

  await orchestrator.confirmPickedUp(leadAuto1.id);
  advanceMs(181_000);
  const jobRun = await orchestrator.processDueJobs();
  assert.equal(jobRun.processed, 1);
  assert.equal(jobRun.autoCancelled[0]?.id, leadAuto2.id);
  assert.equal(storage.leads.getById(leadAuto2.id)?.state, 'AutoCancelled');
  assert.equal(storage.leads.getById(leadRo1.id)?.state, 'ManualCancelRequired');
  assert.equal(messagingConnector.sentMessages.length, 3);
  assert.match(messagingConnector.sentMessages[2].messageText, /picked one up|pick one up/i);
}

describe('Phase 0 Offline End-to-End Simulation', () => {
  it('runs intake -> Stage 1/2 -> Semi-Auto & capability-gated fallback -> Confirm Picked Up -> state-preserving Undo -> auto-cancel & ManualCancelRequired', async () => {
    const harness = buildSimulationHarness();
    try {
      const leads = await runIntakeAndScan(harness);
      await verifyConfirmUndoAndAutoCancel(harness, leads);
    } finally {
      harness.storage.close();
    }
  });
});
