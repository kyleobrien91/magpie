import { useState } from 'react';
import type { HealthResponse, UserProfile, WeeklyAvailabilityWindow } from '../types';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface ProfileTabProps {
  profile: UserProfile | null;
  health: HealthResponse | null;
  onSave: (profile: UserProfile) => void;
}

export function ProfileTab({ profile, health, onSave }: ProfileTabProps) {
  if (!profile) {
    return null;
  }
  const [form, setForm] = useState<UserProfile>({ ...profile });
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const addWeeklyWindow = () => {
    setForm((prev) => ({
      ...prev,
      weeklyWindows: [
        ...prev.weeklyWindows,
        { dayOfWeek: 1, startHHMM: '09:00', endHHMM: '17:00', tz: 'Europe/London' },
      ],
    }));
  };

  const updateWindow = (index: number, patch: Partial<WeeklyAvailabilityWindow>) => {
    setForm((prev) => {
      const next = [...prev.weeklyWindows];
      const current = next[index];
      if (!current) {
        return prev;
      }
      next[index] = { ...current, ...patch };
      return { ...prev, weeklyWindows: next };
    });
  };

  return (
    <section className="card">
      <h3 className="section-title">Profile</h3>

      {health?.dryRun && (
        <div className="error-banner" style={{ background: '#fef3c7', color: '#78350f', borderColor: '#fcd34d' }}>
          Dry Run mode is ON — no real messages or bookings will be sent.
        </div>
      )}

      <div className="field">
        <label>First name</label>
        <input
          value={form.firstName}
          onChange={(event) => setForm((prev) => ({ ...prev, firstName: event.target.value }))}
        />
      </div>
      <div className="field">
        <label>London origin outcode</label>
        <input
          value={form.originOutcode}
          onChange={(event) => setForm((prev) => ({ ...prev, originOutcode: event.target.value.toUpperCase() }))}
          maxLength={4}
        />
      </div>
      <div className="field">
        <label>Default max travel minutes</label>
        <input
          value={String(form.defaultMaxTravelMinutes)}
          onChange={(event) => {
            const next = Number(event.target.value);
            setForm((prev) => ({
              ...prev,
              defaultMaxTravelMinutes: Number.isFinite(next) ? next : prev.defaultMaxTravelMinutes,
            }));
          }}
          type="number"
        />
      </div>
      <div className="field">
        <label>Default transport mode</label>
        <select
          value={form.defaultTransportMode}
          onChange={(event) =>
            setForm((prev) => ({
              ...prev,
              defaultTransportMode: event.target.value as 'Walk' | 'Cycle' | 'Bus/Tube/Overground' | 'Car',
            }))
          }
        >
          <option value="Walk">Walk</option>
          <option value="Cycle">Cycle</option>
          <option value="Bus/Tube/Overground">Bus / Tube / Overground</option>
          <option value="Car">Car</option>
        </select>
      </div>
      <div className="field">
        <label>Default autonomy mode</label>
        <select
          value={form.defaultAutonomyMode}
          onChange={(event) =>
            setForm((prev) => ({
              ...prev,
              defaultAutonomyMode: event.target.value as 'Draft-Only' | 'Semi-Auto' | 'Full Autopilot',
            }))
          }
        >
          <option value="Draft-Only">Draft-Only</option>
          <option value="Semi-Auto">Semi-Auto</option>
          <option value="Full Autopilot">Full Autopilot</option>
        </select>
      </div>

      <div className="field">
        <label>Weekly availability (Europe/London)</label>
        {form.weeklyWindows.map((window, index) => (
          <div key={index} className="field-row">
            <select
              value={String(window.dayOfWeek)}
              onChange={(event) => updateWindow(index, { dayOfWeek: Number(event.target.value) })}
            >
              {DAY_NAMES.map((name, day) => (
                <option key={day} value={String(day)}>
                  {name}
                </option>
              ))}
            </select>
            <input
              value={window.startHHMM}
              onChange={(event) => updateWindow(index, { startHHMM: event.target.value })}
              type="time"
            />
            <input
              value={window.endHHMM}
              onChange={(event) => updateWindow(index, { endHHMM: event.target.value })}
              type="time"
            />
            <button
              className="button button--danger button--small"
              onClick={() =>
                setForm((prev) => ({
                  ...prev,
                  weeklyWindows: prev.weeklyWindows.filter((_, i) => i !== index),
                }))
              }
            >
              Remove
            </button>
          </div>
        ))}
        <button className="button button--outline button--small" onClick={addWeeklyWindow}>
          Add window
        </button>
      </div>

      <div className="field">
        <label>Quiet hours</label>
        <p className="small">
          {form.quietHours.startHHMM}–{form.quietHours.endHHMM} {form.quietHours.tz} (no outbound
          messages)
        </p>
      </div>

      {saveError && <div className="error-banner">{saveError}</div>}
      {saved && <p className="small" style={{ color: 'var(--success)' }}>Saved!</p>}

      <button
        className="button button--primary"
        onClick={() => {
          if (!form.firstName || !form.originOutcode) {
            setSaveError('First name and origin outcode are required.');
            return;
          }
          setSaveError(null);
          onSave(form);
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        }}
      >
        Save profile
      </button>
    </section>
  );
}
