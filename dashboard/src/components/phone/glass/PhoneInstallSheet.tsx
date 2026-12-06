import { PhoneSheet, usePhoneSheetDismiss } from '../../sleepy/super/PhoneSheet';
import { PgIcon } from './icons';

/**
 * Add an App to the Home Screen (pwa-01 `install-sheet`): iOS cannot do it by itself, so the sheet
 * says it in three taps with the real Safari glyphs. Open in Safari is the one primary: it opens
 * the App's own address (`openAppOnPhone`), where the App's own install page finishes the job.
 */
export function PhoneInstallSheet({ open, name, icon, onOpen, onClose, labels }: {
  open: boolean;
  name: string;
  icon?: React.ReactNode;
  onOpen: () => void;
  onClose: () => void;
  labels: { title: string; sub: string; step1: string; step2a: string; step2b: string; step2c: string; step3a: string; step3b: string; step3c: string; open: string; notNow: string };
}) {
  if (!open) return null;
  return (
    <PhoneSheet testId="pg-install-sheet-layer" className="pg-install-sheet-host" onClose={onClose} label={labels.title} handle={null}>
      <div className="pg-install-sheet" data-testid="pg-install-sheet">
        <div className="pg-install-sheet-h">
          {icon}
          <div>
            <b>{labels.title}</b>
            <small>{labels.sub}</small>
          </div>
        </div>
        <ol className="pg-install-sheet-s">
          <li><span>1</span>{labels.step1}</li>
          <li><span>2</span>{labels.step2a} <em><PgIcon name="share" size={18} />{labels.step2b}</em> {labels.step2c}</li>
          <li><span>3</span>{labels.step3a} <em><PgIcon name="homeAdd" size={18} />{labels.step3b}</em>{labels.step3c}</li>
        </ol>
        <SheetButton className="pg-install-sheet-b" run={onOpen}>{labels.open}</SheetButton>
        <SheetButton className="pg-install-sheet-c" run={onClose}>{labels.notNow}</SheetButton>
        <span className="pg-sr">{name}</span>
      </div>
    </PhoneSheet>
  );
}

/** A body button that slides the sheet out first, then runs `run`. */
export function SheetButton({ className, run, testId, children }: { className: string; run: () => void; testId?: string; children: React.ReactNode }) {
  const dismiss = usePhoneSheetDismiss();
  return <button type="button" className={className} data-testid={testId} onClick={() => dismiss(run)}>{children}</button>;
}
