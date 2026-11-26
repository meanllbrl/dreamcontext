import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Compartment, EditorState, Facet, Prec, StateEffect, StateField,
  type Extension, type Range, type Transaction,
} from '@codemirror/state';
import {
  Decoration, EditorView, ViewPlugin, WidgetType, keymap, placeholder as cmPlaceholder,
  type DecorationSet, type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { useI18n } from '../../context/I18nContext';
import { remoteReplace, remoteText } from './remoteText';
import { renderSafeMarkdown, isOpenableHref } from '../../lib/markdownSanitize';
import { decorateMarkdownTables } from '../../lib/markdownTables';
import { initMermaid, renderMermaidIn } from '../../lib/mermaidRender';
import { parseWikilink } from '../../lib/wikilinks';
import {
  blockAt, blocksOf, clashSpans, filterSlash, linkInsert, linkQuery, moveBlock, pickLinks, slashQuery,
  type LinkTarget, type SlashItem,
} from './editorLogic';
import '../../components/core/MarkdownPreview.css';
import './KnowledgeEditor.css';

/* ───────────────────────── wiring between CodeMirror and React ───────────────────────── */

interface Handlers {
  /** The name a `[[slug]]` chip shows (the page's title), or null to show the link as written. */
  nameOf: (target: string) => string | null;
  onWikilink: (target: string) => void;
  onOpenLink: (href: string) => void;
}
type HandlersRef = { current: Handlers };
const handlersFacet = Facet.define<HandlersRef, HandlersRef | null>({ combine: (v) => v[0] ?? null });
const themeFacet = Facet.define<'light' | 'dark', 'light' | 'dark'>({ combine: (v) => v[0] ?? 'light' });


/** Focus as state, so the block widgets (a state field) can show raw text only while editing. */
const setFocus = StateEffect.define<boolean>();
const focusField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) { for (const e of tr.effects) if (e.is(setFocus)) return e.value; return v; },
});

/** Line numbers the caret or selection touches while the editor has focus: those show their marks. */
function activeLines(state: EditorState): Set<number> {
  const out = new Set<number>();
  if (!state.field(focusField)) return out;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText', 'HTMLBlock', 'CommentBlock']);
function inCode(state: EditorState, pos: number): boolean {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (CODE_NODES.has(n.name)) return true;
  }
  return false;
}

/* ───────────────────────── widgets ───────────────────────── */

/** `[[page]]` off the caret line: a chip that opens the page. Its label is text, never HTML (C8). */
class ChipWidget extends WidgetType {
  constructor(readonly target: string, readonly label: string) { super(); }
  eq(o: ChipWidget) { return o.target === this.target && o.label === this.label; }
  toDOM(view: EditorView) {
    const el = document.createElement('span');
    el.className = 'cm-kchip';
    el.textContent = this.label;
    el.setAttribute('role', 'link');
    el.dataset.wikilink = this.target;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      view.state.facet(handlersFacet)?.current.onWikilink(this.target);
    });
    return el;
  }
}

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const el = document.createElement('span'); el.className = 'cm-kbullet'; el.textContent = '•'; return el; }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly at: number) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked && o.at === this.at; }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-kcheck';
    box.checked = this.checked;
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!view.state.facet(EditorView.editable)) return;
      // `[ ]` ↔ `[x]`: the one character between the brackets.
      view.dispatch({ changes: { from: this.at + 1, to: this.at + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return box;
  }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const el = document.createElement('span'); el.className = 'cm-khr'; return el; }
}

/**
 * A table, an image line or a mermaid fence, rendered through the one sanitizer (C8). A click
 * puts the caret in it, which shows its markdown for editing.
 */
class HtmlBlockWidget extends WidgetType {
  constructor(readonly source: string, readonly kind: 'table' | 'image' | 'mermaid', readonly theme: string) { super(); }
  eq(o: HtmlBlockWidget) { return o.source === this.source && o.kind === this.kind && o.theme === this.theme; }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = `md-preview cm-kwidget cm-kwidget--${this.kind}`;
    const body = document.createElement('div');
    body.className = 'markdown-body';
    body.innerHTML = renderSafeMarkdown(this.source);
    wrap.appendChild(body);
    if (this.kind === 'table') decorateMarkdownTables(body);
    if (this.kind === 'mermaid') {
      initMermaid(this.theme === 'dark' ? 'dark' : 'light');
      queueMicrotask(() => { void renderMermaidIn(body, 'kme'); });
    }
    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const a = (e.target as HTMLElement).closest('a[href]');
      if (a) {
        e.preventDefault();
        const href = a.getAttribute('href') ?? '';
        if (isOpenableHref(href)) view.state.facet(handlersFacet)?.current.onOpenLink(href);
        return;
      }
      if (!view.state.facet(EditorView.editable)) return;
      e.preventDefault();
      const pos = view.posAtDOM(wrap);
      view.focus();
      view.dispatch({ selection: { anchor: pos }, effects: setFocus.of(true) });
    });
    return wrap;
  }
  ignoreEvent() { return true; }
}

/* ───────────────────────── live preview: inline marks ───────────────────────── */

const hide = Decoration.replace({});
const mark = (cls: string, attrs?: Record<string, string>) => Decoration.mark({ class: cls, attributes: attrs });
const line = (cls: string) => Decoration.line({ class: cls });
const WIKILINK_RE = /\[\[([^[\]\n]+?)\]\]/g;

function inlineDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const act = activeLines(state);
  const out: Range<Decoration>[] = [];
  const isActive = (pos: number) => act.has(state.doc.lineAt(pos).number);
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: (node): false | void => {
        const name = node.name;
        if (/^ATXHeading[1-6]$/.test(name)) {
          const level = name.slice(-1);
          out.push(line(`cm-kh cm-kh${level}`).range(state.doc.lineAt(node.from).from));
          return;
        }
        switch (name) {
          case 'HeaderMark': {
            if (isActive(node.from)) return;
            const next = state.doc.sliceString(node.to, node.to + 1);
            out.push(hide.range(node.from, next === ' ' ? node.to + 1 : node.to));
            return;
          }
          case 'Emphasis': out.push(mark('cm-kem').range(node.from, node.to)); return;
          case 'StrongEmphasis': out.push(mark('cm-kstrong').range(node.from, node.to)); return;
          case 'Strikethrough': out.push(mark('cm-kstrike').range(node.from, node.to)); return;
          case 'EmphasisMark':
          case 'StrikethroughMark':
            if (!isActive(node.from)) out.push(hide.range(node.from, node.to));
            return;
          case 'InlineCode': out.push(mark('cm-kcode').range(node.from, node.to)); return;
          case 'CodeMark':
            if (node.node.parent?.name === 'InlineCode' && !isActive(node.from)) out.push(hide.range(node.from, node.to));
            return;
          case 'Link': {
            if (isActive(node.from)) { out.push(mark('cm-klink-raw').range(node.from, node.to)); return; }
            const marks = node.node.getChildren('LinkMark');
            const url = node.node.getChild('URL');
            if (marks.length < 2) return;
            const labelFrom = marks[0].to;
            const labelTo = marks[1].from;
            const href = url ? state.doc.sliceString(url.from, url.to) : '';
            out.push(hide.range(node.from, labelFrom));
            if (labelTo > labelFrom) out.push(mark('cm-klink', { 'data-href': href }).range(labelFrom, labelTo));
            if (node.to > labelTo) out.push(hide.range(labelTo, node.to));
            return false;
          }
          case 'FencedCode': {
            const first = state.doc.lineAt(node.from).number;
            const last = state.doc.lineAt(node.to).number;
            for (let n = first; n <= last; n++) {
              const l = state.doc.line(n);
              out.push(line(n === first || n === last ? 'cm-kfence cm-kfence-mark' : 'cm-kfence').range(l.from));
            }
            return false;
          }
          case 'Blockquote': {
            const first = state.doc.lineAt(node.from).number;
            const last = state.doc.lineAt(node.to).number;
            for (let n = first; n <= last; n++) out.push(line('cm-kquote').range(state.doc.line(n).from));
            return;
          }
          case 'QuoteMark': {
            if (isActive(node.from)) return;
            const next = state.doc.sliceString(node.to, node.to + 1);
            out.push(hide.range(node.from, next === ' ' ? node.to + 1 : node.to));
            return;
          }
          case 'ListMark': {
            const item = node.node.parent;
            const isTask = !!item?.getChild('Task');
            const bullet = item?.parent?.name === 'BulletList';
            if (bullet && !isActive(node.from)) {
              if (isTask) out.push(hide.range(node.from, Math.min(node.to + 1, state.doc.lineAt(node.from).to)));
              else out.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to));
            } else {
              out.push(mark('cm-klist-mark').range(node.from, node.to));
            }
            return;
          }
          case 'TaskMarker': {
            if (isActive(node.from)) return;
            const text = state.doc.sliceString(node.from, node.to);
            out.push(Decoration.replace({ widget: new CheckboxWidget(/x/i.test(text), node.from) }).range(node.from, node.to));
            return;
          }
          case 'HorizontalRule':
            if (!isActive(node.from)) out.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
            return;
          default:
        }
      },
    });
    // `[[links]]`: not markdown, so found by text, outside code.
    for (let pos = from; pos <= to;) {
      const l = state.doc.lineAt(pos);
      WIKILINK_RE.lastIndex = 0;
      for (let m = WIKILINK_RE.exec(l.text); m; m = WIKILINK_RE.exec(l.text)) {
        const a = l.from + m.index;
        const b = a + m[0].length;
        if (inCode(state, a)) continue;
        const link = parseWikilink(m[1]);
        if (!link) continue;
        if (act.has(l.number)) out.push(mark('cm-kwiki').range(a, b));
        else {
          const named = link.label === link.target ? state.facet(handlersFacet)?.current.nameOf(link.target) : null;
          out.push(Decoration.replace({ widget: new ChipWidget(link.target, named || link.label) }).range(a, b));
        }
      }
      pos = l.to + 1;
    }
  }
  return Decoration.set(out, true);
}

const livePreview = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = inlineDecorations(view); }
  update(u: ViewUpdate) {
    const focusMoved = u.transactions.some((tr) => tr.effects.some((e) => e.is(setFocus)));
    if (u.docChanged || u.viewportChanged || u.selectionSet || focusMoved || syntaxTree(u.startState) !== syntaxTree(u.state)) {
      this.decorations = inlineDecorations(u.view);
    }
  }
}, {
  decorations: (v) => v.decorations,
  eventHandlers: {
    // A link's label off the caret line opens it (C8: only http(s), mailto and relative paths).
    mousedown(e, view) {
      if (e.button !== 0) return false;
      const el = (e.target as HTMLElement | null)?.closest?.('[data-href]');
      if (!el) return false;
      const href = el.getAttribute('data-href') ?? '';
      if (!isOpenableHref(href)) return false;
      e.preventDefault();
      view.state.facet(handlersFacet)?.current.onOpenLink(href);
      return true;
    },
  },
});

/* ───────────────────────── live preview: rendered blocks ───────────────────────── */

const IMAGE_LINE = /^!\[[^\]\n]*\]\([^)\n]+\)$/;

function blockDecorations(state: EditorState): DecorationSet {
  const focused = state.field(focusField);
  const theme = state.facet(themeFacet);
  const touches = (from: number, to: number) => focused && state.selection.ranges.some((r) => r.to >= from && r.from <= to);
  const out: Range<Decoration>[] = [];
  const widget = (from: number, to: number, kind: 'table' | 'image' | 'mermaid') => {
    const a = state.doc.lineAt(from).from;
    const b = state.doc.lineAt(to).to;
    if (touches(a, b)) return;
    out.push(Decoration.replace({ widget: new HtmlBlockWidget(state.doc.sliceString(a, b), kind, theme), block: true }).range(a, b));
  };
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name === 'Table') { widget(node.from, node.to, 'table'); return false; }
      if (node.name === 'FencedCode') {
        const info = node.node.getChild('CodeInfo');
        if (info && state.doc.sliceString(info.from, info.to).trim().toLowerCase() === 'mermaid') widget(node.from, node.to, 'mermaid');
        return false;
      }
      if (node.name === 'Paragraph') {
        if (IMAGE_LINE.test(state.doc.sliceString(node.from, node.to).trim())) widget(node.from, node.to, 'image');
        return false;
      }
      return undefined;
    },
  });
  return Decoration.set(out, true);
}

/* ───────────────────────── S7: a clash drawn inside the page ───────────────────────── */

/** The owner's words Claude's version replaced, shown struck through where they stood. Text only (C8). */
class StrikeWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(o: StrikeWidget) { return o.text === this.text; }
  toDOM() {
    const el = document.createElement('del');
    el.className = 'cm-kclash-del';
    el.textContent = this.text;
    return el;
  }
}

/** One clash of a 409 `conflict`: `[start, end)` of the shown text holds Claude's block. */
export interface ClashRange { start: number; end: number; mine: string; theirs: string }

function clashDecorations(ranges: readonly ClashRange[], docLength: number): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const r of ranges) {
    if (r.start < 0 || r.end > docLength || r.start > r.end) continue;
    const spans = clashSpans(r.mine, r.theirs);
    for (const st of spans.strikes) out.push(Decoration.widget({ widget: new StrikeWidget(st.text), side: -1 }).range(r.start + st.at));
    for (const m of spans.marks) out.push(Decoration.mark({ class: 'cm-kclash-add' }).range(r.start + m.from, r.start + m.to));
  }
  return Decoration.set(out, true);
}

const setClash = StateEffect.define<DecorationSet>();
const clashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setClash)) next = e.value;
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const renderedBlocks = StateField.define<DecorationSet>({
  create: (state) => blockDecorations(state),
  update(deco, tr: Transaction) {
    const focusMoved = tr.effects.some((e) => e.is(setFocus));
    if (tr.docChanged || tr.selection || focusMoved || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      || tr.startState.facet(themeFacet) !== tr.state.facet(themeFacet)) return blockDecorations(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* ───────────────────────── block handle: + and drag ───────────────────────── */

function blockHandle(labels: { add: string; drag: string }): Extension {
  return ViewPlugin.fromClass(class {
    el: HTMLDivElement;
    drop: HTMLDivElement;
    block: { from: number; to: number } | null = null;
    dragging = false;
    target: { block: { from: number; to: number }; place: 'before' | 'after' } | null = null;
    constructor(readonly view: EditorView) {
      this.el = document.createElement('div');
      this.el.className = 'cm-khandle';
      this.el.hidden = true;
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'cm-khandle-btn';
      add.textContent = '+';
      add.setAttribute('aria-label', labels.add);
      add.title = labels.add;
      add.addEventListener('mousedown', (e) => { e.preventDefault(); this.addBelow(); });
      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'cm-khandle-btn cm-khandle-grip';
      grip.textContent = '⋮⋮';
      grip.setAttribute('aria-label', labels.drag);
      grip.title = labels.drag;
      grip.addEventListener('pointerdown', (e) => this.startDrag(e));
      this.el.append(add, grip);
      this.drop = document.createElement('div');
      this.drop.className = 'cm-kdrop';
      this.drop.hidden = true;
      view.dom.append(this.el, this.drop);
    }
    topOf(pos: number): number {
      const c = this.view.coordsAtPos(pos, 1);
      return c ? c.top - this.view.dom.getBoundingClientRect().top : 0;
    }
    bottomOf(pos: number): number {
      const c = this.view.coordsAtPos(pos, -1);
      return c ? c.bottom - this.view.dom.getBoundingClientRect().top : 0;
    }
    show(clientY: number, clientX: number) {
      if (this.dragging || !this.view.state.facet(EditorView.editable)) return;
      const rect = this.view.contentDOM.getBoundingClientRect();
      const pos = this.view.posAtCoords({ x: Math.max(rect.left + 4, Math.min(clientX, rect.right - 4)), y: clientY });
      if (pos === null) return;
      const b = blockAt(this.view.state.doc.toString(), pos);
      if (!b) { this.el.hidden = true; return; }
      this.block = b;
      this.el.hidden = false;
      this.el.style.top = `${this.topOf(b.from)}px`;
    }
    addBelow() {
      const b = this.block;
      if (!b) return;
      const at = b.to;
      this.view.dispatch({ changes: { from: at, insert: '\n\n/' }, selection: { anchor: at + 3 }, effects: setFocus.of(true), scrollIntoView: true });
      this.view.focus();
    }
    startDrag(e: PointerEvent) {
      const src = this.block;
      if (!src) return;
      e.preventDefault();
      this.dragging = true;
      const grip = e.currentTarget as HTMLElement;
      grip.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const rect = this.view.contentDOM.getBoundingClientRect();
        const pos = this.view.posAtCoords({ x: rect.left + 8, y: ev.clientY }, false);
        const text = this.view.state.doc.toString();
        const dst = blockAt(text, pos);
        if (!dst) return;
        const top = this.topOf(dst.from);
        const bottom = this.bottomOf(dst.to);
        const viewTop = this.view.dom.getBoundingClientRect().top;
        const place = ev.clientY - viewTop < (top + bottom) / 2 ? 'before' : 'after';
        this.target = { block: dst, place };
        this.drop.hidden = false;
        this.drop.style.top = `${place === 'before' ? top - 2 : bottom + 2}px`;
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        this.dragging = false;
        this.drop.hidden = true;
        const t = this.target;
        this.target = null;
        if (!t) return;
        const text = this.view.state.doc.toString();
        const r = moveBlock(text, src, t.block, t.place);
        if (!r) return;
        this.view.dispatch({ changes: { from: 0, to: text.length, insert: r.text }, selection: { anchor: r.at }, userEvent: 'move.drop', scrollIntoView: true });
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    }
    update(u: ViewUpdate) { if (u.docChanged && !this.dragging) this.el.hidden = true; }
    destroy() { this.el.remove(); this.drop.remove(); }
  }, {
    eventHandlers: {
      mousemove(e) { this.show(e.clientY, e.clientX); },
      mouseleave(e) {
        const to = e.relatedTarget as Node | null;
        if (to && this.el.contains(to)) return;
        if (!this.dragging) this.el.hidden = true;
      },
    },
  });
}

/* ───────────────────────── the React component ───────────────────────── */

export interface KnowledgeEditorHandle {
  /** Replace the text (a merge or a file change), keeping the caret in the same block. */
  setText: (text: string) => void;
  focus: () => void;
}

type Menu =
  | { kind: 'slash'; query: string; from: number; to: number; x: number; y: number }
  | { kind: 'link'; query: string; from: number; to: number; x: number; y: number };

interface Props {
  /** The text the editor opens with; later changes come through `setText`. */
  initial: string;
  readOnly?: boolean;
  /** S7: show `merged` with each clash drawn in place (Claude's words marked, the owner's struck). */
  clash?: { merged: string; conflicts: readonly ClashRange[] } | null;
  phone?: boolean;
  theme: 'light' | 'dark';
  placeholder?: string;
  linkTargets: readonly LinkTarget[];
  onChange: (text: string) => void;
  onWikilink: (target: string) => void;
  onOpenLink: (href: string) => void;
  /** "New page "q"" in the `[[` picker: makes the page, answers its slug. */
  onCreatePage: (name: string) => Promise<string | null>;
}

/**
 * The Knowledge body editor (knowledge-jakob W3, decision 1): CodeMirror 6 over the page's own
 * markdown, live preview (marks hidden off the caret line, tables, images and mermaid drawn,
 * `[[links]]` as chips), a `/` menu, a `[[` picker, a block handle, and on a phone a keyboard
 * bar. The file's bytes are the document: nothing is reserialized.
 */
export const KnowledgeEditor = forwardRef<KnowledgeEditorHandle, Props>(function KnowledgeEditor(props, ref) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const nameOf = (target: string) => {
    const slug = target.replace(/\.md$/, '');
    return props.linkTargets.find((x) => x.slug === slug)?.name ?? null;
  };
  const handlers = useRef<Handlers>({ nameOf, onWikilink: props.onWikilink, onOpenLink: props.onOpenLink });
  handlers.current = { nameOf, onWikilink: props.onWikilink, onOpenLink: props.onOpenLink };
  const onChangeRef = useRef(props.onChange);
  onChangeRef.current = props.onChange;
  const editable = useRef(new Compartment());
  const themeC = useRef(new Compartment());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const dismissed = useRef<number | null>(null);
  const menuRef = useRef<{ menu: Menu | null; items: number; pick: (i: number) => void; active: number }>({ menu: null, items: 0, pick: () => {}, active: 0 });

  const labels = useMemo(() => ({ add: t('knowledge.handle.add'), drag: t('knowledge.handle.drag') }), [t]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const menuKey = (dir: 'up' | 'down' | 'enter' | 'esc') => () => {
      const m = menuRef.current;
      if (!m.menu) return false;
      if (dir === 'esc') { dismissed.current = m.menu.from; setMenu(null); return true; }
      if (m.items === 0) return dir === 'enter' ? (setMenu(null), false) : true;
      if (dir === 'enter') { m.pick(m.active); return true; }
      setActive((a) => (dir === 'down' ? (a + 1) % m.items : (a - 1 + m.items) % m.items));
      return true;
    };
    const state = EditorState.create({
      doc: props.initial,
      extensions: [
        focusField,
        handlersFacet.of(handlers),
        themeC.current.of(themeFacet.of(props.theme)),
        editable.current.of([EditorView.editable.of(!props.readOnly), EditorState.readOnly.of(!!props.readOnly)]),
        EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing)),
        Prec.highest(keymap.of([
          { key: 'ArrowDown', run: menuKey('down') },
          { key: 'ArrowUp', run: menuKey('up') },
          { key: 'Enter', run: menuKey('enter') },
          { key: 'Tab', run: menuKey('enter') },
          { key: 'Escape', run: menuKey('esc') },
        ])),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': t('knowledge.editor.label'), spellcheck: 'true', autocapitalize: 'sentences' }),
        cmPlaceholder(props.placeholder ?? ''),
        livePreview,
        renderedBlocks,
        clashField,
        props.phone ? [] : blockHandle(labels),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(remoteText))) onChangeRef.current(u.state.doc.toString());
          if (u.focusChanged) setFocused(u.view.hasFocus);
          if (u.docChanged || u.selectionSet || u.focusChanged) updateMenu(u.view);
        }),
      ],
    });
    const view = new EditorView({ state, parent: el });
    viewRef.current = view;
    return () => { view.destroy(); viewRef.current = null; };
    // The editor is made once per page; text, theme and read-only flow in below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: editable.current.reconfigure([EditorView.editable.of(!props.readOnly), EditorState.readOnly.of(!!props.readOnly)]) });
  }, [props.readOnly]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeC.current.reconfigure(themeFacet.of(props.theme)) });
  }, [props.theme]);
  // S7: the page shows the merged text with the clash drawn in it; the owner's own text comes back
  // with his choice (setText). The app's text, never an undo step (remoteText.ts).
  const clash = props.clash ?? null;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!clash) { view.dispatch({ effects: setClash.of(Decoration.none) }); return; }
    const at = Math.min(clash.conflicts[0]?.start ?? 0, clash.merged.length);
    const spec = remoteReplace(view.state, clash.merged, at);
    view.dispatch({
      ...(spec ?? { annotations: [remoteText.of(true)], selection: { anchor: at } }),
      effects: [setClash.of(clashDecorations(clash.conflicts, clash.merged.length)), EditorView.scrollIntoView(at, { y: 'center' })],
    });
  }, [clash]);

  /** Open, move or close the `/` menu and the `[[` picker from the text before the caret. */
  function updateMenu(view: EditorView) {
    const sel = view.state.selection.main;
    if (!view.hasFocus || !sel.empty) { setMenu(null); return; }
    const l = view.state.doc.lineAt(sel.head);
    const before = l.text.slice(0, sel.head - l.from);
    const sq = slashQuery(before);
    const lq = sq === null ? linkQuery(before) : null;
    if ((sq === null && lq === null) || inCode(view.state, sel.head)) { setMenu(null); dismissed.current = null; return; }
    const from = sq !== null ? l.from + before.lastIndexOf('/') : l.from + before.lastIndexOf('[[');
    if (dismissed.current === from) { setMenu(null); return; }
    const c = view.coordsAtPos(sel.head);
    if (!c) return;
    const next: Menu = sq !== null
      ? { kind: 'slash', query: sq, from, to: sel.head, x: c.left, y: c.bottom }
      : { kind: 'link', query: lq ?? '', from, to: sel.head, x: c.left, y: c.bottom };
    setMenu((m) => {
      if (!m || m.kind !== next.kind || m.query !== next.query) setActive(0);
      return next;
    });
  }

  useImperativeHandle(ref, () => ({
    setText(text: string) {
      const view = viewRef.current;
      if (!view) return;
      const old = view.state.doc.toString();
      if (old === text) return;
      const head = view.state.selection.main.head;
      const ob = blocksOf(old);
      const idx = ob.findIndex((b) => head >= b.from && head <= b.to);
      const nb = blocksOf(text);
      let anchor = Math.min(head, text.length);
      if (idx >= 0 && nb[idx]) anchor = Math.min(nb[idx].from + (head - ob[idx].from), nb[idx].to);
      // Only the differing span, outside the undo history (remoteText.ts): ⌘Z never removes it.
      const spec = remoteReplace(view.state, text, anchor);
      if (spec) view.dispatch(spec);
    },
    focus() { viewRef.current?.focus(); },
  }), []);

  // The rows of whichever menu is open.
  const slashRows: SlashItem[] = menu?.kind === 'slash' ? filterSlash(menu.query) : [];
  const linkRows: LinkTarget[] = menu?.kind === 'link' ? pickLinks(props.linkTargets, menu.query) : [];
  const newRow = menu?.kind === 'link' && menu.query.trim() !== '' && !linkRows.some((r) => r.slug === menu.query.trim() || r.name.toLowerCase() === menu.query.trim().toLowerCase());
  const itemCount = menu?.kind === 'slash' ? slashRows.length : linkRows.length + (newRow ? 1 : 0);

  const pick = (i: number) => {
    const view = viewRef.current;
    const m = menu;
    if (!view || !m) return;
    if (m.kind === 'slash') {
      const it = slashRows[i];
      if (!it) return;
      view.dispatch({ changes: { from: m.from, to: m.to, insert: it.insert }, selection: { anchor: m.from + it.caret }, scrollIntoView: true });
      view.focus();
      return;
    }
    const insertLink = (slug: string) => {
      const after = view.state.doc.sliceString(m.to, m.to + 2);
      const to = after === ']]' ? m.to + 2 : m.to;
      const text = linkInsert(slug);
      view.dispatch({ changes: { from: m.from, to, insert: text }, selection: { anchor: m.from + text.length }, scrollIntoView: true });
      view.focus();
    };
    const row = linkRows[i];
    if (row) { insertLink(row.slug); return; }
    if (newRow) {
      setMenu(null);
      void props.onCreatePage(m.query.trim()).then((slug) => { if (slug) insertLink(slug); });
    }
  };
  menuRef.current = { menu, items: itemCount, pick, active };

  // Phone: the keyboard bar sits on the keyboard (the visual viewport's bottom).
  const [kbBottom, setKbBottom] = useState(0);
  useEffect(() => {
    if (!props.phone || !focused) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const place = () => setKbBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    place();
    vv.addEventListener('resize', place);
    vv.addEventListener('scroll', place);
    return () => { vv.removeEventListener('resize', place); vv.removeEventListener('scroll', place); };
  }, [props.phone, focused]);

  /** A keyboard-bar button: put `prefix` at the start of the caret's line (or take it off). */
  const linePrefix = (prefix: string) => {
    const view = viewRef.current;
    if (!view) return;
    const l = view.state.doc.lineAt(view.state.selection.main.head);
    const m = /^(#{1,6} |- \[[ xX]\] |[-*+] )/.exec(l.text);
    const had = m ? m[1] : '';
    const insert = had === prefix ? '' : prefix;
    view.dispatch({ changes: { from: l.from, to: l.from + had.length, insert }, selection: { anchor: Math.max(l.from, view.state.selection.main.head - had.length + insert.length) } });
  };
  const insertAtCaret = (text: string) => {
    const view = viewRef.current;
    if (!view) return;
    const h = view.state.selection.main.head;
    view.dispatch({ changes: { from: h, insert: text }, selection: { anchor: h + text.length } });
  };

  const keep = (e: React.MouseEvent | React.PointerEvent) => e.preventDefault();

  return (
    <div className="kne" data-phone={props.phone ? '' : undefined} data-readonly={props.readOnly ? '' : undefined}>
      <div ref={host} className="kne-host" data-testid="knowledge-editor" />
      {menu && createPortal(
        <div className="kne-menu" role="listbox" data-testid={menu.kind === 'slash' ? 'knowledge-slash' : 'knowledge-picker'}
          style={{ left: Math.min(menu.x, window.innerWidth - 288), top: menu.y + 6 }} onMouseDown={keep}>
          {menu.kind === 'slash' ? (
            slashRows.length === 0 ? <p className="kne-menu-empty">{t('knowledge.slash.none')}</p> : (
              (['blocks', 'insert'] as const).map((g) => {
                const rows = slashRows.filter((r) => r.group === g);
                if (rows.length === 0) return null;
                return (
                  <div key={g} className="kne-menu-group">
                    <p className="kne-menu-head">{t(`knowledge.slash.${g}`)}</p>
                    {rows.map((r) => {
                      const i = slashRows.indexOf(r);
                      return (
                        <button key={r.id} type="button" role="option" aria-selected={i === active} className="kne-menu-row"
                          onMouseEnter={() => setActive(i)} onClick={() => pick(i)}>
                          <span className="kne-menu-glyph" aria-hidden="true">{SLASH_GLYPH[r.id]}</span>
                          {t(`knowledge.slash.${r.id}`)}
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )
          ) : (
            <>
              <p className="kne-menu-head">{t('knowledge.pick.title')}</p>
              {linkRows.length === 0 && !newRow && <p className="kne-menu-empty">{t('knowledge.pick.none')}</p>}
              <div className="kne-menu-scroll">
                {linkRows.map((r, i) => (
                  <button key={`${r.kind}:${r.slug}`} type="button" role="option" aria-selected={i === active} className="kne-menu-row"
                    onMouseEnter={() => setActive(i)} onClick={() => pick(i)}>
                    <span className="kne-menu-name">{r.name || r.slug}</span>
                    {r.pinned && <span className="kne-menu-tag">{t('knowledge.pinned')}</span>}
                    <span className="kne-menu-kind">{t(`knowledge.kind.${r.kind}`)}</span>
                  </button>
                ))}
                {newRow && (
                  <button type="button" role="option" aria-selected={linkRows.length === active} className="kne-menu-row kne-menu-new"
                    onMouseEnter={() => setActive(linkRows.length)} onClick={() => pick(linkRows.length)}>
                    <span className="kne-menu-glyph" aria-hidden="true">+</span>
                    {t('knowledge.newPageNamed').replace('{name}', () => menu.query.trim())}
                  </button>
                )}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
      {props.phone && focused && !props.readOnly && createPortal(
        <div className="kne-kbd" style={{ bottom: kbBottom }} data-testid="knowledge-keyboard-bar" onMouseDown={keep} onPointerDown={keep}>
          <button type="button" onClick={() => linePrefix('## ')}>{t('knowledge.kbd.heading')}</button>
          <button type="button" onClick={() => linePrefix('- ')}>{t('knowledge.kbd.list')}</button>
          <button type="button" onClick={() => linePrefix('- [ ] ')}>{t('knowledge.kbd.todo')}</button>
          <button type="button" onClick={() => insertAtCaret('[[')}>{t('knowledge.kbd.link')}</button>
          <button type="button" className="kne-kbd-done" onClick={() => viewRef.current?.contentDOM.blur()}>{t('knowledge.kbd.done')}</button>
        </div>,
        document.body,
      )}
    </div>
  );
});

const SLASH_GLYPH: Record<SlashItem['id'], string> = {
  heading: 'H', bullets: '•', todo: '☐', table: '▦', code: '{}', link: '[[', image: '▣',
};

