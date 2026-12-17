import { describe, it, expect } from 'vitest';
import { memoryTaggingBrief as briefV1 } from '../../../src/lib/memory-v1/memory-tag-brief.js';
import { memoryTaggingBrief as briefV2 } from '../../../src/cli/commands/memory-tag.js';

// The parity harness found V1 `sleep start` printing V2's tagging line (plan hafiza-v2-ayar C2).
describe('sleep start tagging brief by memory version', () => {
  it('V1 names the two specialists that tag, as 8a99127b4 did', () => {
    const v1 = briefV1('sleep-20261217-abcdef', 4, 10).join('\n');
    expect(v1).toContain('sleep-state tags core and person-file bullets and every rule; sleep-product tags knowledge, feature and pattern files. Give both the run id.');
    expect(v1).not.toContain('sleep coordinator');
  });

  it('V2 names the one sleep coordinator', () => {
    const v2 = briefV2('sleep-20261217-abcdef', 4, 10).join('\n');
    expect(v2).toContain('The sleep coordinator tags');
    expect(v2).not.toContain('sleep-state');
  });

  it('a fully tagged brain gets the same one line in both versions', () => {
    expect(briefV1('r', 0, 10)).toEqual(briefV2('r', 0, 10));
  });
});
