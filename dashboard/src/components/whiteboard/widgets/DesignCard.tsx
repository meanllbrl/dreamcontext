import { useInAppChat } from '../../sleepy/chat/appChatContext';
import { ModelHtmlOff } from '../../sleepy/chat/ModelHtmlOff';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useVault } from '../../../context/VaultContext';
import { fillLibraryCounts, focusMasterOnOpen, libraryDesignKey, libraryTrashId, useDesignUsers, usersCount } from '../../../hooks/useBoardLibraries';
import { useRestoreWhiteboard, useWhiteboardTrash } from '../../../hooks/useWhiteboards';
import { SANDBOX_ALLOW } from '../../../lib/sandboxHtml';
import { HEIGHT_REQUEST_KEY } from '../../sleepy/chat/chatHtmlKit';
import { designLayout, type DesignIssue, type DesignPage } from '../../../lib/whiteboardDesign';
import { BOARD_HTML_SANDBOX, buildDesignSrcdoc, readBoardFrameMessage, readBoardWheelMessage, type BoardWheel } from '../htmlWidgetFrame';
import { designPage, fnv, nextBoardDesign } from '../boardDesign';
import { useBoardDesign } from '../BoardDesignContext';
import { useWbText, useWhiteboardHost } from '../whiteboardHost';
import { WidgetButton, WidgetFrame } from './WidgetFrame';
import type { WidgetProps } from './types';

/**
 * A design card (C6, C7): a theme's specimen, a master drawn in its default state, or an instance
 * resolved against the board's current design. The page reads the board design through context,
 * so a token edit on the theme card redraws every instance on that theme and nothing else (an
 * unaffected card's srcdoc is the same string, so React leaves its frame alone).
 *
 * The frame is laid out at the master's design size and drawn uniformly scaled into the card
 * body (`designLayout`), top-left aligned, so a comment pin maps back with `pinToFrame`. The
 * header is exactly DESIGN_HEAD_H (widgets.css), the UX note is plain text in a footer of
 * DESIGN_FOOT_H. Only a master offers "Edit code" (its `dc.html`; the meta stays as it is). A
 * design card never opens the empty-html editor.
 */
export function DesignCard({ elementId, payload, active, size }: WidgetProps) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const ctx = useBoardDesign();
  const dc = payload as unknown as Record<string, unknown>;
  // Outside a board that provides the design (a lone preview), the card resolves itself.
  const state = useMemo(
    () => ctx ?? nextBoardDesign(null, [{ id: elementId, customData: { dc } }]),
    [ctx, elementId, dc],
  );
  const page = useMemo(() => designPage(state.design, elementId, dc), [state, elementId, dc]);
  const [draft, setDraft] = useState<string | null>(null);
  if (!page) return null;

  const chip = page.role === 'theme'
    ? tx('whiteboard.design.theme', 'Theme')
    : page.role === 'master' ? tx('whiteboard.design.master', 'Master') : tx('whiteboard.design.instance', 'Instance');
  const editing = active && draft !== null && page.role === 'master';
  const save = () => {
    if (draft === null) return;
    const next = draft;
    host.commitWidget(elementId, (cur) => ({ ...cur, html: next }));
    setDraft(null);
  };
  const problems = page.problems.length > 0 ? (
    <span className="wb-design-problems" title={page.problems.map((p) => p.message).join('\n')}>
      {tx('whiteboard.design.problems', '{n} problems').replace('{n}', String(page.problems.length))}
    </span>
  ) : null;
  const masterName = page.role === 'master' ? (dc.master as { name?: string } | undefined)?.name ?? null : null;
  // A library instance: the header names its library and opens it at the master (L8).
  const lib = page.lib;
  const title = lib && page.label.startsWith(`${lib.slug}/`) ? page.label.slice(lib.slug.length + 1) : page.label;
  const issue = page.issue && page.issue.code !== 'unknown-master' ? page.issue : null;

  return (
    <WidgetFrame
      kind="html"
      variant="design"
      label={chip}
      title={title}
      titlePrefix={lib ? <LibraryLink slug={lib.slug} name={lib.name} master={lib.master} /> : null}
      active={active}
      size={size}
      meta={<>{masterName && <MasterUsersChip master={masterName} />}{problems}</>}
      actions={page.role === 'master' && !editing && (
        <WidgetButton onClick={() => setDraft(payload.html ?? '')}>{tx('whiteboard.html.editCode', 'Edit code')}</WidgetButton>
      )}
    >
      {editing ? (
        <div className="wb-editor wb-html-body">
          {masterName && <ReachLine master={masterName} />}
          <textarea
            className="wb-textarea"
            value={draft ?? ''}
            autoFocus
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="wb-editor-actions">
            <WidgetButton onClick={() => setDraft(null)}>{tx('whiteboard.widget.cancel', 'Cancel')}</WidgetButton>
            <WidgetButton onClick={save}>{tx('whiteboard.widget.save', 'Save')}</WidgetButton>
          </div>
        </div>
      ) : (
        <div className="wb-design-col">
          {issue ? (issue.code === 'library-loading' ? <div className="wb-design-fit wb-design-loading" aria-busy="true" /> : <LibraryIssueBox issue={issue} />) : <DesignFrame elementId={elementId} page={page} />}
          {page.ux && <div className="wb-design-ux">{page.ux}</div>}
        </div>
      )}
    </WidgetFrame>
  );
}

/** "UI Kit ›" in an instance header: opens the library board at that master. */
function LibraryLink({ slug, name, master }: { slug: string; name: string; master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const { vault } = useVault();
  const open = host.openBoard ? () => { focusMasterOnOpen(vault, slug, master); host.openBoard?.(slug); } : undefined;
  if (!open) return <span className="wb-design-lib">{name} ›</span>;
  return (
    <button
      type="button"
      className="wb-design-lib"
      data-testid="wb-design-lib-link"
      title={tx('whiteboard.design.lib.open', 'Open {lib} at {master}').replace('{lib}', name).replace('{master}', master)}
      onClick={(e) => { e.stopPropagation(); open(); }}
    >
      {name} ›
    </button>
  );
}

/** A library master's reach on its own board: "2 panoda · 9 kopya", the boards listed on click. */
function MasterUsersChip({ master }: { master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const users = useDesignUsers(host.boardSlug);
  const rows = users.data?.masters?.[master];
  const [open, setOpen] = useState<DOMRect | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && (e.target as Node | null) && document.querySelector('.wb-design-users-pop')?.contains(e.target as Node)) return;
      setOpen(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => { window.removeEventListener('pointerdown', close, true); window.removeEventListener('keydown', close, true); };
  }, [open]);
  const { boards, cards } = usersCount(rows);
  if (!boards) return null;
  const text = fillLibraryCounts(tx('whiteboard.design.lib.reach', 'on {boardsN} · {cardsN}'), (k) => tx(k, k), boards, cards);
  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className="wb-design-users"
        data-testid="wb-design-users-chip"
        aria-expanded={!!open}
        onClick={(e) => { e.stopPropagation(); setOpen((cur) => (cur ? null : chipRef.current?.getBoundingClientRect() ?? null)); }}
      >
        {text}
      </button>
      {open && createPortal(
        <div className="wb-design-users-pop" role="menu" data-testid="wb-design-users-pop" style={{ top: open.bottom + 6, left: Math.max(8, open.right - 300) }}>
          <div className="wb-design-users-pop__title">{tx('whiteboard.design.lib.usersOf', 'Boards using {master}').replace('{master}', master)}</div>
          {rows!.map((r) => (
            <button
              key={r.slug}
              type="button"
              role="menuitem"
              className="wb-design-users-pop__row"
              disabled={!host.openBoard}
              onClick={() => { setOpen(null); host.openBoard?.(r.slug); }}
            >
              <span className="wb-design-users-pop__name">{r.name}</span>
              <span className="wb-design-users-pop__n">{fillLibraryCounts('{cardsN}', (k) => tx(k, k), 0, r.cards)} ↗</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Above "Edit code" of a used library master: what saving changes, before Save. */
function ReachLine({ master }: { master: string }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const rows = useDesignUsers(host.boardSlug).data?.masters?.[master];
  const { boards, cards } = usersCount(rows);
  if (!boards) return null;
  const list = rows!.map((r) => `${r.name} (${r.cards})`).join(', ');
  return (
    <div className="wb-design-reach" data-testid="wb-design-reach">
      {fillLibraryCounts(tx('whiteboard.design.lib.reachSave', 'Saving changes {cardsN} on {boardsN}: {list}.'), (k) => tx(k, k), boards, cards).replace('{list}', list)}
    </div>
  );
}

/** Why a library instance is not drawn, with its way back (L8): open the library, or restore it. */
function LibraryIssueBox({ issue }: { issue: DesignIssue }) {
  const tx = useWbText();
  const host = useWhiteboardHost();
  const qc = useQueryClient();
  const { vault } = useVault();
  const restore = useRestoreWhiteboard();
  const trash = useWhiteboardTrash();
  const lib = issue.lib ?? '';
  const trashId = libraryTrashId(qc, vault, lib);
  const trashed = trashId ? trash.data?.find((e) => e.id === trashId) : undefined;
  const name = trashed?.name ?? lib;
  const open = host.openBoard ? () => host.openBoard?.(lib) : undefined;
  let text: string;
  let action: ReactNode = null;
  if (issue.code === 'library-trashed') {
    text = tx('whiteboard.design.lib.trashed', 'The "{lib}" board is in the trash; this copy is waiting for it.');
    if (trashId) {
      action = (
        <button type="button" className="wb-design-issue__act" disabled={restore.isPending} onClick={(e) => {
          e.stopPropagation();
          restore.mutate(trashId, { onSuccess: () => { void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, lib), exact: true }); } });
        }}>
          {tx('whiteboard.design.lib.restore', 'Restore')}
        </button>
      );
    }
  } else if (issue.code === 'library-master-missing') {
    text = tx('whiteboard.design.lib.masterMissing', 'The "{lib}" board has no master named "{master}" (deleted or renamed).');
  } else if (issue.code === 'library-unreachable') {
    text = tx('whiteboard.design.lib.unreachable', 'The "{lib}" board could not be loaded.');
    action = (
      <button type="button" className="wb-design-issue__act" onClick={(e) => {
        e.stopPropagation();
        void qc.invalidateQueries({ queryKey: libraryDesignKey(vault, lib), exact: true });
      }}>
        {tx('whiteboard.design.lib.retry', 'Try again')}
      </button>
    );
  } else if (issue.code === 'library-corrupt') {
    text = tx('whiteboard.design.lib.corrupt', 'The "{lib}" board does not open (its file does not parse).');
  } else {
    text = tx('whiteboard.design.lib.missing', 'There is no library board "{lib}".');
  }
  if (!action && open && issue.code !== 'library-missing') {
    action = (
      <button type="button" className="wb-design-issue__act" onClick={(e) => { e.stopPropagation(); open(); }}>
        {tx('whiteboard.design.lib.openLib', 'Open {lib}').replace('{lib}', name)}
      </button>
    );
  }
  const moved = restore.data && restore.data.slug !== lib ? restore.data.slug : null;
  return (
    <div className="wb-design-fit wb-design-issue-wrap">
      <div className="wb-design-issue" role="status" data-testid="wb-design-issue" data-code={issue.code}>
        {text.replace('{lib}', name).replace('{master}', issue.master)}{action && <> {action}</>}
        {moved && <div className="wb-design-issue__note">{tx('whiteboard.design.lib.restoredAs', 'Restored as "{slug}"; this copy still names "{lib}".').replace('{slug}', moved).replace('{lib}', lib)}</div>}
        {restore.isError && <div className="wb-design-issue__note">{tx('whiteboard.design.lib.restoreFailed', 'Could not restore it.')}</div>}
      </div>
    </div>
  );
}

/** An app chat draws no supplied HTML: the notice stands where the frame would have been. */
function DesignFrame(props: { elementId: string; page: DesignPage }) {
  return useInAppChat() ? <ModelHtmlOff compact /> : <DesignFrameBox {...props} />;
}

function DesignFrameBox({ elementId, page }: { elementId: string; page: DesignPage }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const srcDoc = useMemo(() => buildDesignSrcdoc(page), [page]);
  const key = useMemo(() => fnv(srcDoc), [srcDoc]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setBox((prev) => (prev && Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1 ? prev : { w: width, h: height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lay = box ? designLayout(page.size, box) : null;
  return (
    <div ref={boxRef} className="wb-design-fit">
      {lay && (
        // Keyed by the document: a changed page is a new frame with a fresh load count.
        <DesignIframe key={key} elementId={elementId} title={page.label} srcDoc={srcDoc} scheme={page.scheme} lay={lay} />
      )}
    </div>
  );
}

function DesignIframe({ elementId, title, srcDoc, scheme, lay }: {
  elementId: string;
  title: string;
  srcDoc: string;
  scheme: 'light' | 'dark';
  lay: { w: number; h: number; scale: number };
}) {
  const tx = useWbText();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  const overRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [torn, setTorn] = useState(false);
  const { wheelBoard } = useWhiteboardHost();
  const wheelBoardRef = useRef(wheelBoard);
  wheelBoardRef.current = wheelBoard;

  // Before the frame's parser can post: the first height report marks the card drawn (print waits on it).
  useLayoutEffect(() => {
    function onMessage(event: MessageEvent) {
      const win = frameRef.current?.contentWindow ?? null;
      const wheel = readBoardWheelMessage(event, win, overRef.current);
      if (wheel && frameRef.current) { wheelBoardRef.current?.(wheel, anchorOf(frameRef.current, wheel)); return; }
      if (readBoardFrameMessage(event, win) !== null) setReady(true);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const onLoad = useCallback(() => {
    loads.current += 1;
    if (loads.current >= 2) { setTorn(true); return; }
    frameRef.current?.contentWindow?.postMessage({ [HEIGHT_REQUEST_KEY]: true }, '*');
  }, []);

  if (torn) {
    return (
      <div className="wb-widget-notice wb-widget-notice--error" role="alert">
        {tx('whiteboard.html.navigated', 'This block tried to open a web page')}
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      className="wb-html-frame wb-design-frame"
      name={elementId}
      title={title}
      sandbox={BOARD_HTML_SANDBOX}
      allow={SANDBOX_ALLOW}
      srcDoc={srcDoc}
      onLoad={onLoad}
      onPointerEnter={() => { overRef.current = true; }}
      onPointerLeave={() => { overRef.current = false; }}
      data-dc-design=""
      data-dc-ready={ready ? '' : undefined}
      data-scale={lay.scale.toFixed(3)}
      style={{
        width: lay.w,
        height: lay.h,
        transform: `scale(${lay.scale})`,
        colorScheme: scheme,
      }}
    />
  );
}

function anchorOf(frame: HTMLIFrameElement, wheel: BoardWheel): { clientX: number; clientY: number } {
  const r = frame.getBoundingClientRect();
  if (!wheel.at || !(frame.clientWidth > 0) || !(frame.clientHeight > 0)) {
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }
  const x = Math.min(frame.clientWidth, Math.max(0, wheel.at.x));
  const y = Math.min(frame.clientHeight, Math.max(0, wheel.at.y));
  return { clientX: r.left + (x * r.width) / frame.clientWidth, clientY: r.top + (y * r.height) / frame.clientHeight };
}
