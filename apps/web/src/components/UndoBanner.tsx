import type { LeadState } from '../types';

export interface UndoBannerProps {
  undo: { seconds: number; fulfilmentEventId: string; leadId: string } | null;
  onUndo: (fulfilmentEventId: string) => void;
}

export function UndoBanner({ undo, onUndo }: UndoBannerProps) {
  if (!undo) {
    return null;
  }
  return (
    <div className="undo-banner">
      <span className="undo-banner__time">Undo pickup in {undo.seconds}s</span>
      <button
        className="button button--danger button--small"
        onClick={() => onUndo(undo.fulfilmentEventId)}
      >
        Undo Pickup
      </button>
    </div>
  );
}

export function leadStateLabel(state: LeadState): string {
  return state
    .split(/(?=[A-Z])/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}
