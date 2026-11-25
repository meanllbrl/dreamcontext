import { describe, it, expect } from 'vitest';
import { TG_UPLOAD_MAX_BYTES } from '../../src/lib/telegram/contract.js';
import { REQUEST_MAX_BYTES } from '../../src/server/telegram/pictures.js';
import { ROOM_FILES_MAX_BYTES } from '../../src/server/telegram/room-agent.js';

describe('one Telegram send limit', () => {
  it('is 49 MB, just under the Bot API 50 MB, and every send path reads the same constant', () => {
    expect(TG_UPLOAD_MAX_BYTES).toBe(49 * 1024 * 1024);
    expect(TG_UPLOAD_MAX_BYTES).toBeLessThan(50 * 1024 * 1024);
    expect(REQUEST_MAX_BYTES).toBe(TG_UPLOAD_MAX_BYTES);
    expect(ROOM_FILES_MAX_BYTES).toBe(TG_UPLOAD_MAX_BYTES);
  });
});
