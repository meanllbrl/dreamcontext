import { PhoneSheet, PhoneSheetClose } from '../../sleepy/super/PhoneSheet';
import { SheetButton } from './PhoneInstallSheet';
import { stepProject } from '../stripOrder';
import { PgIcon } from './icons';

/**
 * The Reorder sheet (telefon-proje-sirala): the chip strip's fallback for anyone who never finds
 * the hold-and-drag. One row per project in the strip's order, each with up and down; every tap is
 * saved at once (the same `onReorder` the drag uses), Done just closes. A line says the hold works
 * too, so the faster way is learnt here.
 */
export function PhoneReorderSheet({ projects, onReorder, onClose, labels }: {
  projects: readonly string[];
  onReorder: (order: string[]) => void;
  onClose: () => void;
  labels: { title: string; hint: string; up: string; down: string; done: string; close: string };
}) {
  const move = (name: string, dir: -1 | 1) => onReorder(stepProject(projects, name, dir));
  return (
    <PhoneSheet testId="pg-reorder-sheet-layer" className="pg-reorder-sheet-host" onClose={onClose} label={labels.title} handle={null}>
      <div className="pg-reorder-sheet" data-testid="pg-reorder-sheet">
        <div className="pg-reorder-sheet-top">
          <div className="pg-reorder-sheet-h">
            <b>{labels.title}</b>
            <small>{labels.hint}</small>
          </div>
          <PhoneSheetClose testId="pg-reorder-close" label={labels.close} onClick={onClose} />
        </div>
        <ol className="pg-reorder-list">
          {projects.map((name, i) => (
            <li key={name} className="pg-reorder-row" data-testid={`pg-reorder-row-${name}`}>
              <span className="pg-reorder-name">{name}</span>
              <button type="button" className="pg-reorder-btn" aria-label={`${labels.up}: ${name}`} disabled={i === 0} onClick={() => move(name, -1)}>
                <PgIcon name="up" size={18} />
              </button>
              <button type="button" className="pg-reorder-btn" aria-label={`${labels.down}: ${name}`} disabled={i === projects.length - 1} onClick={() => move(name, 1)}>
                <PgIcon name="down" size={18} />
              </button>
            </li>
          ))}
        </ol>
        <SheetButton className="pg-install-sheet-b" testId="pg-reorder-done" run={onClose}>{labels.done}</SheetButton>
      </div>
    </PhoneSheet>
  );
}
