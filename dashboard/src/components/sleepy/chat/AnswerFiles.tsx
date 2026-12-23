import { useMemo } from 'react';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { useVaultId } from '../../../context/VaultContext';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { agentFileKind } from '../../../lib/agentFileKind';
import { cardGlyph } from '../../../lib/cardMention';
import { PictureChip } from './ComposerRefLayer';
import { GLYPH_IMAGE } from './composerRefs';
import { AnswerMedia } from './AnswerBody';
import { hasPreviewPicture, PresentPreview } from './PresentRow';
import './composer.css';

/** How a message's files are drawn: the previews that sit together (one group, in order), what
 *  plays in place, and what is a chip. */
export interface AnswerFileGroups { group: { path: string; kind: string }[]; media: string[]; chips: { path: string; kind: string }[] }

/**
 * Which part of the chat draws each file (pure). The Mac groups the pictures and gives a PDF, a
 * page, a board or a note the chat's chip, as under a Super answer there; the glass phone draws a
 * PDF, a page and a board in the same group as the pictures, as its Super chat does.
 */
export function answerFileGroups(paths: readonly string[], glass: boolean): AnswerFileGroups {
  const out: AnswerFileGroups = { group: [], media: [], chips: [] };
  for (const path of new Set(paths)) {
    const kind = agentFileKind(path);
    if (kind === 'video' || kind === 'audio') out.media.push(path);
    else if (kind === 'image' || (glass && kind !== 'doc')) out.group.push({ path, kind });
    else out.chips.push({ path, kind });
  }
  return out;
}

/**
 * The files that came with a message, drawn by the chat's own parts (owner 2026-12-23): its picture
 * group, its players, its chips, its "can't be read" card. Paths are project-root relative, read
 * from the project in scope. `onOpen` gets the file and the group it sits in, so the viewer can go
 * to the next one.
 */
export function AnswerFiles({ paths, title, onOpen }: {
  paths: readonly string[];
  /** What the group is called to a screen reader. */
  title: string;
  onOpen: (path: string, group: readonly string[]) => void;
}) {
  const { vault } = useVaultId();
  const glass = usePhoneGlass();
  const { group, media, chips } = useMemo(() => answerFileGroups(paths, glass), [paths, glass]);
  if (paths.length === 0) return null;
  const inGroup = group.map((g) => g.path);
  return (
    <div className="answer-files" data-testid="answer-files">
      <PresentPreview cards={group} title={title} vault={vault} onOpen={(i) => onOpen(inGroup[i], inGroup)}
        missing={(path) => <AnswerMedia paths={[path]} />} />
      {media.length > 0 && <AnswerMedia paths={media} onOpenFile={(path) => onOpen(path, [])} />}
      {chips.length > 0 && (
        <div className="super-turn-cards">
          {chips.map((c) => {
            const name = c.path.split('/').pop() ?? c.path;
            const img = hasPreviewPicture(c.kind, c.path) ? agentFileUrl(vault, c.path, { raw: true, thumb: THUMB_SMALL }) : undefined;
            return (
              <span key={c.path} className="super-turn-chip">
                <PictureChip sent lazy img={img} icon={cardGlyph(c.kind === 'doc' ? 'knowledge' : c.kind === 'html' ? 'web' : c.kind)} lead={GLYPH_IMAGE} rest={` ${name}`} state="ready"
                  title={c.path} onOpen={() => onOpen(c.path, [])} testId="answer-file" />
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
