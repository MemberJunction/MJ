import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactExtractor } from '@memberjunction/core-entities';
import {
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
    SerializeDocumentBlock,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { ExportDiagramToJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { MJArtifactVersionEntityServer } from '../custom/MJArtifactVersionEntityServer.server';
import {
    ClassifyProtectedArtifactLeaf,
    FROZEN_CARD_MASK_LABEL,
    ValidateDirectDiagramVersionSave,
    ValidateProtectedFrozenSceneSnapshot,
    ValidateSignedFrozenScenesInVersionContent,
} from '../custom/diagram-version-validation';

const SIGNING_SECRET = 'icf-test-frozen-block-hmac-secret-at-least-32-bytes!!';
const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

function loadDiagramExtractRulesJson(): string {
    const rulesPath = resolve(REPO_ROOT, 'metadata/artifact-types/extract-rules/diagram-artifact.json');
    const rawRules = JSON.parse(readFileSync(rulesPath, 'utf8')) as Array<{
        name: string;
        description: string;
        type: string;
        standardProperty?: string;
        extractor: string;
    }>;
    return JSON.stringify(
        rawRules.map((rule) =>
            rule.extractor.startsWith('@file:')
                ? { ...rule, extractor: readFileSync(resolve(REPO_ROOT, 'metadata/artifact-types/extract-rules', rule.extractor.slice('@file:'.length)), 'utf8') }
                : rule
        )
    );
}

function makeIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-cert-flow',
        Title: '  ICF Certification Review  ',
        Description: '  Claire Dubois certification evidence review diagram.  ',
        Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Intake', Order: 0 }, { ID: 'page-2', Name: 'Appeals', Order: 1 }],
        Layers: [
            { ID: 'layer-open', PageID: 'page-1', Name: 'Open', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-locked', PageID: 'page-1', Name: 'Locked Policy', Order: 1, Visible: true, Locked: true },
            { ID: 'layer-p2', PageID: 'page-2', Name: 'Appeals Main', Order: 0, Visible: true, Locked: false },
        ],
        Nodes: [
            {
                ID: 'n-intake', Kind: 'start-end', Label: 'Evidence Intake', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 },
                Ports: [], PageID: 'page-1', LayerID: 'layer-open',
                Card: { Kind: 'SavedQuery', QueryID: 'icf-member-engagement', Parameters: { region: 'Normandy', activeOnly: true }, Display: 'kpi' },
            },
            {
                ID: 'n-locked', Kind: 'process', Label: 'Policy Gate', Position: { X: 80, Y: 180 }, Size: { Width: 200, Height: 60 },
                Ports: [], PageID: 'page-1', LayerID: 'layer-locked', Locked: true,
            },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-intake', TargetNodeID: 'n-locked', Label: 'Submitted', PageID: 'page-1', LayerID: 'layer-open' }],
        Groups: [],
    };
}

function makeIcfFlowDraft(agentName: string | null = 'ICF Membership Renewal') {
    return {
        SchemaVersion: 1, Kind: 'Flow', Revision: 3,
        Agent: { Name: agentName, Description: 'SHOULD NOT OVERWRITE WORKFLOW VERSION DESCRIPTION', TypeConfiguration: '{"secret":"must-not-be-read"}' },
        Base: {},
        StepsByID: {
            'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true },
            'step-2': { Name: 'Engagement Check', StepType: 'Decision', StartingStep: false },
            'step-3': { Name: 'Retention Draft', StepType: 'Human', StartingStep: false },
        },
        PathsByID: {
            'path-1': { OriginStepID: 'step-1', DestinationStepID: 'step-2', Priority: 0, Sequence: 0 },
            'path-2': { OriginStepID: 'step-2', DestinationStepID: 'step-3', Priority: 0, Sequence: 1 },
        },
        TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {},
    };
}

class TestableArtifactVersionServer extends MJArtifactVersionEntityServer {
    public async RunExtractAndSaveForTest(): Promise<void> {
        await this.ExtractAndSaveAttributes();
        const pending = (this as unknown as { _pendingAttributes?: Parameters<MJArtifactVersionEntityServer['SaveAttributeRecords']>[0] })._pendingAttributes;
        if (pending && pending.length > 0) {
            await this.SaveAttributeRecords(pending);
        }
    }
}

describe('PR1-S28: Direct Diagram version save validation, locks, signed scenes, and inherited extract rules', () => {
    it('validates direct Diagram saves, rejects File mode, future schema versions, and unsafe card parameters', () => {
        const validJson = ExportDiagramToJson(makeIcfDiagram(), false);
        expect(ValidateDirectDiagramVersionSave({ Content: validJson, ContentMode: 'Text', IsArtifactOwner: true }).Valid).toBe(true);
        expect(ValidateDirectDiagramVersionSave({ Content: validJson, ContentMode: 'File', IsArtifactOwner: true }).Valid).toBe(false);
        expect(ValidateDirectDiagramVersionSave({ Content: JSON.stringify({ ...makeIcfDiagram(), SchemaVersion: 99 }), ContentMode: 'Text', IsArtifactOwner: true }).Valid).toBe(false);

        const badCardDoc = makeIcfDiagram();
        badCardDoc.Nodes[0].Card = { Kind: 'SavedQuery', QueryID: 'icf-query', Parameters: { filter: 'SELECT * FROM Users' }, Display: 'kpi' };
        expect(ValidateDirectDiagramVersionSave({ Content: JSON.stringify(badCardDoc), ContentMode: 'Text', IsArtifactOwner: true }).Valid).toBe(false);
    });

    it('enforces Diagram locks against prior version and active working state for non-owners while allowing owners', () => {
        const baseJson = ExportDiagramToJson(makeIcfDiagram(), false);
        const modifiedLocked = makeIcfDiagram();
        modifiedLocked.Nodes[1].Label = 'Tampered Policy Gate';
        const modifiedLockedJson = ExportDiagramToJson(modifiedLocked, false);

        const nonOwnerRes = ValidateDirectDiagramVersionSave({ Content: modifiedLockedJson, ContentMode: 'Text', PriorContent: baseJson, IsArtifactOwner: false });
        expect(nonOwnerRes.Valid).toBe(false);
        expect(nonOwnerRes.Reason).toMatch(/locked/i);

        const unlockedPrior = makeIcfDiagram();
        unlockedPrior.Layers![1].Locked = false;
        unlockedPrior.Nodes[1].Locked = false;
        expect(
            ValidateDirectDiagramVersionSave({
                Content: modifiedLockedJson, ContentMode: 'Text',
                PriorContent: ExportDiagramToJson(unlockedPrior, false), WorkingStateContent: baseJson, IsArtifactOwner: false,
            }).Valid
        ).toBe(false);
        expect(ValidateDirectDiagramVersionSave({ Content: modifiedLockedJson, ContentMode: 'Text', PriorContent: baseJson, IsArtifactOwner: true }).Valid).toBe(true);
    });

    it('rejects raw unprojected protected scenes and selector tampering on host saves while accepting valid signed scenes', () => {
        const hostId = '11111111-1111-4111-8111-111111111111';
        const sourceId = '22222222-2222-4222-8222-222222222222';
        const versionId = '33333333-3333-4333-8333-333333333333';
        const safeScene = {
            SceneSchema: 1, SourceType: 'Diagram', SourceArtifactID: sourceId, SourceVersionID: versionId,
            PageID: 'page-1', Title: 'ICF Certification Review', Cards: [{ ID: 'card-1', Label: FROZEN_CARD_MASK_LABEL }],
        };
        const baseSpec: DocumentBlockSpec & { VersionID?: string; PageID?: string } = {
            BlockID: 'blk-diag-1', Kind: 'Artifact', Mode: 'Frozen', ArtifactID: sourceId, VersionID: versionId, PageID: 'page-1',
        };
        const snapPayload: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = {
            FrozenAt: '2026-12-28T00:00:00.000Z', FrozenByUserID: '44444444-4444-4444-8444-444444444444', FrozenByUserName: 'Claire Dubois',
            Columns: [], Rows: [], TotalRowCount: 0, ArtifactContentSnapshot: JSON.stringify(safeScene), ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true, Binding: BuildBlockIdentityBinding(baseSpec, hostId),
        };
        const validSnap: FrozenBlockSnapshot = { ...snapPayload, SnapshotContentHash: ComputeFrozenSnapshotHash(snapPayload, SIGNING_SECRET) };
        const validBlock = { ...baseSpec, FrozenSnapshot: validSnap };

        expect(ValidateSignedFrozenScenesInVersionContent({ Content: SerializeDocumentBlock(validBlock), HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true }).Valid).toBe(true);
        expect(ValidateSignedFrozenScenesInVersionContent({ Content: SerializeDocumentBlock({ ...validBlock, VersionID: '99999999-9999-4999-8999-999999999999' }), HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true }).Valid).toBe(false);
        expect(
            ValidateProtectedFrozenSceneSnapshot({
                Snapshot: validSnap,
                OuterSpec: { BlockID: validBlock.BlockID, Kind: validBlock.Kind, ArtifactID: validBlock.ArtifactID, VersionID: validBlock.VersionID, PageID: 'page-2' },
                HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true,
            }).Valid
        ).toBe(false);

        const rawWfPayload: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = { ...snapPayload, ArtifactTypeSnapshot: 'Workflow', ArtifactContentSnapshot: JSON.stringify(makeIcfFlowDraft()) };
        const rawWfSnap: FrozenBlockSnapshot = { ...rawWfPayload, SnapshotContentHash: ComputeFrozenSnapshotHash(rawWfPayload, SIGNING_SECRET) };
        expect(
            ValidateProtectedFrozenSceneSnapshot({
                Snapshot: rawWfSnap, OuterSpec: { BlockID: 'blk-diag-1', Kind: 'Artifact', ArtifactID: sourceId },
                HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true,
            }).Valid
        ).toBe(false);

        // Whiteboard JSON (paged active + inactive pages and legacy items) save-time validation (H3)
        const wbValidItem = {
            ID: 'blk-diag-1', Kind: 'artifact', Author: 'user', Z: 1,
            ArtifactID: sourceId, ArtifactType: 'Diagram', Mode: 'Frozen', VersionID: versionId, PageID: 'page-1',
            BlockRef: { BlockID: 'blk-diag-1', ArtifactID: sourceId, ArtifactType: 'Diagram', Mode: 'Frozen', VersionID: versionId, PageID: 'page-1', FrozenSnapshot: validSnap },
            X: 40, Y: 40, W: 480, H: 320,
        };
        const wbValidPaged = JSON.stringify({
            version: 2, activePageId: 'page-1',
            pages: [{ id: 'page-1', name: 'Page 1', items: [] }, { id: 'page-2', name: 'Page 2', items: [wbValidItem] }],
        });
        expect(ValidateSignedFrozenScenesInVersionContent({ Content: wbValidPaged, HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true }).Valid).toBe(true);

        const wbTamperedInactive = JSON.stringify({
            version: 2, activePageId: 'page-1',
            pages: [
                { id: 'page-1', name: 'Page 1', items: [wbValidItem] },
                { id: 'page-2', name: 'Page 2', items: [{ ...wbValidItem, ID: 'blk-bad', BlockRef: { ...wbValidItem.BlockRef, BlockID: 'blk-bad', FrozenSnapshot: rawWfSnap } }] },
            ],
        });
        expect(ValidateSignedFrozenScenesInVersionContent({ Content: wbTamperedInactive, HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true }).Valid).toBe(false);

        const wbLegacyUnsigned = JSON.stringify({
            version: 1,
            items: [{ ...wbValidItem, BlockRef: { ...wbValidItem.BlockRef, FrozenSnapshot: { ...validSnap, SnapshotContentHash: undefined } } }],
        });
        expect(ValidateSignedFrozenScenesInVersionContent({ Content: wbLegacyUnsigned, HostArtifactID: hostId, SigningSecret: SIGNING_SECRET, RequireSignature: true }).Valid).toBe(false);
    });

    it('M8: rejects malformed host JSON collections (e.g. non-array Slides) and numeric FrozenSnapshot.ArtifactTypeSnapshot fail-closed instead of bypassing validation', () => {
        const hostId = '11111111-1111-4111-8111-111111111111';
        const sourceId = '22222222-2222-4222-8222-222222222222';
        const versionId = '33333333-3333-4333-8333-333333333333';
        const safeScene = {
            SceneSchema: 1, SourceType: 'Diagram', SourceArtifactID: sourceId, SourceVersionID: versionId,
            PageID: 'page-1', Title: 'ICF Certification Review', Cards: [{ ID: 'card-1', Label: FROZEN_CARD_MASK_LABEL }],
        };
        const baseSpec: DocumentBlockSpec & { VersionID?: string; PageID?: string } = {
            BlockID: 'blk-m8-1', Kind: 'Artifact', Mode: 'Frozen', ArtifactID: sourceId, VersionID: versionId, PageID: 'page-1',
        };
        const unsignedSnap: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-28T00:00:00.000Z',
            FrozenByUserID: '44444444-4444-4444-8444-444444444444',
            FrozenByUserName: 'Claire Dubois',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContentSnapshot: JSON.stringify(safeScene),
            ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(baseSpec, hostId),
        };
        const rawDiagramSnap: FrozenBlockSnapshot = {
            ...unsignedSnap,
            ArtifactContentSnapshot: ExportDiagramToJson(makeIcfDiagram(), false),
        };
        const makeWbItem = (snap: unknown) => ({
            ID: 'blk-m8-1',
            Kind: 'artifact',
            Author: 'user',
            Z: 1,
            ArtifactID: sourceId,
            ArtifactType: 'Diagram',
            Mode: 'Frozen',
            VersionID: versionId,
            PageID: 'page-1',
            BlockRef: {
                BlockID: 'blk-m8-1',
                ArtifactID: sourceId,
                ArtifactType: 'Diagram',
                Mode: 'Frozen',
                VersionID: versionId,
                PageID: 'page-1',
                FrozenSnapshot: snap,
            },
            X: 40,
            Y: 40,
            W: 480,
            H: 320,
        });

        // 1. Non-array Slides alongside Whiteboard pages carrying an unsigned Frozen card MUST fail closed (never caught as "Non-host JSON")
        const malformedSlidesUnsignedWb = JSON.stringify({
            Slides: 5,
            pages: [{ id: 'page-1', name: 'Page 1', items: [makeWbItem(unsignedSnap)] }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: malformedSlidesUnsignedWb,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        // 2. Non-array Slides + non-array Worksheets alongside Whiteboard pages carrying a raw unprojected Diagram card MUST fail closed
        const malformedSlidesRawWb = JSON.stringify({
            Slides: 5,
            Worksheets: 5,
            pages: [{ id: 'page-1', name: 'Page 1', items: [makeWbItem(rawDiagramSnap)] }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: malformedSlidesRawWb,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        // 3. Non-array nested Regions inside Slides alongside Whiteboard pages carrying an unsigned Frozen card MUST fail closed
        const malformedRegionsWb = JSON.stringify({
            Slides: [{ Regions: 5 }],
            pages: [{ id: 'page-1', name: 'Page 1', items: [makeWbItem(unsignedSnap)] }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: malformedRegionsWb,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        // 4. Numeric FrozenSnapshot.ArtifactTypeSnapshot MUST NOT throw-and-bypass in Whiteboard, Slides, Worksheets, Configuration.liveBlocks, or direct calls
        const numericTypeSnap = {
            ...unsignedSnap,
            ArtifactTypeSnapshot: 123 as unknown as string,
        };
        const wbNumericType = JSON.stringify({
            version: 2,
            activePageId: 'page-1',
            pages: [{ id: 'page-1', name: 'Page 1', items: [makeWbItem(numericTypeSnap)] }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: wbNumericType,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        const slideNumericType = JSON.stringify({
            Slides: [{ Regions: [{ BlockSpec: { ...baseSpec, FrozenSnapshot: numericTypeSnap } }] }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: slideNumericType,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        const sheetNumericType = JSON.stringify({
            Worksheets: [{
                EmbeddedArtifacts: [{
                    EmbedID: 'emb-1',
                    ArtifactID: sourceId,
                    VersionID: versionId,
                    PageID: 'page-1',
                    Mode: 'Frozen',
                    FrozenSnapshot: numericTypeSnap,
                }],
            }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: sheetNumericType,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        const configNumericType = JSON.stringify({
            liveBlocks: [{ ...baseSpec, FrozenSnapshot: numericTypeSnap }],
        });
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: 'Plain document content',
                Configuration: configNumericType,
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(false);

        // Direct call to ValidateProtectedFrozenSceneSnapshot rejects numeric ArtifactTypeSnapshot cleanly (without throwing) even when RequireSignature=false
        expect(
            ValidateProtectedFrozenSceneSnapshot({
                Snapshot: numericTypeSnap,
                OuterSpec: { BlockID: 'blk-m8-1', Kind: 'Artifact', ArtifactID: sourceId, VersionID: versionId, PageID: 'page-1' },
                HostArtifactID: hostId,
                RequireSignature: false,
            }).Valid,
        ).toBe(false);

        // Non-JSON text starting with '{' still passes as non-host content
        expect(
            ValidateSignedFrozenScenesInVersionContent({
                Content: '{not valid json text',
                Configuration: '{not valid config json',
                HostArtifactID: hostId,
                SigningSecret: SIGNING_SECRET,
                RequireSignature: true,
            }).Valid,
        ).toBe(true);
    });

    it('applies inherited Diagram extract rules on real MJArtifactVersionEntityServer save path over a scoped in-memory JSON -> Diagram -> Workflow chain', async () => {
        const diagramRules = loadDiagramExtractRulesJson();
        const jsonRules = JSON.stringify([{ name: 'name', type: 'string', standardProperty: 'name', extractor: 'return "JSON_PARENT_FALLBACK";' }]);
        const jsonTypeId = '10000000-0000-4000-8000-000000000001';
        const diagramTypeId = '10000000-0000-4000-8000-000000000002';
        const workflowTypeId = '10000000-0000-4000-8000-000000000003';
        const typeStore = new Map<string, { ID: string; Name: string; ParentID: string | null; ExtractRules: string | null }>([
            [jsonTypeId, { ID: jsonTypeId, Name: 'JSON', ParentID: null, ExtractRules: jsonRules }],
            [diagramTypeId, { ID: diagramTypeId, Name: 'Diagram', ParentID: jsonTypeId, ExtractRules: diagramRules }],
            [workflowTypeId, { ID: workflowTypeId, Name: 'Workflow', ParentID: diagramTypeId, ExtractRules: null }],
        ]);
        const artifactRecord = { ID: '20000000-0000-4000-8000-000000000001', Name: 'Original Artifact Title', TypeID: workflowTypeId };
        const savedAttrs = new Map<string, { Name: string; Type: string; Value: string | null; StandardProperty: string | null }>();

        const makeAttrEntity = (existing?: { Name: string; Type: string; Value: string | null; StandardProperty: string | null }) => {
            const row = existing ?? { Name: '', Type: 'string', Value: null, StandardProperty: null };
            return {
                ArtifactVersionID: '',
                get Name() { return row.Name; }, set Name(v: string) { row.Name = v; },
                get Type() { return row.Type; }, set Type(v: string) { row.Type = v; },
                get Value() { return row.Value; }, set Value(v: string | null) { row.Value = v; },
                get StandardProperty() { return row.StandardProperty; }, set StandardProperty(v: string | null) { row.StandardProperty = v; },
                NewRecord() {},
                async Save() { savedAttrs.set(row.Name, { ...row }); return true; },
                async Delete() { savedAttrs.delete(row.Name); return true; },
            };
        };

        const scopedProvider = {
            Entities: [],
            RunView: (async (_req: RunViewParams) => ({
                Success: true,
                Results: Array.from(savedAttrs.values()).map((a) => makeAttrEntity(a)),
            })) as IRunViewProvider['RunView'],
            GetEntityObject: (async (entityName: string) => {
                if (entityName === 'MJ: Artifacts') {
                    return {
                        ID: '', Name: '', TypeID: '',
                        async Load(id: string) {
                            if (id !== artifactRecord.ID) return false;
                            this.ID = artifactRecord.ID; this.Name = artifactRecord.Name; this.TypeID = artifactRecord.TypeID;
                            return true;
                        },
                    };
                }
                if (entityName === 'MJ: Artifact Types') {
                    return {
                        ID: '', Name: '', ParentID: null as string | null, ExtractRules: null as string | null,
                        async Load(id: string) {
                            const found = typeStore.get(id);
                            if (!found) return false;
                            Object.assign(this, found);
                            return true;
                        },
                    };
                }
                return makeAttrEntity();
            }) as IMetadataProvider['GetEntityObject'],
        } as unknown as IMetadataProvider;

        const actor = Object.assign(new UserInfo(), { ID: '30000000-0000-4000-8000-000000000001', Name: 'Claire Dubois', IsActive: true });
        Object.defineProperty(actor, 'OwningProvider', { value: scopedProvider, configurable: true });
        const makeVersion = (content: string, submittedName: string, submittedDesc: string) => {
            const v = Object.create(TestableArtifactVersionServer.prototype) as TestableArtifactVersionServer;
            Object.defineProperty(v, 'ID', { value: '40000000-0000-4000-8000-000000000001', writable: true });
            Object.defineProperty(v, 'ArtifactID', { value: artifactRecord.ID, writable: true });
            Object.defineProperty(v, 'Content', { value: content, writable: true });
            Object.defineProperty(v, 'Name', { value: submittedName, writable: true });
            Object.defineProperty(v, 'Description', { value: submittedDesc, writable: true });
            Object.defineProperty(v, 'ProviderToUse', { value: scopedProvider, configurable: true });
            Object.defineProperty(v, 'RunViewProviderToUse', { value: scopedProvider, configurable: true });
            Object.defineProperty(v, 'ContextCurrentUser', { value: actor, writable: true });
            return v;
        };

        // 1. Workflow save inherits standard 'name' -> sets version Name to Agent.Name; Description stays intact
        const wfDraftJson = JSON.stringify(makeIcfFlowDraft('ICF Membership Renewal'));
        const wfVer = makeVersion(wfDraftJson, 'Submitted Draft Name', 'Keep Workflow Version Description');
        await wfVer.RunExtractAndSaveForTest();
        expect(wfVer.Name).toBe('ICF Membership Renewal');
        expect(wfVer.Description).toBe('Keep Workflow Version Description');
        expect(artifactRecord.Name).toBe('Original Artifact Title');
        expect(wfVer.Content).toBe(wfDraftJson);
        expect(savedAttrs.get('nodeCount')?.Value).toBe('3');
        expect(savedAttrs.get('edgeCount')?.Value).toBe('2');
        expect(savedAttrs.get('pageCount')?.Value).toBe('1');
        expect(savedAttrs.get('description')?.Value).toBe('null');

        // 2. Repeat save updates in-place with zero duplicate attributes
        const countBeforeRepeat = savedAttrs.size;
        await wfVer.RunExtractAndSaveForTest();
        expect(savedAttrs.size).toBe(countBeforeRepeat);

        // 3. Workflow with null Agent.Name preserves submitted version Name and deletes stale name attribute
        const wfNullVer = makeVersion(JSON.stringify(makeIcfFlowDraft(null)), 'Preserved Submitted Name', 'Keep Desc');
        await wfNullVer.RunExtractAndSaveForTest();
        expect(wfNullVer.Name).toBe('Preserved Submitted Name');
        expect(wfNullVer.Description).toBe('Keep Desc');

        // 4. Malformed / unrecognized / future schema payloads yield all-null attributes cleanly
        const resolvedRules = ArtifactExtractor.ResolveExtractRules([{ ExtractRules: null }, { ExtractRules: diagramRules }, { ExtractRules: jsonRules }]);
        for (const bad of ['{not json', JSON.stringify({ foo: 'bar' }), JSON.stringify({ ...makeIcfDiagram(), SchemaVersion: 9 })]) {
            const badRes = await ArtifactExtractor.ExtractAttributes({ content: bad, extractRules: resolvedRules });
            expect(badRes.attributes.every((a) => a.value === null)).toBe(true);
        }

        // 5. Leaf type cycle check fails closed
        expect(
            ClassifyProtectedArtifactLeaf({
                TypeID: '11111111-1111-4111-8111-111111111111',
                ArtifactTypes: [
                    { ID: '11111111-1111-4111-8111-111111111111', Name: 'Diagram', ParentID: '22222222-2222-4222-8222-222222222222' },
                    { ID: '22222222-2222-4222-8222-222222222222', Name: 'JSON', ParentID: '11111111-1111-4111-8111-111111111111' },
                ],
            }).CycleDetected
        ).toBe(true);
    });
});
