import { createPortal } from 'react-dom';
import { SlideOver } from '../chat/SlideOver';
import { classifyReference } from '../chat/chatEntities';
import { CardFullscreenView } from './CardFullscreenView';
import { openTargetOf, type MediaItem } from './MemberFiles';
import '../chat/overlays.css';

/** Opens one item in the app's existing viewers (C3). A link opens in the browser and draws nothing. */
export default function MediaOpener({ item, onClose }: { item: MediaItem; onClose: () => void }) {
  const target = openTargetOf(item.kind);
  if (target === 'external' || !item.path) return null;
  if (target === 'fullscreen') {
    const kind = item.kind as 'image' | 'html' | 'board' | 'pdf';
    return <CardFullscreenView subject={{ kind, path: item.path, title: item.name }} onClose={onClose} />;
  }
  return createPortal(
    <div className="mf-slide-host" data-testid="member-files-slideover">
      <SlideOver mode="file" path={item.path} reference={classifyReference(item.path)} onClose={onClose} onNavApp={onClose} />
    </div>,
    document.body,
  );
}

