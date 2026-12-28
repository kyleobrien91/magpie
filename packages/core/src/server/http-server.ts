import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  ConflictError,
  LeadStateSchema,
  UserProfileSchema,
  WantedItemStatusSchema,
  type IStorageProvider,
  type Lead,
  type Listing,
  type PluginsConfig,
  type UserProfile,
  type WantedItem,
} from '@magpie/contracts';
import type { MagpieOrchestrator } from '../orchestrator/orchestrator.js';
import type { QuotaGovernor } from '../quota/quota-governor.js';
import type { ActionTokenService } from '../security/action-tokens.js';
import { handleActionRequest } from './action-handler.js';
import { HttpRouteError, readJsonBody, sendJson, serveStaticAsset } from './http-helpers.js';

export interface MagpieServerDeps {
  config: PluginsConfig;
  storage: IStorageProvider;
  orchestrator: MagpieOrchestrator;
  actionTokens: ActionTokenService;
  quotaGovernor: QuotaGovernor;
  connectorIds: readonly string[];
  getUserProfile: () => UserProfile;
  setUserProfile: (profile: UserProfile) => void;
  staticDir?: string;
  clock?: () => Date;
}

function buildHealthPayload(deps: MagpieServerDeps): Record<string, unknown> {
  const connectors: Record<string, string> = {};
  for (const id of deps.connectorIds) {
    connectors[id] = deps.orchestrator.getConnectorHealth(id);
  }

  const quota: Record<string, unknown> = {};
  for (const [providerId, cfg] of Object.entries(deps.config.ai.providers)) {
    if (!cfg.enabled) continue;
    quota[providerId] = deps.quotaGovernor.canInvoke(providerId, {
      dailyQuotaLimit: cfg.dailyQuotaLimit,
      requestsPerMinuteLimit: cfg.requestsPerMinuteLimit,
    });
  }

  const items = deps.storage.wantedItems.list();
  const leads = items.flatMap((i) => deps.storage.leads.listByItem(i.id));

  return {
    status: 'ok',
    dryRun: deps.config.core.dryRun,
    timezone: deps.config.core.timezone,
    connectors,
    quota,
    counts: {
      items: items.length,
      searchingItems: items.filter((i) => i.status === 'Searching').length,
      leads: leads.length,
    },
  };
}

function listLeadsWithListings(
  storage: IStorageProvider,
  itemId?: string,
): { leads: Lead[]; listings: Record<string, Listing> } {
  const leads = itemId
    ? storage.leads.listByItem(itemId)
    : storage.wantedItems.list().flatMap((item) => storage.leads.listByItem(item.id));
  const listings: Record<string, Listing> = {};
  for (const lead of leads) {
    if (!listings[lead.listingId]) {
      const found = storage.listings.getById(lead.listingId);
      if (found) listings[lead.listingId] = found;
    }
  }
  return { leads, listings };
}

/* ---------- items ---------- */

async function handleListItems(
  url: URL,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const rawStatus = url.searchParams.get('status') ?? undefined;
  const status = rawStatus ? WantedItemStatusSchema.parse(rawStatus) : undefined;
  sendJson(res, 200, { items: deps.storage.wantedItems.list(status) });
  return true;
}

async function handleIntakeItem(
  req: IncomingMessage,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const body = await readJsonBody(req);
  const rawPrompt = typeof body.rawPrompt === 'string' ? body.rawPrompt.trim() : '';
  if (!rawPrompt) throw new HttpRouteError(400, 'rawPrompt is required');
  const overrides =
    body.overrides && typeof body.overrides === 'object'
      ? (body.overrides as Partial<WantedItem>)
      : undefined;
  const item = await deps.orchestrator.intakeItem(rawPrompt, overrides);
  sendJson(res, 201, { item });
  return true;
}

async function handleActivateItem(
  req: IncomingMessage,
  itemId: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const body = await readJsonBody(req);
  const approveDonorNames = Array.isArray(body.approveDonorNames)
    ? body.approveDonorNames.filter((n): n is string => typeof n === 'string')
    : [];
  const item = deps.orchestrator.activateItem(itemId, approveDonorNames);
  sendJson(res, 200, { item });
  return true;
}

async function handlePatchItem(
  req: IncomingMessage,
  itemId: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const body = await readJsonBody(req);
  const expectedVersion = typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined;
  let item: WantedItem;
  if (typeof body.status === 'string') {
    item = deps.storage.wantedItems.setStatus(itemId, WantedItemStatusSchema.parse(body.status), {
      expectedVersion,
    });
  } else {
    const patch = (body.patch && typeof body.patch === 'object' ? body.patch : body) as Partial<WantedItem>;
    item = deps.storage.wantedItems.update(itemId, patch, { expectedVersion });
  }
  sendJson(res, 200, { item });
  return true;
}

async function handleItemsRoute(
  method: string,
  pathname: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  if (method === 'GET') {
    if (pathname === '/api/items') return handleListItems(url, res, deps);
    return false;
  }
  if (method === 'POST') {
    if (pathname === '/api/items/intake') return handleIntakeItem(req, res, deps);
    const activateMatch = pathname.match(/^\/api\/items\/([^/]+)\/activate$/);
    if (activateMatch) return handleActivateItem(req, decodeURIComponent(activateMatch[1]!), res, deps);
    return false;
  }
  if (method === 'PATCH') {
    const patchMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
    if (patchMatch) return handlePatchItem(req, decodeURIComponent(patchMatch[1]!), res, deps);
    return false;
  }
  return false;
}

/* ---------- leads ---------- */

async function handleListLeads(
  url: URL,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const itemId = url.searchParams.get('itemId') ?? undefined;
  sendJson(res, 200, listLeadsWithListings(deps.storage, itemId));
  return true;
}

async function handleTransitionLead(
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const transMatch = pathname.match(/^\/api\/leads\/([^/]+)\/transition$/);
  if (!transMatch) return false;
  const body = await readJsonBody(req);
  const toState = LeadStateSchema.parse(body.toState);
  const expectedVersion = typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined;
  const lead = deps.storage.leads.transitionState(decodeURIComponent(transMatch[1]!), toState, {
    expectedVersion,
  });
  sendJson(res, 200, { lead });
  return true;
}

async function handleConfirmPickedUp(
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const pickupMatch = pathname.match(/^\/api\/leads\/([^/]+)\/confirm-picked-up$/);
  if (!pickupMatch) return false;
  const result = await deps.orchestrator.confirmPickedUp(decodeURIComponent(pickupMatch[1]!));
  sendJson(res, 200, result);
  return true;
}

async function handleUndoLead(
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const undoMatch = pathname.match(/^\/api\/leads\/([^/]+)\/undo$/);
  if (!undoMatch) return false;
  const body = await readJsonBody(req);
  const eventId = typeof body.fulfilmentEventId === 'string' ? body.fulfilmentEventId : '';
  if (!eventId) throw new HttpRouteError(400, 'fulfilmentEventId is required');
  const result = deps.orchestrator.undoFulfilment(decodeURIComponent(undoMatch[1]!), eventId);
  sendJson(res, 200, result);
  return true;
}

async function handleSendCancelNow(
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const cancelNowMatch = pathname.match(/^\/api\/leads\/([^/]+)\/send-cancel-now$/);
  if (!cancelNowMatch) return false;
  const lead = await deps.orchestrator.sendNowCancellation(decodeURIComponent(cancelNowMatch[1]!));
  sendJson(res, 200, { lead: lead ?? null });
  return true;
}

async function handleLeadsRoute(
  method: string,
  pathname: string,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  if (method === 'GET' && pathname === '/api/leads') return handleListLeads(url, res, deps);
  if (method !== 'POST') return false;
  if (await handleTransitionLead(req, pathname, res, deps)) return true;
  if (await handleConfirmPickedUp(req, pathname, res, deps)) return true;
  if (await handleUndoLead(req, pathname, res, deps)) return true;
  if (await handleSendCancelNow(req, pathname, res, deps)) return true;
  return false;
}

/* ---------- core api routes ---------- */

async function handleHealth(pathname: string, res: ServerResponse, deps: MagpieServerDeps): Promise<boolean> {
  if (pathname !== '/api/health') return false;
  sendJson(res, 200, buildHealthPayload(deps));
  return true;
}

async function handleActions(
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'POST' || url.pathname !== '/api/actions') return false;
  await handleActionRequest(req, url, res, {
    storage: deps.storage,
    orchestrator: deps.orchestrator,
    actionTokens: deps.actionTokens,
    clock: deps.clock,
  });
  return true;
}

async function handleProfile(
  req: IncomingMessage,
  method: string,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  if (pathname !== '/api/profile') return false;
  if (method === 'GET') {
    sendJson(res, 200, { profile: deps.getUserProfile() });
    return true;
  }
  if (method === 'PUT') {
    const body = await readJsonBody(req);
    const parsed = UserProfileSchema.parse(body.profile ?? body);
    deps.setUserProfile(parsed);
    sendJson(res, 200, { profile: parsed });
    return true;
  }
  return false;
}

async function handleScan(
  req: IncomingMessage,
  method: string,
  pathname: string,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  if (method !== 'POST' || pathname !== '/api/scan') return false;
  const body = await readJsonBody(req);
  const targetIds =
    typeof body.wantedItemId === 'string'
      ? [body.wantedItemId]
      : deps.storage.wantedItems.list('Searching').map((i) => i.id);
  const summaries: unknown[] = [];
  for (const id of targetIds) {
    summaries.push(await deps.orchestrator.scanItem(id));
  }
  sendJson(res, 200, { summaries });
  return true;
}

async function dispatchApiRequest(
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  const pathname = url.pathname;
  if (await handleHealth(pathname, res, deps)) return true;
  if (await handleActions(req, url, res, deps)) return true;
  if (await handleProfile(req, method, pathname, res, deps)) return true;
  if (await handleScan(req, method, pathname, res, deps)) return true;
  if (await handleItemsRoute(method, pathname, url, req, res, deps)) return true;
  if (await handleLeadsRoute(method, pathname, url, req, res, deps)) return true;
  return false;
}

function handleRequestError(err: unknown, res: ServerResponse): void {
  if (err instanceof HttpRouteError) {
    sendJson(res, err.statusCode, { error: err.message });
    return;
  }
  if (err instanceof ConflictError) {
    sendJson(res, 409, { error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  const status = /not found/i.test(message) ? 404 : /invalid|parse|zod|required/i.test(message) ? 400 : 500;
  sendJson(res, status, { error: message });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: MagpieServerDeps,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    const handled = await dispatchApiRequest(req, url, res, deps);
    if (!handled) sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if ((req.method ?? 'GET').toUpperCase() === 'GET' && deps.staticDir) {
    if (serveStaticAsset(deps.staticDir, url.pathname, res)) return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

export function createMagpieServer(deps: MagpieServerDeps): Server {
  return createServer(async (req, res) => {
    try {
      await handleRequest(req, res, deps);
    } catch (err) {
      handleRequestError(err, res);
    }
  });
}
