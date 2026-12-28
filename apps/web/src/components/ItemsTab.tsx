import { useState } from 'react';
import type { WantedItem } from '../types';

export interface ItemsTabProps {
  items: WantedItem[];
  onIntake: (rawPrompt: string, overrides: Partial<WantedItem>) => void;
  onActivate: (id: string, approveDonorNames: string[]) => void;
  onPauseResume: (id: string, toStatus: 'Searching' | 'Paused') => void;
  onScan: (id: string) => void;
}

type Haulage = 'fits_in_backpack' | 'tube_portable' | 'car_or_trolley_required';

export function ItemsTab({
  items,
  onIntake,
  onActivate,
  onPauseResume,
  onScan,
}: ItemsTabProps) {
  const [rawPrompt, setRawPrompt] = useState('');
  const [keywords, setKeywords] = useState('');
  const [quantity, setQuantity] = useState('');
  const [haulage, setHaulage] = useState<Haulage>('fits_in_backpack');
  const [approved, setApproved] = useState<Record<string, string[]>>({});

  const draftItems = items.filter((item) => item.status === 'DraftIntake');
  const activeItems = items.filter((item) => item.status !== 'DraftIntake');

  const toggleApproved = (itemId: string, name: string) => {
    setApproved((prev) => {
      const current = prev[itemId] ?? [];
      const next = current.includes(name)
        ? current.filter((n) => n !== name)
        : [...current, name];
      return { ...prev, [itemId]: next };
    });
  };

  return (
    <section className="card">
      <h3 className="section-title">Wanted Items</h3>

      <IntakeForm
        rawPrompt={rawPrompt}
        setRawPrompt={setRawPrompt}
        keywords={keywords}
        setKeywords={setKeywords}
        quantity={quantity}
        setQuantity={setQuantity}
        haulage={haulage}
        setHaulage={setHaulage}
        onSubmit={() => {
          const overrides: Partial<WantedItem> = {};
          const kw = keywords.split(',').map((s) => s.trim()).filter(Boolean);
          if (kw.length > 0) {
            overrides.inclusionKeywords = kw;
          }
          const q = Number(quantity);
          if (Number.isFinite(q) && q > 0) {
            overrides.quantityNeeded = q;
          }
          overrides.haulageRequirement = haulage;
          onIntake(rawPrompt, overrides);
        }}
      />

      {draftItems.length > 0 && (
        <>
          <h3 className="section-title">Draft Intake — Review</h3>
          {draftItems.map((item) => (
            <ActivationCard
              key={item.id}
              item={item}
              approved={approved[item.id] ?? []}
              onToggle={(name) => toggleApproved(item.id, name)}
              onActivate={() => onActivate(item.id, approved[item.id] ?? [])}
            />
          ))}
        </>
      )}

      {activeItems.length > 0 && (
        <>
          <h3 className="section-title">Active Items</h3>
          {activeItems.map((item) => (
            <ItemRow key={item.id} item={item} onPauseResume={onPauseResume} onScan={onScan} />
          ))}
        </>
      )}

      {items.length === 0 && <p className="empty">No wanted items yet. Create one above.</p>}
    </section>
  );
}

interface IntakeFormProps {
  rawPrompt: string;
  setRawPrompt: (text: string) => void;
  keywords: string;
  setKeywords: (text: string) => void;
  quantity: string;
  setQuantity: (text: string) => void;
  haulage: Haulage;
  setHaulage: (mode: Haulage) => void;
  onSubmit: () => void;
}

function IntakeForm({
  rawPrompt,
  setRawPrompt,
  keywords,
  setKeywords,
  quantity,
  setQuantity,
  haulage,
  setHaulage,
  onSubmit,
}: IntakeFormProps) {
  return (
    <div className="card">
      <h3 className="section-title">AI Intake</h3>
      <div className="field">
        <label>What are you looking for?</label>
        <textarea
          value={rawPrompt}
          onChange={(event) => setRawPrompt(event.target.value)}
          placeholder="e.g. Free bicycle donor in East London"
        />
      </div>
      <div className="field-row">
        <div className="field">
          <label>Inclusion keywords (comma-separated)</label>
          <input
            value={keywords}
            onChange={(event) => setKeywords(event.target.value)}
            placeholder="bicycle, bike"
          />
        </div>
        <div className="field">
          <label>Quantity needed</label>
          <input value={quantity} onChange={(event) => setQuantity(event.target.value)} type="number" />
        </div>
      </div>
      <div className="field">
        <label>Haulage requirement</label>
        <select value={haulage} onChange={(event) => setHaulage(event.target.value as Haulage)}>
          <option value="fits_in_backpack">Fits in backpack</option>
          <option value="tube_portable">Tube portable</option>
          <option value="car_or_trolley_required">Car or trolley required</option>
        </select>
      </div>
      <button className="button button--primary button--full" onClick={onSubmit}>
        Intake Item
      </button>
    </div>
  );
}

interface ActivationCardProps {
  item: WantedItem;
  approved: string[];
  onToggle: (name: string) => void;
  onActivate: () => void;
}

function ActivationCard({ item, approved, onToggle, onActivate }: ActivationCardProps) {
  return (
    <div className="row">
      <div>
        <div className="row__title">{item.title}</div>
        <div className="small">{item.rawPrompt}</div>
        {item.donorDeviceSuggestions.length > 0 ? (
          <div className="button-group" style={{ marginTop: 8 }}>
            {item.donorDeviceSuggestions.map((suggestion) => (
              <label
                key={suggestion.name}
                className="checkbox-row"
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius)',
                  padding: '8px 12px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  width: '100%',
                }}
              >
                <input
                  type="checkbox"
                  checked={approved.includes(suggestion.name)}
                  onChange={() => onToggle(suggestion.name)}
                />
                <span>{suggestion.name}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="empty">No donor device suggestions to review.</p>
        )}
      </div>
      <button className="button button--primary" onClick={onActivate}>
        Activate & Start Searching
      </button>
    </div>
  );
}

interface ItemRowProps {
  item: WantedItem;
  onPauseResume: (id: string, toStatus: 'Searching' | 'Paused') => void;
  onScan: (id: string) => void;
}

function ItemRow({ item, onPauseResume, onScan }: ItemRowProps) {
  const isPaused = item.status === 'Paused';
  const share = item.quantityNeeded > 0 ? item.quantityCollected / item.quantityNeeded : 0;

  return (
    <div className="row">
      <div>
        <div className="row__top">
          <div className="row__title">{item.title}</div>
          <span className={`state-badge state-badge--default`}>{item.status}</span>
        </div>
        <div className="row__meta">
          <span>{item.category}</span>
          <span>{item.quantityCollected} / {item.quantityNeeded}</span>
        </div>
        <div className="progress">
          <div className="progress__fill" style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
        <div className="progress__label">{Math.round(share * 100)}% collected</div>
      </div>
      <div className="row__actions">
        <button
          className="button button--outline button--small"
          onClick={() => onPauseResume(item.id, isPaused ? 'Searching' : 'Paused')}
        >
          {isPaused ? 'Resume' : 'Pause'}
        </button>
        <button className="button button--outline button--small" onClick={() => onScan(item.id)}>
          Scan Item
        </button>
      </div>
    </div>
  );
}
