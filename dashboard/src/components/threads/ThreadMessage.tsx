import { useMemo, useRef, useState, type ReactNode } from 'react';
import { MarkdownPreview } from '../core/MarkdownPreview';
import { AgentAvatar } from '../agents/AgentAvatar';
import { projectLogoUrl } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { threadsBody } from './threadsBody';
import { threadFilePath } from './threadsModel';
import { useClickablePaths } from '../sleepy/chat/chatEntities';
import { ProjectFileViewer } from '../agents/BrainFileViewer';
import '../sleepy/chat/cards.css';
import type { MentionRow, RowAuthor } from './threadsModel';

const NO_ROWS: readonly MentionRow[] = [];

/** The author of a Threads row: a face, a name, the AGENT tag and where it is from (`gem`: the
 *  Super; `owner`: his own words, no AGENT tag; `from`: "Harbor", "dreamcontext team"). */
export type ThreadRowAuthor = RowAuthor;

const Gem = ({ size = 14 }: { size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true"><path d="M8 14.5 1.8 6.6 4.2 2.5h7.6l2.4 4.1z" fill="currentColor" /></svg>
);

/**
 * A Threads face, the one the rest of the app already draws for that author: a member or a run's
 * agent wears its Team face (`AgentAvatar`: its photo, else its figure); the Super wears its
 * project's logo with the gem as a badge, else the gem; the owner and anyone with no face, their
 * initials on a stable tint.
 */
export function ThreadFace({ author, size = 36 }: { author: ThreadRowAuthor; size?: number }) {
  const [logoFailed, setLogoFailed] = useState<string | null>(null);
  const xs = size <= 24;
  if (!author.gem && !author.owner && (author.photo || author.face)) {
    const slug = author.photo?.slug ?? '';
    return (
      <span className={`th-av th-av--face${xs ? ' th-av--xs' : ''}`} aria-hidden="true">
        <AgentAvatar of="agent" slug={slug || author.name} title={author.name} hasPhoto={!!author.photo}
          version={author.photo?.stamp} face={author.face ?? null} vault={author.project ?? null} size={size} />
      </span>
    );
  }
  const logo = author.gem && author.logo !== undefined && author.project ? projectLogoUrl(author.project, author.logo) : null;
  if (logo && logoFailed !== logo) {
    return (
      <span className={`th-av th-av--logo${xs ? ' th-av--xs' : ''}`} aria-hidden="true" data-testid="threads-face-logo">
        <img src={logo} alt="" onError={() => setLogoFailed(logo)} />
        {!xs && <span className="th-av-badge"><Gem size={10} /></span>}
      </span>
    );
  }
  return (
    <span className={`th-av${xs ? ' th-av--xs' : ''}${author.gem ? ' th-av--gem' : author.owner ? ' th-av--owner' : ` th-tint-${author.tint}`}`} aria-hidden="true">
      {author.gem ? <Gem /> : author.initials}
    </span>
  );
}

/**
 * One Threads row (plan threads, W2), Slack's message shape: avatar, **name**, AGENT, from, time;
 * the TITLE as plain text in bold (never markdown, never HTML: a post is data, C1); the body as
 * written, made safe HERE and only here (`threadsBody`: raw HTML as text, known mentions as
 * chips) before `MarkdownPreview` draws it; file cards; and the caller's footer (kind · #channel,
 * the replies line). A Priority post carries the warning left border and tint.
 */
export function ThreadPostMessage({
  author, at, title, body, mentions = NO_ROWS, files, footer, priority = false, unread = false, selected = false, seen, onOpen, testId, children,
}: {
  author: ThreadRowAuthor;
  /** hh:mm, already formatted. */
  at: string;
  title?: string;
  /** The body as its author wrote it: never pre-escaped by a caller. */
  body: string;
  /** The thread's mention rows, so `@<token>` draws as its chip. */
  mentions?: readonly MentionRow[];
  files?: { path: string; name: string; type: string }[];
  footer?: ReactNode;
  priority?: boolean;
  unread?: boolean;
  selected?: boolean;
  /** An unread feed row: its post ref and the newest entry shown, so the feed can count it
   *  read once it stays on screen (`useSeenPosts`). */
  seen?: { ref: string; lastId: string };
  /** The row opens its thread (the feed); absent in the thread panel. */
  onOpen?: () => void;
  testId?: string;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const shown = useMemo(() => threadsBody(body, mentions), [body, mentions]);
  // A file this row names opens HERE, in the chat's own viewers, read from the project the post
  // came from (a post of another project names its files relative to that one).
  const [openFile, setOpenFile] = useState<string | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  // A backticked path in the body becomes the chat's file chip (`setOpenFile` is stable, which
  // the hook's once-per-node listener relies on).
  useClickablePaths(textRef, (p) => setOpenFile(threadFilePath(p, true)));
  return (
    <>
    <article
      className={`th-msg${priority ? ' is-priority' : ''}${unread ? ' is-unread' : ''}${selected ? ' is-sel' : ''}${onOpen ? ' is-openable' : ''}`}
      data-testid={testId}
      data-priority={priority ? 'true' : undefined}
      data-unread={unread ? 'true' : undefined}
      data-seen-ref={unread && seen ? seen.ref : undefined}
      data-seen-last={unread && seen ? seen.lastId : undefined}
      onClick={onOpen ? (e) => {
        // A link, a file card or a path chip inside the body keeps its own press.
        if ((e.target as HTMLElement).closest('a, button, [role="button"]')) return;
        onOpen();
      } : undefined}
      onKeyDown={onOpen ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); } : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <ThreadFace author={author} />
      <div className="th-mb">
        <div className="th-who">
          <b>{author.name}</b>
          {!author.owner && <span className="th-tag">{t('threads.agentTag')}</span>}
          {author.from && <span className="th-from">{author.from}</span>}
          <span className="th-time">{at}</span>
        </div>
        {title && <div className="th-title" data-testid="threads-post-title">{title}</div>}
        {shown && (
          <div className="th-text agent-msg-md" ref={textRef}>
            <MarkdownPreview content={shown} />
          </div>
        )}
        {files && files.length > 0 && (
          <div className="th-files">
            {files.map((f) => (
              <button key={f.path} type="button" className="th-file" title={f.path} data-testid="threads-file"
                onClick={() => setOpenFile(threadFilePath(f.path))}>
                <span className="th-file-ic" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></svg>
                </span>
                <span className="th-file-txt">
                  <span className="th-fn">{f.name}</span>
                  <span className="th-ft">{f.type}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {footer}
        {children}
      </div>
    </article>
    {openFile && <ProjectFileViewer project={author.project ?? null} path={openFile} onClose={() => setOpenFile(null)} />}
    </>
  );
}
