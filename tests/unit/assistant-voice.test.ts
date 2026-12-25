/**
 * W3 — voice in the dreamcontext Assistant's notch.
 *
 * 1. The Rust hotkey's edges become takes through ONE pure table (`takeKeyAct`) and a
 *    bus the notch emits on; in toggle mode a press nobody acted on is the owner dismissing.
 * 2. The Assistant's voice lexicon carries every REGISTERED project's name (first, so the
 *    budget never drops them) — and a normal vault's lexicon never does.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emitExternalPushToTalk, emitTakeCommand, onExternalPushToTalk, onTakeCommand, takeKeyAct, summonTakeDue, type PushToTalkSignal,
} from '../../dashboard/src/lib/voice/externalPushToTalk';
import type { TakeStatus } from '../../dashboard/src/lib/voice/takeState';
import { onVoiceActivity, publishVoiceActivity, takeStands } from '../../dashboard/src/lib/voice/voiceActivity';

const sig = (edge: PushToTalkSignal['edge'], mode: PushToTalkSignal['mode'], summon = false): PushToTalkSignal => ({ edge, mode, summon });

/** The hotkey on this chat's take, as the composer asks (every cell: `mac-take-bar.test.ts`). */
const hotkey = (s: PushToTalkSignal, owns: boolean, status: TakeStatus) =>
  takeKeyAct({ kind: s.mode, edge: s.edge, key: 'global', summon: s.summon }, { owns, status, by: status === 'none' ? null : 'global' });

describe('hotkey edge → take (takeKeyAct)', () => {
  it('hold: press opens the mic only for the composer that owns the chord', () => {
    expect(hotkey(sig('pressed', 'hold', true), true, 'none')).toBe('start');
    expect(hotkey(sig('pressed', 'hold'), true, 'none')).toBe('start');
    expect(hotkey(sig('pressed', 'hold', true), false, 'none')).toBeNull();
  });

  it('hold: release always stops — even a take still opening, even after ownership moved', () => {
    expect(hotkey(sig('released', 'hold'), false, 'opening')).toBe('stop');
    expect(hotkey(sig('released', 'hold'), true, 'holding')).toBe('stop');
  });

  it('toggle: the summoning press starts, the next press sends, an idle press does nothing', () => {
    expect(hotkey(sig('pressed', 'toggle', true), true, 'none')).toBe('start');
    expect(hotkey(sig('pressed', 'toggle'), true, 'locked')).toBe('stop');
    expect(hotkey(sig('pressed', 'toggle'), true, 'none')).toBeNull();
    expect(hotkey(sig('released', 'toggle'), true, 'locked')).toBeNull();
  });
});

describe('the summoning press waits for the panel (summonTakeDue)', () => {
  // Opening the mic in the press's own tick stalled the notch's resize for seconds (WebKit's
  // audio-session activation holds the webview thread): the hotkey looked dead.
  it('hold: a tap only opens the panel; a press still down when it lands becomes a take', () => {
    expect(summonTakeDue('hold', false, true, true)).toBe(false);
    expect(summonTakeDue('hold', true, true, true)).toBe(true);
  });

  it('toggle: the summoning press starts the take once the panel is open', () => {
    expect(summonTakeDue('toggle', false, true, true)).toBe(true);
  });

  it('never when the panel closed again meanwhile, or a newer press owns the moment', () => {
    expect(summonTakeDue('hold', true, false, true)).toBe(false);
    expect(summonTakeDue('toggle', false, false, true)).toBe(false);
    expect(summonTakeDue('toggle', false, true, false)).toBe(false);
    expect(summonTakeDue('hold', true, true, false)).toBe(false);
  });
});

describe('the notch → composer bus', () => {
  it('reports whether any composer acted, so an unanswered toggle press can dismiss', () => {
    expect(emitExternalPushToTalk(sig('pressed', 'toggle'))).toBe(false);
    const seen: PushToTalkSignal[] = [];
    const off = onExternalPushToTalk((s) => { seen.push(s); return hotkey(s, true, 'none') !== null; });
    expect(emitExternalPushToTalk(sig('pressed', 'toggle', true))).toBe(true);
    expect(emitExternalPushToTalk(sig('pressed', 'toggle'))).toBe(false);
    off();
    expect(emitExternalPushToTalk(sig('pressed', 'toggle', true))).toBe(false);
    expect(seen).toHaveLength(2);
  });
});

describe('the notch and a take that is already there', () => {
  it('a key or button says whether a take was there, so an early key can wait for one', () => {
    expect(emitTakeCommand('lock')).toBe(false);
    const heard: string[] = [];
    const off = onTakeCommand((c) => { heard.push(c); return c !== 'lock'; });
    expect(emitTakeCommand('lock')).toBe(false);
    expect(emitTakeCommand('cancel')).toBe(true);
    off();
    expect(emitTakeCommand('send')).toBe(false);
    expect(heard).toEqual(['lock', 'cancel']);
  });

  it('every face of a take keeps the notch from folding by itself, Undo included; no take does not', () => {
    const at = (face?: 'holding' | 'locked' | 'paused' | 'dropped' | 'none') => takeStands({ vault: 'v', phase: 'idle', elapsed: 0, attempt: 0, error: '', face });
    expect((['holding', 'locked', 'paused', 'dropped'] as const).map(at)).toEqual([true, true, true, true]);
    expect([at('none'), at()]).toEqual([false, false]);
  });

  it('a new face alone reaches the notch', () => {
    const seen: Array<string | undefined> = [];
    const off = onVoiceActivity('faces', (a) => { seen.push(a.face); });
    const a = { vault: 'faces', phase: 'recording' as const, elapsed: 1, attempt: 0, error: '' };
    publishVoiceActivity({ ...a, face: 'holding' });
    publishVoiceActivity({ ...a, face: 'locked' });
    publishVoiceActivity({ ...a, face: 'locked' });
    off();
    expect(seen).toEqual(['holding', 'locked']);
  });
});

describe('the Assistant lexicon knows the registered projects', () => {
  const home = mkdtempSync(join(tmpdir(), 'dc-assistant-voice-'));
  const prevHome = process.env.HOME;
  let buildVoiceLexicon: typeof import('../../src/lib/voice/lexicon').buildVoiceLexicon;
  let clearLexiconCache: () => void;
  let assistantRoot = '';
  const vaultRoot = join(home, 'projects', 'acme', '_dream_context');

  beforeAll(async () => {
    process.env.HOME = home;
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({
      vaults: [
        { name: 'larkspur', path: join(home, 'projects', 'larkspur') },
        { name: 'orbitkit', path: join(home, 'projects', 'orbitkit') },
      ],
    }));
    ({ buildVoiceLexicon, clearLexiconCache } = await import('../../src/lib/voice/lexicon'));
    const { assistantContextRoot } = await import('../../src/lib/assistant/home');
    assistantRoot = assistantContextRoot();
    mkdirSync(join(assistantRoot, 'core'), { recursive: true });
    mkdirSync(join(vaultRoot, 'core'), { recursive: true });
  });
  afterAll(() => {
    process.env.HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('the hidden vault gets every registered project name, first', () => {
    clearLexiconCache();
    const lex = buildVoiceLexicon(assistantRoot).split(' ');
    expect(lex.slice(0, 2)).toEqual(['larkspur', 'orbitkit']);
  });

  it('a normal vault never gets the other projects', () => {
    clearLexiconCache();
    const lex = buildVoiceLexicon(vaultRoot).split(' ');
    expect(lex).not.toContain('larkspur');
    expect(lex).not.toContain('orbitkit');
  });
});
