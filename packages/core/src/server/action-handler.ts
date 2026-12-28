import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConflictError, type ActionTokenPayload, type IStorageProvider } from '@magpie/contracts';
import type { MagpieOrchestrator } from '../orchestrator/orchestrator.js';
import { ActionTokenError, ActionTokenService } from '../security/action-tokens.js';
import { HttpRouteError, readJsonBody, sendJson } from './http-helpers.js';

export interface ActionHandlerDeps {
  storage: IStorageProvider;
  orchestrator: MagpieOrchestrator;
  actionTokens: ActionTokenService;
  clock?: () => Date;
}

function peekPayloadLeadId(token: string): string | undefined {
  const encoded = token.split('.')[0];
  if (!encoded) return undefined;
  try {
    const raw = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      leadId?: unknown;
    };
    return typeof raw.leadId === 'string' ? raw.leadId : undefined;
  } catch {
    return undefined;
  }
}

async function executeVerifiedAction(
  payload: ActionTokenPayload,
  deps: ActionHandlerDeps,
): Promise<Record<string, unknown>> {
  switch (payload.action) {
    case 'approve_draft': {
      const lead = deps.storage.leads.transitionState(payload.leadId, 'OutreachSent');
      return { action: payload.action, lead };
    }
    case 'skip_lead': {
      const lead = deps.storage.leads.transitionState(payload.leadId, 'Dismissed');
      return { action: payload.action, lead };
    }
    case 'confirm_pickup': {
      const result = await deps.orchestrator.confirmPickedUp(payload.leadId);
      return { action: payload.action, ...result };
    }
    case 'fell_through': {
      const lead = deps.storage.leads.transitionState(payload.leadId, 'FellThrough');
      return { action: payload.action, lead };
    }
    case 'undo': {
      const result = deps.orchestrator.undoFulfilment(payload.leadId, payload.fulfilmentEventId);
      return { action: payload.action, ...result };
    }
  }
}

export async function handleActionRequest(
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
  deps: ActionHandlerDeps,
): Promise<void> {
  if (url.searchParams.has('token')) {
    sendJson(res, 400, {
      error: 'Action tokens must be sent in Authorization: Bearer header or JSON body, never URL query string',
    });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if (err instanceof HttpRouteError) {
      sendJson(res, err.statusCode, { error: err.message });
      return;
    }
    throw err;
  }

  const headerToken = ActionTokenService.extractBearerToken(req.headers.authorization);
  const bodyToken = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
  const token = headerToken ?? bodyToken;

  if (!token) {
    sendJson(res, 401, { error: 'Missing Bearer action token' });
    return;
  }

  try {
    const leadId = peekPayloadLeadId(token);
    const existingLead = leadId ? deps.storage.leads.getById(leadId) : undefined;
    const verified = deps.actionTokens.verifyAndConsume(token, {
      nowMs: (deps.clock ?? (() => new Date()))().getTime(),
      currentDraftId: existingLead?.pendingDraft?.draftId,
      currentDraftVersion: existingLead?.pendingDraft?.draftVersion,
    });
    const outcome = await executeVerifiedAction(verified.payload, deps);
    sendJson(res, 200, { ok: true, ...outcome });
  } catch (err) {
    if (err instanceof ActionTokenError) {
      sendJson(res, err.statusCode, { error: err.message });
      return;
    }
    if (err instanceof ConflictError) {
      sendJson(res, 409, { error: err.message });
      return;
    }
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Action failed' });
  }
}
