import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ComputeFrozenSnapshotHash,
    ExtractSafeZipArchive,
    ValidateFrozenBlockSnapshot,
    ValidateProjectedFrozenDiagramScene,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { EntityFieldInfo, EntityInfo, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    DocumentLiveBlockEngine,
    LoadDocumentLiveBlocks,
} from '../custom/DocumentLiveBlockEngine';
import { SlideDeckEngine } from '../custom/SlideDeckEngine';
import { SpreadsheetEngine } from '../custom/SpreadsheetEngine';
import { ArtifactPermissionEngine, LoadArtifactPermissionDelegates } from '../custom/ArtifactPermissionDelegate';

LoadArtifactPermissionDelegates();
LoadDocumentLiveBlocks();

const SIGNING_SECRET = 'icf-server-frozen-hmac-secret-at-least-32-utf8-bytes-2026!';
const HOST_DOC_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_HOST_ID = '11111111-1111-4111-8111-222222222222';
const DIAGRAM_ART_ID = '22222222-2222-4222-8222-222222222222';
const DIAGRAM_VER_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_ART_ID = '44444444-4444-4444-8444-444444444444';
const WORKFLOW_VER_ID = '55555555-5555-4555-8555-555555555555';

function makeUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${name.toLowerCase().replace(/\s+/g, '.')}@icf.example`;
    u.IsActive = true;
    return u;
}

const ICF_OWNER = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Claire Owner');
const RESTRICTED_READER = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'ICF Restricted Reader');

function createIcfDiagramFixture() {
    return {
        SchemaVersion: 2,
        ID: 'icf-sponsorship-board',
        Title: 'ICF Sponsorship Review Board',
        Description: 'SENTINEL_DESC_LEAK_7741',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [
            { ID: 'page-summary', Name: 'Summary', Order: 0 },
            { ID: 'page-audit', Name: 'Audit Trail', Order: 1 },
        ],
        Layers: [
            { ID: 'layer-1', PageID: 'page-summary', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-2', PageID: 'page-audit', Name: 'Audit', Order: 0, Visible: true, Locked: false },
        ],
        Groups: [
            {
                ID: 'grp-sponsorship',
                Kind: 'group',
                Label: 'Qualification Stage',
                Position: { X: 32, Y: 32 },
                Size: { Width: 340, Height: 220 },
                PageID: 'page-summary',
                LayerID: 'layer-1',
            },
        ],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Claire Dubois Proposal Intake',
                Position: { X: 64, Y: 80 },
                Size: { Width: 240, Height: 84 },
                Ports: [{ ID: 'node-intake:out', Direction: 'output', Side: 'bottom' }],
                GroupID: 'grp-sponsorship',
                PageID: 'page-summary',
                LayerID: 'layer-1',
                Data: { RawAmount: 'SENTINEL_RAW_AMOUNT_88420' },
            },
            {
                ID: 'node-kpi',
                Kind: 'card',
                Label: 'SENTINEL_CARD_LABEL_88420',
                Subtitle: 'SENTINEL_TOOLTIP_AMOUNT_88420',
                Status: 'error',
                AccentColor: '#dc2626',
                Position: { X: 64, Y: 280 },
                Size: { Width: 260, Height: 140 },
                Ports: [{ ID: 'node-kpi:in', Direction: 'input', Side: 'top' }],
                Badges: [{ Label: 'Amount', Value: 'SENTINEL_BADGE_AMOUNT_88420' }],
                Card: {
                    Kind: 'EntityView',
                    ViewID: '99999999-9999-4999-8999-999999999999',
                    EntityName: 'ICF: Sponsorship Deals',
                    ValueField: 'ConfidentialAmount',
                    Display: 'kpi',
                },
                PageID: 'page-summary',
                LayerID: 'layer-1',
                Data: { DisplayValue: 'SENTINEL_CARD_RESULT_88420' },
            },
            {
                ID: 'node-audit',
                Kind: 'process',
                Label: 'Audit Sign-Off Step',
                Position: { X: 64, Y: 80 },
                Size: { Width: 240, Height: 84 },
                Ports: [],
                PageID: 'page-audit',
                LayerID: 'layer-2',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'node-intake:out',
                TargetNodeID: 'node-kpi',
                TargetPortID: 'node-kpi:in',
                Label: 'Route to KPI',
                PageID: 'page-summary',
                LayerID: 'layer-1',
            },
        ],
        Annotations: [],
        Metadata: { SecretDisplayMeta: 'SENTINEL_DISPLAY_META_88420' },
    };
}

function createIcfWorkflowFixture() {
    return {
        SchemaVersion: 1,
        Kind: 'Flow',
        Revision: 1,
        Agent: {
            Name: 'ICF Sponsorship Approval Flow',
            Description: 'SENTINEL_WF_AGENT_DESC',
            TypeConfiguration: JSON.stringify({
                secretWebhook: 'SENTINEL_WF_WEBHOOK_SECRET',
            }),
        },
        Base: {},
        ActionsByID: {},
        PromptsByID: {},
        SubAgentsByID: {},
        TriggersByID: {},
        Notifications: null,
        FixtureRefsByStepID: {},
        StepsByID: {
            'step-1': {
                Name: 'Collect Sponsorship Terms',
                StepType: 'Human',
                StartingStep: true,
                Sequence: 1,
                PositionX: 100,
                PositionY: 60,
                Width: 240,
                Height: 84,
                PromptText: 'SENTINEL_WF_PROMPT_TEXT_SECRET',
                ActionInputMapping: { secretParam: 'SENTINEL_WF_INPUT_MAPPING' },
                ActionOutputMapping: { secretOut: 'SENTINEL_WF_OUTPUT_MAPPING' },
                Configuration: { nestedKey: 'SENTINEL_WF_NESTED_CONFIG' },
            },
            'step-2': {
                Name: 'Approve Benefits Package',
                StepType: 'Decision',
                StartingStep: false,
                Sequence: 2,
                PositionX: 100,
                PositionY: 220,
                Width: 240,
                Height: 84,
            },
            'step-3': {
                Name: 'Draft Proposal',
                StepType: 'Human',
                StartingStep: false,
                Sequence: 3,
                PositionX: 40,
                PositionY: 380,
                Width: 220,
                Height: 84,
            },
            'step-4': {
                Name: 'Escalate to Claire',
                StepType: 'Human',
                StartingStep: false,
                Sequence: 4,
                PositionX: 320,
                PositionY: 380,
                Width: 220,
                Height: 84,
            },
        },
        PathsByID: {
            'path-1': {
                OriginStepID: 'step-1',
                DestinationStepID: 'step-2',
                Priority: 1,
                Sequence: 1,
                Condition: 'SENTINEL_WF_COND_ONE',
                Description: 'SENTINEL_WF_PATH_DESC_ONE',
            },
            'path-2': {
                OriginStepID: 'step-2',
                DestinationStepID: 'step-3',
                Priority: 1,
                Sequence: 2,
                Condition: "payload.secretFlag === 'SENTINEL_WF_PAYLOAD_FLAG'",
                Description: 'SENTINEL_WF_DESC_APPROVE',
            },
            'path-3': {
                OriginStepID: 'step-2',
                DestinationStepID: 'step-4',
                Priority: 2,
                Sequence: 3,
                Condition: "payload.secretFlag !== 'SENTINEL_WF_PAYLOAD_FLAG'",
                Description: 'SENTINEL_WF_DESC_ESCALATE',
            },
        },
    };
}

function createMockProvider(
    artifactStore: Record<string, { ID: string; Name: string; Type: string; VersionID: string; VersionNumber: number; Content: string }>,
    options?: { DeniedEntityForRestricted?: boolean },
): IMetadataProvider {
    const flsEntity = Object.create(EntityInfo.prototype) as EntityInfo;
    Object.defineProperties(flsEntity, {
        Name: { value: 'ICF: Sponsorship Deals', configurable: true },
        FieldLevelSecurityApplies: { value: true, configurable: true },
        Fields: {
            value: [
                Object.assign(Object.create(EntityFieldInfo.prototype), { Name: 'ID', IsPrimaryKey: true }),
                Object.assign(Object.create(EntityFieldInfo.prototype), { Name: 'DealCode' }),
                Object.assign(Object.create(EntityFieldInfo.prototype), { Name: 'ConfidentialAmount' }),
            ],
            configurable: true,
        },
        PrimaryKeys: {
            value: [Object.assign(Object.create(EntityFieldInfo.prototype), { Name: 'ID', IsPrimaryKey: true })],
            configurable: true,
        },
    });
    flsEntity.GetDeniedReadFields = (user: UserInfo) =>
        user.ID === RESTRICTED_READER.ID ? new Set(['ConfidentialAmount']) : new Set<string>();

    const runView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
            const match = Object.values(artifactStore).find((a) =>
                (params.ExtraFilter ?? '').toLowerCase().includes(a.ID.toLowerCase()),
            );
            return {
                Success: true,
                Results: match ? [{ ID: match.ID, Name: match.Name, Type: match.Type, UserID: ICF_OWNER.ID }] : [],
            };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
            const match = Object.values(artifactStore).find((a) =>
                (params.ExtraFilter ?? '').toLowerCase().includes(a.ID.toLowerCase()),
            );
            if (match && (params.ExtraFilter ?? '').includes('AND ID=')) {
                const versionMatched = (params.ExtraFilter ?? '').toLowerCase().includes(match.VersionID.toLowerCase());
                return {
                    Success: true,
                    Results: versionMatched
                        ? [{ ID: match.VersionID, ArtifactID: match.ID, VersionNumber: match.VersionNumber, Content: match.Content, ContentMode: 'Text', Configuration: null }]
                        : [],
                };
            }
            return {
                Success: true,
                Results: match
                    ? [{ ID: match.VersionID, ArtifactID: match.ID, VersionNumber: match.VersionNumber, Content: match.Content, ContentMode: 'Text', Configuration: null }]
                    : [],
            };
        }
        return { Success: true, Results: [] };
    });

    const runViews = vi.fn().mockImplementation(async (batch: Array<{ EntityName: string; ExtraFilter?: string }>) => {
        return Promise.all(batch.map((item) => runView(item)));
    });

    return {
        RunView: runView,
        RunViews: runViews,
        EntityByName: (name: string) => {
            if (options?.DeniedEntityForRestricted && name === 'ICF: Unknown Restricted') return undefined;
            if (name === 'ICF: Sponsorship Deals') return flsEntity;
            return undefined;
        },
        Entities: [flsEntity],
    } as unknown as IMetadataProvider;
}

describe('PR1-S22 Frozen Diagram & Workflow FLS Server Boundaries (§2.7.4)', () => {
    beforeEach(() => {
        DocumentLiveBlockEngine.Instance.SetSigningSecret(SIGNING_SECRET);
        vi.restoreAllMocks();
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: DIAGRAM_ART_ID,
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
            Reason: 'Test owner access',
        });
    });

    it('calls ProjectDiagramForFreeze before HMAC signing, strips all KPI sentinels, masks cards for both owner and restricted reader, and makes zero live card calls on frozen read', async () => {
        const diagramDoc = createIcfDiagramFixture();
        const provider = createMockProvider({
            [DIAGRAM_ART_ID]: {
                ID: DIAGRAM_ART_ID,
                Name: 'ICF Sponsorship Review Board',
                Type: 'Diagram',
                VersionID: DIAGRAM_VER_ID,
                VersionNumber: 3,
                Content: JSON.stringify(diagramDoc),
            },
        });

        const liveSpec: DocumentBlockSpec = {
            BlockID: 'blk-diag-1',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: DIAGRAM_ART_ID,
            ArtifactType: 'Workflow', // Intentionally spoofed caller ArtifactType — server must use authoritative leaf 'Diagram'
            EmbedMode: 'Link',
            PageID: 'page-summary',
        };

        const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            liveSpec,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(freezeRes.Success).toBe(true);
        const frozenSpec = freezeRes.UpdatedSpec!;
        expect(frozenSpec.Mode).toBe('Frozen');
        expect(frozenSpec.ArtifactType).toBe('Diagram');
        expect(frozenSpec.VersionID).toBe(DIAGRAM_VER_ID);
        expect(frozenSpec.PageID).toBe('page-summary');

        const snap = frozenSpec.FrozenSnapshot!;
        expect(snap.ArtifactTypeSnapshot).toBe('Diagram');
        expect(snap.Columns).toEqual([]);
        expect(snap.Rows).toEqual([]);
        expect(snap.TotalRowCount).toBe(0);
        expect(snap.SnapshotContentHash?.startsWith('hmac-sha256:')).toBe(true);

        const serializedSpec = JSON.stringify(frozenSpec);
        expect(serializedSpec).toContain('Restricted card');
        expect(serializedSpec).not.toContain('SENTINEL_');
        expect(serializedSpec).not.toContain('ConfidentialAmount');
        expect(serializedSpec).not.toContain('99999999-9999-4999-8999-999999999999');

        const sceneCheck = ValidateProjectedFrozenDiagramScene(snap.ArtifactContentSnapshot, {
            SourceType: 'Diagram',
            SourceArtifactID: DIAGRAM_ART_ID,
            SourceVersionID: DIAGRAM_VER_ID,
            PageID: 'page-summary',
        });
        expect(sceneCheck.Valid).toBe(true);

        // Execute as RESTRICTED_READER first, then ICF_OWNER (reversed order) — zero RunView calls should occur on frozen execution!
        const runViewSpy = (provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView;
        const runViewsSpy = (provider as unknown as { RunViews: ReturnType<typeof vi.fn> }).RunViews;
        runViewSpy.mockClear();
        runViewsSpy.mockClear();

        const restrictedExec = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            frozenSpec,
            RESTRICTED_READER,
            provider,
            undefined,
            HOST_DOC_ID,
        );
        expect(restrictedExec.Success).toBe(true);
        expect(restrictedExec.FrozenSnapshot?.SnapshotVerified).toBe(true);
        expect(restrictedExec.ArtifactContent).toContain('Restricted card');
        expect(restrictedExec.ArtifactContent).not.toContain('SENTINEL_');

        const ownerExec = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            frozenSpec,
            ICF_OWNER,
            provider,
            undefined,
            HOST_DOC_ID,
        );
        expect(ownerExec.Success).toBe(true);
        expect(ownerExec.ArtifactContent).toContain('Restricted card');
        expect(ownerExec.ArtifactContent).not.toContain('SENTINEL_');
        expect(runViewSpy).not.toHaveBeenCalled();
        expect(runViewsSpy).not.toHaveBeenCalled();

        // Missing hostArtifactId must FAIL CLOSED for protected Diagram frozen block!
        const missingHostExec = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            frozenSpec,
            ICF_OWNER,
            provider,
        );
        expect(missingHostExec.Success).toBe(false);
        expect(missingHostExec.ArtifactContent ?? '').toBe('');
    });

    it('strips all Workflow PromptText, ActionInputMapping, ActionOutputMapping, Configuration, Condition, and payload sentinels on freeze and live embeds', async () => {
        const wfDraft = createIcfWorkflowFixture();
        const provider = createMockProvider({
            [WORKFLOW_ART_ID]: {
                ID: WORKFLOW_ART_ID,
                Name: 'ICF Sponsorship Approval Flow',
                Type: 'Workflow',
                VersionID: WORKFLOW_VER_ID,
                VersionNumber: 2,
                Content: JSON.stringify(wfDraft),
            },
        });

        for (const embedMode of ['Link', 'Inline'] as const) {
            const wfSpec: DocumentBlockSpec = {
                BlockID: `blk-wf-${embedMode.toLowerCase()}`,
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: WORKFLOW_ART_ID,
                ArtifactType: 'Workflow',
                EmbedMode: embedMode,
            };

            // Even LIVE Workflow embed must never return raw versionRow.Content!
            const liveExec = await DocumentLiveBlockEngine.Instance.ExecuteBlock(wfSpec, ICF_OWNER, provider, undefined, HOST_DOC_ID);
            expect(liveExec.Success).toBe(true);
            expect(liveExec.ArtifactContent).toContain('Collect Sponsorship Terms');
            expect(liveExec.ArtifactContent).not.toContain('SENTINEL_WF_');
            expect(liveExec.ArtifactContent).not.toContain('PromptText');
            expect(liveExec.ArtifactContent).not.toContain('ActionInputMapping');
            expect(liveExec.ArtifactContent).not.toContain('ActionOutputMapping');

            const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
                wfSpec,
                ICF_OWNER,
                true,
                provider,
                SIGNING_SECRET,
                HOST_DOC_ID,
            );
            expect(freezeRes.Success).toBe(true);
            const frozen = freezeRes.UpdatedSpec!;
            expect(frozen.PageID).toBe('flow');
            expect(frozen.VersionID).toBe(WORKFLOW_VER_ID);

            const wire = JSON.stringify(frozen);
            expect(wire).toContain('Collect Sponsorship Terms');
            expect(wire).toContain('Branch 1');
            expect(wire).toContain('Branch 2');
            expect(wire).not.toContain('SENTINEL_WF_');
            expect(wire).not.toContain('PromptText');
            expect(wire).not.toContain('ActionInputMapping');
            expect(wire).not.toContain('ActionOutputMapping');
            expect(wire).not.toContain('secretWebhook');
        }
    });

    it('blanks ArtifactContentSnapshot on EVERY denied branch of ProjectFrozenSnapshotForViewer (no ...snap spread leak)', () => {
        const provider = createMockProvider({}, { DeniedEntityForRestricted: true });
        const deniedEntitySpec: DocumentBlockSpec = {
            BlockID: 'blk-entity-denied',
            Kind: 'EntityView',
            Mode: 'Frozen',
            EntityName: 'ICF: Unknown Restricted',
            FrozenSnapshot: {
                FrozenAt: '2026-12-29T12:00:00.000Z',
                FrozenByUserID: ICF_OWNER.ID,
                FrozenByUserName: ICF_OWNER.Name,
                EntityName: 'ICF: Unknown Restricted',
                Columns: [{ Name: 'ConfidentialAmount', DisplayName: 'Amount' }],
                Rows: [{ ConfidentialAmount: 'SENTINEL_DENIED_ROW' }],
                TotalRowCount: 1,
                ArtifactContentSnapshot: 'SENTINEL_SPREAD_LEAK_CONTENT',
                ArtifactTypeSnapshot: 'Diagram',
                SecurityWarningAcknowledged: true,
            },
        };

        const projected = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            deniedEntitySpec,
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(projected.Allowed).toBe(false);
        expect(projected.Columns).toEqual([]);
        expect(projected.Rows).toEqual([]);
        expect(projected.Snapshot).not.toBeNull();
        expect(projected.Snapshot?.ArtifactContentSnapshot).toBe('');
        expect(projected.Snapshot?.ArtifactTypeSnapshot).toBeUndefined();
        expect(projected.Snapshot?.TotalRowCount).toBe(0);
        expect(JSON.stringify(projected)).not.toContain('SENTINEL_SPREAD_LEAK_CONTENT');
        expect(JSON.stringify(projected)).not.toContain('SENTINEL_DENIED_ROW');
    });

    it('rejects every selector tamper and enforces fail-closed hostArtifactId in SlideDeckEngine and SpreadsheetEngine', async () => {
        const diagramDoc = createIcfDiagramFixture();
        const provider = createMockProvider({
            [DIAGRAM_ART_ID]: {
                ID: DIAGRAM_ART_ID,
                Name: 'ICF Sponsorship Review Board',
                Type: 'Diagram',
                VersionID: DIAGRAM_VER_ID,
                VersionNumber: 3,
                Content: JSON.stringify(diagramDoc),
            },
        });
        const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            {
                BlockID: 'blk-tamper',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: DIAGRAM_ART_ID,
                ArtifactType: 'Diagram',
                EmbedMode: 'Link',
                PageID: 'page-summary',
            },
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(freezeRes.Success).toBe(true);
        const validSpec = freezeRes.UpdatedSpec!;

        // Valid baseline passes
        expect(
            DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(validSpec, RESTRICTED_READER, provider, HOST_DOC_ID).Allowed,
        ).toBe(true);

        // Missing hostArtifactId fails closed
        const noHost = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(validSpec, RESTRICTED_READER, provider);
        expect(noHost.Allowed).toBe(false);
        expect(noHost.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Wrong hostArtifactId fails closed
        const wrongHost = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(validSpec, RESTRICTED_READER, provider, OTHER_HOST_ID);
        expect(wrongHost.Allowed).toBe(false);
        expect(wrongHost.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Outer VersionID tamper fails closed
        const tamperOuterVersion = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, VersionID: '99999999-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(tamperOuterVersion.Allowed).toBe(false);
        expect(tamperOuterVersion.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Outer PageID tamper fails closed
        const tamperOuterPage = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, PageID: 'page-audit' },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(tamperOuterPage.Allowed).toBe(false);

        // Outer ArtifactID tamper fails closed
        const tamperSource = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, ArtifactID: WORKFLOW_ART_ID },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(tamperSource.Allowed).toBe(false);

        // Outer BlockID tamper fails closed
        const tamperBlock = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, BlockID: 'blk-other' },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(tamperBlock.Allowed).toBe(false);

        // Tampered signature fails closed
        const tamperSigSnap: FrozenBlockSnapshot = {
            ...validSpec.FrozenSnapshot!,
            SnapshotContentHash: 'hmac-sha256:0000000000000000000000000000000000000000000000000000000000000000',
        };
        const tamperSig = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, FrozenSnapshot: tamperSigSnap },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(tamperSig.Allowed).toBe(false);

        // Unprojected legacy raw Diagram JSON even with a valid HMAC signature must be rejected on read!
        const rawSnapBase: FrozenBlockSnapshot = {
            ...validSpec.FrozenSnapshot!,
            ArtifactContentSnapshot: JSON.stringify(diagramDoc),
        };
        const rawSignedSnap: FrozenBlockSnapshot = {
            ...rawSnapBase,
            SnapshotContentHash: ComputeFrozenSnapshotHash(rawSnapBase, SIGNING_SECRET),
        };
        const legacyUnprojected = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            { ...validSpec, FrozenSnapshot: rawSignedSnap },
            RESTRICTED_READER,
            provider,
            HOST_DOC_ID,
        );
        expect(legacyUnprojected.Allowed).toBe(false);
        expect(legacyUnprojected.Snapshot?.ArtifactContentSnapshot).toBe('');

        // SlideDeckEngine and SpreadsheetEngine host adapters must also fail closed when hostArtifactId is omitted
        const slideAdapter = SlideDeckEngine.Instance.GetHostAdapter()!;
        expect(slideAdapter.ProjectFrozenSnapshotForViewer!(validSpec, RESTRICTED_READER, provider).Allowed).toBe(false);
        expect(slideAdapter.ProjectFrozenSnapshotForViewer!(validSpec, RESTRICTED_READER, provider, HOST_DOC_ID).Allowed).toBe(true);

        const sheetAdapter = SpreadsheetEngine.Instance.GetHostAdapter()!;
        expect(sheetAdapter.ProjectFrozenSnapshotForViewer!(validSpec, RESTRICTED_READER, provider).Allowed).toBe(false);
        expect(sheetAdapter.ProjectFrozenSnapshotForViewer!(validSpec, RESTRICTED_READER, provider, HOST_DOC_ID).Allowed).toBe(true);

        // Card-bearing node Label sentinel + Status/AccentColor never survive into signed scene (F-4)
        const serializedValid = JSON.stringify(validSpec);
        expect(serializedValid).not.toContain('SENTINEL_CARD_LABEL_88420');
        expect(serializedValid).not.toContain('#dc2626');
        expect(serializedValid).toContain('Restricted card');

        // Sheet EmbeddedArtifact binding Kind compatibility & production ExportToXlsxBytes vector drawing parts (F-2, F-7)
        const auditFreeze = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            {
                BlockID: 'emb-sheet-audit',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: DIAGRAM_ART_ID,
                ArtifactType: 'Diagram',
                EmbedMode: 'Link',
                PageID: 'page-audit',
            },
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(auditFreeze.Success).toBe(true);
        const auditSpec = auditFreeze.UpdatedSpec!;
        expect(auditSpec.PageID).toBe('page-audit');
        expect(auditSpec.VersionID).toBe(DIAGRAM_VER_ID);

        // Sheet validator expects Kind:'EmbeddedArtifact' while FreezeBlock signed Kind:'Artifact'
        expect(
            ValidateFrozenBlockSnapshot(auditSpec.FrozenSnapshot, SIGNING_SECRET, {
                ArtifactID: HOST_DOC_ID,
                BlockID: 'emb-sheet-audit',
                Kind: 'EmbeddedArtifact',
                SourceTargetID: DIAGRAM_ART_ID,
            }).Valid,
        ).toBe(true);

        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Audit Sheet');
        wb.Worksheets[0].EmbeddedArtifacts.push({
            EmbedID: 'emb-sheet-audit',
            Title: 'Audit Trail Diagram',
            ArtifactID: DIAGRAM_ART_ID,
            ArtifactVersionID: auditSpec.VersionID ?? null,
            VersionID: auditSpec.VersionID ?? null,
            Mode: 'Frozen',
            ArtifactTypeName: 'Diagram',
            AnchorCell: 'E3',
            WidthPx: 480,
            HeightPx: 300,
            AllowInlineEdit: false,
            PageID: auditSpec.PageID ?? undefined,
            EmbedMode: 'Link',
            DisplayMode: 'snapshot',
            FrozenSnapshot: auditSpec.FrozenSnapshot ?? null,
        });
        const xlsxBytes = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
            ContextUser: RESTRICTED_READER,
            Provider: provider,
            HostArtifactID: HOST_DOC_ID,
            Strict: true,
        });
        const xlsxEntries = ExtractSafeZipArchive(xlsxBytes);
        expect(xlsxEntries.has('xl/drawings/drawing1.xml')).toBe(true);
        expect(xlsxEntries.has('xl/media/diagram-vector-1.svg')).toBe(true);
        const sheetSvg = new TextDecoder().decode(xlsxEntries.get('xl/media/diagram-vector-1.svg')!);
        expect(sheetSvg).toContain('Audit Sign-Off Step');
        expect(sheetSvg).not.toContain('SENTINEL_CARD_LABEL_88420');
    });

    it('re-freezes already-frozen Diagram and Workflow blocks after source changes with both frozen-mode and live-with-stale-snapshot inputs (F-3)', async () => {
        const diagramV1 = createIcfDiagramFixture();
        const diagramV2 = createIcfDiagramFixture();
        diagramV2.Nodes[0].Label = 'Claire Dubois Updated Intake v2';
        const ver2Id = '33333333-3333-4333-8333-444444444444';

        const wfV1 = createIcfWorkflowFixture();
        const wfV2 = createIcfWorkflowFixture();
        wfV2.StepsByID['step-1'].Name = 'Collect Updated Sponsorship Terms v2';
        const wfVer2Id = '55555555-5555-4555-8555-666666666666';

        const store = {
            [DIAGRAM_ART_ID]: {
                ID: DIAGRAM_ART_ID,
                Name: 'ICF Sponsorship Review Board',
                Type: 'Diagram',
                VersionID: DIAGRAM_VER_ID,
                VersionNumber: 1,
                Content: JSON.stringify(diagramV1),
            },
            [WORKFLOW_ART_ID]: {
                ID: WORKFLOW_ART_ID,
                Name: 'ICF Sponsorship Approval Flow',
                Type: 'Workflow',
                VersionID: WORKFLOW_VER_ID,
                VersionNumber: 1,
                Content: JSON.stringify(wfV1),
            },
        };
        const provider = createMockProvider(store);

        // 1. Initial freeze at v1
        const diagFreeze1 = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            {
                BlockID: 'blk-refreeze-diag',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: DIAGRAM_ART_ID,
                ArtifactType: 'Diagram',
                PageID: 'page-summary',
                EmbedMode: 'Link',
            },
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(diagFreeze1.Success).toBe(true);
        const frozenDiagV1 = diagFreeze1.UpdatedSpec!;
        expect(frozenDiagV1.VersionID).toBe(DIAGRAM_VER_ID);
        expect(frozenDiagV1.FrozenSnapshot?.ArtifactContentSnapshot).toContain('Claire Dubois Proposal Intake');

        const wfFreeze1 = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            {
                BlockID: 'blk-refreeze-wf',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: WORKFLOW_ART_ID,
                ArtifactType: 'Workflow',
                EmbedMode: 'Link',
            },
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(wfFreeze1.Success).toBe(true);
        const frozenWfV1 = wfFreeze1.UpdatedSpec!;

        // 2. Source changes to v2
        store[DIAGRAM_ART_ID] = {
            ...store[DIAGRAM_ART_ID],
            VersionID: ver2Id,
            VersionNumber: 2,
            Content: JSON.stringify(diagramV2),
        };
        store[WORKFLOW_ART_ID] = {
            ...store[WORKFLOW_ART_ID],
            VersionID: wfVer2Id,
            VersionNumber: 2,
            Content: JSON.stringify(wfV2),
        };

        // 3a. Re-freeze sending the frozen block unchanged (Docs path)
        const refreezeUnchanged = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            frozenDiagV1,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(refreezeUnchanged.Success).toBe(true);
        const frozenDiagV2 = refreezeUnchanged.UpdatedSpec!;
        expect(frozenDiagV2.VersionID).toBe(ver2Id);
        expect(frozenDiagV2.FrozenSnapshot?.ArtifactContentSnapshot).toContain('Claire Dubois Updated Intake v2');
        expect(JSON.stringify(frozenDiagV2)).toContain('Restricted card');
        expect(JSON.stringify(frozenDiagV2)).not.toContain('SENTINEL_');
        expect(
            DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
                frozenDiagV2,
                RESTRICTED_READER,
                provider,
                HOST_DOC_ID,
            ).Allowed,
        ).toBe(true);

        // 3b. Re-freeze sending { ...frozen, Mode: 'Live' } still carrying stale FrozenSnapshot (Slides path)
        const refreezeWithStaleSnap = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            { ...frozenWfV1, Mode: 'Live' },
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(refreezeWithStaleSnap.Success).toBe(true);
        const frozenWfV2 = refreezeWithStaleSnap.UpdatedSpec!;
        expect(frozenWfV2.VersionID).toBe(wfVer2Id);
        expect(frozenWfV2.PageID).toBe('flow');
        expect(frozenWfV2.FrozenSnapshot?.ArtifactContentSnapshot).toContain('Collect Updated Sponsorship Terms v2');
        expect(JSON.stringify(frozenWfV2)).not.toContain('SENTINEL_WF_');
    });

    it('F-1: unfreezing and re-freezing restore unpinned latest tracking while preserving deliberate author VersionID pins', async () => {
        const diagramV1 = createIcfDiagramFixture();
        const diagramV2 = createIcfDiagramFixture();
        diagramV2.Nodes[0].Label = 'Claire Dubois Live v2 After Unfreeze';
        const ver1Id = DIAGRAM_VER_ID;
        const ver2Id = '33333333-3333-4333-8333-777777777777';

        const versions: Array<{ ID: string; ArtifactID: string; VersionNumber: number; Content: string }> = [
            { ID: ver1Id, ArtifactID: DIAGRAM_ART_ID, VersionNumber: 1, Content: JSON.stringify(diagramV1) },
        ];
        const multiVersionRunView = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: DIAGRAM_ART_ID, Name: 'ICF Sponsorship Review Board', Type: 'Diagram', UserID: ICF_OWNER.ID }],
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                const filter = params.ExtraFilter ?? '';
                const idMatch = filter.match(/AND ID='([^']+)'/i);
                const candidates = idMatch
                    ? versions.filter((v) => v.ID.toLowerCase() === idMatch[1].toLowerCase())
                    : [...versions].sort((a, b) => b.VersionNumber - a.VersionNumber);
                return {
                    Success: true,
                    Results: candidates.slice(0, 1).map((v) => ({
                        ...v,
                        ContentMode: 'Text',
                        Configuration: null,
                    })),
                };
            }
            return { Success: true, Results: [] };
        });
        const provider = {
            Entities: [],
            EntityByName: () => undefined,
            RunView: multiVersionRunView,
            RunViews: vi.fn(async (batch: Array<{ EntityName: string; ExtraFilter?: string }>) =>
                Promise.all(batch.map((p) => multiVersionRunView(p))),
            ),
        } as unknown as IMetadataProvider;

        // 1. Freeze both an UNPINNED link (VersionID: null) and an AUTHOR-PINNED link (VersionID: ver1Id) at v1
        const unpinnedLiveSpec: DocumentBlockSpec = {
            BlockID: 'blk-f1-unpinned',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: DIAGRAM_ART_ID,
            ArtifactType: 'Diagram',
            VersionID: null,
            PageID: 'page-summary',
            EmbedMode: 'Link',
        };
        const authorPinnedLiveSpec: DocumentBlockSpec = {
            BlockID: 'blk-f1-author-pinned',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: DIAGRAM_ART_ID,
            ArtifactType: 'Diagram',
            VersionID: ver1Id,
            PageID: 'page-summary',
            EmbedMode: 'Link',
        };

        const unpinnedFrozenRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            unpinnedLiveSpec,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        const authorPinnedFrozenRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            authorPinnedLiveSpec,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(unpinnedFrozenRes.Success).toBe(true);
        expect(authorPinnedFrozenRes.Success).toBe(true);
        const frozenUnpinned = unpinnedFrozenRes.UpdatedSpec!;
        const frozenAuthorPinned = authorPinnedFrozenRes.UpdatedSpec!;
        expect(frozenUnpinned.VersionID).toBe(ver1Id);
        expect(frozenUnpinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
        expect(frozenAuthorPinned.VersionID).toBe(ver1Id);
        expect(frozenAuthorPinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

        // 2. Save v2 on the source Diagram
        versions.push({
            ID: ver2Id,
            ArtifactID: DIAGRAM_ART_ID,
            VersionNumber: 2,
            Content: JSON.stringify(diagramV2),
        });

        // 3. Unfreeze the UNPINNED link -> restores VersionID: null, returns v2 content and CanEditArtifact=true
        const unfrozenUnpinned = DocumentLiveBlockEngine.Instance.UnfreezeBlock(frozenUnpinned);
        expect(unfrozenUnpinned.Mode).toBe('Live');
        expect(unfrozenUnpinned.FrozenSnapshot).toBeUndefined();
        expect(unfrozenUnpinned.VersionID).toBeNull();
        expect(unfrozenUnpinned.EmbedDisplayMode).toBe('live');

        const execUnfrozenUnpinned = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            unfrozenUnpinned,
            ICF_OWNER,
            provider,
            undefined,
            HOST_DOC_ID,
        );
        expect(execUnfrozenUnpinned.Success).toBe(true);
        expect(execUnfrozenUnpinned.ArtifactContent).toContain('Claire Dubois Live v2 After Unfreeze');
        expect(execUnfrozenUnpinned.CanEditArtifact).toBe(true);

        // 4. Unfreeze the AUTHOR-PINNED link -> preserves VersionID: ver1Id, still returns v1 and CanEditArtifact=false
        const unfrozenAuthorPinned = DocumentLiveBlockEngine.Instance.UnfreezeBlock(frozenAuthorPinned);
        expect(unfrozenAuthorPinned.Mode).toBe('Live');
        expect(unfrozenAuthorPinned.FrozenSnapshot).toBeUndefined();
        expect(unfrozenAuthorPinned.VersionID).toBe(ver1Id);
        expect(unfrozenAuthorPinned.EmbedDisplayMode).toBe('live');

        const execUnfrozenAuthorPinned = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            unfrozenAuthorPinned,
            ICF_OWNER,
            provider,
            undefined,
            HOST_DOC_ID,
        );
        expect(execUnfrozenAuthorPinned.Success).toBe(true);
        expect(execUnfrozenAuthorPinned.ArtifactContent).toContain('Claire Dubois Proposal Intake');
        expect(execUnfrozenAuthorPinned.ArtifactContent).not.toContain('Claire Dubois Live v2 After Unfreeze');
        expect(execUnfrozenAuthorPinned.CanEditArtifact).toBe(false);

        // 5. Re-freezing an AUTHOR-PINNED block preserves ver1Id, while re-freezing an UNPINNED block advances to ver2Id
        const refreezeAuthorPinned = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            frozenAuthorPinned,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(refreezeAuthorPinned.Success).toBe(true);
        expect(refreezeAuthorPinned.UpdatedSpec?.VersionID).toBe(ver1Id);
        expect(refreezeAuthorPinned.UpdatedSpec?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);
        expect(refreezeAuthorPinned.UpdatedSpec?.FrozenSnapshot?.ArtifactContentSnapshot).toContain('Claire Dubois Proposal Intake');

        const refreezeUnpinned = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            frozenUnpinned,
            ICF_OWNER,
            true,
            provider,
            SIGNING_SECRET,
            HOST_DOC_ID,
        );
        expect(refreezeUnpinned.Success).toBe(true);
        expect(refreezeUnpinned.UpdatedSpec?.VersionID).toBe(ver2Id);
        expect(refreezeUnpinned.UpdatedSpec?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
        expect(refreezeUnpinned.UpdatedSpec?.FrozenSnapshot?.ArtifactContentSnapshot).toContain('Claire Dubois Live v2 After Unfreeze');
    });
});
