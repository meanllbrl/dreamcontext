/**
 * Board live link levels end to end (wb-paylasim-yetki W1, K1 K3 K6 K7 K8 K10 K13), run by
 * scripts/verify/shares.mjs over the real tunnel it already has up. The owner opens the link
 * from the board's own sheet in a browser that holds the owner key (the Mac shell faked as in
 * apps-share-trial), picks Edit and presses Open link; real guests draw at 390 and 1440 px; the
 * owner's side is read and written through the dashboard API the owner's canvas uses.
 *
 * Proves: the sheet offers View, Comment, Edit and starts at View (K1); a guest's rectangle, pen stroke and
 * text reach the owner within 6 s after the name prompt (K3, K8); the owner's move reaches the
 * guest within 6 s; the owner's deletion reaches the guest within 6 s and a guest select-all
 * move never sends it back; a same-shape race leaves one copy and the guest's other changes
 * land, saving goes on (K3); lowering to View turns the page read-only within 5 s with a toast and
 * a guest write is refused, raising works the same way (K6); Undo all of the open round, a second
 * round undone again, and a closed link's round undone from the board's top row (K7); a close
 * right after a drawing shows the closed page within 5 s and writes nothing (K10); screenshots of
 * every face at 390/1440, light and dark (K13). W2 (K12): lowered to Comment the guest page drops
 * its drawing tools; a new guest leaves a comment from the page (name asked at the first one),
 * replies and resolves; a drawing write is 403; the owner panel and `whiteboard comments list` name
 * the guest with the guest label; Comment pages at 390/1440, light and dark.
 */
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const shell = (key) => `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(key)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

export async function verifyBoardEdit({ browser, local, ownerBase = local, owner, plain, slug, key, shots, check, step, timings, listShares, findings, dc = null }) {
  const boardUrl = `${local}/api/whiteboards/${encodeURIComponent(slug)}`;
  const ownerBoard = async () => ((await j(await fetch(boardUrl, { headers: owner }))) ?? {}).elements ?? [];
  const live = (els) => els.filter((e) => !e.isDeleted);
  const ownerPut = async (els) => {
    const r = await fetch(boardUrl, { method: 'PUT', headers: owner, body: JSON.stringify({ elements: els }) });
    check(r.ok, `owner PUT answered ${r.status} ${JSON.stringify(await j(r))}`);
  };
  const bump = (e, patch) => ({ ...e, ...patch, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() });
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return Date.now() - t; await sleep(150); } return null; };

  // ─── the owner's page (Mac shell faked: the owner key answers owner_key) ───
  const ownerPage = async (width, theme) => {
    const ctx = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, colorScheme: theme });
    await ctx.addInitScript((t) => { try { localStorage.setItem('dreamcontext-theme', t); } catch { /* private */ } }, theme);
    await ctx.addInitScript(shell(key));
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errs.push(m.text().slice(0, 160)); });
    page.on('pageerror', (e) => errs.push(`crash: ${e.message.slice(0, 160)}`));
    await page.goto(`${ownerBase}/?vault=proj&page=whiteboards#wb=${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await sleep(300); }
    await page.locator('[data-testid="live-share-board"]').first().waitFor({ timeout: 30_000 }).catch(() => {});
    await foldChat(page);
    return { ctx, page, errs, where: `${width}-${theme}` };
  };
  // The new shell opens on its Chat page (the expanded agent surface over the board): the
  // Whiteboard tab brings the board forward; Esc folds the old shell's overlay.
  const foldChat = async (page) => {
    const tab = page.getByTestId('ns-tab-whiteboards');
    if (await tab.count()) { await tab.first().click().catch(() => {}); await sleep(800); }
    for (let i = 0; i < 5 && (await page.locator('.agent-surface.expanded').count()); i++) {
      await page.evaluate(() => { const a = document.activeElement; if (a && a instanceof HTMLElement) a.blur(); });
      await page.keyboard.press('Escape');
      await sleep(500);
    }
  };
  const openSheet = async (page) => {
    const btn = page.locator('[data-testid="live-share-board"]').first();
    const there = await btn.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (!there) {
      await page.screenshot({ path: join(shots, `owner-no-share-${Date.now()}.png`) });
      const text = (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);
      throw new Error(`no Share button on the board page (url ${page.url()}; page reads: ${text})`);
    }
    await foldChat(page);
    await btn.click();
    await page.locator('[data-testid="live-share-level"]').first().waitFor({ timeout: 10_000 });
    await sleep(400);
  };

  step('Yetki K1 + K13: the owner sheet at 390/1440, light/dark; View first, then Comment and Edit, Edit adds its note');
  for (const [width, theme] of [[1440, 'dark'], [390, 'light'], [390, 'dark']]) {
    const o = await ownerPage(width, theme);
    try {
      await openSheet(o.page);
      await o.page.locator('[data-testid="live-share-level"] label').nth(2).click();
      await sleep(300);
      await o.page.screenshot({ path: join(shots, `owner-sheet-form-${o.where}.png`) });
    } catch (e) { check(false, `owner sheet @${o.where}: ${e.message}`); }
    for (const e of o.errs) findings.push(`owner console @${o.where}: ${e}`);
    await o.ctx.close();
  }
  const o1 = await ownerPage(1440, 'light');
  let shareId = null;
  try {
    await openSheet(o1.page);
    const values = await o1.page.locator('[data-testid="live-share-level"] input[type=radio]').evaluateAll((els) => els.map((e) => `${e.value}:${e.checked}`));
    check(JSON.stringify(values) === JSON.stringify(['view:true', 'comment:false', 'edit:false']), `K1: the sheet's levels are ${JSON.stringify(values)} (want View checked, then Comment, then Edit)`);
    await o1.page.screenshot({ path: join(shots, 'owner-sheet-form-view-1440-light.png') });
    await o1.page.locator('[data-testid="live-share-level"] label').nth(2).click();
    await sleep(300);
    check(await o1.page.getByText('Anyone with the link can change this board').count() > 0, 'K1: picking Edit did not show its note');
    await o1.page.screenshot({ path: join(shots, 'owner-sheet-form-1440-light.png') });
    await o1.page.locator('.app-card__launch', { hasText: 'Open link' }).click();
    const until = Date.now() + 240_000;
    while (Date.now() < until) {
      const row = (await listShares()).find((x) => x.kind === 'board' && x.slug === slug && x.state !== 'closing');
      if (row?.state === 'open') { shareId = row.id; check(row.access === 'edit', `K1: the link opened at ${row.access}, not edit`); break; }
      if (row?.state === 'broken') break;
      await sleep(500);
    }
  } catch (e) { check(false, `owner open from the sheet: ${e.message}`); }
  if (!check(!!shareId, 'the edit link never opened from the sheet')) { await o1.ctx.close(); return; }
  const rev = await j(await fetch(`${local}/api/shares/${shareId}/reveal`, { method: 'POST', headers: owner, body: '{}' }));
  const link = rev?.link;
  if (!check(!!link, `reveal of the edit link: ${JSON.stringify(rev)}`)) { await o1.ctx.close(); return; }

  // ─── the guests ──────────────────────────────────────────────────────────
  // A 390 px guest is a phone (touch, coarse pointer): Excalidraw then draws its phone layout.
  const guestPage = async (width, theme = 'light') => {
    const phone = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
    const page = await ctx.newPage();
    const errs = [];
    // A refused write at View (403) and the closed link (410) are cases under test: the browser
    // logs their status lines itself.
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource: the server responded with a status of (403|410) /.test(m.text())) errs.push(m.text().slice(0, 160)); });
    page.on('pageerror', (e) => errs.push(`crash: ${e.message.slice(0, 160)}`));
    const puts = [];
    const boards = [];
    page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('/__share/board')) { try { puts.push(JSON.parse(r.postData() ?? '{}')); } catch { /* not json */ } } });
    const answers = [];
    page.on('response', async (r) => {
      if (r.request().method() === 'PUT' && new URL(r.url()).pathname.startsWith('/__share/board')) {
        const text = await r.text().catch(() => '');
        answers.push({ at: Date.now(), status: r.status(), body: text.slice(0, 200) });
        // A save's answer is the board the guest page folds in too (path b).
        try { const b = JSON.parse(text); if (Array.isArray(b?.elements)) boards.push({ at: Date.now(), elements: b.elements }); } catch { /* not json */ }
        return;
      }
      if (r.request().method() !== 'GET' || !new URL(r.url()).pathname.startsWith('/__share/board')) return;
      const b = await r.json().catch(() => null);
      if (b?.elements) boards.push({ at: Date.now(), elements: b.elements });
    });
    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await page.locator('canvas').first().waitFor({ timeout: 30_000 });
    await sleep(2_500);
    return { ctx, page, errs, puts, boards, answers, where: `${width}-${theme}` };
  };
  const canvas = async (page) => page.locator('.excalidraw canvas.interactive, .excalidraw canvas').last().boundingBox();
  const drag = async (page, from, to, steps = 8) => { await page.mouse.move(from[0], from[1]); await page.mouse.down(); await page.mouse.move(to[0], to[1], { steps }); await page.mouse.up(); await sleep(150); };
  // Excalidraw hears its keys only while its canvas holds the focus: click an empty corner first.
  const focusCanvas = async (page) => { const b = await canvas(page); await page.keyboard.press('Escape'); await page.mouse.click(b.x + b.width * 0.85, b.y + b.height * 0.72); await sleep(120); };
  const tool = async (page, k) => { await page.keyboard.press('Escape'); await page.keyboard.press(k); await sleep(120); };
  const drawThree = async (page, box, w) => {
    const x0 = box.x + (w < 600 ? 30 : 260); const y0 = box.y + box.height * 0.62;
    await page.mouse.click(x0 - 10, y0 - 40);
    await tool(page, 'r'); await drag(page, [x0, y0], [x0 + 90, y0 + 60]);
    await tool(page, 'p');
    await page.mouse.move(x0 + 120, y0); await page.mouse.down();
    for (let i = 1; i <= 40; i++) await page.mouse.move(x0 + 120 + i * 3, y0 + Math.round(20 * Math.sin(i / 4)));
    await page.mouse.up(); await sleep(150);
    await tool(page, 't'); await page.mouse.click(x0 + 20, y0 + 100); await sleep(200);
    await page.keyboard.type('Misafir notu'); await page.keyboard.press('Escape'); await sleep(200);
  };
  const giveName = async (g, name) => {
    const input = g.page.locator('input[aria-label="Adın"]');
    const asked = await input.waitFor({ timeout: 6_000 }).then(() => true, () => false);
    check(asked, `K8 @${g.where}: the name prompt never came at the first write`);
    if (!asked) return 0;
    await g.page.screenshot({ path: join(shots, `guest-name-${g.where}.png`) });
    await input.fill(name);
    await g.page.getByRole('button', { name: 'Devam' }).click();
    return Date.now();
  };
  const newOf = (before, els, type) => live(els).filter((e) => !before.has(e.id) && e.type === type);

  const ids = { rect: null, pen: null, text: null };
  let named = 0;
  for (const [width, name] of [[390, 'Ayşe'], [1440, 'Can']]) {
    step(`Yetki K3 @${width}: a guest draws a rectangle, a long pen stroke and a text`);
    const g = await guestPage(width);
    const chip = await g.page.getByText('Düzenleyebilirsin').count();
    check(chip > 0, `K3 @${g.where}: the edit page shows no "Düzenleyebilirsin" chip`);
    await g.page.screenshot({ path: join(shots, `guest-edit-${g.where}.png`) });
    const before = new Set((await ownerBoard()).map((e) => e.id));
    const box = await canvas(g.page);
    await drawThree(g.page, box, width);
    const t = await giveName(g, name);
    const ms = t ? await waitFor(async () => { const els = await ownerBoard(); return ['rectangle', 'freedraw', 'text'].every((ty) => newOf(before, els, ty).length > 0); }, 10_000) : null;
    timings[`yetkiGuestToOwner_${width}`] = ms;
    check(ms !== null && ms <= 6_000, `K3 @${g.where}: the guest's three drawings reached the owner in ${ms} ms (want <= 6000)`);
    const els = await ownerBoard();
    const people = (await listShares()).find((x) => x.id === shareId);
    check((people?.guests ?? []).includes(name), `K8: the list names ${JSON.stringify(people?.guests)} without ${name}`);
    await g.page.screenshot({ path: join(shots, `guest-edit-drawn-${g.where}.png`) });
    for (const e of g.errs) findings.push(`guest console @${g.where}: ${e}`);
    if (width === 390) { named++; await g.ctx.close(); continue; }

    // The desktop guest goes on with every two-sided case.
    ids.rect = newOf(before, els, 'rectangle')[0]?.id;
    ids.pen = newOf(before, els, 'freedraw')[0]?.id;
    ids.text = newOf(before, els, 'text')[0]?.id;

    step('Yetki K13: the guest edit page in the dark at 390 and 1440');
    for (const w of [390, 1440]) {
      const d = await guestPage(w, 'dark');
      await d.page.screenshot({ path: join(shots, `guest-edit-${d.where}.png`) });
      for (const e of d.errs) findings.push(`guest console @${d.where}: ${e}`);
      await d.ctx.close();
    }

    step('Yetki K7 + K8 + K13: the open sheet shows the guests by name and their changes with Undo all');
    await o1.page.reload({ waitUntil: 'domcontentloaded' });
    await openSheet(o1.page).catch(() => {});
    const boxShown = await o1.page.locator('[data-testid="live-share-changes"]').waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check(boxShown, 'K7: the open sheet shows no "Guests changed N shapes" box');
    check(await o1.page.getByText(/connected now: .*\(guest\)/).count() > 0, 'K8: the open sheet does not name the connected guests with the guest label');
    await o1.page.screenshot({ path: join(shots, 'owner-sheet-open-1440-light.png') });
    for (const [w, th] of [[390, 'light'], [1440, 'dark'], [390, 'dark']]) {
      const o = await ownerPage(w, th);
      await openSheet(o.page).catch(() => {});
      await o.page.locator('[data-testid="live-share-changes"]').waitFor({ timeout: 10_000 }).catch(() => {});
      await o.page.screenshot({ path: join(shots, `owner-sheet-open-${o.where}.png`) });
      for (const e of o.errs) findings.push(`owner console @${o.where}: ${e}`);
      await o.ctx.close();
    }
    await o1.page.keyboard.press('Escape');

    step('Yetki K3: the owner moves the guest rectangle; the guest sees it within 6 s');
    {
      const r = (await ownerBoard()).find((e) => e.id === ids.rect);
      const nx = r.x + 150;
      const t0 = Date.now();
      await ownerPut([bump(r, { x: nx })]);
      const ms = await waitFor(() => g.boards.some((b) => b.at >= t0 && b.elements.some((e) => e.id === ids.rect && e.x === nx)), 10_000);
      timings.yetkiOwnerMoveToGuest = ms;
      check(ms !== null && ms <= 6_000, `K3: the owner's move reached the guest in ${ms} ms (want <= 6000)`);
    }

    step('Yetki K3: the owner deletes the pen stroke; it leaves the guest within 6 s and a guest move never brings it back');
    {
      const p = (await ownerBoard()).find((e) => e.id === ids.pen);
      const t0 = Date.now();
      await ownerPut([bump(p, { isDeleted: true })]);
      const ms = await waitFor(() => g.boards.some((b) => b.at >= t0 && !b.elements.some((e) => e.id === ids.pen && !e.isDeleted)), 10_000);
      timings.yetkiOwnerDeleteToGuest = ms;
      check(ms !== null && ms <= 6_000, `K3: the owner's deletion reached the guest in ${ms} ms (want <= 6000)`);
      await sleep(500);
      const n = g.puts.length;
      await focusCanvas(g.page); await tool(g.page, 'v'); await g.page.keyboard.press('ControlOrMeta+a'); await g.page.keyboard.press('ArrowRight'); await g.page.keyboard.press('ArrowRight');
      const went = await waitFor(() => g.puts.length > n, 6_000);
      check(went !== null, 'K3: the guest move after the owner\'s deletion sent no save, so it proved nothing');
      const sent = g.puts.slice(n).flatMap((b) => b.elements ?? []);
      check(!sent.some((e) => e.id === ids.pen && !e.isDeleted), 'K3: after the owner deleted it, the guest page still sent the pen stroke');
      await sleep(1_500);
      check(((await ownerBoard()).find((e) => e.id === ids.pen) ?? { isDeleted: true }).isDeleted === true, 'K3: a guest move brought the deleted pen stroke back');
    }

    step('Yetki K3: the owner and the guest move the same shape at once; one copy stays, the guest\'s other drawing lands, saving goes on');
    {
      const before2 = new Set((await ownerBoard()).map((e) => e.id));
      const raceAt = Date.now();
      const r = (await ownerBoard()).find((e) => e.id === ids.rect);
      const mine = bump(r, { y: r.y + 80 });
      const putsBeforeMove = g.puts.length;
      await ownerPut([mine]);
      await focusCanvas(g.page); await g.page.keyboard.press('ControlOrMeta+a'); await g.page.keyboard.press('ArrowDown'); await g.page.keyboard.press('ArrowDown');
      const b2 = await canvas(g.page);
      await tool(g.page, 'l'); await drag(g.page, [b2.x + 300, b2.y + b2.height * 0.3], [b2.x + 420, b2.y + b2.height * 0.35]);
      const putsAt = g.puts.length;
      await g.page.screenshot({ path: join(shots, 'guest-race-1440-light.png') });
      const ms = await waitFor(async () => newOf(before2, await ownerBoard(), 'line').length > 0, 10_000);
      if (ms === null) findings.push(`race diag: PUT requests since ${g.puts.length - putsAt}, the guest scene has ${await g.page.evaluate(() => document.querySelectorAll('.sv-saved').length)} status, status reads "${await g.page.locator('.sv-saved').textContent().catch(() => '-')}"`);
      check(ms !== null && ms <= 6_000, `K3: in the race the guest's line reached the owner in ${ms} ms; guest saves since: ${JSON.stringify(g.answers.filter((a) => a.at >= raceAt).map((a) => `${a.status} ${a.body}`))}; toast: ${await g.page.locator('.sv-toast').textContent().catch(() => '-')}`);
      await sleep(3_500);
      const server = (await ownerBoard()).find((e) => e.id === ids.rect);
      const guestCopies = g.puts.slice(putsBeforeMove).flatMap((b) => b.elements ?? []).filter((e) => e.id === ids.rect);
      check(guestCopies.length > 0, 'K3: in the race the guest page never sent its move of the shared shape, so no race happened');
      const guestTop = Math.max(0, ...guestCopies.map((e) => e.version));
      const winner = server.version === mine.version && server.y === mine.y ? 'owner' : guestCopies.some((e) => e.version === server.version && e.y === server.y) ? 'guest' : 'neither';
      timings.yetkiRaceWinner = `${winner} (owner v${mine.version}, guest v${guestTop}, server v${server.version})`;
      check(winner !== 'neither', `K3: after the race the server holds a copy neither side sent: ${JSON.stringify({ v: server.version, y: server.y })}`);
      check(server.version === Math.max(mine.version, guestTop), `K3: the race kept v${server.version}, not the higher of owner v${mine.version} and guest v${guestTop}`);
      const lastGuest = [...g.boards].reverse().find((b) => b.elements.some((e) => e.id === ids.rect));
      const theirs = lastGuest?.elements.find((e) => e.id === ids.rect);
      check(!!theirs && theirs.version === server.version && theirs.x === server.x && theirs.y === server.y, `K3: after the race the guest holds ${JSON.stringify(theirs && { v: theirs.version, x: theirs.x, y: theirs.y })}, the server ${JSON.stringify({ v: server.version, x: server.x, y: server.y })}`);
      check((await g.page.locator('.sv-saved').textContent().catch(() => '')) !== 'Kaydedilemedi, yeniden deneniyor', 'K3: the guest page stopped saving after the race');
      const before3 = new Set((await ownerBoard()).map((e) => e.id));
      const b3 = await canvas(g.page);
      await tool(g.page, 'o'); await drag(g.page, [b3.x + 600, b3.y + b3.height * 0.3], [b3.x + 680, b3.y + b3.height * 0.38]);
      const ms2 = await waitFor(async () => newOf(before3, await ownerBoard(), 'ellipse').length > 0, 10_000);
      check(ms2 !== null && ms2 <= 6_000, `K3: after the race a new guest drawing reached the owner in ${ms2} ms`);
    }

    step('Yetki K6: the owner lowers Edit to View; the page turns read-only within 5 s and says so; raising works the same way');
    {
      const t0 = Date.now();
      const r = await fetch(`${local}/api/shares/${shareId}/access`, { method: 'POST', headers: owner, body: JSON.stringify({ access: 'view' }) });
      check(r.ok, `K6: lowering answered ${r.status}`);
      const toast = await g.page.locator('.sv-toast').filter({ hasText: 'görüntüleyebilirsin' }).first().waitFor({ timeout: 5_000 }).then(() => Date.now() - t0, () => null);
      timings.yetkiLowerToastMs = toast;
      check(toast !== null, 'K6: the guest page did not say it turned read-only within 5 s');
      check(await g.page.getByText('Yalnız görüntüleme').count() > 0, 'K6: the chip did not turn to "Yalnız görüntüleme"');
      await g.page.screenshot({ path: join(shots, 'guest-lowered-1440-light.png') });
      const refused = await g.page.evaluate(async () => (await fetch('/__share/board', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) })).status);
      check(refused === 403, `K6: a guest write at View answered ${refused}, not 403`);
      const v = await guestPage(390);
      await v.page.screenshot({ path: join(shots, `guest-view-${v.where}.png`) });
      await v.ctx.close();
      const vd = await guestPage(390, 'dark');
      await vd.page.screenshot({ path: join(shots, `guest-view-${vd.where}.png`) });
      await vd.ctx.close();
      const t1 = Date.now();
      await fetch(`${local}/api/shares/${shareId}/access`, { method: 'POST', headers: owner, body: JSON.stringify({ access: 'edit' }) });
      const up = await g.page.locator('.sv-toast').filter({ hasText: 'düzenleyebilirsin' }).first().waitFor({ timeout: 5_000 }).then(() => Date.now() - t1, () => null);
      timings.yetkiRaiseToastMs = up;
      check(up !== null, 'K6: raising back to Edit did not reach the guest page within 5 s');
    }

    step('Yetki K12 + K13: lowered to Comment; a new guest comments, replies and resolves from the page; drawing is refused; the owner sees the guest label');
    {
      const commentsUrl = `${boardUrl}/comments`;
      const ownerComments = async () => ((await j(await fetch(commentsUrl, { headers: owner }))) ?? {}).comments ?? [];
      const t0 = Date.now();
      const r = await fetch(`${local}/api/shares/${shareId}/access`, { method: 'POST', headers: owner, body: JSON.stringify({ access: 'comment' }) });
      check(r.ok, `K12: lowering to Comment answered ${r.status}`);
      const toast = await g.page.locator('.sv-toast').filter({ hasText: 'yorum yapabilirsin' }).first().waitFor({ timeout: 5_000 }).then(() => Date.now() - t0, () => null);
      timings.yetkiCommentToastMs = toast;
      check(toast !== null, 'K12: the editing guest was not told within 5 s that it may only comment now');
      check(await g.page.locator('.sv-tools [data-testid="wb-comment-tool"]').count() > 0, 'K12: at Comment the guest page shows no Comment tool bar');
      check(await g.page.locator('.App-toolbar').count() === 0, 'K12: at Comment the guest page still shows the drawing tools');
      await g.page.screenshot({ path: join(shots, 'guest-lowered-comment-1440-light.png') });

      const c = await guestPage(1440);
      let guestCommentId = null;
      const box = await c.page.locator('.sv-canvas').boundingBox();
      try {
        check(await c.page.getByText('Yorum yapabilirsin').count() > 0, 'K12: the Comment page shows no "Yorum yapabilirsin" chip');
        await c.page.locator('[data-testid="wb-comment-tool"]').first().click();
        await sleep(300);
        await c.page.locator('[data-testid="wb-comment-capture"]').click({ position: { x: Math.round(box.width * 0.22), y: Math.round(box.height * 0.78) } });
        const draft = c.page.locator('[data-testid="wb-comment-draft"] textarea');
        await draft.waitFor({ timeout: 5_000 });
        await draft.fill('Bu kutuya bir "Yenileme" adımı da ekleyelim mi?');
        await c.page.screenshot({ path: join(shots, 'guest-comment-draft-1440-light.png') });
        await c.page.locator('[data-testid="wb-comment-post"]').click();
        await giveName(c, 'Deniz');
        const landed = await waitFor(async () => (await ownerComments()).some((x) => x.author === 'Deniz' && x.by === 'guest'), 8_000);
        check(landed !== null, 'K12: the guest\'s comment never reached the owner\'s comments');
        const mine = (await ownerComments()).find((x) => x.author === 'Deniz' && x.by === 'guest');
        guestCommentId = mine?.id ?? null;
        await c.page.screenshot({ path: join(shots, 'guest-comment-posted-1440-light.png') });
        if (mine) {
          // The thread: open it from its pin, reply, then resolve it.
          if (!(await c.page.locator('[data-testid="wb-comment-reply"]').count())) await c.page.locator('[data-testid="wb-comment-pin"]').last().click();
          const reply = c.page.locator('[data-testid="wb-comment-reply"]');
          await reply.waitFor({ timeout: 5_000 });
          await reply.fill('Ben de öyle düşünüyorum.');
          await c.page.locator('.wbc-send').click();
          const replied = await waitFor(async () => ((await ownerComments()).find((x) => x.id === mine.id)?.replies ?? []).some((x) => x.author === 'Deniz' && x.by === 'guest'), 8_000);
          check(replied !== null, 'K12: the guest\'s reply never reached the owner\'s comments');
          await c.page.screenshot({ path: join(shots, 'guest-comment-thread-1440-light.png') });
          await c.page.locator('[data-testid="wb-comment-resolve"]').first().click();
          const resolved = await waitFor(async () => !!(await ownerComments()).find((x) => x.id === mine.id)?.resolvedAt, 8_000);
          check(resolved !== null, 'K12: the guest\'s resolve never reached the owner\'s comments');
          check(await c.page.locator('[data-testid="wb-comment-delete"]').count() === 0, 'K12: the guest page offers Delete thread');
        }
        const drawing = await c.page.evaluate(async () => {
          const res = await fetch('/__share/board', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [] }) });
          return { status: res.status, body: await res.text() };
        });
        check(drawing.status === 403, `K12: a drawing write at Comment answered ${drawing.status} ${drawing.body}`);
        const deleted = await c.page.evaluate(async (id) => (await fetch(`/__share/comments/${id}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete' }) })).status, mine?.id ?? 'cnothere1');
        check(deleted === 400 || deleted === 404, `K12: a guest delete answered ${deleted}`);
        // That refusal is this script's own probe: the browser logs its 400/404 once; it is not a page error.
        await sleep(200);
        const probe = c.errs.findIndex((e) => new RegExp(`status of ${deleted} `).test(e));
        if (probe >= 0) c.errs.splice(probe, 1);
        check((await ownerComments()).some((x) => x.id === mine?.id), 'K12: the guest\'s comment is gone after its delete was refused');
        await c.page.screenshot({ path: join(shots, 'guest-comment-1440-light.png') });
      } catch (e) { check(false, `K12 guest comment flow: ${e.message}`); await c.page.screenshot({ path: join(shots, 'guest-comment-failed-1440-light.png') }).catch(() => {}); }
      for (const e of c.errs) findings.push(`guest console @comment-${c.where}: ${e}`);
      await c.ctx.close();

      // The other widths and themes read an open thread, as the approved frames do: the owner reopens
      // the guest's comment and answers it (the owner's reply is named as the share names the owner).
      if (guestCommentId) {
        const id = encodeURIComponent(guestCommentId);
        const ro = await fetch(`${commentsUrl}/${id}`, { method: 'POST', headers: owner, body: JSON.stringify({ action: 'reopen' }) });
        const rr = await fetch(`${commentsUrl}/${id}`, { method: 'POST', headers: owner, body: JSON.stringify({ action: 'reply', text: 'Ekleyelim, Çarşamba bakarım.' }) });
        check(ro.ok && rr.ok, `K12: the owner's reopen/reply answered ${ro.status}/${rr.status}`);
      }
      for (const [w, th] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
        const p = await guestPage(w, th);
        if (w < 600) {
          // Frame g-comment 390: the first open thread waits in a bottom sheet with its answer, the board
          // stays in view (no dim), the one Comment tool sits at the right and Excalidraw's empty strip is gone.
          const sheet = p.page.locator('[data-testid="wb-comment-sheet"]');
          const sheetUp = await sheet.waitFor({ timeout: 5_000 }).then(() => true, () => false);
          check(sheetUp && /Ekleyelim, Çarşamba bakarım\./.test(await sheet.innerText().catch(() => '')), `K13 @${p.where}: the open thread with its answer is not in the bottom sheet`);
          check(await p.page.locator('.wbc-scrim').count() === 0, `K13 @${p.where}: the open thread dims the board`);
          const strip = await p.page.locator('.excalidraw .App-bottom-bar .App-toolbar-content').first().isVisible().catch(() => false);
          check(!strip, `K13 @${p.where}: Excalidraw's empty bottom strip still shows`);
          const tool = await p.page.locator('.sv-tools').boundingBox();
          check(!!tool && tool.x + tool.width > w - 24, `K13 @${p.where}: the Comment tool is not at the right (${JSON.stringify(tool)})`);
          await p.page.screenshot({ path: join(shots, `guest-comment-open-${p.where}.png`) });
          await p.page.locator('[data-testid="sv-comments"]').click().catch(() => {});
          await p.page.locator('[data-testid="wb-comments-panel"]').waitFor({ timeout: 5_000 }).catch(() => {});
          await sleep(300);
          await p.page.screenshot({ path: join(shots, `guest-comment-open-list-${p.where}.png`) });
        } else {
          await p.page.locator('[data-testid="wb-comments-panel"]').waitFor({ timeout: 5_000 }).catch(() => {});
          // Frame g-comment 1440: a fixed 360 px column the board gives room to, every thread open with
          // its answers, and Hand | Comment over the board.
          const dock = await p.page.locator('.sv-dock--on').boundingBox();
          const board = await p.page.locator('.sv-canvas').boundingBox();
          check(!!dock && Math.round(dock.width) === 360 && Math.round(dock.x + dock.width) === w, `K13 @${p.where}: the comments are not a fixed column at the right (${JSON.stringify(dock)})`);
          check(!!board && Math.round(board.x + board.width) === w - 360, `K13 @${p.where}: the board runs under the column (${JSON.stringify(board)})`);
          check(/Ekleyelim, Çarşamba bakarım\./.test(await p.page.locator('.sv-dock--on').innerText().catch(() => '')), `K13 @${p.where}: the column does not show the thread's answer open`);
          check(await p.page.locator('.sv-tools [data-testid="wb-hand-tool"]').count() === 1, `K13 @${p.where}: no Hand tool beside the Comment tool`);
          await sleep(300);
          await p.page.screenshot({ path: join(shots, `guest-comment-open-${p.where}.png`) });
          // The count button folds the column away and the board takes the whole width again.
          await p.page.locator('[data-testid="sv-comments"]').click();
          await sleep(300);
          const full = await p.page.locator('.sv-canvas').boundingBox();
          check(await p.page.locator('.sv-dock--on').count() === 0 && !!full && Math.round(full.width) === w, `K13 @${p.where}: the count button does not fold the column`);
        }
        for (const e of p.errs) findings.push(`guest console @comment-${p.where}: ${e}`);
        await p.ctx.close();
      }

      // The owner: the Comments panel names the guest with its label; the CLI says "(guest)".
      await o1.page.reload({ waitUntil: 'domcontentloaded' });
      await o1.page.locator('[data-testid="live-share-board"]').first().waitFor({ timeout: 30_000 }).catch(() => {});
      await foldChat(o1.page);
      const opener = o1.page.locator('[data-testid="wb-comment-badge"], [data-testid="wb-comment-tool"]').first();
      if (await opener.count()) await opener.click().catch(() => {});
      const label = await o1.page.locator('[data-testid="wb-comment-guest"]').first().waitFor({ timeout: 8_000 }).then(() => true, () => false);
      check(label, 'K12: the owner\'s Comments panel shows no guest label');
      await o1.page.screenshot({ path: join(shots, 'owner-comments-guest-1440-light.png') });
      await o1.page.keyboard.press('Escape');
      if (dc) {
        const listed = dc('whiteboard', 'comments', 'list', slug, '--all');
        check(listed.ok && /Deniz \(guest\)/.test(listed.out.replace(/\u001b\[[0-9;]*m/g, '')), `K12: whiteboard comments list does not say "Deniz (guest)": ${listed.out.slice(-300)}`);
      }

      const t1 = Date.now();
      await fetch(`${local}/api/shares/${shareId}/access`, { method: 'POST', headers: owner, body: JSON.stringify({ access: 'edit' }) });
      const up = await g.page.locator('.sv-toast').filter({ hasText: 'düzenleyebilirsin' }).first().waitFor({ timeout: 6_000 }).then(() => Date.now() - t1, () => null);
      check(up !== null, 'K12: raising Comment back to Edit did not reach the guest page within 6 s');
      await sleep(1_000);
    }

    step('Yetki K7: Undo all of the open round, then a second round undone again');
    const changesUrl = `${boardUrl}/guest-changes`;
    const undo = async (label) => {
      const rounds = (await j(await fetch(changesUrl, { headers: owner })))?.rounds ?? [];
      const open = rounds.filter((x) => x.share === shareId && !x.undone && x.count > 0).sort((a, b) => b.round - a.round)[0];
      if (!check(!!open, `K7 ${label}: no open round to undo (${JSON.stringify(rounds)})`)) return null;
      const res = await j(await fetch(`${boardUrl}/guest-undo`, { method: 'POST', headers: owner, body: JSON.stringify({ share: shareId, round: open.round }) }));
      check((res?.undone ?? 0) > 0, `K7 ${label}: undo answered ${JSON.stringify(res)}`);
      const again = (await j(await fetch(changesUrl, { headers: owner })))?.rounds ?? [];
      check(again.some((x) => x.share === shareId && x.round === open.round && x.undone), `K7 ${label}: the round is still offered after its undo`);
      return open.round;
    };
    // The owner moved the guest rectangle (and raced it): an undo leaves what the owner changed since.
    const guestMade = live(await ownerBoard()).filter((e) => !before.has(e.id) && !e.customData && e.id !== ids.rect).map((e) => e.id);
    const r1 = await undo('round 1');
    await sleep(500);
    const after1 = await ownerBoard();
    check(guestMade.every((id) => !live(after1).some((e) => e.id === id)), `K7: after Undo all guest shapes are still on the board: ${guestMade.filter((id) => live(after1).some((e) => e.id === id)).join(', ')}`);
    await sleep(4_000);
    const b4 = await canvas(g.page);
    const before4 = new Set(after1.map((e) => e.id));
    await tool(g.page, 'd'); await drag(g.page, [b4.x + 300, b4.y + b4.height * 0.5], [b4.x + 380, b4.y + b4.height * 0.58]);
    await waitFor(async () => newOf(before4, await ownerBoard(), 'diamond').length > 0, 8_000);
    const r2 = await undo('round 2');
    check(r1 !== null && r2 !== null && r2 > r1, `K7: the second round is ${r2} after ${r1}`);
    check(newOf(before4, await ownerBoard(), 'diamond').length === 0, 'K7: the second round\'s diamond is still on the board after its undo');

    step('Yetki K10 + K7: a closed link\'s round waits on the board\'s top row; a close right after a drawing writes nothing');
    await sleep(4_000);
    const b5 = await canvas(g.page);
    const before5 = new Set((await ownerBoard()).map((e) => e.id));
    await tool(g.page, 'o'); await drag(g.page, [b5.x + 500, b5.y + b5.height * 0.5], [b5.x + 560, b5.y + b5.height * 0.56]);
    await waitFor(async () => newOf(before5, await ownerBoard(), 'ellipse').length > 0, 8_000);
    const kept = newOf(before5, await ownerBoard(), 'ellipse').map((e) => e.id);
    check(kept.length === 1, `K7: the third round's ellipse did not land (${kept.length})`);
    const before6 = new Set((await ownerBoard()).map((e) => e.id));
    // The page's save is held 1.5 s between the page and the server, so the close lands while it is on its way.
    await g.page.route('**/__share/board', async (route) => {
      if (route.request().method() !== 'PUT') { await route.continue().catch(() => {}); return; }
      await sleep(1_500);
      await route.continue().catch(() => {});
    });
    const n6 = g.puts.length;
    await tool(g.page, 'r'); await drag(g.page, [b5.x + 650, b5.y + b5.height * 0.5], [b5.x + 720, b5.y + b5.height * 0.56]);
    const onItsWay = await waitFor(() => g.puts.slice(n6).some((b) => (b.elements ?? []).some((e) => e.type === 'rectangle' && !before6.has(e.id))), 6_000);
    check(onItsWay !== null, 'K10: the guest page never sent the drawing made before the close, so the close caught no save');
    const tc = Date.now();
    await fetch(`${local}/api/shares/${shareId}/close`, { method: 'POST', headers: plain, body: '{}' });
    const closed = await g.page.getByText('Bu paylaşım kapandı').first().waitFor({ timeout: 5_000 }).then(() => Date.now() - tc, () => null);
    timings.yetkiClosedFaceMs = closed;
    check(closed !== null, 'K10: the editing guest did not see "Bu paylaşım kapandı" within 5 s');
    await sleep(2_000);
    check(newOf(before6, await ownerBoard(), 'rectangle').length === 0, 'K10: a save on its way when the link closed was written after the close');
    await g.page.unroute('**/__share/board').catch(() => {});
    await g.page.screenshot({ path: join(shots, 'guest-edit-closed-1440-light.png') });
    for (const e of g.errs) findings.push(`guest console @${g.where}: ${e}`);
    await g.ctx.close();

    await o1.page.reload({ waitUntil: 'domcontentloaded' });
    await o1.page.locator('[data-testid="live-share-board"]').first().waitFor({ timeout: 30_000 }).catch(() => {});
    await foldChat(o1.page);
    const top = o1.page.locator('[data-testid="wb-guest-undo"]');
    const offered = await top.waitFor({ timeout: 40_000 }).then(() => true, () => false);
    check(offered, 'K7: the board\'s top row does not offer "Undo guest changes" for the closed link\'s round');
    if (offered) {
      await o1.page.screenshot({ path: join(shots, 'owner-top-undo-1440-light.png') });
      await top.click();
      await o1.page.locator('[data-testid="wb-guest-undo-pop"]').waitFor({ timeout: 5_000 });
      check(await o1.page.locator('[data-testid="wb-guest-undo-pop"] .live-pop__name', { hasText: 'Can' }).count() > 0, 'K7: the top row popover does not name the guest');
      check(await o1.page.getByText(/^today \d\d:\d\d · \d+ shapes?$/).count() > 0, 'K7: the top row popover does not read "today HH:MM · N shapes"');
      await o1.page.screenshot({ path: join(shots, 'owner-top-undo-open-1440-light.png') });
      await o1.page.locator('[data-testid="wb-guest-undo-pop"] button', { hasText: 'Undo all' }).click();
      const gone = await waitFor(async () => !live(await ownerBoard()).some((e) => kept.includes(e.id)), 6_000);
      check(gone !== null, 'K7: Undo from the top row left the closed round\'s ellipse');
      await o1.page.keyboard.press('Escape');
      const hidden = await top.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false);
      check(hidden, 'K7: the top row still offers a round already undone');
    }
  }
  for (const e of o1.errs) findings.push(`owner console @${o1.where}: ${e}`);
  await o1.ctx.close();
  check(named === 1, 'the phone guest did not finish');
}
