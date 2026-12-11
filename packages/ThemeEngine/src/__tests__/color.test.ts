import { describe, expect, it } from 'vitest';
import { ContrastRatio, ReadableLabelOnFill } from '../color';

/**
 * `ReadableLabelOnFill` picks the label for a fill that no token pairs with, such as an AI skill's
 * own `Color` (PR #7259 review: a dark label on `#24292F` was 1.22:1). The fill is the same in both
 * themes, so the answer is a property of the fill alone.
 */
const SHIPPED_SKILL_COLORS = [
  '#0891B2', '#0D9488', '#0F766E', '#24292F', '#2563EB', '#334155',
  '#4F46E5', '#65A30D', '#7C3AED', '#B45309', '#DC2626', '#EA580C',
];

describe('ReadableLabelOnFill', () => {
  it('returns white on dark fills and near-black on light fills', () => {
    expect(ReadableLabelOnFill('#24292F')).toBe('#ffffff');
    expect(ReadableLabelOnFill('#334155')).toBe('#ffffff');
    expect(ReadableLabelOnFill('#65A30D')).toBe('#0f172a');
    expect(ReadableLabelOnFill('#fde047')).toBe('#0f172a');
  });

  it('accepts 3-digit hex and surrounding whitespace', () => {
    expect(ReadableLabelOnFill(' #000 ')).toBe('#ffffff');
    expect(ReadableLabelOnFill('#fff')).toBe('#0f172a');
  });

  it('returns null for anything that is not a hex color (a token, a name, an empty value)', () => {
    expect(ReadableLabelOnFill('var(--mj-status-success)')).toBeNull();
    expect(ReadableLabelOnFill('rebeccapurple')).toBeNull();
    expect(ReadableLabelOnFill('')).toBeNull();
  });

  it('gives every shipped skill color the better of the two labels, at least 4.5:1 where either label can', () => {
    for (const fill of SHIPPED_SKILL_COLORS) {
      const label = ReadableLabelOnFill(fill);
      expect(label, fill).not.toBeNull();
      const best = Math.max(ContrastRatio('#ffffff', fill), ContrastRatio('#0f172a', fill));
      expect(ContrastRatio(label as string, fill), fill).toBe(best);
      expect(best, fill).toBeGreaterThanOrEqual(4.5);
    }
  });
});
