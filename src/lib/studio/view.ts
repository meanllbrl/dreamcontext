/**
 * Studio's view states (plan studio-video C8): which state a screen is in and, in ONE table, its
 * words and its buttons. The server sends the state's copy with every answer; the dashboard only
 * draws it and never writes an empty or error screen of its own. Every state here is produced by a
 * unit test and opened in the verify script.
 */

export type LibraryView = 'empty' | 'empty-kind' | 'results' | 'no-results';
export type AssetView = 'problem' | 'no-version' | 'rendering' | 'failed' | 'ready';
export type GenView = 'no-key' | 'idle' | 'proposed' | 'running' | 'done' | 'failed';
export type LayerView = 'no-map' | 'read-only' | 'writable' | 'map-problem';
export type ViewKind = 'image' | 'video' | 'all';

export interface ViewButton {
  /** What the button does (the dashboard maps it to its action). */
  action: 'new' | 'add-existing' | 'render' | 'ask-claude' | 'copy-fix' | 'clear-search' | 'open-generate' | 'set-key' | 'retry' | 'change';
  label: string;
  primary?: boolean;
}

export interface ViewCopy {
  state: string;
  title: string;
  body: string;
  buttons: ViewButton[];
}

const kindWord = (k: ViewKind) => (k === 'image' ? 'images' : k === 'video' ? 'videos' : 'assets');
const kindOne = (k: ViewKind) => (k === 'image' ? 'image' : k === 'video' ? 'video' : 'asset');

/** The Library's state from what it holds and what is asked. */
export function libraryView(opts: { total: number; kindTotal: number; shown: number; query: string; kind: ViewKind | 'screen' }): LibraryView {
  if (opts.total === 0 && !opts.query && opts.kind === 'all') return 'empty';
  if ((opts.kind === 'image' || opts.kind === 'video') && opts.kindTotal === 0 && !opts.query) return 'empty-kind';
  if (opts.shown === 0) return 'no-results';
  return 'results';
}

export function libraryCopy(view: LibraryView, kind: ViewKind | 'screen', query = ''): ViewCopy {
  const k: ViewKind = kind === 'screen' ? 'all' : kind;
  switch (view) {
    case 'empty':
      return { state: view, title: 'Your Studio is empty', body: 'Screens you design, images and videos all live here, searchable by what they show.', buttons: [{ action: 'new', label: 'New', primary: true }, { action: 'add-existing', label: 'Add existing' }] };
    case 'empty-kind':
      return { state: view, title: `No ${kindWord(k)} yet`, body: k === 'video' ? 'Make a new video with Claude, or add a Remotion video you already have.' : 'Generate a new image, or add one you already have.', buttons: [{ action: 'new', label: `New ${kindOne(k)}`, primary: true }, { action: 'add-existing', label: 'Add existing' }] };
    case 'no-results':
      return { state: view, title: `Nothing matches "${query}"`, body: 'Search looks at names, prompts, tags and what each picture shows.', buttons: [{ action: 'clear-search', label: 'Clear search' }] };
    default:
      return { state: view, title: '', body: '', buttons: [] };
  }
}

export function assetView(opts: { problem: boolean; versions: number; job: 'running' | 'failed' | null }): AssetView {
  if (opts.problem) return 'problem';
  if (opts.job === 'running') return 'rendering';
  if (opts.job === 'failed') return 'failed';
  if (opts.versions === 0) return 'no-version';
  return 'ready';
}

export function assetCopy(view: AssetView, opts: { kind: 'image' | 'video'; problem?: string; fix?: string; progress?: number; n?: number; error?: string; canRender?: boolean }): ViewCopy {
  switch (view) {
    case 'problem':
      return { state: view, title: 'Studio cannot find this asset', body: `${(opts.problem ?? 'Something is missing').replace(/\.$/, '')}.${opts.fix ? ` Fix: ${opts.fix}` : ''}`, buttons: [{ action: 'copy-fix', label: 'Copy the fix' }, { action: 'ask-claude', label: 'Ask Claude to fix it', primary: true }] };
    case 'no-version':
      return opts.kind === 'video'
        ? { state: view, title: 'No render yet', body: opts.canRender ? 'Render a preview to watch and comment on it.' : 'Ask Claude to add the video file.', buttons: opts.canRender ? [{ action: 'render', label: 'Render preview', primary: true }] : [{ action: 'ask-claude', label: 'Ask Claude', primary: true }] }
        : { state: view, title: 'No version yet', body: 'Generate the first version, or ask Claude to add the file.', buttons: [{ action: 'open-generate', label: 'Generate', primary: true }, { action: 'ask-claude', label: 'Ask Claude' }] };
    case 'rendering':
      return { state: view, title: `Rendering r${opts.n ?? ''}${typeof opts.progress === 'number' ? ` · ${Math.round(opts.progress * 100)}%` : ''}`, body: 'You can keep watching the last render; the new one opens when it is done.', buttons: [] };
    case 'failed':
      return { state: view, title: `Render r${opts.n ?? ''} failed`, body: opts.error ? `Remotion said: ${opts.error}` : 'The render stopped. Its number is skipped; the last render is unchanged.', buttons: [{ action: 'retry', label: 'Render again', primary: true }, { action: 'ask-claude', label: 'Ask Claude' }] };
    default:
      return { state: view, title: '', body: '', buttons: [] };
  }
}

/** What a finished or failed card says: its result, or what fal answered. */
export interface GenFacts {
  result?: { version?: number; asset?: string; layer?: string };
  error?: string;
}

/** The Generate panel's state (no key, idle) and each cost card's state, in one table. */
export function genCopy(view: GenView, facts: GenFacts = {}): ViewCopy {
  switch (view) {
    case 'no-key':
      return { state: view, title: 'Add your fal key to generate', body: 'Studio generates through fal. The key stays in this project\'s .env and is only sent to fal.', buttons: [{ action: 'set-key', label: 'Add FAL_KEY', primary: true }] };
    case 'proposed':
      return { state: view, title: 'Claude suggests', body: 'Nothing is spent until you press Generate.', buttons: [] };
    case 'running':
      return { state: view, title: 'Generating', body: 'fal is working on it. It is paid once; a reopen picks it up without paying again.', buttons: [] };
    case 'done': {
      const r = facts.result ?? {};
      const body = r.version ? `v${r.version} is the current version now, in the version strip.`
        : r.asset ? `Saved as studio:${r.asset} in the Library.`
        : r.layer ? `The ${r.layer} layer uses the new file; it shows in the next render.`
        : 'The result is saved.';
      return { state: view, title: 'Done', body, buttons: [] };
    }
    case 'failed':
      return { state: view, title: 'The generation failed', body: `${facts.error ? `fal said: ${facts.error.replace(/\.$/, '')}. ` : ''}It is not retried on its own: change it and approve again.`, buttons: [{ action: 'change', label: 'Change' }] };
    default:
      return { state: view, title: 'Generate', body: 'Write what you want; the card shows what it costs before anything is spent.', buttons: [] };
  }
}

export function layerView(opts: { map: boolean; drives: boolean; problem?: boolean }): LayerView {
  if (opts.problem) return 'map-problem';
  if (!opts.map) return 'no-map';
  return opts.drives ? 'writable' : 'read-only';
}

export function layerCopy(view: LayerView, problem?: string): ViewCopy {
  switch (view) {
    case 'no-map':
      return { state: view, title: 'No layer map yet: ask Claude to add one', body: 'A layer map (timeline.json) lists the video\'s layers and their times; Claude writes it from the Remotion code.', buttons: [{ action: 'ask-claude', label: 'Ask Claude to add one', primary: true }] };
    case 'read-only':
      return { state: view, title: 'Ask Claude to change', body: 'This map describes the video but does not drive it: Hide and Keep muted are off. Ask Claude to change the code.', buttons: [{ action: 'ask-claude', label: 'Ask Claude to change' }] };
    case 'map-problem':
      return { state: view, title: 'The layer map does not read', body: problem ?? 'timeline.json is not a layer map.', buttons: [{ action: 'ask-claude', label: 'Ask Claude to fix it', primary: true }] };
    default:
      return { state: view, title: '', body: '', buttons: [] };
  }
}

/** The line every write a phone cannot do shows instead (decision 18). */
export const PHONE_ONLY_MAC = 'Open on the Mac to render or generate';
