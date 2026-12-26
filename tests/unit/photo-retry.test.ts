// Owner 2026-12-26: on a loaded Mac one failed photo load left a member on its drawn figure for good.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PHOTO_RETRY_MS, photoFailed, photoTry, subscribePhotoTries } from '../../dashboard/src/components/agents/photoRetry.js';
import { notePhotoVersions, photoVersionFor } from '../../dashboard/src/components/agents/photoVersions.js';
import { ApiClient, agentPhotoUrl } from '../../dashboard/src/api/client.js';

const SRC = '/api/agents/rota/photo?vault=proj&v=a-1&thumb=256';
const answer = (status: number) => new Response(status === 200 ? '{}' : null, { status });
let off: () => void;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  off = subscribePhotoTries(() => {});
});
afterEach(() => { off(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a photo that failed to load', () => {
  it('is asked again with growing waits, once for all its faces, and drawn when it answers', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('down')).mockResolvedValueOnce(answer(503)).mockResolvedValue(answer(200));
    photoFailed(SRC);
    photoFailed(SRC);
    expect(photoTry(SRC).state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_MS[0]!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_MS[1]!);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(photoTry(SRC).state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_MS[2]!);
    expect(photoTry(SRC)).toEqual({ state: 'ok', tries: 1 });
  });

  it('a real 404 ends it: one question, no loop', async () => {
    fetchMock.mockResolvedValue(answer(404));
    photoFailed(SRC);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(photoTry(SRC).state).toBe('gone');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never sticks: after the last wait it goes on when the server answers again', async () => {
    fetchMock.mockRejectedValue(new TypeError('down'));
    photoFailed(SRC);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(PHOTO_RETRY_MS.length);
    await new ApiClient('proj').get('/agents').catch(() => {});
    fetchMock.mockImplementation(async () => answer(200));
    await new ApiClient('proj').get('/agents');
    await vi.advanceTimersByTimeAsync(0);
    expect(photoTry(SRC).state).toBe('ok');
  });
});

describe('on the phone, the tunnel answering for a Mac it cannot reach', () => {
  const mac = (status: number) => new Response(status === 200 ? '{}' : null, { status, headers: { 'X-Dreamcontext-Surface': 'mac' } });
  let offPhone: () => void;
  let retry: typeof import('../../dashboard/src/components/agents/photoRetry.js');
  let client: typeof import('../../dashboard/src/api/client.js');
  beforeEach(async () => {
    // The surface flag is read once per page: a fresh page, on the phone.
    vi.resetModules();
    vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => 'mac' }), addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible' });
    retry = await import('../../dashboard/src/components/agents/photoRetry.js');
    client = await import('../../dashboard/src/api/client.js');
    offPhone = retry.subscribePhotoTries(() => {});
  });
  afterEach(() => { offPhone(); vi.resetModules(); });

  it.each([404, 502, 530])('its %i never ends a photo: the Mac answering again brings it back', async (edge) => {
    fetchMock.mockImplementation(async () => answer(edge));
    retry.photoFailed(SRC);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(retry.photoTry(SRC).state).toBe('waiting');
    expect(fetchMock).toHaveBeenCalledTimes(PHOTO_RETRY_MS.length);
    await new client.ApiClient('proj').get('/agents').catch(() => {});
    fetchMock.mockImplementation(async () => mac(200));
    await new client.ApiClient('proj').get('/agents');
    await vi.advanceTimersByTimeAsync(0);
    expect(retry.photoTry(SRC).state).toBe('ok');
  });

  it("the Mac's own 404 still ends it", async () => {
    fetchMock.mockImplementation(async () => mac(404));
    retry.photoFailed(SRC);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(retry.photoTry(SRC).state).toBe('gone');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the photo address', () => {
  it('follows the version the lists give, per project; an older server changes nothing', () => {
    notePhotoVersions('proj', 'agent', [{ slug: 'rota', photoVersion: 'a-1' }]);
    expect(agentPhotoUrl('proj', 'rota', photoVersionFor('proj', 'agent', 'rota'))).toBe(SRC);
    expect(photoVersionFor('other', 'agent', 'rota')).toBeUndefined();
    notePhotoVersions('proj', 'agent', [{ slug: 'rota' }]);
    expect(photoVersionFor('proj', 'agent', 'rota')).toBe('a-1');
    notePhotoVersions('proj', 'agent', [{ slug: 'rota', photoVersion: 'b-2' }]);
    expect(photoVersionFor('proj', 'agent', 'rota')).toBe('b-2');
    notePhotoVersions('proj', 'agent', [{ slug: 'rota', photoVersion: null }]);
    expect(photoVersionFor('proj', 'agent', 'rota')).toBeUndefined();
  });
});
