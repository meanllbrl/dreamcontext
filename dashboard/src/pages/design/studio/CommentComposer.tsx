/**
 * Studio's one comment field: the Chat's own `<Composer>` in a compact form (the way the board's
 * BoardSuperField reuses it), for a new comment beside the clicked part, a reply in a thread and a
 * comment on a whole screen. Enter posts, Shift+Enter is a new line, pictures are pasted, dropped or
 * attached as the composer's own chips. Mode, model and usage are left out; a spoken take is written
 * into the box (`dictate`), never sent by itself.
 *
 * Nothing leaves the box until the server took it: a failed post keeps the words and the pictures.
 */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useVault } from '../../../context/VaultContext';
import { useI18n } from '../../../context/I18nContext';
import { Composer } from '../../../components/sleepy/chat/Composer';
import type { ComposerHost, ComposerHostModel } from '../../../components/sleepy/chat/composerHost';
import { dropScratch, readScratch, stageDroppedFiles, type Attachment } from '../../../components/sleepy/chat/composerScratch';
import { persistDraft } from '../../../components/sleepy/chat/composerDrafts';
import { parseRefTokens, refTokenId, stripTokens } from '../../../components/sleepy/chat/composerRefs';
import { FALLBACK_MODEL_CONFIG } from '../../../lib/agentComposer';
import { uploadAgentFile } from '../../../lib/agentDrop';
import { boxEmpty, commentBox, escAction, putSending, readSending, useSending } from './commentDrafts';
import { useEscCancel } from './useEscCancel';
import '../../../components/sleepy/chat/composer.css';
import '../../../components/sleepy/chat/cards.css';
import '../../../components/whiteboard/BoardSuperField.css';

export interface CommentPost { text: string; pictures: string[] }

/** What the box posts: his words without the chips, and the pictures' paths in the order they stand
 *  in the text. Null when it holds something a comment cannot carry (a PDF, a video). */
export function postOf(draft: string, staged: readonly Attachment[]): CommentPost | null {
  if (staged.some((a) => a.kind !== 'image')) return null;
  const order = parseRefTokens(draft).map((t) => t.id);
  const at = (a: Attachment) => { const i = order.indexOf(refTokenId(a)); return i < 0 ? order.length : i; };
  const pictures = [...staged].sort((a, b) => at(a) - at(b)).flatMap((a) => (a.path ? [a.path] : []));
  return { text: stripTokens(draft).replace(/[ \t]+\n/g, '\n').trim(), pictures };
}

interface Props {
  /** The box's id (`commentConv`): its words and pictures live under it. */
  conv: string;
  /** Posts it; a throw keeps everything in the box and says so. */
  onPost: (post: CommentPost) => Promise<void>;
  onClose: () => void;
  placeholder: string;
  /** A small fact before the buttons (a video's second). */
  lead?: ReactNode;
  /** A new value takes the cursor back into the field (another part was clicked). */
  focusKey?: string;
  /** A ✕ that drops what is written and closes (a thread has its own). */
  discard?: boolean;
  testId?: string;
}

/** One drawn composer per box: a wait begun in one box never delivers another. */
export function CommentComposer(props: Props) {
  return <Box key={props.conv} {...props} />;
}

function Box({ conv, onPost, onClose, placeholder, lead, focusKey = '', discard = false, testId = 'std-composer' }: Props) {
  const { t } = useI18n();
  const { vault } = useVault();
  const busy = useSending(conv);
  const [error, setError] = useState<{ line: string; detail?: string } | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const wrap = useRef<HTMLDivElement>(null);
  // Read from the page: the composer registers its own focus target only after the paint.
  const field = () => wrap.current?.querySelector('textarea') ?? null;

  const empty = () => {
    const box = commentBox(conv);
    box.draft = '';
    box.epoch += 1;
    dropScratch(conv);
    persistDraft(vault, conv, { text: '', attachments: [], quote: null });
    rerender();
  };
  const deliver = async () => {
    const held = readSending(conv);
    if (held?.out) return;
    const post = postOf(commentBox(conv).draft, readScratch(conv).attachments);
    if (!post) { setError({ line: t('studio.picturesOnly') }); return; }
    if (!post.text && post.pictures.length === 0) return;
    const send = held?.post ?? onPost;
    putSending(conv, { post: send, out: true });
    setError(null);
    try {
      await send(post);
      empty();
    } catch (e) {
      setError({ line: t('studio.notSent'), detail: (e as Error).message });
    } finally {
      putSending(conv, null);
    }
  };
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  const host = useMemo<ComposerHost>(() => ({
    claudeId: '',
    scratchId: conv,
    getModel: (): ComposerHostModel => ({ draft: commentBox(conv).draft, draftEpoch: commentBox(conv).epoch, history: [], items: [], context: null }),
    syncDraft: (text) => { commentBox(conv).draft = text; },
    setFocusTarget: () => undefined,
    // Refused on purpose: the composer clears nothing, `deliver` empties the box once it is saved.
    send: () => { void deliverRef.current(); return false; },
    steer: () => false,
    enqueue: () => { void deliverRef.current(); },
    interrupt: () => undefined,
  }), [conv]);

  // In the click's own tick, so a phone raises its keyboard for it.
  useLayoutEffect(() => { field()?.focus({ preventScroll: true }); }, [conv, focusKey]);
  // A post that failed gives the cursor back.
  useEffect(() => { if (error) field()?.focus({ preventScroll: true }); }, [error]);
  useEscCancel(true, () => {
    if (escAction(boxEmpty(vault, conv)) === 'close') { onClose(); return true; }
    if (document.activeElement !== field()) return false;
    field()?.blur();
    return true;
  });

  const onDrop = (e: DragEvent) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    e.stopPropagation();
    if (!files.length) return;
    e.preventDefault();
    stageDroppedFiles(conv, files, (f) => uploadAgentFile(vault, f, f.name || 'Picture'));
  };

  return (
    <div ref={wrap} className="std-cmt bsf-box" data-testid={testId} data-busy={busy ? '' : undefined} data-error={error ? '' : undefined} inert={busy}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }} onDrop={onDrop}>
      <Composer
        key={conv}
        session={host}
        model=""
        effort=""
        modelConfig={FALLBACK_MODEL_CONFIG}
        onModelChange={() => {}}
        onEffortChange={() => {}}
        showModel={false}
        busy={false}
        connected
        leadSlot={lead ?? <></>}
        quietRefs
        dictate
        onHold={(held) => {
          const now = readSending(conv);
          if (held && !now) putSending(conv, { post: onPost, out: false });
          else if (!held && now && !now.out) putSending(conv, null);
        }}
        idlePlaceholder={placeholder}
        quote={null}
        onClearQuote={() => {}}
        mentions={[]}
        onSignIn={() => {}}
      />
      {discard && <button type="button" className="std-cmt-x" onClick={() => { empty(); onClose(); }} aria-label={t('studio.discard')} title={t('studio.discard')} data-testid="std-composer-discard">✕</button>}
      {error && <p className="dsn-draft-error" role="alert" title={error.detail}>{error.line}</p>}
    </div>
  );
}
