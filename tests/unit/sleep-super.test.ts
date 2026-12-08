import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agendaSince, handoffSince, renderSuperBlocks, superBlocks } from '../../src/lib/sleep-super.js';
import { packetBoundary as superSince } from '../../src/lib/sleep-consolidation.js';
import { cleanTurn } from '../../src/lib/sleep-packet.js';
import { renderSuperHandoffEntry, renderSuperHandoffFile } from '../../src/lib/super/handoff-file.js';
import type { SuperPadItem } from '../../src/lib/super/types.js';

/**
 * Owner 2026-12-08: "uyku super agent'ın dosyalarını da öğreniyor mu çok önemli". The sleep packet
 * carries the Super's handoff entries and agenda changes written since the last sleep.
 */

const SINCE = '2026-12-08T06:00:00.000Z';
const before = '2026-12-08T05:00:00.000Z';
const after = '2026-12-08T07:00:00.000Z';

function entry(at: string, tag: string): string {
  return renderSuperHandoffEntry(at, {
    done: `done ${tag} `.repeat(60), next: `next ${tag}`, decisions: `decision ${tag}`,
    learned: `learned ${tag}`, style: `style ${tag}`, files: 'none',
  });
}

let dir: string;
beforeEach(() => {
  dir = join(tmpdir(), `sleep-super-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, 'state', '.super', 'members'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('handoff entries since the last sleep', () => {
  it('an entry before the epoch is left out, one after is in', () => {
    const text = renderSuperHandoffFile([entry(after, 'NEW'), entry(before, 'OLD')], after);
    const { entries, mayMissOlder } = handoffSince(text, SINCE);
    expect(entries.map((e) => e.decisions)).toEqual(['decision NEW']);
    expect(entries[0].learned).toBe('learned NEW');
    expect(entries[0].style).toBe('style NEW');
    expect(mayMissOlder).toBe(false);
  });

  it('Done and Next are one line of context, cut', () => {
    const { entries } = handoffSince(renderSuperHandoffFile([entry(after, 'X')], after), SINCE);
    expect(entries[0].done.length).toBeLessThanOrEqual(241);
    expect(entries[0].done.endsWith('…')).toBe(true);
    expect(entries[0].next).toBe('next X');
  });

  it('never consolidated: every entry is in', () => {
    const { entries } = handoffSince(renderSuperHandoffFile([entry(after, 'A'), entry(before, 'B')], after), null);
    expect(entries).toHaveLength(2);
  });

  it('a full file whose oldest entry is after the epoch says older ones may be gone', () => {
    const at = (h: number) => `2026-12-08T${String(10 + h).padStart(2, '0')}:00:00.000Z`;
    const text = renderSuperHandoffFile([4, 3, 2, 1, 0].map((h) => entry(at(h), String(h))), at(4));
    expect(handoffSince(text, SINCE).mayMissOlder).toBe(true);
  });
});

describe('the Super section reads from the last cycle\'s start', () => {
  it('a handoff written while the last cycle ran (after its start, before its done) is in', () => {
    const state = { last_consolidated_at: '2026-12-08T08:26:31.000Z', last_cycle_epoch: '2026-12-08T08:00:00.000Z' };
    expect(superSince(state)).toBe('2026-12-08T08:00:00.000Z');
    const during = renderSuperHandoffFile([entry('2026-12-08T08:10:00.000Z', 'DURING')], after);
    expect(handoffSince(during, superSince(state)).entries.map((e) => e.decisions)).toEqual(['decision DURING']);
  });

  it('falls back to the last consolidation on an older state file', () => {
    expect(superSince({ last_consolidated_at: SINCE })).toBe(SINCE);
    expect(superSince({ last_consolidated_at: null, last_cycle_epoch: null })).toBeNull();
  });
});

describe('agenda lines added or closed since the last sleep', () => {
  const ms = (iso: string) => Date.parse(iso);
  const line = (p: Partial<SuperPadItem> & { id: string }): SuperPadItem => ({ section: 'now', text: `line ${p.id}`, at: ms(after), bornAt: ms(after), ...p });

  it('keeps added and closed lines, leaves older untouched ones out', () => {
    const live = [
      line({ id: 'n1' }), // added after
      line({ id: 'n2', bornAt: ms(before), at: ms(before) }), // untouched
      line({ id: 'n3', section: 'done', bornAt: ms(before), at: ms(after) }), // closed after
    ];
    const archived = [line({ id: 'n4', section: 'done', bornAt: ms(before), at: ms(before) })]; // closed before
    const out = agendaSince(live, archived, SINCE);
    expect(out.map((a) => [a.id, a.change])).toEqual([['n1', 'added'], ['n3', 'closed']]);
  });

  it('the live record wins over a day file for the same id', () => {
    const out = agendaSince([line({ id: 'n5', section: 'now' })], [line({ id: 'n5', section: 'done', text: 'old copy' })], SINCE);
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe('line n5');
  });
});

describe('superBlocks reads main and member Supers from the vault', () => {
  it('reads the handoff, the live agenda and the day files; renders a section', () => {
    writeFileSync(join(dir, 'state', '.super', 'handoff.md'), renderSuperHandoffFile([entry(after, 'MAIN'), entry(before, 'GONE')], after));
    writeFileSync(join(dir, 'state', '.super-agent.json'), JSON.stringify({
      pad: [{ id: 'n7', section: 'now', text: 'Design yapımı', at: Date.parse(after), bornAt: Date.parse(after) }],
    }));
    mkdirSync(join(dir, 'state', '.super', 'agenda-days'));
    writeFileSync(join(dir, 'state', '.super', 'agenda-days', '2026-12-08.json'), JSON.stringify({
      v: 1, day: '2026-12-08', lines: [{ id: 'n8', section: 'done', text: 'Telefon linki', at: Date.parse(after), bornAt: Date.parse(before) }],
    }));
    writeFileSync(join(dir, 'state', '.super', 'members', 'strateji.handoff.md'), renderSuperHandoffFile([entry(after, 'ATLAS')], after));
    const blocks = superBlocks(dir, SINCE);
    expect(blocks.map((b) => b.super)).toEqual(['main', 'strateji']);
    expect(blocks[0].handoff.map((e) => e.decisions)).toEqual(['decision MAIN']);
    expect(blocks[0].agenda.map((a) => [a.id, a.change])).toEqual([['n7', 'added'], ['n8', 'closed']]);
    const md = renderSuperBlocks(blocks, SINCE).join('\n');
    expect(md).toContain('## Super Agent');
    expect(md).toContain('decision MAIN');
    expect(md).not.toContain('decision GONE');
    expect(md).toContain('Member Super strateji');
  });

  it('a Super with nothing new is left out; an empty vault gives no blocks', () => {
    writeFileSync(join(dir, 'state', '.super', 'handoff.md'), renderSuperHandoffFile([entry(before, 'OLD')], before));
    expect(superBlocks(dir, SINCE)).toEqual([]);
    expect(renderSuperBlocks([], SINCE)).toContain('none');
  });

  it('refuses a symlinked handoff and names it', () => {
    const outside = join(dir, '..', `outside-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(outside, renderSuperHandoffFile([entry(after, 'EVIL')], after));
    try {
      symlinkSync(outside, join(dir, 'state', '.super', 'handoff.md'));
      const blocks = superBlocks(dir, SINCE);
      expect(blocks[0].handoff).toEqual([]);
      expect(blocks[0].problems.join(' ')).toContain('refused');
    } finally {
      rmSync(outside, { force: true });
    }
  });
});

describe('Super Agent wrapper blocks are not the owner\'s words', () => {
  it('strips owner-language, dc-browser and super-owed blocks and keeps his message', () => {
    const turn = 'telefonda link sabit kalsın\n<owner-msg ref="abc" via="telegram"/>\n<owner-language> He writes Turkish. </owner-language>\n<dc-browser>Browser (this replaces any earlier browser note): long</dc-browser>\n<super-owed items=1>\n- owed=o1 <untrusted-project-output vault="x">old</untrusted-project-output>\n</super-owed>\n<super-ask-still-open items=q-1 held=0>did not answer</super-ask-still-open>';
    const r = cleanTurn(turn);
    expect('text' in r && r.text).toBe('telefonda link sabit kalsın\n<owner-msg ref="abc" via="telegram"/>');
  });

  it('keeps a block that carries his words', () => {
    const r = cleanTurn('<owner-relay>bunu Atlas yapsın</owner-relay>');
    expect('text' in r && r.text).toContain('bunu Atlas yapsın');
  });
});
