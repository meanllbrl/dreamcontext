/**
 * Mechanical enforcement of `chat-surface.ts`'s own standing rule: "A capability named here
 * that the view doesn't render is worse than one left unnamed." Two directions, both pinned:
 *
 *   1. Every `dream-view` example the briefing shows the agent is actually accepted by the
 *      real client parser (`parseChatActions` → `parseViewBlock`) — a typo or a schema drift
 *      would otherwise ship a briefing that promises a view the app silently drops.
 *   2. Every `type` the client actually understands (`VIEW_TYPES`) is named somewhere in the
 *      briefing — an unnamed type is a capability the agent can never reach.
 *
 * `tests/unit/chat-actions.test.ts` already owns the `BoardCanvas`-removal regression lock
 * (Capability 3, criterion 10) — this file does not duplicate it, only the `dream-view`
 * lockstep the plan assigns to T9.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CHAT_SURFACE_BRIEFING } from '../../src/server/chat-surface.js';
import { parseChatActions } from '../../dashboard/src/components/sleepy/chat/chatActions.js';
import { VIEW_TYPES } from '../../dashboard/src/lib/chatViewSpec.js';
import { fileURLToPath } from 'node:url';

/**
 * B7 (2026-11-12, gece-duzeltme IN-8): the `dream-html` grammar and the `dc-` kit list left the
 * always-on surface briefing for the `draw` skill (`skill-draw/references/chat-html.md`); the
 * briefing keeps the prose-first rule and points there. The kit pins below read that file.
 */
const GRAMMAR = readFileSync(
  join(fileURLToPath(new URL('../../', import.meta.url)), 'skill-draw/references/chat-html.md'), 'utf-8',
);

/** Every fenced ```dream-view block the briefing actually shows the agent, in order. */
function extractViewExamples(briefing: string): string[] {
  const re = /```dream-view\r?\n([\s\S]*?)\r?\n```/g;
  const blocks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(briefing))) blocks.push(m[1]);
  return blocks;
}

describe('CHAT_SURFACE_BRIEFING <-> dream-view parser lockstep', () => {
  const examples = extractViewExamples(CHAT_SURFACE_BRIEFING);

  it('shows at least one dream-view example per type the client understands', () => {
    expect(examples.length).toBeGreaterThan(0);
  });

  it('every dream-view example in the briefing is accepted by the real parser, unmodified', () => {
    for (const json of examples) {
      const fenced = '```dream-view\n' + json + '\n```';
      const result = parseChatActions(fenced);
      expect(result.views.length, `rejected example:\n${json}\nnotices: ${result.notices.join(' | ')}`).toBe(1);
      // A rejected/unknown-type block never reaches `views` — it only ever produces a
      // notice — so a non-empty `views` above already proves the type was recognized. This
      // also checks the block round-trips as the SAME type it was written as.
      const declaredType = (JSON.parse(json) as { type: string }).type;
      expect(result.views[0].type).toBe(declaredType);
    }
  });

  it('every type named in the briefing examples is one parseViewBlock actually accepts', () => {
    const typesInBriefing = examples.map((json) => (JSON.parse(json) as { type: string }).type);
    for (const t of typesInBriefing) {
      expect(VIEW_TYPES as readonly string[], t).toContain(t);
    }
  });

  it('every VIEW_TYPES member is demonstrated somewhere in the briefing', () => {
    const typesInBriefing = new Set(examples.map((json) => (JSON.parse(json) as { type: string }).type));
    // `voice` is retired (2026-12-13): still parsed for old transcripts, never taught.
    for (const t of VIEW_TYPES.filter((x) => x !== 'voice')) {
      expect(typesInBriefing.has(t), `VIEW_TYPES has "${t}" but no briefing example uses it`).toBe(true);
    }
    // Bidirectional: the briefing never demonstrates a type the client doesn't have either.
    expect(typesInBriefing.size).toBe(VIEW_TYPES.length - 1); // minus the retired `voice`
  });

  it('a drawing that is kept goes to the draw skill', () => {
    expect(CHAT_SURFACE_BRIEFING).toContain('A drawing to KEEP (board, Excalidraw file) is the `draw` skill.');
    // …and a drawing in the reply finds its grammar there too.
    expect(CHAT_SURFACE_BRIEFING).toMatch(/load the `draw` skill and read its\s+`references\/chat-html\.md`/);
  });

  it('the fence name itself is named in prose, not just shown in examples', () => {
    expect(CHAT_SURFACE_BRIEFING).toContain('dream-view');
  });

  /**
   * The drop is the shelf's only retirement path, and an agent that is never told about it
   * cannot use it — which is precisely the state the shelf was in when a session's tag line
   * filled up with conditions that had long since been resolved (owner, 2026-08-25). A
   * mechanism whose documentation is optional gets deleted by the next person shortening this
   * prose, so the example is pinned here alongside the rule it teaches.
   */
  /**
   * `agent-thread` is the eighth type and the third DERIVED one, and derived is the whole
   * claim: the agent names its channel, the app reads the file. An example that carried the
   * thread's contents would teach exactly the habit `validateAgentThread` then has to
   * punish — and, worse than a dropped percent, a retyped exchange would look right while
   * being a frozen copy of a synced file. So the example's SHAPE is pinned here, next to the
   * percent rule it mirrored, rather than left to whoever next shortens this prose.
   */
  it('demonstrates agent-thread by NAME only — its contents are read from disk', () => {
    const threads = examples
      .map((json) => JSON.parse(json) as Record<string, unknown>)
      .filter((v) => v.type === 'agent-thread');
    expect(threads.length, 'the briefing demonstrates no agent-thread block at all').toBe(1);
    expect(typeof threads[0].slug, 'the example names no agent').toBe('string');
    for (const key of ['entries', 'text', 'messages']) {
      expect(threads[0][key], `an agent-thread example carries "${key}"`).toBeUndefined();
    }
    // The prose half — the rule that stops the contents being written in the first place.
    expect(CHAT_SURFACE_BRIEFING).toMatch(/never write its entries yourself/i);
  });

  it('demonstrates the pin drop — the only way an agent can retire a stale fact', () => {
    const drops = examples
      .map((json) => JSON.parse(json) as Record<string, unknown>)
      .filter((v) => v.type === 'pin' && v.drop === true);
    expect(drops.length, 'the briefing never shows how to drop a pin').toBe(1);
    // A drop takes an id and nothing else — an example carrying facts would teach the one
    // ambiguous payload `validatePin` then has to resolve by ignoring half of it.
    for (const key of ['facts', 'lede', 'detail']) {
      expect(drops[0][key], `the drop example carries "${key}"`).toBeUndefined();
    }
    // The MECHANISM alone would teach an agent how to retire a pin without telling it why a
    // pin needs retiring. The prose rule is the half that stops the stale tag being created,
    // so it is pinned too — loosely, on the word that carries it, not on a sentence.
    expect(CHAT_SURFACE_BRIEFING).toMatch(/expire/i);
  });
});

/**
 * The SURFACE GATE. `dream-view` is a Chat-view capability and must stay one: the briefing is
 * what tells an agent the fence exists, so it may only ever be appended to a CHAT spawn. A
 * terminal-spawned agent (Claude Code, the legacy Terminal view) that learned about the fence
 * would emit raw JSON in front of the user — the precise failure `chat-surface.ts`'s header
 * calls "worse than one left unnamed".
 *
 * This is pinned mechanically rather than by convention because the leak is silent: nothing
 * fails, the user just sees a JSON blob where an answer should be.
 */
describe('dream-view is surface-gated to the Chat spawn', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const read = (p: string) => readFileSync(join(root, p), 'utf-8');

  it('only the chat route imports the briefing — the terminal route never does', () => {
    expect(read('src/server/routes/agent-chat.ts')).toContain('CHAT_SURFACE_BRIEFING');
    expect(read('src/server/routes/agent-terminal.ts')).not.toContain('CHAT_SURFACE_BRIEFING');
    expect(read('src/server/routes/agent-terminal.ts')).not.toContain('append-system-prompt-file');
  });

  it('no other server route smuggles the briefing into a non-chat spawn', () => {
    const routes = readdirSync(join(root, 'src/server/routes')).filter((f) => f.endsWith('.ts'));
    const carriers = routes.filter((f) => read(join('src/server/routes', f)).includes('CHAT_SURFACE_BRIEFING'));
    expect(carriers, `only agent-chat.ts may carry the briefing, found: ${carriers.join(', ')}`).toEqual(['agent-chat.ts']);
  });

  it('SKILL.md never instructs an agent to emit a view without naming the surface gate', () => {
    const skill = read('skill/SKILL.md');
    if (!skill.includes('dream-view')) return; // capability not mentioned there at all — fine
    // Mentioning it is fine (the dashboard capabilities row describes what the app CAN do);
    // what must never happen is a bare instruction with no surface condition attached.
    expect(
      /SURFACE-GATED|surface briefing|Chat view only/i.test(skill),
      'skill/SKILL.md names dream-view but states no surface gate — a Claude Code or legacy-Terminal agent could emit the fence into a surface that renders it as raw JSON',
    ).toBe(true);
  });
});

describe('CHAT_SURFACE_BRIEFING <-> dc- kit lockstep', () => {
  /**
   * The other half of the same standing rule, for the OTHER vocabulary the briefing owns.
   * A `dream-view` type it names but the client drops renders a notice; a `dc-` class it
   * names but `chat-html-kit.css` does not define renders NOTHING — an unstyled div in the
   * middle of an answer, with no notice and nothing in the console to say why.
   *
   * Only this direction is pinned. The kit deliberately defines more than the briefing
   * lists (`dc-doc--tight`, `dc-card--flat`, `dc-slides`, …): an unnamed class is a
   * capability the agent simply never reaches, which is the safe half of the trade.
   */
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const kitCss = readFileSync(
    join(repo, 'dashboard/src/components/sleepy/chat/chat-html-kit.css'), 'utf-8',
  );
  const KIT = new Set((kitCss.match(/\.dc-[a-z0-9-]+/g) ?? []).map((c) => c.slice(1)));

  /** The briefing writes the vocabulary in shorthand. This is that shorthand, expanded. */
  function expand(token: string): string[] {
    const range = token.match(/^(.*?)(\d+)\.\.(\d+)$/);   // dc-f1..8
    if (range) {
      const out: string[] = [];
      for (let i = Number(range[2]); i <= Number(range[3]); i++) out.push(`${range[1]}${i}`);
      return out;
    }
    const parts = token.split('|');
    const head = parts[0];
    const base = head.includes('--') ? head.slice(0, head.indexOf('--')) : head;
    return [head, ...parts.slice(1).map((p) => (
      // `dc-chip--accent|--good` hangs each modifier off the base; `dc-grid--2|3|4` and
      // `dc-h1|h2|h3` swap the tail of the head for the part.
      p.startsWith('--') ? base + p : head.slice(0, head.length - p.length) + p
    ))];
  }

  /** The canonical class list — the run between "Layout" and the last hover class. */
  function namedClasses(): string[] {
    const from = GRAMMAR.indexOf('Layout `dc-doc');
    const to = GRAMMAR.indexOf('dc-tip-box dc-tip-text`');
    expect(from, 'chat-html.md no longer carries a dc- class list').toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    return GRAMMAR.slice(from, to + 'dc-tip-box dc-tip-text'.length)
      .replace(/[`()]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.startsWith('dc-'))
      .flatMap(expand);
  }

  it('every dc- class the briefing names is defined by the kit', () => {
    const named = namedClasses();
    expect(named.length, 'parsed no classes at all — the expander is broken').toBeGreaterThan(60);
    const missing = [...new Set(named)].filter((c) => !KIT.has(c));
    expect(missing, `named in the briefing, undefined in chat-html-kit.css: ${missing.join(', ')}`)
      .toEqual([]);
  });

  it('names the diagram vocabulary, or the one thing HTML is now FOR is unreachable', () => {
    // The kit's flow became a real diagram engine on 2026-09-11 (owner: "gerçekten bir flow
    // diagram gibi … elementler arasında ok var"): nodes + edges the kit lays out and draws.
    // A kit class no briefing names is a class no agent will ever type — and this is the
    // class the whole prose-first rule points the agent at when a drawing IS warranted.
    const named = new Set(namedClasses());
    for (const c of ['dc-graph', 'dc-node', 'dc-node--decision', 'dc-node--ghost', 'dc-node--bad',
      'dc-edge', 'dc-edge--dashed', 'dc-edge--good', 'dc-doc--hug', 'dc-table-wrap']) {
      expect(named, c).toContain(c);
    }
  });

  it('no longer names the retired flow — a chain is a sentence, and a diagram is dc-graph', () => {
    // `.dc-flow` stays DEFINED (old transcripts render, as a graph with the chain implied)
    // but is not offered: offering it is how the "↓ ↓ ↓ stack of chips" kept coming back.
    expect(namedClasses()).not.toContain('dc-flow');
    expect(namedClasses()).not.toContain('dc-flow-node');
    expect(KIT.has('dc-flow'), 'the kit must keep rendering old transcripts').toBe(true);
  });
});

/**
 * THE DEFAULT IS PROSE (owner, 2026-09-11: "sistem her mesajda … html'i kullanıyor …
 * gerçekten gerektiğinde kullanalım"). The 0.26.0 briefing opened with "Long flat prose is
 * this surface's failure mode" and sent every structured answer into a block; seven
 * screenshots later the verdict was that the blocks were harder to read than the prose
 * they replaced. These pin the inversion so a future edit cannot quietly restore the
 * draw-by-default sentence.
 */
describe('CHAT_SURFACE_BRIEFING — prose first, HTML only where it beats prose', () => {
  it('opens the HTML section with prose as the default, and never calls prose the failure mode', () => {
    expect(CHAT_SURFACE_BRIEFING).toMatch(/## Prose first/);
    expect(CHAT_SURFACE_BRIEFING).toMatch(/Your default is markdown/);
    expect(CHAT_SURFACE_BRIEFING).not.toMatch(/prose is this surface's failure mode/i);
    expect(CHAT_SURFACE_BRIEFING).not.toMatch(/Draw it, don't narrate it/);
  });

  it('names exactly the three things that earn a block: a diagram, an interactive view, a deck', () => {
    const section = CHAT_SURFACE_BRIEFING.slice(
      CHAT_SURFACE_BRIEFING.indexOf('## Prose first'),
      CHAT_SURFACE_BRIEFING.indexOf('## Asking'),
    );
    expect(section).toMatch(/\*\*A diagram\*\*/);
    expect(section).toMatch(/\*\*An interactive view\*\*/);
    expect(section).toMatch(/\*\*A deck\*\*/);
    // …and says what is NOT one, by name, so the rule is checkable against an answer.
    expect(section).toMatch(/Never a block:/);
    for (const not of ['a short answer', 'a 2-4 step chain', 'cards holding paragraphs']) {
      expect(section, not).toContain(not);
    }
    // The deletion test is the operational half of the rule.
    expect(section).toMatch(/delete the block and keep the prose/);
  });

  it('states that a short chain is a sentence and a longer sequence a dc-graph, never a chip row', () => {
    expect(CHAT_SURFACE_BRIEFING).toMatch(/a 2-4 step chain is a sentence/i);
    expect(GRAMMAR).toMatch(/A 2-4 step chain is a sentence/);
    // Owner 2026-11-03: a 13-step journey drawn as wrapped chips was unreadable.
    expect(GRAMMAR).toMatch(/a longer one \(a user journey\) is a\s+\\?`dc-graph\\?` too, never a row of chips/);
    expect(GRAMMAR).toMatch(/only when the node\s+IS that; mixed tones get a one-line legend/);
  });

  it('keeps the kit rule for the page and lets a product mockup wear that product\'s real look', () => {
    expect(GRAMMAR).toMatch(/never your own colors, fonts or spacing/);
    expect(GRAMMAR).toMatch(/That is your page's rule: a mockup of a real\s+product screen copies THAT product's colors, type, radii and frame from its source styles/);
    expect(GRAMMAR).toMatch(/grey boxes only for a wireframe that was asked for/);
  });

  it('shows a dc-graph as THE dream-html example, with edges the kit draws', () => {
    const m = /```dream-html\r?\n([\s\S]*?)\r?\n```/.exec(GRAMMAR);
    expect(m, 'the briefing shows no dream-html example').not.toBeNull();
    const html = m![1];
    expect(html).toContain('class="dc-graph"');
    expect(html).toMatch(/class="dc-edge[^"]*" data-from="[a-z]+" data-to="[a-z]+"/);
    expect(html).toContain('data-label=');
    // Every id an edge names is a node in the same example — the example must itself lay out.
    const ids = new Set([...html.matchAll(/class="dc-node[^"]*" id="([a-z]+)"/g)].map((x) => x[1]));
    for (const [, ref] of html.matchAll(/data-(?:from|to)="([a-z]+)"/g)) expect(ids, ref).toContain(ref);
  });

  it('names the live browser view only as what it is: headless, shown in the chat\'s Browser tab (chat/browserHost.tsx, plan D4)', () => {
    expect(CHAT_SURFACE_BRIEFING).toMatch(/Playwright browser runs headless/);
    expect(CHAT_SURFACE_BRIEFING).toMatch(/watches it live in the Browser tab of this chat's right panel/);
  });

  it('the static browser line is true for every session: it never promises a browser, it points at the per-session note (plan uye-kendi-tarayicisi D9)', () => {
    const line = CHAT_SURFACE_BRIEFING.split('\n').find((l) => l.includes('**Browser**')) ?? '';
    expect(line).toMatch(/Whether this chat has one/);
    expect(line).toContain('<dc-browser>');
    expect(line).not.toMatch(/you have a browser|always has/i);
  });

  it('tells the author never to position nodes — the kit lays out and re-lays', () => {
    expect(GRAMMAR).toMatch(/Never position\s+nodes yourself/);
  });
});

// Criterion 10 ("dashboard/src contains no reference to BoardCanvas") is already asserted by
// `tests/unit/chat-actions.test.ts`'s "BoardCanvas — fully removed (Capability 3, criterion
// 10)" describe block, added alongside the board-fullscreen change itself. Not duplicated here.
