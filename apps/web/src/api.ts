// Typed client for the Magpie same-origin HTTP API.
//
// Usage:
//   import { magpieApi } from './api';
//   const health = await magpieApi.getHealth();
//
// A custom fetch implementation can be injected (e.g. in tests):
//   const api = createMagpieApi(myFetch);

import type {
  ActivateResponse,
  ConfirmPickedUpResponse,
  HealthResponse,
  ItemsResponse,
  LeadsResponse,
  PatchResponse,
  ProfileResponse,
  ScanResponse,
  SendCancelNowResponse,
  TransitionResponse,
  UndoResponse,
  WantedItem,
  UserProfile,
} from './types';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface MagpieApi {
  getHealth(): Promise<HealthResponse>;
  listItems(status?: string): Promise<ItemsResponse>;
  intakeItem(rawPrompt: string, overrides?: Partial<WantedItem>): Promise<ActivateResponse>;
  activateItem(id: string, approveDonorNames: string[]): Promise<ActivateResponse>;
  patchItem(
    id: string,
    update: { status?: string; patch?: Partial<WantedItem>; expectedVersion?: number },
  ): Promise<PatchResponse>;
  listLeads(itemId?: string): Promise<LeadsResponse>;
  transitionLead(id: string, toState: string, expectedVersion?: number): Promise<TransitionResponse>;
  confirmPickedUp(id: string): Promise<ConfirmPickedUpResponse>;
  undoLead(id: string, fulfilmentEventId: string): Promise<UndoResponse>;
  sendCancelNow(id: string): Promise<SendCancelNowResponse>;
  getProfile(): Promise<ProfileResponse>;
  putProfile(profile: UserProfile): Promise<ProfileResponse>;
  scan(wantedItemId?: string): Promise<ScanResponse>;
}

function jsonBody(payload: unknown): string {
  return JSON.stringify(payload);
}

async function request<T>(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<T> {
  const res = await fetchImpl(input, init);
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
        message = (body as { error: string }).error;
      }
    } catch {
      // ignore JSON parse errors; fall back to status message
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return res.json();
}

export function createMagpieApi(fetchImpl: typeof fetch = fetch): MagpieApi {
  const get = <T>(path: string): Promise<T> => request<T>(fetchImpl, path);

  const post = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(fetchImpl, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: jsonBody(body),
    });

  const patch = <T>(path: string, body: unknown): Promise<T> =>
    request<T>(fetchImpl, path, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: jsonBody(body),
    });

  return {
    getHealth: () => get<HealthResponse>('/api/health'),

    listItems: (status?: string) => {
      const path = status ? `/api/items?status=${encodeURIComponent(status)}` : '/api/items';
      return get<ItemsResponse>(path);
    },

    intakeItem: (rawPrompt: string, overrides?: Partial<WantedItem>) => {
      const payload: Record<string, unknown> = { rawPrompt };
      if (overrides) {
        payload.overrides = overrides;
      }
      return post<ActivateResponse>('/api/items/intake', payload);
    },

    activateItem: (id: string, approveDonorNames: string[]) =>
      post<ActivateResponse>(`/api/items/${encodeURIComponent(id)}/activate`, { approveDonorNames }),

    patchItem: (id: string, update) =>
      patch<PatchResponse>(`/api/items/${encodeURIComponent(id)}`, update),

    listLeads: (itemId?: string) => {
      const path = itemId ? `/api/leads?itemId=${encodeURIComponent(itemId)}` : '/api/leads';
      return get<LeadsResponse>(path);
    },

    transitionLead: (id: string, toState: string, expectedVersion?: number) =>
      post<TransitionResponse>(`/api/leads/${encodeURIComponent(id)}/transition`, {
        toState,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      }),

    confirmPickedUp: (id: string) =>
      post<ConfirmPickedUpResponse>(`/api/leads/${encodeURIComponent(id)}/confirm-picked-up`, {}),

    undoLead: (id: string, fulfilmentEventId: string) =>
      post<UndoResponse>(`/api/leads/${encodeURIComponent(id)}/undo`, { fulfilmentEventId }),

    sendCancelNow: (id: string) =>
      post<SendCancelNowResponse>(`/api/leads/${encodeURIComponent(id)}/send-cancel-now`, {}),

    getProfile: () => get<ProfileResponse>('/api/profile'),

    putProfile: (profile: UserProfile) =>
      request<ProfileResponse>(fetchImpl, '/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBody({ profile }),
      }),

    scan: (wantedItemId?: string) =>
      post<ScanResponse>('/api/scan', { ...(wantedItemId ? { wantedItemId } : {}) }),
  };
}

export const magpieApi = createMagpieApi();
