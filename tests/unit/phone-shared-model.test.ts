// The chat info sheet's Shared list (plan pwa-liquid-glass C2b, D24): pure, from the loaded items.
import { describe, expect, it } from 'vitest';
import { linkableUrl, sharedOf } from '../../dashboard/src/components/phone/sharedModel.js';

describe('sharedOf', () => {
  const items = [
    { kind: 'user', id: 'u1', ts: 1, text: 'look at this ![shot](tmp/a.png)' },
    { kind: 'text', id: 't1', ts: 2, text: 'Here: `docs/plan.md` and `tmp/demo.mp4`, see https://example.com/page. Also [x](javascript:alert(1)) and data:text/html,hi' },
    { kind: 'text', id: 't2', ts: 3, text: '```present\ntmp/b.png\nreport.pdf\n```\nlocal http://localhost:5173/x and http://evil.test/ and file:///etc/passwd' },
    { kind: 'user', id: 'u2', ts: 4, text: 'voice words', voiceTake: { ref: 'take-1' } },
    { kind: 'tool', id: 'x', ts: 5, text: 'https://ignored.example' },
  ];
  const s = sharedOf(items);

  it('media: pictures and clips, newest first', () => {
    expect(s.media.map((e) => e.value)).toEqual(['tmp/b.png', 'tmp/demo.mp4', 'tmp/a.png']);
  });

  it('files: other paths the answers named', () => {
    expect(s.files.map((e) => e.value)).toEqual(['report.pdf', 'docs/plan.md']);
  });

  it('voice: the owner\'s voice messages', () => {
    expect(s.voice.map((e) => e.itemId)).toEqual(['u2']);
  });

  it('links: only https and loopback http; javascript:, data:, file: and other http stay text', () => {
    expect(s.links.map((e) => e.value)).toEqual(['http://localhost:5173/x', 'https://example.com/page']);
  });

  it('linkableUrl', () => {
    expect(linkableUrl('https://a.b')).toBe(true);
    expect(linkableUrl('http://127.0.0.1:1/')).toBe(true);
    expect(linkableUrl('javascript:alert(1)')).toBe(false);
    expect(linkableUrl('data:text/html,x')).toBe(false);
    expect(linkableUrl('file:///etc/passwd')).toBe(false);
    expect(linkableUrl('http://evil.test')).toBe(false);
  });

  it('nothing loaded: four empty lists', () => {
    expect(sharedOf([])).toEqual({ media: [], files: [], voice: [], links: [] });
  });
});
