import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlockRegistry, IPageSpec, MAX_VARIANT_KEY_LENGTH, ValidatePageSpec } from '@memberjunction/public-pages-core';
import {
    AddBlockToSpec,
    CopyVersionDraftFields,
    IsValidVariantKey,
    PAGE_VERSION_DRAFT_FIELDS,
    PageVersionDraftFields,
    AddVariantOverride,
    BuildBlockPalette,
    CreateEmptyPageSpec,
    GenerateBlockID,
    MoveBlockInSpec,
    ParsePageSpecText,
    RemoveBlockFromSpec,
    SetBlockProp,
    SetVariantBlockHidden,
    SetVariantBlockPropOverrides,
    SetVariantText,
} from '../lib/page-spec-editing';
import {
    BuildDomainConfiguration,
    GenerateVerificationToken,
    ParseDomainConfiguration,
    ValidateDomainRows,
    VERIFICATION_TOKEN_PREFIX,
} from '../lib/page-domain-config';

const BASE: IPageSpec = {
    SchemaVersion: 1,
    Blocks: [
        { ID: 'hero-1', Type: 'hero', Props: { Headline: 'A' } },
        { ID: 'cta-1', Type: 'cta', Props: { Headline: 'B', ButtonLabel: 'Go', ButtonHref: '#' } },
    ],
};

describe('page-spec-editing', () => {
    it('never mutates its input and produces validator-clean specs', () => {
        const snapshot = JSON.stringify(BASE);
        const added = AddBlockToSpec(BASE, BlockRegistry.Default, 'HeroBanner');
        expect(added?.BlockID).toBe('hero-2');
        expect(added?.Spec.Blocks.map((b) => b.Type)).toEqual(['hero', 'cta', 'hero']);
        expect(ValidatePageSpec(added?.Spec ?? null).Valid).toBe(true);
        expect(JSON.stringify(BASE)).toBe(snapshot);
    });

    it('returns null for an unknown block type and clamps out-of-range moves', () => {
        expect(AddBlockToSpec(BASE, BlockRegistry.Default, 'no-such-block')).toBeNull();
        expect(MoveBlockInSpec(BASE, 'hero-1', -1).Blocks.map((b) => b.ID)).toEqual(['hero-1', 'cta-1']);
        expect(MoveBlockInSpec(BASE, 'hero-1', 1).Blocks.map((b) => b.ID)).toEqual(['cta-1', 'hero-1']);
    });

    it('generates IDs that satisfy the validator even for odd plugin type names', () => {
        expect(GenerateBlockID('9 weird/type', CreateEmptyPageSpec())).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
        expect(GenerateBlockID('hero', BASE)).toBe('hero-2');
    });

    it('removes variant references when a block is removed', () => {
        let spec = AddVariantOverride(BASE, 'B');
        spec = SetVariantBlockHidden(spec, 'B', 'hero-1', true);
        spec = SetVariantBlockPropOverrides(spec, 'B', 'hero-1', { Headline: 'X' });
        const removed = RemoveBlockFromSpec(spec, 'hero-1');
        expect(removed.Blocks.map((b) => b.ID)).toEqual(['cta-1']);
        expect(removed.VariantOverrides?.['B']?.HiddenBlockIDs).toEqual([]);
        expect(removed.VariantOverrides?.['B']?.BlockPropOverrides).toEqual({});
    });

    it('sets/clears props and variant text', () => {
        expect(SetBlockProp(BASE, 'hero-1', 'Eyebrow', 'New').Blocks[0].Props['Eyebrow']).toBe('New');
        expect('Headline' in SetBlockProp(BASE, 'hero-1', 'Headline', undefined).Blocks[0].Props).toBe(false);
        const titled = SetVariantText(BASE, 'B', 'Title', 'Variant title');
        expect(titled.VariantOverrides?.['B']?.Title).toBe('Variant title');
        expect(SetVariantText(titled, 'B', 'Title', '  ').VariantOverrides?.['B']?.Title).toBeUndefined();
    });

    it('parses SpecJSON text defensively', () => {
        expect(ParsePageSpecText(null).Blocks).toEqual([]);
        expect(ParsePageSpecText('not json').Blocks).toEqual([]);
        expect(ParsePageSpecText(JSON.stringify(BASE)).Blocks).toHaveLength(2);
    });

    it('groups the palette by category in a stable order', () => {
        const groups = BuildBlockPalette(BlockRegistry.Default);
        expect(groups[0].Category).toBe('layout');
        expect(groups.flatMap((g) => g.Blocks.map((b) => b.Type))).toContain('cta');
    });
});

describe('page-domain-config', () => {
    it('generates distinct 128-bit verification tokens', () => {
        const a = GenerateVerificationToken();
        const b = GenerateVerificationToken();
        expect(a).toMatch(new RegExp(`^${VERIFICATION_TOKEN_PREFIX}[0-9a-f]{32}$`));
        expect(a).not.toBe(b);
    });

    it('round-trips configuration and drops blank rows', () => {
        const draft = ParseDomainConfiguration(JSON.stringify({ ProviderHostnameID: 'cf-1', Redirects: [{ FromPath: '/a', ToURL: '/b' }], ResponseHeaders: { 'X-A': '1' } }));
        expect(draft.Redirects).toEqual([{ FromPath: '/a', ToURL: '/b', StatusCode: 301 }]);
        draft.Headers.push({ Name: ' ', Value: 'ignored' });
        expect(BuildDomainConfiguration(draft)).toEqual({ ProviderHostnameID: 'cf-1', Redirects: [{ FromPath: '/a', ToURL: '/b', StatusCode: 301 }], ResponseHeaders: { 'X-A': '1' } });
        expect(ParseDomainConfiguration('{oops').Redirects).toEqual([]);
    });

    it('flags unsafe redirect targets and bad header names', () => {
        const problems = ValidateDomainRows([{ FromPath: 'old', ToURL: 'javascript:alert(1)', StatusCode: 301 }], [{ Name: 'Bad Header', Value: 'x' }]);
        expect(problems).toHaveLength(3);
    });
});

describe('zero localStorage / sessionStorage in ng-pages sources', () => {
    function sourceFiles(dir: string): string[] {
        return readdirSync(dir).flatMap((name) => {
            const full = join(dir, name);
            return statSync(full).isDirectory() ? sourceFiles(full) : name.endsWith('.ts') ? [full] : [];
        });
    }

    it('never references browser Storage', () => {
        const files = sourceFiles(resolve(__dirname, '../lib'));
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
            expect(code, file).not.toMatch(/\b(localStorage|sessionStorage)\b/);
        }
    });
});

describe('CopyVersionDraftFields (M7)', () => {
    const source: PageVersionDraftFields = {
        Title: 'Spring Gala',
        MetaDescription: 'Details',
        OGImageFileID: 'F0000000-0000-4000-8000-000000000001',
        PinnedBrandKitVersionID: 'B0000000-0000-4000-8000-000000000001',
        SpecJSON: '{"SchemaVersion":1,"Blocks":[]}',
        Configuration: '{"CacheTTLSeconds":60}',
    };

    it('copies every content field a new draft must inherit', () => {
        const target: PageVersionDraftFields = { Title: null, MetaDescription: null, OGImageFileID: null, PinnedBrandKitVersionID: null, SpecJSON: '', Configuration: null };
        CopyVersionDraftFields(source, target);
        expect(target).toEqual(source);
        expect([...PAGE_VERSION_DRAFT_FIELDS].sort()).toEqual(Object.keys(source).sort());
    });

    it('leaves the target untouched when there is no source', () => {
        const target: PageVersionDraftFields = { ...source, Title: 'Keep' };
        CopyVersionDraftFields(null, target);
        expect(target.Title).toBe('Keep');
    });
});

describe('variant key bounds (M8)', () => {
    it('accepts keys up to MJ: Split Test Variants.VariantKey (64) and rejects longer ones', () => {
        expect(MAX_VARIANT_KEY_LENGTH).toBe(64);
        expect(IsValidVariantKey('B' + 'x'.repeat(63))).toBe(true);
        expect(IsValidVariantKey('B' + 'x'.repeat(64))).toBe(false);
        expect(AddVariantOverride(BASE, 'B' + 'x'.repeat(64)).VariantOverrides).toBeUndefined();
    });
});
