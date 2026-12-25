import type { LeadState } from './schemas.js';

export const ALLOWED_LEAD_TRANSITIONS: Record<LeadState, readonly LeadState[]> = {
  Detected: ['ManualOutreachPending', 'OutreachPending', 'OutreachSent'],
  ManualOutreachPending: ['Coordinating', 'Dismissed'],
  OutreachPending: ['OutreachSent', 'Dismissed'],
  OutreachSent: ['Clarifying', 'Coordinating', 'HumanTakeover', 'FellThrough', 'CancelPending'],
  Clarifying: [
    'Coordinating',
    'HumanTakeover',
    'Dismissed',
    'FellThrough',
    'CancelPending',
  ],
  Coordinating: [
    'HumanTakeover',
    'Escalated',
    'PickupScheduled',
    'Dismissed',
    'FellThrough',
    'CancelPending',
    'ManualCancelRequired',
  ],
  HumanTakeover: [
    'Coordinating',
    'PickupScheduled',
    'Dismissed',
    'FellThrough',
    'ManualCancelRequired',
  ],
  Escalated: ['Coordinating', 'FellThrough', 'ManualCancelRequired'],
  PickupScheduled: [
    'Collected',
    'FellThrough',
    'CancelPending',
    'ManualCancelRequired',
  ],
  Collected: ['PickupScheduled'],
  FellThrough: ['PickupScheduled'],
  Dismissed: [],
  CancelPending: [
    'OutreachSent',
    'Clarifying',
    'Coordinating',
    'PickupScheduled',
    'AutoCancelled',
  ],
  AutoCancelled: [],
  ManualCancelRequired: [
    'HumanTakeover',
    'Escalated',
    'Coordinating',
    'PickupScheduled',
    'Dismissed',
  ],
};

export const UNCONTACTED_PENDING_STATES: ReadonlySet<LeadState> = new Set([
  'ManualOutreachPending',
  'OutreachPending',
]);

export const AUTOMATED_ACTIVE_STATES: ReadonlySet<LeadState> = new Set([
  'OutreachSent',
  'Clarifying',
  'Coordinating',
  'PickupScheduled',
]);

export const USER_OWNED_ACTIVE_STATES: ReadonlySet<LeadState> = new Set([
  'HumanTakeover',
  'Escalated',
]);

export const TERMINAL_LEAD_STATES: ReadonlySet<LeadState> = new Set([
  'Collected',
  'FellThrough',
  'Dismissed',
  'AutoCancelled',
]);

export function canTransitionLeadState(from: LeadState, to: LeadState): boolean {
  return ALLOWED_LEAD_TRANSITIONS[from].includes(to);
}

export function assertValidLeadTransition(from: LeadState, to: LeadState): void {
  if (!canTransitionLeadState(from, to)) {
    throw new Error(`Invalid lead state transition: ${from} -> ${to}`);
  }
}
