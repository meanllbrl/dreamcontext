/**
 * The first-read offer on the main Super stage (plan ilk-acilis C17, S6): the window asks
 * whether the offer is up with a GET, and starts the read with a POST ONLY from the Start
 * reading click: never on mount, reconnect or a timer.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const surface = readFileSync(join(root, 'dashboard/src/components/sleepy/AgentSurface.tsx'), 'utf-8');

describe('first-read offer (C17)', () => {
  it('POSTs first-read from exactly one place, the start handler (click or landing)', () => {
    const posts = surface.match(/ownerPost<[^>]*>\('\/super\/first-read'/g) ?? [];
    expect(posts).toHaveLength(1);
    const handler = surface.split("const startFirstRead = useCallback(async (trigger?: 'landing') => {")[1]?.split('}, [firstReadOut, scopedApi]);')[0] ?? '';
    expect(handler).toContain("scopedApi.ownerPost<{ ok?: boolean; error?: string }>('/super/first-read', trigger === 'landing' ? { trigger: 'landing' } : {})");
    // The landing asks first: no offer up (a project added later, a second landing) sends nothing.
    expect(handler).toContain("if (offer?.pending !== true) { setFirstReadOut(false); return; }");
  });

  it('the handler runs from the button click and from the landing only (K4, N5)', () => {
    // The click: the button's onClick, no trigger.
    expect([...surface.matchAll(/void startFirstRead\(/g)].length).toBe(1);
    expect(surface).toContain('data-testid="first-read-start" disabled={firstReadOut} onClick={() => { void startFirstRead(); }}');
    // The landing: exactly two call sites, both inside the super-landing branch (Super already on, or
    // after the quiet hand-over gave a session). Nothing else (mount, reconnect, timer) calls it.
    const calls = [...surface.matchAll(/startFirstReadRef\.current\('landing'\)/g)].length;
    expect(calls).toBe(2);
    const landing = surface.split("if (startIntentKindRef.current === 'super-landing') {")[1]?.split('const detail: DelegateAgentDetail')[0] ?? '';
    expect([...landing.matchAll(/startFirstReadRef\.current\('landing'\)/g)].length).toBe(2);
    expect(landing).toContain("else void startFirstReadRef.current('landing');");
    expect(surface).toContain('startFirstReadRef.current = startFirstRead;');
  });

  it('the mount effect only GETs the offer', () => {
    const effect = surface.split("scopedApi.ownerGet<{ pending?: boolean }>('/super/first-read')")[0].split('useEffect(() => {').pop() ?? '';
    expect(effect).not.toContain('ownerPost');
    expect(surface).toContain("scopedApi.ownerGet<{ pending?: boolean }>('/super/first-read')");
  });

  it('only the main Super stage carries the hero; a refusal keeps the button and names its reason', () => {
    expect(surface).toContain('emptyHero={isMainSuperStage(cs) ? superHero : undefined}');
    expect(surface).toContain("setFirstReadRefused(FIRST_READ_REASONS.has(code) ? code : 'other')");
    expect(surface).toContain("t(`super.firstRead.refused.${firstReadRefused}`)");
  });

  it('the first-read child tab never claims bypass', () => {
    expect(surface).toContain('const firstRead = args.firstRead === true;');
    expect(surface).toMatch(/spawn\(false, childId, false, 'chat', prepared\.inline, d\.model, true, prepared\.token, false, d\.effort, firstRead, d\.mode, d\.account \?\? ''\)/);
  });
});
