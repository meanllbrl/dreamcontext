# The page kit (`/__dc/kit.js`, `/__dc/kit.css`)

dreamcontext serves the kit from the install, like `/__dc/sdk.js`: never copy it into an App (a
copy goes stale). It brings behaviour and states, never a look.

```html
<link rel="stylesheet" href="/__dc/kit.css">
<script type="module" src="/app.js"></script>
```

```js
import { api, query, pages, mutate, view, list, toast, h, fmt, KitError, KIT_VERSION } from '/__dc/kit.js';
```

`KIT_VERSION` is 1. The kit only grows: a breaking change would ship as `/__dc/kit2.js`, so an App
never pins a copy. A Shared App that uses the kit needs a dreamcontext that serves it: an older
install answers 404 for `/__dc/kit.js` and the page stays blank, so name the version in its README.

## api: one fetch wrapper

```js
const rows = await api('GET', '/api/rows');                 // parsed JSON
await api('POST', '/api/rows', { id, text }, { timeoutMs: 20000 });
```

Throws `KitError {status, code, message}`: `code` is the answer's JSON `error`, else `http_<status>`,
`timeout` or `network`. A read (GET, HEAD) is retried twice (0.5 s, 1.5 s; a 429's `Retry-After` is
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
`subscribe(fn)`, `refresh()`, `set(updater)`. An answer older than the newest request or `set` is
dropped (no hand-made race guard). A failed refresh never hides data: the store stays `ready` with
`stale: true`, and `view` adds "12:04 verisi · alınamadı · Tekrar dene". `error` only when there is
no data at all. Options: `empty(data)` (what counts as empty), `v` (bump it when the data's shape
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
a refresh walks again as many pages as were loaded, so an add or delete that shifted the offsets
never shows a row twice. The list ends with "Daha fazla · 70 kaldı" (a button, never auto-load); a
failed page keeps the rows and turns the button into "Tekrar dene".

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
`mutate` resolves to `run()`'s result, or `undefined` when it failed or the button was busy
(`{rethrow: true}` to get the error).

## view, list, toast, h: pieces that only take text

- `view(host, store, {render, loading?, empty?, error?})` draws the state; `render(data)` returns a
  node, a string or an array. A throw from `render` on a stored copy (an old shape) drops that copy and
  shows loading. Keep forms outside a `view`: it redraws its host.
- `list(host, pagesStore, {item, empty?})`, as above.
- `toast(text, {tone?: 'good'|'bad', action?: {label, run}})`: one line in a live region.
- `h(tag, props, ...children)`: strings become text nodes; `innerHTML`, `srcdoc`, inline `on*`
  strings and `javascript:` links are refused. Functions under `on…` become listeners. Never build
  HTML from strings and never copy an `esc()` into the page.

The kit's words (Yükleniyor, Henüz bir şey yok, Tekrar dene, Daha fazla, kaldı, verisi, yenileniyor,
alınamadı) are Turkish when `<html lang>` starts with `tr`, else English; pass your own `loading`,
`empty` or `error` to change them.

## fmt: numbers, money, dates in the page's language

`fmt.num(12345.5)` → `12.345,5` under `lang="tr"`; `fmt.money(10, 'TRY')`, `fmt.date(d)`, `fmt.time(d)`,
`fmt.rel(d)` ("3 dakika önce"), `fmt.upper('istanbul')` → `İSTANBUL`. A missing value is `—`.
Set `<html lang>` to the App's language: that is where the locale comes from.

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
5. Draw with `view`/`list` and `h`; delete copied `esc()`, `num()`, `money()`.
6. A backend cache of its own (in memory, a JSON with a timestamp) becomes `dc.cache`.
7. Keep the App's look: its CSS stays, setting `--kit-*` where the kit's pieces show.
8. `apps validate` advice to clear: `kit_unused` (the page fetches by hand and never imports the kit),
   `theme_ignored` (no `data-theme`, `prefers-color-scheme` or `color-scheme` in its CSS; a one-theme
   App says so with `color-scheme: dark`), `page_lang` (`<html lang="en">` over Turkish text).
