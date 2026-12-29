import { PaddedPngDataUri } from '../../__tests__/png-fixture.js';
import { beforeEach, describe, expect, it } from 'vitest';
import {
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
    SetFrozenSnapshotSigningSecret,
    type FrozenBlockSnapshot
} from '../../docs/document-blocks.js';
import { BuildPrintableSlideDeckParts } from '../../export/slide-deck-export.util.js';
import { BuildSlideRenderPlan, RenderSlideSceneHtml } from '../slide-scene-renderer.js';
import { ComputeWcagContrastRatio, type BrandKitThemeInput } from '../../brand/brand-kit-theme.js';
import {
    SlideDeckEngine,
    type SlideDeckSpec
} from '../slide-deck-engine.js';
import { SpreadsheetEngine } from '../../sheets/spreadsheet-engine.js';

// Valid 1x1 transparent PNG encoded as base64 (89 50 4E 47 ... IHDR 1x1)
const VALID_PNG_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const TEST_BRAND_ID = '11111111-1111-4111-8111-111111111101';
const TEST_KIT_ID = '22222222-2222-4222-8222-222222222202';
const TEST_VERSION_ID = '33333333-3333-4333-8333-333333333303';
const TEST_LOGO_ASSET_ID = '44444444-4444-4444-8444-444444444404';
const TEST_FILE_ID = '55555555-5555-4555-8555-555555555505';
const TEST_HMAC_SECRET = 'test-track3-slides-hmac-secret-at-least-32-bytes!!';

function buildMockResolvedBrandKit(overrides?: {
    BrandName?: string;
    KitName?: string;
    Palette?: Array<{ Name: string; Value: string; Usage?: string }>;
    Typography?: Array<{ Role: string; FontFamily: string; Weight?: number }>;
    BorderRadiusPx?: number;
    ButtonStyle?: 'rounded' | 'pill' | 'square';
    LegalName?: string;
    DefaultPostalAddress?: string;
    LogoPublicUrl?: string;
    OmitStyle?: boolean;
}): BrandKitThemeInput {
    const brandConfig = {
        LegalName: overrides?.LegalName ?? 'Acme Corporation, Inc.',
        DefaultPostalAddress: overrides?.DefaultPostalAddress ?? '100 Innovation Way, Austin, TX 78701'
    };

    const style = overrides?.OmitStyle
        ? null
        : {
              Palette: overrides?.Palette ?? [
                  { Name: 'Brand Primary', Value: '#0057B8' },
                  { Name: 'Accent', Value: '#00A878' },
                  { Name: 'Canvas Background', Value: '#FFFFFF' },
                  { Name: 'Card Surface', Value: '#F1F5F9' },
                  { Name: 'Ink Text', Value: '#0F172A' },
                  { Name: 'Muted Subtle', Value: '#475569' }
              ],
              Typography: overrides?.Typography ?? [
                  { Role: 'Headline', FontFamily: 'Plus Jakarta Sans', Weight: 700 },
                  { Role: 'Body', FontFamily: 'Source Sans 3', Weight: 400 }
              ]
          };

    const webTokens = overrides?.OmitStyle
        ? null
        : {
              BorderRadiusPx: overrides?.BorderRadiusPx ?? 16,
              ButtonStyle: overrides?.ButtonStyle ?? ('rounded' as const)
          };

    const editorialVoice = {
        ToneTraits: ['Authoritative', 'Clear', 'Outcome-Driven'],
        VoiceDescription: 'Direct executive voice grounded in verified operational data.',
        KeyMessagingPillars: ['Unified Metadata Governance', 'Real-Time Decision Velocity'],
        TargetAudience: 'Enterprise Engineering & Operations Leaders',
        ReadingLevel: 'Executive',
        BannedPhrases: ['synergy', 'disruptive paradigm'],
        PreferredTerms: {
            users: 'customers',
            dashboarding: 'live analytics'
        }
    };

    const neverInvent = ['Unverified revenue projections', 'Unannounced release dates'];
    const canonConceptRefs = [
        { ConceptID: '66666666-6666-4666-8666-666666666606', UsageNote: 'Cite SLA uptime guarantee' }
    ];
    const assetSnapshot = [
        {
            AssetID: TEST_LOGO_ASSET_ID,
            FileID: TEST_FILE_ID,
            Name: 'Acme Primary Logo',
            AssetType: 'Logo',
            IsPrimary: true,
            PublicURL: overrides?.LogoPublicUrl ?? 'https://cdn.acme.example/assets/logo.png',
            AltText: 'Acme Corp Logo'
        }
    ];

    const configuration = {
        ...(style ? { Style: style } : {}),
        EditorialVoice: editorialVoice,
        NeverInvent: neverInvent,
        CanonConceptRefs: canonConceptRefs,
        ...(webTokens ? { WebTokens: webTokens } : {})
    };

    return {
        Brand: {
            ID: TEST_BRAND_ID,
            Name: overrides?.BrandName ?? 'Acme Corp',
            Configuration: JSON.stringify(brandConfig),
            ConfigurationObject: brandConfig
        },
        BrandKit: {
            ID: TEST_KIT_ID,
            Name: overrides?.KitName ?? 'Acme Executive Kit'
        },
        BrandKitVersion: {
            ID: TEST_VERSION_ID
        },
        Configuration: configuration,
        Style: style,
        EditorialVoice: editorialVoice,
        NeverInvent: neverInvent,
        WebTokens: webTokens,
        CanonConceptRefs: canonConceptRefs,
        AssetSnapshot: assetSnapshot
    };
}

function buildSignedSnapshot(params: {
    BlockID: string;
    SourceTargetID: string;
    Columns: Array<{ Name: string; DisplayName: string; Type: string }>;
    Rows: Array<Record<string, string | number | boolean | null>>;
    ArtifactID?: string;
    TamperHash?: boolean;
}): FrozenBlockSnapshot {
    const base: FrozenBlockSnapshot = {
        FrozenAt: '2026-06-15T12:00:00.000Z',
        FrozenByUserID: 'user-presenter-1',
        FrozenByUserName: 'Alex Presenter',
        SecurityWarningAcknowledged: true,
        Binding: {
            BlockID: params.BlockID,
            Kind: 'SavedQuery',
            SourceTargetID: params.SourceTargetID,
            ...(params.ArtifactID ? { ArtifactID: params.ArtifactID } : {})
        },
        Columns: params.Columns,
        Rows: params.Rows,
        TotalRowCount: params.Rows.length
    };
    const hash = ComputeFrozenSnapshotHash(base, TEST_HMAC_SECRET);
    return {
        ...base,
        SnapshotContentHash: params.TamperHash ? 'hmac-sha256:00000000000000000000000000000000' : hash
    };
}

describe('SlideDeckEngine Brand Kit Integration, Offline HTML Exporter & PPTX Brand Polish', () => {
    const engine = new SlideDeckEngine();

    beforeEach(() => {
        SetFrozenSnapshotSigningSecret(TEST_HMAC_SECRET);
    });

    // -----------------------------------------------------------------------
    // 1. DeriveThemeFromBrandKit
    // -----------------------------------------------------------------------

    it('DeriveThemeFromBrandKit extracts light palette, typography, BorderRadiusPx, and Brand Kit metadata', () => {
        const resolved = buildMockResolvedBrandKit({ BorderRadiusPx: 20 });
        const theme = engine.DeriveThemeFromBrandKit(resolved, {
            LogoDataUri: VALID_PNG_DATA_URI
        });

        expect(theme.ThemeID).toBe(`brand-kit-${TEST_KIT_ID}`);
        expect(theme.PrimaryColor).toBe('#0057B8');
        expect(theme.AccentColor).toBe('#00A878');
        expect(theme.BackgroundColor).toBe('#FFFFFF');
        expect(theme.SurfaceColor).toBe('#F1F5F9');
        expect(theme.TextColor).toBe('#0F172A');
        expect(theme.MutedTextColor).toBe('#475569');
        expect(theme.HeadingFont).toBe('Plus Jakarta Sans');
        expect(theme.BodyFont).toBe('Source Sans 3');
        expect(theme.CardRadiusPx).toBe(20);
        expect(theme.BrandKitID).toBe(TEST_KIT_ID);
        expect(theme.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(theme.BrandName).toBe('Acme Corp');
        expect(theme.LogoAssetID).toBe(TEST_LOGO_ASSET_ID);
        expect(theme.LogoDataUri).toBe(VALID_PNG_DATA_URI);
        expect(theme.BrandSeedSource).toBe('Brand Kit: Acme Corp');

        // Clamp upper boundary of BorderRadiusPx to 28 and lower boundary to 0
        const clampedHigh = engine.DeriveThemeFromBrandKit(buildMockResolvedBrandKit({ BorderRadiusPx: 120 }));
        expect(clampedHigh.CardRadiusPx).toBe(28);
        const clampedLow = engine.DeriveThemeFromBrandKit(buildMockResolvedBrandKit({ BorderRadiusPx: -12 }));
        expect(clampedLow.CardRadiusPx).toBe(0);
    });

    it('DeriveThemeFromBrandKit supports dark palettes, ColorMode override, missing Style fallback, and rejects malicious CSS', () => {
        // Dark palette auto-infers contrast-safe light text when Text/Muted tokens omitted
        const darkKit = buildMockResolvedBrandKit({
            Palette: [
                { Name: 'Primary', Value: '#38BDF8' },
                { Name: 'Secondary', Value: '#A78BFA' },
                { Name: 'Background', Value: '#0B1120' },
                { Name: 'Surface', Value: '#172033' }
            ]
        });
        const darkTheme = engine.DeriveThemeFromBrandKit(darkKit);
        expect(darkTheme.BackgroundColor).toBe('#0B1120');
        expect(darkTheme.SurfaceColor).toBe('#172033');
        expect(darkTheme.TextColor.toLowerCase()).toBe('#f8fafc');
        expect(darkTheme.MutedTextColor.toLowerCase()).toBe('#cbd5e1');
        expect(darkTheme.CardElevation).toBe('glass');

        // Explicit dark mode on a light kit swaps stage to dark while preserving brand primary/accent
        const lightKit = buildMockResolvedBrandKit();
        const forcedDark = engine.DeriveThemeFromBrandKit(lightKit, { ColorMode: 'dark' });
        expect(forcedDark.PrimaryColor).toBe('#0057B8');
        expect(forcedDark.BackgroundColor.toLowerCase()).toBe('#0f172a');
        expect(forcedDark.TextColor.toLowerCase()).toBe('#f8fafc');

        // Malicious CSS injection & SVG data URI rejected
        const hostileKit = buildMockResolvedBrandKit({
            Palette: [
                { Name: 'Primary', Value: '#ff0000; } body { background: url(https://evil.example/a.png) } /*' },
                { Name: 'Background', Value: 'expression(alert(1))' }
            ],
            Typography: [
                { Role: 'Headline', FontFamily: 'Inter</style><script>alert(1)</script>' },
                { Role: 'Body', FontFamily: 'Roboto; @import url(https://evil.example/f.css);' }
            ]
        });
        const sanitizedTheme = engine.DeriveThemeFromBrandKit(hostileKit, {
            LogoDataUri: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSkvPg=='
        });
        expect(sanitizedTheme.PrimaryColor).toBe('#4f46e5');
        expect(sanitizedTheme.BackgroundColor).toBe('#ffffff');
        expect(sanitizedTheme.HeadingFont).toBe('Inter, system-ui, sans-serif');
        expect(sanitizedTheme.BodyFont).toBe('Inter, system-ui, sans-serif');
        expect(sanitizedTheme.LogoDataUri).toBeUndefined();

        // Missing Style/WebTokens falls back safely
        const emptyStyleKit = buildMockResolvedBrandKit({ OmitStyle: true });
        const fallbackTheme = engine.DeriveThemeFromBrandKit(emptyStyleKit);
        expect(fallbackTheme.PrimaryColor).toBe('#4f46e5');
        expect(fallbackTheme.CardRadiusPx).toBe(14);
        expect(fallbackTheme.BrandKitID).toBe(TEST_KIT_ID);
    });

    // -----------------------------------------------------------------------
    // 2. ApplyBrandKitToDeck & Serialize/Parse Round-Trip
    // -----------------------------------------------------------------------

    it('ApplyBrandKitToDeck updates Theme & Master and preserves Brand Kit fields through SerializeDeckSpec -> ParseDeckSpec', () => {
        const baseDeck = engine.CreateDefaultDeck('Q3 Business Review', 'deck-q3-brand');
        const resolved = buildMockResolvedBrandKit();

        const branded = engine.ApplyBrandKitToDeck(baseDeck, resolved, {
            LogoDataUri: VALID_PNG_DATA_URI
        });

        expect(branded.Theme.BrandKitID).toBe(TEST_KIT_ID);
        expect(branded.Theme.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(branded.Theme.BrandName).toBe('Acme Corp');
        expect(branded.Theme.LogoDataUri).toBe(VALID_PNG_DATA_URI);

        expect(branded.Master.OrganizationName).toBe('Acme Corp');
        expect(branded.Master.BrandKitID).toBe(TEST_KIT_ID);
        expect(branded.Master.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(branded.Master.LegalFooterText).toBe('Acme Corporation, Inc. · 100 Innovation Way, Austin, TX 78701');
        expect(branded.Master.FooterText).toBe('Acme Corporation, Inc. · 100 Innovation Way, Austin, TX 78701');
        expect(branded.Master.LogoUrl).toBe(VALID_PNG_DATA_URI);

        // Round-trip through JSON serialization & ParseDeckSpec
        const serialized = engine.SerializeDeckSpec(branded);
        const reparsed = engine.ParseDeckSpec(serialized);
        expect(reparsed.Theme.BrandKitID).toBe(TEST_KIT_ID);
        expect(reparsed.Theme.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(reparsed.Theme.BrandName).toBe('Acme Corp');
        expect(reparsed.Theme.LogoAssetID).toBe(TEST_LOGO_ASSET_ID);
        expect(reparsed.Theme.LogoDataUri).toBe(VALID_PNG_DATA_URI);
        expect(reparsed.Master.BrandKitID).toBe(TEST_KIT_ID);
        expect(reparsed.Master.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(reparsed.Master.LegalFooterText).toBe('Acme Corporation, Inc. · 100 Innovation Way, Austin, TX 78701');

        // IncludeLegalFooter: false skips legal footer injection; existing FooterText is respected when true
        const withCustomFooter = { ...baseDeck, Master: { ...baseDeck.Master, FooterText: 'Internal Roadmap' } };
        const keptFooter = engine.ApplyBrandKitToDeck(withCustomFooter, resolved, { IncludeLegalFooter: true });
        expect(keptFooter.Master.FooterText).toBe('Internal Roadmap');
        expect(keptFooter.Master.LegalFooterText).toContain('Acme Corporation, Inc.');

        const noLegal = engine.ApplyBrandKitToDeck(baseDeck, resolved, { IncludeLegalFooter: false });
        expect(noLegal.Master.LegalFooterText).toBeUndefined();
    });

    // -----------------------------------------------------------------------
    // 3. ExtractBrandKitEditorialGuidance
    // -----------------------------------------------------------------------

    it('ExtractBrandKitEditorialGuidance returns defensive copies of EditorialVoice, NeverInvent, and CanonConceptRefs', () => {
        const resolved = buildMockResolvedBrandKit();
        const guidance = engine.ExtractBrandKitEditorialGuidance(resolved);

        expect(guidance.BrandName).toBe('Acme Corp');
        expect(guidance.BrandKitID).toBe(TEST_KIT_ID);
        expect(guidance.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(guidance.ToneTraits).toEqual(['Authoritative', 'Clear', 'Outcome-Driven']);
        expect(guidance.VoiceDescription).toContain('verified operational data');
        expect(guidance.KeyMessagingPillars).toEqual(['Unified Metadata Governance', 'Real-Time Decision Velocity']);
        expect(guidance.BannedPhrases).toEqual(['synergy', 'disruptive paradigm']);
        expect(guidance.PreferredTerms).toEqual({ users: 'customers', dashboarding: 'live analytics' });
        expect(guidance.NeverInvent).toEqual(['Unverified revenue projections', 'Unannounced release dates']);
        expect(guidance.CanonConceptRefs).toHaveLength(1);
        expect(guidance.CanonConceptRefs[0].ConceptID).toBe('66666666-6666-4666-8666-666666666606');

        // Mutating returned arrays/objects must not mutate the source snapshot
        guidance.BannedPhrases.push('mutated');
        guidance.PreferredTerms['users'] = 'tampered';
        expect(resolved.EditorialVoice?.BannedPhrases).not.toContain('mutated');
        expect(resolved.EditorialVoice?.PreferredTerms?.['users']).toBe('customers');
    });

    // -----------------------------------------------------------------------
    // 4. BuildStandaloneHtmlDeck — Offline Self-Containment, Layouts, Security, Special Chars
    // -----------------------------------------------------------------------

    it('BuildStandaloneHtmlDeck generates 100% self-contained offline HTML with zero external requests, embedded assets, all key layouts, and interactive controls', () => {
        const resolved = buildMockResolvedBrandKit();
        let deck = engine.CreateDefaultDeck('Product Roadmap & Analytics 🚀', 'deck-offline-1');
        deck = engine.ApplyBrandKitToDeck(deck, resolved, { LogoDataUri: VALID_PNG_DATA_URI });

        // Add diverse canonical layouts + external image + verified frozen block + rasterized chart block
        const verifiedSnap = buildSignedSnapshot({
            BlockID: 'blk-verified-rev',
            SourceTargetID: 'QuarterlyRevenue',
            Columns: [
                { Name: 'Quarter', DisplayName: 'Quarter', Type: 'nvarchar' },
                { Name: 'Segment', DisplayName: 'Segment', Type: 'nvarchar' },
                { Name: 'Revenue', DisplayName: 'Revenue', Type: 'decimal' }
            ],
            Rows: [
                { Quarter: 'Q1', Segment: 'Enterprise a|b 🚀', Revenue: 4200000 },
                { Quarter: 'Q2', Segment: 'Mid-Market\nLine2', Revenue: 5100000 }
            ]
        });

        deck = engine.AddSlide(deck, {
            SlideID: 'slide-bignum',
            Layout: 'BigNumber',
            Title: 'Headline ARR Growth',
            SpeakerNotes: 'Emphasize recurring growth across enterprise cohorts.',
            Regions: [
                {
                    RegionID: 'kpi',
                    Label: 'ARR',
                    Kind: 'big-number',
                    BigNumberValue: '$18.4M',
                    BigNumberLabel: 'Annual Recurring Revenue',
                    BigNumberDelta: '+31% YoY',
                    MarkdownContent: ''
                },
                {
                    RegionID: 'context',
                    Label: 'Drivers',
                    Kind: 'rich-text',
                    MarkdownContent: '- **Expansion:** Net retention at 124%\n- **Delimiter test:** a|b & "quotes" \'single\' 🚀'
                }
            ]
        }).Deck;

        deck = engine.AddSlide(deck, {
            SlideID: 'slide-kpistrip',
            Layout: 'KpiStrip',
            Title: 'Quarterly KPI Strip',
            SpeakerNotes: 'Walk left to right across the three core metrics.'
        }).Deck;

        deck = engine.AddSlide(deck, {
            SlideID: 'slide-quote',
            Layout: 'Quote',
            Title: 'Customer Feedback',
            Regions: [
                {
                    RegionID: 'quote',
                    Label: 'Quote',
                    Kind: 'quote',
                    QuoteAttribution: 'Jordan Lee, VP Operations',
                    MarkdownContent: '"Unified live presentations saved our analytics team 12 hours every week."'
                }
            ],
            SpeakerNotes: 'Pause after reading the quote.'
        }).Deck;

        deck = engine.AddSlide(deck, {
            SlideID: 'slide-table-img',
            Layout: 'TwoColumn',
            Title: 'Regional Table & Visuals',
            Regions: [
                {
                    RegionID: 'tbl',
                    Label: 'Regional Matrix',
                    Kind: 'table',
                    MarkdownContent: '| Region | Notes |\n| --- | --- |\n| NA | Core a\\|b 🚀 |\n| EMEA | Expanding |'
                },
                {
                    RegionID: 'img-embedded',
                    Label: 'Architecture Diagram',
                    Kind: 'image',
                    ImageUrl: 'https://cdn.acme.example/arch.png',
                    ImageAlt: 'Platform Architecture',
                    MarkdownContent: 'Mapped offline image asset'
                },
                {
                    RegionID: 'img-unmapped-external',
                    Label: 'Unmapped Remote Photo',
                    Kind: 'image',
                    ImageUrl: 'https://remote.example/unmapped.jpg',
                    ImageAlt: 'Remote Fallback Caption',
                    MarkdownContent: ''
                }
            ],
            SpeakerNotes: 'Explain platform topology.'
        }).Deck;

        deck = engine.AddSlide(deck, {
            SlideID: 'slide-verified-data',
            Layout: 'LiveDataSlide',
            Title: 'Verified Revenue Table & Raster Chart',
            Regions: [
                {
                    RegionID: 'data-table',
                    Label: 'Verified Revenue',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: {
                        BlockID: 'blk-verified-rev',
                        Kind: 'SavedQuery',
                        Mode: 'Frozen',
                        Title: 'Quarterly Revenue Table',
                        QueryName: 'QuarterlyRevenue',
                        FrozenSnapshot: verifiedSnap
                    }
                },
                {
                    RegionID: 'data-raster',
                    Label: 'Rasterized Chart',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: {
                        BlockID: 'blk-raster-chart',
                        Kind: 'SavedQuery',
                        Mode: 'Frozen',
                        Title: 'Revenue Trend Chart',
                        QueryName: 'QuarterlyRevenue',
                        DisplayMode: 'chart',
                        ChartType: 'bar',
                        FrozenSnapshot: buildSignedSnapshot({
                            BlockID: 'blk-raster-chart',
                            SourceTargetID: 'QuarterlyRevenue',
                            Columns: [{ Name: 'Q', DisplayName: 'Q', Type: 'string' }],
                            Rows: [{ Q: 'Q1' }]
                        })
                    }
                }
            ],
            SpeakerNotes: 'Both blocks are cryptographically verified.'
        }).Deck;

        const result = engine.BuildStandaloneHtmlDeck(deck, {
            EmbedAssetsAsDataUri: {
                'https://cdn.acme.example/arch.png': VALID_PNG_DATA_URI
            },
            RasterizedBlockDataUris: {
                'slide-verified-data:data-raster:blk-raster-chart': VALID_PNG_DATA_URI
            },
            PresentationDateLabel: '2026-06-15'
        });

        expect(result.SlideCount).toBe(deck.Slides.length);
        expect(result.BrandKitApplied).toBe(true);
        // 1 Brand Kit logo + 1 mapped image region + 1 rasterized chart block = 3 embedded data URIs
        expect(result.EmbeddedImageCount).toBe(3);

        // Zero external network dependencies in strict offline HTML
        expect(result.Html).not.toMatch(/<link\b[^>]*href=["']https?:/i);
        expect(result.Html).not.toMatch(/<script\b[^>]*src=["']https?:/i);
        expect(result.Html).not.toMatch(/<img\b[^>]*src=["']https?:/i);
        expect(result.Html).not.toContain('https://remote.example/unmapped.jpg');
        expect(result.Html).toContain('Remote Fallback Caption');

        // Brand Kit CSS custom properties & @media print handout rules
        expect(result.Html).toContain('--deck-primary: #0057B8;');
        expect(result.Html).toContain('--deck-accent: #00A878;');
        expect(result.Html).toContain('--deck-heading-font: Plus Jakarta Sans;');
        expect(result.Html).toContain('--deck-body-font: Source Sans 3;');
        expect(result.Html).toContain('--deck-radius: 16px;');
        expect(result.Html).toContain('@media print');
        expect(result.Html).toContain('class="deck-master-logo"');
        expect(result.Html).toContain('Acme Corporation, Inc.');

        // Layouts & content rendered
        expect(result.Html).toContain('layout-title');
        expect(result.Html).toContain('layout-bignumber');
        expect(result.Html).toContain('layout-kpistrip');
        expect(result.Html).toContain('layout-quote');
        expect(result.Html).toContain('layout-twocolumn');
        expect(result.Html).toContain('layout-livedataslide');
        expect(result.Html).toContain('$18.4M');
        expect(result.Html).toContain('Jordan Lee, VP Operations');

        // Special characters preserved cleanly (a|b, quotes, newline <br/>, emoji)
        expect(result.Html).toContain('Enterprise a|b 🚀');
        expect(result.Html).toContain('Core a|b 🚀');
        expect(result.Html).toContain('Mid-Market<br/>Line2');
        expect(result.Html).toContain('&quot;quotes&quot;');
        expect(result.Html).toContain('&#39;single&#39;');

        // Interactive presenter controls present and inline presenter JS parses with zero syntax errors
        expect(result.Html).toContain('ArrowRight');
        expect(result.Html).toContain('ArrowLeft');
        expect(result.Html).toContain('mj-notes-drawer');
        expect(result.Html).toContain('mj-overview-modal');
        expect(result.Html).toContain('#mj-deck-viewport .deck-stage-shell > .deck-slide');
        expect(result.Html).toContain('querySelector(".mj-slide-scene").cloneNode(true)');
        expect(result.Html).toContain('class="deck-miniature" inert');
        expect(result.Html).not.toMatch(/clamp\(|contenteditable/i);
        expect(result.Html).toContain('mj-btn-fullscreen');
        expect(result.Html).toContain('touchstart');

        const presenterScriptMatch = /<script>\n([\s\S]*?)\n<\/script>\n<\/body>/.exec(result.Html);
        expect(presenterScriptMatch).not.toBeNull();
        expect(() => new Function(presenterScriptMatch![1])).not.toThrow();

        // 4:3 aspect ratio + IncludeSpeakerNotes: false + StrictOffline: false behavior
        const fourByThreeDeck: SlideDeckSpec = { ...deck, AspectRatio: '4:3' };
        const onlineFourByThree = engine.BuildStandaloneHtmlDeck(fourByThreeDeck, {
            IncludeSpeakerNotes: false,
            StrictOffline: false
        });
        expect(onlineFourByThree.Html).toContain('data-aspect-ratio="4:3"');
        expect(onlineFourByThree.Html).toContain('aspect-ratio: 4 / 3');
        expect(onlineFourByThree.Html).not.toContain('id="mj-notes-drawer"');
        expect(onlineFourByThree.Html).toContain('https://remote.example/unmapped.jpg');
    });

    it('BuildStandaloneHtmlDeck blocks XSS, </style>, and </script> breakout payloads', () => {
        const hostileDeck: SlideDeckSpec = engine.CreateDefaultDeck(
            'Exec</title><script>alert("xss-title")</script>',
            'deck-xss'
        );
        // Bypass ParseDeckSpec to test direct in-memory hostile theme + slide fields
        hostileDeck.Theme.PrimaryColor = '#000000</style><script>alert("css")</script>';
        hostileDeck.Theme.HeadingFont = 'Inter; } body { background: url(https://evil.example/x); } /*';
        hostileDeck.Slides[0].Title = '<img src=x onerror=alert(1)>';
        hostileDeck.Slides[0].SpeakerNotes = 'End notes </script><script>alert("notes")</script>\u2028line';
        hostileDeck.Slides[0].Regions[0].MarkdownContent = '**Bold** <script>alert("md")</script> & safe';

        const result = engine.BuildStandaloneHtmlDeck(hostileDeck);

        expect(result.Html).not.toContain('<script>alert(');
        expect(result.Html).not.toContain('<img src=x onerror=');
        expect(result.Html).not.toContain('</title><script>');
        expect(result.Html).not.toContain('url(https://evil.example/x)');

        // Inline JSON payload escapes </script> cleanly so there is only 1 closing </script> per script tag
        const metaStart = result.Html.indexOf('<script id="mj-deck-meta" type="application/json">');
        const metaEnd = result.Html.indexOf('</script>', metaStart);
        const metaRaw = result.Html.slice(metaStart + '<script id="mj-deck-meta" type="application/json">'.length, metaEnd);
        expect(metaRaw).toContain('\\u003c/script\\u003e');
        const parsedMeta = JSON.parse(metaRaw) as { Slides: Array<{ SpeakerNotes: string }> };
        expect(parsedMeta.Slides[0].SpeakerNotes).toContain('</script>');
    });

    it('BuildStandaloneHtmlDeck fails closed on unverified or FLS-restricted frozen snapshots', () => {
        const deck = engine.CreateDefaultDeck('Security Posture Deck', 'deck-sec');
        const tamperedSnap = buildSignedSnapshot({
            BlockID: 'blk-tampered',
            SourceTargetID: 'SecretQuery',
            Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
            Rows: [{ Secret: 'TOP-SECRET-SHOULD-NOT-RENDER' }],
            TamperHash: true
        });

        const entitySnapBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-06-15T12:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Owner',
            SecurityWarningAcknowledged: true,
            EntityName: 'MJ: RestrictedRecords',
            Binding: BuildBlockIdentityBinding({
                BlockID: 'blk-fls-denied',
                Kind: 'EntityView',
                EntityName: 'MJ: RestrictedRecords'
            }),
            Columns: [{ Name: 'Salary', DisplayName: 'Salary', Type: 'decimal' }],
            Rows: [{ Salary: 999999 }],
            TotalRowCount: 1
        };
        const signedEntitySnap: FrozenBlockSnapshot = {
            ...entitySnapBase,
            SnapshotContentHash: ComputeFrozenSnapshotHash(entitySnapBase, TEST_HMAC_SECRET)
        };

        const withTampered = engine.AddSlide(deck, {
            SlideID: 'slide-sec-test',
            Layout: 'LiveDataSlide',
            Title: 'Security Check',
            Regions: [
                {
                    RegionID: 'tampered',
                    Label: 'Tampered Block',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: {
                        BlockID: 'blk-tampered',
                        Kind: 'SavedQuery',
                        Mode: 'Frozen',
                        Title: 'Tampered Query',
                        QueryName: 'SecretQuery',
                        FrozenSnapshot: tamperedSnap
                    }
                },
                {
                    RegionID: 'fls-restricted',
                    Label: 'Restricted Entity Block',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: {
                        BlockID: 'blk-fls-denied',
                        Kind: 'EntityView',
                        Mode: 'Frozen',
                        Title: 'Compensation View',
                        EntityName: 'MJ: RestrictedRecords',
                        FrozenSnapshot: signedEntitySnap
                    }
                }
            ]
        }).Deck;

        // Provider where 'MJ: RestrictedRecords' is unresolved for viewer -> ProjectFrozenSnapshotForViewer fails closed
        const viewer = { ID: 'user-viewer-limited', Name: 'Limited Viewer' };
        const mockProvider = { Entities: [], EntityByName: () => undefined };

        const result = engine.BuildStandaloneHtmlDeck(withTampered, {
            ContextUser: viewer,
            Provider: mockProvider,
            // Even if a raster image is supplied for the tampered/restricted blocks, fail closed must block it
            RasterizedBlockDataUris: {
                'slide-sec-test:tampered:blk-tampered': VALID_PNG_DATA_URI,
                'slide-sec-test:fls-restricted:blk-fls-denied': VALID_PNG_DATA_URI
            }
        });

        expect(result.Html).not.toContain('TOP-SECRET-SHOULD-NOT-RENDER');
        expect(result.Html).not.toContain('999999');
        expect(result.Html).toContain('Frozen snapshot unverified');
        expect(result.Html).toContain('Frozen snapshot restricted');
        expect(result.EmbeddedImageCount).toBe(0);
    });

    // -----------------------------------------------------------------------
    // 5. SlideDeckPptxEngine Brand Kit Polish, Embedded PNG Logo & Round-Trip
    // -----------------------------------------------------------------------

    it('SlideDeckPptxEngine exports Brand Kit theme colors/fonts, LegalFooterText, embedded PNG brand logo, and preserves BrandKitID on round-trip', () => {
        const resolved = buildMockResolvedBrandKit();
        let deck = engine.CreateDefaultDeck('Board Strategy Deck', 'deck-pptx-brand');
        deck = engine.ApplyBrandKitToDeck(deck, resolved, {
            LogoDataUri: VALID_PNG_DATA_URI
        });
        deck.Master.FooterText = 'Q3 Executive Update';
        deck.Slides[0].SpeakerNotes = 'Open with our Brand Kit unified governance vision.';

        const pptxBytes = engine.ExportDeckToPptxBytes(deck);
        const zipEntries = new SpreadsheetEngine().ExtractZipArchive(pptxBytes);
        const decode = (path: string): string => new TextDecoder().decode(zipEntries.get(path)!);

        // 1. Theme XML honors all Brand Kit colors & typography
        const themeXml = decode('ppt/theme/theme1.xml');
        expect(themeXml).toContain('<a:srgbClr val="0057B8"/>');
        expect(themeXml).toContain('<a:srgbClr val="00A878"/>');
        expect(themeXml).toContain('<a:srgbClr val="F1F5F9"/>');
        expect(themeXml).toContain('<a:srgbClr val="475569"/>');
        expect(themeXml).toContain('typeface="Plus Jakarta Sans"');
        expect(themeXml).toContain('typeface="Source Sans 3"');

        // 2. Embedded PNG brand logo in ppt/media/brand-logo.png + Content_Types + slide pic & rel
        const logoBytes = zipEntries.get('ppt/media/brand-logo.png');
        expect(logoBytes).toBeDefined();
        expect(logoBytes!.length).toBeGreaterThanOrEqual(8);
        expect(logoBytes![0]).toBe(0x89);
        expect(logoBytes![1]).toBe(0x50);
        expect(logoBytes![2]).toBe(0x4e);
        expect(logoBytes![3]).toBe(0x47);

        const contentTypesXml = decode('[Content_Types].xml');
        expect(contentTypesXml).toContain('<Default Extension="png" ContentType="image/png"/>');

        const slide1Xml = decode('ppt/slides/slide1.xml');
        expect(slide1Xml).toContain('<p:pic>');
        expect(slide1Xml).toContain('name="BrandLogo"');
        expect(slide1Xml).toContain('Acme Corporation, Inc.');
        expect(slide1Xml).toContain('Q3 Executive Update');

        const slide1RelsXml = decode('ppt/slides/_rels/slide1.xml.rels');
        expect(slide1RelsXml).toContain('relationships/image');
        expect(slide1RelsXml).toContain('../media/brand-logo.png');

        // 3. Round-trip via ImportDeckFromPptxBytes preserves BrandKit metadata cleanly without phantom regions
        const reimported = engine.ImportDeckFromPptxBytes(pptxBytes);
        expect(reimported.Slides.length).toBe(deck.Slides.length);
        expect(reimported.Slides[0].Title).toBe(deck.Slides[0].Title);
        expect(reimported.Slides[0].SpeakerNotes).toContain('Brand Kit unified governance');
        expect(reimported.Theme.BrandKitID).toBe(TEST_KIT_ID);
        expect(reimported.Theme.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(reimported.Theme.BrandName).toBe('Acme Corp');
        expect(reimported.Theme.LogoDataUri).toBe(VALID_PNG_DATA_URI);
        expect(reimported.Theme.PrimaryColor.toUpperCase()).toBe('#0057B8');
        expect(reimported.Master.BrandKitID).toBe(TEST_KIT_ID);
        expect(reimported.Master.BrandKitVersionID).toBe(TEST_VERSION_ID);
        expect(reimported.Master.LegalFooterText).toBe('Acme Corporation, Inc. · 100 Innovation Way, Austin, TX 78701');
    });

    it('replaces prior Brand Kit footer/logo when switching kits, preserves custom footer, and clears Master metadata on ApplyTheme', () => {
        const kitA = buildMockResolvedBrandKit({
            BrandName: 'Acme Corp',
            LegalName: 'Acme Corporation, Inc.',
            DefaultPostalAddress: '100 Innovation Way, Austin, TX',
            LogoPublicUrl: 'https://cdn.acme.example/logo-a.png'
        });
        const kitB = buildMockResolvedBrandKit({
            BrandName: 'Beta Labs',
            LegalName: 'Beta Labs LLC',
            DefaultPostalAddress: '200 Oak Ave, Denver, CO'
        });
        kitB.BrandKit.ID = '99999999-9999-4999-8999-999999999901';
        kitB.AssetSnapshot = [];

        // Start blank -> apply Kit A -> switch to Kit B (no logo)
        const baseDeck = engine.CreateDefaultDeck('Brand Switch Deck', 'deck-switch');
        baseDeck.Master.FooterText = '';
        const deckA = engine.ApplyBrandKitToDeck(baseDeck, kitA, { LogoDataUri: VALID_PNG_DATA_URI });
        expect(deckA.Master.FooterText).toBe('Acme Corporation, Inc. · 100 Innovation Way, Austin, TX');
        expect(deckA.Master.LogoUrl).toBe(VALID_PNG_DATA_URI);

        const deckB = engine.ApplyBrandKitToDeck(deckA, kitB);
        expect(deckB.Master.BrandKitID).toBe(kitB.BrandKit.ID);
        expect(deckB.Master.FooterText).toBe('Beta Labs LLC · 200 Oak Ave, Denver, CO');
        expect(deckB.Master.FooterText).not.toContain('Acme Corporation');
        expect(deckB.Master.LegalFooterText).toBe('Beta Labs LLC · 200 Oak Ave, Denver, CO');
        expect(deckB.Master.LogoUrl).toBeUndefined();

        // Custom user footer is preserved across kit switches
        const customDeck = { ...deckA, Master: { ...deckA.Master, FooterText: 'Internal Quarterly Update' } };
        const customB = engine.ApplyBrandKitToDeck(customDeck, kitB);
        expect(customB.Master.FooterText).toBe('Internal Quarterly Update');
        expect(customB.Master.LegalFooterText).toBe('Beta Labs LLC · 200 Oak Ave, Denver, CO');

        // Switching from a Brand Kit back to a Theme Preset clears Master brand ownership completely
        const resetDeck = engine.ApplyTheme(deckA, 'executive-slate');
        expect(resetDeck.Theme.BrandKitID).toBeUndefined();
        expect(resetDeck.Master.BrandKitID).toBeUndefined();
        expect(resetDeck.Master.BrandKitVersionID).toBeUndefined();
        expect(resetDeck.Master.LegalFooterText).toBeUndefined();
        expect(resetDeck.Master.FooterText).toBe('');
        expect(resetDeck.Master.LogoUrl).toBeUndefined();
        expect(resetDeck.Master.OrganizationName).toBe('MemberJunction');

        const resetHtml = engine.BuildStandaloneHtmlDeck(resetDeck);
        expect(resetHtml.BrandKitApplied).toBe(false);
        expect(resetHtml.Html).not.toContain('Acme Corporation');
        expect(resetHtml.Html).not.toContain('data:image/png;base64,');

        // Switching to org brand seeds also clears prior Brand Kit master chrome and applies the new org name
        const seededDeck = engine.ApplyTheme(deckA, {
            OrganizationName: 'New Org Inc.',
            PrimaryColor: '#2563EB'
        });
        expect(seededDeck.Master.BrandKitID).toBeUndefined();
        expect(seededDeck.Master.LogoUrl).toBeUndefined();
        expect(seededDeck.Master.LegalFooterText).toBeUndefined();
        expect(seededDeck.Master.OrganizationName).toBe('New Org Inc.');
    });

    it('supports >1 MiB export-time offline data URIs, checks section-header contrast, guards modifier keys, and rejects non-PNG PPTX logos on import', () => {
        // 1. Export-time EmbedAssetsAsDataUri accepts a >1 MiB base64 PNG data URI while persisted SanitizeImageUrl keeps its 1 MiB cap
        const over1MiBPngBase64 = `iVBORw0KGgo${'A'.repeat(1_200_000)}`;
        const over1MiBDataUri = `data:image/png;base64,${over1MiBPngBase64}`;
        expect(engine.SanitizeImageUrl(over1MiBDataUri)).toBeUndefined();

        const deck = engine.CreateDefaultDeck('Large Asset Deck', 'deck-large-img');
        const remoteUrl = 'https://cdn.example.invalid/keynote-hero.png';
        deck.Slides[0].Regions = [
            {
                RegionID: 'hero',
                Label: 'Keynote Hero',
                Kind: 'image',
                ImageUrl: remoteUrl,
                ImageAlt: 'Keynote stage backdrop',
                MarkdownContent: ''
            }
        ];
        // Section header contrast is checked on the actual resolved surface.
        deck.Theme.PrimaryColor = '#64748B';
        deck.Theme.AccentColor = '#FACC15';
        // Invalid CSS token types are rejected strictly in BuildStandaloneHtmlDeck
        deck.Theme.BackgroundColor = 'Plus Jakarta Sans';
        deck.Theme.HeadingFont = '#ff0000';

        const htmlRes = engine.BuildStandaloneHtmlDeck(deck, {
            EmbedAssetsAsDataUri: { [remoteUrl]: over1MiBDataUri }
        });
        expect(htmlRes.EmbeddedImageCount).toBe(1);
        expect(htmlRes.Html).toContain(over1MiBDataUri);
        const section = BuildSlideRenderPlan(engine.CreateSlide('SectionHeader'), deck);
        expect(ComputeWcagContrastRatio(section.Tokens.OnBackground, section.Tokens.Background)).toBeGreaterThanOrEqual(4.5);
        expect(htmlRes.Html).toContain('--deck-bg: #ffffff;');
        expect(htmlRes.Html).toContain('--deck-heading-font: Inter, system-ui, sans-serif;');

        // 2. Presenter keyboard handler ignores Ctrl/Meta/Alt combos and lets G toggle overview closed
        const keydownStart = htmlRes.Html.indexOf('document.addEventListener("keydown"');
        expect(keydownStart).toBeGreaterThan(-1);
        const keydownBlock = htmlRes.Html.slice(keydownStart);
        expect(keydownBlock).toContain('if (ev.ctrlKey || ev.metaKey || ev.altKey) { return; }');
        const gIdx = keydownBlock.indexOf('if (key === "g" || key === "G") { toggleOverview(); return; }');
        const modalGuardIdx = keydownBlock.indexOf('if (overviewModal && !overviewModal.hidden) { return; }');
        expect(gIdx).toBeGreaterThan(-1);
        expect(modalGuardIdx).toBeGreaterThan(gIdx);

        // 3. PPTX import ignores fake non-PNG bytes at ppt/media/brand-logo.png
        const pptxBytes = engine.ExportDeckToPptxBytes(engine.CreateDefaultDeck('Corrupt Logo Test', 'deck-corrupt-logo'));
        const entries = new SpreadsheetEngine().ExtractZipArchive(pptxBytes);
        entries.set('ppt/media/brand-logo.png', new TextEncoder().encode('<svg>not a png</svg>'));
        const mutatedZip = new SpreadsheetEngine().BuildZipArchive(
            Array.from(entries.entries()).map(([Name, Data]) => ({ Name, Data }))
        );
        const reimported = engine.ImportDeckFromPptxBytes(mutatedZip);
        expect(reimported.Theme.LogoDataUri).toBeUndefined();
    });

    it('extracts var(--..., #hex) fallbacks, fixes SectionHeader heading contrast, validates logo URLs/surface matching, falls back on corrupt LogoDataUri, and aligns/dedupes/round-trips PPTX logos', () => {
        // 1. Standalone offline HTML drops bare var(--...) to default, extracts explicit #hex fallbacks, and styles SectionHeader headings with scoped typography
        const deck = engine.CreateDefaultDeck('CSS Var Deck', 'deck-css-var');
        deck.Theme.PrimaryColor = 'var(--mj-brand-primary)';
        deck.Theme.AccentColor = 'var(--mj-brand-accent, #22c55e)';
        const htmlRes = engine.BuildStandaloneHtmlDeck(deck);
        expect(htmlRes.Html).not.toContain('var(--mj-brand-primary)');
        expect(htmlRes.Html).not.toContain('var(--mj-brand-accent');
        expect(htmlRes.Html).toContain('--deck-primary: #4f46e5;');
        expect(htmlRes.Html).toContain('--deck-accent: #22c55e;');
        expect(htmlRes.Html).toContain('.mj-slide-scene.mj-hero .mj-headline h1');
        expect(htmlRes.Html).toContain('color:var(--ink)');

        // 2. Corrupt PNG Theme.LogoDataUri falls back to Master.LogoUrl in both HTML and PPTX
        const corruptLogoDataUri = 'data:image/png;base64,bm90YXBuZw=='; // "notapng"
        const fallbackLogoUrl = 'https://cdn.acme.example/fallback-logo.png';
        const fallbackDeck = engine.CreateDefaultDeck('Fallback Logo', 'deck-fallback-logo');
        fallbackDeck.Theme.LogoDataUri = corruptLogoDataUri;
        fallbackDeck.Master.LogoUrl = fallbackLogoUrl;
        const fallbackHtml = engine.BuildStandaloneHtmlDeck(fallbackDeck, {
            EmbedAssetsAsDataUri: { [fallbackLogoUrl]: VALID_PNG_DATA_URI }
        });
        expect(fallbackHtml.EmbeddedImageCount).toBe(1);
        expect(fallbackHtml.Html).toContain(VALID_PNG_DATA_URI);
        expect(fallbackHtml.Html).not.toContain(corruptLogoDataUri);

        const fallbackPptxDeck = engine.CreateDefaultDeck('Fallback PPTX Logo', 'deck-fallback-pptx');
        fallbackPptxDeck.Theme.LogoDataUri = corruptLogoDataUri;
        fallbackPptxDeck.Master.LogoUrl = VALID_PNG_DATA_URI;
        const fallbackPptxEntries = new SpreadsheetEngine().ExtractZipArchive(engine.ExportDeckToPptxBytes(fallbackPptxDeck));
        expect(fallbackPptxEntries.has('ppt/media/brand-logo.png')).toBe(true);

        // 3. Light stage must NOT pick "light-on-dark", invalid PublicURL must NOT beat valid https URL,
        //    "Dark Blue" ink must NOT be treated as dark-bg, "white"/"reversed" match dark-bg, and explicit ColorMode beats IsPrimary
        const kit = buildMockResolvedBrandKit();
        kit.AssetSnapshot = [
            {
                AssetID: 'a0000000-0000-4000-8000-000000000001',
                FileID: 'f0000000-0000-4000-8000-000000000001',
                Name: 'Primary Invalid URL Logo',
                AssetType: 'Logo',
                IsPrimary: true,
                PublicURL: 'javascript:alert(1)'
            },
            {
                AssetID: 'a0000000-0000-4000-8000-000000000002',
                FileID: 'f0000000-0000-4000-8000-000000000002',
                Name: 'Acme Logo light-on-dark',
                AssetType: 'Logo',
                IsPrimary: false,
                PublicURL: 'https://cdn.acme.example/logo-light-on-dark.png'
            },
            {
                AssetID: 'a0000000-0000-4000-8000-000000000003',
                FileID: 'f0000000-0000-4000-8000-000000000003',
                Name: 'Acme Dark Blue Logo',
                AssetType: 'Logo',
                IsPrimary: true,
                PublicURL: 'https://cdn.acme.example/logo-dark-blue.png'
            }
        ];

        const lightDeck = engine.ApplyBrandKitToDeck(engine.CreateDefaultDeck('Light Stage', 'deck-light'), kit, {
            ColorMode: 'light'
        });
        expect(lightDeck.Master.LogoUrl).toBe('https://cdn.acme.example/logo-dark-blue.png');

        const darkDeck = engine.ApplyBrandKitToDeck(engine.CreateDefaultDeck('Dark Stage', 'deck-dark'), kit, {
            ColorMode: 'dark'
        });
        expect(darkDeck.Master.LogoUrl).toBe('https://cdn.acme.example/logo-light-on-dark.png');

        kit.AssetSnapshot = [
            {
                AssetID: 'a0000000-0000-4000-8000-000000000004',
                FileID: 'f0000000-0000-4000-8000-000000000004',
                Name: 'Acme Dark Blue Logo',
                AssetType: 'Logo',
                IsPrimary: true,
                PublicURL: 'https://cdn.acme.example/logo-dark-blue.png'
            },
            {
                AssetID: 'a0000000-0000-4000-8000-000000000005',
                FileID: 'f0000000-0000-4000-8000-000000000005',
                Name: 'Acme Reversed White Wordmark',
                AssetType: 'Logo',
                IsPrimary: false,
                PublicURL: 'https://cdn.acme.example/logo-white.png'
            }
        ];
        const darkReversedDeck = engine.ApplyBrandKitToDeck(engine.CreateDefaultDeck('Dark White', 'deck-dark-white'), kit, {
            ColorMode: 'dark'
        });
        expect(darkReversedDeck.Master.LogoUrl).toBe('https://cdn.acme.example/logo-white.png');

        // 4. PPTX centered Title slide shifts Title y below top-right BrandLogo, and custom.xml omits duplicate base64 Master.LogoUrl
        const centeredDeck = engine.CreateDefaultDeck('Centered Logo Deck', 'deck-centered-logo');
        centeredDeck.Slides[0].Layout = 'Title';
        centeredDeck.Theme.LogoDataUri = VALID_PNG_DATA_URI;
        centeredDeck.Master.LogoUrl = VALID_PNG_DATA_URI;
        const centeredZip = new SpreadsheetEngine().ExtractZipArchive(engine.ExportDeckToPptxBytes(centeredDeck));
        const decoder = new TextDecoder();
        const slide1Xml = decoder.decode(centeredZip.get('ppt/slides/slide1.xml')!);
        const logoYMatch = /name="BrandLogo"[\s\S]*?<a:off x="\d+" y="(\d+)"\/><a:ext cx="\d+" cy="(\d+)"/.exec(slide1Xml);
        const titleYMatch = /name="Title"[\s\S]*?<a:off x="\d+" y="(\d+)"/.exec(slide1Xml);
        expect(logoYMatch).not.toBeNull();
        expect(titleYMatch).not.toBeNull();
        expect(Number(titleYMatch![1])).toBeGreaterThan(Number(logoYMatch![1]) + Number(logoYMatch![2]));
        const customXml = decoder.decode(centeredZip.get('docProps/custom.xml')!);
        expect(customXml).not.toContain('data:image/png;base64,');

        // 5. >1 MiB PNG logo round-trips cleanly through ExportDeckToPptxBytes -> ImportDeckFromPptxBytes
        const largePngDataUri = PaddedPngDataUri(new Uint8Array(900 * 1024));
        const largeLogoDeck = engine.CreateDefaultDeck('Large PPTX Logo', 'deck-large-pptx-logo');
        largeLogoDeck.Theme.LogoDataUri = largePngDataUri;
        const largePptx = engine.ExportDeckToPptxBytes(largeLogoDeck);
        const reimportedLarge = engine.ImportDeckFromPptxBytes(largePptx);
        expect(reimportedLarge.Theme.LogoDataUri).toBeDefined();
        expect(reimportedLarge.Theme.LogoDataUri!.length).toBeGreaterThan(1_048_576);
        expect(engine.SanitizeImageUrl(reimportedLarge.Theme.LogoDataUri)).toBeUndefined();
    });
});

describe('Scene output parity', () => {
    const engine = new SlideDeckEngine();
    it.each(['16:9','4:3'] as const)('prints %s pages and defaults to slides without private notes', aspect => {
        const deck = engine.CreateDefaultDeck();
        deck.AspectRatio = aspect;
        deck.Slides[1].Hidden = true;
        const clean = BuildPrintableSlideDeckParts(deck);
        expect(clean.Css).toContain(aspect === '4:3' ? '720pt 540pt' : '960pt 540pt');
        expect(clean.BodyHtml).toContain('02 / 02');
        expect(clean.BodyHtml).not.toContain(deck.Slides[1].Title);
        expect(clean.BodyHtml).not.toContain(deck.Slides[0].SpeakerNotes);
        const notes = BuildPrintableSlideDeckParts(deck, true);
        expect(notes.BodyHtml).toContain('</article></div><aside class="print-speaker-notes">');
        expect(notes.BodyHtml).toContain(deck.Slides[0].SpeakerNotes);
        expect(engine.RenderPrintHtml(deck)).toContain(clean.BodyHtml);
    });
    it('renders signed chart domains with gaps and withholds data on failed verification', () => {
        const deck = engine.CreateDefaultDeck();
        const slide = engine.CreateSlide('ChartAndText');
        deck.Slides = [slide];
        const snapshot = buildSignedSnapshot({
            BlockID: 'net', SourceTargetID: 'Growth',
            Columns: [{ Name: 'Period', DisplayName:'Period',Type:'string' },{ Name:'Net',DisplayName:'Net',Type:'number' }],
            Rows: [{Period:'First',Net:-7},{Period:'Next',Net:null},{Period:'Last',Net:9}]
        });
        slide.Regions[0].BlockSpec = { BlockID:'net', Kind:'SavedQuery', QueryName:'Growth', DisplayMode:'chart', Mode:'Frozen', FrozenSnapshot:snapshot };
        const html = engine.BuildStandaloneHtmlDeck(deck, { VerifiedBlockIds:new Set([`${slide.SlideID}:${slide.Regions[0].RegionID}:net`]) }).Html;
        expect(html).toContain('data-value="-7"');
        expect(html).toContain('data-value="9"');
        expect(html).not.toContain('data-value="0"');
        snapshot.Rows[0].Net = 90001;
        expect(engine.RenderPrintHtml(deck)).not.toContain('90001');
    });
    it('enforces offline restrictions on a plan reused from preview', () => {
        const deck = engine.CreateDefaultDeck();
        const slide = engine.CreateSlide('FullBleedImage');
        deck.Master.LogoUrl = 'https://cdn.example/logo.png';
        slide.Regions[0].ImageUrl = 'https://cdn.example/image.png';
        const plan = BuildSlideRenderPlan(slide, deck);
        expect(RenderSlideSceneHtml(plan)).toContain('https://cdn.example');
        expect(RenderSlideSceneHtml(plan,{Mode:'offline'})).not.toContain('https://cdn.example');
    });
});
