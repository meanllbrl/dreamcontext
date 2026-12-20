/**
 * The phone's one bottom sheet behaves like an iOS sheet (telefon-akici 10, "bu bilgisayar ayarı
 * kaymıyor açılıyor ve o şekilde kalıyor"): a released drag closes on a long pull or a flick and
 * springs back otherwise; an upward pull only gives a little.
 */
import { describe, expect, it } from 'vitest';
import { sheetOffset, sheetRelease } from '../../dashboard/src/components/sleepy/super/PhoneSheet';

describe('PhoneSheet drag release', () => {
  it('a short slow pull springs back; a long one closes', () => {
    expect(sheetRelease(40, 0.1, 400)).toBe('back');
    expect(sheetRelease(100, 0.1, 400)).toBe('close'); // a quarter of 400
  });

  it('a tall sheet closes past 140 px, never needing half the screen', () => {
    expect(sheetRelease(139, 0.1, 800)).toBe('back');
    expect(sheetRelease(140, 0.1, 800)).toBe('close');
  });

  it('a flick closes from a short distance; an upward release or none never closes', () => {
    expect(sheetRelease(20, 0.8, 600)).toBe('close');
    expect(sheetRelease(4, 2, 600)).toBe('back');
    expect(sheetRelease(0, 3, 600)).toBe('back');
    expect(sheetRelease(-50, -1, 600)).toBe('back');
  });

  it('the sheet follows the finger down 1:1 and gives at most 24 px upward', () => {
    expect(sheetOffset(0)).toBe(0);
    expect(sheetOffset(73)).toBe(73);
    expect(sheetOffset(-4)).toBe(-4);
    expect(sheetOffset(-10_000)).toBe(-24);
  });
});
