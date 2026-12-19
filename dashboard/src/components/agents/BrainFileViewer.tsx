import { useState } from 'react';
import { createPortal } from 'react-dom';
import { agentFileKind } from './AgentMessage';
import { SlideOver } from '../sleepy/chat/SlideOver';
import { Lightbox } from '../sleepy/chat/Lightbox';
import { PdfViewer } from '../sleepy/chat/PdfViewer';
import { BoardFullscreen } from '../sleepy/chat/BoardEmbed';
import { classifyReference } from '../sleepy/chat/chatEntities';
import { agentFileUrl, graphContentUrl } from '../../api/client';
import { AppApiScope, useVaultId } from '../../context/VaultContext';
import { useAgentCapabilities } from '../../hooks/useAgentCapabilities';
import { usePhoneGlass } from '../../hooks/usePhoneLayout';
import { PhonePresent } from '../phone/PhonePresent';
import { phoneCardOf, ViewerLayer } from '../phone/PhoneSuperDoors';
import '../sleepy/chat/overlays.css';

/**
 * A brain file opened in the app, routed by type exactly as Chat routes a file it opens: a board
 * fullscreen, an image or SVG in the lightbox, a PDF in the viewer, anything else in the
 * slide-over. `path` is brain-relative. The AI Team stage and the task drawer's Deliveries share it.
 */
export function BrainFileViewer({ path, onClose, onOpenPath }: {
  path: string;
  onClose: () => void;
  /** Another brain file the slide-over links to (brain-relative). */
  onOpenPath: (path: string) => void;
}) {
  const { vault } = useVaultId();
  const desktop = useAgentCapabilities().data?.desktop === true;
  const projectPath = `_dream_context/${path}`;
  const label = path.split('/').pop();
  const kind = agentFileKind(path);
  if (kind === 'board') return <BoardFullscreen path={projectPath} onClose={onClose} />;
  if (path.toLowerCase().endsWith('.svg') && desktop) {
    return <Lightbox src={agentFileUrl(vault, projectPath, { raw: true })} caption={label} path={projectPath} onClose={onClose} />;
  }
  if (kind === 'image') return <Lightbox src={graphContentUrl(vault, path, { raw: true })} caption={label} path={projectPath} onClose={onClose} />;
  if (kind === 'pdf') return <PdfViewer path={projectPath} src={graphContentUrl(vault, path, { raw: true })} label={label} onClose={onClose} />;
  return (
    <SlideOver
      mode="file"
      path={projectPath}
      reference={classifyReference(projectPath)}
      onClose={onClose}
      onNavApp={onClose}
      onOpenPath={(p) => onOpenPath(p.replace(/^_dream_context\//, ''))}
    />
  );
}

/**
 * A file of ANY of the owner's projects, opened in the viewers above: a Threads post (or a reply)
 * from another project names its files relative to THAT project, so every read inside (the PDF
 * probe, the lightbox, the slide-over, a board) goes to that project through `AppApiScope`.
 * `path` is project-root relative, as a chat chip writes it: under `_dream_context/` it is routed
 * by type like any brain file; anything else opens in the slide-over, which reads it through the
 * chat's file route. Containment stays the server's (lexical + realpath inside that project).
 */
export function ProjectFileViewer({ project, path, onClose }: {
  /** The project the file belongs to; null: this window's own. */
  project: string | null;
  path: string;
  onClose: () => void;
}) {
  const [at, setAt] = useState(path);
  const glass = usePhoneGlass();
  // The phone opens a picture, a PDF, a clip or a note in ITS full-screen viewer, the one its chat
  // uses (pages a PDF as pictures: a phone frames no PDF), read from the post's project.
  const card = glass ? phoneCardOf('web', at, undefined) : null;
  if (card && card.kind !== 'html' && typeof document !== 'undefined') {
    const p = { id: `file:${at}`, title: card.title, cards: [card], at: 0 };
    const sheet = (
      <ViewerLayer onClose={onClose}>
        <PhonePresent p={p} vault={project} session="" slide={card.path} pair={false}
          onSlide={() => {}} onPair={() => {}} onClose={onClose} />
      </ViewerLayer>
    );
    return createPortal(project ? <AppApiScope vault={project}>{sheet}</AppApiScope> : sheet, document.body);
  }
  const brainRel = at.startsWith('_dream_context/') ? at.slice('_dream_context/'.length) : null;
  const inner = brainRel !== null
    ? <BrainFileViewer path={brainRel} onClose={onClose} onOpenPath={(p) => setAt(`_dream_context/${p}`)} />
    : (
      <SlideOver
        mode="file"
        path={at}
        reference={classifyReference(at)}
        onClose={onClose}
        onNavApp={onClose}
        onOpenPath={setAt}
      />
    );
  return project ? <AppApiScope vault={project}>{inner}</AppApiScope> : inner;
}
