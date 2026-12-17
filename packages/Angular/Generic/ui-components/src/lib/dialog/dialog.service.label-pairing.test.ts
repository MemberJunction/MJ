import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Label/fill pairing for the buttons `MJDialogService` styles itself (MJ#3372, PR #7259 review).
 *
 * The service ships its own `.mj-btn` rules inside the dialog's style block. Its generic
 * `.mj-btn:hover` (specificity 0,2,0) beats a filled variant's rest rule (0,1,0), so a filled
 * variant with no hover rule of its own turns the neutral hover gray under its own dark on-color:
 * `--mj-status-on-error` on `--mj-bg-surface-hover` is 2.36:1 in dark mode. Every filled variant
 * must therefore carry a hover rule that keeps it on its paired state fill.
 *
 * jsdom resolves neither `:hover` nor custom properties, so this reads the shipped style source.
 */
const FILLED: ReadonlyArray<{ variant: string; hover: string }> = [
  { variant: 'primary', hover: '--mj-brand-primary-hover' },
  { variant: 'danger', hover: '--mj-status-error-hover' },
];

/** Returns the declarations of the `selector { ... }` rule, or throws when it is missing. */
function ruleBody(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
  if (!match) throw new Error(`${selector} not found in dialog.service.ts`);
  return match[1];
}

describe('MJDialogService buttons: a filled variant keeps its paired fill on hover', () => {
  const source = readFileSync(join(__dirname, 'dialog.service.ts'), 'utf8');

  for (const { variant, hover } of FILLED) {
    it(`.mj-btn--${variant}:hover fills with ${hover}`, () => {
      const body = ruleBody(source, `.mj-btn--${variant}:hover`);
      expect(body).toMatch(new RegExp(`background:\\s*var\\(${hover}\\)`));
    });
  }

  it('.mj-btn--danger:hover moves its border with the fill', () => {
    expect(ruleBody(source, '.mj-btn--danger:hover')).toMatch(/border-color:\s*var\(--mj-status-error-hover\)/);
  });
});
