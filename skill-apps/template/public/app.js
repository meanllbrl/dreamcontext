// The page's own code. A file, not an inline <script>: the backend's CSP (server.mjs) refuses inline script.
// The kit (/__dc/kit.js, served by dreamcontext, never copied) brings the fetch wrapper, the page
// cache, paging, writes that touch one row and the loading, empty, error and stale states. Never
// hand-roll those. The look is this app's own: override the --kit-* variables in your own CSS.
import { api, query, pages, mutate, view, list, h, fmt } from '/__dc/kit.js';

// A cached number: the last copy shows at once on the next open, then refreshes when older than 30 s.
const summary = query('summary', () => api('GET', '/api/summary'));
view(document.getElementById('summary'), summary, {
  render: (s) => h('p', null, `${fmt.num(s.items)} items · ${fmt.num(s.tasks)} tasks in the project`),
});

// A paged list: 50 rows at a time, "Show more" for the rest.
const items = pages('items', ({ cursor, limit }) => api('GET', `/api/items?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
list(document.getElementById('items'), items, {
  item: (row) => [h('span', null, row.text), ' · ', h('time', { datetime: row.at }, fmt.rel(row.at))],
  empty: 'No items yet: add the first one above.',
});

// An add that shows its row at once. The id is made here and belongs to the ATTEMPT, not the press:
// pressing again after an unconfirmed save sends the same id, which the server treats as a no-op.
const form = document.getElementById('add');
let attempt = null; // {id, text, at} until a save of that text is confirmed
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = form.elements.text.value.trim();
  if (!text) return;
  if (!attempt || attempt.text !== text) attempt = { id: crypto.randomUUID(), text, at: new Date().toISOString() };
  const row = attempt;
  mutate(() => api('POST', '/api/items', row), {
    button: form.querySelector('button'),
    // Runs again over every refetch until the save lands: add the row only when it is missing.
    optimistic: (set) => set('items', (d) => (!d || d.items.some((r) => r.id === row.id) ? d : { ...d, items: [row, ...d.items], total: (d.total ?? d.items.length) + 1 })),
    invalidate: ['items', 'summary'],
  }).then((saved) => {
    // Clear the box only once the save landed: a failed add keeps what was typed.
    if (saved === undefined) return;
    if (attempt === row) attempt = null;
    if (form.elements.text.value.trim() === text) form.reset();
  });
});
