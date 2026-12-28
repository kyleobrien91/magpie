import { useState } from 'react';
import type { Lead, LeadState, Listing } from '../types';
import { leadStateLabel } from './UndoBanner';

const TERMINAL_STATES = [
  'Collected',
  'Dismissed',
  'FellThrough',
  'AutoCancelled',
  'ManualCancelRequired',
];

const OUTREACH_STATES = ['Detected', 'ManualOutreachPending', 'OutreachPending'];

export interface LeadsTabProps {
  leads: Lead[];
  listings: Record<string, Listing>;
  onTransition: (id: string, toState: LeadState) => void;
  onConfirmPickedUp: (id: string) => void;
  onSendCancelNow: (id: string) => void;
}

type LeadFilter = 'all' | 'active' | 'manual' | 'scheduled' | 'history';

export function LeadsTab({
  leads,
  listings,
  onTransition,
  onConfirmPickedUp,
  onSendCancelNow,
}: LeadsTabProps) {
  const [filter, setFilter] = useState<LeadFilter>('all');
  const filtered = leads.filter((lead) => matchesFilter(lead, filter));
  const listingFor = (lead: Lead) => listings[lead.listingId];

  return (
    <section className="card">
      <div className="row__top">
        <h3 className="section-title">Leads</h3>
        <div className="button-group" role="tablist">
          {PILLS.map((pill) => (
            <button
              key={pill.value}
              className={`button button--outline ${filter === pill.value ? 'active' : ''}`}
              onClick={() => setFilter(pill.value)}
              role="tab"
              aria-pressed={filter === pill.value}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="empty">No leads match the "{filterLabel(filter)}" filter.</p>
      ) : (
        filtered.map((lead) => (
          <LeadCard
            key={lead.id}
            lead={lead}
            listing={listingFor(lead)}
            onTransition={onTransition}
            onConfirmPickedUp={onConfirmPickedUp}
            onSendCancelNow={onSendCancelNow}
          />
        ))
      )}
    </section>
  );
}

function filterLabel(value: LeadFilter): string {
  const labels: Record<LeadFilter, string> = {
    all: 'All',
    active: 'Active',
    manual: 'Manual Outreach',
    scheduled: 'Scheduled',
    history: 'History',
  };
  return labels[value];
}

function matchesFilter(lead: Lead, value: LeadFilter): boolean {
  const isTerminal = TERMINAL_STATES.includes(lead.state);
  if (value === 'active') {
    return !isTerminal;
  }
  if (value === 'manual') {
    return lead.isManual;
  }
  if (value === 'scheduled') {
    return lead.state === 'PickupScheduled';
  }
  if (value === 'history') {
    return isTerminal;
  }
  return true;
}

const PILLS: { value: LeadFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'manual', label: 'Manual Outreach' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'history', label: 'History' },
];

interface LeadCardProps {
  lead: Lead;
  listing: Listing | undefined;
  onTransition: (id: string, toState: LeadState) => void;
  onConfirmPickedUp: (id: string) => void;
  onSendCancelNow: (id: string) => void;
}

function LeadCard({
  lead,
  listing,
  onTransition,
  onConfirmPickedUp,
  onSendCancelNow,
}: LeadCardProps) {
  const [copied, setCopied] = useState(false);
  const action = primaryAction(lead);
  const draftText = lead.pendingDraft?.text ?? fallbackDraft(listing);

  return (
    <div className="row">
      <div className="row__top">
        <div>
          <div className="row__title">{listing?.title ?? 'Untitled listing'}</div>
          <div className="row__meta">
            <span>{lead.platform}</span>
            <span>{listing?.approximateLocation ?? '—'}</span>
            {listing?.estimatedTravelMinutes !== undefined && (
              <span>
                ≈ {listing.estimatedTravelMinutes} min
                {listing.travelBorderline && <span className="badge badge--borderline">borderline</span>}
              </span>
            )}
          </div>
          <div className="row__meta">
            <span className={`state-badge state-badge--default`}>{leadStateLabel(lead.state)}</span>
            {lead.stage2Verdict && (
              <span className={`badge badge--${verdictClass(lead.stage2Verdict.verdict)}`}>
                {lead.stage2Verdict.verdict} ({Math.round(lead.stage2Verdict.confidence * 100)}%)
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="row__actions">
        {listing && (
          <a
            href={listing.url}
            target="_blank"
            rel="noopener noreferrer"
            className="button button--outline button--small"
          >
            Open Listing
          </a>
        )}
        <button
          className="button button--outline button--small"
          onClick={() => {
            setCopied(true);
            navigator.clipboard.writeText(draftText).catch(() => {
              // clipboard unavailable; keep "Copied!" feedback regardless
            });
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Copied!' : 'Copy Draft'}
        </button>
        {action && (
          <button
            className="button button--primary button--small"
            onClick={() =>
              handleAction(action, lead.id, onTransition, onConfirmPickedUp, onSendCancelNow)
            }
          >
            {action.label}
          </button>
        )}
        {!isTerminal(lead.state) && (
          <button
            className="button button--outline button--small"
            onClick={() => onTransition(lead.id, 'Dismissed')}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

function fallbackDraft(listing: Listing | undefined): string {
  const title = listing?.title ?? 'this item';
  return `I'd like to claim "${title}". Is it still available for collection?`;
}

type PrimaryAction =
  | { kind: 'transition'; label: string; toState: LeadState }
  | { kind: 'confirm'; label: string }
  | { kind: 'cancel'; label: string };

function primaryAction(lead: Lead): PrimaryAction | null {
  if (OUTREACH_STATES.includes(lead.state)) {
    return { kind: 'transition', label: 'Contacted', toState: 'OutreachSent' };
  }
  if (lead.state === 'Coordinating') {
    return { kind: 'transition', label: 'Schedule Pickup', toState: 'PickupScheduled' };
  }
  if (lead.state === 'PickupScheduled') {
    return { kind: 'confirm', label: 'Picked Up' };
  }
  if (lead.state === 'CancelPending') {
    return { kind: 'cancel', label: 'Send Cancel Now' };
  }
  return null;
}

function handleAction(
  action: PrimaryAction,
  id: string,
  onTransition: (id: string, toState: LeadState) => void,
  onConfirmPickedUp: (id: string) => void,
  onSendCancelNow: (id: string) => void,
): void {
  if (action.kind === 'transition') {
    onTransition(id, action.toState);
  } else if (action.kind === 'confirm') {
    onConfirmPickedUp(id);
  } else {
    onSendCancelNow(id);
  }
}

function isTerminal(state: LeadState): boolean {
  return TERMINAL_STATES.includes(state);
}

function verdictClass(verdict: string): 'match-high' | 'match-uncertain' | 'no-match' {
  if (verdict === 'MATCH_HIGH') {
    return 'match-high';
  }
  if (verdict === 'MATCH_UNCERTAIN') {
    return 'match-uncertain';
  }
  return 'no-match';
}
