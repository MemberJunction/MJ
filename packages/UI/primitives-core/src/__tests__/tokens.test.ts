import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BuildCrossPlatformTokensDocument,
  CompileTokensCssFromScss,
  FormatTokensJson,
  GenerateCoreTokensTs,
} from '../catalog/index.js';
import {
  MJ_CONTROL_HEIGHTS,
  MJ_ICON_SIZES,
  MJ_RADII,
  MJ_RESOLVED_TOKENS_DARK,
  MJ_RESOLVED_TOKENS_LIGHT,
  MJ_SPACING,
  MJ_TOKENS_COARSE_POINTER,
  MJ_TOKENS_DARK,
  MJ_TOKENS_LIGHT,
  MJ_TYPOGRAPHY,
} from '../core/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sourceTokensScssPath = resolve(pkgRoot, '..', '..', 'Angular', 'Generic', 'shared', 'src', 'lib', '_tokens.scss');

describe('Cross-platform design token parity (_tokens.scss -> styles/tokens.css <-> catalog/tokens.json <-> src/core/tokens.ts)', () => {
  const sourceTokensScss = readFileSync(sourceTokensScssPath, 'utf8');
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const committedTokensJsonText = readFileSync(resolve(pkgRoot, 'catalog', 'tokens.json'), 'utf8');
  const committedCoreTokensTs = readFileSync(resolve(pkgRoot, 'src', 'core', 'tokens.ts'), 'utf8');

  it('compiles styles/tokens.css from _tokens.scss and generates catalog/tokens.json and src/core/tokens.ts deterministically byte-for-byte', () => {
    expect(CompileTokensCssFromScss(sourceTokensScss)).toBe(tokensCss);
    const doc = BuildCrossPlatformTokensDocument(tokensCss);
    expect(FormatTokensJson(doc)).toBe(committedTokensJsonText);
    expect(GenerateCoreTokensTs(doc)).toBe(committedCoreTokensTs);
  });

  it('reserves xs (28px) desktop control height and 44px coarse pointer touch targets', () => {
    expect(MJ_TOKENS_LIGHT['--mj-control-height-xs']).toBe('28px');
    expect(MJ_CONTROL_HEIGHTS.desktop).toEqual({ lg: 52, md: 40, sm: 32, xs: 28 });
    expect(MJ_CONTROL_HEIGHTS.coarse).toEqual({ lg: 52, md: 44, sm: 44, xs: 44 });
    expect(MJ_TOKENS_COARSE_POINTER['--mj-control-height-xs']).toBe('44px');
  });

  it('exports Montserrat typography, resolved sRGB light/dark colors, icon sizes, spacing, and radii without timestamps', () => {
    expect(MJ_TOKENS_LIGHT['--mj-font-family']).toContain("'Montserrat'");
    expect(MJ_ICON_SIZES).toEqual({ lg: 24, md: 20, sm: 16, xl: 32, xs: 12 });
    expect(MJ_SPACING['4']).toBe(16);
    expect(MJ_RADII.pill).toBe(9999);
    expect(MJ_TYPOGRAPHY.sizes.base).toBe(16);
    expect(MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface']).toBe('#ffffff');
    expect(MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface']).toBe('#1e293b');
    expect(MJ_TOKENS_DARK['--mj-brand-primary']).toBe('var(--mj-color-brand-400)');
    expect(MJ_RESOLVED_TOKENS_DARK['--mj-brand-primary']).toBe('#2699cc');
    expect(MJ_RESOLVED_TOKENS_LIGHT['--mj-text-inverse']).toBe('#ffffff');
    expect(MJ_RESOLVED_TOKENS_DARK['--mj-text-inverse']).toBe('#0f172a');
    expect(committedTokensJsonText).not.toMatch(/generatedAt|timestamp|createdAt/i);
  });
});
