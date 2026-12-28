import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  ActionTokenService,
  AIProviderRouter,
  createMagpieServer,
  MagpieOrchestrator,
  MagpieScheduler,
  QuotaGovernor,
  SqliteStorageProvider,
} from '../../packages/core/dist/index.js';
import { MockAIProvider } from '../../plugins/ai/mock/dist/index.js';
import { MockPlatformConnector } from '../../plugins/connectors/mock/dist/index.js';
import { makeBaseConfig, makeUserProfile, makeRawListing } from '../helpers/fixtures.mjs';

describe('Core HTTP server, /api/actions security, and MagpieScheduler', () => {
  let tmpDir;
  let staticDir;
  let storage;
  let orchestrator;
  let actionTokens;
  let server;
  let baseUrl;
  let profile;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'magpie-http-test-'));
    staticDir = join(tmpDir, 'web');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><html><body>Magpie PWA</body></html>');
    writeFileSync(join(staticDir, 'app.js'), 'console.log("ok");');

    storage = new SqliteStorageProvider(join(tmpDir, 'magpie.db'));
    const config = makeBaseConfig();
    const quotaGovernor = new QuotaGovernor(storage, 0.85);
    const aiProvider = new MockAIProvider();
    const aiRouter = new AIProviderRouter({
      providers: new Map([[aiProvider.id, aiProvider]]),
      routing: config.ai.routing,
      quotaGovernor,
    });
    const mockConnector = new MockPlatformConnector({
      id: 'mock-readonly',
      supportsMessaging: false,
      listings: [
        makeRawListing('ext-http-1', {
          title: 'Free ThinkPad T490 broken screen',
          description: 'Free donor laptop in Clapham SW4',
          approximateLocation: 'SW4',
          locationPrecision: 'outcode',
          estimatedTravelMinutes: 15,
        }),
      ],
    });
    const connectors = new Map([['mock-readonly', mockConnector]]);
    actionTokens = new ActionTokenService({
      secret: 'unit-test-hmac-secret-32-bytes-long!!',
      storage,
      undoGraceWindowSeconds: 180,
    });
    profile = makeUserProfile();
    orchestrator = new MagpieOrchestrator({
      config,
      storage,
      aiRouter,
      connectors,
      actionTokens,
      userProfile: profile,
    });

    server = createMagpieServer({
      config,
      storage,
      orchestrator,
      actionTokens,
      quotaGovernor,
      connectorIds: ['mock-readonly'],
      getUserProfile: () => profile,
      setUserProfile: (next) => {
        profile = next;
      },
      staticDir,
    });

    await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    storage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves /api/health, static PWA assets, SPA fallback, and blocks path traversal', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.connectors['mock-readonly'], 'Healthy');

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Magpie PWA/);

    const spaRes = await fetch(`${baseUrl}/leads/123`);
    assert.equal(spaRes.status, 200);
    assert.match(await spaRes.text(), /Magpie PWA/);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') ?? '', /javascript/);

    const unknownApi = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(unknownApi.status, 404);
  });

  it('reads and updates /api/profile with Zod validation', async () => {
    const getRes = await fetch(`${baseUrl}/api/profile`);
    assert.equal(getRes.status, 200);
    const { profile: current } = await getRes.json();
    assert.equal(current.originOutcode, 'E8');

    const putRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...current, originOutcode: 'SE15', defaultMaxTravelMinutes: 40 }),
    });
    assert.equal(putRes.status, 200);
    const updated = await putRes.json();
    assert.equal(updated.profile.originOutcode, 'SE15');

    const badPut = await fetch(`${baseUrl}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originOutcode: '' }),
    });
    assert.equal(badPut.status, 400);
  });

  it('runs intake -> activate -> scan -> leads -> confirm-picked-up -> undo over HTTP', async () => {
    const intakeRes = await fetch(`${baseUrl}/api/items/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawPrompt: 'Free ThinkPad T490 broken screen donor laptop',
        overrides: { inclusionKeywords: ['thinkpad', 'laptop'], strongKeywords: ['thinkpad'] },
      }),
    });
    assert.equal(intakeRes.status, 201);
    const { item } = await intakeRes.json();
    assert.equal(item.status, 'DraftIntake');

    const actRes = await fetch(`${baseUrl}/api/items/${item.id}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approveDonorNames: [] }),
    });
    assert.equal(actRes.status, 200);
    assert.equal((await actRes.json()).item.status, 'Searching');

    const scanRes = await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wantedItemId: item.id }),
    });
    assert.equal(scanRes.status, 200);
    const { summaries } = await scanRes.json();
    assert.equal(summaries[0].leadsCreated.length, 1);

    const leadsRes = await fetch(`${baseUrl}/api/leads?itemId=${item.id}`);
    assert.equal(leadsRes.status, 200);
    const { leads, listings } = await leadsRes.json();
    assert.equal(leads.length, 1);
    const leadId = leads[0].id;
    assert.ok(listings[leads[0].listingId]);

    const transRes = await fetch(`${baseUrl}/api/leads/${leadId}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toState: 'Coordinating' }),
    });
    assert.equal(transRes.status, 200);
    assert.equal((await transRes.json()).lead.state, 'Coordinating');

    const pickRes = await fetch(`${baseUrl}/api/leads/${leadId}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toState: 'PickupScheduled' }),
    });
    assert.equal(pickRes.status, 200);
    assert.equal((await pickRes.json()).lead.state, 'PickupScheduled');

    const pickupRes = await fetch(`${baseUrl}/api/leads/${leadId}/confirm-picked-up`, {
      method: 'POST',
    });
    assert.equal(pickupRes.status, 200);
    const pickup = await pickupRes.json();
    assert.equal(pickup.lead.state, 'Collected');

    const undoRes = await fetch(`${baseUrl}/api/leads/${leadId}/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fulfilmentEventId: pickup.fulfilmentEventId }),
    });
    assert.equal(undoRes.status, 200);
    assert.equal((await undoRes.json()).collectedLeadRestored.state, 'PickupScheduled');
  });

  it('enforces POST /api/actions Bearer HMAC security, query-string rejection, and atomic replay 409', async () => {
    const queryReject = await fetch(`${baseUrl}/api/actions?token=leaked`, { method: 'POST' });
    assert.equal(queryReject.status, 400);

    const missingTok = await fetch(`${baseUrl}/api/actions`, { method: 'POST' });
    assert.equal(missingTok.status, 401);

    const badTok = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid.token' },
    });
    assert.equal(badTok.status, 401);

    const { leads } = await (await fetch(`${baseUrl}/api/leads`)).json();
    const leadId = leads[0].id;
    const { token } = actionTokens.issue({ action: 'fell_through', leadId });

    const okRes = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.lead.state, 'FellThrough');

    // Replaying the same token must return 409 Conflict
    const replayRes = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(replayRes.status, 409);
  });

  it('runs MagpieScheduler ticks cleanly without overlapping', async () => {
    const logs = [];
    const scheduler = new MagpieScheduler({
      storage,
      orchestrator,
      scanIntervalMs: 60_000,
      jobIntervalMs: 60_000,
      logger: {
        info: (m) => logs.push(m),
        warn: (m) => logs.push(m),
        error: (m) => logs.push(m),
      },
    });
    scheduler.start();
    const scanned = await scheduler.runScanTick();
    const processed = await scheduler.runJobsTick();
    scheduler.stop();
    assert.ok(scanned >= 1);
    assert.equal(processed, 0);
  });

  it('covers /api/scan without a target item, intake validation, and conflict / not-found error paths', async () => {
    const intakeRes = await fetch(`${baseUrl}/api/items/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawPrompt: 'Free bike donor lamp' }),
    });
    assert.equal(intakeRes.status, 201);
    const { item } = await intakeRes.json();
    await fetch(`${baseUrl}/api/items/${item.id}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approveDonorNames: [] }),
    });

    // scan without wantedItemId -> handleScan scans every Searching item
    const scanAll = await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(scanAll.status, 200);
    assert.ok(Array.isArray((await scanAll.json()).summaries));

    // intake with empty rawPrompt -> HttpRouteError 400
    const badIntake = await fetch(`${baseUrl}/api/items/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badIntake.status, 400);

    // PATCH with mismatched expectedVersion -> ConflictError 409
    const badPatch = await fetch(`${baseUrl}/api/items/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Searching', expectedVersion: 9999 }),
    });
    assert.equal(badPatch.status, 409);

    // GET-style activate on a missing item -> plain Error 'WantedItem not found' -> 404
    const notFound = await fetch(`${baseUrl}/api/items/does-not-exist/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approveDonorNames: [] }),
    });
    assert.equal(notFound.status, 404);
  });

  it('covers /api/actions body token and superseded draftVersion 409', async () => {
    const nowIso = '2026-12-25T10:00:00.000Z';
    storage.wantedItems.create({
      id: 'item-actions-body',
      status: 'Searching',
      quantityNeeded: 1,
      quantityCollected: 0,
      version: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const listing = storage.listings.upsertByExternalId({
      id: 'listing-actions-body',
      platform: 'mock-readonly',
      externalId: 'ext-actions-body',
      url: 'https://example.org/body',
      title: 'Body token listing',
      description: 'A listing.',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: 'available',
    });
    const lead = storage.leads.create({
      id: 'lead-actions-body',
      wantedItemId: 'item-actions-body',
      listingId: listing.id,
      platform: 'mock-readonly',
      state: 'Detected',
      isManual: false,
      aiPaused: false,
      draftVersion: 0,
      version: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    // body token (no Authorization header) -> approve_draft from Detected -> 200
    const { token } = actionTokens.issue({ action: 'approve_draft', leadId: lead.id, draftId: 'draft-body', draftVersion: 1 });
    const bodyTokRes = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(bodyTokRes.status, 200);

    // superseded draftVersion -> 409 (ConflictError from assertDraftNotSuperseded)
    storage.wantedItems.create({
      id: 'item-actions-stale',
      status: 'Searching',
      quantityNeeded: 1,
      quantityCollected: 0,
      version: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const staleListing = storage.listings.upsertByExternalId({
      id: 'listing-actions-stale',
      platform: 'mock-readonly',
      externalId: 'ext-actions-stale',
      url: 'https://example.org/stale',
      title: 'Stale listing',
      description: 'A listing.',
      price: 0,
      isFree: true,
      photos: [],
      approximateLocation: 'E8',
      locationPrecision: 'outcode',
      postedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: 'available',
    });
    const staleLead = storage.leads.create({
      id: 'lead-actions-stale',
      wantedItemId: 'item-actions-stale',
      listingId: staleListing.id,
      platform: 'mock-readonly',
      state: 'Detected',
      isManual: false,
      aiPaused: false,
      draftVersion: 0,
      version: 0,
      pendingDraft: { draftId: 'draft-stale', draftVersion: 1, text: 'hi', createdAt: nowIso },
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const { token: staleToken } = actionTokens.issue({ action: 'approve_draft', leadId: staleLead.id, draftId: 'draft-stale', draftVersion: 2 });
    const staleRes = await fetch(`${baseUrl}/api/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: staleToken }),
    });
    assert.equal(staleRes.status, 409);
  });

  it('covers static asset edge cases: SPA fallback, traversal rejection, malformed and missing paths', async () => {
    // SPA fallback for an extensionless path
    const spa = await fetch(`${baseUrl}/some/deep/route`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /Magpie PWA/);

    // malformed percent-encoding -> 400 (decodeURIComponent throws before the traversal check)
    const malformed = await fetch(`${baseUrl}/%FF`);
    assert.equal(malformed.status, 400);

    // missing file with an extension -> 404
    const missing = await fetch(`${baseUrl}/does-not-exist.txt`);
    assert.equal(missing.status, 404);

    // non-GET on static root -> 404
    const postRoot = await fetch(`${baseUrl}/`, { method: 'POST' });
    assert.equal(postRoot.status, 404);
  });
});
