import { describe, expect, it, vi } from 'vitest';
import {
    BuildSafeZipArchive,
    BytesToBase64Isomorphic,
    DecodeUtf8,
    EncodeUtf8,
    ExtractSafeZipArchive,
    MAX_BRAND_IMAGE_URL_CHARS,
    PPTX_IMPORT_ZIP_LIMITS,
    RegisterArtifactsGlobalStoreProvider,
    SanitizeBrandColorToken,
    SanitizeBrandCssValue,
    SanitizeBrandFontStack,
    SanitizeBrandImageUrl,
    SanitizeRasterDataUri,
    SelectBrandKitLogoAsset,
    SLIDE_DECK_THEME_PRESETS,
    SlideDeckEngine,
    SpreadsheetEngine,
    type BrandKitThemeInput,
    type SlideDeckSpec,
    type SlideSpec,
} from '../index.js';

/** Deterministic pseudo-random byte generator producing incompressible payloads for >64 KiB ZIP tests. */
function makeIncompressibleBytes(length: number, seed = 0x12345678): Uint8Array {
    const out = new Uint8Array(length);
    let state = seed >>> 0;
    for (let i = 0; i < length; i++) {
        // xorshift32
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        out[i] = state & 0xff;
    }
    return out;
}

/** Builds a minimal valid PNG signature + incompressible payload of the requested size (~80 KB). */
function makeLargePngDataUri(byteLength: number): string {
    const bytes = makeIncompressibleBytes(byteLength, 0x9e3779b9);
    // Standard 8-byte PNG magic signature required by HasValidPngDataUriInternal
    const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < pngMagic.length; i++) {
        bytes[i] = pngMagic[i];
    }
    return `data:image/png;base64,${BytesToBase64Isomorphic(bytes)}`;
}

describe('F-1: BuildSafeZipArchive 32-bit local-header offsets & >64 KiB PPTX round-trip', () => {
    it('writes 32-bit central-directory local-header offsets for entries starting beyond 65,535 bytes', () => {
        const bigPayload = makeIncompressibleBytes(70_000, 0xabcdef01);
        const secondPayload = EncodeUtf8('entry past 64 KiB boundary');
        const thirdPayload = EncodeUtf8('<xml><ok>third-part</ok></xml>');

        const archive = BuildSafeZipArchive([
            { Name: 'media/blob.bin', Data: bigPayload },
            { Name: 'ppt/slides/slide2.xml', Data: secondPayload },
            { Name: 'ppt/theme/theme1.xml', Data: thirdPayload },
        ]);

        expect(archive.byteLength).toBeGreaterThan(70_000);
        const extracted = ExtractSafeZipArchive(archive);
        expect(extracted.size).toBe(3);
        expect(extracted.get('media/blob.bin')).toEqual(bigPayload);
        expect(DecodeUtf8(extracted.get('ppt/slides/slide2.xml')!)).toBe('entry past 64 KiB boundary');
        expect(DecodeUtf8(extracted.get('ppt/theme/theme1.xml')!)).toBe('<xml><ok>third-part</ok></xml>');
    });

    it('round-trips a 60-slide PPTX deck (>64 KiB) cleanly through export and re-import', () => {
        const engine = new SlideDeckEngine();
        const slides: SlideSpec[] = [];
        for (let i = 1; i <= 60; i++) {
            slides.push({
                SlideID: `slide-${i}`,
                SlideNumber: i,
                Layout: i === 1 ? 'Title' : 'TitleAndBody',
                Title: `Quarterly Initiative #${i}`,
                Subtitle: i === 1 ? 'Enterprise Roadmap Overview' : undefined,
                SpeakerNotes: `Presenter talking points for slide ${i} covering Q${((i - 1) % 4) + 1} deliverables.`,
                Regions: [
                    {
                        RegionID: `body-${i}`,
                        Label: 'Body',
                        Kind: 'rich-text',
                        MarkdownContent: [
                            `- Milestone ${i}.1: Ship verifiable metrics for team ${i}`,
                            `- Milestone ${i}.2: Reduce latency by ${10 + (i % 25)}% across region ${i}`,
                            `- Milestone ${i}.3: Complete stakeholder sign-off and rollout`,
                        ].join('\n'),
                    },
                ],
            });
        }

        const deck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'large-60-slide-deck',
            Title: '60-Slide Enterprise Deck',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false, FooterText: 'Confidential' },
            Slides: slides,
            UpdatedAt: '2026-12-24T00:00:00.000Z',
        };

        const pptxBytes = engine.ExportDeckToPptxBytes(deck);
        expect(pptxBytes.byteLength).toBeGreaterThan(65_535);

        const imported = engine.ImportDeckFromPptxBytes(pptxBytes);
        expect(imported.Title).toBe('60-Slide Enterprise Deck');
        expect(imported.Slides).toHaveLength(60);
        expect(imported.Slides[0].Title).toBe('Quarterly Initiative #1');
        expect(imported.Slides[25].Title).toBe('Quarterly Initiative #26');
        expect(imported.Slides[59].Title).toBe('Quarterly Initiative #60');
        expect(imported.Slides[59].SpeakerNotes).toContain('Presenter talking points for slide 60');
    });

    it('round-trips a 2-slide PPTX deck with an 80 KB embedded PNG brand logo (>64 KiB)', () => {
        const engine = new SlideDeckEngine();
        const logoDataUri = makeLargePngDataUri(80 * 1024);

        const deck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'logo-80kb-deck',
            Title: 'Branded Executive Brief',
            AspectRatio: '16:9',
            Theme: {
                ...SLIDE_DECK_THEME_PRESETS[0],
                LogoDataUri: logoDataUri,
            },
            Master: { ShowSlideNumbers: true, ShowDate: true, OrganizationName: 'Acme Corp' },
            Slides: [
                {
                    SlideID: 'sl-1',
                    SlideNumber: 1,
                    Layout: 'Title',
                    Title: 'Executive Summary',
                    Subtitle: 'With 80 KB embedded logo',
                    SpeakerNotes: 'Opening remarks',
                    Regions: [],
                },
                {
                    SlideID: 'sl-2',
                    SlideNumber: 2,
                    Layout: 'TitleAndBody',
                    Title: 'Key Takeaways',
                    SpeakerNotes: 'Closing remarks',
                    Regions: [
                        {
                            RegionID: 'r-body',
                            Label: 'Body',
                            Kind: 'rich-text',
                            MarkdownContent: '- Brand logo embedded past 64 KiB offset',
                        },
                    ],
                },
            ],
            UpdatedAt: '2026-12-24T00:00:00.000Z',
        };

        const pptxBytes = engine.ExportDeckToPptxBytes(deck);
        expect(pptxBytes.byteLength).toBeGreaterThan(80 * 1024);

        const imported = engine.ImportDeckFromPptxBytes(pptxBytes);
        expect(imported.Title).toBe('Branded Executive Brief');
        expect(imported.Slides).toHaveLength(2);
        expect(imported.Slides[0].Title).toBe('Executive Summary');
        expect(imported.Slides[1].Title).toBe('Key Takeaways');
        expect(imported.Theme.LogoDataUri).toBe(logoDataUri);
    });
});

describe('F-2: PPTX import ZIP limits preserve pre-lift boundaries', () => {
    it('supports configurable MinExpansionAllowanceBytes in ExtractSafeZipArchive', () => {
        // 3 MB highly compressible sparse XML payload (~15-25 KB deflated)
        const sparseXml = `<xml>${' '.repeat(3 * 1024 * 1024)}</xml>`;
        const archive = BuildSafeZipArchive([{ Name: 'sparse.xml', Data: EncodeUtf8(sparseXml) }]);

        // Default 1 MiB floor rejects a 3 MB sparse part whose compressed size is ~15-25 KB
        expect(() => ExtractSafeZipArchive(archive)).toThrow(/DEFLATE|size/i);

        // Explicit 12 MiB floor accepts it cleanly
        const extracted = ExtractSafeZipArchive(archive, {
            MinExpansionAllowanceBytes: 12 * 1024 * 1024,
        });
        expect(extracted.get('sparse.xml')?.byteLength).toBe(sparseXml.length);
    });

    it('accepts PPTX archives with >1,024 entries (1,100 parts) and 3 MB sparse XML parts', () => {
        const engine = new SlideDeckEngine();
        const baseDeck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'boundary-deck',
            Title: 'Boundary Deck',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Layout: 'Title',
                    Title: 'Slide One',
                    SpeakerNotes: '',
                    Regions: [],
                },
            ],
            UpdatedAt: '2026-12-24T00:00:00.000Z',
        };
        const baseBytes = engine.ExportDeckToPptxBytes(baseDeck);
        const baseEntries = Array.from(ExtractSafeZipArchive(baseBytes).entries()).map(([Name, Data]) => ({
            Name,
            Data,
        }));

        // 1. 1,100-entry archive (exceeds DEFAULT_OFFICE_ZIP_LIMITS.MaxEntries = 1024)
        const manyEntries = [...baseEntries];
        const extraCount = 1100 - manyEntries.length;
        const filler = EncodeUtf8('<a/>');
        for (let i = 0; i < extraCount; i++) {
            manyEntries.push({ Name: `ppt/extra/part-${i}.xml`, Data: filler });
        }
        const manyEntriesPptx = BuildSafeZipArchive(manyEntries);
        const importedMany = engine.ImportDeckFromPptxBytes(manyEntriesPptx);
        expect(importedMany.Title).toBe('Boundary Deck');
        expect(importedMany.Slides).toHaveLength(1);

        // 2. 3 MB sparse XML part (~15-25 KB compressed, exceeds default 1 MiB ratio floor)
        const sparsePartBytes = EncodeUtf8(`<extra>${' '.repeat(3 * 1024 * 1024)}</extra>`);
        const sparsePptx = BuildSafeZipArchive([
            ...baseEntries,
            { Name: 'ppt/customXml/sparse.xml', Data: sparsePartBytes },
        ]);
        const importedSparse = engine.ImportDeckFromPptxBytes(sparsePptx);
        expect(importedSparse.Title).toBe('Boundary Deck');
        expect(importedSparse.Slides).toHaveLength(1);
    });

    it('accepts PPTX archives containing a compressible 20 MiB BMP part (>150:1 part ratio, >=64 KiB compressed) matching legacy ExtractZipArchive', () => {
        const slideEngine = new SlideDeckEngine();
        const sheetEngine = new SpreadsheetEngine();
        const baseDeck: SlideDeckSpec = {
            SchemaVersion: '1.0',
            DeckID: 'bmp-20mb-deck',
            Title: 'High-Compression Media Deck',
            AspectRatio: '16:9',
            Theme: { ...SLIDE_DECK_THEME_PRESETS[0] },
            Master: { ShowSlideNumbers: true, ShowDate: false },
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Layout: 'Title',
                    Title: 'BMP Slide',
                    SpeakerNotes: '',
                    Regions: [],
                },
            ],
            UpdatedAt: '2026-12-24T00:00:00.000Z',
        };
        const baseBytes = slideEngine.ExportDeckToPptxBytes(baseDeck);
        const baseEntries = Array.from(ExtractSafeZipArchive(baseBytes).entries()).map(([Name, Data]) => ({
            Name,
            Data,
        }));

        // Construct a 20 MiB uncompressed BMP payload (valid 'BM' header + zero pixel data).
        // Fixed-Huffman DEFLATE compresses 20 MiB of zeros to ~132 KiB (>= 64 KiB, >150:1 part ratio).
        const bmpSize = 20 * 1024 * 1024;
        const bmpBytes = new Uint8Array(bmpSize);
        bmpBytes[0] = 0x42; // 'B'
        bmpBytes[1] = 0x4d; // 'M'
        new DataView(bmpBytes.buffer).setUint32(2, bmpSize, true);

        const pptxWithLargeBmp = BuildSafeZipArchive([
            ...baseEntries,
            { Name: 'ppt/media/image1.bmp', Data: bmpBytes },
        ]);

        // Verify the test fixture genuinely exercises compSize >= 64 KiB and part ratio > 150:1
        expect(pptxWithLargeBmp.byteLength).toBeGreaterThanOrEqual(64 * 1024);
        expect(pptxWithLargeBmp.byteLength * 150).toBeLessThan(bmpSize);

        // Default strict limits still reject >150:1 expansion
        expect(() => ExtractSafeZipArchive(pptxWithLargeBmp)).toThrow(/DEFLATE|size/i);

        // Legacy SpreadsheetEngine.ExtractZipArchive and PPTX importer both accept it cleanly
        const legacyFiles = sheetEngine.ExtractZipArchive(pptxWithLargeBmp);
        expect(legacyFiles.get('ppt/media/image1.bmp')?.byteLength).toBe(bmpSize);

        const imported = slideEngine.ImportDeckFromPptxBytes(pptxWithLargeBmp);
        expect(imported.Title).toBe('High-Compression Media Deck');
        expect(imported.Slides).toHaveLength(1);
        expect(imported.Slides[0].Title).toBe('BMP Slide');
    });

    it('still rejects small compressed entries (<64 KiB) that expand beyond the 12 MiB floor under PPTX_IMPORT_ZIP_LIMITS', () => {
        // 13 MiB of zeros compresses to ~86 KiB with fixed Huffman, whereas a 13 MiB entry with
        // <64 KiB compressed size must still be capped at 12 MiB. Verify the 64 KiB gate directly
        // via a higher MinCompressedBytesForDeclaredSizeAllowance threshold than the entry's compressed size.
        const sparseBytes = new Uint8Array(13 * 1024 * 1024);
        const archive = BuildSafeZipArchive([{ Name: 'ppt/customXml/bomb.xml', Data: sparseBytes }]);
        expect(archive.byteLength).toBeLessThan(200 * 1024);

        expect(() =>
            ExtractSafeZipArchive(archive, {
                ...PPTX_IMPORT_ZIP_LIMITS,
                MinCompressedBytesForDeclaredSizeAllowance: archive.byteLength + 1024,
            })
        ).toThrow(/DEFLATE|size/i);
    });

    it('retains the 15 MiB compressed archive ceiling on PPTX import', () => {
        const engine = new SlideDeckEngine();
        expect(PPTX_IMPORT_ZIP_LIMITS.MaxCompressedBytes).toBe(15 * 1024 * 1024);
        expect(PPTX_IMPORT_ZIP_LIMITS.MaxTotalUncompressedBytes).toBe(64 * 1024 * 1024);
        expect(PPTX_IMPORT_ZIP_LIMITS.MaxSingleEntryBytes).toBe(32 * 1024 * 1024);
        expect(PPTX_IMPORT_ZIP_LIMITS.MinExpansionAllowanceBytes).toBe(12 * 1024 * 1024);
        expect(PPTX_IMPORT_ZIP_LIMITS.MinCompressedBytesForDeclaredSizeAllowance).toBe(64 * 1024);

        const oversized = new Uint8Array(15 * 1024 * 1024 + 1);
        expect(() => engine.ImportDeckFromPptxBytes(oversized)).toThrow(/exceeds maximum allowed compressed size/i);
    });
});

describe('F-3: SpreadsheetHostAdapter.LogError receives missing-worker diagnostics', () => {
    it('routes missing worker_threads diagnostic through hostAdapter.LogError with console.error fallback', async () => {
        const isolatedStore: Record<string, unknown> = {};
        RegisterArtifactsGlobalStoreProvider(() => isolatedStore);
        try {
            const logError = vi.fn<(message: string) => void>();
            const engineWithLogger = new SpreadsheetEngine({ LogError: logError });
            const wb = engineWithLogger.CreateEmptyWorkbook('Hook Test');

            await engineWithLogger.EvaluateWorkbookIsolated(wb);
            expect(logError).toHaveBeenCalledTimes(1);
            expect(logError.mock.calls[0][0]).toContain('SpreadsheetEngine.EvaluateWorkbookIsolated');
            expect(logError.mock.calls[0][0]).toContain('worker_threads');

            // Second call in the same store is deduplicated (warns once per process)
            await engineWithLogger.EvaluateWorkbookIsolated(wb);
            expect(logError).toHaveBeenCalledTimes(1);

            // Reset store and verify console.error fallback when no LogError hook is supplied
            for (const key of Object.keys(isolatedStore)) {
                delete isolatedStore[key];
            }
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                const engineWithoutLogger = new SpreadsheetEngine();
                await engineWithoutLogger.EvaluateWorkbookIsolated(wb);
                expect(consoleSpy).toHaveBeenCalledTimes(1);
                expect(String(consoleSpy.mock.calls[0][0])).toContain('SpreadsheetEngine.EvaluateWorkbookIsolated');
            } finally {
                consoleSpy.mockRestore();
            }
        } finally {
            RegisterArtifactsGlobalStoreProvider(null);
        }
    });
});

describe('F-4: Single-source-of-truth CSS, URL, raster, color, and font sanitizers', () => {
    it('delegates SlideDeckEngine.SanitizeCssValue and SanitizeImageUrl to brand-kit-theme pure helpers', () => {
        const engine = new SlideDeckEngine();

        const cssSamples: Array<[string | null | undefined, string]> = [
            ['#4f46e5', '#000'],
            ['rgba(15, 23, 42, 0.85)', '#000'],
            ['var(--mj-brand-primary, #4f46e5)', '#000'],
            ['linear-gradient(135deg, #4f46e5 0%, rgba(14, 165, 233, 0.5) 100%)', '#000'],
            ['linear-gradient(135deg, #4f46e5))', '#000'],
            ['url(javascript:alert(1))', '#000'],
            ['expression(alert(1))', '#000'],
            ['red; color: blue', '#000'],
            ['Inter, system-ui, sans-serif', 'Arial'],
        ];
        for (const [sample, fallback] of cssSamples) {
            expect(engine.SanitizeCssValue(sample, fallback)).toBe(SanitizeBrandCssValue(sample, fallback));
        }

        const urlSamples = [
            'https://cdn.example.com/logo.png',
            'http://example.com/a.jpg',
            '/assets/logo.png',
            '//evil.example.com/logo.png',
            'javascript:alert(1)',
            'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
            'data:image/png;base64,iVBORw0KGgo=',
            'data:text/html;base64,PHNjcmlwdD4=',
        ];
        expect(MAX_BRAND_IMAGE_URL_CHARS).toBe(1_048_576);
        for (const sample of urlSamples) {
            expect(engine.SanitizeImageUrl(sample)).toBe(SanitizeBrandImageUrl(sample));
        }

        // Default cap parity at the exact 1,048,576-char boundary (prevents drift between brand kit & deck save)
        const dataPrefix = 'data:image/png;base64,';
        const exactCapUri = `${dataPrefix}${'A'.repeat(MAX_BRAND_IMAGE_URL_CHARS - dataPrefix.length)}`;
        const overCapUri = `${dataPrefix}${'A'.repeat(1_200_022 - dataPrefix.length)}`;
        expect(exactCapUri.length).toBe(1_048_576);
        expect(overCapUri.length).toBe(1_200_022);
        expect(SanitizeBrandImageUrl(exactCapUri)).toBe(exactCapUri);
        expect(engine.SanitizeImageUrl(exactCapUri)).toBe(exactCapUri);
        expect(SanitizeBrandImageUrl(overCapUri)).toBeUndefined();
        expect(engine.SanitizeImageUrl(overCapUri)).toBeUndefined();

        // Preserve explicit maxLength enforcement
        const longUrl = `https://cdn.example.com/${'a'.repeat(50)}.png`;
        expect(engine.SanitizeImageUrl(longUrl, 40)).toBeUndefined();
        expect(engine.SanitizeImageUrl(longUrl, 100)).toBe(longUrl);

        // Shared raster, color token, and font stack helpers
        expect(SanitizeRasterDataUri('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(SanitizeRasterDataUri('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined();
        expect(SanitizeBrandColorToken('var(--mj-brand, #4f46e5)', false)).toBe('#4f46e5');
        expect(SanitizeBrandColorToken('var(--mj-brand, #4f46e5)', true)).toBe('var(--mj-brand, #4f46e5)');
        expect(SanitizeBrandFontStack('Plus Jakarta Sans, sans-serif')).toBe('Plus Jakarta Sans, sans-serif');
        expect(SanitizeBrandFontStack('#4f46e5')).toBeUndefined();
        expect(SanitizeBrandFontStack('url(evil.woff2)')).toBeUndefined();
    });

    it('rejects >1 MiB LogoDataUri during ApplyBrandKitToDeck and preserves the usable https PublicURL across save/load', () => {
        const engine = new SlideDeckEngine();
        const deck = engine.CreateDefaultDeck('Brand Cap Deck', 'brand-cap-deck-1');
        const dataPrefix = 'data:image/png;base64,';
        const oversizedLogoDataUri = `${dataPrefix}${'A'.repeat(1_200_022 - dataPrefix.length)}`;
        const fallbackHttpsLogo = 'https://cdn.example.com/brand/primary-logo.png';

        const kit: BrandKitThemeInput = {
            Brand: { ID: 'brand-1', Name: 'Acme Corp' },
            BrandKit: { ID: 'kit-1', Name: 'Acme Primary Kit' },
            BrandKitVersion: { ID: 'ver-1' },
            AssetSnapshot: [
                {
                    AssetID: 'asset-primary-https',
                    Name: 'Acme Primary Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    PublicURL: fallbackHttpsLogo,
                },
            ],
        };

        const applied = engine.ApplyBrandKitToDeck(deck, kit, { LogoDataUri: oversizedLogoDataUri });
        expect(applied.Theme.LogoDataUri).toBeUndefined();
        expect(applied.Master.LogoUrl).toBe(fallbackHttpsLogo);

        const reparsed = engine.ParseDeckSpec(engine.SerializeDeckSpec(applied));
        expect(reparsed.Theme.LogoDataUri).toBeUndefined();
        expect(reparsed.Master.LogoUrl).toBe(fallbackHttpsLogo);
    });

    it('does not let a primary logo with an oversized (>1 MiB) data-URI PublicURL outrank a usable secondary https logo', () => {
        const engine = new SlideDeckEngine();
        const deck = engine.CreateDefaultDeck('Brand Fallback Deck', 'brand-cap-deck-2');
        const dataPrefix = 'data:image/png;base64,';
        const oversizedPublicUrl = `${dataPrefix}${'B'.repeat(1_200_022 - dataPrefix.length)}`;
        const secondaryHttpsLogo = 'https://cdn.example.com/brand/secondary-logo.png';

        const kit: BrandKitThemeInput = {
            Brand: { ID: 'brand-2', Name: 'Beta Corp' },
            BrandKit: { ID: 'kit-2', Name: 'Beta Brand Kit' },
            BrandKitVersion: { ID: 'ver-2' },
            AssetSnapshot: [
                {
                    AssetID: 'asset-primary-oversized',
                    Name: 'Beta Primary Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    PublicURL: oversizedPublicUrl,
                },
                {
                    AssetID: 'asset-secondary-https',
                    Name: 'Beta Secondary Logo',
                    AssetType: 'Logo',
                    IsPrimary: false,
                    PublicURL: secondaryHttpsLogo,
                },
            ],
        };

        const selected = SelectBrandKitLogoAsset(kit.AssetSnapshot!, undefined, false);
        expect(selected?.AssetID).toBe('asset-secondary-https');

        const applied = engine.ApplyBrandKitToDeck(deck, kit);
        expect(applied.Theme.LogoAssetID).toBe('asset-secondary-https');
        expect(applied.Master.LogoUrl).toBe(secondaryHttpsLogo);

        const reparsed = engine.ParseDeckSpec(engine.SerializeDeckSpec(applied));
        expect(reparsed.Theme.LogoAssetID).toBe('asset-secondary-https');
        expect(reparsed.Master.LogoUrl).toBe(secondaryHttpsLogo);
    });
});
