import { describe, expect, it, vi } from 'vitest';
import {
    FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL,
    ValidateFrozenDiagramScenePayload,
    type DocumentBlockSpec,
} from '@memberjunction/artifacts-core';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    DocumentLiveBlockEngine,
    LoadDocumentLiveBlocks,
} from '../custom/DocumentLiveBlockEngine';

LoadDocumentLiveBlocks();
const TEST_SECRET = 'icf-diagram-freeze-hmac-secret-at-least-32-bytes!!';
DocumentLiveBlockEngine.Instance.SetSigningSecret(TEST_SECRET);

const ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HOST_ARTIFACT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OWNER_USER_ID = '11111111-1111-4111-8111-111111111111';
const RESTRICTED_USER_ID = '22222222-2222-4222-8222-222222222222';

function makeUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${name.toLowerCase().replace(/\s+/g, '.')}@icf-cheese.org`;
    u.IsActive = true;
    return u;
}

function makeLiveDiagramJson(): string {
    return JSON.stringify({
        SchemaVersion: 2,
        ID: 'icf-org-freeze-test',
        Title: 'ICF Standards Committee',
        Pages: [{ ID: 'page_org', Name: 'Org Chart', Order: 0 }],
        Layers: [{ ID: 'layer_org', PageID: 'page_org', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: 'grp_org',
                Kind: 'group',
                Label: 'SENTINEL_DYNAMIC_GROUP_SALARIES',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 20, Y: 40 },
                Size: { Width: 600, Height: 400 },
                Binding: {
                    Kind: 'DynamicDataGroup',
                    Source: { Kind: 'RunView', EntityName: 'Common: People' },
                    RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
                    LayoutMode: 'org-tree',
                    TemplateSpec: { TitleField: 'FullName' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Nodes: [
            {
                ID: 'node-deal-1',
                Kind: 'card',
                Label: 'SENTINEL_DEAL_AMOUNT_185000',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 700, Y: 100 },
                Size: { Width: 220, Height: 110 },
                Ports: [],
                Card: {
                    Kind: 'LiveEntityRecord',
                    EntityName: 'Sales Deals',
                    RecordID: '99999999-9999-4999-8999-999999999999',
                    TemplateSpec: { TitleField: 'DealName' },
                    RefreshMode: { Kind: 'on-open' },
                },
            },
        ],
        Edges: [],
        Annotations: [
            {
                ID: 'ann-1',
                Kind: 'sticky',
                Text: 'SENTINEL_PRIVATE_STICKY_NOTE',
                PageID: 'page_org',
                LayerID: 'layer_org',
                Position: { X: 700, Y: 250 },
                Size: { Width: 180, Height: 80 },
            },
        ],
    });
}

describe('DocumentLiveBlockEngine — Diagram Freeze & Redacted Denial Security (Red-First)', () => {
    it('never leaks ArtifactContentSnapshot via spread on denied ProjectFrozenSnapshotForViewer', () => {
        const restrictedUser = makeUser(RESTRICTED_USER_ID, 'Restricted Reader');
        const deniedEntity = {
            Name: 'Common: People',
            FieldLevelSecurityApplies: true,
            get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
            get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
            GetDeniedReadFields: () => new Set(['annualduesamount']),
        } as unknown as EntityInfo;

        const brokenProvider = {
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        const spec: DocumentBlockSpec = {
            BlockID: 'blk-1',
            Kind: 'Artifact',
            Mode: 'Frozen',
            ArtifactID: ARTIFACT_ID,
            ArtifactType: 'Diagram',
            EntityName: deniedEntity.Name,
            FrozenSnapshot: {
                FrozenAt: '2026-12-29T12:00:00.000Z',
                FrozenByUserID: OWNER_USER_ID,
                FrozenByUserName: 'ICF Owner',
                Columns: [{ Name: 'AnnualDuesAmount', DisplayName: 'AnnualDuesAmount', Type: 'decimal' }],
                Rows: [{ AnnualDuesAmount: 'SENTINEL_ROW_DUES_9999' }],
                TotalRowCount: 1,
                EntityName: 'Common: People',
                ArtifactContentSnapshot: 'SENTINEL_RAW_ARTIFACT_CONTENT_SECRET',
                ArtifactTypeSnapshot: 'Diagram',
                SecurityWarningAcknowledged: true,
            },
        };

        const projection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            spec,
            restrictedUser,
            brokenProvider,
        );
        expect(projection.Allowed).toBe(false);
        expect(projection.Rows).toEqual([]);
        expect(projection.Columns).toEqual([]);
        expect(projection.Snapshot?.ArtifactContentSnapshot).toBe('');
        expect(JSON.stringify(projection)).not.toContain('SENTINEL_RAW_ARTIFACT_CONTENT_SECRET');
        expect(JSON.stringify(projection)).not.toContain('SENTINEL_ROW_DUES_9999');
    });

    it('projects Diagram through ProjectDiagramForFreeze BEFORE HMAC signing and rejects tampered outer/host selectors', async () => {
        const ownerUser = makeUser(OWNER_USER_ID, 'ICF Owner');
        const restrictedUser = makeUser(RESTRICTED_USER_ID, 'Restricted Reader');
        const rawDiagramJson = makeLiveDiagramJson();

        const executeSpy = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValueOnce({
            BlockID: 'blk-diagram-1',
            Kind: 'Artifact',
            Mode: 'Live',
            Success: true,
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContent: rawDiagramJson,
            ArtifactType: 'Diagram',
            ArtifactName: 'ICF Standards Committee',
            ArtifactVersionNumber: 1,
            CanEditArtifact: true,
        });

        const baseSpec: DocumentBlockSpec = {
            BlockID: 'blk-diagram-1',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: ARTIFACT_ID,
            VersionID: VERSION_ID,
            PageID: 'page_org',
            ArtifactType: 'Diagram',
        };

        const frozenRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            baseSpec,
            ownerUser,
            true,
            undefined,
            TEST_SECRET,
            HOST_ARTIFACT_ID,
        );
        executeSpy.mockRestore();

        expect(frozenRes.Success).toBe(true);
        const updatedSpec = frozenRes.UpdatedSpec!;
        const snapJson = updatedSpec.FrozenSnapshot!.ArtifactContentSnapshot ?? '';

        expect(snapJson).not.toContain('SENTINEL_DEAL_AMOUNT_185000');
        expect(snapJson).not.toContain('SENTINEL_DYNAMIC_GROUP_SALARIES');
        expect(snapJson).not.toContain('SENTINEL_PRIVATE_STICKY_NOTE');
        expect(snapJson).toContain(FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL);

        const validated = ValidateFrozenDiagramScenePayload(snapJson, {
            SourceType: 'Diagram',
            SourceArtifactID: ARTIFACT_ID,
            SourceVersionID: VERSION_ID,
            PageID: 'page_org',
        });
        expect(validated.Valid).toBe(true);

        // Tampered outer VersionID fails closed
        const tamperedVersionSpec: DocumentBlockSpec = {
            ...updatedSpec,
            VersionID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        };
        const tamperedProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            tamperedVersionSpec,
            restrictedUser,
            undefined,
            HOST_ARTIFACT_ID,
        );
        expect(tamperedProj.Allowed).toBe(false);
        expect(tamperedProj.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Tampered hostArtifactId fails closed
        const tamperedHostProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            updatedSpec,
            restrictedUser,
            undefined,
            'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        );
        expect(tamperedHostProj.Allowed).toBe(false);
        expect(tamperedHostProj.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Legitimate reader receives verified masked structural scene
        const legitProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
            updatedSpec,
            restrictedUser,
            undefined,
            HOST_ARTIFACT_ID,
        );
        expect(legitProj.Allowed).toBe(true);
        expect(legitProj.Snapshot?.ArtifactContentSnapshot).toContain(FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL);
        expect(legitProj.Snapshot?.ArtifactContentSnapshot).not.toContain('SENTINEL_');
    });
});
