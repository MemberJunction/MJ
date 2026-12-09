import { ReadableLabelOnFill } from '@memberjunction/theme-engine';

/** The fill and label of a skill mention chip or badge. */
export interface SkillChipColorPair {
  /** CSS background value. */
  Background: string;
  /** CSS color value for the chip's label and icon. */
  Label: string;
}

/** The standard skill chip: the success fill under its paired on-color, legible in both themes. */
export const DEFAULT_SKILL_CHIP_COLORS: Readonly<SkillChipColorPair> = {
  Background: 'var(--mj-status-success)',
  Label: 'var(--mj-status-on-success)',
};

/**
 * Resolves the colors of a skill chip from the skill's own accent `Color` (AISkill.Color UX
 * metadata). Used by the composer chip and by the saved-message badge in ng-conversations, so the
 * two always agree.
 *
 * - No color: the standard success fill and its on-color.
 * - A hex color: that fill, labeled white or near-black, whichever reads better on it. The fill is
 *   the same in both themes, so the label is too (MJ#3372; a fixed dark label on `#24292F` was 1.22:1).
 * - Anything else (a `var()` token or a named color): that fill with the standard on-color, because
 *   a token's value cannot be measured here.
 */
export function ResolveSkillChipColors(color: string | null | undefined): SkillChipColorPair {
  const fill = color?.trim();
  if (!fill) return { ...DEFAULT_SKILL_CHIP_COLORS };
  return { Background: fill, Label: ReadableLabelOnFill(fill) ?? DEFAULT_SKILL_CHIP_COLORS.Label };
}
