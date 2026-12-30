import { describe, it, expect, beforeEach } from 'vitest';
import {
    BuildBlockIdentityBinding,
    BuildEmbeddedArtifactFrozenSnapshotCacheKey,
    ComputeFrozenSnapshotHash,
    ExtractSafeZipArchive,
    ProjectDiagramForFreeze,
    SetFrozenSnapshotSigningSecret,
    SpreadsheetEngine,
    VerifyAndProjectFrozenBlockForExport,
    VerifyProtectedDiagramFrozenBlock,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
    type SlideDeckHostAdapter,
    type SlideRegionSpec,
    type SlideSpec,
    type SpreadsheetEmbeddedArtifactSpec,
} from '../index.js';
import type { DiagramDocument } from '@memberjunction/diagram-core';

const TEST_SECRET = 'icf-hosts-frozen-hmac-secret-key-at-least-32-utf8-bytes-2026!';
const HOST_DECK_ID = 'aaaa1111-1111-4111-8111-111111111111';
const DIAG_ID = 'bbbb2222-2222-4222-8222-222222222222';
const DIAG_VER_ID = 'cccc3333-3333-4333-8333-333333333333';

function makeIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-hosts-diag',
        Title: 'ICF Standards Review Architecture',
        Pages: [{ ID: 'page-main', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-main', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'n1',
                Kind: 'process',
                Label: 'Evidence Register',
                Position: { X: 40, Y: 40 },
                Size: { Width: 220, Height: 80 },
                Ports: [],
                PageID: 'page-main',
                LayerID: 'layer-1',
            },
        ],
        Edges: [],
    };
}

describe('PR1-S43 Sheets & Slides host integration for Diagram/Workflow embeds (§2.7)', () => {
    beforeEach(() => {
        SetFrozenSnapshotSigningSecret(TEST_SECRET);
    });

    it('preserves PageID, EmbedMode, and FrozenSnapshot on SpreadsheetEmbeddedArtifactSpec through workbook serialization', () => {
        const engine = new SpreadsheetEngine();
        const wb = engine.CreateEmptyWorkbook('ICF Board Tracker');
        const scene = ProjectDiagramForFreeze(makeIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: DIAG_ID,
            SourceVersionID: DIAG_VER_ID,
            PageID: 'page-main',
        });

        const embed: SpreadsheetEmbeddedArtifactSpec = {
            EmbedID: 'emb-diag-1',
            Title: 'ICF Standards Review Architecture',
            ArtifactID: DIAG_ID,
            ArtifactVersionID: DIAG_VER_ID,
            ArtifactTypeName: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
            AnchorCell: 'F2',
            WidthPx: 520,
            HeightPx: 340,
            AllowInlineEdit: false,
            SourceKind: 'artifact',
            TargetID: DIAG_ID,
            PageID: 'page-main',
            EmbedMode: 'Link',
            DisplayMode: 'snapshot',
            FrozenSnapshot: {
                FrozenAt: '2026-12-29T12:00:00.000Z',
                FrozenByUserID: 'u-1',
                FrozenByUserName: 'Claire Dubois',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContentSnapshot: JSON.stringify(scene),
                ArtifactTypeSnapshot: 'Diagram',
                SecurityWarningAcknowledged: true,
            },
        };
        wb.Worksheets[0].EmbeddedArtifacts.push(embed);

        const serialized = engine.SerializeWorkbook(wb);
        const reparsed = engine.ParseWorkbook(serialized);
        expect(reparsed.Worksheets[0].EmbeddedArtifacts).toHaveLength(1);
        const loaded = reparsed.Worksheets[0].EmbeddedArtifacts[0];
        expect(loaded.PageID).toBe('page-main');
        expect(loaded.EmbedMode).toBe('Link');
        expect(loaded.ArtifactTypeName).toBe('Diagram');
        expect(loaded.DisplayMode).toBe('snapshot');
    });

    it('forwards HostArtifactID in SlideDeckEngine VerifyAndProjectFrozenBlockForExport and fails closed when omitted', () => {
        const scene = ProjectDiagramForFreeze(makeIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: DIAG_ID,
            SourceVersionID: DIAG_VER_ID,
            PageID: 'page-main',
        });
        const baseBlock: DocumentBlockSpec = {
            BlockID: 'slide-diag-1',
            Kind: 'Artifact',
            Mode: 'Frozen',
            ArtifactID: DIAG_ID,
            ArtifactType: 'Diagram',
            VersionID: DIAG_VER_ID,
            PageID: 'page-main',
            EmbedMode: 'Link',
        };
        const snapBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-29T12:00:00.000Z',
            FrozenByUserID: 'u-1',
            FrozenByUserName: 'Claire Dubois',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: JSON.stringify(scene),
            ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(baseBlock, HOST_DECK_ID),
        };
        const signedBlock: DocumentBlockSpec = {
            ...baseBlock,
            FrozenSnapshot: {
                ...snapBase,
                SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, TEST_SECRET),
            },
        };

        const slide = { SlideID: 's1', SlideNumber: 1, Layout: 'Blank', Title: 'Architecture', Regions: [] } as unknown as SlideSpec;
        const region = { RegionID: 'r1', Kind: 'mj-block', Label: 'Diagram', BlockSpec: signedBlock } as unknown as SlideRegionSpec;

        const observedHosts: Array<string | null | undefined> = [];
        const adapter: SlideDeckHostAdapter = {
            ProjectFrozenSnapshotForViewer: (spec, _user, _provider, hostArtifactId) => {
                observedHosts.push(hostArtifactId);
                const check = VerifyProtectedDiagramFrozenBlock(
                    {
                        BlockID: spec.BlockID ?? 'slide-diag-1',
                        Kind: spec.Kind,
                        Mode: 'Frozen',
                        ArtifactID: spec.ArtifactID,
                        ArtifactType: spec.ArtifactType,
                        VersionID: spec.VersionID,
                        PageID: spec.PageID,
                        FrozenSnapshot: spec.FrozenSnapshot,
                    },
                    hostArtifactId,
                    TEST_SECRET,
                );
                return check.Valid
                    ? { Allowed: true, Snapshot: spec.FrozenSnapshot ?? null, Columns: [], Rows: [] }
                    : { Allowed: false, Snapshot: null, Columns: [], Rows: [], ErrorMessage: check.ErrorMessage };
            },
        };

        // Missing HostArtifactID fails closed!
        const missingHost = VerifyAndProjectFrozenBlockForExport(slide, region, signedBlock, { HostAdapter: adapter });
        expect(missingHost.Verified).toBe(false);
        expect(missingHost.FlsAllowed).toBe(false);

        // Matching HostArtifactID verifies and forwards HostArtifactID to host adapter!
        const ok = VerifyAndProjectFrozenBlockForExport(slide, region, signedBlock, {
            HostArtifactID: HOST_DECK_ID,
            HostAdapter: adapter,
        });
        expect(ok.Verified).toBe(true);
        expect(ok.FlsAllowed).toBe(true);
        expect(observedHosts).toEqual([HOST_DECK_ID]);

        // Tampered outer PageID fails closed!
        const badPage = VerifyAndProjectFrozenBlockForExport(
            slide,
            region,
            { ...signedBlock, PageID: 'page-tampered' },
            { HostArtifactID: HOST_DECK_ID, HostAdapter: adapter },
        );
        expect(badPage.Verified).toBe(false);
        expect(badPage.FlsAllowed).toBe(false);
    });

    it('emits verified OOXML vector drawing parts in SpreadsheetEngine.ExportToXlsxBytes and fails closed without HostArtifactID (F-7)', () => {
        const hostSheetId = 'dddd4444-4444-4444-8444-444444444444';
        const engine = new SpreadsheetEngine();
        const wb = engine.CreateEmptyWorkbook('ICF Production Export Workbook');
        engine.SetCell(wb, wb.Worksheets[0].SheetID, 'A1', { Value: 'ICF Lot' });
        engine.SetCell(wb, wb.Worksheets[0].SheetID, 'B1', { Value: 'Claire Dubois' });

        const scene = ProjectDiagramForFreeze(makeIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: DIAG_ID,
            SourceVersionID: DIAG_VER_ID,
            PageID: 'page-main',
        });
        const baseBlock: DocumentBlockSpec = {
            BlockID: 'emb-prod-diag',
            Kind: 'Artifact',
            Mode: 'Frozen',
            ArtifactID: DIAG_ID,
            ArtifactType: 'Diagram',
            VersionID: DIAG_VER_ID,
            PageID: 'page-main',
            EmbedMode: 'Link',
        };
        const snapBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-29T12:00:00.000Z',
            FrozenByUserID: 'u-1',
            FrozenByUserName: 'Claire Dubois',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: JSON.stringify(scene),
            ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(baseBlock, hostSheetId),
        };
        const signedSnap: FrozenBlockSnapshot = {
            ...snapBase,
            SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, TEST_SECRET),
        };

        const embed: SpreadsheetEmbeddedArtifactSpec = {
            EmbedID: 'emb-prod-diag',
            Title: 'ICF Standards Review Architecture',
            ArtifactID: DIAG_ID,
            ArtifactVersionID: DIAG_VER_ID,
            VersionID: DIAG_VER_ID,
            Mode: 'Frozen',
            ArtifactTypeName: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
            AnchorCell: 'F2',
            WidthPx: 520,
            HeightPx: 340,
            AllowInlineEdit: false,
            SourceKind: 'artifact',
            TargetID: DIAG_ID,
            PageID: 'page-main',
            EmbedMode: 'Link',
            DisplayMode: 'snapshot',
            FrozenSnapshot: signedSnap,
        };
        wb.Worksheets[0].EmbeddedArtifacts.push(embed);

        // 1. Verified server export (direct HMAC + HostArtifactID)
        const bytes = engine.ExportToXlsxBytes(wb, true, { HostArtifactID: hostSheetId, Strict: true });
        const entries = ExtractSafeZipArchive(bytes);
        const decoder = new TextDecoder();
        expect(entries.has('xl/drawings/drawing1.xml')).toBe(true);
        expect(entries.has('xl/drawings/_rels/drawing1.xml.rels')).toBe(true);
        expect(entries.has('xl/media/diagram-vector-1.svg')).toBe(true);
        expect(entries.has('xl/media/diagram-vector-1.png')).toBe(true);

        const drawingXml = decoder.decode(entries.get('xl/drawings/drawing1.xml')!);
        expect(drawingXml).toContain('<xdr:twoCellAnchor>');
        expect(drawingXml).toContain('<xdr:col>5</xdr:col>'); // Column F (0-indexed = 5)
        expect(drawingXml).toContain('<xdr:row>1</xdr:row>'); // Row 2 (0-indexed = 1)
        expect(drawingXml).toContain('asvg:svgBlip');

        const svgXml = decoder.decode(entries.get('xl/media/diagram-vector-1.svg')!);
        expect(svgXml).toContain('<svg');
        expect(svgXml).toContain('Evidence Register');

        // Legible 480x300 structural PNG fallback (IHDR bytes 16..23)
        const pngBytes = entries.get('xl/media/diagram-vector-1.png')!;
        expect(pngBytes[0]).toBe(0x89);
        const pngView = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
        expect(pngView.getUint32(16, false)).toBe(480);
        expect(pngView.getUint32(20, false)).toBe(300);

        const contentTypes = decoder.decode(entries.get('[Content_Types].xml')!);
        expect(contentTypes).toContain('Extension="svg"');
        expect(contentTypes).toContain('Extension="png"');
        expect(contentTypes).toContain('/xl/drawings/drawing1.xml');

        // Reopen round-trip preserves workbook data and pinned embed metadata
        const reopened = engine.ImportFromXlsxBytes(bytes);
        expect(reopened.Worksheets[0].EmbeddedArtifacts[0]?.PageID).toBe('page-main');
        expect(reopened.Worksheets[0].EmbeddedArtifacts[0]?.VersionID).toBe(DIAG_VER_ID);

        // 2. Browser export path using VerifiedFrozenSnapshotKeys with NO browser HMAC secret
        SetFrozenSnapshotSigningSecret(null);
        const verifiedKey = BuildEmbeddedArtifactFrozenSnapshotCacheKey(embed, hostSheetId);
        const browserBytes = engine.ExportToXlsxBytes(wb, true, {
            HostArtifactID: hostSheetId,
            VerifiedFrozenSnapshotKeys: new Set([verifiedKey]),
            Strict: true,
        });
        const browserEntries = ExtractSafeZipArchive(browserBytes);
        expect(browserEntries.has('xl/media/diagram-vector-1.svg')).toBe(true);

        // 3. Fail-closed without HostArtifactID
        expect(() => engine.ExportToXlsxBytes(wb, true, { Strict: true })).toThrow(/HostArtifactID/i);
        const unverifiedBytes = engine.ExportToXlsxBytes(wb, true);
        const unverifiedEntries = ExtractSafeZipArchive(unverifiedBytes);
        expect(unverifiedEntries.has('xl/media/diagram-vector-1.svg')).toBe(false);
        const unverifiedReopened = engine.ImportFromXlsxBytes(unverifiedBytes);
        expect(unverifiedReopened.Worksheets[0].EmbeddedArtifacts[0]?.FrozenSnapshot?.ArtifactContentSnapshot).toBe('');
    });

    it('exports live Diagram embeds with authorized viewer results, emits labeled placeholders + warnings when missing/denied, and throws in Strict mode (F-4)', () => {
        const engine = new SpreadsheetEngine();
        const wb = engine.CreateEmptyWorkbook('ICF Live Embed Sheet');
        wb.Worksheets[0].EmbeddedArtifacts.push({
            EmbedID: 'emb-live-diag',
            Title: 'ICF Live Governance Flow',
            ArtifactID: DIAG_ID,
            ArtifactTypeName: 'Diagram',
            AnchorCell: 'E4',
            WidthPx: 480,
            HeightPx: 300,
            AllowInlineEdit: false,
            SourceKind: 'artifact',
            TargetID: DIAG_ID,
            PageID: 'page-main',
            EmbedMode: 'Link',
            DisplayMode: 'live',
        });

        // 1. Missing live result in non-strict mode -> emits warning + labeled placeholder cell mentioning title
        const missingWarnings: string[] = [];
        const missingBytes = engine.ExportToXlsxBytes(wb, true, {
            HostArtifactID: '11111111-1111-4111-8111-999999999999',
            WarningsOut: missingWarnings,
        });
        expect(missingWarnings.length).toBe(1);
        expect(missingWarnings[0]).toContain('ICF Live Governance Flow');
        const missingEntries = ExtractSafeZipArchive(missingBytes);
        const decoder = new TextDecoder();
        const sheetXml = decoder.decode(missingEntries.get('xl/worksheets/sheet1.xml')!);
        const sharedStrings = missingEntries.has('xl/sharedStrings.xml')
            ? decoder.decode(missingEntries.get('xl/sharedStrings.xml')!)
            : '';
        expect(`${sheetXml}\n${sharedStrings}`).toContain('ICF Live Governance Flow');
        expect(missingEntries.has('xl/media/diagram-vector-1.svg')).toBe(false);

        // 2. Missing live result in Strict mode -> MUST throw!
        expect(() =>
            engine.ExportToXlsxBytes(wb, true, {
                HostArtifactID: '11111111-1111-4111-8111-999999999999',
                Strict: true,
            }),
        ).toThrow(/ICF Live Governance Flow/i);

        // 3. Denied live result in non-strict mode -> labeled placeholder + warning, strict throws
        const deniedWarnings: string[] = [];
        const deniedMap = new Map([
            [
                'emb-live-diag',
                {
                    BlockID: 'emb-live-diag',
                    Kind: 'Artifact' as const,
                    Mode: 'Live' as const,
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: 'Access denied',
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0,
                },
            ],
        ]);
        const deniedBytes = engine.ExportToXlsxBytes(wb, true, {
            LiveEmbedResultsByEmbedId: deniedMap,
            WarningsOut: deniedWarnings,
        });
        expect(deniedWarnings.length).toBe(1);
        expect(deniedWarnings[0]).toContain('Access denied');
        expect(ExtractSafeZipArchive(deniedBytes).has('xl/media/diagram-vector-1.svg')).toBe(false);
        expect(() =>
            engine.ExportToXlsxBytes(wb, true, {
                LiveEmbedResultsByEmbedId: deniedMap,
                Strict: true,
            }),
        ).toThrow(/Access denied/i);

        // 4. Authorized live projected scene -> emits vector drawing + SVG + legible PNG with zero warnings
        const projectedScene = ProjectDiagramForFreeze(makeIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: DIAG_ID,
            SourceVersionID: DIAG_VER_ID,
            PageID: 'page-main',
        });
        const liveWarnings: string[] = [];
        const liveBytes = engine.ExportToXlsxBytes(wb, true, {
            HostArtifactID: '11111111-1111-4111-8111-999999999999',
            LiveEmbedResultsByEmbedId: new Map([
                [
                    'emb-live-diag',
                    {
                        BlockID: 'emb-live-diag',
                        Kind: 'Artifact',
                        Mode: 'Live',
                        Success: true,
                        Columns: [],
                        Rows: [],
                        TotalRowCount: 0,
                        ArtifactContent: JSON.stringify(projectedScene),
                        ArtifactType: 'Diagram',
                    },
                ],
            ]),
            WarningsOut: liveWarnings,
            Strict: true,
        });
        expect(liveWarnings).toEqual([]);
        const liveEntries = ExtractSafeZipArchive(liveBytes);
        expect(liveEntries.has('xl/drawings/drawing1.xml')).toBe(true);
        expect(liveEntries.has('xl/media/diagram-vector-1.svg')).toBe(true);
        expect(liveEntries.has('xl/media/diagram-vector-1.png')).toBe(true);
        expect(decoder.decode(liveEntries.get('xl/media/diagram-vector-1.svg')!)).toContain('Evidence Register');
    });
});
