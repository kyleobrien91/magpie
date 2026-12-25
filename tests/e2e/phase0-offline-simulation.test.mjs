import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  ActionTokenService,
  AIProviderRouter,
  loadPluginsConfig,
  MagpieOrchestrator,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../../packages/core/dist/index.js';
import { MockPlatformConnector } from '../../plugins/connectors/mock/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';

describe('Phase 0 Offline End-to-End Simulation', () => {
  it('runs intake -> Stage 1/2 -> Semi-Auto & capability-gated fallback -> Confirm Picked Up -> state-preserving Undo -> auto-cancel & ManualCancelRequired', async () => {
    const baseCfg = loadPluginsConfig(resolve('config/plugins.config.yaml'));
    const config = {
      ...baseCfg,
      core: {
        ...baseCfg.core,
        dryRun: false, // Exercise mock connector sendMessage calls
        undoGraceWindowSeconds: 180,
      },
    };

    let currentMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const clock = () => new Date(currentMs);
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

    const nowIso = clock().toISOString();
    const messagingConnector = new MockPlatformConnector({
      id: 'mock-messaging',
      supportsMessaging: true,
      listings: [
        {
          externalId: 'auto-1',
          url: 'https://example.org/auto-1',
          title: 'Free ThinkPad T480 broken motherboard',
          description: 'Screen intact, no cracks. Hackney E8.',
          price: 0,
          isFree: true,
          photos: ['https://example.org/auto-1.jpg'],
          approximateLocation: 'E8',
          locationPrecision: 'outcode',
          postedAt: nowIso,
          status: 'available',
        },
        {
          externalId: 'auto-2',
          url: 'https://example.org/auto-2',
          title: 'Free ThinkPad T480 keyboard faulty',
          description: 'Listing mentions screen works but no close-up photo.',
          price: 0,
          isFree: true,
          photos: [],
          approximateLocation: 'E9',
          locationPrecision: 'outcode',
          postedAt: nowIso,
          status: 'available',
        },
        {
          externalId: 'excluded-cracked',
          url: 'https://example.org/cracked',
          title: 'Free ThinkPad T480 cracked screen',
          description: 'Smashed display.',
          price: 0,
          isFree: true,
          photos: [],
          approximateLocation: 'E8',
          locationPrecision: 'outcode',
          postedAt: nowIso,
          status: 'available',
        },
        {
          externalId: 'paid-t480',
          url: 'https://example.org/paid',
          title: 'ThinkPad T480 laptop',
          description: 'Great condition',
          price: 150,
          isFree: false,
          photos: [],
          approximateLocation: 'E8',
          locationPrecision: 'outcode',
          postedAt: nowIso,
          status: 'available',
        },
      ],
    });

    const readOnlyConnector = new MockPlatformConnector({
      id: 'mock-readonly',
      supportsMessaging: false,
      listings: [
        {
          externalId: 'ro-1',
          url: 'https://example.org/ro-1',
          title: 'Free ThinkPad T480 donor laptop',
          description: 'Dead battery, screen fine. Brixton SW9.',
          price: 0,
          isFree: true,
          photos: ['https://example.org/ro-1.jpg'],
          approximateLocation: 'SW9',
          locationPrecision: 'outcode',
          postedAt: nowIso,
          status: 'available',
        },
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
          // Simulate LLM returning MATCH_HIGH with 0.62 confidence -> demoted to MATCH_UNCERTAIN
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

    const aiRouter = new AIProviderRouter({
      providers: new Map([[mockAI.id, mockAI]]),
      routing: {
        intake: ['mock-ai'],
        stage2_match_vision: ['mock-ai'],
        stage2_match_text: ['mock-ai'],
        outreach: ['mock-ai'],
      },
      quotaGovernor: new QuotaGovernor(storage, 0.85),
    });

    const orchestrator = new MagpieOrchestrator({
      config,
      storage,
      aiRouter,
      connectors: new Map([
        ['mock-messaging', messagingConnector],
        ['mock-readonly', readOnlyConnector],
      ]),
      notifier,
      actionTokens,
      userProfile: {
        id: 'user-1',
        firstName: 'Alex',
        originOutcode: 'E8',
        defaultMaxTravelMinutes: 45,
        defaultTransportMode: 'Bus/Tube/Overground',
        defaultAutonomyMode: 'Semi-Auto',
        weeklyWindows: [],
        quietHours: { enabled: true, startHHMM: '23:00', endHHMM: '07:00', tz: 'Europe/London' },
      },
      clock,
    });

    // 1. Intake -> Activate
    const draftItem = await orchestrator.intakeItem('Replacement LCD for ThinkPad T480', {
      title: 'ThinkPad T480 LCD',
      category: 'Electronics / Parts',
      inclusionKeywords: ['thinkpad t480'],
      strongKeywords: ['t480'],
      donorDeviceSuggestions: [{ name: 'ThinkPad T470', approved: true }],
      exclusionKeywords: ['cracked screen'],
      quantityNeeded: 1,
    });
    // Spec invariant: intake always leaves donor suggestions unapproved until user activates
    assert.equal(draftItem.status, 'DraftIntake');
    assert.equal(draftItem.donorDeviceSuggestions[0]?.approved, false);

    const activeItem = orchestrator.activateItem(draftItem.id, ['ThinkPad T470']);
    assert.equal(activeItem.status, 'Searching');
    assert.equal(activeItem.donorDeviceSuggestions[0]?.approved, true);

    // 2. Scan -> Stage 1 & 2 -> capability-gated dispatch
    const scan = await orchestrator.scanItem(activeItem.id);
    assert.equal(scan.discovered, 5);
    assert.equal(scan.stage1Passed, 3); // auto-1, auto-2, ro-1 (cracked & paid filtered)
    assert.equal(scan.stage2Matched, 3);
    assert.equal(scan.leadsCreated.length, 3);

    const leadAuto1 = scan.leadsCreated.find((l) => l.listingId === 'mock-messaging:auto-1');
    const leadAuto2 = scan.leadsCreated.find((l) => l.listingId === 'mock-messaging:auto-2');
    const leadRo1 = scan.leadsCreated.find((l) => l.listingId === 'mock-readonly:ro-1');
    assert.ok(leadAuto1 && leadAuto2 && leadRo1);

    // Messaging-enabled connector sent initial claims automatically (Semi-Auto)
    assert.equal(leadAuto1.state, 'OutreachSent');
    assert.equal(leadAuto2.state, 'OutreachSent');
    assert.equal(messagingConnector.sentMessages.length, 2);
    // auto-2 was demoted to MATCH_UNCERTAIN -> initial message includes clarifying question
    assert.match(
      messagingConnector.sentMessages[1].messageText,
      /Are there any dead lines or scratches on the LCD\?/,
    );

    // Read-only connector fell back cleanly to ManualOutreachPending + push notification
    assert.equal(leadRo1.state, 'ManualOutreachPending');
    assert.equal(leadRo1.isManual, true);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].event.category, 'manual_outreach');

    // Progress leads:
    // - auto-1 -> Coordinating -> PickupScheduled (user picks up this one)
    // - auto-2 -> stays OutreachSent (automated active -> CancelPending -> AutoCancelled)
    // - ro-1 -> Coordinating (manual contacted -> ManualCancelRequired)
    storage.leads.transitionState(leadAuto1.id, 'Coordinating');
    storage.leads.transitionState(leadAuto1.id, 'PickupScheduled');
    storage.leads.transitionState(leadRo1.id, 'Coordinating');

    // 3. First Confirm Picked Up -> enters 3-minute Undo grace window
    const fulfil1 = await orchestrator.confirmPickedUp(leadAuto1.id);
    assert.equal(fulfil1.item.status, 'Fulfilled');
    assert.equal(fulfil1.item.quantityCollected, 1);
    assert.ok(fulfil1.fulfilmentEventId);
    assert.ok(fulfil1.undoToken);
    assert.equal(fulfil1.cancelPendingLeads.length, 1);
    assert.equal(fulfil1.cancelPendingLeads[0].id, leadAuto2.id);
    assert.equal(fulfil1.cancelPendingLeads[0].priorState, 'OutreachSent');
    assert.equal(fulfil1.manualCancelLeads.length, 1);
    assert.equal(fulfil1.manualCancelLeads[0].id, leadRo1.id);
    assert.equal(fulfil1.manualCancelLeads[0].priorState, 'Coordinating');

    // 4. Undo within 3-minute grace window via Bearer HMAC action token
    currentMs += 60_000; // +1 min (< 3 min)
    const undoTokenPayload = actionTokens.verifyAndConsume(fulfil1.undoToken, {
      nowMs: currentMs,
    }).payload;
    assert.equal(undoTokenPayload.action, 'undo');
    const undone = orchestrator.undoFulfilment(
      undoTokenPayload.leadId,
      undoTokenPayload.fulfilmentEventId,
    );
    assert.equal(undone.item.status, 'Searching');
    assert.equal(undone.item.quantityCollected, 0);
    assert.equal(undone.collectedLeadRestored.state, 'PickupScheduled');
    assert.equal(undone.cancelledJobs, 1);
    // Exact prior states restored!
    assert.equal(storage.leads.getById(leadAuto2.id)?.state, 'OutreachSent');
    assert.equal(storage.leads.getById(leadRo1.id)?.state, 'Coordinating');

    // 5. Re-confirm Picked Up, advance past 3-minute grace window, process delayed jobs
    await orchestrator.confirmPickedUp(leadAuto1.id);
    currentMs += 181_000; // +3m01s
    const jobRun = await orchestrator.processDueJobs();
    assert.equal(jobRun.processed, 1);
    assert.equal(jobRun.autoCancelled.length, 1);
    assert.equal(jobRun.autoCancelled[0].id, leadAuto2.id);
    assert.equal(storage.leads.getById(leadAuto2.id)?.state, 'AutoCancelled');
    assert.equal(storage.leads.getById(leadRo1.id)?.state, 'ManualCancelRequired');

    // Polite cancellation message actually sent on mock-messaging connector
    assert.equal(messagingConnector.sentMessages.length, 3);
    assert.match(messagingConnector.sentMessages[2].messageText, /picked one up|pick one up/i);

    storage.close();
  });
});
