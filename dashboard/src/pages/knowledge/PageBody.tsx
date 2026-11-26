import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '../../context/ThemeContext';
import { useI18n } from '../../context/I18nContext';
import { KnowledgeEditor, type KnowledgeEditorHandle } from './KnowledgeEditor';
import { ConflictBanner, DraftBanner } from './ConflictBanner';
import { useAutosave } from './useAutosave';
import type { SaveStatus } from './autosaveLogic';
import type { LinkTarget } from './editorLogic';

interface Props {
  vault: string | null;
  /** Null while a new page has no file yet: every body change goes to `onNewText` (kept, and it makes the file). */
  slug: string | null;
  file: { rev: string; body: string } | null;
  phone: boolean;
  placeholder: string;
  linkTargets: readonly LinkTarget[];
  /** Where the S7 and kept-draft banners go: above the page title (the approved frame). */
  bannerSlot?: HTMLElement | null;
  onStatus: (s: SaveStatus) => void;
  onNewText?: (text: string) => void;
  onWikilink: (target: string) => void;
  onOpenLink: (href: string) => void;
  onCreatePage: (name: string) => Promise<string | null>;
}

/**
 * One page's body: the editor, its autosave (C9), the S7 conflict (banner above the title, the
 * clash drawn in the body) and the kept-draft offer. Mounted once per page (a new page keeps its
 * mount when its file is created, so the caret and what was typed meanwhile stay).
 */
export function PageBody(p: Props) {
  const { resolved } = useTheme();
  const { t } = useI18n();
  const editor = useRef<KnowledgeEditorHandle | null>(null);
  const save = useAutosave({
    vault: p.vault,
    slug: p.slug,
    file: p.file,
    onShow: (text) => editor.current?.setText(text),
  });

  const onStatus = p.onStatus;
  useEffect(() => { onStatus(save.status); }, [save.status, onStatus]);

  const banner = save.conflict ? <ConflictBanner onResolve={save.resolve} />
    : save.draftOffer ? <DraftBanner draft={save.draftOffer} onTake={save.takeDraft} />
      : null;

  return (
    <>
      {banner && (p.bannerSlot ? createPortal(banner, p.bannerSlot) : banner)}
      <KnowledgeEditor
        ref={editor}
        initial={p.file?.body ?? ''}
        readOnly={!!save.conflict}
        clash={save.conflict}
        phone={p.phone}
        theme={resolved === 'dark' ? 'dark' : 'light'}
        placeholder={p.placeholder}
        linkTargets={p.linkTargets}
        onChange={(text) => {
          save.change(text);
          if (!p.slug) p.onNewText?.(text);
        }}
        onWikilink={p.onWikilink}
        onOpenLink={p.onOpenLink}
        onCreatePage={p.onCreatePage}
      />
      {save.conflict && <p className="kn-banner-note" data-testid="knowledge-conflict-note">{t('knowledge.conflict.note')}</p>}
    </>
  );
}
