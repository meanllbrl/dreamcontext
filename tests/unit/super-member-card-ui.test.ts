/**
 * A member stage's own cards in the window (plan r4 K-AC1, K2, K3, G2, G4, R4):
 *  - SuperContainer draws no close control on a member card, and its body is live from medium up
 *    (a click on its switch neither opens it side by side nor starts a drag);
 *  - a small member card is its summary tile; the render prop gets the sub-type;
 *  - the window's own close and its group close leave them (superLayout patch, closableIn);
 *  - the delete dialog's words come from the server's plan: routines by name (by project for a
 *    global member), no undo, a trash copy; in-app only (no window.confirm);
 *  - the routine create on the stage is preset to the member.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyLayoutPatch, patchEchoed } from '../../dashboard/src/components/sleepy/super/superLayout.js';
import { memberEditTarget, instructionsParts, memberRoutines, ownAutomation, plainWords } from '../../dashboard/src/components/sleepy/super/MemberCardBody.js';
import { panelCloseOf } from '../../dashboard/src/components/sleepy/super/GroupPanel.js';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../dashboard/src/components/sleepy/super/${rel}`, import.meta.url)), 'utf8');

describe('member cards in the window', () => {
  it('a close patch naming a member card leaves it and counts as echoed', () => {
    const state = {
      v: 1, containers: [
        { id: 'member-r', kind: 'member', ref: 'routines', shape: 'square', place: 'float' },
        { id: 'insight-a', kind: 'insight', ref: 'a', shape: 'square', place: 'float' },
      ], groups: [], view: { mode: 'float' },
    } as never;
    const next = applyLayoutPatch(state, { closed: ['member-r', 'insight-a'] });
    expect(next.containers.map((c: { id: string }) => c.id)).toEqual(['member-r']);
    expect(patchEchoed(next, { closed: ['member-r', 'insight-a'] })).toBe(true);
    expect(panelCloseOf({ kind: 'member' })).toBeNull();
  });

  it('SuperContainer: no close for a member card, its body is live from medium up, controls are not a drag', () => {
    const src = read('SuperContainer.tsx');
    // Its red light is drawn off (no onClick), never wired to a close.
    expect(src).toMatch(/const closeLight: Light = c\.kind === 'member' \|\| \(props\.remote && c\.kind !== 'agenda'\)\s*\? \{ label: closeLabel \}/);
    // A medium Scorecard is its live tile (one row high): a click on its background opens it side by side.
    expect(src).toMatch(/if \(c\.kind === 'member' && !small && !\(c\.ref === 'scorecard' && SIZE_UNITS\[drawnSize\]\.h === 1\)\) return;/);
    expect(src).toMatch(/data-inert=\{live \? undefined : 'true'\} data-member-card/);
    expect(src).toMatch(/!inFullscreen\(e\.target\) && !onControl\(c, e\.target\)\) props\.onPress/);
    const surface = read('SuperSurface.tsx');
    expect(surface).toMatch(/c\.kind === 'agenda' \|\| c\.kind === 'member'\) continue;/);
    expect(surface).toMatch(/if \(byId\.get\(id\)\?\.kind === 'member'\) return;/);
    expect(surface).toContain("member={c.kind !== 'member' ? undefined\n                : props.member ? props.member.card");
    // The stage modules never import the chat UI: the body is a render prop.
    expect(surface).not.toContain('MemberCardBody');
    expect(src).not.toContain('MemberCardBody');
  });

  it('a floating member card\'s live body takes the pointer (owner 2026-11-05: a routine row did nothing)', () => {
    // Every floating body is inert by CSS (the card is one grab handle); a `data-inert` marker
    // alone does not make a body live. The member's live body gets the agenda's carve-out; a
    // small tile (data-inert) and the head stay the handle. The click itself is measured in a
    // real browser by scripts/verify/member-card-click.mjs.
    const css = read('SuperSurface.css');
    expect(css).toMatch(/\.super-card-frame\[data-where='float'\] \.super-card-body \{ pointer-events: none;/);
    expect(css).toMatch(/\.super-card-frame\[data-where='float'\]\[data-kind='member'\] \.super-card-large:not\(\[data-inert\]\) > \.super-card-large-body \{ pointer-events: auto; \}/);
    expect(read('SuperContainer.tsx')).toMatch(/<div className="super-card-large-body">\{p\.member\?\.\(c\.ref as MemberCardRef/);
  });

  it('Rutinler: an unsplit member\'s own manifest is no row; a split member\'s same-name routine is', () => {
    const r = (slug: string, agent: string) => ({ slug, agent, runKind: 'automation', mode: 'sched', enabled: true, title: slug }) as never;
    const all = [r('ua', 'ua'), r('morning', 'ua'), r('other', 'x')];
    expect(memberRoutines(all, 'ua', true).map((a: { slug: string }) => a.slug)).toEqual(['morning']);
    expect(memberRoutines(all, 'ua', false).map((a: { slug: string }) => a.slug)).toEqual(['ua', 'morning']);
  });

  it('Rutinler: an unsplit member\'s own manifest is reachable as one Edit row (AutomationDialog, no Sil); a split member has none', () => {
    const r = (slug: string, agent: string) => ({ slug, agent, runKind: 'automation', mode: 'sched', enabled: true, title: slug }) as never;
    const all = [r('ua', 'ua'), r('morning', 'ua')];
    expect(ownAutomation(all, 'ua', true)?.slug).toBe('ua');
    expect(ownAutomation(all, 'ua', false)).toBeNull();
    expect(ownAutomation(all, 'nobody', true)).toBeNull();
    const body = read('MemberCardBody.tsx');
    // Edit on its own routine opens that row in the Team window (plan ai-team-alt-ekranlar, Decision 11).
    expect(body).toContain("onEdit({ slug: p.slug, kind: 'own-routine', automation: own.slug })");
    expect(body).toContain('data-testid="member-own-edit"');
  });

  it('every edit button opens in place in the panel, through the edit gate (plan ekip-penceresi-v2, C3)', () => {
    expect(memberEditTarget({ slug: 'ua', kind: 'instructions' })).toEqual({ slug: 'ua', section: 'instructions' });
    expect(memberEditTarget({ slug: 'ua', kind: 'own-routine', automation: 'ua' })).toEqual({ slug: 'ua', section: 'routines', routine: 'ua' });
    expect(memberEditTarget({ slug: 'ua', kind: 'routine' })).toEqual({ slug: 'ua', section: 'routines', routine: 'new' });
    const surface = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/AgentSurface.tsx', import.meta.url)), 'utf8');
    expect(surface).toContain('const startMemberEdit = (edit: MemberEdit) => { if (memberEdit) void memberEdit.start(memberEditTarget(edit)); };');
    expect(surface).not.toContain('requestManageMembers(memberEditRequest');
  });

  it('the body asks in-app; its delete is the Team window\'s dialog, over the window, disabled while it works', () => {
    const body = read('MemberCardBody.tsx');
    expect(body).not.toMatch(/window\.confirm\(|[^.\w]confirm\(/);
    expect(body).toMatch(/data-testid="member-delete" disabled=\{busy \|\| p\.working\}/);
    // The window's Goes / Stays / Instead dialog, drawn at the window's level through WindowLayer
    // (a floating card's clip has contain: strict, and a press inside never arms the card's drag).
    expect(body).toMatch(/<WindowLayer>\s*<DeleteDialog floating slug=\{p\.slug\}/);
    expect(body).not.toContain('deleteDialog(');
    expect(body).not.toContain('MemberEditHost');
    // The member's own unsplit manifest is the member: never a routine row with a Sil.
    expect(body).toContain('memberRoutines((autos.data');
    const dlg = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/aiteam/member/DeleteDialog.tsx', import.meta.url)), 'utf-8');
    expect(dlg).toContain('{ withRoutines: true, dryRun: true }');
    expect(dlg).toContain("className={`tw-scrim2${floating ? ' tw-scrim2--float' : ''}`}");
    expect(dlg).toContain("import '../ManageMembersModal.css';");
  });

  it('"+ New routine" tries the Super chip first and opens the form only when it is refused', () => {
    const body = read('MemberCardBody.tsx');
    expect(body).toContain("const pressNew = () => { if (!p.onNewRoutine?.(t('superStage.member.cards.routineNewChip'))) p.onEdit({ slug: p.slug, kind: 'routine' }); };");
    expect(body.match(/onClick=\{pressNew\}/g)?.length).toBe(2);
    const surface = readFileSync(fileURLToPath(new URL('../../dashboard/src/components/sleepy/AgentSurface.tsx', import.meta.url)), 'utf8');
    expect(surface).toContain('onNewRoutine={(title: string) => newRoutineChip(stageMember, title)}');
    // The chip is the drop's own: the same attachment `askAboutCard` adds, never a new message shape.
    expect(surface).toMatch(/const newRoutineChip = [\s\S]{0,400}return !!card && chipCard\(card, title\);/);
    expect(surface).toMatch(/const askAboutCard = useCallback\(\(id: string, title: string\) => \{\s*if \(chipCard\(id, title\)\) return;/);
  });

  it('Talimatlar: the opening paragraph is the lede, the rest is the body; nothing is said twice or lost', () => {
    const job = 'Sen Defne\'sin, gelir bekçisisin.\nYalnız okursun.\n\n### Önce oku\n- `knowledge/pricing/`\n\nSon cümle burada.';
    const { lede, rest } = instructionsParts(job);
    expect(lede).toBe('Sen Defne\'sin, gelir bekçisisin. Yalnız okursun.');
    expect(rest).toBe('### Önce oku\n- `knowledge/pricing/`\n\nSon cümle burada.');
    // A job that opens with a heading or a list has no lede: all of it is the body.
    expect(instructionsParts('## İş\nOku.')).toEqual({ lede: '', rest: '## İş\nOku.' });
    expect(instructionsParts('- bir\n- iki')).toEqual({ lede: '', rest: '- bir\n- iki' });
    // One paragraph: the lede holds it whole.
    expect(instructionsParts('Tek paragraf.')).toEqual({ lede: 'Tek paragraf.', rest: '' });
    expect(instructionsParts('')).toEqual({ lede: '', rest: '' });
    expect(plainWords('### Başlık\nOku `knowledge/x.md` ve **say**.')).toBe('Başlık Oku knowledge/x.md ve say.');
  });

  it('Talimatlar: a failed or hung read is said with a retry, never "Loading" forever, and never the clipped roster text', () => {
    const src = read('MemberCardBody.tsx');
    const card = src.slice(src.indexOf('function InstructionsCard'), src.indexOf('function SettingsCard'));
    expect(card).not.toContain("t('agents.page.loading')");
    expect(card).toMatch(/detail\.isError \|\| slow \?/);
    expect(card).toContain('data-testid="member-instructions-retry"');
    // A retry restarts the slow-read clock (the query stays pending across a refetch). The hang
    // itself is measured in a real browser by scripts/verify/member-instructions-card.mjs.
    expect(card).toMatch(/\}, \[pending, attempt\]\);/);
    expect(card).toMatch(/const retryRead = \(\) => \{ setSlow\(false\); setAttempt\(\(n\) => n \+ 1\); void detail\.refetch\(\); \};/);
    // The full card reads the job only from the full record (the roster's description is cut at 600).
    expect(card).toMatch(/const job = detail\.data\?\.prompt\?\.trim\(\) \?\? '';/);
    // Edit is the pencil in the card's top row, the identity dialog as before.
    expect(card).toMatch(/className="mcb-ins-top"[\s\S]*data-testid="member-instructions-edit"[\s\S]*mcb-ins-scroll/);
    // Edit asks the Chat surface, which hosts the identity dialog for the page's life (D8).
    expect(card).toContain("const edit = () => p.onEdit({ slug: p.slug, kind: 'instructions' });");
    expect(src).toContain("if (edit.kind === 'instructions') return { slug: edit.slug, section: 'instructions' };");
  });
});

