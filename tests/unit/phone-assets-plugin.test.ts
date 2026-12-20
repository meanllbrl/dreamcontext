// telefon-kucuk-paket C5: the build writes the phone's whole-build list into index.html, and the
// service worker reads it back the same way; the page asks once per boot to keep its open.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cssAssetRefs, partNamesFrom, phoneAssetsList, withPhoneAssets, type Manifest,
} from '../../dashboard/vite.phoneAssets';
import { swPhoneList } from '../../src/server/handsfree-sw.js';
import { keepShellMessage } from '../../dashboard/src/components/handsfree/phone/phoneState';

const manifest: Manifest = {
  'index.html': { file: 'assets/index-AAAAAAAA.js', css: ['assets/index-AAAAAAAA.css'], imports: ['_react-RRRRRRRR.js'] },
  '_react-RRRRRRRR.js': { file: 'assets/react-RRRRRRRR.js' },
  'src/entries/phone.tsx': { file: 'assets/phone-PPPPPPPP.js', imports: ['_react-RRRRRRRR.js', '_home-HHHHHHHH.js'], css: ['assets/phone-PPPPPPPP.css'] },
  '_home-HHHHHHHH.js': { file: 'assets/home-HHHHHHHH.js', assets: ['assets/logo-LLLLLLLL.svg'] },
  'src/entries/desk.tsx': { file: 'assets/desk-DDDDDDDD.js', imports: ['_react-RRRRRRRR.js'] },
  'src/parts/chat.ts': { file: 'assets/chat-CCCCCCCC.js', imports: ['_home-HHHHHHHH.js', '_xterm-XXXXXXXX.js'], css: ['assets/chat-CCCCCCCC.css'] },
  '_xterm-XXXXXXXX.js': { file: 'assets/xterm-XXXXXXXX.js' },
  'src/parts/shell.ts': { file: 'assets/shell-SSSSSSSS.js' },
  'src/pages/TasksPage.tsx': { file: 'assets/TasksPage-TTTTTTTT.js' },
};
const css: Record<string, string> = {
  'assets/index-AAAAAAAA.css': '@font-face{src:url(/assets/inter-latin-IIIIIIII.woff2) format("woff2")}',
  'assets/phone-PPPPPPPP.css': '.x{background:url(data:image/png;base64,AAAA)}',
  'assets/chat-CCCCCCCC.css': '.y{background:url(./bubble-BBBBBBBB.png)}',
};

describe('the phone assets list (build side)', () => {
  const list = phoneAssetsList(manifest, ['chat', 'shell'], (f) => css[f] ?? '');

  it('boot = the dispatcher and the phone entry, with their CSS and the files their CSS names', () => {
    expect(list.entry).toBe('/assets/index-AAAAAAAA.js');
    expect(list.boot).toEqual([
      '/assets/index-AAAAAAAA.js', '/assets/index-AAAAAAAA.css', '/assets/react-RRRRRRRR.js',
      '/assets/phone-PPPPPPPP.js', '/assets/phone-PPPPPPPP.css', '/assets/home-HHHHHHHH.js', '/assets/logo-LLLLLLLL.svg',
      '/assets/inter-latin-IIIIIIII.woff2',
    ]);
    expect(list.boot).not.toContain('/assets/desk-DDDDDDDD.js');
  });

  it('each part, chat first, its own closure; pages stay out (they load on use)', () => {
    expect(Object.keys(list.parts)).toEqual(['chat', 'shell']);
    expect(list.parts.chat).toEqual(expect.arrayContaining(['/assets/chat-CCCCCCCC.js', '/assets/xterm-XXXXXXXX.js', '/assets/bubble-BBBBBBBB.png']));
    expect(JSON.stringify(list)).not.toContain('TasksPage');
  });

  it('a part missing from the build fails the build', () => {
    expect(() => phoneAssetsList(manifest, ['chat', 'nope'], () => '')).toThrow(/src\/parts\/nope\.ts/);
  });

  it('the service worker reads back exactly what the build wrote', () => {
    const page = withPhoneAssets('<html><head><script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script></head></html>', list);
    const read = swPhoneList(page)!;
    expect(read.entry).toBe(list.entry);
    expect(read.files).toEqual([...new Set([...list.boot, ...list.parts.chat, ...list.parts.shell])]);
    // Writing twice replaces, never doubles.
    expect(withPhoneAssets(page, list).match(/dc-phone-assets/g)).toHaveLength(1);
  });

  it('css refs: hashed files only, never data: or other sites', () => {
    expect(cssAssetRefs('a{b:url("/assets/x-12345678.woff2")} c{d:url(https://e.com/f.png)} g{h:url(data:x)}')).toEqual(['/assets/x-12345678.woff2']);
  });

  it('PART_NAMES as lib/parts.ts declares it, chat first', () => {
    const names = partNamesFrom(readFileSync(join(__dirname, '../../dashboard/src/lib/parts.ts'), 'utf8'));
    expect(names[0]).toBe('chat');
    expect(names).toEqual(expect.arrayContaining(['chat', 'shell', 'windows', 'deskChrome', 'threads', 'insight', 'appAsk']));
  });
});

describe('the page asks to keep its own open (D5)', () => {
  const doc = (src: string | null) => ({ querySelector: () => (src ? { getAttribute: () => src } : null) }) as unknown as Pick<Document, 'querySelector'>;
  it('a vault open, with its entry', () => {
    expect(keepShellMessage('https://p.example.com/?vault=a&chat=1', doc('/assets/index-AAAAAAAA.js')))
      .toEqual({ type: 'dc-keep', url: 'https://p.example.com/?vault=a&chat=1', entry: '/assets/index-AAAAAAAA.js' });
  });
  it('nothing for another page', () => {
    expect(keepShellMessage('https://p.example.com/', doc(null))).toBeNull();
    expect(keepShellMessage('https://p.example.com/login?t=x', doc(null))).toBeNull();
  });
});
