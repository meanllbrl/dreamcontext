/**
 * A report page fits its frame's width (owner 2026-12-17): every report srcdoc, the dashboard's and
 * the server mirror's, carries the fit bridge. Its layout behaviour is measured in a real browser.
 */
import { describe, it, expect } from 'vitest';
import { FIT_WIDE_ATTR, FIT_WIDE_BRIDGE } from '../../dashboard/src/lib/fitWide.js';
import { buildReportSrcdoc } from '../../dashboard/src/lib/reportSrcdoc.js';
import { buildReportSrcdocServer } from '../../src/lib/telegram/chat-kit.js';

describe('the fit bridge rides with every report page', () => {
  it('the dashboard report srcdoc and the server mirror carry it', () => {
    expect(buildReportSrcdoc('<p>x</p>', {}, 'light')).toContain(FIT_WIDE_BRIDGE);
    expect(buildReportSrcdocServer('<p>x</p>', {}, 'light')).toContain(FIT_WIDE_BRIDGE);
  });

  it('puts back what it set before measuring again, and leaves sideways scrollers alone', () => {
    expect(FIT_WIDE_BRIDGE).toContain(`'${FIT_WIDE_ATTR}'`);
    expect(FIT_WIDE_BRIDGE).toMatch(/removeAttribute\(ATTR\)[\s\S]*walk\(document\.body/);
    expect(FIT_WIDE_BRIDGE).toContain('(auto|scroll|hidden|clip)');
  });

  it('is valid script', () => {
    expect(() => new Function(FIT_WIDE_BRIDGE)).not.toThrow();
  });
});
