import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ActionTokenPayloadSchema,
  ConflictError,
  type ActionTokenPayload,
  type IStorageProvider,
} from '@magpie/contracts';

const DEFAULT_DRAFT_TTL_SECONDS = 15 * 60; // 15 min
const DEFAULT_PICKUP_TTL_SECONDS = 2 * 60 * 60; // 2 hours

export interface ActionTokenVerificationResult {
  payload: ActionTokenPayload;
}

export class ActionTokenError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'ActionTokenError';
    this.statusCode = statusCode;
  }
}

export class ActionTokenService {
  private readonly secret: string;
  private readonly storage: IStorageProvider;
  private readonly undoGraceWindowSeconds: number;

  constructor(options: {
    secret: string;
    storage: IStorageProvider;
    undoGraceWindowSeconds: number;
  }) {
    if (!options.secret || options.secret.length < 16) {
      throw new Error('ActionTokenService requires a secret of at least 16 characters');
    }
    this.secret = options.secret;
    this.storage = options.storage;
    this.undoGraceWindowSeconds = options.undoGraceWindowSeconds;
  }

  issue(
    input:
      | {
          action: 'approve_draft';
          leadId: string;
          draftId: string;
          draftVersion: number;
        }
      | { action: 'skip_lead'; leadId: string }
      | { action: 'confirm_pickup'; leadId: string }
      | { action: 'fell_through'; leadId: string }
      | { action: 'undo'; leadId: string; fulfilmentEventId: string },
    nowMs = Date.now(),
  ): { token: string; payload: ActionTokenPayload; expiresAtIso: string } {
    const issuedAt = Math.floor(nowMs / 1000);
    const ttlSeconds = this.getTtlSeconds(input.action);
    const expiresAt = issuedAt + ttlSeconds;
    const actionId = randomUUID();

    const payload: ActionTokenPayload = ActionTokenPayloadSchema.parse({
      ...input,
      actionId,
      issuedAt,
      expiresAt,
    });

    const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.sign(encodedPayload);
    const token = `${encodedPayload}.${signature}`;
    const tokenHash = this.hashToken(token);
    const expiresAtIso = new Date(expiresAt * 1000).toISOString();

    this.storage.actionTokens.create(tokenHash, payload, expiresAtIso);
    return { token, payload, expiresAtIso };
  }

  /**
   * Verifies an Authorization: Bearer <token> or raw token string, checks HMAC signature,
   * enforces draft-version binding (returning 409 ConflictError if superseded), and atomically
   * consumes the token so it can only be used once.
   */
  verifyAndConsume(
    token: string,
    options?: {
      nowMs?: number;
      currentDraftId?: string;
      currentDraftVersion?: number;
    },
  ): ActionTokenVerificationResult {
    const nowMs = options?.nowMs ?? Date.now();
    const { encodedPayload, providedSig } = this.parseSignedToken(token);
    this.assertValidSignature(encodedPayload, providedSig);

    const payload = this.decodeAndValidatePayload(encodedPayload, nowMs);
    this.assertDraftNotSuperseded(payload, options);

    const consumed = this.storage.actionTokens.consumeAtomic(
      this.hashToken(token),
      new Date(nowMs).toISOString(),
    );
    if (!consumed) {
      // Token was already consumed (replay). Expiry is rejected earlier (401) in
      // decodeAndValidatePayload, so a consumeAtomic miss here is a conflict, not an auth failure.
      throw new ActionTokenError('Action token already used', 409);
    }

    return { payload: consumed };
  }

  private parseSignedToken(token: string): { encodedPayload: string; providedSig: string } {
    const parts = token.split('.');
    const encodedPayload = parts[0];
    const providedSig = parts[1];
    if (parts.length !== 2 || !encodedPayload || !providedSig) {
      throw new ActionTokenError('Malformed action token', 401);
    }
    return { encodedPayload, providedSig };
  }

  private assertValidSignature(encodedPayload: string, providedSig: string): void {
    const expectedSig = this.sign(encodedPayload);
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new ActionTokenError('Invalid action token signature', 401);
    }
  }

  private decodeAndValidatePayload(encodedPayload: string, nowMs: number): ActionTokenPayload {
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new ActionTokenError('Invalid action token payload encoding', 401);
    }

    const parsed = ActionTokenPayloadSchema.safeParse(parsedRaw);
    if (!parsed.success) {
      throw new ActionTokenError('Invalid action token payload schema', 401);
    }
    if (parsed.data.expiresAt * 1000 <= nowMs) {
      throw new ActionTokenError('Action token expired', 401);
    }
    return parsed.data;
  }

  private assertDraftNotSuperseded(
    payload: ActionTokenPayload,
    options?: { currentDraftId?: string; currentDraftVersion?: number },
  ): void {
    if (payload.action !== 'approve_draft') {
      return;
    }
    const idChanged =
      options?.currentDraftId !== undefined && options.currentDraftId !== payload.draftId;
    const versionChanged =
      options?.currentDraftVersion !== undefined &&
      options.currentDraftVersion !== payload.draftVersion;
    if (idChanged || versionChanged) {
      throw new ConflictError(
        `Draft has been superseded (token version ${payload.draftVersion}, current ${options?.currentDraftVersion ?? 'unknown'})`,
      );
    }
  }

  static extractBearerToken(authorizationHeader: string | undefined): string | undefined {
    if (!authorizationHeader) return undefined;
    const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
    return match?.[1];
  }

  private getTtlSeconds(action: ActionTokenPayload['action']): number {
    switch (action) {
      case 'approve_draft':
      case 'skip_lead':
        return DEFAULT_DRAFT_TTL_SECONDS;
      case 'confirm_pickup':
      case 'fell_through':
        return DEFAULT_PICKUP_TTL_SECONDS;
      case 'undo':
        // Dynamic Undo TTL tied directly to configured grace window
        return this.undoGraceWindowSeconds;
    }
  }

  private sign(encodedPayload: string): string {
    return createHmac('sha256', this.secret).update(encodedPayload).digest('base64url');
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
