import { describe, expect, it } from 'vitest';
import { BuildContrastReport } from '../contrast';

/**
 * `BuildContrastReport` also runs on hand-built and legacy persisted token maps (PR #7259 review),
 * not only on `Derive()` output. A map written before the filled-control tokens existed
 * (`--mj-brand-primary-active`, `--mj-status-on-*`, `--mj-status-*-hover`) must still produce a
 * report: those pairs are skipped when their tokens are absent, never handed to `ParseHex(undefined)`.
 */
const LEGACY: Record<string, string> = {
  '--mj-brand-primary': '#0076b6',
  '--mj-brand-primary-hover': '#005a8c',
  '--mj-brand-on-primary': '#ffffff',
  '--mj-brand-accent': '#f59e0b',
  '--mj-brand-on-accent': '#0f172a',
  '--mj-bg-surface': '#ffffff',
  '--mj-text-primary': '#0f172a',
  '--mj-text-secondary': '#475569',
  '--mj-text-link': '#0060a0',
  '--mj-text-link-hover': '#004a7c',
};

const FILLED_CONTROL_PAIRS = [
  'text-on-primary (active)',
  'text-on-success',
  'text-on-success (hover)',
  'text-on-warning',
  'text-on-warning (hover)',
  'text-on-error',
  'text-on-error (hover)',
  'text-on-info',
];

describe('BuildContrastReport on a partial (legacy) token map', () => {
  it('does not throw when the filled-control tokens are missing', () => {
    expect(() => BuildContrastReport(LEGACY, LEGACY)).not.toThrow();
  });

  it('skips only the pairs whose tokens are missing and keeps the rest', () => {
    const report = BuildContrastReport(LEGACY, LEGACY);
    const names = report.light.map((c) => c.name);
    for (const skipped of FILLED_CONTROL_PAIRS) expect(names).not.toContain(skipped);
    expect(names).toContain('text-on-primary');
    expect(names).toContain('text-on-primary (hover)');
    expect(names).toContain('text-primary-on-surface');
  });

  it('checks a status pair as soon as both of its tokens are present', () => {
    const withSuccess = { ...LEGACY, '--mj-status-success': '#22c55e', '--mj-status-on-success': '#0f172a' };
    const names = BuildContrastReport(withSuccess, withSuccess).light.map((c) => c.name);
    expect(names).toContain('text-on-success');
    expect(names).not.toContain('text-on-success (hover)');
  });
});
