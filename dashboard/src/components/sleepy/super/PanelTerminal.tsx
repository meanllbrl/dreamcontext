import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Session } from '../agentSession';

/**
 * The panel's Terminal tab (owner 3 Dec: "terminal burada bir tab olarak açılmalıydı"): a real
 * login shell in the project's folder, drawn INSIDE the right panel as its own tab, the way the
 * globe opens the Browser tab. It is deliberately not a roster session: a roster shell lives in
 * the panes view, so opening one there handed the screen to a separate chat window (and left a
 * stored "Window" behind in the sidebar). This one lives and dies with its tab.
 *
 * One per panel: the button opens it the first time and switches to it after that. Closing the
 * tab ends the shell. The shell outlives switching to another tab (its container is re-attached).
 * The terminal code (xterm) loads on the first press, never with the panel: the Super page and a
 * chat render without it (and in node, where xterm cannot load).
 */
export interface PanelTerminalCtl {
  /** The tab is in the row (a shell exists). */
  open: boolean;
  /** The tab is the one shown. */
  selected: boolean;
  /** The button or a click on the tab: start the shell if none, then show it. */
  pick: () => void;
  /** Another tab was picked: the terminal stops being shown, its shell keeps running. */
  leave: () => void;
  /** The tab's ✕: the shell ends. */
  close: () => void;
  session: Session | null;
}

export function usePanelTerminal(vault: string, enabled: boolean): PanelTerminalCtl {
  const [session, setSession] = useState<Session | null>(null);
  const [selected, setSelected] = useState(false);
  const ref = useRef<Session | null>(null);
  ref.current = session;
  const vaultRef = useRef(vault);
  vaultRef.current = vault;

  // A press while the module still loads is the same press: one shell, never two. `gen` moves on
  // at every close, so a load that finishes after one starts nothing.
  const starting = useRef(false);
  const gen = useRef(0);
  const end = useCallback(() => {
    gen.current += 1;
    // A load still running belongs to the closed tab: the next press starts its own.
    starting.current = false;
    try { ref.current?.dispose(); } catch { /* best-effort */ }
    ref.current = null;
    setSession(null);
    setSelected(false);
  }, []);
  // A project switch or a disabled panel ends this project's shell; unmount does too.
  useEffect(() => end, [vault, end]);
  useEffect(() => { if (!enabled) end(); }, [enabled, end]);

  const pick = useCallback(() => {
    if (!enabled) return;
    setSelected(true);
    if (ref.current || starting.current) return;
    starting.current = true;
    const mine = gen.current;
    const forVault = vaultRef.current;
    void import('../agentSession').then(({ createSession }) => {
      // Closed, or another project, while it loaded: nothing starts (and the flag is the next load's).
      if (gen.current !== mine) return;
      starting.current = false;
      if (vaultRef.current !== forVault || ref.current) return;
      // The shell ended by itself (`exit`, ⌃D): its tab closes, as a terminal app's does. A
      // socket that never opened keeps the tab, so its error line stays readable.
      let wasOpen = false;
      let s: Session | null = null;
      s = createSession(forVault, false, () => {
        if (!s) return;
        if (s.status === 'open') wasOpen = true;
        else if (s.status === 'closed' && wasOpen && ref.current === s) end();
      }, '', false, 'shell');
      ref.current = s;
      setSession(s);
    }).catch((err) => {
      if (gen.current !== mine) return;
      starting.current = false;
      setSelected(false);
      console.warn('[panel-terminal] could not load the terminal:', err);
    });
  }, [enabled, end]);
  const leave = useCallback(() => setSelected(false), []);

  return { open: !!session, selected: !!session && selected, pick, leave, close: end, session };
}

/** The shown Terminal tab's body: the shell's xterm, fitted to the panel as it resizes. */
export function PanelTerminalBody({ session }: { session: Session }) {
  const host = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    if (session.container.parentElement !== el) el.appendChild(session.container);
    session.ensureOpen({ focus: true });
    if (session.opened) requestAnimationFrame(() => { session.fitAndResize(); session.focus(); });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (session.opened) session.fitAndResize(); }) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      // Detached, not disposed: the shell keeps running while another tab is shown.
      if (session.container.parentElement === el) el.removeChild(session.container);
    };
  }, [session]);
  return <div ref={host} className="agent-pane-slot panel-terminal" data-testid="super-page-terminal-body" onMouseDown={() => session.focus()} />;
}
