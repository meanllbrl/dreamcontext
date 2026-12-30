import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { MarkdownPreview } from '../core/MarkdownPreview';
import { AgentAvatar } from '../agents/AgentAvatar';
import { projectLogoUrl } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { attachedIn, threadsParts } from './threadsBody';
import { ThreadDrawing } from './ThreadDrawing';
import { threadFilePath } from './threadsModel';
import { LongMessage } from './LongMessage';
import { withoutCutTail } from '../../../../src/lib/threads/post-blocks.js';
import { AnswerBody } from '../sleepy/chat/AnswerBody';
import { AnswerFiles } from '../sleepy/chat/AnswerFiles';
import { SentMediaChip } from '../sleepy/chat/SentMediaChip';
import { takeAudioUrl } from '../../lib/voice/liveTake';
import { ProjectFileViewer } from '../agents/BrainFileViewer';
import { AppApiScope } from '../../context/VaultContext';
import type { MentionRow, RowAuthor } from './threadsModel';
import { PhoneMessageMenu, SwipeReplyMark, usePhoneMessageGestures, type MessageAction } from '../sleepy/chat/PhoneMessageActions';

/** What a finger does with a row on the phone's Threads tab (the chat's own gestures): a swipe left
 *  replies, a long press opens `menu` under the lifted row. */
export interface ThreadRowActions { onReply(): void; menu: MessageAction[] }

const NO_ROWS: readonly MentionRow[] = [];
const NO_FILES: readonly string[] = [];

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
 * What a Threads message says and carries, the one piece the feed, the thread panel and the phone's
 * conversation draw: the body made safe HERE and only here (`threadsParts`: a post is data, C1) in the
 * chat's own reading style (`AnswerBody`), its drawings drawn (`ThreadDrawing`), folded on the phone when it is long (`LongMessage`), then its files as the chat draws them (`AnswerFiles`). A
 * picture he put in his message (`[Picture 1: <path>]` as the agent reads it) is one of its files. A
 * file, named in the words or attached, is read from the project the post came from and opens there.
 */
export function ThreadContent({ project, attachedProject = project, body: saved, cut = false, mentions = NO_ROWS, files = NO_FILES, title }: {
  project: string | null;
  /** Where what he put in the message was saved, when it is not `project`. */
  attachedProject?: string | null;
  /** The body as its author wrote it: never pre-escaped by a caller. */
  body: string;
  /** An older version cut it when it was saved: it ends at its last whole word, and a line says the
   *  rest was not kept. */
  cut?: boolean;
  mentions?: readonly MentionRow[];
  /** The post's files, as it names them. */
  files?: readonly string[];
  title?: string;
}) {
  const { t } = useI18n();
  const body = useMemo(() => (cut ? withoutCutTail(saved) : saved), [cut, saved]);
  const { text, paths: put, voices } = useMemo(() => attachedIn(body), [body]);
  const parts = useMemo(() => threadsParts(text, mentions), [text, mentions]);
  const drawing = parts.some((p) => p.kind === 'drawing');
  const paths = useMemo(() => files.map((f) => threadFilePath(f)), [files]);
  const [open, setOpen] = useState<{ project: string | null; path: string; group: readonly string[] } | null>(null);
  // Stable: the body's path chips bind it once.
  const openNamed = useCallback((p: string) => setOpen({ project, path: threadFilePath(p, true), group: [] }), [project]);
  const inner = (
    <>
      {parts.length > 0 && (
        <LongMessage words={text} drawing={drawing}>
          {parts.map((p, i) => (p.kind === 'drawing'
            ? <ThreadDrawing key={i} html={p.html} />
            : <div key={i} data-hold-part={drawing ? '' : undefined}><AnswerBody reading onOpenFile={openNamed}><MarkdownPreview content={p.text} /></AnswerBody></div>))}
        </LongMessage>
      )}
      {cut && <p className="th-cut" data-testid="threads-cut">{t('threads.msg.cut')}</p>}
      <AnswerFiles paths={paths} title={title ?? ''} onOpen={(path, group) => setOpen({ project, path, group })} />
    </>
  );
  const attached = put.length + voices.length > 0 && (
    <>
      {voices.map((ref, i) => <SentMediaChip key={`${ref}:${i}`} media="voice" src={ref === 'words' ? undefined : takeAudioUrl(ref, attachedProject)} />)}
      <AnswerFiles paths={put} title={title ?? ''} onOpen={(path, group) => setOpen({ project: attachedProject, path, group })} />
    </>
  );
  return (
    <>
      {project ? <AppApiScope vault={project}>{inner}</AppApiScope> : inner}
      {attached && (attachedProject ? <AppApiScope vault={attachedProject}>{attached}</AppApiScope> : attached)}
      {open && <ProjectFileViewer project={open.project} path={open.path} group={open.group} onClose={() => setOpen(null)} />}
    </>
  );
}

/**
 * One Threads row (plan threads, W2), Slack's message shape: avatar, **name**, AGENT, from, time;
 * the TITLE as plain text in bold (never markdown, never HTML: a post is data, C1); the body
 * and its files (`ThreadContent`); and the caller's footer (kind · #channel,
 * the replies line). A Priority post carries the warning left border and tint. With no `actions`
 * (the Mac, the tablet) the row has no gesture and no extra markup.
 */
export function ThreadPostMessage({
  author, at, title, body, cut, attachedProject, mentions = NO_ROWS, files, footer, priority = false, unread = false, selected = false, seen, onOpen, testId, itemId, children, actions, sub,
}: {
  author: ThreadRowAuthor;
  /** hh:mm, already formatted. */
  at: string;
  title?: string;
  /** The body as its author wrote it: never pre-escaped by a caller. */
  body: string;
  /** The body was cut when an older version saved it (`FeedPost.cut`). */
  cut?: boolean;
  /** Where his attached things were saved, when it is not the author's project (`FeedPost.attachedIn`). */
  attachedProject?: string;
  /** The thread's mention rows, so `@<token>` draws as its chip. */
  mentions?: readonly MentionRow[];
  files?: readonly string[];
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
  /** Names the row for selected words (Comment): which message they are in. */
  itemId?: string;
  children?: ReactNode;
  /** The phone tab: swipe to reply, long press for the menu. */
  actions?: ThreadRowActions;
  /** A quiet line under the name ("replied to …"). */
  sub?: ReactNode;
}) {
  const { t } = useI18n();
  /** Words were selected when this press began: it only drops the selection. */
  const selectedAtPress = useRef(false);
  const hasSelection = () => !!window.getSelection?.()?.toString().trim();
  const press = usePhoneMessageGestures({ enabled: !!actions, onReply: actions?.onReply, ownFocus: true });
  const who = (
    <div className="th-who">
      <b>{author.name}</b>
      {!author.owner && <span className="th-tag">{t('threads.agentTag')}</span>}
      {author.from && <span className="th-from">{author.from}</span>}
      <span className="th-time">{at}</span>
    </div>
  );
  return (
    <article
      {...press.rowProps}
      className={`th-msg${priority ? ' is-priority' : ''}${unread ? ' is-unread' : ''}${selected ? ' is-sel' : ''}${onOpen ? ' is-openable' : ''}`}
      data-testid={testId}
      data-item-id={itemId}
      onMouseDown={onOpen ? () => { selectedAtPress.current = hasSelection(); } : undefined}
      data-priority={priority ? 'true' : undefined}
      data-unread={unread ? 'true' : undefined}
      data-seen-ref={unread && seen ? seen.ref : undefined}
      data-seen-last={unread && seen ? seen.lastId : undefined}
      onClick={onOpen ? (e) => {
        // A link, a file or a path chip keeps its own press, and so does the viewer it opened (its
        // clicks reach this row through React though it is not inside it).
        const el = e.target as HTMLElement;
        if (!e.currentTarget.contains(el) || el.closest('a, button, [role="button"], img, video, .chat-md-audio-host')) return;
        if (selectedAtPress.current || hasSelection()) { selectedAtPress.current = false; return; }
        onOpen();
      } : undefined}
      onKeyDown={onOpen ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); } : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <ThreadFace author={author} />
      <div className="th-mb">
        {who}
        {sub}
        {title && <div className="th-title" data-testid="threads-post-title">{title}</div>}
        <ThreadContent project={author.project ?? null} attachedProject={attachedProject} body={body} cut={cut} mentions={mentions} files={files} title={title} />
        {footer}
        {children}
      </div>
      {actions && <SwipeReplyMark />}
      {actions && press.open && (
        <PhoneMessageMenu
          anchor={press.row.current}
          side="start"
          excerpt=""
          testId="threads-row-menu"
          actions={actions.menu}
          onClose={() => press.setOpen(false)}
          lift={(
            <div className="threads-window th-lift" data-phone="true" data-lift="true" data-testid="threads-row-lift" inert>
              <div className="th-msg">
                <ThreadFace author={author} />
                <div className="th-mb">
                  {who}
                  {title && <div className="th-title">{title}</div>}
                  <ThreadContent project={author.project ?? null} body={body} cut={cut} mentions={mentions} files={files} title={title} />
                </div>
              </div>
            </div>
          )}
        />
      )}
    </article>
  );
}
