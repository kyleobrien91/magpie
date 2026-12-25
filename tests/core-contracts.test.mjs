import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ActionTokenError,
  ActionTokenService,
  AIProviderRouter,
  AIQueuePausedError,
  applyConfidenceThresholds,
  detectInboundEscalation,
  evaluateStage1,
  loadPluginsConfig,
  QuotaGovernor,
  sanitizeUntrustedText,
  SqliteStorageProvider,
  validateOutgoingMessage,
  WorkerPool,
} from '../packages/core/dist/index.js';
import {
  ConflictError,
  healthStatusToBucket,
  Stage2VerdictSchema,
} from '../packages/contracts/dist/index.js';
import { MockAIProvider } from '../plugins/ai/mock/dist/index.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-test-'));
  tempDirs.push(dir);
  return dir;
}

describe('plugins.config.yaml loader', () => {
  it('loads and validates the canonical config/plugins.config.yaml', () => {
    const configPath = resolve('config/plugins.config.yaml');
    const cfg = loadPluginsConfig(configPath);
    assert.equal(cfg.version, 1);
    assert.equal(cfg.core.timezone, 'Europe/London');
    assert.equal(cfg.core.undoGraceWindowSeconds, 180);
    assert.equal(cfg.core.confidenceThresholds.minAutoClaimConfidence, 0.75);
    assert.equal(cfg.core.confidenceThresholds.minUncertainConfidence, 0.45);
    assert.equal(cfg.ai.providers['opencode-nemotron']?.supportsVision, false);
    assert.equal(cfg.ai.providers['gemini-free-http']?.supportsVision, true);
  });
});

describe('healthStatusToBucket', () => {
  it('maps health statuses according to spec', () => {
    assert.equal(healthStatusToBucket('ok'), 'Healthy');
    assert.equal(healthStatusToBucket('degraded'), 'Degraded');
    assert.equal(healthStatusToBucket('rate_limited'), 'Degraded');
    assert.equal(healthStatusToBucket('auth_expired'), 'AuthRequired');
    assert.equal(healthStatusToBucket('challenge_required'), 'AuthRequired');
    assert.equal(healthStatusToBucket('ok', false), 'Disabled');
  });
});

describe('SqliteStorageProvider contract tests', () => {
  it('enforces idempotency, optimistic concurrency, atomic single-use actionTokens, safe purge, and backup', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'magpie.db');
    const backupPath = join(dir, 'backup.db');
    const store = new SqliteStorageProvider(dbPath);

    const oldIso = '2025-01-01T00:00:00.000Z';
    const nowIso = '2026-12-25T12:00:00.000Z';

    // Wanted items
    store.wantedItems.create({
      id: 'item-active',
      rawPrompt: 'ThinkPad T480 screen',
      title: 'ThinkPad T480 LCD',
      category: 'Electronics',
      inclusionKeywords: ['t480'],
      strongKeywords: ['t480'],
      donorDeviceSuggestions: [],
      exclusionKeywords: ['cracked'],
      conditionRules: 'No cracks',
      quantityNeeded: 1,
      quantityCollected: 0,
      haulageRequirement: 'fits_in_backpack',
      autonomyMode: 'Semi-Auto',
      status: 'Searching',
      createdAt: oldIso,
      updatedAt: oldIso,
    });
    store.wantedItems.create({
      id: 'item-archived',
      rawPrompt: 'Old pillow',
      title: 'Pillow',
      category: 'Household',
      inclusionKeywords: ['pillow'],
      strongKeywords: ['pillow'],
      donorDeviceSuggestions: [],
      exclusionKeywords: [],
      conditionRules: 'Clean',
      quantityNeeded: 1,
      quantityCollected: 0,
      haulageRequirement: 'fits_in_backpack',
      autonomyMode: 'Semi-Auto',
      status: 'Archived',
      createdAt: oldIso,
      updatedAt: oldIso,
    });

    // Listings + merge/unmerge + expireImageCache
    store.listings.upsertByExternalId({
      id: 'l-1',
      platform: 'mock',
      externalId: 'ext-1',
      url: 'https://example.org/1',
      title: 'T480 broken',
      description: 'Screen ok',
      price: 0,
      isFree: true,
      photos: ['https://example.org/p1.jpg'],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: oldIso,
      status: 'available',
      travelBorderline: false,
      createdAt: oldIso,
      updatedAt: oldIso,
    });
    store.listings.upsertByExternalId({
      id: 'l-2',
      platform: 'mock',
      externalId: 'ext-2',
      url: 'https://example.org/2',
      title: 'T480 broken dup',
      description: 'Screen ok',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: nowIso,
      status: 'available',
      travelBorderline: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    store.listings.mergeDuplicate('l-2', 'l-1');
    assert.equal(store.listings.getById('l-2')?.duplicateOfListingId, 'l-1');
    store.listings.unmergeDuplicate('l-2');
    assert.equal(store.listings.getById('l-2')?.duplicateOfListingId, undefined);
    assert.equal(store.listings.expireImageCache('2026-01-01T00:00:00.000Z'), 1);
    assert.deepEqual(store.listings.getById('l-1')?.photos, []);

    // Leads + optimistic concurrency
    const activeLead = store.leads.create({
      id: 'lead-active',
      wantedItemId: 'item-active',
      listingId: 'l-1',
      platform: 'mock',
      state: 'Detected',
      isManual: false,
      aiPaused: false,
      draftVersion: 0,
      version: 0,
      createdAt: oldIso,
      updatedAt: oldIso,
    });
    const sentLead = store.leads.transitionState(activeLead.id, 'OutreachSent', {
      expectedVersion: 0,
    });
    assert.equal(sentLead.version, 1);
    assert.throws(
      () =>
        store.leads.transitionState(activeLead.id, 'Coordinating', {
          expectedVersion: 0,
        }),
      ConflictError,
    );

    const terminalLead = store.leads.create({
      id: 'lead-terminal',
      wantedItemId: 'item-archived',
      listingId: 'l-2',
      platform: 'mock',
      state: 'Dismissed',
      isManual: false,
      aiPaused: false,
      draftVersion: 0,
      version: 0,
      createdAt: oldIso,
      updatedAt: oldIso,
    });

    // Messages idempotency
    const m1 = store.messages.appendWithIdempotencyKey({
      id: 'm-1',
      leadId: activeLead.id,
      direction: 'outbound',
      body: 'Hello',
      idempotencyKey: 'idem-1',
      sendStatus: 'sending',
      createdAt: nowIso,
    });
    const m2 = store.messages.appendWithIdempotencyKey({
      id: 'm-2',
      leadId: activeLead.id,
      direction: 'outbound',
      body: 'Hello duplicate',
      idempotencyKey: 'idem-1',
      sendStatus: 'sending',
      createdAt: nowIso,
    });
    assert.equal(m1.created, true);
    assert.equal(m2.created, false);
    assert.equal(m2.message.id, 'm-1');

    // Atomic purge strictly protects active items and non-terminal leads
    const purged = store.auditLogs.purgeTerminalOlderThan('2026-01-01T00:00:00.000Z');
    assert.equal(purged.purgedLeads, 1);
    assert.equal(purged.purgedItems, 1);
    assert.equal(store.leads.getById(terminalLead.id), undefined);
    assert.ok(store.leads.getById(activeLead.id));
    assert.ok(store.wantedItems.get('item-active'));

    // Backup via VACUUM INTO
    store.backup(backupPath);
    assert.equal(existsSync(backupPath), true);
    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    const countRow = backupDb.prepare('SELECT COUNT(*) AS c FROM wanted_items').get();
    backupDb.close();
    assert.equal(countRow.c, 1);

    store.close();
  });
});

describe('ActionTokenService', () => {
  it('enforces HMAC verification, single-use replay protection, draftVersion 409, and dynamic Undo TTL', () => {
    const store = new SqliteStorageProvider(':memory:');
    const tokens = new ActionTokenService({
      secret: 'test-hmac-secret-at-least-16-bytes-long',
      storage: store,
      undoGraceWindowSeconds: 180,
    });

    const nowMs = Date.UTC(2026, 11, 25, 12, 0, 0);
    const issued = tokens.issue(
      {
        action: 'approve_draft',
        leadId: 'lead-1',
        draftId: 'draft-1',
        draftVersion: 2,
      },
      nowMs,
    );

    assert.equal(
      ActionTokenService.extractBearerToken(`Bearer ${issued.token}`),
      issued.token,
    );

    // Tampered token rejected
    assert.throws(
      () => tokens.verifyAndConsume(`${issued.token}x`, { nowMs }),
      ActionTokenError,
    );

    // Superseded draftVersion returns 409 ConflictError
    assert.throws(
      () =>
        tokens.verifyAndConsume(issued.token, {
          nowMs,
          currentDraftId: 'draft-1',
          currentDraftVersion: 3,
        }),
      ConflictError,
    );

    // Matching draftVersion succeeds once
    const verified = tokens.verifyAndConsume(issued.token, {
      nowMs,
      currentDraftId: 'draft-1',
      currentDraftVersion: 2,
    });
    assert.equal(verified.payload.action, 'approve_draft');

    // Replay rejected
    assert.throws(
      () =>
        tokens.verifyAndConsume(issued.token, {
          nowMs,
          currentDraftId: 'draft-1',
          currentDraftVersion: 2,
        }),
      ActionTokenError,
    );

    // Dynamic Undo TTL tied to grace window (180s)
    const undo = tokens.issue(
      { action: 'undo', leadId: 'lead-1', fulfilmentEventId: 'ev-1' },
      nowMs,
    );
    assert.equal(undo.payload.expiresAt - undo.payload.issuedAt, 180);
    assert.throws(
      () => tokens.verifyAndConsume(undo.token, { nowMs: nowMs + 181_000 }),
      ActionTokenError,
    );

    store.close();
  });
});

describe('Guardrails & Null-Byte Sanitization', () => {
  it('blocks PII, payment terms, and codes while allowing outcode-only references', () => {
    const clean = validateOutgoingMessage(
      "Hi, I'm Alex near E8. Is this still available? I can collect Thursday evening.",
    );
    assert.equal(clean.allowed, true);

    assert.equal(
      validateOutgoingMessage('My postcode is SW9 8AA').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Send to 14 Acacia Road').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Email me at alex@example.com').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Call 07700 900123').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Sort code 04-00-75').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Here is my verification code 123456').allowed,
      false,
    );
    assert.equal(
      validateOutgoingMessage('Hi Alex Smith here', { blockedSurnames: ['Smith'] }).allowed,
      false,
    );
  });

  it('detects inbound scam/courier-fee triggers and strips NUL bytes', () => {
    assert.equal(
      detectInboundEscalation('Please pay a £15 courier fee via bank transfer').escalate,
      true,
    );
    assert.equal(
      detectInboundEscalation('Send me the 6-digit code to prove you are real').escalate,
      true,
    );
    assert.equal(
      detectInboundEscalation('Sure, Thursday at 6pm works for pickup!').escalate,
      false,
    );
    assert.equal(sanitizeUntrustedText('bad\u0000text\u0007here\nok'), 'badtexthere\nok');
  });
});

describe('QuotaGovernor & AIProviderRouter', () => {
  it('enforces 85% daily token limit through AIProviderCapabilities', async () => {
    const store = new SqliteStorageProvider(':memory:');
    const tokenCapped = new MockAIProvider({
      id: 'token-capped',
      capabilities: {
        supportsVision: true,
        dailyQuotaLimit: 1000,
        dailyTokenLimit: 100, // 85% = 85 tokens
        requestsPerMinuteLimit: 100,
      },
    });
    const gov = new QuotaGovernor(store, 0.85);
    assert.equal(gov.canInvoke('token-capped', tokenCapped.capabilities).allowed, true);
    gov.record('token-capped', 85);
    const blocked = gov.canInvoke('token-capped', tokenCapped.capabilities);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'daily_token_cap_reached');
    assert.equal(blocked.effectiveDailyTokenCap, 85);
    store.close();
  });

  it('never silently degrades stage2_match_vision to a text-only provider', async () => {
    const store = new SqliteStorageProvider(':memory:');
    const textOnly = new MockAIProvider({
      id: 'text-only',
      capabilities: { supportsVision: false },
    });
    const router = new AIProviderRouter({
      providers: new Map([[textOnly.id, textOnly]]),
      routing: {
        intake: ['text-only'],
        stage2_match_vision: ['text-only'],
        stage2_match_text: ['text-only'],
        outreach: ['text-only'],
      },
      quotaGovernor: new QuotaGovernor(store, 0.85),
    });

    await assert.rejects(
      () =>
        router.analyzeMultimodal(
          'check screen',
          [{ mimeType: 'image/jpeg', url: 'https://example.org/img.jpg' }],
          Stage2VerdictSchema,
        ),
      AIQueuePausedError,
    );
    assert.equal(textOnly.visionCallCount, 0);
    store.close();
  });

  it('enforces 85% daily quota hard cap and retries once on malformed JSON', async () => {
    const store = new SqliteStorageProvider(':memory:');
    let attempts = 0;
    const flaky = new MockAIProvider({
      id: 'flaky',
      capabilities: {
        supportsVision: true,
        dailyQuotaLimit: 10, // 85% = 8 calls
        requestsPerMinuteLimit: 100,
      },
      textHandler: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('JSON parse error on attempt 1');
        }
        return {
          verdict: 'MATCH_HIGH',
          confidence: 0.9,
          reasoning: 'Recovered on retry',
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

    const recovered = await router.completeText(
      'stage2_match_text',
      'test prompt',
      Stage2VerdictSchema,
    );
    assert.equal(recovered.value.verdict, 'MATCH_HIGH');
    assert.deepEqual(recovered.value.clarifyingQuestions, []); // Zod .default([])
    assert.equal(attempts, 2);

    // Exhaust remaining quota up to 8 calls
    for (let i = 0; i < 7; i++) {
      await router.completeText('stage2_match_text', 'test', Stage2VerdictSchema);
    }
    await assert.rejects(
      () => router.completeText('stage2_match_text', 'should block', Stage2VerdictSchema),
      AIQueuePausedError,
    );
    store.close();
  });
});

describe('Stage 1 & Stage 2 deterministic rules', () => {
  const baseItem = {
    id: 'i-1',
    rawPrompt: 'ThinkPad T480 LCD',
    title: 'ThinkPad T480 LCD',
    category: 'Electronics',
    inclusionKeywords: ['thinkpad t480'],
    strongKeywords: ['t480'],
    donorDeviceSuggestions: [
      { name: 'ThinkPad T470', approved: false },
      { name: 'N140HCE-EN1', approved: true },
    ],
    exclusionKeywords: ['cracked'],
    conditionRules: 'No cracks',
    quantityNeeded: 1,
    quantityCollected: 0,
    haulageRequirement: 'fits_in_backpack',
    autonomyMode: 'Semi-Auto',
    status: 'Searching',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
  };

  it('ignores unapproved donor devices, enforces free-only, borderline margin, and unknown-location cap', () => {
    const opts = {
      defaultMaxTravelMinutes: 40,
      borderlineTravelMarginPercent: 25, // cap 50m
      unknownLocationDailyCap: 1,
      unknownLocationUsedToday: 0,
    };

    const unapproved = evaluateStage1(
      baseItem,
      {
        id: 'u1',
        platform: 'mock',
        externalId: 'u1',
        url: 'https://example.org/u1',
        title: 'Free ThinkPad T470 broken',
        description: 'Great panel',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: 'E8',
        locationPrecision: 'outcode',
        estimatedTravelMinutes: 20,
        travelBorderline: false,
        postedAt: '2026-12-25T00:00:00.000Z',
        status: 'available',
        createdAt: '2026-12-25T00:00:00.000Z',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      opts,
    );
    assert.equal(unapproved.passed, false);
    assert.equal(unapproved.reason, 'no_inclusion_match');

    const borderline = evaluateStage1(
      baseItem,
      {
        id: 'b1',
        platform: 'mock',
        externalId: 'b1',
        url: 'https://example.org/b1',
        title: 'Free N140HCE-EN1 panel',
        description: 'Clean',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: 'SE10',
        locationPrecision: 'outcode',
        estimatedTravelMinutes: 48, // > 40, <= 50
        travelBorderline: false,
        postedAt: '2026-12-25T00:00:00.000Z',
        status: 'available',
        createdAt: '2026-12-25T00:00:00.000Z',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      opts,
    );
    assert.equal(borderline.passed, true);
    assert.equal(borderline.travelBorderline, true);

    const unknownCapped = evaluateStage1(
      baseItem,
      {
        id: 'k1',
        platform: 'mock',
        externalId: 'k1',
        url: 'https://example.org/k1',
        title: 'Free T480 laptop',
        description: 'London',
        price: 0,
        isFree: true,
        photos: [],
        approximateLocation: '',
        locationPrecision: 'unknown',
        travelBorderline: false,
        postedAt: '2026-12-25T00:00:00.000Z',
        status: 'available',
        createdAt: '2026-12-25T00:00:00.000Z',
        updatedAt: '2026-12-25T00:00:00.000Z',
      },
      { ...opts, unknownLocationUsedToday: 1 },
    );
    assert.equal(unknownCapped.passed, false);
    assert.equal(unknownCapped.reason, 'unknown_location_cap_exceeded');
  });

  it('applies deterministic confidence demotion thresholds (0.75 / 0.45)', () => {
    const thresholds = { minAutoClaimConfidence: 0.75, minUncertainConfidence: 0.45 };
    const high = applyConfidenceThresholds(
      { verdict: 'MATCH_HIGH', confidence: 0.82, reasoning: 'Strong', clarifyingQuestions: [] },
      thresholds,
    );
    assert.equal(high.effectiveVerdict, 'MATCH_HIGH');
    assert.equal(high.eligibleForAutoClaim, true);

    const demoted = applyConfidenceThresholds(
      {
        verdict: 'MATCH_HIGH',
        confidence: 0.62,
        reasoning: 'Unsure about hairline cracks',
        clarifyingQuestions: ['Any dead lines?'],
      },
      thresholds,
    );
    assert.equal(demoted.effectiveVerdict, 'MATCH_UNCERTAIN');
    assert.equal(demoted.demoted, true);
    assert.equal(demoted.eligibleForAutoClaim, false);

    const rejected = applyConfidenceThresholds(
      { verdict: 'MATCH_UNCERTAIN', confidence: 0.3, reasoning: 'Weak', clarifyingQuestions: [] },
      thresholds,
    );
    assert.equal(rejected.effectiveVerdict, 'NO_MATCH');
    assert.equal(rejected.demoted, true);
  });
});

describe('WorkerPool', () => {
  it('computes normalized text signature and perceptual dhash off the main thread', async () => {
    const pool = new WorkerPool();
    try {
      const sig1 = await pool.normalizeAndSignature('Free ThinkPad T480!', 'Hackney E8.');
      const sig2 = await pool.normalizeAndSignature('hackney e8', 'thinkpad t480 free');
      assert.equal(sig1.signature, sig2.signature);

      const bytes = Array.from({ length: 72 }, (_, i) => i % 256);
      const { hash } = await pool.computeDHash(bytes);
      assert.equal(hash.length, 16);
    } finally {
      await pool.close();
    }
  });
});
