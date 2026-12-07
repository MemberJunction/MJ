/**
 * The range predicate the pin derivation uses to keep every pin inside every declared specifier.
 */
import { describe, expect, it } from 'vitest';
import { SatisfiesSpecifier } from '../lib/dev-workspace/semver-range.js';

describe('SatisfiesSpecifier', () => {
  it.each<[string, string, boolean]>([
    ['8.1.1', '^8.1.1', true],
    ['8.0.1', '^8.1.1', false],
    ['9.0.0', '^8.1.1', false],
    ['0.2.5', '^0.2.3', true],
    ['0.3.0', '^0.2.3', false],
    ['0.0.4', '^0.0.3', false],
    ['8.0.9', '~8.0.0', true],
    ['8.1.0', '~8.0.0', false],
    ['8.9.0', '~8', true],
    ['8.0.1', '8.0.1', true],
    ['8.0.2', '8.0.1', false],
    ['8.0.2', '=8.0.1', false],
    ['8.4.0', '8.x', true],
    ['8.4.0', '8', true],
    ['9.0.0', '8.x', false],
    ['1.5.0', '>=1.2.0 <2.0.0', true],
    ['2.0.0', '>=1.2.0 <2.0.0', false],
    ['2.0.0', '>= 1.2.0 < 3', true],
    ['1.2.0', '>1.2', false],
    ['1.3.0', '>1.2', true],
    ['1.2.9', '<=1.2', true],
    ['1.3.0', '<=1.2', false],
    ['1.2.3', '<=1.2.3', true],
    ['2.5.0', '1.x || 2.x', true],
    ['3.0.0', '1.x || 2.x', false],
    ['1.5.0', '1.0.0 - 2.0.0', true],
    ['2.0.1', '1.0.0 - 2.0.0', false],
    ['4.2.0', '*', true],
    ['4.2.0', '', true],
  ])('%s satisfies %s: %s', (version, specifier, expected) => {
    expect(SatisfiesSpecifier(version, specifier)).toBe(expected);
  });

  it.each<[string, string]>([
    ['1.0.0', 'workspace:*'],
    ['1.0.0', 'npm:other@^1'],
    ['1.0.0', 'latest'],
    ['1.0.0-beta.1', '^1.0.0'],
    ['1.0.0', '^1.0.0-beta.1'],
  ])('cannot judge %s against %s', (version, specifier) => {
    expect(SatisfiesSpecifier(version, specifier)).toBeNull();
  });

  it('a readable alternative that matches wins over an unreadable one', () => {
    expect(SatisfiesSpecifier('1.2.0', 'workspace:* || ^1.0.0')).toBe(true);
  });
});
