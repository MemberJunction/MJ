import { describe, expect, it } from 'vitest';
import { IsValidVariantKey, MAX_BLOCK_NESTING_DEPTH, MAX_VARIANT_KEY_LENGTH, ParseAndSanitizePageSpec, SanitizePageSpec, ValidatePageSpec, type IPageBlock } from '../index.js';
import { BuildAllBlocksSpec } from './fixtures.js';

const codes = (input: Parameters<typeof ValidatePageSpec>[0]): string[] => ValidatePageSpec(input).Errors.map((e) => e.Code);

describe('ValidatePageSpec', () => {
    it('accepts the all-blocks fixture (warnings only)', () => {
        const result = ValidatePageSpec(BuildAllBlocksSpec());
        expect(result.Errors).toEqual([]);
        expect(result.Valid).toBe(true);
        expect(result.Spec?.Blocks).toHaveLength(12);
    });

    it('accepts SpecJSON text and reports invalid JSON', () => {
        expect(ValidatePageSpec(JSON.stringify(BuildAllBlocksSpec())).Valid).toBe(true);
        expect(codes('{not json')).toEqual(['SPEC_JSON_INVALID']);
        expect(codes('[]')).toEqual(['SPEC_NOT_OBJECT']);
        expect(codes(null)).toEqual(['SPEC_NOT_OBJECT']);
    });

    it.each([[0], [-1], [1.5], ['1']])('rejects SchemaVersion %j', (version) => {
        expect(codes({ SchemaVersion: version, Blocks: [] })).toContain('SCHEMA_VERSION_INVALID');
    });

    it('warns on newer schema versions and unknown layouts; rejects unsafe layouts', () => {
        const result = ValidatePageSpec({ SchemaVersion: 2, Layout: 'my-layout', Blocks: [] });
        expect(result.Warnings.map((w) => w.Code)).toEqual(['SCHEMA_VERSION_NEWER', 'LAYOUT_UNKNOWN']);
        expect(codes({ SchemaVersion: 1, Layout: '"><script>', Blocks: [] })).toContain('LAYOUT_INVALID');
    });

    it('requires a Blocks array', () => {
        expect(codes({ SchemaVersion: 1 })).toContain('BLOCKS_NOT_ARRAY');
        expect(ValidatePageSpec({ SchemaVersion: 1 }).Spec).toBeNull();
    });

    it('rejects duplicate, unsafe, and missing block IDs plus unknown types', () => {
        const result = codes({
            SchemaVersion: 1,
            Blocks: [
                { ID: 'a', Type: 'hero', Props: { Headline: 'x' } },
                { ID: 'a', Type: 'hero', Props: { Headline: 'y' } },
                { ID: '1bad"id', Type: 'hero', Props: { Headline: 'z' } },
                { Type: 'hero', Props: { Headline: 'z' } },
                { ID: 'm', Type: 'marquee', Props: {} },
                'not-a-block',
            ],
        });
        expect(result).toEqual(expect.arrayContaining(['BLOCK_ID_DUPLICATE', 'BLOCK_ID_INVALID', 'BLOCK_TYPE_UNKNOWN', 'BLOCK_NOT_OBJECT']));
    });

    it('guards recursive Children depth', () => {
        let block: IPageBlock = { ID: 'leaf', Type: 'hero', Props: { Headline: 'x' } };
        for (let i = 0; i < MAX_BLOCK_NESTING_DEPTH + 2; i++) {
            block = { ID: `n${i}`, Type: 'hero', Props: { Headline: 'x' }, Children: [block] };
        }
        expect(codes({ SchemaVersion: 1, Blocks: [block] })).toContain('BLOCK_DEPTH_EXCEEDED');
        const sanitized = SanitizePageSpec({ SchemaVersion: 1, Blocks: [block] });
        let depth = 0;
        let cursor: IPageBlock | undefined = sanitized.Blocks[0];
        while (cursor) {
            depth++;
            cursor = cursor.Children?.[0];
        }
        expect(depth).toBe(MAX_BLOCK_NESTING_DEPTH);
    });

    it('warns when a non-container block has children', () => {
        const result = ValidatePageSpec({ SchemaVersion: 1, Blocks: [{ ID: 'c', Type: 'cta', Props: { Headline: 'h', ButtonLabel: 'b', ButtonHref: '/x' }, Children: [{ ID: 'k', Type: 'hero', Props: { Headline: 'x' } }] }] });
        expect(result.Warnings.map((w) => w.Code)).toContain('CHILDREN_IGNORED');
    });

    it('validates variant overrides, theme tokens, and structured data', () => {
        const result = ValidatePageSpec({
            SchemaVersion: 1,
            Blocks: [{ ID: 'hero', Type: 'hero', Props: { Headline: 'x' } }],
            VariantOverrides: {
                'bad key!': {},
                B: { Title: '<script>x</script>', BlockPropOverrides: { hero: { CtaHref: 'javascript:1' }, ghost: { Headline: 'x' } }, HiddenBlockIDs: ['ghost'], ReplaceBlocks: [{ ID: 'r', Type: 'nope', Props: {} }] },
                C: 'nope',
            },
            ThemeTokenOverrides: { '--evil': 'red' },
            StructuredData: [{ name: 'x' }, 'bad'],
        });
        const errorCodes = result.Errors.map((e) => e.Code);
        expect(errorCodes).toEqual(expect.arrayContaining(['VARIANT_KEY_INVALID', 'VARIANT_TEXT_INVALID', 'UNSAFE_URL', 'BLOCK_TYPE_UNKNOWN', 'VARIANT_OVERRIDE_INVALID', 'THEME_TOKEN_NAME_INVALID', 'STRUCTURED_DATA_ITEM_INVALID']));
        expect(result.Warnings.map((w) => w.Code)).toEqual(expect.arrayContaining(['VARIANT_BLOCK_UNKNOWN', 'STRUCTURED_DATA_NO_TYPE']));
    });

    it('ParseAndSanitizePageSpec returns diagnostics plus a sanitized spec', () => {
        const { Validation, Spec } = ParseAndSanitizePageSpec(JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'h', Type: 'HeroBanner', Props: { Headline: '<b>Hi</b>', Junk: 1 } }] }));
        expect(Validation.Valid).toBe(true);
        expect(Spec?.Blocks[0]).toEqual({ ID: 'h', Type: 'hero', Props: { Headline: 'Hi' } });
    });

    it('drops prototype-polluting keys from parsed JSON', () => {
        const { Spec } = ParseAndSanitizePageSpec('{"SchemaVersion":1,"Blocks":[],"__proto__":{"polluted":true},"StructuredData":[{"@type":"Thing","constructor":{"x":1}}]}');
        expect(({} as Record<string, boolean>)['polluted']).toBeUndefined();
        expect(Spec?.StructuredData?.[0]).toEqual({ '@type': 'Thing' });
    });
});

describe('M8: variant key bound (MJ: Split Test Variants.VariantKey NVARCHAR(64))', () => {
    const withKey = (key: string) => ({ SchemaVersion: 1, Blocks: [{ ID: 'h', Type: 'hero', Props: { Headline: 'x' } }], VariantOverrides: { [key]: { Title: 'T' } } });

    it('accepts a 64-character key and rejects 65', () => {
        expect(MAX_VARIANT_KEY_LENGTH).toBe(64);
        expect(IsValidVariantKey('k'.repeat(64))).toBe(true);
        expect(IsValidVariantKey('k'.repeat(65))).toBe(false);
        expect(IsValidVariantKey(null)).toBe(false);
        expect(codes(withKey('k'.repeat(64)))).not.toContain('VARIANT_KEY_INVALID');
        expect(codes(withKey('k'.repeat(65)))).toContain('VARIANT_KEY_INVALID');
    });

    it('drops over-long keys during sanitization', () => {
        expect(Object.keys(SanitizePageSpec(withKey('k'.repeat(64))).VariantOverrides ?? {})).toEqual(['k'.repeat(64)]);
        expect(SanitizePageSpec(withKey('k'.repeat(65))).VariantOverrides).toBeUndefined();
    });
});

describe('M2: ReplaceBlocks takes precedence for HiddenBlockIDs / BlockPropOverrides', () => {
    const spec = {
        SchemaVersion: 1,
        Blocks: [{ ID: 'hero', Type: 'hero', Props: { Headline: 'Control' } }],
        VariantOverrides: {
            B: {
                ReplaceBlocks: [
                    { ID: 'cta', Type: 'cta', Props: { Headline: 'Variant CTA', ButtonLabel: 'Go', ButtonHref: '/go' } },
                    { ID: 'faq', Type: 'faq', Props: { Headline: 'Questions' } },
                ],
                BlockPropOverrides: { cta: { ButtonHref: 'javascript:alert(1)', ButtonLabel: 'Buy now' }, hero: { Headline: 'Ghost' } },
                HiddenBlockIDs: ['faq', 'hero'],
            },
        },
    };

    it('validates overrides against the replacement tree, not the control layout', () => {
        const result = ValidatePageSpec(spec);
        const unsafe = result.Errors.find((e) => e.Code === 'UNSAFE_URL');
        expect(unsafe?.Path).toBe('VariantOverrides.B.BlockPropOverrides.cta.ButtonHref');
        const unknown = result.Warnings.filter((w) => w.Code === 'VARIANT_BLOCK_UNKNOWN');
        expect(unknown.map((w) => w.Path).sort()).toEqual(['VariantOverrides.B.BlockPropOverrides.hero', 'VariantOverrides.B.HiddenBlockIDs']);
        expect(unknown.every((w) => w.Message.includes('ReplaceBlocks layout'))).toBe(true);
    });

    it('sanitizes prop overrides through the replacement block schema', () => {
        const clean = SanitizePageSpec(spec).VariantOverrides?.['B'];
        expect(clean?.BlockPropOverrides?.['cta']).toEqual({ ButtonLabel: 'Buy now' });
        expect(clean?.BlockPropOverrides?.['hero']).toBeUndefined();
        expect(clean?.HiddenBlockIDs).toEqual(['faq', 'hero']);
    });

    it('falls back to the control index when ReplaceBlocks holds only unknown blocks (matching render-time behavior)', () => {
        const fallback = { ...spec, VariantOverrides: { B: { ReplaceBlocks: [{ ID: 'x', Type: 'nope', Props: {} }], BlockPropOverrides: { hero: { Headline: 'Patched' } } } } };
        expect(SanitizePageSpec(fallback).VariantOverrides?.['B']?.BlockPropOverrides?.['hero']).toEqual({ Headline: 'Patched' });
    });
});
