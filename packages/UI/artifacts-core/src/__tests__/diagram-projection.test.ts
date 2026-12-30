import { describe, it, expect } from 'vitest';
import {
    AdaptBrandKitToDiagramTheme,
    AdmitDiagramLiveEmbedTraversal,
    BuildBlockIdentityBinding,
    BuildCanonicalDiagramSuggestionRecord,
    BuildDiagramCardCacheKey,
    BuildDisplaySafeCardResult,
    BuildFrozenSnapshotCacheKey,
    CompareDiagramFrozenScenes,
    ComputeDiagramSuggestionTargetHash,
    ComputeFrozenSnapshotHash,
    CreateDiagramEmbedTraversalState,
    DecodeDiagramCommentAnchor,
    DefaultProjectFrozenSnapshotForViewer,
    EncodeDiagramCommentAnchor,
    HasDuplicateJsonKeys,
    MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH,
    NormalizeDiagramSuggestion,
    ParseArtifactCommentAnchor,
    ProjectDiagramForFreeze,
    RenderProjectedFrozenSceneToSvg,
    ResolveInlineDocumentArtifact,
    ResolveInlineDocumentArtifactIsolated,
    SpreadsheetEngine,
    UnfreezeDocumentBlock,
    ValidateDiagramCardSpec,
    ValidateDiagramReviewSlice,
    ValidateFrozenBlockSnapshot,
    ValidateProjectedFrozenDiagramScene,
    VerifyDiagramAnchorMetadataMatch,
    VerifyProtectedDiagramFrozenBlock,
    WORKFLOW_CANONICAL_PAGE_ID,
    type BrandKitThemeInput,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
} from '../index.js';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { CreateWorkflowDraft, type WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';

const TEST_HMAC_SECRET = 'icf-test-frozen-hmac-secret-key-minimum-32-utf8-bytes-2026!';
const HOST_ARTIFACT_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_DIAGRAM_ID = '22222222-2222-4222-8222-222222222222';
const SOURCE_VERSION_ID = '33333333-3333-4333-8333-333333333333';
const SOURCE_WORKFLOW_ID = '44444444-4444-4444-8444-444444444444';
const SOURCE_WF_VERSION_ID = '55555555-5555-4555-8555-555555555555';

function buildIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-cup-board-diagram',
        Title: 'ICF World Cheese Cup Judging Overview',
        Description: 'SECRET_DIAGRAM_DESCRIPTION_SENTINEL',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [
            { ID: 'page-overview', Name: 'Overview', Order: 0 },
            { ID: 'page-scoring', Name: 'Scoring Details', Order: 1 },
        ],
        Layers: [
            { ID: 'layer-main', PageID: 'page-overview', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-scoring', PageID: 'page-scoring', Name: 'Scoring', Order: 0, Visible: true, Locked: false },
        ],
        Groups: [
            {
                ID: 'grp-tasting',
                Kind: 'group',
                Label: 'Blind Tasting Flight',
                Position: { X: 40, Y: 40 },
                Size: { Width: 360, Height: 220 },
                PageID: 'page-overview',
                LayerID: 'layer-main',
                Data: { SecretGroupMeta: 'SENTINEL_GROUP_DATA' },
            },
        ],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Claire Dubois Flight Intake',
                Subtitle: 'Initial intake',
                Description: 'SENTINEL_NODE_DESC',
                StatusMessage: 'SENTINEL_STATUS_MSG',
                Position: { X: 80, Y: 80 },
                Size: { Width: 240, Height: 90 },
                Ports: [
                    { ID: 'node-intake:out', Direction: 'output', Side: 'bottom' },
                ],
                GroupID: 'grp-tasting',
                PageID: 'page-overview',
                LayerID: 'layer-main',
                Data: { SecretRowValue: 'SENTINEL_AMOUNT_998877' },
            },
            {
                ID: 'node-kpi',
                Kind: 'card',
                Label: 'SENTINEL_CARD_LABEL_998877',
                Subtitle: 'SENTINEL_CARD_SUBTITLE_998877',
                Status: 'error',
                AccentColor: '#ef4444',
                Position: { X: 80, Y: 280 },
                Size: { Width: 260, Height: 140 },
                Ports: [
                    { ID: 'node-kpi:in', Direction: 'input', Side: 'top' },
                ],
                Badges: [{ Label: 'Amount', Value: 'SENTINEL_BADGE_998877' }],
                Card: {
                    Kind: 'EntityView',
                    ViewID: '99999999-9999-4999-8999-999999999999',
                    EntityName: 'ICF: Confidential Sponsorship Grants',
                    ValueField: 'ConfidentialAmount',
                    Display: 'kpi',
                },
                PageID: 'page-overview',
                LayerID: 'layer-main',
                Data: { ResolvedValue: 'SENTINEL_KPI_VALUE_998877' },
            },
            {
                ID: 'node-scoring',
                Kind: 'process',
                Label: 'Jury Calibration',
                Position: { X: 100, Y: 100 },
                Size: { Width: 220, Height: 80 },
                Ports: [],
                PageID: 'page-scoring',
                LayerID: 'layer-scoring',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'node-intake:out',
                TargetNodeID: 'node-kpi',
                TargetPortID: 'node-kpi:in',
                Label: 'Qualified',
                PageID: 'page-overview',
                LayerID: 'layer-main',
                Data: { InternalEdgeNote: 'SENTINEL_EDGE_DATA' },
            },
        ],
        Annotations: [
            {
                ID: 'ann-1',
                Kind: 'callout',
                Text: 'Claire review note',
                Position: { X: 440, Y: 90 },
                Size: { Width: 200, Height: 100 },
                PageID: 'page-overview',
                LayerID: 'layer-main',
            },
        ],
        Metadata: { InternalOwnerToken: 'SENTINEL_DOC_METADATA' },
    };
}

function buildIcfWorkflowDraft(): WorkflowDraftDocument {
    const draft = CreateWorkflowDraft({
        Name: 'ICF Member Renewal Review',
        Description: 'SENTINEL_AGENT_DESC',
        TypeConfiguration: JSON.stringify({
            secretConfigKey: 'SENTINEL_TYPE_CONFIG_SECRET',
            diagram: {
                SchemaVersion: 1,
                Direction: 'TB',
                NodesByStepID: {
                    'step-intake': { Position: { X: 120, Y: 80 }, Size: { Width: 240, Height: 84 }, GroupID: 'phase-intake', Shape: 'start-end' },
                    'step-decision': { Position: { X: 120, Y: 220 }, Size: { Width: 240, Height: 84 }, Shape: 'decision' },
                    'step-draft': { Position: { X: 40, Y: 380 }, Size: { Width: 220, Height: 84 } },
                    'step-hold': { Position: { X: 320, Y: 380 }, Size: { Width: 220, Height: 84 } },
                },
                GroupsByID: {
                    'phase-intake': {
                        ID: 'phase-intake',
                        Kind: 'group',
                        Label: 'Intake Phase',
                        Position: { X: 80, Y: 40 },
                        Size: { Width: 320, Height: 160 },
                    },
                },
            },
        }),
    });
    draft.StepsByID = {
        'step-intake': {
            Name: 'Intake Member Signals',
            StepType: 'Human',
            StartingStep: true,
            Sequence: 1,
            PromptText: 'SENTINEL_PROMPT_TEXT_TOP_SECRET',
            ActionInputMapping: { apiKey: 'SENTINEL_INPUT_MAPPING' },
            ActionOutputMapping: { target: 'SENTINEL_OUTPUT_MAPPING' },
            Configuration: { secretNested: 'SENTINEL_NESTED_CONFIG' },
        },
        'step-decision': {
            Name: 'Triage Renewal Path',
            StepType: 'Decision',
            StartingStep: false,
            Sequence: 2,
            Configuration: { key: 'triage', secretThreshold: 'SENTINEL_DECISION_CFG' },
        },
        'step-draft': {
            Name: 'Prepare Outreach Draft',
            StepType: 'Human',
            StartingStep: false,
            Sequence: 3,
        },
        'step-hold': {
            Name: 'Hold for Claire Review',
            StepType: 'Human',
            StartingStep: false,
            Sequence: 4,
        },
    };
    draft.PathsByID = {
        'path-1': {
            OriginStepID: 'step-intake',
            DestinationStepID: 'step-decision',
            Priority: 1,
            Sequence: 1,
            Condition: 'SENTINEL_PATH_CONDITION_1',
            Description: 'SENTINEL_PATH_DESC_1',
        },
        'path-2': {
            OriginStepID: 'step-decision',
            DestinationStepID: 'step-draft',
            Priority: 1,
            Sequence: 2,
            Condition: "payload.tier === 'SENTINEL_BRANCH_COND_A'",
            Description: 'SENTINEL_BRANCH_DESC_A',
        },
        'path-3': {
            OriginStepID: 'step-decision',
            DestinationStepID: 'step-hold',
            Priority: 2,
            Sequence: 3,
            Condition: "payload.tier === 'SENTINEL_BRANCH_COND_B'",
            Description: 'SENTINEL_BRANCH_DESC_B',
        },
    };
    draft.TriggersByID = {
        'trig-1': { Type: 'Schedule', Cron: '0 9 * * 1', Timezone: 'SENTINEL_TZ' },
    };
    draft.Notifications = { Condition: 'OnFailure', Recipients: ['SENTINEL_RECIPIENT@icf.example'] };
    return draft;
}

describe('ProjectDiagramForFreeze & strict verification (§2.7.2–2.7.4)', () => {
    it('projects a Diagram into a closed scene, masks every card, and strips all Data/Metadata/Card identifiers', () => {
        const doc = buildIcfDiagram();
        const scene = ProjectDiagramForFreeze(doc, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID.toUpperCase(),
            SourceVersionID: SOURCE_VERSION_ID.toUpperCase(),
            PageID: 'page-overview',
            Appearance: 'light',
        });

        expect(scene.SceneSchema).toBe(1);
        expect(scene.SourceType).toBe('Diagram');
        expect(scene.SourceArtifactID).toBe(SOURCE_DIAGRAM_ID);
        expect(scene.SourceVersionID).toBe(SOURCE_VERSION_ID);
        expect(scene.PageID).toBe('page-overview');
        expect(scene.Nodes.map((n) => n.SceneID)).toEqual(['n-0', 'n-1']);
        const maskedNode = scene.Nodes.find((n) => n.HasMaskedCard)!;
        expect(maskedNode.Label).toBe('Restricted card');
        expect(maskedNode.TextRuns.every((r) => r.Text === 'Restricted card')).toBe(true);
        expect(maskedNode.SubtitleRuns).toHaveLength(0);
        expect(scene.Cards).toHaveLength(1);
        expect(scene.Cards[0].Label).toBe('Restricted card');

        // Verify every scene root key conforms to the server frozen-scene allowlist
        const serverAllowedRootKeys = new Set([
            'SceneSchema', 'SourceType', 'SourceArtifactID', 'SourceVersionID', 'PageID',
            'Bounds', 'Width', 'Height', 'Theme', 'Elements', 'Primitives', 'Groups',
            'Nodes', 'Edges', 'Annotations', 'Cards', 'Title',
        ]);
        for (const key of Object.keys(scene)) {
            expect(serverAllowedRootKeys.has(key)).toBe(true);
        }

        const serialized = JSON.stringify(scene);
        expect(serialized).toContain('Claire Dubois Flight Intake');
        expect(serialized).toContain('Restricted card');
        expect(serialized).not.toContain('SENTINEL_');
        expect(serialized).not.toContain('#ef4444');
        expect(serialized).not.toContain('ConfidentialAmount');
        expect(serialized).not.toContain('99999999-9999-4999-8999-999999999999');
        expect(serialized).not.toContain('ICF: Confidential Sponsorship Grants');

        const svg = RenderProjectedFrozenSceneToSvg(scene);
        expect(svg).toContain('<svg');
        expect(svg).toContain('Restricted card');
        expect(svg).not.toContain('SENTINEL_');
        expect(svg).not.toContain('var(--');
    });

    it('projects a Workflow draft using only safe step labels, group headings, and generic branch ordinals', () => {
        const draft = buildIcfWorkflowDraft();
        const scene = ProjectDiagramForFreeze(draft, {
            SourceType: 'Workflow',
            SourceArtifactID: SOURCE_WORKFLOW_ID,
            SourceVersionID: SOURCE_WF_VERSION_ID,
            PageID: WORKFLOW_CANONICAL_PAGE_ID,
        });

        expect(scene.SourceType).toBe('Workflow');
        expect(scene.PageID).toBe('flow');
        expect(scene.Annotations).toHaveLength(0);
        expect(scene.Groups.map((g) => g.Label)).toEqual(['Intake Phase']);
        expect(scene.Nodes.map((n) => n.Label)).toEqual([
            'Intake Member Signals',
            'Triage Renewal Path',
            'Prepare Outreach Draft',
            'Hold for Claire Review',
        ]);
        const branchLabels = scene.Edges.map((e) => e.Label).filter(Boolean);
        expect(branchLabels).toEqual(['Branch 1', 'Branch 2']);

        const serialized = JSON.stringify(scene);
        expect(serialized).not.toContain('SENTINEL_');
        expect(serialized).not.toContain('PromptText');
        expect(serialized).not.toContain('ActionInputMapping');
        expect(serialized).not.toContain('ActionOutputMapping');
        expect(serialized).not.toContain('secretConfigKey');
        expect(serialized).not.toContain('secretThreshold');
    });

    it('rejects every selector tamper, duplicate JSON key, extra field, and missing host binding', () => {
        const doc = buildIcfDiagram();
        const scene = ProjectDiagramForFreeze(doc, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
        });
        const sceneJson = JSON.stringify(scene);

        const baseSpec: DocumentBlockSpec = {
            BlockID: 'blk-diagram-1',
            Kind: 'Artifact',
            Mode: 'Frozen',
            ArtifactID: SOURCE_DIAGRAM_ID,
            ArtifactType: 'Diagram',
            VersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
            EmbedMode: 'Link',
        };
        const binding = BuildBlockIdentityBinding(baseSpec, HOST_ARTIFACT_ID);
        const snapBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-29T12:00:00.000Z',
            FrozenByUserID: 'user-owner',
            FrozenByUserName: 'ICF Owner',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: sceneJson,
            ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true,
            Binding: binding,
        };
        const signedSnap: FrozenBlockSnapshot = {
            ...snapBase,
            SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, TEST_HMAC_SECRET),
        };
        const signedSpec: DocumentBlockSpec = { ...baseSpec, FrozenSnapshot: signedSnap };

        expect(VerifyProtectedDiagramFrozenBlock(signedSpec, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(true);
        // Missing host ID fails closed
        expect(VerifyProtectedDiagramFrozenBlock(signedSpec, '', TEST_HMAC_SECRET).Valid).toBe(false);
        // Wrong host ID fails
        expect(VerifyProtectedDiagramFrozenBlock(signedSpec, '99999999-1111-4111-8111-111111111111', TEST_HMAC_SECRET).Valid).toBe(false);
        // Outer version tamper fails even though inner HMAC still matches original scene
        expect(VerifyProtectedDiagramFrozenBlock({ ...signedSpec, VersionID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(false);
        // Outer page tamper fails even though inner HMAC still matches original scene
        expect(VerifyProtectedDiagramFrozenBlock({ ...signedSpec, PageID: 'page-scoring' }, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(false);
        // Outer ArtifactType tamper fails
        expect(VerifyProtectedDiagramFrozenBlock({ ...signedSpec, ArtifactType: 'Workflow' }, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(false);
        // Duplicate JSON keys rejected
        const dupJson = sceneJson.replace('"SceneSchema":1,', '"SceneSchema":1,"SceneSchema":1,');
        expect(HasDuplicateJsonKeys(dupJson)).toBe(true);
        expect(ValidateProjectedFrozenDiagramScene(dupJson).Valid).toBe(false);
        // Extra root field rejected
        const extraFieldJson = JSON.stringify({ ...scene, UnexpectedField: 'tamper' });
        expect(ValidateProjectedFrozenDiagramScene(extraFieldJson).Valid).toBe(false);
        // Tampered card mask label rejected
        const tamperedMask = {
            ...scene,
            Cards: [{ ...scene.Cards[0], Label: 'Leaked $100k' }],
        };
        expect(ValidateProjectedFrozenDiagramScene(JSON.stringify(tamperedMask)).Valid).toBe(false);
        // Tampered masked node label rejected
        const tamperedNode = {
            ...scene,
            Nodes: scene.Nodes.map((n) => (n.HasMaskedCard ? { ...n, Label: 'Leaked Card Title' } : n)),
        };
        expect(ValidateProjectedFrozenDiagramScene(JSON.stringify(tamperedNode)).Valid).toBe(false);
        // Sheet EmbeddedArtifact binding Kind alias matches Artifact-signed snapshot one-way only
        expect(
            ValidateFrozenBlockSnapshot(signedSnap, TEST_HMAC_SECRET, {
                ArtifactID: HOST_ARTIFACT_ID,
                BlockID: baseSpec.BlockID,
                Kind: 'EmbeddedArtifact',
                SourceTargetID: SOURCE_DIAGRAM_ID,
            }).Valid,
        ).toBe(true);
        expect(
            ValidateFrozenBlockSnapshot(signedSnap, TEST_HMAC_SECRET, {
                ArtifactID: HOST_ARTIFACT_ID,
                BlockID: baseSpec.BlockID,
                Kind: 'EntityView',
                SourceTargetID: SOURCE_DIAGRAM_ID,
            }).Valid,
        ).toBe(false);
        // Cache key changes when viewer/epoch/page/version change
        const key1 = BuildFrozenSnapshotCacheKey({ ...signedSpec, ViewerUserID: 'user-a', AuthorizationEpoch: 1 }, HOST_ARTIFACT_ID);
        const key2 = BuildFrozenSnapshotCacheKey({ ...signedSpec, ViewerUserID: 'user-b', AuthorizationEpoch: 1 }, HOST_ARTIFACT_ID);
        const key3 = BuildFrozenSnapshotCacheKey({ ...signedSpec, ViewerUserID: 'user-a', AuthorizationEpoch: 2 }, HOST_ARTIFACT_ID);
        const key4 = BuildFrozenSnapshotCacheKey({ ...signedSpec, PageID: 'page-scoring', ViewerUserID: 'user-a', AuthorizationEpoch: 1 }, HOST_ARTIFACT_ID);
        expect(new Set([key1, key2, key3, key4]).size).toBe(4);
    });
});

describe('Inline artifact resolution, cards, traversal budgets, anchors & host adapters', () => {
    it('projects inline Diagram and Workflow on both sync and isolated paths without leaking raw Workflow draft', async () => {
        const engine = new SpreadsheetEngine();
        const wfDraft = buildIcfWorkflowDraft();
        const wfSpec: DocumentBlockSpec = {
            BlockID: 'inline-wf',
            Kind: 'Artifact',
            Mode: 'Live',
            EmbedMode: 'Inline',
            ArtifactID: SOURCE_WORKFLOW_ID,
            ArtifactType: 'Workflow',
            VersionID: SOURCE_WF_VERSION_ID,
            PageID: 'flow',
        };
        const syncRes = ResolveInlineDocumentArtifact(engine, wfSpec, JSON.stringify(wfDraft), null, SOURCE_WF_VERSION_ID);
        const asyncRes = await ResolveInlineDocumentArtifactIsolated(engine, wfSpec, JSON.stringify(wfDraft), null, SOURCE_WF_VERSION_ID);
        expect(syncRes.Success).toBe(true);
        expect(asyncRes.Success).toBe(true);
        expect(syncRes.ArtifactContent).toBe(asyncRes.ArtifactContent);
        expect(syncRes.ArtifactContent).not.toContain('SENTINEL_');
        expect(syncRes.ArtifactContent).not.toContain('PromptText');
        expect(ValidateProjectedFrozenDiagramScene(syncRes.ArtifactContent, {
            SourceType: 'Workflow',
            SourceArtifactID: SOURCE_WORKFLOW_ID,
            SourceVersionID: SOURCE_WF_VERSION_ID,
            PageID: 'flow',
        }).Valid).toBe(true);
    });

    it('enforces card validation, unprovenanced query masking, cycle/hop/fanout budgets, and viewer cache keys', () => {
        expect(ValidateDiagramCardSpec({
            Kind: 'SavedQuery',
            QueryID: 'q-1',
            Parameters: { season: '2026', minScore: 85, verified: true },
            Display: 'kpi',
        }).Valid).toBe(true);
        expect(ValidateDiagramCardSpec({
            Kind: 'SavedQuery',
            QueryID: 'q-1',
            Parameters: { inject: '1; DROP TABLE Users' },
            Display: 'kpi',
        }).Valid).toBe(false);

        const maskedQuery = BuildDisplaySafeCardResult({
            OwnerID: 'n-1',
            Card: { Kind: 'SavedQuery', QueryID: 'q-1', Display: 'kpi', ValueField: 'Total' },
            Title: 'Total Score',
            Columns: [{ Name: 'Total', DisplayName: 'Total' }],
            Rows: [{ Total: 42 }],
            TotalRowCount: 1,
            ProvenanceVerified: false,
        });
        expect(maskedQuery.Status).toBe('masked');
        expect(maskedQuery.PlaceholderText).toBe('Restricted card');

        const root = CreateDiagramEmbedTraversalState('prov-a', HOST_ARTIFACT_ID);
        expect(AdmitDiagramLiveEmbedTraversal(root, 'prov-a', HOST_ARTIFACT_ID).Allowed).toBe(false);
        const hop1 = AdmitDiagramLiveEmbedTraversal(root, 'prov-a', SOURCE_DIAGRAM_ID);
        expect(hop1.Allowed).toBe(true);
        const hopBudgetBlocked = AdmitDiagramLiveEmbedTraversal(hop1.NextState!, 'prov-a', SOURCE_WORKFLOW_ID, { MaxHops: 1 });
        expect(hopBudgetBlocked.Allowed).toBe(false);
        expect(hopBudgetBlocked.MaskReason).toBe('hop-budget-exceeded');

        expect(BuildDiagramCardCacheKey({
            ProviderID: 'prov-a',
            UserID: '',
            PermissionEpoch: 1,
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            ProjectionKey: 'kpi:total',
        })).toBeNull();
    });

    it('encodes/decodes Diagram & Workflow DocBlock anchors (including >255 digest fallback) and validates review slices', () => {
        const normal = EncodeDiagramCommentAnchor('diagram', {
            Kind: 'node',
            PageID: 'page-overview',
            ElementID: 'node-intake',
        });
        expect(normal.IsDigest).toBe(false);
        expect(normal.AnchorKey.length).toBeLessThanOrEqual(MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH);
        expect(DecodeDiagramCommentAnchor(normal.AnchorKey)).toEqual({
            Domain: 'diagram',
            Anchor: { Kind: 'node', PageID: 'page-overview', ElementID: 'node-intake' },
        });

        const longElementId = 'step-'.repeat(70);
        const digested = EncodeDiagramCommentAnchor('workflow', {
            Kind: 'node',
            PageID: 'flow',
            ElementID: longElementId,
        });
        expect(digested.IsDigest).toBe(true);
        expect(digested.AnchorKey.length).toBeLessThanOrEqual(MAX_DOC_BLOCK_ANCHOR_KEY_LENGTH);
        expect(VerifyDiagramAnchorMetadataMatch(digested.AnchorKey, digested.CanonicalIdentity)).toBe(true);
        expect(DecodeDiagramCommentAnchor(digested.AnchorKey, digested.CanonicalIdentity)?.Anchor).toEqual({
            Kind: 'node',
            PageID: 'flow',
            ElementID: longElementId,
        });

        const parsedCommentAnchor = ParseArtifactCommentAnchor({
            Domain: 'diagram',
            PageID: 'page-overview',
            ElementKind: 'canvas',
            Point: { X: 120, Y: 240 },
        });
        expect(parsedCommentAnchor?.Domain).toBe('diagram');
        expect(parsedCommentAnchor?.Point).toEqual({ X: 120, Y: 240 });

        const targetHash = ComputeDiagramSuggestionTargetHash('page-overview', [{ ID: 'node-intake', Label: 'Old' }]);
        const origSlice = JSON.stringify({
            Domain: 'diagram',
            PageID: 'page-overview',
            ExpectedTargetHash: targetHash,
            OperationKind: 'update_node',
            AffectedElementIDs: ['node-intake'],
            Elements: [{ ID: 'node-intake', Label: 'Old' }],
        });
        const nextSlice = JSON.stringify({
            Domain: 'diagram',
            PageID: 'page-overview',
            ExpectedTargetHash: targetHash,
            OperationKind: 'update_node',
            AffectedElementIDs: ['node-intake'],
            Elements: [{ ID: 'node-intake', Label: 'New' }],
        });
        expect(ValidateDiagramReviewSlice(origSlice).Valid).toBe(true);
        expect(ValidateDiagramReviewSlice(JSON.stringify({
            Domain: 'workflow',
            PageID: 'flow',
            ExpectedTargetHash: targetHash,
            OperationKind: 'update_node',
            AffectedElementIDs: ['s1'],
            Elements: [{ ID: 's1', PromptText: 'LEAK' }],
        })).Valid).toBe(false);

        const canonicalRec = BuildCanonicalDiagramSuggestionRecord({
            SuggestionID: 'sug-1',
            Domain: 'diagram',
            Anchor: { Kind: 'node', PageID: 'page-overview', ElementID: 'node-intake' },
            AnchorKey: normal.AnchorKey,
            OriginalSlice: origSlice,
            ProposedReplacement: nextSlice,
            Rationale: 'Clarify intake step',
            AuthorName: 'Claire Dubois',
            CreatedAt: '2026-12-29T12:00:00.000Z',
            Status: 'Pending',
        }, SOURCE_DIAGRAM_ID);
        expect(NormalizeDiagramSuggestion(canonicalRec)?.SuggestionID).toBe('sug-1');
    });

    it('adapts ICF Brand Kit themes with WCAG contrast and fails closed in DefaultProjectFrozenSnapshotForViewer without spreading raw snapshot content', () => {
        const icfBrandKit: BrandKitThemeInput = {
            BrandKit: { ID: 'D862EB80-5635-5870-A342-C85C173EF39B', Name: 'ICF Artisan Heritage' },
            BrandKitVersion: { ID: 'A73B31F5-33A1-5464-B7E6-B9DC587CC781' },
            Style: {
                Palette: [
                    { Name: 'Primary', Value: '#6B2D1F' },
                    { Name: 'Accent', Value: '#C28B2C' },
                    { Name: 'Background', Value: '#FAF6F0' },
                    { Name: 'Surface', Value: '#FFFFFF' },
                    { Name: 'Text', Value: '#1F1A17' },
                ],
                Typography: [
                    { Role: 'Heading', FontFamily: 'Georgia, serif' },
                    { Role: 'Body', FontFamily: 'Inter, Arial, sans-serif' },
                ],
            },
        };
        const adapted = AdaptBrandKitToDiagramTheme(icfBrandKit, { Appearance: 'light' });
        expect(adapted.ThemeBinding.BrandKitID).toBe('D862EB80-5635-5870-A342-C85C173EF39B');
        expect(adapted.ThemeBinding.BrandKitVersionID).toBe('A73B31F5-33A1-5464-B7E6-B9DC587CC781');
        expect(adapted.TextContrastRatio!).toBeGreaterThanOrEqual(4.5);
        expect(adapted.GraphicalContrastRatio!).toBeGreaterThanOrEqual(3.0);

        const deniedDiagram = DefaultProjectFrozenSnapshotForViewer({
            Kind: 'Artifact',
            ArtifactType: 'Diagram',
            FrozenSnapshot: {
                FrozenAt: '2026-12-29T12:00:00.000Z',
                FrozenByUserID: 'u-1',
                FrozenByUserName: 'Owner',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContentSnapshot: '{"secret":"MUST_NOT_LEAK"}',
                ArtifactTypeSnapshot: 'Diagram',
                SecurityWarningAcknowledged: true,
            },
        });
        expect(deniedDiagram.Allowed).toBe(false);
        expect(deniedDiagram.Snapshot?.ArtifactContentSnapshot).toBe('');
        expect(deniedDiagram.Snapshot?.ArtifactTypeSnapshot).toBeUndefined();

        const sceneA = ProjectDiagramForFreeze(buildIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
        });
        const cmp = CompareDiagramFrozenScenes(sceneA, sceneA);
        expect(cmp.Valid).toBe(true);
        expect(cmp.AddedNodes).toBe(0);
        expect(cmp.ModifiedNodes).toBe(0);
        expect(cmp.AddedEdges).toBe(0);
        expect(cmp.RemovedEdges).toBe(0);
        expect(cmp.ModifiedEdges).toBe(0);
    });

    it('F-1: UnfreezeDocumentBlock restores unpinned VersionID when VersionPinnedByFreeze is true and preserves author-pinned VersionID when false, with HMAC coverage', () => {
        const scene = ProjectDiagramForFreeze(buildIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
        });
        const baseSpec: DocumentBlockSpec = {
            BlockID: 'blk-unfreeze-f1',
            Kind: 'Artifact',
            Mode: 'Frozen',
            ArtifactID: SOURCE_DIAGRAM_ID,
            ArtifactType: 'Diagram',
            VersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
            EmbedMode: 'Link',
            EmbedDisplayMode: 'snapshot',
        };
        const binding = BuildBlockIdentityBinding(baseSpec, HOST_ARTIFACT_ID);

        // 1. Freeze-pinned snapshot (original live block had VersionID: null)
        const unpinnedSnapBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-29T14:00:00.000Z',
            FrozenByUserID: 'user-claire',
            FrozenByUserName: 'Claire Dubois',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: JSON.stringify(scene),
            ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true,
            EmbedDisplayMode: 'snapshot',
            VersionPinnedByFreeze: true,
            Binding: binding,
        };
        const unpinnedHash = ComputeFrozenSnapshotHash(unpinnedSnapBase, TEST_HMAC_SECRET);
        const frozenUnpinned: DocumentBlockSpec = {
            ...baseSpec,
            FrozenSnapshot: { ...unpinnedSnapBase, SnapshotContentHash: unpinnedHash },
        };
        expect(VerifyProtectedDiagramFrozenBlock(frozenUnpinned, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(true);

        // Tampering VersionPinnedByFreeze breaks HMAC verification
        const tamperedFlag: DocumentBlockSpec = {
            ...frozenUnpinned,
            FrozenSnapshot: { ...frozenUnpinned.FrozenSnapshot!, VersionPinnedByFreeze: false },
        };
        expect(VerifyProtectedDiagramFrozenBlock(tamperedFlag, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(false);

        const unfrozenUnpinned = UnfreezeDocumentBlock(frozenUnpinned);
        expect(unfrozenUnpinned.Mode).toBe('Live');
        expect(unfrozenUnpinned.FrozenSnapshot).toBeUndefined();
        expect(unfrozenUnpinned.VersionID).toBeNull();
        expect(unfrozenUnpinned.EmbedDisplayMode).toBe('live');

        // 2. Author-pinned snapshot (original live block had explicit VersionID)
        const authorPinnedSnapBase: FrozenBlockSnapshot = {
            ...unpinnedSnapBase,
            VersionPinnedByFreeze: false,
        };
        const authorPinnedHash = ComputeFrozenSnapshotHash(authorPinnedSnapBase, TEST_HMAC_SECRET);
        const frozenAuthorPinned: DocumentBlockSpec = {
            ...baseSpec,
            FrozenSnapshot: { ...authorPinnedSnapBase, SnapshotContentHash: authorPinnedHash },
        };
        expect(VerifyProtectedDiagramFrozenBlock(frozenAuthorPinned, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(true);

        const unfrozenAuthorPinned = UnfreezeDocumentBlock(frozenAuthorPinned);
        expect(unfrozenAuthorPinned.Mode).toBe('Live');
        expect(unfrozenAuthorPinned.FrozenSnapshot).toBeUndefined();
        expect(unfrozenAuthorPinned.VersionID).toBe(SOURCE_VERSION_ID);
        expect(unfrozenAuthorPinned.EmbedDisplayMode).toBe('live');
    });

    it('F-3: CompareDiagramFrozenScenes matches nodes and connectors by content/geometry rather than ordinal SceneID', () => {
        const makeBaseDoc = (): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-diff-diagram',
            Title: 'ICF Diff Calibration',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-main', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-main', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp-intake',
                    Kind: 'group',
                    Label: 'Intake Phase',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 300, Height: 220 },
                    PageID: 'page-main',
                    LayerID: 'layer-1',
                    ZIndex: 0,
                },
            ],
            Nodes: [
                {
                    ID: 'node-b',
                    Kind: 'process',
                    Label: 'Batch Intake',
                    Position: { X: 60, Y: 60 },
                    Size: { Width: 180, Height: 70 },
                    Ports: [{ ID: 'node-b:out', Direction: 'output', Side: 'right' }],
                    PageID: 'page-main',
                    LayerID: 'layer-1',
                    ZIndex: 1,
                },
                {
                    ID: 'node-c',
                    Kind: 'process',
                    Label: 'Blind Calibration',
                    Position: { X: 360, Y: 60 },
                    Size: { Width: 180, Height: 70 },
                    Ports: [{ ID: 'node-c:in', Direction: 'input', Side: 'left' }],
                    PageID: 'page-main',
                    LayerID: 'layer-1',
                    ZIndex: 2,
                },
                {
                    ID: 'node-d',
                    Kind: 'decision',
                    Label: 'Board Sign-Off',
                    Position: { X: 360, Y: 220 },
                    Size: { Width: 180, Height: 70 },
                    Ports: [{ ID: 'node-d:in', Direction: 'input', Side: 'left' }],
                    PageID: 'page-main',
                    LayerID: 'layer-1',
                    ZIndex: 3,
                },
            ],
            Edges: [
                {
                    ID: 'edge-bc',
                    SourceNodeID: 'node-b',
                    SourcePortID: 'node-b:out',
                    TargetNodeID: 'node-c',
                    TargetPortID: 'node-c:in',
                    Label: 'Initial Route',
                    Routing: 'orthogonal',
                    LineStyle: 'solid',
                    EndMarker: 'arrow',
                    PageID: 'page-main',
                    LayerID: 'layer-1',
                    ZIndex: 0,
                },
            ],
            Annotations: [],
        });

        const v2VersionId = '33333333-3333-4333-8333-999999999999';
        const baseScene = ProjectDiagramForFreeze(makeBaseDoc(), {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            PageID: 'page-main',
        });

        // 1. Insert a new node that sorts FIRST (shifts all ordinal SceneIDs n-0..n-2 -> n-1..n-3)
        const docWithFirstInsert = makeBaseDoc();
        docWithFirstInsert.Nodes.unshift({
            ID: 'node-a',
            Kind: 'start-end',
            Label: 'Alpha Pre-Check',
            Position: { X: 60, Y: 260 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-main',
            LayerID: 'layer-1',
            ZIndex: 0,
        });
        const sceneFirstInsert = ProjectDiagramForFreeze(docWithFirstInsert, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: v2VersionId,
            PageID: 'page-main',
        });
        const cmpFirstInsert = CompareDiagramFrozenScenes(baseScene, sceneFirstInsert);
        expect(cmpFirstInsert.Valid).toBe(true);
        expect(cmpFirstInsert.VersionChanged).toBe(true);
        expect(cmpFirstInsert.AddedNodes).toBe(1);
        expect(cmpFirstInsert.RemovedNodes).toBe(0);
        expect(cmpFirstInsert.ModifiedNodes).toBe(0);
        expect(cmpFirstInsert.AddedEdges).toBe(0);
        expect(cmpFirstInsert.RemovedEdges).toBe(0);
        expect(cmpFirstInsert.ModifiedEdges).toBe(0);

        // 2. Retarget connector from node-c to node-d (same edge count, zero node changes)
        const docRetarget = makeBaseDoc();
        docRetarget.Edges[0] = {
            ...docRetarget.Edges[0],
            TargetNodeID: 'node-d',
            TargetPortID: 'node-d:in',
        };
        const sceneRetarget = ProjectDiagramForFreeze(docRetarget, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: v2VersionId,
            PageID: 'page-main',
        });
        const cmpRetarget = CompareDiagramFrozenScenes(baseScene, sceneRetarget);
        expect(cmpRetarget.Valid).toBe(true);
        expect(cmpRetarget.AddedNodes).toBe(0);
        expect(cmpRetarget.RemovedNodes).toBe(0);
        expect(cmpRetarget.ModifiedNodes).toBe(0);
        expect(cmpRetarget.ModifiedEdges).toBe(1);
        expect(cmpRetarget.AddedEdges).toBe(0);
        expect(cmpRetarget.RemovedEdges).toBe(0);

        // 3. Connector label change (same endpoints and routing)
        const docLabelChange = makeBaseDoc();
        docLabelChange.Edges[0] = { ...docLabelChange.Edges[0], Label: 'Approved Route' };
        const sceneLabelChange = ProjectDiagramForFreeze(docLabelChange, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: v2VersionId,
            PageID: 'page-main',
        });
        const cmpLabelChange = CompareDiagramFrozenScenes(baseScene, sceneLabelChange);
        expect(cmpLabelChange.Valid).toBe(true);
        expect(cmpLabelChange.AddedNodes).toBe(0);
        expect(cmpLabelChange.ModifiedNodes).toBe(0);
        expect(cmpLabelChange.ModifiedEdges).toBe(1);
        expect(cmpLabelChange.AddedEdges).toBe(0);
        expect(cmpLabelChange.RemovedEdges).toBe(0);

        // 4. Connector routing/waypoint change (same endpoints and label)
        const docReroute = makeBaseDoc();
        docReroute.Edges[0] = {
            ...docReroute.Edges[0],
            Waypoints: [{ X: 300, Y: 180 }],
        };
        const sceneReroute = ProjectDiagramForFreeze(docReroute, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: v2VersionId,
            PageID: 'page-main',
        });
        const cmpReroute = CompareDiagramFrozenScenes(baseScene, sceneReroute);
        expect(cmpReroute.Valid).toBe(true);
        expect(cmpReroute.ModifiedEdges).toBe(1);
        expect(cmpReroute.ModifiedNodes).toBe(0);

        // 5. Rename one node in place without shifting other nodes
        const docRenamed = makeBaseDoc();
        docRenamed.Nodes[1] = { ...docRenamed.Nodes[1], Label: 'Final Blind Calibration' };
        const sceneRenamed = ProjectDiagramForFreeze(docRenamed, {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: v2VersionId,
            PageID: 'page-main',
        });
        const cmpRenamed = CompareDiagramFrozenScenes(baseScene, sceneRenamed);
        expect(cmpRenamed.Valid).toBe(true);
        expect(cmpRenamed.AddedNodes).toBe(0);
        expect(cmpRenamed.RemovedNodes).toBe(0);
        expect(cmpRenamed.ModifiedNodes).toBe(1);
    });

    it("PR1-M06 F-2: UnfreezeDocumentBlock clears PageID when PagePinnedByFreeze is true and preserves author-selected PageID when false, with HMAC coverage", () => {
        const scene = ProjectDiagramForFreeze(buildIcfDiagram(), {
            SourceType: 'Diagram',
            SourceArtifactID: SOURCE_DIAGRAM_ID,
            SourceVersionID: SOURCE_VERSION_ID,
            PageID: 'page-overview',
        });
        const baseSpec: DocumentBlockSpec = {
            BlockID: "blk-unfreeze-f2",
            Kind: "Artifact",
            Mode: "Frozen",
            ArtifactID: SOURCE_DIAGRAM_ID,
            ArtifactType: "Diagram",
            VersionID: SOURCE_VERSION_ID,
            PageID: "page-overview",
            EmbedMode: "Link",
            EmbedDisplayMode: "snapshot",
        };
        const binding = BuildBlockIdentityBinding(baseSpec, HOST_ARTIFACT_ID);
        const blankPageSnapBase: FrozenBlockSnapshot = {
            FrozenAt: "2026-12-29T14:00:00.000Z",
            FrozenByUserID: "user-claire",
            FrozenByUserName: "Claire Dubois",
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: JSON.stringify(scene),
            ArtifactTypeSnapshot: "Diagram",
            SecurityWarningAcknowledged: true,
            EmbedDisplayMode: "snapshot",
            VersionPinnedByFreeze: true,
            PagePinnedByFreeze: true,
            Binding: binding,
        };
        const hash1 = ComputeFrozenSnapshotHash(blankPageSnapBase, TEST_HMAC_SECRET);
        const frozenBlank: DocumentBlockSpec = {
            ...baseSpec,
            FrozenSnapshot: { ...blankPageSnapBase, SnapshotContentHash: hash1 },
        };
        expect(VerifyProtectedDiagramFrozenBlock(frozenBlank, HOST_ARTIFACT_ID, TEST_HMAC_SECRET).Valid).toBe(true);
        expect(
            VerifyProtectedDiagramFrozenBlock(
                { ...frozenBlank, FrozenSnapshot: { ...frozenBlank.FrozenSnapshot!, PagePinnedByFreeze: false } },
                HOST_ARTIFACT_ID,
                TEST_HMAC_SECRET,
            ).Valid,
        ).toBe(false);
        const unfrozenBlank = UnfreezeDocumentBlock(frozenBlank);
        expect(unfrozenBlank.Mode).toBe("Live");
        expect(unfrozenBlank.PageID).toBeUndefined();
        expect(unfrozenBlank.VersionID).toBeNull();

        const authorPageSnapBase: FrozenBlockSnapshot = {
            ...blankPageSnapBase,
            PagePinnedByFreeze: false,
        };
        const hash2 = ComputeFrozenSnapshotHash(authorPageSnapBase, TEST_HMAC_SECRET);
        const frozenAuthor: DocumentBlockSpec = {
            ...baseSpec,
            FrozenSnapshot: { ...authorPageSnapBase, SnapshotContentHash: hash2 },
        };
        const unfrozenAuthor = UnfreezeDocumentBlock(frozenAuthor);
        expect(unfrozenAuthor.Mode).toBe("Live");
        expect(unfrozenAuthor.PageID).toBe("page-overview");
    });
});
