# The page kit (`/__dc/kit.js`, `/__dc/kit.css`)

dreamcontext serves the kit from the install, like `/__dc/sdk.js`: never copy it into an App (a
copy goes stale). It brings behaviour and states, never a look.

```html
<link rel="stylesheet" href="/__dc/kit.css">
<script type="module" src="/app.js"></script>
```

```js
import { api, say, query, pages, mutate, view, list, toast, h, fmt, KitError, KIT_VERSION } from '/__dc/kit.js';
```

`KIT_VERSION` is 1. The kit only grows: a breaking change would ship as `/__dc/kit2.js`, so an App
never pins a copy. A Shared App that uses the kit needs a dreamcontext that serves it: an older
install answers 404 for `/__dc/kit.js` and the page stays blank, so name the version in its README.

## api: one fetch wrapper

```js
const rows = await api('GET', '/api/rows');                 // parsed JSON
await api('POST', '/api/rows', { id, text }, { timeoutMs: 20000 });
```

Throws `KitError {status, code, message, body}`: `code` is the answer's JSON `error`, else `http_<status>`,
`timeout` or `network`; `body` is the JSON answer (the fields a form needs, such as a 409's price).
Answer errors as JSON `{error: '<code>', message: '<a sentence for the screen>'}`. `say(err)` gives the
sentence to show: that `message`, or the App's own `throw new Error('Başlık gerekli.')`, else the
kit's own words for the kind (no network, timeout, no permission, not found, a server fault) in the
page's language. An HTML error page, a status line, a `TypeError` or a browser's English never
reaches the screen; `view` and `mutate` already use `say`. Every error the page writes itself goes
through `say(err)` too, never `err.message` (that is `HTTP 500` for an HTML answer). A read (GET, HEAD) is retried twice (0.5 s, 1.5 s; a 429's `Retry-After` is
honoured) on a network error, a timeout, 429 and 5xx, and a 503 `paused_for_sync` (a team pull
landing) for up to 10 s; the whole chain stops at 30 s. A write is never retried: it could pay or
send twice.

## query: a page cache with freshness

```js
const totals = query('totals', () => api('GET', '/api/totals'), { fresh: 30000 });
view(document.getElementById('totals'), totals, { render: (t) => h('p', null, fmt.money(t.sum)) });
```

The same key is the same store. The last copy (in `localStorage`, under this App's own id) shows at
once on the next open; it is refetched when older than `fresh` (30 s), when the window comes back
into focus, on `totals.refresh()`, and every `every` ms while the window is visible if you pass
`every`. Never write your own polling loop. A store is
`{state: 'loading'|'ready'|'empty'|'error', data, error, stale, updatedAt, refreshing}` plus
`subscribe(fn)`, `refresh()`, `set(updater)`, `isFresh()`, `every(ms)` (change or stop the polling
later, e.g. only while a panel is open). An answer older than the newest request or `set` is
dropped (no hand-made race guard). A failed refresh never hides data: the store stays `ready` with
`stale: true`, and `view` adds "12:04 verisi · alınamadı · Tekrar dene". `error` only when there is
no data at all; while its Tekrar dene runs the error stays on screen with a busy button (a polling
store never flickers to loading). The stamp names the day when the copy is not from today
("dün 14:32", "3 Ara 14:32"). Options: `empty(data)` (what counts as empty), `v` (bump it when the data's shape
changes: an older stored copy is ignored), `keep: 'memory'` (never on disk).

**`keep: 'memory'` for anything you would not leave on a guest's disk.** A live-link guest's browser
keeps what the kit cached after the link closes, exactly as the owner's does.

## pages: cursor paging

```js
const ads = pages('ads', ({ cursor, limit }) => api('GET', `/api/ads?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), { size: 50 });
list(document.getElementById('ads'), ads, { item: (ad) => h('span', null, ad.name), empty: 'Henüz reklam yok.' });
```

The backend answers `{items, next, total}`: `json(res, 200, dc.page(allRows, url))`. Rows are deduped
by `id` (`{id: 'key'}` or a function); `ads.more()` loads the next page once even if pressed twice;
a refresh walks again as many pages as were loaded, so an add that shifted the offsets never shows
a row twice (a delete made elsewhere can skip one row on `more()` until the next refresh). A cursor
past the end answers the end, never page one again. The list ends with "Daha fazla · 70 kaldı" (a button, never auto-load); a
failed page keeps the rows, says the next page could not load and turns the button into "Tekrar dene".
Each row carries `data-kit-key` (its id), so the focus stays on the same row's control across redraws.

## mutate: a write that touches one row

```js
mutate(() => api('POST', '/api/rows', row), {
  button: addButton,                                     // disabled while it runs; a second press is ignored
  optimistic: (set) => set('rows', (d) => (!d || d.items.some((r) => r.id === row.id) ? d : { ...d, items: [row, ...d.items] })),
  invalidate: ['rows', 'totals'],                        // refetched after, and only these
});
```

The optimistic change shows at once and stays over any refetch until this write settles, so write
updaters that can run twice (add a row only when its id is missing). Success refetches the
`invalidate` keys. A definite error refetches them too (that is the rollback) and toasts what failed.
A timeout or network error means the outcome is unknown: the keys are refetched and the toast says
the save could not be confirmed; the screen then shows what the server has. Make the id on the page
and have the backend treat a repeated id as a no-op (the template's `POST /api/items` does).
`mutate` resolves to `run()`'s result, or `undefined` when it failed or the same write was busy
(`{rethrow: true}` to get the error; `{toast: false}` when the page shows the error itself, e.g.
inside a dialog). Clear a form only when it resolves to a result: a failed save keeps what was typed.
The id belongs to the attempt, not the press: keep it while the same text is unsaved, so pressing
again after "could not be confirmed" sends the same id and never saves a twin (the template does this).
A failed write rolls back at once from the last server answer, even when the refetch fails too.
After a write settles its `invalidate` keys start a NEW read (never one that began before the write
landed), so a saved change never flips back.

A button drawn inside a `view` or `list` row is replaced by the optimistic redraw (busy is shown with `aria-disabled`, so the keyboard focus stays on it). Mark it with the
row it writes, `h('button', {'data-kit-write': row.id, onclick: (e) => mutate(run, {button: e.currentTarget, …})})`
(or pass `key: row.id`): every button with that key stays disabled until the write settles, so a
second press on the redrawn button is refused too.

## view, list, toast, h: pieces that only take text

- `view(host, store, {render, loading?, empty?, error?})` draws the state; `render(data)` returns a
  node, a string or an array (null and false are skipped). A throw from `render` on a stored copy (an
  old shape) drops that copy and shows loading. It redraws its host only when the state or data
  changed, and keeps the keyboard focus; keep forms and playing media outside a `view` all the same.
- `list(host, pagesStore, {item, empty?})`, as above.
- `toast(text, {tone?: 'good'|'bad', action?: {label, run}})`: one line in a live region (inside an
  open modal dialog when there is one; a `bad` toast is an alert; one with an action stays 10 s).
- `h(tag, props, ...children)`: strings become text nodes; `innerHTML`, `srcdoc` and inline `on*`
  strings are refused; a link (`href`, `src`, `action`, `formaction`) is kept only for http(s),
  mailto, tel, blob or a relative path. `style` goes through the CSSOM, so a CSP with
  `style-src 'self'` allows it. HTML elements only: draw SVG with `document.createElementNS`. Functions under `on…` become listeners. Never build
  HTML from strings and never copy an `esc()` into the page.

The kit's words (Yükleniyor, Henüz bir şey yok, Tekrar dene, Daha fazla, kaldı, verisi, yenileniyor,
alınamadı) are Turkish when `<html lang>` starts with `tr`, else English. Pass your own `loading`,
`empty` or `error`: a string is the text inside the kit's box (the error keeps its Tekrar dene and its
alert role); a node or a function `(error, retry)` replaces the box.

## fmt: numbers, money, dates in the page's language

`fmt.num(12345.5)` → `12.345,5` under `lang="tr"`; `fmt.money(10, 'TRY')`, `fmt.date(d)`, `fmt.time(d)`,
`fmt.rel(d)` ("3 dakika önce"), `fmt.upper('istanbul')` → `İSTANBUL`. A missing value is `—`.
Set `<html lang>` to the App's language: that is where the locale comes from. Code with no page (a
module its tests run in node) uses `fmt.in('tr')`, the same formatters in a fixed language.

## kit.css: states without a look

`kit-` classes (`kit-page`, `kit-form`, `kit-input`, `kit-button`, `kit-link`, `kit-list`, `kit-row`,
`kit-state`, `kit-stamp`, `kit-toast`) and `--kit-*` variables: `--kit-bg`, `--kit-surface`,
`--kit-text`, `--kit-muted`, `--kit-line`, `--kit-accent`, `--kit-good`, `--kit-bad`, `--kit-radius`,
`--kit-font`, `--kit-space` (4px). Every default is a CSS system colour (`Canvas`, `CanvasText`,
`GrayText`, `LinkText`) under `color-scheme: light dark`, following `<html data-theme>` when it is set.
So with no override the pieces look like plain browser controls; the App's look is its own CSS:

```css
:root { --kit-accent: <this app's colour>; --kit-font: <its font>; }
:root[data-theme="dark"] { --kit-bg: <its dark background>; }
```

Touch targets are 44 px, focus rings visible, motion off under `prefers-reduced-motion`.

## Moving an App over

1. `dreamcontext apps validate <slug> --fix-sdk` first: the backend's `lib/dc.mjs` gets `dc.cache` and
   `dc.page`.
2. Replace the App's own `api()`/`fetch` wrapper with the kit's `api`.
3. Each screen's data becomes a `query` (a list: `pages` + `dc.page` on its route); delete the
   App's polling loop, `Promise.all` of everything and "last answer wins" counters.
4. Each add/change/delete becomes a `mutate` with `optimistic` and `invalidate`, never `await load()`.
5. Draw with `view`/`list` and `h`; delete copied `esc()`, `num()`, `money()`. A local named like
   an import (`const h = …`, `fmt`, `api`) hides the kit's inside that function: rename it.
   Every on-screen `err.message` becomes `say(err)`.
6. A backend cache of its own (in memory, a JSON with a timestamp) becomes `dc.cache`.
7. Keep the App's look: its CSS stays, setting `--kit-*` where the kit's pieces show.
8. `apps validate` advice to clear: `kit_unused` (the page fetches by hand and never imports the kit),
   `theme_ignored` (no `data-theme`, `prefers-color-scheme` or `color-scheme` in its CSS; a one-theme
   App says so with `color-scheme: dark`), `page_lang` (`<html lang="en">` over Turkish text).
