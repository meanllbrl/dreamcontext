import { useState, type ReactNode } from 'react';
import { emitInstance, useVault } from '../../../context/VaultContext';
import type { WidgetPayload } from '../../../lib/whiteboardWidgets';
import { InsightPicker, LabCardPicker } from '../WidgetPickers';
import '../WidgetPalette.css';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { WidgetButton } from './WidgetFrame';

/**
 * An Insight or Lab card whose ref is gone (whiteboard Tur 2 §R3): a calm card, never a red
 * box. It says what is missing and offers the way on: "Pick another" opens the same picker the
 * palette uses, in the card, and the pick replaces the ref (the card keeps its place, size and
 * colour); a Lab card also offers "Open in Insights".
 */
export function MissingRefCard({ elementId, kind, children }: {
  elementId: string;
  kind: 'insight' | 'lab-card';
  /** What is missing, in words (with the ref in a <code>). */
  children: ReactNode;
}) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const { bus } = useVault();
  const [picking, setPicking] = useState(false);
  const onPick = (p: WidgetPayload) => {
    host.commitWidget(elementId, (cur) => ({ ...cur, ref: p.ref, title: p.title }));
    setPicking(false);
  };
  if (picking) {
    return (
      <div className="wb-missing wb-missing--picking">
        {kind === 'insight' ? <InsightPicker onPick={onPick} /> : <LabCardPicker onPick={onPick} />}
        <div className="wb-missing-actions">
          <WidgetButton onClick={() => setPicking(false)}>{tx('whiteboard.wiki.cancel', 'Cancel')}</WidgetButton>
        </div>
      </div>
    );
  }
  return (
    <div className="wb-missing">
      <p className="wb-missing-text">{children}</p>
      <div className="wb-missing-actions">
        <WidgetButton onClick={() => setPicking(true)}>{tx('whiteboard.missing.pickAnother', 'Pick another')}</WidgetButton>
        {kind === 'lab-card' && (
          <WidgetButton onClick={() => emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'lab' })}>
            {tx('whiteboard.missing.openInInsights', 'Open in Insights')}
          </WidgetButton>
        )}
      </div>
    </div>
  );
}
