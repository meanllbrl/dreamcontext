import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomSync } from '../setup/random-sync.js';
import { cleanUp, noNetwork } from '../setup/two-macs.js';

describe('two people at once, at random', () => {
  beforeAll(() => noNetwork(true));
  afterEach(cleanUp);
  // The seed is the story. 13, 31 and 40 once lost a text; more of them: SYNC_SEEDS="100 101 102".
  it.each((process.env.SYNC_SEEDS ?? '1 2 13 31 40').split(' ').map(Number))('seed %i: nothing anybody wrote is lost, no sync goes on failing', async (seed) => {
    const { bad, story } = await randomSync(seed);
    expect(bad, story.join('\n')).toEqual([]);
  }, 120_000);
});
