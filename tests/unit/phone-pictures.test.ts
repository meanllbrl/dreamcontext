import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findContainedVaultLogo } from '../../src/lib/vault-logo.js';
import { projectLogoStamp } from '../../src/lib/super/phone-pictures.js';
import { liveLogosOf } from '../../dashboard/src/components/layout/newshell/drawerModel.js';
import { memberPictureUrl, superPictureUrl } from '../../dashboard/src/components/phone/phonePictures.js';

let tmp: string;
let ctx: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'vault-logo-phone-'));
  ctx = join(tmp, '_dream_context');
  mkdirSync(join(ctx, 'assets'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('the logo a phone may be sent', () => {
  it('is the vault\'s own file, told as a stamp', () => {
    writeFileSync(join(ctx, 'assets', 'logo.png'), 'png');
    expect(findContainedVaultLogo(ctx)?.mime).toBe('image/png');
    expect(projectLogoStamp(ctx)).toBeGreaterThan(0);
  });

  it('is absent without one', () => {
    expect(findContainedVaultLogo(ctx)).toBeNull();
    expect(projectLogoStamp(ctx)).toBeUndefined();
  });

  it('never follows a linked file', () => {
    writeFileSync(join(tmp, 'secret'), 'x');
    symlinkSync(join(tmp, 'secret'), join(ctx, 'assets', 'logo.png'));
    expect(findContainedVaultLogo(ctx)).toBeNull();
  });

  it('never follows a linked assets folder', () => {
    rmSync(join(ctx, 'assets'), { recursive: true });
    mkdirSync(join(tmp, 'out'));
    writeFileSync(join(tmp, 'out', 'logo.png'), 'x');
    symlinkSync(join(tmp, 'out'), join(ctx, 'assets'));
    expect(findContainedVaultLogo(ctx)).toBeNull();
  });
});

describe('the phone\'s picture URLs', () => {
  it('asks only for a picture the list was told about', () => {
    expect(superPictureUrl({ logos: { Tilki: 7 } }, 'Tilki')).toContain('/project-logo?vault=Tilki&ts=7');
    expect(superPictureUrl({ logos: { Tilki: 7 } }, 'Other')).toBeNull();
    expect(memberPictureUrl('Tilki', 'muse', 9)).toContain('/agents/muse/photo?vault=Tilki&v=9');
    expect(memberPictureUrl('Tilki', 'muse', undefined)).toBeNull();
  });

  it('drops a wire value that is no stamp', () => {
    expect(liveLogosOf({ logos: { a: 1, b: 'x' } })).toEqual({ a: 1 });
    expect(liveLogosOf({})).toBeUndefined();
  });
});
