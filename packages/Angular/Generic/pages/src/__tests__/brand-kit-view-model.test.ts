/** Tests for the pure Brand Kits view-model: WCAG audit, typography, asset safety, badges, pins. */
import { describe, expect, it } from 'vitest';
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import {
    AssetsForKit,
    BuildPaletteAudit,
    BuildTypographyScale,
    BuildVersionBadge,
    CountKitPins,
    FormatCssTokens,
    IsSafeAssetUrl,
    NeedsDarkPreview,
    NeverInventRules,
    PaletteRoleOf,
    BuildPolicyCells,
    SafeConfigurationObject,
    SafeGenerationPolicyObject,
    SafeNeverInventObject,
    SafeStyleObject,
    SafeWebTokens,
} from '../lib/brand-kit-view-model';

type Style = NonNullable<MJBrandKitEntity['StyleObject']>;

const KIT = 'BBBB0000-0000-4000-8000-000000000001';
const NORTHSTAR: Style = {
    Palette: [
        { Name: 'Primary', Value: '#1747A6' },
        { Name: 'Accent', Value: '#F2A93B' },
        { Name: 'Background', Value: '#FFFFFF' },
        { Name: 'Surface', Value: '#F2F5FB' },
        { Name: 'Text', Value: '#0E1A33' },
        { Name: 'Muted', Value: '#4A5671' },
        { Name: 'Border', Value: '#D5DCEA' },
    ],
    Typography: [
        { Role: 'Display', FontFamily: 'Avenir Next', Weight: 700 },
        { Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700 },
        { Role: 'Subhead', FontFamily: 'Avenir Next', Weight: 600 },
        { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400 },
        { Role: 'Caption', FontFamily: 'Helvetica Neue', Weight: 400 },
    ],
};

describe('BuildPaletteAudit', () => {
    it('passes AA for the Northstar palette and grades every swatch', () => {
        const audit = BuildPaletteAudit(NORTHSTAR, { BorderRadiusPx: 10, ButtonStyle: 'pill', Density: 'comfortable' });
        expect(audit.PassesAA).toBe(true);
        expect(audit.FailingChecks).toEqual([]);
        expect(audit.Swatches).toHaveLength(7);
        const byName = new Map(audit.Swatches.map((s) => [s.Name, s]));
        expect(byName.get('Border')?.Verdict).toBe('Exempt');
        expect(byName.get('Text')?.Verdict).toBe('AA');
        expect(byName.get('Primary')?.RatioDisplay).toMatch(/^\d+\.\d{2}$/);
        expect(byName.get('Accent')?.SampleForeground).toBe('#111111'); // light accent → dark on-color
        expect(audit.Compiled.Variables['--mj-page-button-radius']).toBe('999px');
    });

    it('flags failing pairs for a low-contrast palette', () => {
        const audit = BuildPaletteAudit({ Palette: [{ Name: 'Text', Value: '#BBBBBB' }, { Name: 'Background', Value: '#FFFFFF' }], Typography: [] }, null);
        expect(audit.PassesAA).toBe(false);
        expect(audit.FailingChecks.length).toBeGreaterThan(0);
        expect(audit.Swatches.find((s) => s.Name === 'Text')?.Verdict).toBe('Fails AA');
    });

    it('maps palette synonyms to roles and formats tokens as a :root block', () => {
        expect(PaletteRoleOf('Brand Primary')).toBe('Primary');
        expect(PaletteRoleOf('ink')).toBe('Text');
        expect(PaletteRoleOf('Sunset')).toBeNull();
        const css = FormatCssTokens(BuildPaletteAudit(NORTHSTAR, null).Compiled);
        expect(css.startsWith(':root {\n')).toBe(true);
        expect(css).toContain('--mj-page-primary: #1747a6;');
    });
});

describe('BuildTypographyScale', () => {
    it('uses the kit faces and weights for all five roles', () => {
        const rows = BuildTypographyScale(NORTHSTAR);
        expect(rows.map((r) => r.Label)).toEqual(['Display', 'Headline', 'Subhead', 'Body', 'Caption']);
        expect(rows[0].FontFamily.startsWith('Avenir Next,')).toBe(true);
        expect(rows[2].Weight).toBe(600);
        expect(rows.every((r) => r.FromKit)).toBe(true);
    });
    it('falls back to system fonts', () => {
        const rows = BuildTypographyScale(null);
        expect(rows.some((r) => r.FromKit)).toBe(false);
        expect(rows[0].Weight).toBe(700);
    });
});

describe('assets', () => {
    it('accepts only http(s), site-relative and base64 image data URLs', () => {
        expect(IsSafeAssetUrl('https://cdn.example/logo.svg')).toBe(true);
        expect(IsSafeAssetUrl('/assets/logo.png')).toBe(true);
        expect(IsSafeAssetUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(true);
        expect(IsSafeAssetUrl('javascript:alert(1)')).toBe(false);
        expect(IsSafeAssetUrl('//evil.example/x.png')).toBe(false);
        expect(IsSafeAssetUrl('data:text/html;base64,PGgxPg==')).toBe(false);
        expect(IsSafeAssetUrl(null)).toBe(false);
    });
    it('previews light logos on dark', () => {
        expect(NeedsDarkPreview({ Name: 'Northstar Light Logo', ConfigurationObject: null })).toBe(true);
        expect(NeedsDarkPreview({ Name: 'Mark', ConfigurationObject: { ColorScheme: 'dark' } })).toBe(true);
        expect(NeedsDarkPreview({ Name: 'Primary Logo', ConfigurationObject: { ColorScheme: 'light' } })).toBe(false);
    });
    it('orders a kit’s assets primary first, then by sequence', () => {
        const rows = AssetsForKit([
            { BrandKitID: KIT, Sequence: 1, IsPrimary: false, Name: 'b' },
            { BrandKitID: KIT, Sequence: 2, IsPrimary: true, Name: 'a' },
            { BrandKitID: 'other', Sequence: 0, IsPrimary: true, Name: 'x' },
        ], KIT.toLowerCase());
        expect(rows.map((r) => r.Name)).toEqual(['a', 'b']);
    });
});

describe('versions, pins and rules', () => {
    const versions = [
        { ID: 'v1', BrandKitID: KIT, VersionNumber: 1, Status: 'Superseded' as const },
        { ID: 'v3', BrandKitID: KIT, VersionNumber: 3, Status: 'Published' as const },
        { ID: 'v4', BrandKitID: KIT, VersionNumber: 4, Status: 'Draft' as const },
    ];
    it('badges the current published version, then a draft, then Unpublished', () => {
        expect(BuildVersionBadge({ ID: KIT, CurrentPublishedVersionID: 'v3' }, versions).Label).toBe('v3 · Published');
        expect(BuildVersionBadge({ ID: KIT, CurrentPublishedVersionID: null }, [versions[2]]).Label).toBe('v4 · Draft');
        expect(BuildVersionBadge({ ID: KIT, CurrentPublishedVersionID: null }, []).Label).toBe('Unpublished');
    });
    it('counts pinned pages and the split tests on them', () => {
        const pins = CountKitPins(KIT, [
            { ID: 'p1', BrandKitID: KIT, SplitTestID: 't1', Status: 'Published' },
            { ID: 'p2', BrandKitID: KIT, SplitTestID: null, Status: 'Draft' },
            { ID: 'p3', BrandKitID: null, SplitTestID: 't2', Status: 'Published' },
        ], [{ ID: 't1', Status: 'Running' }, { ID: 't2', Status: 'Running' }]);
        expect(pins).toEqual({ PinnedPageCount: 2, PublishedPageCount: 1, SplitTestCount: 1, RunningSplitTestCount: 1 });
    });
    it('keeps only non-empty NeverInvent rules', () => {
        expect(NeverInventRules({ NeverInventObject: ['Ticket prices', '  ', 'Speaker names'] })).toEqual(['Ticket prices', 'Speaker names']);
        expect(NeverInventRules({ NeverInventObject: null })).toEqual([]);
    });
});

/**
 * A kit whose JSON accessor returns whatever the raw JSON text parses to — like the generated
 * accessor, which trusts the column's shape — so wrong-shaped (but valid) JSON reaches the readers.
 */
function parsedKit<K extends 'StyleObject' | 'NeverInventObject' | 'ConfigurationObject' | 'GenerationPolicyObject'>(key: K, json: string): Pick<MJBrandKitEntity, K> {
    return { get [key]() { return JSON.parse(json); } } as Pick<MJBrandKitEntity, K>;
}

describe('safe JSON readers (live form editing)', () => {
    /** A kit whose `*Object` accessors throw like the generated ones do on malformed JSON. */
    const malformed = {
        get StyleObject(): never { throw new SyntaxError('Unexpected end of JSON input'); },
        get NeverInventObject(): never { throw new SyntaxError('Unexpected token'); },
        get GenerationPolicyObject(): never { throw new SyntaxError('Unexpected token'); },
        get ConfigurationObject(): never { throw new SyntaxError('Unexpected token'); },
    };

    it('return null instead of throwing on malformed JSON', () => {
        expect(SafeStyleObject(malformed)).toBeNull();
        expect(SafeNeverInventObject(malformed)).toBeNull();
        expect(SafeGenerationPolicyObject(malformed)).toBeNull();
        expect(SafeConfigurationObject(malformed)).toBeNull();
        expect(SafeWebTokens(malformed)).toBeNull();
        expect(NeverInventRules(malformed)).toEqual([]);
    });

    it('normalizes a Style whose Palette / Typography are the wrong shape', () => {
        const style = SafeStyleObject(parsedKit('StyleObject', '{"Palette":"oops","Typography":null,"Extra":1}'));
        expect(style?.Palette).toEqual([]);
        expect(style?.Typography).toEqual([]);
        const partial = SafeStyleObject(parsedKit('StyleObject', '{"Palette":[{"Name":"Primary","Value":"#1747A6"},{"Name":7},null],"Typography":[]}'));
        expect(partial?.Palette).toEqual([{ Name: 'Primary', Value: '#1747A6' }]);
        expect(BuildPaletteAudit(partial, null).Swatches).toHaveLength(1);
    });

    it('drops typography entries whose Role is not a string without throwing', () => {
        const kit = parsedKit('StyleObject', '{"Typography":[{"Role":42}]}');
        const style = SafeStyleObject(kit);
        expect(style?.Typography).toEqual([]);
        expect(() => BuildTypographyScale(style)).not.toThrow();
        expect(() => BuildPaletteAudit(style, null)).not.toThrow();
        expect(BuildTypographyScale(style).every((r) => !r.FromKit)).toBe(true);
    });

    it('normalizes a non-string FontFamily and non-finite Weight', () => {
        const style = SafeStyleObject(parsedKit('StyleObject', '{"Typography":[{"Role":"Body","FontFamily":123,"Weight":"bold"}]}'));
        expect(style?.Typography).toEqual([{ Role: 'Body', FontFamily: '' }]);
        expect(() => BuildPaletteAudit(style, null)).not.toThrow();
        const body = BuildTypographyScale(style).find((r) => r.Label === 'Body');
        expect(body?.FromKit).toBe(false);
        expect(body?.Weight).toBe(400);
    });

    it('normalizes a non-string palette Usage', () => {
        const style = SafeStyleObject(parsedKit('StyleObject', '{"Palette":[{"Name":"Primary","Value":"#fff","Usage":123}]}'));
        expect(style?.Palette).toEqual([{ Name: 'Primary', Value: '#fff' }]);
        const audit = BuildPaletteAudit(style, null);
        expect(audit.Swatches).toHaveLength(1);
        expect(audit.Swatches[0].Usage).toBe('Buttons, links, key highlights');
    });

    it('drops palette entries with blank names or values', () => {
        const style = SafeStyleObject(parsedKit('StyleObject', '{"Palette":[{"Name":"  ","Value":"#fff"},{"Name":"Accent","Value":""}]}'));
        expect(style?.Palette).toEqual([]);
    });

    it('type-checks WebTokens fields', () => {
        const kit = parsedKit('ConfigurationObject', '{"WebTokens":{"BorderRadiusPx":"8","ButtonStyle":"blob","Density":"compact","LightMarkFileID":5}}');
        expect(SafeWebTokens(kit)).toEqual({ Density: 'compact' });
        expect(() => BuildPaletteAudit(null, SafeWebTokens(kit))).not.toThrow();
        expect(SafeWebTokens(parsedKit('ConfigurationObject', '{"WebTokens":"x"}'))).toBeNull();
    });

    it('type-checks GenerationPolicy and NeverInvent fields', () => {
        const policy = SafeGenerationPolicyObject(parsedKit('GenerationPolicyObject', '{"AllowGeneratedImages":"yes","AllowGeneratedVideo":false,"AvoidSubjects":["a",1],"MaxGenerationCostPerRun":"5"}'));
        expect(policy).toEqual({ AllowGeneratedVideo: false, AvoidSubjects: ['a'] });
        expect(SafeNeverInventObject(parsedKit('NeverInventObject', '["keep",7,null]'))).toEqual(['keep']);
    });

    it('rejects non-object roots', () => {
        expect(SafeConfigurationObject(parsedKit('ConfigurationObject', '[]'))).toBeNull();
        expect(SafeNeverInventObject(parsedKit('NeverInventObject', '"x"'))).toBeNull();
    });
});

describe('BuildPolicyCells', () => {
    it('renders the four GenerationPolicy cells, including the optional cost cap', () => {
        const cells = BuildPolicyCells({ AllowGeneratedImages: true, AllowGeneratedVideo: false, AllowSyntheticPeople: false, AvoidSubjects: [], MaxGenerationCostPerRun: 4 });
        expect(cells.map((c) => c.Value)).toEqual(['Allowed', 'Blocked', 'Blocked', '$4.00']);
        expect(cells.map((c) => c.Allowed)).toEqual([true, false, false, null]);
        expect(BuildPolicyCells({ AllowGeneratedImages: true, AllowGeneratedVideo: true, AllowSyntheticPeople: true, AvoidSubjects: [] })[3].Value).toBe('No cap');
    });
});
