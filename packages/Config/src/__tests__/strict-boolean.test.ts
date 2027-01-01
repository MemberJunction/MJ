import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ParseStrictBoolean, StrictBoolean } from '../strict-boolean';

describe('ParseStrictBoolean', () => {
  it('returns undefined for undefined, null, empty, and whitespace-only strings', () => {
    expect(ParseStrictBoolean(undefined)).toBeUndefined();
    expect(ParseStrictBoolean(null)).toBeUndefined();
    expect(ParseStrictBoolean('')).toBeUndefined();
    expect(ParseStrictBoolean('   ')).toBeUndefined();
  });

  it('parses truthy literals accurately', () => {
    for (const val of [true, 1, 'true', 'TRUE', ' True ', '1', 'yes', 'YES', 'y', 'Y', 'on', 'ON']) {
      expect(ParseStrictBoolean(val)).toBe(true);
    }
  });

  it('parses falsy literals accurately without truthiness coercion', () => {
    for (const val of [false, 0, 'false', 'FALSE', ' False ', '0', 'no', 'NO', 'n', 'N', 'off', 'OFF']) {
      expect(ParseStrictBoolean(val)).toBe(false);
    }
  });

  it('throws on invalid strings and numbers', () => {
    expect(() => ParseStrictBoolean('ture', 'ENABLE_X')).toThrow(/ENABLE_X/);
    expect(() => ParseStrictBoolean('disabled')).toThrow(/Expected a boolean/);
    expect(() => ParseStrictBoolean(2)).toThrow(/Expected a boolean/);
    expect(() => ParseStrictBoolean(-1)).toThrow(/Expected a boolean/);
  });
});

describe('StrictBoolean (Zod)', () => {
  const schema = z.object({
    flagDefaultFalse: StrictBoolean(false),
    flagDefaultTrue: StrictBoolean(true),
    flagOptional: StrictBoolean(),
  });

  it('normalizes empty strings to undefined so schema defaults apply', () => {
    const parsed = schema.parse({ flagDefaultFalse: '', flagDefaultTrue: '   ', flagOptional: '' });
    expect(parsed.flagDefaultFalse).toBe(false);
    expect(parsed.flagDefaultTrue).toBe(true);
    expect(parsed.flagOptional).toBeUndefined();
  });

  it('parses "false", "0", "N" as false instead of true', () => {
    const parsed = schema.parse({ flagDefaultFalse: 'false', flagDefaultTrue: 'N', flagOptional: '0' });
    expect(parsed.flagDefaultFalse).toBe(false);
    expect(parsed.flagDefaultTrue).toBe(false);
    expect(parsed.flagOptional).toBe(false);
  });

  it('rejects typos like "ture" with a validation error', () => {
    const result = schema.safeParse({ flagDefaultFalse: 'ture' });
    expect(result.success).toBe(false);
  });
});
