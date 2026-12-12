/**
 * A job's brief is the owner's title for it (telefon-ajanda-duzen C4, owner 12 Dec: the phone
 * agenda showed "· develop opus/medium"): the machine fields the Super once appended are dropped
 * where a job is made (parseJob, `super brief`) and where an older one is read (the phone mirror);
 * mode, model and effort stay on the job's own fields.
 */
import { describe, expect, it } from 'vitest';
import { ownerBrief } from '../../src/lib/super/owner-brief.js';
import { parseJob } from '../../src/lib/super/jobs.js';
import { childDigestName } from '../../src/lib/super/phone-mirror.js';

describe('ownerBrief', () => {
  it('drops a trailing " · <mode> <model>/<effort>" and a bare " · <mode>"', () => {
    expect(ownerBrief('Composer ek çipleri yapımı · develop opus/medium')).toBe('Composer ek çipleri yapımı');
    expect(ownerBrief('Fix the title · basic sonnet/low')).toBe('Fix the title');
    expect(ownerBrief('Plan the sheet · plan claude-opus-5-5/xhigh')).toBe('Plan the sheet');
    expect(ownerBrief('Review the branch · review')).toBe('Review the branch');
    expect(ownerBrief('Pick a price · COUNCIL opus/high ')).toBe('Pick a price');
  });
  it('leaves every other text byte-identical (a "·" in the middle, a word that is not a mode)', () => {
    for (const s of ['Ajanda · telefon düzeni', 'Fix · develop opus/medium then ship', 'Ship it · tomorrow', 'develop opus/medium', 'Fix the plan·develop']) {
      expect(ownerBrief(s)).toBe(s);
    }
  });
  it('never empties a title made only of machine fields', () => {
    expect(ownerBrief(' · develop opus/medium')).toBe(' · develop opus/medium');
  });
});

describe('where it applies', () => {
  it('a delegated job keeps his words as brief and title, the mode, model and effort in their fields', () => {
    const r = parseJob({ prompt: 'Build the chips', brief: 'Composer ek çipleri yapımı · develop opus/medium', mode: 'develop', model: 'opus', effort: 'medium' });
    expect('job' in r).toBe(true);
    if (!('job' in r)) return;
    expect(r.job.brief).toBe('Composer ek çipleri yapımı');
    expect(r.job.title).toBe('Composer ek çipleri yapımı');
    expect(r.job).toMatchObject({ mode: 'develop', model: 'opus', effort: 'medium' });
  });
  it('a job stored before the fix reads clean on the phone', () => {
    const name = childDigestName({ containers: [], children: { c1: { brief: 'Composer ek çipleri yapımı · develop opus/medium' } } } as never, 'c1');
    expect(name).toBe('Composer ek çipleri yapımı');
  });
});
