import { describe, it, expect, beforeEach } from 'vitest';
import {
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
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
});
