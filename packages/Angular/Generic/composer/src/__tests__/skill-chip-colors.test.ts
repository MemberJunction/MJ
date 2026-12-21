import { describe, expect, it } from 'vitest';
import { DEFAULT_SKILL_CHIP_COLORS, ResolveSkillChipColors } from '../lib/components/mention/skill-chip-colors';

describe('ResolveSkillChipColors', () => {
  it('uses the success fill and its on-color when the skill has no color', () => {
    expect(ResolveSkillChipColors(undefined)).toEqual(DEFAULT_SKILL_CHIP_COLORS);
    expect(ResolveSkillChipColors(null)).toEqual(DEFAULT_SKILL_CHIP_COLORS);
    expect(ResolveSkillChipColors('   ')).toEqual(DEFAULT_SKILL_CHIP_COLORS);
  });

  it('labels a hex skill color with whichever of white or near-black reads better', () => {
    expect(ResolveSkillChipColors('#24292F')).toEqual({ Background: '#24292F', Label: '#ffffff' });
    expect(ResolveSkillChipColors(' #65A30D ')).toEqual({ Background: '#65A30D', Label: '#0f172a' });
  });

  it('keeps a token color as the fill with the standard on-color (a token cannot be measured here)', () => {
    expect(ResolveSkillChipColors('var(--mj-status-info)')).toEqual({
      Background: 'var(--mj-status-info)',
      Label: DEFAULT_SKILL_CHIP_COLORS.Label,
    });
  });

  it('returns a copy, so a caller cannot change the shared default', () => {
    const colors = ResolveSkillChipColors(undefined);
    colors.Label = 'red';
    expect(DEFAULT_SKILL_CHIP_COLORS.Label).toBe('var(--mj-status-on-success)');
  });
});
