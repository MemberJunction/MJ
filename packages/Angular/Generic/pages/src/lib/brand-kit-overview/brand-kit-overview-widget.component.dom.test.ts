import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MJBrandEntity, MJBrandKitAssetEntity, MJBrandKitEntity, MJBrandKitVersionEntity } from '@memberjunction/core-entities';
import { Attr, Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { BrandKitOverviewSection, BrandKitOverviewWidgetComponent } from './brand-kit-overview-widget.component';
import type { BrandKitPinCounts, PaletteAudit } from '../brand-kit-view-model';

/** The signed-preview mint, mocked so cache keying / invalidation can be asserted (default: no URL, like a non-GraphQL provider). */
const mintMock = vi.hoisted(() => vi.fn<(provider: object, fileId: string) => Promise<string | null>>(async () => null));
vi.mock('@memberjunction/ng-brand-kits', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ng-brand-kits')>();
    return { ...actual, MintBrandKitFilePreviewUrl: mintMock };
});

/**
 * DOM coverage for `<mj-brand-kit-overview>`: the palette + WCAG audit, typography, assets (unsafe
 * URLs never bound), NeverInvent + GenerationPolicy grid, the optional usage summary and Open kit
 * button, live recompute on `RefreshToken`, and graceful degradation on malformed JSON.
 */

const KIT_ID = 'BK000000-0000-4000-8000-000000000001';
const LOGO_SVG = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
type Style = NonNullable<MJBrandKitEntity['StyleObject']>;

const STYLE: Style = {
    Palette: [
        { Name: 'Primary', Value: '#1747A6' }, { Name: 'Accent', Value: '#F2A93B' }, { Name: 'Background', Value: '#FFFFFF' }, { Name: 'Surface', Value: '#F2F5FB' },
        { Name: 'Text', Value: '#0E1A33' }, { Name: 'Muted', Value: '#4A5671' }, { Name: 'Border', Value: '#D5DCEA' },
    ],
    Typography: [{ Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700 }, { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400 }],
};

/** A mutable kit: the JSON accessors read the raw text and throw on malformed JSON, like the generated ones. */
class FakeKit {
    public ID = KIT_ID;
    public Name = 'Northstar Labs Brand Kit';
    public BrandID: string | null = 'BR1';
    public CurrentPublishedVersionID: string | null = 'BV3';
    public Style: string | null = JSON.stringify(STYLE);
    public NeverInvent: string | null = JSON.stringify(['Speaker names', 'Ticket prices', 'CE credits']);
    public GenerationPolicy: string | null = JSON.stringify({ AllowGeneratedImages: true, AllowGeneratedVideo: true, AllowSyntheticPeople: false, MaxGenerationCostPerRun: 4 });
    public Configuration: string | null = JSON.stringify({ WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'pill' } });
    get StyleObject(): Style | null { return this.Style ? JSON.parse(this.Style) : null; }
    get NeverInventObject(): MJBrandKitEntity['NeverInventObject'] { return this.NeverInvent ? JSON.parse(this.NeverInvent) : null; }
    get GenerationPolicyObject(): MJBrandKitEntity['GenerationPolicyObject'] { return this.GenerationPolicy ? JSON.parse(this.GenerationPolicy) : null; }
    get ConfigurationObject(): MJBrandKitEntity['ConfigurationObject'] { return this.Configuration ? JSON.parse(this.Configuration) : null; }
}

const ASSETS: Partial<MJBrandKitAssetEntity>[] = [
    { ID: 'BA1', BrandKitID: KIT_ID, Name: 'Northstar Primary Logo', AssetType: 'Logo', IsPrimary: true, IsGenerationReference: true, Sequence: 1, FileID: 'F1', ConfigurationObject: { ColorScheme: 'light', PublicURL: LOGO_SVG, AltText: 'Primary logo' } },
    { ID: 'BA2', BrandKitID: KIT_ID, Name: 'Northstar Light Logo', AssetType: 'Logo', IsPrimary: false, IsGenerationReference: false, Sequence: 2, FileID: 'F2', ConfigurationObject: { ColorScheme: 'dark', PublicURL: 'javascript:alert(1)' } },
    { ID: 'BA3', BrandKitID: 'OTHER-KIT', Name: 'Someone else', AssetType: 'Logo', IsPrimary: false, IsGenerationReference: false, Sequence: 1, FileID: 'F3', ConfigurationObject: null },
];
const VERSIONS: Partial<MJBrandKitVersionEntity>[] = [{ ID: 'BV3', BrandKitID: KIT_ID, VersionNumber: 3, Status: 'Published' }];
const BRAND: Partial<MJBrandEntity> = { ID: 'BR1', Name: 'Northstar Labs' };
const PINS: BrandKitPinCounts = { PinnedPageCount: 2, PublishedPageCount: 1, SplitTestCount: 1, RunningSplitTestCount: 1 };

function render(inputs: Record<string, unknown> = {}): ComponentFixture<BrandKitOverviewWidgetComponent> {
    return RenderComponentFixture(BrandKitOverviewWidgetComponent, {
        inputs: { Provider: CreateFakeProvider(), BrandKit: new FakeKit(), Assets: ASSETS, ...inputs },
    });
}

async function settle(fixture: ComponentFixture<BrandKitOverviewWidgetComponent>): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
}

describe('BrandKitOverviewWidgetComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        mintMock.mockReset();
        mintMock.mockImplementation(async () => null);
        TestBed.resetTestingModule();
    });

    it('renders the 2-column palette / typography / assets / guardrails grid with the WCAG audit', async () => {
        const fixture = render();
        await settle(fixture);
        expect(Query(fixture, '[data-testid="bk-grid"]')).not.toBeNull();
        expect(Text(fixture, '[data-testid="bk-wcag-status"]')).toContain('All text pairs pass AA');
        const swatches = QueryAll(fixture, '[data-testid="bk-swatch"]');
        expect(swatches).toHaveLength(7);
        expect(swatches[0].textContent).toContain('#1747A6');
        expect(swatches[0].textContent).toMatch(/\d+\.\d{2}:1/);
        expect(swatches.some((s) => s.textContent?.includes('Exempt'))).toBe(true);
        expect(QueryAll(fixture, '[data-testid="bk-type-row"]')).toHaveLength(5);
        expect(Text(fixture, '[data-testid="bk-typography-card"]')).toContain('Avenir Next');
        expect(QueryAll(fixture, '[data-testid="bk-rule"]')).toHaveLength(3);
        expect(Text(fixture, '[data-testid="bk-rule-count"]')).toBe('3 rules');
        expect(Text(fixture, '[data-testid="bk-policy-grid"]')).toContain('$4.00');
    });

    it('renders only this kit\'s assets, primary first, and never binds an unsafe URL', async () => {
        const fixture = render();
        await settle(fixture);
        const assets = QueryAll(fixture, '[data-testid="bk-asset"]');
        expect(assets).toHaveLength(2);
        expect(assets[0].querySelector('img')?.getAttribute('src')).toBe(LOGO_SVG);
        expect(assets[0].querySelector('img')?.getAttribute('alt')).toBe('Primary logo');
        expect(assets[0].textContent).toContain('Gen Ref');
        expect(assets[1].querySelector('img')).toBeNull();
        expect(assets[1].querySelector('.bk-asset-preview--dark')).not.toBeNull();
    });

    it('shows the Open kit button only when asked, and emits OpenKitRequested', async () => {
        const hidden = render();
        await settle(hidden);
        expect(Query(hidden, '[data-testid="bk-open-kit"]')).toBeNull();
        TestBed.resetTestingModule();

        const fixture = render({ ShowOpenKitButton: true });
        await settle(fixture);
        const emitted = Capture(fixture.componentInstance.OpenKitRequested);
        Click(fixture, '[data-testid="bk-open-kit"]');
        expect(emitted).toHaveLength(1);
    });

    it('renders the usage summary strip (version, brand, pins, WCAG) when ShowUsageSummary is set', async () => {
        const fixture = render({ ShowUsageSummary: true, Versions: VERSIONS, Brand: BRAND, PinCounts: PINS });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="bk-summary"]')).not.toBeNull();
        expect(Text(fixture, '[data-testid="bk-summary-version"]')).toContain('v3 · Published');
        expect(Text(fixture, '[data-testid="bk-summary-brand"]')).toContain('Northstar Labs');
        expect(Text(fixture, '[data-testid="bk-summary-pins"]')).toContain('Pinned by 2 pages · 1 test');
        expect(Text(fixture, '[data-testid="bk-summary-wcag"]')).toContain('WCAG AA · pass');
    });

    it('hides the summary by default', async () => {
        const fixture = render({ Versions: VERSIONS, Brand: BRAND, PinCounts: PINS });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="bk-summary"]')).toBeNull();
    });

    it('recomputes from the mutated kit when RefreshToken changes, and emits AuditComputed', async () => {
        const kit = new FakeKit();
        const fixture = render({ BrandKit: kit });
        await settle(fixture);
        const audits: Array<PaletteAudit | null> = Capture(fixture.componentInstance.AuditComputed);

        kit.Style = JSON.stringify({ ...STYLE, Palette: [{ Name: 'Primary', Value: '#FFFF00' }, { Name: 'Background', Value: '#FFFFFF' }] });
        kit.NeverInvent = JSON.stringify(['Award names']);
        fixture.componentRef.setInput('RefreshToken', 1);
        await settle(fixture);

        expect(QueryAll(fixture, '[data-testid="bk-swatch"]')).toHaveLength(2);
        expect(Text(fixture, '[data-testid="bk-wcag-status"]')).toContain('fail AA');
        expect(QueryAll(fixture, '[data-testid="bk-rule"]').map((r) => r.textContent?.trim())).toEqual(['Award names']);
        expect(audits.at(-1)?.PassesAA).toBe(false);
    });

    it('degrades gracefully while JSON is malformed mid-edit, then recovers', async () => {
        const kit = new FakeKit();
        const fixture = render({ BrandKit: kit });
        await settle(fixture);

        kit.Style = '{"Palette": [{"Name": "Pri';
        kit.NeverInvent = '["Speaker';
        kit.GenerationPolicy = '{"AllowGenerated';
        kit.Configuration = '{';
        fixture.componentRef.setInput('RefreshToken', 'typing');
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="bk-swatch"]')).toHaveLength(0);
        expect(Text(fixture, '[data-testid="bk-palette-card"]')).toContain('No palette colors');
        expect(QueryAll(fixture, '[data-testid="bk-type-row"]')).toHaveLength(5); // system-font fallback
        expect(Text(fixture, '[data-testid="bk-rule-count"]')).toBe('0 rules');
        expect(Text(fixture, '[data-testid="bk-policy-grid"]')).toContain('Blocked'); // fails closed

        kit.Style = JSON.stringify(STYLE);
        fixture.componentRef.setInput('RefreshToken', 'done');
        await settle(fixture);
        expect(QueryAll(fixture, '[data-testid="bk-swatch"]')).toHaveLength(7);
    });

    describe('signed preview minting', () => {
        const STORED: Partial<MJBrandKitAssetEntity>[] = [
            { ID: 'BA9', BrandKitID: KIT_ID, Name: 'Stored Logo', AssetType: 'Logo', IsPrimary: true, IsGenerationReference: false, Sequence: 1, FileID: 'F9', ConfigurationObject: null },
        ];
        const previewSrc = (fixture: ComponentFixture<BrandKitOverviewWidgetComponent>): string | null =>
            Query(fixture, '[data-testid="bk-asset"] img')?.getAttribute('src') ?? null;
        /** Lets the (zone-less) mint promises settle, then re-renders. */
        const settleMints = async (fixture: ComponentFixture<BrandKitOverviewWidgetComponent>): Promise<void> => {
            await settle(fixture);
            await new Promise<void>((r) => setTimeout(r));
            fixture.detectChanges();
        };

        it('keys minted previews by asset AND file, so a replaced file re-mints', async () => {
            mintMock.mockImplementation(async (_p, fileId) => `https://cdn.example.com/${fileId}.png`);
            const fixture = render({ Assets: STORED });
            await settleMints(fixture);
            expect(previewSrc(fixture)).toBe('https://cdn.example.com/F9.png');
            expect(mintMock).toHaveBeenCalledTimes(1);

            fixture.componentRef.setInput('RefreshToken', 1);
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(1); // cached success survives a live-edit refresh

            fixture.componentRef.setInput('Assets', [{ ...STORED[0], FileID: 'F10' }]);
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(2);
            expect(previewSrc(fixture)).toBe('https://cdn.example.com/F10.png');
        });

        it('does not cache a failed mint across refreshes', async () => {
            const fixture = render({ Assets: STORED });
            await settleMints(fixture);
            expect(previewSrc(fixture)).toBeNull();
            expect(mintMock).toHaveBeenCalledTimes(1);

            mintMock.mockImplementation(async () => 'https://cdn.example.com/ok.png');
            fixture.componentRef.setInput('RefreshToken', 'retry');
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(2);
            expect(previewSrc(fixture)).toBe('https://cdn.example.com/ok.png');
        });

        it('re-mints on an explicit Recompute() and when the provider changes', async () => {
            mintMock.mockImplementation(async () => 'https://cdn.example.com/a.png');
            const fixture = render({ Assets: STORED });
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(1);

            fixture.componentInstance.Recompute();
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(2);

            const other = CreateFakeProvider();
            fixture.componentRef.setInput('Provider', other);
            fixture.componentRef.setInput('RefreshToken', 'provider-swap');
            await settleMints(fixture);
            expect(mintMock).toHaveBeenCalledTimes(3);
            expect(mintMock.mock.calls.at(-1)?.[0]).toBe(other);
        });

        it('discards a mint that lands after the widget is destroyed', async () => {
            let resolve: (url: string | null) => void = () => undefined;
            mintMock.mockImplementation(() => new Promise<string | null>((r) => { resolve = r; }));
            const fixture = render({ Assets: STORED });
            fixture.detectChanges();
            const component = fixture.componentInstance;
            fixture.destroy();
            resolve('https://cdn.example.com/late.png');
            await Promise.resolve();
            await Promise.resolve();
            expect(component.AssetCards[0]?.PreviewUrl ?? null).toBeNull();
        });
    });

    it('shows an empty state without a kit', async () => {
        const fixture = render({ BrandKit: null });
        await settle(fixture);
        expect(Query(fixture, '[data-testid="bk-grid"]')).toBeNull();
        expect(Query(fixture, 'mj-empty-state')).not.toBeNull();
    });
});

describe('BrandKitOverviewWidgetComponent collapsible sections (DOM)', () => {
    const SECTIONS: BrandKitOverviewSection[] = ['palette', 'typography', 'assets', 'guardrails'];

    afterEach(() => {
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('renders every section expanded by default with aria-expanded / aria-controls wired to the body id', async () => {
        const fixture = render();
        await settle(fixture);
        for (const section of SECTIONS) {
            const toggle = `[data-testid="bk-toggle-${section}"]`;
            expect(Attr(fixture, toggle, 'aria-expanded')).toBe('true');
            const body = Query(fixture, `[data-testid="bk-body-${section}"]`);
            expect(body).not.toBeNull();
            expect(Attr(fixture, toggle, 'aria-controls')).toBe(body?.id);
            expect(Query(fixture, `${toggle} .bk-section-chevron`)).not.toBeNull();
        }
    });

    it('toggling a section hides its body, flips aria-expanded and emits a new array without mutating the input', async () => {
        const input: ReadonlyArray<BrandKitOverviewSection> = Object.freeze(['assets'] as BrandKitOverviewSection[]);
        const fixture = render({ CollapsedSections: input });
        await settle(fixture);
        const emitted = Capture(fixture.componentInstance.CollapsedSectionsChange);

        Click(fixture, '[data-testid="bk-toggle-palette"]');
        fixture.detectChanges();
        expect(emitted).toEqual([['palette', 'assets']]);
        expect(input).toEqual(['assets']);
        expect(Attr(fixture, '[data-testid="bk-toggle-palette"]', 'aria-expanded')).toBe('false');
        expect(Query(fixture, '[data-testid="bk-body-palette"]')).toBeNull();
        expect(Attr(fixture, '[data-testid="bk-toggle-palette"]', 'aria-controls')).toBeNull(); // never points at a removed body
        expect(Attr(fixture, '[data-testid="bk-toggle-assets"]', 'aria-controls')).toBeNull();
        expect(QueryAll(fixture, '[data-testid="bk-swatch"]')).toHaveLength(0);
        // Header content stays visible while collapsed.
        expect(Query(fixture, '[data-testid="bk-wcag-status"]')).not.toBeNull();

        Click(fixture, '[data-testid="bk-toggle-palette"]');
        fixture.detectChanges();
        expect(emitted[1]).toEqual(['assets']);
        expect(QueryAll(fixture, '[data-testid="bk-swatch"]')).toHaveLength(7);
    });

    it('honours input-driven collapsed state and reflects later input changes', async () => {
        const fixture = render({ CollapsedSections: ['typography', 'guardrails'] });
        await settle(fixture);
        const widget = fixture.componentInstance;
        expect(widget.IsSectionCollapsed('typography')).toBe(true);
        expect(widget.IsSectionCollapsed('palette')).toBe(false);
        expect(Query(fixture, '[data-testid="bk-body-typography"]')).toBeNull();
        expect(Query(fixture, '[data-testid="bk-body-guardrails"]')).toBeNull();
        expect(QueryAll(fixture, '[data-testid="bk-rule"]')).toHaveLength(0);
        expect(Attr(fixture, '[data-testid="bk-toggle-guardrails"]', 'aria-expanded')).toBe('false');
        expect(Query(fixture, '[data-testid="bk-body-assets"]')).not.toBeNull();

        fixture.componentRef.setInput('CollapsedSections', []);
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="bk-body-typography"]')).not.toBeNull();
        expect(QueryAll(fixture, '[data-testid="bk-rule"]')).toHaveLength(3);
    });

    it('gives each widget instance unique body ids', async () => {
        const first = render();
        const firstId = Query(first, '[data-testid="bk-body-palette"]')?.id;
        TestBed.resetTestingModule();
        const second = render();
        await settle(second);
        expect(Query(second, '[data-testid="bk-body-palette"]')?.id).not.toBe(firstId);
        second.componentInstance.ToggleSection('assets');
        expect(second.componentInstance.CollapsedSections).toEqual(['assets']);
    });

    it('renders ExternalURL preview for nullable-FileID assets without minting', async () => {
        mintMock.mockClear();
        const fixture = render({
            Assets: [
                {
                    ID: 'asset-ext-overview',
                    BrandKitID: KIT_ID,
                    Name: 'External CDN Mark',
                    AssetType: 'LogoMark',
                    FileID: null,
                    ExternalURL: 'https://cdn.example.com/overview-mark.png',
                    IsPrimary: true,
                    Sequence: 1,
                    Configuration: null,
                } as unknown as MJBrandKitAssetEntity,
            ],
        });
        await settle(fixture);
        expect(fixture.componentInstance.AssetCards).toHaveLength(1);
        expect(fixture.componentInstance.AssetCards[0].PreviewUrl).toBe('https://cdn.example.com/overview-mark.png');
        expect(mintMock).not.toHaveBeenCalled();
    });
});
