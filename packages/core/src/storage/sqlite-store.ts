import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ConflictError,
  TERMINAL_LEAD_STATES,
  assertValidLeadTransition,
  type ActionTokenPayload,
  type AuditLogEntry,
  type IStorageProvider,
  type Lead,
  type LeadState,
  type Listing,
  type Message,
  type MessageSendStatus,
  type PendingDraft,
  type QuotaUsageSnapshot,
  type StoredJob,
  type WantedItem,
  type WantedItemStatus,
} from '@magpie/contracts';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS wanted_items (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  quantity_needed INTEGER NOT NULL,
  quantity_collected INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  status TEXT NOT NULL,
  duplicate_of_listing_id TEXT,
  perceptual_hash TEXT,
  normalized_signature TEXT,
  photos_json TEXT NOT NULL,
  data_json TEXT NOT NULL,
  posted_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(platform, external_id)
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  wanted_item_id TEXT NOT NULL REFERENCES wanted_items(id),
  listing_id TEXT NOT NULL REFERENCES listings(id),
  platform TEXT NOT NULL,
  state TEXT NOT NULL,
  prior_state TEXT,
  is_manual INTEGER NOT NULL DEFAULT 0,
  ai_paused INTEGER NOT NULL DEFAULT 0,
  fulfilment_event_id TEXT,
  draft_version INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leads_item_state ON leads(wanted_item_id, state);
CREATE INDEX IF NOT EXISTS idx_leads_fulfilment ON leads(fulfilment_event_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  direction TEXT NOT NULL,
  body TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  external_message_id TEXT,
  send_status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_lead ON messages(lead_id, created_at);

CREATE TABLE IF NOT EXISTS action_tokens (
  token_hash TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  job_key TEXT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  run_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_run_at ON jobs(status, run_at);
CREATE INDEX IF NOT EXISTS idx_jobs_key ON jobs(job_key);

CREATE TABLE IF NOT EXISTS quota_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quota_provider_time ON quota_usage(provider_id, created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
`;

function parseJson<T>(raw: string): T {
  return JSON.parse(raw) as T;
}

interface LeadTransitionOptions {
  expectedState?: LeadState;
  expectedVersion?: number;
  capturePriorState?: boolean;
  patch?: Partial<Lead>;
}

function assertLeadTransitionPreconditions(
  existing: Lead | undefined,
  id: string,
  options?: LeadTransitionOptions,
): asserts existing is Lead {
  if (!existing) {
    throw new Error(`Lead not found: ${id}`);
  }
  if (options?.expectedState && existing.state !== options.expectedState) {
    throw new ConflictError(
      `Lead ${id} state mismatch: expected ${options.expectedState}, got ${existing.state}`,
    );
  }
  if (options?.expectedVersion !== undefined && existing.version !== options.expectedVersion) {
    throw new ConflictError(
      `Lead ${id} version mismatch: expected ${options.expectedVersion}, got ${existing.version}`,
    );
  }
}

function resolveNextPriorState(
  existing: Lead,
  options?: LeadTransitionOptions,
): LeadState | undefined {
  if (options?.capturePriorState) {
    return existing.state;
  }
  if (options?.patch && 'priorState' in options.patch) {
    return options.patch.priorState;
  }
  return existing.priorState;
}

function buildNextLeadState(
  existing: Lead,
  toState: LeadState,
  options?: LeadTransitionOptions,
): Lead {
  return {
    ...existing,
    ...options?.patch,
    id: existing.id,
    state: toState,
    priorState: resolveNextPriorState(existing, options),
    version: existing.version + 1,
    updatedAt: options?.patch?.updatedAt ?? new Date().toISOString(),
  };
}

export class SqliteStorageProvider implements IStorageProvider {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    // Ensure older dev DBs gain wanted_items.version without destructive reset
    const cols = this.db.prepare(`PRAGMA table_info(wanted_items)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'version')) {
      this.db.exec(`ALTER TABLE wanted_items ADD COLUMN version INTEGER NOT NULL DEFAULT 0`);
    }
    // Ensure older dev DBs gain listings.posted_at and backfill from data_json
    const listingCols = this.db.prepare(`PRAGMA table_info(listings)`).all() as Array<{
      name: string;
    }>;
    if (!listingCols.some((c) => c.name === 'posted_at')) {
      this.db.exec(`ALTER TABLE listings ADD COLUMN posted_at TEXT NOT NULL DEFAULT ''`);
      this.db.exec(
        `UPDATE listings SET posted_at = COALESCE(json_extract(data_json, '$.postedAt'), created_at) WHERE posted_at = ''`,
      );
    }
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  readonly wantedItems: IStorageProvider['wantedItems'] = {
    create: (item: WantedItem): WantedItem => {
      this.db
        .prepare(
          `INSERT INTO wanted_items (id, status, quantity_needed, quantity_collected, version, data_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          item.id,
          item.status,
          item.quantityNeeded,
          item.quantityCollected,
          JSON.stringify(item),
          item.createdAt,
          item.updatedAt,
        );
      return item;
    },

    update: (
      id: string,
      patch: Partial<WantedItem>,
      options?: { expectedVersion?: number },
    ): WantedItem => {
      const row = this.db
        .prepare(`SELECT version, data_json FROM wanted_items WHERE id = ?`)
        .get(id) as { version: number; data_json: string } | undefined;
      if (!row) {
        throw new Error(`WantedItem not found: ${id}`);
      }
      if (options?.expectedVersion !== undefined && row.version !== options.expectedVersion) {
        throw new ConflictError(
          `Concurrent update detected on wanted_item ${id}: expected version ${options.expectedVersion}, got ${row.version}`,
        );
      }
      const existing = parseJson<WantedItem>(row.data_json);
      const next: WantedItem = {
        ...existing,
        ...patch,
        id: existing.id,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      };
      const result = this.db
        .prepare(
          `UPDATE wanted_items
           SET status = ?, quantity_needed = ?, quantity_collected = ?, version = version + 1, data_json = ?, updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(
          next.status,
          next.quantityNeeded,
          next.quantityCollected,
          JSON.stringify(next),
          next.updatedAt,
          id,
          row.version,
        );
      if (result.changes === 0) {
        throw new ConflictError(`Concurrent update detected on wanted_item ${id}`);
      }
      return next;
    },

    list: (status?: WantedItemStatus): WantedItem[] => {
      const rows = status
        ? (this.db
            .prepare(`SELECT data_json FROM wanted_items WHERE status = ? ORDER BY created_at DESC`)
            .all(status) as Array<{ data_json: string }>)
        : (this.db
            .prepare(`SELECT data_json FROM wanted_items ORDER BY created_at DESC`)
            .all() as Array<{ data_json: string }>);
      return rows.map((r) => parseJson<WantedItem>(r.data_json));
    },

    get: (id: string): WantedItem | undefined => {
      const row = this.db
        .prepare(`SELECT data_json FROM wanted_items WHERE id = ?`)
        .get(id) as { data_json: string } | undefined;
      return row ? parseJson<WantedItem>(row.data_json) : undefined;
    },

    setStatus: (
      id: string,
      status: WantedItemStatus,
      options?: { expectedVersion?: number },
    ): WantedItem => {
      return this.wantedItems.update(id, { status }, options);
    },

    adjustCollectedCount: (
      id: string,
      delta: number,
      options?: { expectedVersion?: number },
    ): WantedItem => {
      const row = this.db
        .prepare(`SELECT version, data_json FROM wanted_items WHERE id = ?`)
        .get(id) as { version: number; data_json: string } | undefined;
      if (!row) {
        throw new Error(`WantedItem not found: ${id}`);
      }
      if (options?.expectedVersion !== undefined && row.version !== options.expectedVersion) {
        throw new ConflictError(
          `Concurrent update detected on wanted_item ${id}: expected version ${options.expectedVersion}, got ${row.version}`,
        );
      }
      const existing = parseJson<WantedItem>(row.data_json);
      const nextCount = Math.max(0, existing.quantityCollected + delta);
      return this.wantedItems.update(
        id,
        { quantityCollected: nextCount },
        { expectedVersion: row.version },
      );
    },
  };

  readonly listings: IStorageProvider['listings'] = {
    upsertByExternalId: (listing: Listing): Listing => {
      const existingRow = this.db
        .prepare(`SELECT id, data_json FROM listings WHERE platform = ? AND external_id = ?`)
        .get(listing.platform, listing.externalId) as { id: string; data_json: string } | undefined;

      if (existingRow) {
        const existing = parseJson<Listing>(existingRow.data_json);
        const merged: Listing = {
          ...existing,
          ...listing,
          id: existing.id,
          duplicateOfListingId: listing.duplicateOfListingId ?? existing.duplicateOfListingId,
          estimatedTravelMinutes:
            listing.estimatedTravelMinutes ?? existing.estimatedTravelMinutes,
          createdAt: existing.createdAt,
          updatedAt: listing.updatedAt ?? new Date().toISOString(),
        };
        this.db
          .prepare(
            `UPDATE listings
             SET status = ?, duplicate_of_listing_id = ?, perceptual_hash = ?, normalized_signature = ?,
                 photos_json = ?, data_json = ?, posted_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            merged.status,
            merged.duplicateOfListingId ?? null,
            merged.perceptualHash ?? null,
            merged.normalizedSignature ?? null,
            JSON.stringify(merged.photos),
            JSON.stringify(merged),
            merged.postedAt,
            merged.updatedAt,
            merged.id,
          );
        return merged;
      }

      this.db
        .prepare(
          `INSERT INTO listings (
            id, platform, external_id, status, duplicate_of_listing_id, perceptual_hash,
            normalized_signature, photos_json, data_json, posted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          listing.id,
          listing.platform,
          listing.externalId,
          listing.status,
          listing.duplicateOfListingId ?? null,
          listing.perceptualHash ?? null,
          listing.normalizedSignature ?? null,
          JSON.stringify(listing.photos),
          JSON.stringify(listing),
          listing.postedAt,
          listing.createdAt,
          listing.updatedAt,
        );
      return listing;
    },

    getById: (id: string): Listing | undefined => {
      const row = this.db
        .prepare(`SELECT data_json FROM listings WHERE id = ?`)
        .get(id) as { data_json: string } | undefined;
      return row ? parseJson<Listing>(row.data_json) : undefined;
    },

    list: (): Listing[] => {
      const rows = this.db
        .prepare(`SELECT data_json FROM listings ORDER BY posted_at DESC, created_at DESC`)
        .all() as Array<{ data_json: string }>;
      return rows.map((r) => parseJson<Listing>(r.data_json));
    },

    findDedupCandidates: (listing: Listing): Listing[] => {
      if (!listing.perceptualHash && !listing.normalizedSignature) {
        return [];
      }
      const rows = this.db
        .prepare(
          `SELECT data_json FROM listings
           WHERE id != ?
             AND (
               (? IS NOT NULL AND perceptual_hash = ?)
               OR (? IS NOT NULL AND normalized_signature = ?)
             )`,
        )
        .all(
          listing.id,
          listing.perceptualHash ?? null,
          listing.perceptualHash ?? null,
          listing.normalizedSignature ?? null,
          listing.normalizedSignature ?? null,
        ) as Array<{ data_json: string }>;
      return rows.map((r) => parseJson<Listing>(r.data_json));
    },

    mergeDuplicate: (duplicateId: string, canonicalId: string): void => {
      if (duplicateId === canonicalId) {
        throw new Error('Cannot merge listing into itself');
      }
      const dup = this.listings.getById(duplicateId);
      if (!dup) {
        throw new Error(`Listing not found: ${duplicateId}`);
      }
      const updated: Listing = {
        ...dup,
        duplicateOfListingId: canonicalId,
        updatedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `UPDATE listings SET duplicate_of_listing_id = ?, data_json = ?, updated_at = ? WHERE id = ?`,
        )
        .run(canonicalId, JSON.stringify(updated), updated.updatedAt, duplicateId);
    },

    unmergeDuplicate: (duplicateId: string): void => {
      const dup = this.listings.getById(duplicateId);
      if (!dup) {
        throw new Error(`Listing not found: ${duplicateId}`);
      }
      const updated: Listing = {
        ...dup,
        duplicateOfListingId: undefined,
        updatedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `UPDATE listings SET duplicate_of_listing_id = NULL, data_json = ?, updated_at = ? WHERE id = ?`,
        )
        .run(JSON.stringify(updated), updated.updatedAt, duplicateId);
    },

    expireImageCache: (olderThanIso: string): number => {
      const rows = this.db
        .prepare(`SELECT id, data_json FROM listings WHERE updated_at < ? AND photos_json != '[]'`)
        .all(olderThanIso) as Array<{ id: string; data_json: string }>;

      let expired = 0;
      for (const row of rows) {
        const listing = parseJson<Listing>(row.data_json);
        if (listing.photos.length === 0) continue;
        const next: Listing = { ...listing, photos: [] };
        this.db
          .prepare(`UPDATE listings SET photos_json = '[]', data_json = ? WHERE id = ?`)
          .run(JSON.stringify(next), row.id);
        expired += 1;
      }
      return expired;
    },
  };

  readonly leads: IStorageProvider['leads'] = {
    create: (lead: Lead): Lead => {
      this.db
        .prepare(
          `INSERT INTO leads (
            id, wanted_item_id, listing_id, platform, state, prior_state, is_manual,
            ai_paused, fulfilment_event_id, draft_version, version, data_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          lead.id,
          lead.wantedItemId,
          lead.listingId,
          lead.platform,
          lead.state,
          lead.priorState ?? null,
          lead.isManual ? 1 : 0,
          lead.aiPaused ? 1 : 0,
          lead.fulfilmentEventId ?? null,
          lead.draftVersion,
          lead.version,
          JSON.stringify(lead),
          lead.createdAt,
          lead.updatedAt,
        );
      return lead;
    },

    getById: (id: string): Lead | undefined => {
      const row = this.db
        .prepare(`SELECT data_json FROM leads WHERE id = ?`)
        .get(id) as { data_json: string } | undefined;
      return row ? parseJson<Lead>(row.data_json) : undefined;
    },

    transitionState: (
      id: string,
      toState: LeadState,
      options?: LeadTransitionOptions,
    ): Lead => {
      const existing = this.leads.getById(id);
      assertLeadTransitionPreconditions(existing, id, options);
      assertValidLeadTransition(existing.state, toState);

      const next = buildNextLeadState(existing, toState, options);
      const result = this.db
        .prepare(
          `UPDATE leads
           SET state = ?, prior_state = ?, is_manual = ?, ai_paused = ?, fulfilment_event_id = ?,
               draft_version = ?, version = ?, data_json = ?, updated_at = ?
           WHERE id = ? AND version = ?`,
        )
        .run(
          next.state,
          next.priorState ?? null,
          next.isManual ? 1 : 0,
          next.aiPaused ? 1 : 0,
          next.fulfilmentEventId ?? null,
          next.draftVersion,
          next.version,
          JSON.stringify(next),
          next.updatedAt,
          id,
          existing.version,
        );

      if (result.changes === 0) {
        throw new ConflictError(`Concurrent update detected on lead ${id}`);
      }
      return next;
    },

    listActiveByItem: (wantedItemId: string): Lead[] => {
      const rows = this.db
        .prepare(`SELECT data_json FROM leads WHERE wanted_item_id = ? ORDER BY created_at ASC`)
        .all(wantedItemId) as Array<{ data_json: string }>;
      return rows
        .map((r) => parseJson<Lead>(r.data_json))
        .filter((lead) => !TERMINAL_LEAD_STATES.has(lead.state));
    },

    listByItem: (wantedItemId: string): Lead[] => {
      const rows = this.db
        .prepare(`SELECT data_json FROM leads WHERE wanted_item_id = ? ORDER BY created_at ASC`)
        .all(wantedItemId) as Array<{ data_json: string }>;
      return rows.map((r) => parseJson<Lead>(r.data_json));
    },

    setAiPaused: (
      id: string,
      paused: boolean,
      options?: { expectedVersion?: number },
    ): Lead => {
      const existing = this.leads.getById(id);
      if (!existing) {
        throw new Error(`Lead not found: ${id}`);
      }
      if (
        options?.expectedVersion !== undefined &&
        existing.version !== options.expectedVersion
      ) {
        throw new ConflictError(
          `Concurrent update detected on lead ${id}: expected version ${options.expectedVersion}, got ${existing.version}`,
        );
      }
      const next: Lead = {
        ...existing,
        aiPaused: paused,
        version: existing.version + 1,
        updatedAt: new Date().toISOString(),
      };
      const result = this.db
        .prepare(
          `UPDATE leads SET ai_paused = ?, version = ?, data_json = ?, updated_at = ? WHERE id = ? AND version = ?`,
        )
        .run(paused ? 1 : 0, next.version, JSON.stringify(next), next.updatedAt, id, existing.version);
      if (result.changes === 0) {
        throw new ConflictError(`Concurrent update detected on lead ${id}`);
      }
      return next;
    },

    updateDraft: (
      id: string,
      draft: PendingDraft,
      options?: { expectedVersion?: number },
    ): Lead => {
      const existing = this.leads.getById(id);
      if (!existing) {
        throw new Error(`Lead not found: ${id}`);
      }
      if (
        options?.expectedVersion !== undefined &&
        existing.version !== options.expectedVersion
      ) {
        throw new ConflictError(
          `Concurrent update detected on lead ${id}: expected version ${options.expectedVersion}, got ${existing.version}`,
        );
      }
      const next: Lead = {
        ...existing,
        draftVersion: draft.draftVersion,
        pendingDraft: draft,
        version: existing.version + 1,
        updatedAt: new Date().toISOString(),
      };
      const result = this.db
        .prepare(
          `UPDATE leads SET draft_version = ?, version = ?, data_json = ?, updated_at = ? WHERE id = ? AND version = ?`,
        )
        .run(
          draft.draftVersion,
          next.version,
          JSON.stringify(next),
          next.updatedAt,
          id,
          existing.version,
        );
      if (result.changes === 0) {
        throw new ConflictError(`Concurrent update detected on lead ${id}`);
      }
      return next;
    },
  };

  readonly messages: IStorageProvider['messages'] = {
    appendWithIdempotencyKey: (message: Message): { message: Message; created: boolean } => {
      if (message.idempotencyKey) {
        const existing = this.messages.findByIdempotencyKey(message.idempotencyKey);
        if (existing) {
          return { message: existing, created: false };
        }
      }
      this.db
        .prepare(
          `INSERT INTO messages (id, lead_id, direction, body, idempotency_key, external_message_id, send_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.leadId,
          message.direction,
          message.body,
          message.idempotencyKey ?? null,
          message.externalMessageId ?? null,
          message.sendStatus,
          message.createdAt,
        );
      return { message, created: true };
    },

    markSendStatus: (
      id: string,
      status: MessageSendStatus,
      externalMessageId?: string,
    ): Message => {
      this.db
        .prepare(
          `UPDATE messages SET send_status = ?, external_message_id = COALESCE(?, external_message_id) WHERE id = ?`,
        )
        .run(status, externalMessageId ?? null, id);
      const row = this.db
        .prepare(
          `SELECT id, lead_id, direction, body, idempotency_key, external_message_id, send_status, created_at
           FROM messages WHERE id = ?`,
        )
        .get(id) as Record<string, string | null> | undefined;
      if (!row) {
        throw new Error(`Message not found: ${id}`);
      }
      return {
        id: row.id as string,
        leadId: row.lead_id as string,
        direction: row.direction as Message['direction'],
        body: row.body as string,
        idempotencyKey: row.idempotency_key ?? undefined,
        externalMessageId: row.external_message_id ?? undefined,
        sendStatus: row.send_status as MessageSendStatus,
        createdAt: row.created_at as string,
      };
    },

    findByIdempotencyKey: (idempotencyKey: string): Message | undefined => {
      const row = this.db
        .prepare(
          `SELECT id, lead_id, direction, body, idempotency_key, external_message_id, send_status, created_at
           FROM messages WHERE idempotency_key = ?`,
        )
        .get(idempotencyKey) as Record<string, string | null> | undefined;
      if (!row) return undefined;
      return {
        id: row.id as string,
        leadId: row.lead_id as string,
        direction: row.direction as Message['direction'],
        body: row.body as string,
        idempotencyKey: row.idempotency_key ?? undefined,
        externalMessageId: row.external_message_id ?? undefined,
        sendStatus: row.send_status as MessageSendStatus,
        createdAt: row.created_at as string,
      };
    },

    listByLead: (leadId: string): Message[] => {
      const rows = this.db
        .prepare(
          `SELECT id, lead_id, direction, body, idempotency_key, external_message_id, send_status, created_at
           FROM messages WHERE lead_id = ? ORDER BY created_at ASC`,
        )
        .all(leadId) as Array<Record<string, string | null>>;
      return rows.map((row) => ({
        id: row.id as string,
        leadId: row.lead_id as string,
        direction: row.direction as Message['direction'],
        body: row.body as string,
        idempotencyKey: row.idempotency_key ?? undefined,
        externalMessageId: row.external_message_id ?? undefined,
        sendStatus: row.send_status as MessageSendStatus,
        createdAt: row.created_at as string,
      }));
    },
  };

  readonly actionTokens: IStorageProvider['actionTokens'] = {
    create: (tokenHash: string, payload: ActionTokenPayload, expiresAtIso: string): void => {
      this.db
        .prepare(
          `INSERT INTO action_tokens (token_hash, payload_json, expires_at, consumed_at)
           VALUES (?, ?, ?, NULL)`,
        )
        .run(tokenHash, JSON.stringify(payload), expiresAtIso);
    },

    consumeAtomic: (tokenHash: string, nowIso: string): ActionTokenPayload | undefined => {
      const row = this.db
        .prepare(
          `UPDATE action_tokens
           SET consumed_at = ?
           WHERE token_hash = ?
             AND consumed_at IS NULL
             AND expires_at > ?
           RETURNING payload_json`,
        )
        .get(nowIso, tokenHash, nowIso) as { payload_json: string } | undefined;
      return row ? parseJson<ActionTokenPayload>(row.payload_json) : undefined;
    },
  };

  readonly jobs: IStorageProvider['jobs'] = {
    enqueue: (job): StoredJob => {
      const now = new Date().toISOString();
      const stored: StoredJob = {
        id: job.id,
        jobKey: job.jobKey,
        type: job.type,
        payload: job.payload,
        runAt: job.runAt,
        attempts: 0,
        maxAttempts: job.maxAttempts ?? 3,
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      };
      this.db
        .prepare(
          `INSERT INTO jobs (id, job_key, type, payload_json, run_at, attempts, max_attempts, status, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          stored.id,
          stored.jobKey ?? null,
          stored.type,
          JSON.stringify(stored.payload),
          stored.runAt,
          stored.attempts,
          stored.maxAttempts,
          stored.status,
          stored.createdAt,
          stored.updatedAt,
        );
      return stored;
    },

    claimNext: (nowIso: string): StoredJob | undefined => {
      const row = this.db
        .prepare(
          `UPDATE jobs
           SET status = 'claimed', attempts = attempts + 1, updated_at = ?
           WHERE id = (
             SELECT id FROM jobs
             WHERE status = 'pending' AND run_at <= ?
             ORDER BY run_at ASC
             LIMIT 1
           )
           RETURNING id, job_key, type, payload_json, run_at, attempts, max_attempts, status, last_error, created_at, updated_at`,
        )
        .get(nowIso, nowIso) as Record<string, string | number | null> | undefined;
      if (!row) return undefined;
      return this.mapJobRow(row);
    },

    ack: (id: string): void => {
      this.db
        .prepare(`UPDATE jobs SET status = 'done', updated_at = ? WHERE id = ?`)
        .run(new Date().toISOString(), id);
    },

    failWithBackoff: (id: string, errorMessage: string, nextRunAtIso: string): void => {
      const row = this.db
        .prepare(`SELECT attempts, max_attempts FROM jobs WHERE id = ?`)
        .get(id) as { attempts: number; max_attempts: number } | undefined;
      if (!row) return;
      const nextStatus = row.attempts >= row.max_attempts ? 'failed' : 'pending';
      this.db
        .prepare(
          `UPDATE jobs SET status = ?, last_error = ?, run_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextStatus, errorMessage, nextRunAtIso, new Date().toISOString(), id);
    },

    cancelByKey: (jobKey: string): number => {
      const result = this.db
        .prepare(
          `UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE job_key = ? AND status IN ('pending', 'claimed')`,
        )
        .run(new Date().toISOString(), jobKey);
      return Number(result.changes);
    },

    listPending: (): StoredJob[] => {
      const rows = this.db
        .prepare(
          `SELECT id, job_key, type, payload_json, run_at, attempts, max_attempts, status, last_error, created_at, updated_at
           FROM jobs WHERE status = 'pending' ORDER BY run_at ASC`,
        )
        .all() as Array<Record<string, string | number | null>>;
      return rows.map((row) => this.mapJobRow(row));
    },
  };

  readonly quota: IStorageProvider['quota'] = {
    recordUsage: (providerId: string, tokens: number, nowIso?: string): void => {
      this.db
        .prepare(`INSERT INTO quota_usage (provider_id, tokens, created_at) VALUES (?, ?, ?)`)
        .run(providerId, Math.max(0, Math.floor(tokens)), nowIso ?? new Date().toISOString());
    },

    getWindowUsage: (
      providerId: string,
      windowSeconds: number,
      nowIso?: string,
    ): QuotaUsageSnapshot => {
      const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
      const windowStartIso = new Date(nowMs - windowSeconds * 1000).toISOString();
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS calls, COALESCE(SUM(tokens), 0) AS tokens
           FROM quota_usage
           WHERE provider_id = ? AND created_at >= ?`,
        )
        .get(providerId, windowStartIso) as { calls: number; tokens: number };
      return {
        providerId,
        windowStartIso,
        windowSeconds,
        calls: Number(row.calls),
        tokens: Number(row.tokens),
      };
    },
  };

  readonly auditLogs: IStorageProvider['auditLogs'] = {
    append: (entry): AuditLogEntry => {
      const full: AuditLogEntry = {
        ...entry,
        createdAt: entry.createdAt ?? new Date().toISOString(),
      };
      this.db
        .prepare(
          `INSERT INTO audit_logs (id, entity_type, entity_id, event, detail_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          full.id,
          full.entityType,
          full.entityId,
          full.event,
          full.detail ? JSON.stringify(full.detail) : null,
          full.createdAt,
        );
      return full;
    },

    query: (filter): AuditLogEntry[] => {
      let sql = `SELECT id, entity_type, entity_id, event, detail_json, created_at FROM audit_logs`;
      const conditions: string[] = [];
      const params: string[] = [];
      if (filter?.entityId) {
        conditions.push('entity_id = ?');
        params.push(filter.entityId);
      }
      if (filter?.entityType) {
        conditions.push('entity_type = ?');
        params.push(filter.entityType);
      }
      if (conditions.length > 0) {
        sql += ` WHERE ${conditions.join(' AND ')}`;
      }
      sql += ` ORDER BY created_at ASC`;
      const rows = this.db.prepare(sql).all(...params) as Array<Record<string, string | null>>;
      return rows.map((row) => ({
        id: row.id as string,
        entityType: row.entity_type as AuditLogEntry['entityType'],
        entityId: row.entity_id as string,
        event: row.event as string,
        detail: row.detail_json ? parseJson<Record<string, unknown>>(row.detail_json) : undefined,
        createdAt: row.created_at as string,
      }));
    },

    purgeTerminalOlderThan: (
      cutoffIso: string,
    ): { purgedItems: number; purgedLeads: number; purgedAuditLogs: number } => {
      const terminalStates = [...TERMINAL_LEAD_STATES];
      const placeholders = terminalStates.map(() => '?').join(',');

      // Strictly delete only terminal leads older than cutoff
      const terminalLeadIds = this.db
        .prepare(
          `SELECT id FROM leads
           WHERE state IN (${placeholders}) AND updated_at < ?`,
        )
        .all(...terminalStates, cutoffIso) as Array<{ id: string }>;

      let purgedLeads = 0;
      for (const { id } of terminalLeadIds) {
        this.db.prepare(`DELETE FROM messages WHERE lead_id = ?`).run(id);
        const del = this.db.prepare(`DELETE FROM leads WHERE id = ?`).run(id);
        purgedLeads += Number(del.changes);
      }

      // Strictly delete only Archived wanted items older than cutoff with zero remaining leads
      const archivedItemIds = this.db
        .prepare(
          `SELECT id FROM wanted_items
           WHERE status = 'Archived' AND updated_at < ?
             AND id NOT IN (SELECT DISTINCT wanted_item_id FROM leads)`,
        )
        .all(cutoffIso) as Array<{ id: string }>;

      let purgedItems = 0;
      for (const { id } of archivedItemIds) {
        const del = this.db.prepare(`DELETE FROM wanted_items WHERE id = ?`).run(id);
        purgedItems += Number(del.changes);
      }

      // Only purge audit logs for deleted terminal entities or system events older than cutoff
      const auditDel = this.db
        .prepare(
          `DELETE FROM audit_logs
           WHERE created_at < ?
             AND (
               entity_type = 'system'
               OR (entity_type = 'lead' AND entity_id NOT IN (SELECT id FROM leads))
               OR (entity_type = 'wanted_item' AND entity_id NOT IN (SELECT id FROM wanted_items))
             )`,
        )
        .run(cutoffIso);

      return {
        purgedItems,
        purgedLeads,
        purgedAuditLogs: Number(auditDel.changes),
      };
    },
  };

  backup(destinationPath: string): void {
    mkdirSync(dirname(destinationPath), { recursive: true });
    const escaped = destinationPath.replaceAll("'", "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
  }

  close(): void {
    this.db.close();
  }

  private mapJobRow(row: Record<string, string | number | null>): StoredJob {
    return {
      id: row.id as string,
      jobKey: (row.job_key as string | null) ?? undefined,
      type: row.type as string,
      payload: parseJson<Record<string, unknown>>(row.payload_json as string),
      runAt: row.run_at as string,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      status: row.status as StoredJob['status'],
      lastError: (row.last_error as string | null) ?? undefined,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }
}
