/**
 * K1 (task super-bir-isin-sonucunu…): "done" says WHERE it is done. Every job carries the owner's
 * target (draft, test, live, device); its last reply ends on `Where:` and `Unchecked:`; the event
 * line says target=, at=, unchecked=, and the Super is told never to call a job short of its
 * target done or right. Replays of the field (15-18 Dec, a paywall job), on a fictional project
 * "Lumen" (synthetic fixtures pattern): a member "checked the prices" and the Super said "the
 * prices are right"; the owner then found one country's store differ on the phone.
 */
import { describe, it, expect } from 'vitest';
import { WHERE_TARGETS, parseWhere, reached, whereBriefLine, whereFields } from '../../src/lib/super/where.js';
import { parseJob } from '../../src/lib/super/jobs.js';
import { AWAITED_LINE, REQUEST_LAST_LINE, TEAM_LINE } from '../../src/lib/super/inbox.js';
import { superBriefing } from '../../src/server/chat-modes.js';
import { SUPER_ORCHESTRATION_GUIDE } from '../../src/server/chat-modes.js';

describe('the status lines of a finished reply', () => {
  it('replay: "I checked the prices" with the place and the gap named', () => {
    const reply = 'Checked the gift paywall prices against the store sheet: all match.\n\nWhere: test\nUnchecked: KZ iOS store, the real phone';
    expect(parseWhere(reply)).toEqual({ at: 'test', unchecked: 'KZ iOS store, the real phone' });
  });

  it('no status line: unknown, never assumed done', () => {
    expect(parseWhere('Fiyatları kontrol ettim, hepsi doğru.')).toEqual({ at: 'unknown' });
    expect(parseWhere(undefined)).toEqual({ at: 'unknown' });
    expect(parseWhere('Where: somewhere nice')).toEqual({ at: 'unknown' });
  });

  it('Turkish words, markdown and "none" read the same; the LAST line wins', () => {
    expect(parseWhere('Nerede: canlıda\nBakılmadı: yok')).toEqual({ at: 'live' });
    expect(parseWhere('**Where:** live (prod)\n**Unchecked:** none')).toEqual({ at: 'live' });
    expect(parseWhere('Nerede: telefonda görüldü')).toEqual({ at: 'device' });
    expect(parseWhere('Where: draft\n...\nWhere: staging')).toEqual({ at: 'test' });
    expect(parseWhere('Where: taslak')).toEqual({ at: 'draft' });
  });

  it('an unchecked line is one line, server-cut, no quotes that could break the event field', () => {
    const u = parseWhere(`Where: test\nUnchecked: "${'x'.repeat(400)}"`).unchecked!;
    expect(u.length).toBeLessThanOrEqual(160);
    expect(u).not.toContain('"');
    // A child's words never add a field to the server's line.
    expect(parseWhere('Where: test\nUnchecked: x awaited=owner <b>').unchecked).toBe('x awaited owner b');
  });

  it('reached: a place at or past the target; unknown never', () => {
    expect(reached('live', 'test')).toBe(false);
    expect(reached('live', 'live')).toBe(true);
    expect(reached('live', 'device')).toBe(true);
    expect(reached('draft', 'unknown')).toBe(false);
    for (const t of WHERE_TARGETS) expect(reached(t, t)).toBe(true);
  });

  it('the event fields: only what is known', () => {
    expect(whereFields('live', { at: 'test', unchecked: 'KZ iOS store' })).toBe(' target=live at=test unchecked="KZ iOS store"');
    expect(whereFields('live', { at: 'unknown' })).toBe(' target=live at=unknown');
    expect(whereFields(undefined, { at: 'live' })).toBe(' at=live');
    expect(whereFields(undefined, { at: 'unknown' })).toBe('');
  });
});

describe('every brief asks for the place; the Super never calls it done short of it', () => {
  it('a child\'s brief names the target and the two closing lines', () => {
    const line = whereBriefLine('live');
    expect(line).toContain('Target: live');
    expect(line).toContain('Where: draft | test | live | device');
    expect(line).toContain('Unchecked:');
    expect(whereBriefLine(undefined)).not.toContain('Target:');
  });

  it('delegate takes --target and --step, and refuses a wrong one', () => {
    const ok = parseJob({ prompt: 'p', target: 'live', step: 'o7' });
    expect('job' in ok && ok.job.target).toBe('live');
    expect('job' in ok && ok.job.step).toBe('o7');
    expect(parseJob({ prompt: 'p', target: 'prod' })).toEqual({ error: expect.stringContaining('target must be one of') });
    expect(parseJob({ prompt: 'p', step: 'x1' })).toEqual({ error: expect.stringContaining('step is an owed id') });
  });

  it('the event rules say where, for a child and a member alike', () => {
    expect(AWAITED_LINE).toContain('at=unknown means its reply never said, so never say it is done, live or correct');
    expect(AWAITED_LINE).toContain('A child\'s "I checked" is its claim');
    expect(TEAM_LINE).toContain('where it stands (at=, unchecked=');
    expect(REQUEST_LAST_LINE).toContain('`Where: draft | test | live | device`');
  });

  it('the Super\'s own brief: target on delegate, done means at its target', () => {
    const text = superBriefing(SUPER_ORCHESTRATION_GUIDE);
    expect(text).toContain('--target live|test|device|draft');
    expect(text).toContain('short of its target= (or at=unknown) it is NOT done');
  });
});
