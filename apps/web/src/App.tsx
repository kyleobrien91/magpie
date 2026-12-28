import { useEffect, useRef, useState } from 'react';
import type { HealthResponse, Lead, Listing, UserProfile, WantedItem } from './types';
import { magpieApi, ApiError } from './api';
import { HealthTab } from './components/HealthTab';
import { ItemsTab } from './components/ItemsTab';
import { LeadsTab } from './components/LeadsTab';
import { ProfileTab } from './components/ProfileTab';
import { UndoBanner } from './components/UndoBanner';

type Tab = 'leads' | 'items' | 'profile' | 'health';

const LABELS: Record<Tab, string> = {
  leads: 'Leads',
  items: 'Wanted Items',
  profile: 'Profile',
  health: 'Health',
};

const TABS: Tab[] = ['leads', 'items', 'profile', 'health'];
const UNDO_GRACE_SECONDS = 180;

export function App() {
  const [tab, setTab] = useState<Tab>('leads');
  const [items, setItems] = useState<WantedItem[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [undo, setUndo] = useState<{
    leadId: string;
    fulfilmentEventId: string;
    seconds: number;
  } | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  async function loadData(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const [healthRes, itemsRes, leadsRes, profileRes] = await Promise.all([
        magpieApi.getHealth(),
        magpieApi.listItems(),
        magpieApi.listLeads(),
        magpieApi.getProfile(),
      ]);
      setHealth(healthRes);
      setItems(itemsRes.items);
      setLeads(leadsRes.leads);
      setListings(leadsRes.listings);
      setProfile(profileRes.profile);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  async function run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  async function handleIntake(rawPrompt: string, overrides: Partial<WantedItem>): Promise<void> {
    await run(() => magpieApi.intakeItem(rawPrompt, overrides));
  }

  async function handleActivate(id: string, approveDonorNames: string[]): Promise<void> {
    await run(() => magpieApi.activateItem(id, approveDonorNames));
  }

  async function handlePatchItem(
    id: string,
    update: { status?: string; patch?: Partial<WantedItem>; expectedVersion?: number },
  ): Promise<void> {
    await run(() => magpieApi.patchItem(id, update));
  }

  async function handleTransitionLead(id: string, toState: string): Promise<void> {
    await run(() => magpieApi.transitionLead(id, toState));
  }

  async function handleScan(wantedItemId?: string): Promise<void> {
    await run(() => magpieApi.scan(wantedItemId));
  }

  async function handleSaveProfile(next: UserProfile): Promise<void> {
    await run(() => magpieApi.putProfile(next));
  }

  async function handlePauseResume(id: string, toStatus: 'Searching' | 'Paused'): Promise<void> {
    await handlePatchItem(id, { status: toStatus });
  }

  async function handleConfirmPickedUp(leadId: string): Promise<void> {
    try {
      const result = await magpieApi.confirmPickedUp(leadId);
      const eventId = result.fulfilmentEventId;
      if (eventId) {
        setUndo({ leadId, fulfilmentEventId: eventId, seconds: UNDO_GRACE_SECONDS });
        startUndoTimer();
      }
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  function startUndoTimer(): void {
    if (timerRef.current) {
      clearInterval(timerRef.current);
    }
    timerRef.current = setInterval(() => {
      setUndo((current) => {
        if (!current) {
          return null;
        }
        const next = current.seconds - 1;
        if (next <= 0) {
          clearInterval(timerRef.current ?? undefined);
          timerRef.current = null;
          return null;
        }
        return { ...current, seconds: next };
      });
    }, 1000);
  }

  async function handleUndo(fulfilmentEventId: string): Promise<void> {
    try {
      const current = undo;
      if (!current) {
        return;
      }
      await magpieApi.undoLead(current.leadId, fulfilmentEventId);
      setUndo(null);
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  const views = {
    leads: (
      <LeadsTab
        leads={leads}
        listings={listings}
        onTransition={handleTransitionLead}
        onConfirmPickedUp={handleConfirmPickedUp}
        onSendCancelNow={(id) => {
          void magpieApi.sendCancelNow(id).catch((err) => {
            setError(err instanceof ApiError ? err.message : String(err));
            void loadData();
          });
        }}
      />
    ),
    items: (
      <ItemsTab
        items={items}
        onIntake={handleIntake}
        onActivate={handleActivate}
        onPauseResume={handlePauseResume}
        onScan={handleScan}
      />
    ),
    profile: (
      <ProfileTab profile={profile} health={health} onSave={handleSaveProfile} />
    ),
    health: (
      <HealthTab health={health} onScan={() => {
        void handleScan(undefined);
      }} />
    ),
  };

  return (
    <div className="app">
      {error ? <div className="error-banner">{error}</div> : null}
      <nav className="tab-bar" aria-label="Main navigation">
        {TABS.map((t) => (
          <a
            key={t}
            href="#"
            className={tab === t ? 'active' : ''}
            onClick={(event) => {
              event.preventDefault();
              setTab(t);
            }}
          >
            {LABELS[t]}
          </a>
        ))}
      </nav>
      <main>
        {loading ? <p className="empty">Loading…</p> : views[tab]}
        <UndoBanner undo={undo} onUndo={handleUndo} />
      </main>
    </div>
  );
}
