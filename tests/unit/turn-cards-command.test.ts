import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cardsOfCall, openedByCommand, shellParts, turnCardsByAnswer, turnTiles, type TurnItem } from '../../dashboard/src/lib/turnCards.js';
import { sha1Hex } from '../../dashboard/src/lib/sha1.js';
import { phoneShowsOf } from '../../dashboard/src/components/sleepy/super/TurnCardTiles.js';

/** The server's own card id rule (src/lib/super/inbox.ts containerIdFor). */
const idOf = (kind: string, ref: string) => `${kind}-${createHash('sha1').update(ref).digest('hex').slice(0, 12)}`;

const bash = (id: string, command: string, out: string, status = 'done'): TurnItem => ({ kind: 'tool', id, name: 'Bash', input: { command }, status, result: out });
const owner = (id: string, text: string): TurnItem => ({ kind: 'user', id, text });
const text = (id: string, t: string): TurnItem => ({ kind: 'text', id, text: t });

// A Tilki-like turn (owner 2026-12-12, 03:06): the Super filtered the answer through jq, so the
// result names no card whole; the phone showed nothing under "Üç görsel açık".
const D = 'D=_dream_context/tmp/super/detay';
const OPEN = `${D} && dreamcontext super open image $D/canli.png $D/telefon.png "$D/masaustu.png" --titles "Bugün canlıda|Yeni çizim: telefon|Yeni çizim: masaüstü" --present 2>&1`;
const refs = ['_dream_context/tmp/super/detay/canli.png', '_dream_context/tmp/super/detay/telefon.png', '_dream_context/tmp/super/detay/masaustu.png'];
const ids = refs.map((r) => idOf('image', r));

describe('sha1Hex', () => {
  it('matches node crypto, Turkish and long input too', () => {
    for (const s of ['', 'abc', 'öğrenci detayı ş', 'x'.repeat(1000), refs[0]]) {
      expect(sha1Hex(s)).toBe(createHash('sha1').update(s).digest('hex'));
    }
  });
});

describe('shellParts / openedByCommand: the command is the record', () => {
  it('fills variables set earlier on the line and drops quotes', () => {
    const words = shellParts(OPEN).filter((p): p is { word: string | null } => 'word' in p).map((p) => p.word);
    expect(words).toContain(refs[2]);
    expect(words).toContain('Bugün canlıda|Yeni çizim: telefon|Yeni çizim: masaüstü');
  });

  it('names each file card the way the server does, with its title', () => {
    expect(openedByCommand(OPEN)).toEqual([
      { id: ids[0], kind: 'image', ref: refs[0], title: 'Bugün canlıda' },
      { id: ids[1], kind: 'image', ref: refs[1], title: 'Yeni çizim: telefon' },
      { id: ids[2], kind: 'image', ref: refs[2], title: 'Yeni çizim: masaüstü' },
    ]);
  });

  it('never guesses: an unknown variable, $(…), an absolute path or a non-file kind gives nothing', () => {
    expect(openedByCommand('dreamcontext super open image $X/a.png')).toEqual([]);
    expect(openedByCommand('dreamcontext super open image $(ls shots/*.png)')).toEqual([]);
    expect(openedByCommand('dreamcontext super open image /Users/x/a.png')).toEqual([]);
    expect(openedByCommand('dreamcontext super open task some-task')).toEqual([]);
  });

  it('one ref takes --title; flags with values are not refs', () => {
    expect(openedByCommand('cd /p && dreamcontext super open pdf docs/a.pdf --for 1234 --title "Rapor" | jq .')).toEqual([
      { id: idOf('pdf', 'docs/a.pdf'), kind: 'pdf', ref: 'docs/a.pdf', title: 'Rapor' },
    ]);
  });

  it('a ref the server refuses is no card: ./, .., a wrong extension, a backslash', () => {
    for (const ref of ['./a.png', 'a/../b.png', 'a//b.png', 'a.txt', 'a\\\\b.png']) {
      expect(openedByCommand(`dreamcontext super open image ${ref}`)).toEqual([]);
    }
  });

  it('never hangs on \\r, NBSP, Unicode spaces or a BOM', () => {
    for (const ch of ['\r', '\v', '\f', ' ', ' ', '　', '﻿']) {
      const cards = openedByCommand(`dreamcontext super open image a.png${ch}b.png${ch}\n`);
      expect(cards.length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('cardsOfCall: a filtered answer still shows its pictures', () => {
  it('a queued open --present whose answer jq cut to four keys', () => {
    const out = JSON.stringify({ ok: null, presented: null, note: null, queued: { at: 2, of: 2, note: 'In the presentation queue' } });
    const turn = cardsOfCall(bash('t1', `${OPEN} | jq -c '{ok,presented,note,queued}'`, out) as never)!;
    expect(turn.ids).toEqual(ids);
    expect(turn.known[ids[1]].title).toBe('Yeni çizim: telefon');
  });

  it('a shown open --present whose answer kept only presented.cards', () => {
    const out = JSON.stringify({ presented: { cards: ids, layout: 'filmstrip' }, queued: null, view: { mode: 'present', cards: ids } });
    const turn = cardsOfCall(bash('t1', `${OPEN} | jq -c '{presented,queued,view}'`, out) as never)!;
    expect(turn.ids).toEqual(ids);
    expect(Object.keys(turn.known)).toEqual(ids);
  });

  it('an open whose answer was thrown away still counts; a refused one does not', () => {
    expect(cardsOfCall(bash('t1', `${OPEN} > /dev/null && echo ok`, 'ok') as never)!.ids).toEqual(ids);
    const refusedOut = JSON.stringify({ error: 'unknown_file', message: 'no file' });
    expect(cardsOfCall(bash('t1', OPEN, refusedOut) as never)).toBeNull();
    expect(cardsOfCall(bash('t1', OPEN, 'boom', 'error') as never)).toBeNull();
    // A refusal on stderr, through `2>&1 | jq '{presented,queued,view}'`: all nulls, nothing opened.
    const nulls = JSON.stringify({ presented: null, queued: null, view: null });
    expect(cardsOfCall(bash('t1', `${OPEN} | jq -c '{presented,queued,view}'`, nulls) as never)).toBeNull();
  });

  it('the Tilki turn: the answer gets three pictures, the phone draws them as previews', () => {
    const items: TurnItem[] = [
      owner('u1', 'Göster'),
      bash('t1', 'dreamcontext super present --off', JSON.stringify({ view: { mode: 'float' }, window: 'sent' })),
      bash('t2', `${OPEN} | jq -c '{presented,queued,view}'`, JSON.stringify({ presented: { cards: ids }, queued: null, view: { mode: 'present', cards: ids } })),
      text('a1', 'Üç görsel açık.'),
    ];
    const turn = turnCardsByAnswer(items).get('a1')!;
    expect(turn.ids).toEqual(ids);
    // The phone: no stage record, and with one where the cards are gone (closed on the Mac).
    for (const now of [null, { containers: [], groups: [] }]) {
      const shows = phoneShowsOf(turnTiles(turn, now), new Set());
      expect(shows.cards.map((c) => c.path)).toEqual(refs);
      expect(shows.cards.map((c) => c.title)).toEqual(['Bugün canlıda', 'Yeni çizim: telefon', 'Yeni çizim: masaüstü']);
      expect(shows.rest).toEqual([]);
    }
  });
});
