import { useMemo } from 'react';
import { agentFileUrl, THUMB_SMALL } from '../../../api/client';
import { useVaultId } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { agentFileKind } from '../../../lib/agentFileKind';
import { cardGlyph } from '../../../lib/cardMention';
import { PgIcon } from '../../phone/glass/icons';
import { PictureChip } from './ComposerRefLayer';
import { GLYPH_IMAGE } from './composerRefs';
import { AnswerMedia } from './AnswerBody';
import { hasPreviewPicture, PresentPreview } from './PresentRow';
import './composer.css';

/** How a message's files are drawn: the previews that sit together (one group, in order), what
 *  plays in place, the pages the phone names in a row, and what is a chip. */
export interface AnswerFileGroups { group: { path: string; kind: string }[]; media: string[]; pages: string[]; chips: { path: string; kind: string }[] }

/**
 * Which part of the chat draws each file (pure). The Mac groups the pictures and gives a PDF, a
 * page, a board or a note the chat's chip, as under a Super answer there; the glass phone draws a
 * PDF and a board in the same group as the pictures, and a page as a row that names it (owner
 * 2026-12-24: its preview was a large empty box).
 */
export function answerFileGroups(paths: readonly string[], glass: boolean): AnswerFileGroups {
  const out: AnswerFileGroups = { group: [], media: [], pages: [], chips: [] };
  for (const path of new Set(paths)) {
    const kind = agentFileKind(path);
    if (kind === 'video' || kind === 'audio') out.media.push(path);
    else if (glass && kind === 'html') out.pages.push(path);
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
  const { t } = useI18n();
  const { vault } = useVaultId();
  const glass = usePhoneGlass();
  const { group, media, pages, chips } = useMemo(() => answerFileGroups(paths, glass), [paths, glass]);
  if (paths.length === 0) return null;
  const inGroup = group.map((g) => g.path);
  return (
    <div className="answer-files" data-testid="answer-files">
      <PresentPreview cards={group} title={title} vault={vault} onOpen={(i) => onOpen(inGroup[i], inGroup)}
        missing={(path) => <AnswerMedia paths={[path]} />} />
      {media.length > 0 && <AnswerMedia paths={media} onOpenFile={(path) => onOpen(path, [])} />}
      {pages.map((path) => (
        <button key={path} type="button" className="answer-file-page" title={path} onClick={() => onOpen(path, [])} data-testid="answer-file-page">
          <span className="answer-file-page-i"><PgIcon name="doc" size={18} /></span>
          <span className="answer-file-page-t"><b>{path.split('/').pop()}</b><small>{t('chat.files.report')}</small></span>
        </button>
      ))}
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
