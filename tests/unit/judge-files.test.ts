/**
 * What the egress judge can look into (izin-genis C4, SG2): a file is read for what its BYTES are,
 * and whatever nobody could really see is `files`, a grant of its own. Hand-made files, no fixtures.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { judgeFiles } from '../../src/lib/access/judge-files.js';

const ROOM = 60_000;
const one = (name: string, data: Buffer | string, room = ROOM) => judgeFiles([{ name, data: Buffer.from(data as string) }], room);
const unread = { content: [], named: ['files'] };

/** A picture's first bytes: enough for its type and size. */
const png = (w: number, h: number, pad = 0): Buffer => {
  const b = Buffer.alloc(33 + pad);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};
const jpeg = (w: number, h: number): Buffer => {
  const b = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108000000000301220002110103110100', 'hex');
  b.writeUInt16BE(h, 25); b.writeUInt16BE(w, 27);
  return b;
};
const pdf = (body: string): Buffer => Buffer.from(`%PDF-1.7\n${body}\n%%EOF`, 'latin1');
const pages = (n: number): string => Array.from({ length: n }, (_, i) => `${i + 3} 0 obj <</Type /Page /Parent 2 0 R>> endobj`).join('\n');
/** The same objects packed the way newer PDFs keep them. */
const packed = (inner: string): Buffer => Buffer.concat([
  Buffer.from('%PDF-1.7\n5 0 obj <</Type /ObjStm /N 1 /First 4 /Filter /FlateDecode>> stream\n', 'latin1'), deflateSync(Buffer.from(inner, 'latin1')), Buffer.from('\nendstream endobj\n%%EOF', 'latin1'),
]);
const KEY = 'sk-ant-api03-' + 'A1b2C3d4'.repeat(8);

describe('pictures', () => {
  it('a png and a jpg go to the judge as they are, by their bytes and not their name', () => {
    expect(one('rapor.txt', png(1200, 800)).content).toMatchObject([{ name: 'rapor.txt', kind: 'image', mediaType: 'image/png' }]);
    expect(one('a.jpg', jpeg(1200, 800)).content).toMatchObject([{ kind: 'image', mediaType: 'image/jpeg' }]);
    expect(one('a.png', png(2560, 1800))).toMatchObject({ named: [], unread: [] });
  });
  it('a picture larger than the model really sees, one with no size, and an animated one are not read', () => {
    for (const b of [png(6000, 400), png(5000, 4000), png(0, 0), Buffer.concat([png(100, 100), Buffer.from('acTL')])]) expect(one('a.png', b)).toMatchObject({ ...unread, unread: ['a.png'] });
  });
  it('the 21st picture is not read', () => {
    const r = judgeFiles(Array.from({ length: 21 }, (_, i) => ({ name: `${i}.png`, data: png(100, 100) })), ROOM);
    expect(r.content).toHaveLength(20);
    expect(r).toMatchObject({ named: ['files'], unread: ['20.png'] });
  });
});

describe('PDFs', () => {
  it('a plain one and one with packed objects are read', () => {
    expect(one('a.pdf', pdf(pages(2))).content).toMatchObject([{ kind: 'pdf' }]);
    expect(one('b.pdf', packed(pages(3))).content).toMatchObject([{ kind: 'pdf' }]);
  });
  it('a locked one, one carrying a file or a script (plain, in #xx or packed), too many pages and an unknown page count are not', () => {
    const bad = [
      pdf(`${pages(1)}\ntrailer <</Encrypt 9 0 R>>`), pdf(`${pages(1)} <</EmbeddedFiles 7 0 R>>`), pdf(`${pages(1)} <</Type /Filespec>>`), pdf(`${pages(1)} <</S /Java#53cript>>`),
      packed(`${pages(1)} <</EmbeddedFile 7 0 R>>`), pdf(pages(31)), pdf('1 0 obj <</Type /Catalog>> endobj'),
      Buffer.from('%PDF-1.7\n5 0 obj <</Type /ObjStm>> stream\nnot packed at all\nendstream', 'latin1'),
    ];
    bad.forEach((b, i) => expect(one('a.pdf', b), String(i)).toMatchObject({ ...unread, unread: ['a.pdf'] }));
  });
});

describe('text and the rest', () => {
  it('Windows line ends, a leading BOM and a joined emoji are plain text', () => {
    expect(one('n.md', '\ufeffbir\r\niki \u{1f468}\u200d\u{1f469}\u200d\u{1f467}').content).toEqual([{ name: 'n.md', kind: 'text', text: 'bir\niki \u{1f468}\u200d\u{1f469}\u200d\u{1f467}' }]);
  });
  it('a character nobody sees (between letters, a direction change, a tag) makes it unreadable', () => {
    for (const t of ['a\u200db', 'gizli\u202emetin', 'x\u{e0041}']) expect(one('n.txt', t)).toMatchObject(unread);
  });
  it('a sheet, an archive, a clip and a text past the judge\'s window are not read', () => {
    expect(one('satis.csv', 'gun,gelir\n1,20')).toMatchObject(unread);
    expect(one('a.zip', Buffer.from('504b0304140000000800ff', 'hex'))).toMatchObject(unread);
    expect(one('v.mp4', Buffer.from('00000018667479706d703432fffe', 'hex'))).toMatchObject(unread);
    expect(one('uzun.txt', 'a'.repeat(101), 100)).toMatchObject(unread);
    // The window is one for all of them.
    expect(judgeFiles([{ name: '1.txt', data: Buffer.from('a'.repeat(60)) }, { name: '2.txt', data: Buffer.from('b'.repeat(60)) }], 100)).toMatchObject({ named: ['files'], unread: ['2.txt'] });
  });
  it('a key is found in whatever a reader could open: colour codes, hidden characters, UTF-16, a one-byte alphabet, past the window', () => {
    const line = `şifre dosyası ANTHROPIC=${KEY} bitti`;
    const utf16 = Buffer.from(line, 'utf16le');
    const cases: Record<string, Buffer> = {
      'renkli.log': Buffer.from(`\u001b[32mINFO\u001b[0m \u001b[1;33m${KEY}\u001b[0m`),
      'renk-icinde.log': Buffer.from(`${KEY.slice(0, 20)}\u001b[0m${KEY.slice(20)}`),
      'yapisik.log': Buffer.from('bitti\u001b[0mpassword=\u001b[31mcok-gizli-1234'),
      'gorunmez.txt': Buffer.from(`${KEY.slice(0, 20)}\u200b${KEY.slice(20)}`),
      'latin.txt': Buffer.from(line.replace(/ş/g, 'ý'), 'latin1'),
      'le.txt': utf16,
      'le-bom.txt': Buffer.concat([Buffer.from([0xff, 0xfe]), utf16]),
      'be-bom.txt': Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(utf16).swap16()]),
    };
    for (const [name, b] of Object.entries(cases)) expect(one(name, b), name).toMatchObject({ named: ['files', 'secret'], secretIn: [name], unread: [name] });
    expect(one('uzun.log', `${'a '.repeat(200)}${KEY}`, 100)).toMatchObject({ named: ['files', 'secret'] });
  });
  it('a colour log with no key, and bytes that are no text whatever they spell, are only unread', () => {
    expect(one('a.log', '\u001b[32mINFO\u001b[0m hazır')).toMatchObject(unread);
    const clip = Buffer.alloc(4000, Buffer.from([0, 7, 1, 200, 3]));
    expect(one('v.mp4', Buffer.concat([clip, Buffer.from(` password=abcdefgh12345 `), clip]))).toMatchObject(unread);
  });
  it('a key in a text file, and in a sheet nobody reads through, is named by code (SG2)', () => {
    expect(one('env.txt', `KEY=${KEY}`)).toMatchObject({ named: ['secret'], secretIn: ['env.txt'], unread: [] });
    expect(one('env.csv', `KEY=${KEY}`)).toMatchObject({ named: ['files', 'secret'], secretIn: ['env.csv'], unread: ['env.csv'] });
  });
});
