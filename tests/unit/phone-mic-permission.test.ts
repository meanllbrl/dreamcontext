/**
 * The phone's microphone (owner 2026-12-13: "mikrofon izni tekrar tekrar soruyor ... belki de
 * sen boş yere soruyorsundur").
 *
 * Measured on the iPhone 17 Simulator (iOS 26.5): the page never asks on open; iOS keeps the
 * grant only for one page, and its own Safari > Microphone > Allow setting is what stops the
 * sheet. Two things are the page's: a first track that iOS hands over already ended must be
 * asked for once more (or the take records silence), and the hint about the Safari setting shows
 * only when the page reads `prompt` in the Home Screen app, once per install.
 */

import { describe, it, expect, vi } from 'vitest';
import { openLiveInput, endedOnArrival } from '../../dashboard/src/lib/voice/micInput.js';
import { shouldShowMicHint, readPhoneMicPermission } from '../../dashboard/src/lib/voice/phoneMicHint.js';
import { PHONE_LOG_KINDS, PHONE_LOG_REASONS } from '../../dashboard/src/lib/phoneConnLog.js';
import { MIC } from '../../dashboard/src/lib/voice/useVoiceCapture.js';

class FakeTrack extends EventTarget {
  stopped = false;
  constructor(public readyState: 'live' | 'ended') { super(); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
}
class FakeStream {
  constructor(public track: FakeTrack) {}
  getTracks() { return [this.track]; }
  getAudioTracks() { return [this.track]; }
}

/** getUserMedia hands over the given track states in order (then live ones). */
function devicesHanding(states: Array<'live' | 'ended'>) {
  const opened: FakeStream[] = [];
  const devices = {
    getUserMedia: vi.fn(async () => {
      const s = new FakeStream(new FakeTrack(states[opened.length] ?? 'live'));
      opened.push(s);
      return s as unknown as MediaStream;
    }),
  };
  return { devices, opened };
}

describe('a first track iOS hands over already ended', () => {
  it('is stopped and asked for once more; the take records on the live one', async () => {
    const { devices, opened } = devicesHanding(['ended', 'live']);
    const onEndedOnArrival = vi.fn();
    const input = await openLiveInput(devices, { constraints: MIC, live: () => true, onReplace: () => {}, onEndedOnArrival });
    expect(devices.getUserMedia).toHaveBeenCalledTimes(2);
    expect(onEndedOnArrival).toHaveBeenCalledTimes(1);
    expect(opened[0].track.stopped).toBe(true);
    expect(input!.stream).toBe(opened[1] as unknown as MediaStream);
    input!.close();
    expect(opened[1].track.stopped).toBe(true);
  });

  it('a live first track is used as it is: one request, no re-ask', async () => {
    const { devices } = devicesHanding(['live']);
    const onEndedOnArrival = vi.fn();
    const input = await openLiveInput(devices, { constraints: MIC, live: () => true, onReplace: () => {}, onEndedOnArrival });
    expect(devices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(onEndedOnArrival).not.toHaveBeenCalled();
    input!.close();
  });

  it('re-asks only once: a second dead track goes to the take (its gate names the silence)', async () => {
    const { devices } = devicesHanding(['ended', 'ended']);
    const input = await openLiveInput(devices, { constraints: MIC, live: () => true, onReplace: () => {} });
    expect(devices.getUserMedia).toHaveBeenCalledTimes(2);
    input!.close();
  });

  it('a take released during the re-ask leaves no microphone lit', async () => {
    const { devices, opened } = devicesHanding(['ended', 'live']);
    let live = true;
    devices.getUserMedia.mockImplementationOnce(async () => {
      const s = new FakeStream(new FakeTrack('ended'));
      opened.push(s);
      return s as unknown as MediaStream;
    }).mockImplementationOnce(async () => {
      live = false;
      const s = new FakeStream(new FakeTrack('live'));
      opened.push(s);
      return s as unknown as MediaStream;
    });
    const input = await openLiveInput(devices, { constraints: MIC, live: () => live, onReplace: () => {} });
    expect(input).toBeNull();
    expect(opened.every((s) => s.track.stopped)).toBe(true);
  });

  it('endedOnArrival reads the audio tracks', () => {
    expect(endedOnArrival(new FakeStream(new FakeTrack('ended')) as unknown as MediaStream)).toBe(true);
    expect(endedOnArrival(new FakeStream(new FakeTrack('live')) as unknown as MediaStream)).toBe(false);
  });
});

describe('the Safari microphone hint', () => {
  it('shows only in the Home Screen app, when iOS will ask again, and once', () => {
    expect(shouldShowMicHint({ permission: 'prompt', standalone: true, seen: false })).toBe(true);
    expect(shouldShowMicHint({ permission: 'granted', standalone: true, seen: false })).toBe(false);
    expect(shouldShowMicHint({ permission: 'denied', standalone: true, seen: false })).toBe(false);
    expect(shouldShowMicHint({ permission: 'unknown', standalone: true, seen: false })).toBe(false);
    expect(shouldShowMicHint({ permission: 'prompt', standalone: false, seen: false })).toBe(false);
    expect(shouldShowMicHint({ permission: 'prompt', standalone: true, seen: true })).toBe(false);
  });

  it('reads the permission without asking; an engine with no answer is unknown', async () => {
    const query = vi.fn(async () => ({ state: 'prompt' }));
    expect(await readPhoneMicPermission({ query })).toBe('prompt');
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });
    expect(await readPhoneMicPermission({ query: async () => ({ state: 'granted' }) })).toBe('granted');
    expect(await readPhoneMicPermission({ query: async () => { throw new TypeError('microphone'); } })).toBe('unknown');
    expect(await readPhoneMicPermission({ query: async () => ({ state: 'weird' }) })).toBe('unknown');
    expect(await readPhoneMicPermission(undefined)).toBe('unknown');
  });

  it('the phone log carries the permission and the dead-track re-ask', () => {
    expect(PHONE_LOG_KINDS).toContain('mic');
    for (const r of ['granted', 'prompt', 'denied', 'unknown', 'ended']) expect(PHONE_LOG_REASONS).toContain(r);
  });
});
