import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConflictError } from '../packages/contracts/dist/index.js';
import { SqliteStorageProvider } from '../packages/core/dist/index.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-sqlite-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeItem(id = 'item-1', overrides = {}) {
  const now = '2026-12-25T10:00:00.000Z';
  return {
    id,
    rawPrompt: 'ThinkPad T480',
    title: 'ThinkPad T480 LCD',
    category: 'Electronics',
    inclusionKeywords: ['t480'],
    strongKeywords: ['t480'],
    donorDeviceSuggestions: [],
    exclusionKeywords: [],
    conditionRules: '',
    quantityNeeded: 2,
    quantityCollected: 0,
    haulageRequirement: 'fits_in_backpack',
    autonomyMode: 'Semi-Auto',
    status: 'Searching',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeListing(id = 'listing-1', overrides = {}) {
  const now = '2026-12-25T10:00:00.000Z';
  return {
    id,
    platform: 'mock',
    externalId: `ext-${id}`,
    url: `https://example.org/${id}`,
    title: `Free T480 ${id}`,
    description: 'Hackney E8',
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
    ...overrides,
  };
}

function makeLead(id = 'lead-1', wantedItemId = 'item-1', listingId = 'listing-1', overrides = {}) {
  const now = '2026-12-25T10:00:00.000Z';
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
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('SqliteStorageProvider schema migration', () => {
  it('should add version column to an older wanted_items table without losing rows', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'legacy.db');
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE wanted_items (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        quantity_needed INTEGER NOT NULL,
        quantity_collected INTEGER NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const item = makeItem('legacy-1');
    legacyDb
      .prepare(
        `INSERT INTO wanted_items (id, status, quantity_needed, quantity_collected, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(item.id, item.status, item.quantityNeeded, item.quantityCollected, JSON.stringify(item), item.createdAt, item.updatedAt);
    legacyDb.close();

    const store = new SqliteStorageProvider(dbPath);
    try {
      const migrated = store.wantedItems.update('legacy-1', { title: 'Updated' }, { expectedVersion: 0 });
      assert.equal(migrated.title, 'Updated');
    } finally {
      store.close();
    }
  });

  it('should add and backfill posted_at column on an older listings table', () => {
    const dir = makeTempDir();
    const dbPath = join(dir, 'legacy-listings.db');
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE listings (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        external_id TEXT NOT NULL,
        status TEXT NOT NULL,
        duplicate_of_listing_id TEXT,
        perceptual_hash TEXT,
        normalized_signature TEXT,
        photos_json TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(platform, external_id)
      );
    `);
    const older = makeListing('legacy-older', { postedAt: '2026-12-25T08:00:00.000Z' });
    const newer = makeListing('legacy-newer', { postedAt: '2026-12-25T12:00:00.000Z' });
    const insert = legacyDb.prepare(
      `INSERT INTO listings (id, platform, external_id, status, photos_json, data_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of [older, newer]) {
      insert.run(l.id, l.platform, l.externalId, l.status, '[]', JSON.stringify(l), l.createdAt, l.updatedAt);
    }
    legacyDb.close();

    const store = new SqliteStorageProvider(dbPath);
    try {
      assert.deepEqual(
        store.listings.list().map((l) => l.id),
        ['legacy-newer', 'legacy-older'],
      );
    } finally {
      store.close();
    }
  });
});

describe('SqliteStorageProvider wantedItems', () => {
  it('should filter wantedItems.list by status when provided and return all otherwise', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('a', { status: 'Searching' }));
      store.wantedItems.create(makeItem('b', { status: 'Paused' }));

      assert.equal(store.wantedItems.list().length, 2);
      assert.deepEqual(
        store.wantedItems.list('Paused').map((i) => i.id),
        ['b'],
      );
    } finally {
      store.close();
    }
  });

  it('should throw when updating or adjusting a missing wantedItem', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      assert.throws(() => store.wantedItems.update('missing', { title: 'x' }), /WantedItem not found/);
      assert.throws(() => store.wantedItems.adjustCollectedCount('missing', 1), /WantedItem not found/);
    } finally {
      store.close();
    }
  });

  it('should throw ConflictError on expectedVersion mismatch for update and adjustCollectedCount', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('item-1'));
      store.wantedItems.update('item-1', { title: 'v1' }, { expectedVersion: 0 });

      assert.throws(
        () => store.wantedItems.update('item-1', { title: 'stale' }, { expectedVersion: 0 }),
        ConflictError,
      );
      assert.throws(
        () => store.wantedItems.adjustCollectedCount('item-1', 1, { expectedVersion: 0 }),
        ConflictError,
      );
    } finally {
      store.close();
    }
  });
});

describe('SqliteStorageProvider listings', () => {
  it('should list stored listings ordered by postedAt descending', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.listings.upsertByExternalId(makeListing('older', { postedAt: '2026-12-25T09:00:00.000Z' }));
      store.listings.upsertByExternalId(makeListing('newer', { postedAt: '2026-12-25T11:00:00.000Z' }));

      assert.deepEqual(
        store.listings.list().map((l) => l.id),
        ['newer', 'older'],
      );

      // Updating an existing listing's postedAt updates the persisted sort column
      store.listings.upsertByExternalId(makeListing('older', { postedAt: '2026-12-25T13:00:00.000Z' }));
      assert.deepEqual(
        store.listings.list().map((l) => l.id),
        ['older', 'newer'],
      );
    } finally {
      store.close();
    }
  });

  it('should find dedup candidates by perceptualHash or normalizedSignature and exclude self', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      const noKeys = makeListing('no-keys');
      const base = makeListing('base', { perceptualHash: 'abcd1234', normalizedSignature: 'sig-1' });
      const hashMatch = makeListing('hash-match', { perceptualHash: 'abcd1234', normalizedSignature: 'sig-2' });
      const sigMatch = makeListing('sig-match', { perceptualHash: 'other', normalizedSignature: 'sig-1' });
      const unrelated = makeListing('unrelated', { perceptualHash: 'zzz', normalizedSignature: 'sig-z' });

      for (const l of [noKeys, base, hashMatch, sigMatch, unrelated]) {
        store.listings.upsertByExternalId(l);
      }

      assert.deepEqual(store.listings.findDedupCandidates(noKeys), []);
      const candidates = store.listings.findDedupCandidates(base).map((l) => l.id).sort();
      assert.deepEqual(candidates, ['hash-match', 'sig-match']);
    } finally {
      store.close();
    }
  });

  it('should reject merging a listing into itself or merging/unmerging a missing listing', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.listings.upsertByExternalId(makeListing('l1'));
      assert.throws(() => store.listings.mergeDuplicate('l1', 'l1'), /Cannot merge listing into itself/);
      assert.throws(() => store.listings.mergeDuplicate('missing', 'l1'), /Listing not found/);
      assert.throws(() => store.listings.unmergeDuplicate('missing'), /Listing not found/);
    } finally {
      store.close();
    }
  });
});

describe('SqliteStorageProvider leads', () => {
  it('should throw on missing lead or expectedState mismatch during transitionState', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('item-1'));
      store.listings.upsertByExternalId(makeListing('listing-1'));
      store.leads.create(makeLead('lead-1', 'item-1', 'listing-1', { state: 'Detected' }));

      assert.throws(() => store.leads.transitionState('missing', 'OutreachSent'), /Lead not found/);
      assert.throws(
        () => store.leads.transitionState('lead-1', 'OutreachSent', { expectedState: 'Coordinating' }),
        ConflictError,
      );
    } finally {
      store.close();
    }
  });

  it('should toggle aiPaused with optimistic concurrency checks', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('item-1'));
      store.listings.upsertByExternalId(makeListing('listing-1'));
      store.leads.create(makeLead('lead-1'));

      const paused = store.leads.setAiPaused('lead-1', true, { expectedVersion: 0 });
      assert.equal(paused.aiPaused, true);
      assert.equal(paused.version, 1);

      assert.throws(() => store.leads.setAiPaused('missing', false), /Lead not found/);
      assert.throws(
        () => store.leads.setAiPaused('lead-1', false, { expectedVersion: 0 }),
        ConflictError,
      );
    } finally {
      store.close();
    }
  });

  it('should reject updateDraft for missing lead or stale expectedVersion', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('item-1'));
      store.listings.upsertByExternalId(makeListing('listing-1'));
      store.leads.create(makeLead('lead-1'));

      const draft = {
        draftId: 'd1',
        draftVersion: 1,
        body: 'Hello, can I collect Thursday?',
        createdAt: '2026-12-25T10:00:00.000Z',
      };
      const updated = store.leads.updateDraft('lead-1', draft, { expectedVersion: 0 });
      assert.equal(updated.draftVersion, 1);
      assert.equal(updated.pendingDraft?.draftId, 'd1');

      assert.throws(() => store.leads.updateDraft('missing', draft), /Lead not found/);
      assert.throws(
        () => store.leads.updateDraft('lead-1', { ...draft, draftVersion: 2 }, { expectedVersion: 0 }),
        ConflictError,
      );
    } finally {
      store.close();
    }
  });
});

describe('SqliteStorageProvider messages and jobs', () => {
  it('should throw when markSendStatus targets a missing message and list messages in order', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.wantedItems.create(makeItem('item-1'));
      store.listings.upsertByExternalId(makeListing('listing-1'));
      store.leads.create(makeLead('lead-1'));

      assert.throws(() => store.messages.markSendStatus('missing', 'sent'), /Message not found/);

      store.messages.appendWithIdempotencyKey({
        id: 'm1',
        leadId: 'lead-1',
        direction: 'outbound',
        body: 'First',
        sendStatus: 'sent',
        createdAt: '2026-12-25T10:00:00.000Z',
      });
      store.messages.appendWithIdempotencyKey({
        id: 'm2',
        leadId: 'lead-1',
        direction: 'inbound',
        body: 'Reply',
        sendStatus: 'received',
        createdAt: '2026-12-25T10:01:00.000Z',
      });

      const list = store.messages.listByLead('lead-1');
      assert.deepEqual(
        list.map((m) => m.id),
        ['m1', 'm2'],
      );
    } finally {
      store.close();
    }
  });

  it('should reschedule jobs via failWithBackoff until maxAttempts then mark failed', () => {
    const store = new SqliteStorageProvider(':memory:');
    try {
      store.jobs.enqueue({
        id: 'job-1',
        type: 'auto_cancel_lead',
        payload: { leadId: 'lead-1' },
        runAt: '2026-12-25T10:00:00.000Z',
        maxAttempts: 2,
      });

      assert.equal(store.jobs.listPending().length, 1);

      const attempt1 = store.jobs.claimNext('2026-12-25T10:00:01.000Z');
      assert.equal(attempt1?.attempts, 1);
      store.jobs.failWithBackoff('job-1', 'transient error', '2026-12-25T10:05:00.000Z');

      const pendingAfterFirstFail = store.jobs.listPending();
      assert.equal(pendingAfterFirstFail.length, 1);
      assert.equal(pendingAfterFirstFail[0]?.status, 'pending');
      assert.equal(pendingAfterFirstFail[0]?.lastError, 'transient error');

      const attempt2 = store.jobs.claimNext('2026-12-25T10:05:01.000Z');
      assert.equal(attempt2?.attempts, 2);
      store.jobs.failWithBackoff('job-1', 'permanent error', '2026-12-25T10:10:00.000Z');

      assert.equal(store.jobs.listPending().length, 0);
      // Missing job id is a safe no-op
      store.jobs.failWithBackoff('does-not-exist', 'ignored', '2026-12-25T10:15:00.000Z');
    } finally {
      store.close();
    }
  });
});
