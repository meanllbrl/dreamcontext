/**
 * The hands-free phone in the NEW SHELL, for verify scripts (task hands-free-nin-ayri-telefon-
 * arayuzu-kalkar…, W2). The Sohbetler list, its stack, the session drawer and the phone bar are
 * gone: a phone opens with the drawer open, chats are drawer rows, the bottom bar navigates.
 *
 *   drawer        [data-testid="chat-drawer"] (data-home on a phone's first screen)
 *   project       [data-drawer-project="<vault>"], its toggle [data-testid="drawer-project-row"]
 *   chat rows     [data-testid="drawer-chat-row"] (data-chat-id, data-state asking|working|idle)
 *   New chat      [data-testid="drawer-project-add"] (the project header's +), the chat head's
 *                 [data-testid="chat-head-new"], the empty state's [data-testid="chat-empty-new"]
 *   History       [data-testid="drawer-history"], rows .chp-row
 *   foot          [data-testid="drawer-foot"] (push opt-in, connection log; tunnel only)
 *   bottom bar    [data-testid="ns-rail-chat|tasks|automations|lab|more"]
 *
 * THE GLASS FACE (plan pwa-liquid-glass): a phone, and a tablet held upright, draw the glass home
 * instead (`body[data-phone-glass]` = phone | tablet). Every helper below follows it there:
 *   home          [data-testid="pg-home"] (the phone's first screen; docked left on a tablet)
 *   strip         .pg-strip .pg-filter-chip[data-key="*all"|"<vault>"]
 *   rows          [data-testid="pg-list"] [data-testid="pg-row-<key>"] .pg-chat-row, key =
 *                 super:<vault> | <vault>:tab:<id> | <vault>:mac:<id> | member:<vault>:<slug>
 *   New chat      [data-testid="pg-pen"] (in the project on screen; on All the last opened one)
 *   chat head     [data-testid="pg-nav-header"], back [data-testid="pg-nav-back"] (phone only)
 *   tab bar       [data-testid="pg-tab-chats|pg-tab-apps"]; no title bar, no bottom bar
 * The landscape tablet and the computer keep the drawer.
 */

/** The glass face is on (a phone, or a tablet held upright). */
export const glassOn = (p) => p.evaluate(() => !!document.body.dataset.phoneGlass).catch(() => false);
const glassPhone = (p) => p.evaluate(() => document.body.dataset.phoneGlass === 'phone').catch(() => false);
const homeShown = (p) => p.locator('[data-testid="pg-home"]').isVisible().catch(() => false);
/** A glass row of `vault` (any kind but a member's: a member row's key starts with `member:`). */
const glassRows = (p, vault) => p.locator(`[data-testid="pg-list"] [data-testid^="pg-row-${vault}:"] .pg-chat-row, [data-testid="pg-list"] [data-testid="pg-row-super:${vault}"] .pg-chat-row`);

/** The list of chats is on screen: the drawer, or the glass home. */
export const drawerShown = async (p) => (await glassOn(p) ? homeShown(p) : p.locator('[data-testid="chat-drawer"]').isVisible().catch(() => false));

export const projRow = (p, vault) => p.locator(`[data-drawer-project="${vault}"]`);

/** A chat row of a project, by its visible title. */
export const chatRow = (p, vault, title) => projRow(p, vault).locator('[data-testid="drawer-chat-row"]', { hasText: title })
  .or(glassRows(p, vault).filter({ hasText: title }));

export async function openDrawer(p) {
  if (await drawerShown(p)) return true;
  if (await glassOn(p)) {
    // The glass phone's chat goes back to the home with its back capsule (a tablet keeps it docked).
    const b = p.locator('[data-testid="pg-nav-back"]:visible').first();
    if (await b.count()) await b.click(); else await p.goBack().catch(() => {});
    const until = Date.now() + 4000;
    while (Date.now() < until) { if (await homeShown(p)) return true; await p.waitForTimeout(100); }
    return false;
  }
  await p.getByTestId('ns-drawer-toggle').click();
  const end = Date.now() + 4000;
  while (Date.now() < end) { if (await drawerShown(p)) return true; await p.waitForTimeout(100); }
  return false;
}

export async function closeDrawer(p) {
  if (await glassOn(p)) return; // the glass home is no overlay: a chat replaces it (phone) or sits beside it (tablet)
  if (!(await drawerShown(p))) return;
  await p.getByTestId('ns-drawer-toggle').click();
  await p.waitForTimeout(400);
}

/** Expand a project in the drawer (opening the drawer first). */
export async function expand(p, vault) {
  await openDrawer(p);
  if (await glassOn(p)) {
    // The glass home lists every project on All; the project's own tab narrows it.
    const chip = p.locator(`.pg-strip .pg-filter-chip[data-key="${vault}"]`);
    if ((await chip.count()) && (await chip.getAttribute('aria-selected')) !== 'true') { await chip.click(); await p.waitForTimeout(300); }
    return;
  }
  const t = projRow(p, vault).locator('[data-testid="drawer-project-row"]');
  if ((await t.getAttribute('aria-expanded').catch(() => null)) !== 'true') { await t.click(); await p.waitForTimeout(500); }
}

/** A chat on screen: the mobile surface painted and the drawer closed. */
export async function chatShown(p) {
  if (await glassOn(p)) {
    if ((await glassPhone(p)) && (await homeShown(p))) return false;
    return p.locator('[data-testid="pg-nav-header"]:visible').count().then((n) => n > 0).catch(() => false);
  }
  if (await drawerShown(p)) return false;
  return p.evaluate(() => [...document.querySelectorAll('.agent-surface[data-mobile]')].some((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; }));
}

/** Open a chat row (expanding its project) and wait for the chat to be on screen. */
export async function openChat(p, vault, title, ms = 15000) {
  await expand(p, vault);
  await chatRow(p, vault, title).first().click();
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await chatShown(p)) return true; await p.waitForTimeout(150); }
  return false;
}

/** Back to the drawer the way a finger does: on a phone the back gesture (the drawer's own history
 *  entry, `body[data-phone]`), on a tablet or a computer the toggle (no such entry: a back there
 *  would leave the app). */
export async function back(p) {
  if (await glassOn(p)) return openDrawer(p);
  if (await p.evaluate(() => document.body.dataset.phone === 'true')) {
    await p.goBack().catch(() => {});
    await p.waitForTimeout(500);
  }
  if (!(await drawerShown(p))) await openDrawer(p);
  return drawerShown(p);
}

/** Start a chat from wherever the phone is: the drawer's New chat row, the empty state, or the
 *  chat head's +. In `vault` when given. */
export async function newChat(p, vault) {
  if (await glassOn(p)) {
    // The glass home's pen starts a chat in the project on screen (the strip's tab).
    if (vault) await expand(p, vault); else await openDrawer(p);
    await p.getByTestId('pg-pen').click();
    return;
  }
  if (vault) await expand(p, vault);
  const row = (vault ? projRow(p, vault) : p).locator('[data-testid="drawer-project-add"]:visible').first();
  if (await row.count()) { await row.click(); return; }
  // A project with rows offers New chat in its chat: show one of its chats, then the head's +.
  if (vault && (await projRow(p, vault).locator('[data-testid="drawer-chat-row"]').count())) {
    await projRow(p, vault).locator('[data-testid="drawer-chat-row"]').first().click();
    await p.waitForTimeout(800);
  }
  await closeDrawer(p);
  const empty = p.locator('[data-testid="chat-empty-new"]:visible').first();
  if (await empty.count()) { await empty.click(); return; }
  const head = p.locator('[data-testid="chat-head-new"]:visible').first();
  if (await head.count()) { await head.click(); return; }
  // A computer or a tablet on the tunnel has no chat-head +: the drawer's New chat entry.
  await openDrawer(p);
  await p.getByTestId('drawer-new-window').click();
}

/** The project's Super Agent row on a device shell. A phone or tablet lists it as a chat row
 *  titled "Super Agent" (drawerModel deviceChildren); the desktop sidebar has `drawer-super-row`. */
export const superRow = (p, vault = 'proj') => projRow(p, vault).locator('[data-testid="drawer-super-row"], [data-testid="drawer-chat-row"][data-chat-id^="super:"]')
  .or(p.locator(`[data-testid="pg-list"] [data-testid="pg-row-super:${vault}"] .pg-chat-row`));

/** How many Super rows the drawer lists for `vault` (opening and expanding it first). */
export async function superRows(p, vault = 'proj') {
  await expand(p, vault);
  return superRow(p, vault).count();
}

/** Tap the Super row (the phone opens the Super Agent's chat as a mirror). */
export async function openSuper(p, vault = 'proj') {
  await expand(p, vault);
  await superRow(p, vault).first().click();
}

/** A project's drawer rows on a device shell: each chat row (kind `super` for the Super Agent's),
 *  and whether the drawer offers New chat there. Opens and expands it first. */
export async function drawerShape(p, vault = 'proj') {
  await expand(p, vault);
  if (await glassOn(p)) {
    return p.evaluate((v) => {
      const wraps = [...document.querySelectorAll('[data-testid="pg-list"] [data-testid^="pg-row-"]')]
        .filter((w) => { const k = w.getAttribute('data-testid').slice(7); return k === `super:${v}` || k.startsWith(`${v}:`); });
      const rows = wraps.map((w) => {
        const k = w.getAttribute('data-testid').slice(7);
        const b = w.querySelector('.pg-chat-row');
        const state = (b?.className.match(/pg-chat-row--(asking|working|idle)/) ?? [])[1] ?? null;
        return { kind: k.startsWith('super:') ? 'super' : 'chat', id: k.startsWith('super:') ? k : k.split(':').slice(2).join(':'), state, text: (w.textContent || '').replace(/\s+/g, ' ').trim(), h: Math.round(b?.getBoundingClientRect().height ?? 0) };
      });
      return { super: rows.some((r) => r.kind === 'super'), rows, newChat: !!document.querySelector('[data-testid="pg-pen"]'), overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
    }, vault);
  }
  return p.evaluate((v) => {
    const el = document.querySelector(`[data-drawer-project="${v}"]`);
    const rows = [...(el?.querySelectorAll('[data-testid="drawer-chat-row"], [data-testid="drawer-super-row"]') ?? [])].map((r) => {
      const text = (r.textContent || '').replace(/\s+/g, ' ').trim();
      return { kind: /^Super Agent/.test(r.querySelector('.ns-dr-t')?.textContent ?? '') ? 'super' : 'chat', id: r.getAttribute('data-chat-id'), state: r.getAttribute('data-state'), text, h: Math.round(r.getBoundingClientRect().height) };
    });
    return { super: rows.some((r) => r.kind === 'super'), rows, newChat: !!el?.querySelector('[data-testid="drawer-project-add"]'), overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
  }, vault);
}

/** Send the composer's draft the way this device does (lib/enterKey.ts, owner 2026-10-30): on a
 *  phone (coarse pointer, short side < 600) Enter adds a line and only the send button sends; on a
 *  computer or a tablet Enter sends. */
export async function submit(p) {
  const phone = await p.evaluate(() => matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 600);
  if (!phone) { await p.keyboard.press('Enter'); return; }
  // iOS Safari never focuses a tapped button: the composer keeps focus and the keyboard stays up.
  const box = await p.evaluateHandle(() => document.activeElement);
  await p.locator('.chat-cmp-send.is-enabled:visible').first().click();
  await box.evaluate((el) => { if (el && el.classList?.contains('chat-cmp-input')) el.focus(); }).catch(() => {});
}
