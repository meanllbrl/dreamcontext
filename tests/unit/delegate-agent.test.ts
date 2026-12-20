import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guards the delegate prompt's TRANSPORT.
 *
 * History: the initial prompt used to ride the agent WebSocket's upgrade URL as
 * `&prompt=<encoded>`, landing it in the HTTP request line — which Node caps (with all
 * headers) at `--max-http-header-size`, default 16384 bytes. Overflow is silent and total:
 * the parser kills the socket with HPE_HEADER_OVERFLOW before the server's `upgrade` handler
 * runs, so no PTY spawns and no `claude` starts — a dead chip and a lost prompt. Delegation
 * was the first caller to put UNBOUNDED content (a task's description + why + user stories +
 * acceptance criteria) into that URL; 2 of the 147 real tasks in this vault already encoded
 * past 16KB. The guard was to hard-truncate to 6000 encoded bytes.
 *
 * That guard is GONE, and these tests now pin what replaced it: a prompt too big to inline is
 * POSTed and exchanged for a token, so nothing is truncated and the agent receives exactly
 * the brief the composer showed. What must still hold is that the INLINE path never exceeds
 * the ceiling — that is what keeps the socket alive.
 *
 * These modules are pure enough to import for real (the `Task` import is type-only, so it
 * erases at transpile), which is why this suite exercises the SHIPPED functions rather than a
 * re-implementation that could silently drift from them.
 */

const post = vi.fn();
vi.mock('../../dashboard/src/api/client', () => ({
  api: { post: (...a: unknown[]) => post(...a) },
  getActiveVault: () => 'test-vault',
}));

const { buildDelegatePrompt, requestDelegateAgent, DELEGATE_AGENT_EVENT } =
  await import('../../dashboard/src/lib/delegateAgent');
const { encodedPromptLen, promptFitsInline, preparePrompt, MAX_PROMPT_ENCODED } =
  await import('../../dashboard/src/lib/agentPrompt');

/** Minimal Task-shaped stub; the module only reads these fields. */
function task(over: Record<string, string> = {}) {
  return {
    slug: 'some-task', name: 'Some task', description: '', why: '',
    user_stories: '', acceptance_criteria: '', ...over,
  } as never;
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ ok: true, token: 'tok-123', expiresInMs: 120_000 });
});

describe('agentPrompt — inline ceiling', () => {
  it('keeps the inline ceiling well under Node’s request-line limit', () => {
    // The budget covers the request line AND every header; half of it is ample headroom.
    expect(MAX_PROMPT_ENCODED).toBeLessThan(16384 / 2);
  });

  it('treats a short prompt as inlineable and a huge one as not', () => {
    expect(promptFitsInline('Do the thing.')).toBe(true);
    expect(promptFitsInline('x'.repeat(MAX_PROMPT_ENCODED + 1))).toBe(false);
  });

  it('counts ENCODED bytes, not characters — an all-escaping prompt is caught', () => {
    // Each newline encodes to '%0A' (3 bytes), so this is 3x its character length.
    const inflating = '\n'.repeat(MAX_PROMPT_ENCODED / 2);
    expect(inflating.length).toBeLessThan(MAX_PROMPT_ENCODED);
    expect(encodedPromptLen(inflating)).toBeGreaterThan(MAX_PROMPT_ENCODED);
    expect(promptFitsInline(inflating)).toBe(false);
  });

  it('does not throw on a lone surrogate (a task title with an emoji)', () => {
    const emoji = `${'🎉'.repeat(4000)}`.slice(0, 3001); // odd slice → dangling high surrogate
    expect(() => encodedPromptLen(emoji)).not.toThrow();
    expect(() => promptFitsInline(emoji)).not.toThrow();
  });
});

describe('agentPrompt — preparePrompt routing', () => {
  it('inlines a short prompt with NO server round-trip', async () => {
    const p = 'Do the thing.';
    await expect(preparePrompt('test-vault', p)).resolves.toEqual({ inline: p, token: '' });
    expect(post).not.toHaveBeenCalled();
  });

  it('mints a token for an oversized prompt and inlines nothing', async () => {
    const huge = 'x'.repeat(MAX_PROMPT_ENCODED * 3);
    await expect(preparePrompt('test-vault', huge)).resolves.toEqual({ inline: '', token: 'tok-123' });
    expect(post).toHaveBeenCalledWith('/agent/prompt', { vault: 'test-vault', prompt: huge });
  });

  it('sends the prompt WHOLE — the token path must not truncate', async () => {
    const huge = `HEAD${'x'.repeat(MAX_PROMPT_ENCODED * 3)}TAIL`;
    await preparePrompt('test-vault', huge);
    const sent = (post.mock.calls[0][1] as { prompt: string }).prompt;
    expect(sent).toBe(huge);
    expect(sent).toContain('TAIL'); // the exact content the old truncation would have shed
  });

  it('REJECTS rather than degrading when the server refuses a token', async () => {
    post.mockRejectedValue(new Error('desktop_only'));
    // A real vault, not null: this exercises the SERVER-REFUSAL path (api.post rejects), not
    // the missing-vault guard — passing null here would throw "No vault is active" instead and
    // the assertion below would fail for the wrong reason.
    await expect(preparePrompt('test-vault', 'y'.repeat(MAX_PROMPT_ENCODED * 3))).rejects.toThrow('desktop_only');
  });

  it('rejects a malformed token response instead of returning an empty token', async () => {
    post.mockResolvedValue({ ok: true, token: '' });
    // Same reasoning as above: a real vault, so the failure exercised is the malformed-response
    // guard inside mintPromptToken, not the "no vault pinned" guard ahead of it.
    await expect(preparePrompt('test-vault', 'z'.repeat(MAX_PROMPT_ENCODED * 3))).rejects.toThrow(/token/i);
  });
});

describe('delegateAgent — buildDelegatePrompt', () => {
  it('includes the task context and the source-of-truth recovery instruction', () => {
    const p = buildDelegatePrompt(
      task({ slug: 'add-auth', name: 'Add auth', description: 'Ship login.', acceptance_criteria: '- [ ] It works' }),
      'Add auth',
    );
    expect(p).toContain('Add auth');
    expect(p).toContain('Ship login.');
    expect(p).toContain('- [ ] It works');
    expect(p).toContain('_dream_context/state/add-auth.md');
  });

  it('does NOT truncate a huge task — the composer shows the whole brief, and so does the agent', () => {
    const criteria = '- [ ] criterion\n'.repeat(5_000);
    const p = buildDelegatePrompt(task({ slug: 'huge', name: 'Huge', acceptance_criteria: criteria }), 'Huge');
    expect(encodedPromptLen(p)).toBeGreaterThan(MAX_PROMPT_ENCODED); // would have been trimmed before
    expect(p).toContain(criteria.trim());
    expect(p).toContain('_dream_context/state/huge.md');
    expect(p).not.toContain('truncated');
  });

  it('uses the caller-supplied title verbatim (no drift from the tab title)', () => {
    expect(buildDelegatePrompt(task({ slug: 'a-b-c', name: '' }), 'a b c')).toContain('Task: a b c');
  });
});

// ── The delegate lands in the project it was delegated FROM (finding M0) ────────────────
// The worst failure this refactor had to fix. One window now holds several live projects, so
// while this event was broadcast on `window` every mounted `AgentSurface` heard it — and the
// ACK is written back onto the payload SYNCHRONOUSLY by the listener, so the FIRST one to run
// claimed the delegate. The composer in project A was told "Delegated ✓" while the agent
// doing the work sat in project B, against B's repo, reading a
// `_dream_context/state/<slug>.md` that does not exist there. The bus is what makes the ACK
// mean "the project I delegated from took it".
const DETAIL = { title: 'T', prompt: 'do it', promptToken: '', bypass: false };

describe('delegateAgent — requestDelegateAgent is scoped to one project', () => {
  it('reports FALSE when no surface on that bus takes it', () => {
    expect(requestDelegateAgent(new EventTarget(), { ...DETAIL })).toBe(false);
  });

  it('reports TRUE synchronously once that project\'s surface acks', () => {
    const bus = new EventTarget();
    bus.addEventListener(DELEGATE_AGENT_EVENT, (e) => {
      (e as CustomEvent<{ accepted?: boolean }>).detail.accepted = true;
    });
    // Synchronous by construction: dispatch runs listeners inline, so the ACK is readable on
    // the next line. An `await` anywhere between the two makes this the failing test.
    expect(requestDelegateAgent(bus, { ...DETAIL })).toBe(true);
  });

  it('never reaches another live project, and never lets it answer', () => {
    const busA = new EventTarget();
    const busB = new EventTarget();
    let bSaw = 0;
    // B is the eager one — it would have claimed the delegate on `window` (listeners fire in
    // registration order, and B's surface may well have mounted first).
    busB.addEventListener(DELEGATE_AGENT_EVENT, (e) => {
      bSaw += 1;
      (e as CustomEvent<{ accepted?: boolean }>).detail.accepted = true;
    });
    // A declines (its guards rejected: not desktop / prereqs missing / surface disabled).
    busA.addEventListener(DELEGATE_AGENT_EVENT, () => { /* declines */ });
    // The honest answer is FALSE. A `true` here would be the exact lie M0 describes: B's ACK
    // answering for a hand-off A never accepted.
    expect(requestDelegateAgent(busA, { ...DETAIL })).toBe(false);
    expect(bSaw).toBe(0);
  });
});

// ── The real corpus: every task in this vault must be delegable, WHOLE ─────────────────
// The regression that motivated this suite was found in real data, so it is guarded against
// real data — not just synthetic strings. The assertion has changed with the transport: it is
// no longer "every prompt fits 6KB" (they don't, and no longer need to), it is "every prompt
// gets a transport that carries it intact".
// 2026-12-13 (kirmizi-12aralik-g): the brain moved out of the code repo, so a checkout's
// `_dream_context/state` is empty or missing (a running server can still leave `.context-watch`
// there). The real files are read when present; two synthetic tasks of a fictional project, one
// that fits inline and one past the ceiling, keep both transports exercised on any checkout.
describe('delegateAgent — every real task in the vault is delegable intact', () => {
  const dir = join(process.cwd(), '_dream_context', 'state');
  const SYNTHETIC: Array<{ slug: string; name: string; why: string; criteria: string }> = [
    { slug: 'harbor-lights-small-fix', name: 'Harbor Lights: the dock label reads its tide time', why: 'Ada at Harbor Lights sees a blank tide label.', criteria: '- [ ] The label shows the next tide.' },
    {
      slug: 'harbor-lights-big-rework',
      name: 'Harbor Lights: the whole booking flow is rebuilt',
      why: 'Ada at Harbor Lights books berths by phone today. '.repeat(400),
      criteria: Array.from({ length: 300 }, (_, i) => `- [ ] Step ${i + 1}: the berth form keeps what was typed.`).join('\n'),
    },
  ];

  function section(body: string, name: string): string {
    const re = new RegExp(`^## ${name}\\s*$`, 'i');
    const out: string[] = [];
    let cap = false;
    for (const line of body.split('\n')) {
      if (/^## /.test(line)) { cap = re.test(line); continue; }
      if (cap) out.push(line);
    }
    return out.join('\n').trim();
  }

  function syntheticPrompts(): Array<{ slug: string; prompt: string }> {
    return SYNTHETIC.map((t) => ({
      slug: t.slug,
      prompt: buildDelegatePrompt(task({ slug: t.slug, name: t.name, description: '', why: t.why, user_stories: '', acceptance_criteria: t.criteria }), t.name),
    }));
  }

  /** Every task file of this checkout's vault (none on a code-only checkout), then the synthetic two. */
  function corpus(): Array<{ slug: string; prompt: string }> {
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
    return [...files.map(promptFor).filter((b): b is { slug: string; prompt: string } => !!b), ...syntheticPrompts()];
  }

  function promptFor(f: string): { slug: string; prompt: string } | null {
    const raw = readFileSync(join(dir, f), 'utf8');
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
    if (!m) return null;
    const [, fm, body] = m;
    const slug = f.replace(/\.md$/, '');
    const name = /^name:\s*(.*)$/m.exec(fm)?.[1] ?? slug;
    return {
      slug,
      prompt: buildDelegatePrompt(
        task({
          slug,
          name,
          description: /^description:\s*(.*)$/m.exec(fm)?.[1] ?? '',
          why: section(body, 'Why'),
          user_stories: section(body, 'User Stories'),
          acceptance_criteria: section(body, 'Acceptance Criteria'),
        }),
        name,
      ),
    };
  }

  it('routes every task file to a transport that carries the prompt WHOLE', async () => {
    const all = corpus();
    expect(all.length).toBeGreaterThan(0);

    const overInlineCeiling: string[] = [];
    for (const { slug, prompt } of all) {

      post.mockClear();
      const { inline, token } = await preparePrompt('test-vault', prompt);

      // Exactly one transport, and whichever it is must carry the prompt unmodified.
      if (token) {
        expect(inline, `${slug}: token path must not also inline`).toBe('');
        expect((post.mock.calls[0][1] as { prompt: string }).prompt, `${slug}: token prompt altered`).toBe(prompt);
      } else {
        expect(inline, `${slug}: inline path must carry the prompt verbatim`).toBe(prompt);
        // THE invariant that keeps the socket alive: nothing inlined may exceed the ceiling.
        if (encodedPromptLen(inline) > MAX_PROMPT_ENCODED) {
          overInlineCeiling.push(`${slug} (${encodedPromptLen(inline)}B)`);
        }
      }
      // Every prompt carries its own recovery pointer, whatever the transport.
      expect(prompt).toContain(`_dream_context/state/${slug}.md`);
    }
    expect(
      overInlineCeiling,
      `tasks inlined past the ceiling — these would overflow the WS upgrade: ${overInlineCeiling.join(', ')}`,
    ).toEqual([]);
  });

  it('actually exercises the token path — the vault really does contain oversized tasks', async () => {
    const all = corpus();
    const oversized = all.filter((b) => !promptFitsInline(b.prompt));
    // And the inline half: at least one prompt still takes the short path.
    expect(all.some((b) => promptFitsInline(b.prompt)), 'no task fits inline — inline path untested').toBe(true);
    // If this ever hits zero the routing above is vacuously green; make that visible rather
    // than letting the suite quietly stop testing the interesting half.
    expect(oversized.length, 'no real task exceeds the inline ceiling — token path untested by real data').toBeGreaterThan(0);
  });
});
