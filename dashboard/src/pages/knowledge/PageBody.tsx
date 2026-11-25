import { useEffect, useRef } from 'react';
import { useTheme } from '../../context/ThemeContext';
import { KnowledgeEditor, type KnowledgeEditorHandle } from './KnowledgeEditor';
import { ConflictBanner, DraftBanner } from './ConflictBanner';
import { useAutosave } from './useAutosave';
import type { SaveStatus } from './autosaveLogic';
import type { LinkTarget } from './editorLogic';

interface Props {
  vault: string | null;
  /** Null while a new page has no file yet: the first body keystroke asks for one (`onFirstText`). */
  slug: string | null;
  file: { rev: string; body: string } | null;
  phone: boolean;
  placeholder: string;
  linkTargets: readonly LinkTarget[];
  onStatus: (s: SaveStatus) => void;
  onFirstText?: (text: string) => void;
  onWikilink: (target: string) => void;
  onOpenLink: (href: string) => void;
  onCreatePage: (name: string) => Promise<string | null>;
}

/**
 * One page's body: the editor, its autosave (C9), the S7 conflict banner and the kept-draft
 * offer. Mounted once per page (a new page keeps its mount when its file is created, so the
 * caret and what was typed meanwhile stay).
 */
export function PageBody(p: Props) {
  const { resolved } = useTheme();
  const editor = useRef<KnowledgeEditorHandle | null>(null);
  const asked = useRef(false);
  const save = useAutosave({
    vault: p.vault,
    slug: p.slug,
    file: p.file,
    onShow: (text) => editor.current?.setText(text),
  });

  const onStatus = p.onStatus;
  useEffect(() => { onStatus(save.status); }, [save.status, onStatus]);

  return (
    <>
      {save.draftOffer && !save.conflict && <DraftBanner draft={save.draftOffer} onTake={save.takeDraft} />}
      {save.conflict && <ConflictBanner conflict={save.conflict} onResolve={save.resolve} />}
      <KnowledgeEditor
        ref={editor}
        initial={p.file?.body ?? ''}
        readOnly={!!save.conflict}
        phone={p.phone}
        theme={resolved === 'dark' ? 'dark' : 'light'}
        placeholder={p.placeholder}
        linkTargets={p.linkTargets}
        onChange={(text) => {
          save.change(text);
          if (!p.slug && !asked.current && text.trim() !== '') { asked.current = true; p.onFirstText?.(text); }
        }}
        onWikilink={p.onWikilink}
        onOpenLink={p.onOpenLink}
        onCreatePage={p.onCreatePage}
      />
    </>
  );
}
