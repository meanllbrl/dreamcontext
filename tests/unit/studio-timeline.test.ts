/**
 * The layer map (plan studio-video C4, criteria 17, 19, 20): parse, layers at a second, a one-line
 * write of hidden | muted | volume | src only on a `drives: true` map, a `src` only under the
 * project's public/ and of the layer's kind.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layerRow, layersAt, parseTimeline, setLayerField, TimelineError } from '../../src/lib/studio/timeline.js';
import { layerState, writeLayerField } from '../../src/lib/studio/layers.js';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

const MAP = {
  version: 1, drives: true, fps: 30, size: [1080, 1920], durationInFrames: 300,
  layers: [
    { id: 'bg', kind: 'video', name: 'Background', from: 0, dur: 300, src: 'bg.mp4' },
    { id: 'title', kind: 'text', name: 'Title', from: 30, dur: 60, text: 'Hello' },
    { id: 'vo', kind: 'audio', role: 'voice', name: 'Voice', from: 0, dur: 300, src: 'vo.mp3' },
    { id: 'music', kind: 'audio', role: 'music', name: 'Music', from: 0, dur: 300, src: 'music.mp3', volume: 0.6 },
    { id: 'whoosh', kind: 'audio', role: 'sfx', name: 'Whoosh', from: 90, dur: 15 },
  ],
};
const text = `${JSON.stringify(MAP, null, 2)}\n`;

describe('parse and read (C4)', () => {
  it('rows and layers at a second', () => {
    const tl = parseTimeline(text);
    expect(tl.layers.map(layerRow)).toEqual(['Video', 'Text', 'Voice', 'Music', 'Sound effects']);
    expect(layersAt(tl, 1500).map((l) => l.id)).toEqual(['bg', 'title', 'vo', 'music']);
    expect(layersAt(tl, 3100).map((l) => l.id)).toEqual(['bg', 'vo', 'music', 'whoosh']);
  });
  it('a broken map says what is wrong', () => {
    expect(() => parseTimeline('{')).toThrow(TimelineError);
    expect(() => parseTimeline('{"version":2}')).toThrow(/version/);
  });
});

describe('the one-line write (criterion 19)', () => {
  it('only that field changes, one line', () => {
    const out = setLayerField(text, 'music', 'volume', 0.3);
    const a = text.split('\n');
    const b = out.split('\n');
    expect(b.length).toBe(a.length);
    expect(a.filter((l, i) => l !== b[i])).toEqual(['      "volume": 0.6']);
  });
  it('a key the layer lacks goes in on one line, and the rest of the file keeps its own formatting', () => {
    const out = setLayerField(text, 'music', 'muted', true);
    const a = text.split('\n');
    const b = out.split('\n');
    expect(b.length).toBe(a.length);
    expect(b.filter((l, i) => l !== a[i])).toHaveLength(1);
    expect(parseTimeline(out).layers.find((l) => l.id === 'music')!.muted).toBe(true);
    // A hand-formatted map: arrays on one line, layers one per line, no trailing newline.
    const hand = '{ "version": 1, "drives": true, "fps": 30, "size": [1080, 1920], "durationInFrames": 90,\n'
      + '  "layers": [\n'
      + '    { "id": "bg", "kind": "video", "name": "Bg", "from": 0, "dur": 90 },\n'
      + '    { "id": "m", "kind": "audio", "name": "M", "from": 0, "dur": 90, "src": "m.mp3", "hidden": false }\n'
      + '  ] }';
    for (const [lid, f, val] of [['m', 'hidden', true], ['bg', 'hidden', true], ['m', 'volume', 0.5], ['m', 'src', 'x/y.mp3']] as const) {
      const o = setLayerField(hand, lid, f, val);
      const ha = hand.split('\n');
      const hb = o.split('\n');
      expect(hb.length).toBe(ha.length);
      expect(hb.filter((l, i) => l !== ha[i])).toHaveLength(1);
      expect((parseTimeline(o).layers.find((l) => l.id === lid) as unknown as Record<string, unknown>)[f]).toEqual(val);
    }
  });
  it('wrong type, other field and drives:false are refused', () => {
    expect(() => setLayerField(text, 'music', 'muted', 'yes')).toThrow(/true or false/);
    expect(() => setLayerField(text, 'music', 'from', 3)).toThrow(/only hidden/);
    expect(() => setLayerField(text, 'music', 'src', '../../etc/passwd')).toThrow(/public/);
    const ro = JSON.stringify({ ...MAP, drives: false }, null, 2);
    expect(() => setLayerField(ro, 'music', 'muted', true)).toThrow(/Ask Claude|ask Claude/);
  });
});

describe('on disk (S1, criterion 20)', () => {
  let w: StudioWorld;
  let home: AssetHome;
  const savedHome = process.env.HOME;
  beforeEach(async () => {
    w = studioWorld();
    process.env.HOME = w.home;
    const p = w.remotion('notch');
    writeFileSync(join(p, 'timeline.json'), text);
    const slug = await createAssetBoard(w.root, { name: 'Notch', kind: 'video', repo: '~remotion', dir: 'notch', composition: 'Main', timeline: 'timeline.json' });
    home = resolveAssetHome(w.root, slug, readAsset(w.root, slug)!.asset as StudioAsset) as AssetHome;
  });
  afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

  it('layer state is writable and Keep muted writes the file', async () => {
    expect(layerState(home, 'notch').view).toBe('writable');
    await writeLayerField(home, 'music', 'muted', true);
    expect(JSON.parse(readFileSync(home.timeline!, 'utf-8')).layers[3].muted).toBe(true);
  });
  it('a new src must be a real file of the layer\'s kind under public/, the old file stays', async () => {
    const pub = join(home.project!, 'public');
    mkdirSync(join(pub, 'studio'), { recursive: true });
    copyFileSync(w.png('p.png'), join(pub, 'studio', 'p.png'));
    await expect(writeLayerField(home, 'music', 'src', 'studio/p.png')).rejects.toThrow(/audio/);
    await expect(writeLayerField(home, 'music', 'src', 'studio/missing.mp3')).rejects.toThrow(/public/);
  });
});
