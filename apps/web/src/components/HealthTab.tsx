import type { HealthResponse } from '../types';

export interface HealthTabProps {
  health: HealthResponse | null;
  onScan: () => void;
}

export function HealthTab({ health, onScan }: HealthTabProps) {
  if (!health) {
    return null;
  }

  return (
    <section className="card">
      <h3 className="section-title">Health</h3>

      <div className="health-grid">
        <div className="health-card">
          <div className="health-card__value">{health.dryRun ? 'Dry Run' : 'Live'}</div>
          <div className="health-card__label">Mode</div>
        </div>
        <div className="health-card">
          <div className="health-card__value">{health.timezone}</div>
          <div className="health-card__label">Timezone</div>
        </div>
        <div className="health-card">
          <div className="health-card__value">{health.counts.items}</div>
          <div className="health-card__label">Items</div>
        </div>
        <div className="health-card">
          <div className="health-card__value">{health.counts.searchingItems}</div>
          <div className="health-card__label">Searching</div>
        </div>
        <div className="health-card">
          <div className="health-card__value">{health.counts.leads}</div>
          <div className="health-card__label">Leads</div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <h3 className="section-title">Connector health</h3>
        <div className="button-group" style={{ flexWrap: 'wrap', gap: 8 }}>
          {Object.entries(health.connectors).map(([id, status]) => (
            <span key={id} className={`badge badge--${status.toLowerCase()}`}>
              {id}: {status}
            </span>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <h3 className="section-title">AI quota usage</h3>
        {Object.entries(health.quota).map(([provider, quota]) => (
          <div key={provider} className="quota-row">
            <div className="quota-row__head">
              <span className="quota-row__label">{provider}</span>
              <span className="quota-text">{quota.dailyUsed} / {quota.dailyCap} daily</span>
            </div>
            <div className="quota-bar">
              <div
                className={`quota-fill ${!quota.allowed ? 'quota-fill--warn' : ''}`}
                style={{
                  width: `${Math.min(100, Math.round((quota.dailyUsed / Math.max(quota.dailyCap, 1)) * 100))}%`,
                }}
              />
            </div>
            <div className="quota-row__head">
              <span className="quota-row__label">RPM</span>
              <span className="quota-text">
                {quota.rpmUsed} / {quota.rpmCap} requests/min
                {quota.reason ? ` — ${quota.reason}` : ''}
              </span>
            </div>
          </div>
        ))}
      </div>

      <button className="button button--primary button--full" onClick={onScan}>
        Scan Now
      </button>
    </section>
  );
}
