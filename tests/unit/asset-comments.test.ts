import { describe, it, expect } from 'vitest';
import {
  MIN_DRAG_PX, commentSecond, dragRegion, fitSize, markLeft, onFrame, regionOf, seekTarget, stepTime, storedT, timeLabel, timeMarks, toStage, toVersionPx,
} from '../../dashboard/src/pages/design/studio/assetComments';
import { audible, layerTime, mixLive, needsRealign } from '../../dashboard/src/pages/design/studio/liveMix';
import { changeFields, changingOf } from '../../dashboard/src/pages/design/studio/genChange';

const own = { w: 1080, h: 1920 };
const drawn = { w: 270, h: 480 };

describe('Studio comment geometry', () => {
  it('maps a stage point to version pixels and clamps it inside', () => {
    expect(toVersionPx({ x: 135, y: 240 }, drawn, own)).toEqual({ x: 540, y: 960 });
    expect(toVersionPx({ x: -5, y: 999 }, drawn, own)).toEqual({ x: 0, y: 1920 });
    expect(toVersionPx({ x: 1, y: 1 }, { w: 0, h: 0 }, own)).toEqual({ x: 0, y: 0 });
  });

  it('turns a drag into a region in version pixels, either direction; a short drag is a point', () => {
    expect(dragRegion({ x: 10, y: 20 }, { x: 60, y: 120 }, drawn, own)).toEqual({ x: 40, y: 80, w: 200, h: 400 });
    expect(dragRegion({ x: 60, y: 120 }, { x: 10, y: 20 }, drawn, own)).toEqual({ x: 40, y: 80, w: 200, h: 400 });
    expect(dragRegion({ x: 10, y: 10 }, { x: 10 + MIN_DRAG_PX - 1, y: 12 }, drawn, own)).toBeNull();
  });

  it('draws a box from version pixels, scaling one left on another version size', () => {
    expect(toStage({ x: 40, y: 80, w: 200, h: 400 }, drawn, own)).toEqual({ x: 10, y: 20, w: 50, h: 100 });
    // Left on a half-scale preview (540x960), drawn over the full export.
    expect(toStage({ x: 20, y: 40, w: 100, h: 200 }, drawn, own, { w: 540, h: 960 })).toEqual({ x: 10, y: 20, w: 50, h: 100 });
  });

  it('reads a region only when both sides are there', () => {
    expect(regionOf({ x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(regionOf({ x: 1, y: 2 })).toBeNull();
    expect(regionOf({ x: 1, y: 2, w: 0, h: 4 })).toBeNull();
  });

  it('fits a version in a box keeping its aspect', () => {
    expect(fitSize(own, { w: 1000, h: 480 })).toEqual({ w: 270, h: 480 });
    expect(fitSize({ w: 1920, h: 1080 }, { w: 960, h: 900 })).toEqual({ w: 960, h: 540 });
    expect(fitSize(own, { w: 0, h: 10 })).toEqual({ w: 0, h: 0 });
  });
});

describe('Studio time', () => {
  it('labels seconds', () => {
    expect(timeLabel(0)).toBe('0:00');
    expect(timeLabel(12.43)).toBe('0:12');
    expect(timeLabel(65)).toBe('1:05');
    expect(timeLabel(12.43, true)).toBe('0:12.4');
  });

  it('steps one frame, or a second with Shift, inside the video', () => {
    expect(stepTime(1, 1, { shift: false, fps: 30, duration: 10 })).toBeCloseTo(1 + 1 / 30, 5);
    expect(stepTime(1, -1, { shift: true, fps: 30, duration: 10 })).toBe(0);
    expect(stepTime(0, -1, { shift: false, fps: 30, duration: 10 })).toBe(0);
    expect(stepTime(9.99, 1, { shift: true, fps: 30, duration: 10 })).toBe(10);
  });

  it('places numbered marks for the comments that carry a second, numbered as the list', () => {
    const marks = timeMarks([{ id: 'c1', t: 5000 }, { id: 'c2' }, { id: 'c3', t: 15000 }], 20);
    expect(marks).toEqual([{ id: 'c1', n: 1, t: 5, left: 25 }, { id: 'c3', n: 3, t: 15, left: 75 }]);
    expect(markLeft(30, 20)).toBe(100);
    expect(markLeft(5, 0)).toBeNull();
  });

  it('seeks within a frame of the comment and shows a comment only on its own frame', () => {
    expect(Math.abs(seekTarget(12.345, 30) - 12.345)).toBeLessThanOrEqual(1 / 30);
    expect(onFrame({ t: 12000 }, 12.3)).toBe(true);
    expect(onFrame({ t: 12000 }, 13)).toBe(false);
    expect(onFrame({}, 99)).toBe(true);
  });

  it('crosses seconds and stored ms in one place: the page posts what the server and the agent read', () => {
    expect(storedT(1.533)).toBe(1533);
    expect(storedT(12.4)).toBe(12400);
    expect(storedT(-0.2)).toBe(0);
    expect(commentSecond({ t: 12400 })).toBe(12.4);
    expect(commentSecond({})).toBeUndefined();
    expect(seekTarget(commentSecond({ t: storedT(12.4) })!, 30)).toBeCloseTo(12.4, 5);
  });
});

describe('Studio live mix', () => {
  const none = { muted: new Set<string>(), solo: new Set<string>() };
  it('is live only while a Mute or Solo is pressed', () => {
    expect(mixLive(none)).toBe(false);
    expect(mixLive({ muted: new Set(['music']), solo: new Set() })).toBe(true);
  });
  it('hears the soloed layers only, else every layer not muted', () => {
    const music = { id: 'music' };
    const voice = { id: 'voice' };
    expect(audible(music, { muted: new Set(['music']), solo: new Set() })).toBe(false);
    expect(audible(voice, { muted: new Set(['music']), solo: new Set() })).toBe(true);
    expect(audible(music, { muted: new Set(), solo: new Set(['voice']) })).toBe(false);
    expect(audible(voice, { muted: new Set(), solo: new Set(['voice']) })).toBe(true);
    expect(audible({ id: 'x', muted: true }, { muted: new Set(['y']), solo: new Set() })).toBe(false);
  });
  it('holds a layer on the video clock and puts it back past 80 ms', () => {
    expect(layerTime({ from: 30, dur: 60, trim: 2 }, 1.5, 30)).toBeCloseTo(2.5, 5);
    expect(layerTime({ from: 30, dur: 60 }, 0.5, 30)).toBeNull();
    expect(layerTime({ from: 30, dur: 60 }, 3, 30)).toBeNull();
    expect(needsRealign(1, 1.05)).toBe(false);
    expect(needsRealign(1, 1.1)).toBe(true);
  });
});

describe('Change re-prices a card (criterion 14)', () => {
  const card = { id: 'g1', model: { id: 'nano-banana' }, params: { aspect_ratio: '9:16', num_images: 1 } };
  it('sends the card\'s params only while its own model is the one sent, and always replaces the card', () => {
    const c = changingOf(card);
    expect(changeFields(c, 'nano-banana')).toEqual({ params: { aspect_ratio: '9:16', num_images: 1 }, replaces: 'g1' });
    expect(changeFields(c, 'flux-schnell')).toEqual({ params: {}, replaces: 'g1' });
    expect(changeFields(null, 'flux-schnell')).toEqual({ params: {} });
  });
  it('keeps its own copy of the card\'s params', () => {
    const p = { duration: '6' };
    const c = changingOf({ id: 'g2', model: { id: 'hailuo-02' }, params: p });
    p.duration = '10';
    expect(changeFields(c, 'hailuo-02').params).toEqual({ duration: '6' });
  });
});
