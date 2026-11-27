/**
 * The two ways into the product that drifted from the old shell, kept in ONE place so a check no
 * longer carries its own selector:
 *
 *   - the Super Agent: the new shell has no hand-over button; the drawer's Super Agent row
 *     (`drawer-super-row`) is the way in. The classic shell's button is still accepted.
 *   - a page: the new shell's rail is `ns-rail-<page>` (the pages in More are `ns-more-<page>`
 *     inside `ns-more-menu`); the classic sidebar's `.sidebar-item` with its label still works.
 *
 * Every function takes a Playwright page and waits for what it clicks, so a miss names itself.
 */

/** The Super Agent's door, new shell first, classic button second. */
export const SUPER_ENTRY = '[data-testid="drawer-super-row"]:visible, [data-testid="super-handover-btn"]:visible';

/** Press the Super Agent's door (the drawer row, or the classic hand-over button). */
export async function openSuper(page, timeout = 30000) {
  await page.locator(SUPER_ENTRY).first().click({ timeout });
}

/** True while some Super door shows. */
export async function superEntryShows(page) {
  return (await page.locator(SUPER_ENTRY).count()) > 0;
}

/**
 * Go to a page by its id (`tasks`, `automations`, `roadmap`, ...). `legacyLabel` is the classic
 * sidebar's label for it, a RegExp or text. Looks at the rail, then the classic sidebar, then More.
 */
export async function goPage(page, id, legacyLabel, timeout = 30000) {
  // The new shell has no AI Team row: `automations` and `agents` are deep-link aliases (`?page=`).
  if ((id === 'automations' || id === 'agents') && !(await page.locator('.sidebar-item').count())
    && !(await page.locator(`[data-testid="ns-rail-${id}"], [data-testid="ns-tab-${id}"]`).count())) {
    const u = new URL(page.url());
    u.searchParams.set('page', id);
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    return;
  }
  // The local new shell navigates by title-bar tabs (`ns-tab-<page>`); a device shell by the rail (`ns-rail-<page>`).
  const rail = page.locator(`[data-testid="ns-tab-${id}"]:visible, [data-testid="ns-rail-${id}"]:visible`).first();
  const side = legacyLabel
    ? page.locator('.sidebar-item').filter({ has: page.locator('.sidebar-label', { hasText: legacyLabel }) }).first()
    : null;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await rail.count()) { await rail.click({ timeout }); return; }
    if (side && (await side.count())) { await side.click({ timeout }); return; }
    const more = page.locator('[data-testid="ns-tab-more"]:visible, [data-testid="ns-rail-more"]:visible').first();
    if (await more.count()) {
      await more.click();
      const item = page.locator(`[data-testid="ns-more-${id}"]`).first();
      if (await item.count()) { await item.click({ timeout }); return; }
      await page.keyboard.press('Escape');
    }
    await page.waitForTimeout(300);
  }
  const seen = await page.evaluate(() => ({ w: innerWidth, tabs: [...document.querySelectorAll('[data-testid^="ns-tab-"],[data-testid^="ns-rail-"]')].map((e) => e.getAttribute('data-testid') + (e.offsetParent ? '' : '(hidden)')), url: location.href })).catch(() => ({}));
  throw new Error(`goPage(${id}): no rail, sidebar or More entry showed within ${timeout}ms; saw ${JSON.stringify(seen)}`);
}

/**
 * Where the Super's agenda is drawn. The stage card with sizes (small/medium/large/wide) is gone: the
 * Super page's Today panel is the agenda, one `column` size, its lines opening their detail inline.
 * The old card is still accepted for a classic build, so a check names ONE root for both.
 */
export const AGENDA_ROOT = '[data-testid="super-page-panel"], [data-testid="super-container"][data-kind="agenda"]';

/**
 * The Today panel folds "Up next" and "Done today" closed (a section is a disclosure). A check that
 * looks for a line in them opens every closed section first; opened ones stay as they are.
 */
export async function openAgendaSections(page) {
  for (let i = 0; i < 6; i++) {
    const closed = page.locator('[data-testid^="super-agenda-section-"][data-closed="true"] > .today-sec-h').first();
    if (!(await closed.count())) return;
    await closed.click().catch(() => {});
    await page.waitForTimeout(150);
  }
}

/**
 * Opening the Super Agent no longer takes the owner's chats with it (new shell: every session has one
 * home and there is no take-back), so the hand-over adopts nothing. A check that needs a live child
 * under the Super adopts it the way the hand-over button did, through the same route with the same body:
 * every open chat tab of the project, read from the roster the surface mirrors to disk.
 *
 *   adoptOpenChats({ base, vault, projectRoot })  ->  the pin ids adopted (empty when no chat is open)
 */
export async function adoptOpenChats({ base, vault, projectRoot }) {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  // The surface mirrors its roster to disk a moment after a chat starts: wait for it (up to 10 s).
  const adopt = []; const titles = {};
  for (let i = 0; i < 40 && !adopt.length; i++) {
    try {
      const roster = JSON.parse(readFileSync(join(projectRoot, '_dream_context', 'state', '.agent-sessions.json'), 'utf-8'));
      for (const m of roster.sessions ?? []) {
        if (m?.kind !== 'chat' || typeof m.sessionId !== 'string' || m.mode === 'assistant' || m.mode === 'super') continue;
        if (/super agent/i.test(String(m.title ?? ''))) continue;
        adopt.push(m.sessionId); titles[m.sessionId] = String(m.title ?? '').slice(0, 120);
      }
    } catch { /* not written yet */ }
    if (!adopt.length) await new Promise((r) => setTimeout(r, 250));
  }
  if (!adopt.length) return [];
  const res = await fetch(`${base}/api/super/enable`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Dreamcontext-Vault': vault }, body: JSON.stringify({ adopt, titles }) });
  if (!res.ok) throw new Error(`adoptOpenChats: /api/super/enable answered ${res.status}`);
  return adopt;
}

/** Hand the open chats to the Super and open its stage: what the old hand-over button did in one call. */
export async function handOver(page, ctx) {
  await adoptOpenChats(ctx);
  await openSuper(page);
}
