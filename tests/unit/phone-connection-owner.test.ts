// A second server on the same Mac (an agent's `dreamcontext dashboard`) never takes the app's address.
import { describe, it, expect } from 'vitest';
import { ownsPhoneConnection } from '../../src/server/desktop.js';

describe('who may hold the phone connection', () => {
  const env = { DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_PARENT_PID: '42' };
  it('the server the app started, and a trial home; never an inherited DREAMCONTEXT_DESKTOP', () => {
    expect(ownsPhoneConnection(env, 42, '/Users/someone')).toBe(true);
    expect(ownsPhoneConnection(env, 43, '/Users/someone')).toBe(false);
    expect(ownsPhoneConnection({ DREAMCONTEXT_DESKTOP: '1' }, 43, '/Users/someone')).toBe(false);
    expect(ownsPhoneConnection(env, 43, '/tmp/trial')).toBe(true);
    expect(ownsPhoneConnection({}, 42, '/tmp/trial')).toBe(false);
  });
});
