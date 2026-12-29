import 'reflect-metadata';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    Base64ToBytesIsomorphic,
    ExtractSafeZipArchive,
    type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import {
    DIAGRAM_SCHEMA_VERSION,
    NormalizeDiagramDocument,
    SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import { ImportDiagram } from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import {
    DiagramTransferEngine,
    MAX_SERVER_DIAGRAM_IMPORT_BYTES,
} from '../operations/diagram-transfer.js';
import {
    ArtifactExportDocumentServerOperation,
    LibraryExportCollectionServerOperation,
    LibraryImportFolderServerOperation,
} from '../operations/OfficeTransferServerOperations.js';
import { LibraryTransferEngine } from '../operations/LibraryTransferEngine.js';

const DIAGRAM_TYPE_ID = '09FC9968-3B68-4266-98C8-D55E79A62885';
const WORKFLOW_TYPE_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
const DOC_TYPE_ID = '5E5883C2-0185-4E1E-8A1C-F514DBF52DB7';

const claireUser = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@icf-example.org',
} as UserInfo;

const guestUser = {
    ID: '99999999-9999-4999-8999-999999999999',
    Name: 'Guest',
    IsMagicLinkAnonymous: true,
} as UserInfo;

function setMockArtifactTypes(): void {
    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: MJArtifactTypeEntity[] };
    engine._artifactTypes = [
        {
            ID: DIAGRAM_TYPE_ID,
            Name: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
            ContentType: 'application/vnd.mj.diagram+json',
            IsEnabled: true,
        },
        {
            ID: WORKFLOW_TYPE_ID,
            Name: 'Workflow',
            DriverClass: 'WorkflowArtifactViewerPlugin',
            ContentType: 'application/json',
            IsEnabled: true,
        },
        {
            ID: DOC_TYPE_ID,
            Name: 'Markdown Document',
            DriverClass: 'MarkdownArtifactViewerPlugin',
            ContentType: 'text/markdown',
            IsEnabled: true,
        },
    ] as unknown as MJArtifactTypeEntity[];
}

describe('DiagramTransferEngine (§3, §5.1, PR1-S39)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        setMockArtifactTypes();
    });

    it('sniffs diagram formats accurately while leaving Office formats untouched and rejecting oversized/unsupported payloads', () => {
        const engine = DiagramTransferEngine.Instance;
        const mmdBytes = new TextEncoder().encode('flowchart TD\nA[Intake] --> B[Review]');
        expect(engine.SniffDiagramFormat('icf-flow.mmd', mmdBytes)).toBe('mermaid');
        expect(engine.SniffDiagramFormat('memo.docx', new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBeNull();

        // PNG header is rejected as unsupported import format
        const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        expect(() => engine.SniffDiagramFormat('bad.svg', pngHeader)).toThrow(/not supported/i);

        // Oversized buffer rejected
        const fakeHuge = { byteLength: MAX_SERVER_DIAGRAM_IMPORT_BYTES + 1 } as Uint8Array;
        expect(() => engine.SniffDiagramFormat('huge.mmd', fakeHuge)).toThrow(/exceeds limit/i);
    });

    it('refuses guest/magic-link principals, malformed files, and rolls back on partial collection-link failure', async () => {
        const engine = DiagramTransferEngine.Instance;
        const mmdBase64 = Buffer.from('flowchart TD\nA[Start] --> B[Done]', 'utf8').toString('base64');

        // Guest refusal
        await expect(
            engine.ImportDiagramPayload(
                { FileName: 'icf.mmd', Base64Bytes: mmdBase64 },
                {} as IMetadataProvider,
                guestUser,
            ),
        ).rejects.toThrow(/Guest or scope-limited/i);

        // Malformed SVG with <script> rejected cleanly before persistence
        const badSvgBase64 = Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8').toString('base64');
        await expect(
            engine.ImportDiagramPayload(
                { FileName: 'xss.svg', Base64Bytes: badSvgBase64 },
                {} as IMetadataProvider,
                claireUser,
            ),
        ).rejects.toThrow(/Failed to parse diagram/i);

        // Partial failure rollback: collection link Save() returns false -> deletes version AND artifact
        const artifactDelete = vi.fn().mockResolvedValue(true);
        const versionDelete = vi.fn().mockResolvedValue(true);
        const mockProvider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Artifacts') {
                    return {
                        ID: 'art-rollback-1',
                        Save: vi.fn().mockResolvedValue(true),
                        Delete: artifactDelete,
                    };
                }
                if (entityName === 'MJ: Artifact Versions') {
                    return {
                        ID: 'ver-rollback-1',
                        Save: vi.fn().mockResolvedValue(true),
                        Delete: versionDelete,
                    };
                }
                if (entityName === 'MJ: Collection Artifacts') {
                    return {
                        Save: vi.fn().mockResolvedValue(false),
                        LatestResult: { CompleteMessage: 'Collection link denied' },
                    };
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        await expect(
            engine.ImportDiagramPayload(
                {
                    FileName: 'icf-judging.mmd',
                    Base64Bytes: mmdBase64,
                    CollectionID: 'col-1',
                },
                mockProvider,
                claireUser,
            ),
        ).rejects.toThrow(/Collection link denied/i);

        expect(versionDelete).toHaveBeenCalledTimes(1);
        expect(artifactDelete).toHaveBeenCalledTimes(1);
    });

    it('exports Workflow drafts as safe projected SVG/PDF without leaking conditions or prompts, and refuses PNG_BROWSER_ONLY', async () => {
        const engine = DiagramTransferEngine.Instance;

        await expect(
            engine.ExportDiagramPayload(
                { ArtifactID: 'wf-art-1', Format: 'png' },
                {} as IMetadataProvider,
                claireUser,
            ),
        ).rejects.toThrow(/PNG_BROWSER_ONLY/);

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            IsOwner: false,
        });

        const draft = CreateWorkflowDraft({ Name: 'ICF Standards Flow' });
        draft.StepsByID['s1'] = {
            Name: 'Evidence Intake',
            StepType: 'Human',
            StartingStep: true,
            PromptText: 'INTERNAL_SECRET_PROMPT_VALUE',
        };
        draft.StepsByID['s2'] = { Name: 'Committee Review', StepType: 'Human', StartingStep: false };
        draft.PathsByID['p1'] = {
            OriginStepID: 's1',
            DestinationStepID: 's2',
            Priority: 1,
            Sequence: 1,
            Condition: 'payload.confidentialFlag === true',
        };

        const mockProvider = {
            GetEntityObject: vi.fn(async () => ({
                ID: 'wf-art-1',
                Name: 'ICF Standards Flow',
                TypeID: WORKFLOW_TYPE_ID,
                Load: vi.fn().mockResolvedValue(true),
            })),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'v1', VersionNumber: 2, Content: JSON.stringify(draft) }],
            }),
        } as unknown as IMetadataProvider;

        const svgOut = await engine.ExportDiagramPayload(
            { ArtifactID: 'wf-art-1', Format: 'svg' },
            mockProvider,
            claireUser,
        );
        const svgText = Buffer.from(svgOut.Base64Bytes, 'base64').toString('utf8');
        expect(svgText).toContain('<svg');
        expect(svgText).toContain('Evidence Intake');
        expect(svgText).not.toContain('INTERNAL_SECRET_PROMPT_VALUE');
        expect(svgText).not.toContain('confidentialFlag');

        const pdfOut = await engine.ExportDiagramPayload(
            { ArtifactID: 'wf-art-1', Format: 'pdf' },
            mockProvider,
            claireUser,
        );
        expect(pdfOut.MimeType).toBe('application/pdf');
        expect(Buffer.from(pdfOut.Base64Bytes, 'base64').subarray(0, 5).toString('ascii')).toBe('%PDF-');
    });

    it('rejects ExistingArtifactID updates when the target artifact is a Workflow or Document instead of a Diagram (F-5)', async () => {
        const engine = DiagramTransferEngine.Instance;
        const mmdBase64 = Buffer.from('flowchart TD\nA[Intake] --> B[Committee]', 'utf8').toString('base64');

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        for (const target of [
            { id: 'wf-target-1', typeId: WORKFLOW_TYPE_ID, name: 'ICF Workflow', typeName: 'Workflow' },
            { id: 'doc-target-1', typeId: DOC_TYPE_ID, name: 'ICF Memo', typeName: 'Markdown Document' },
        ]) {
            const versionSave = vi.fn().mockResolvedValue(true);
            const provider = {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: Artifacts') {
                        return {
                            ID: target.id,
                            Name: target.name,
                            TypeID: target.typeId,
                            Type: target.typeName,
                            Load: vi.fn().mockResolvedValue(true),
                        };
                    }
                    return { Save: versionSave };
                }),
            } as unknown as IMetadataProvider;

            await expect(
                engine.ImportDiagramPayload(
                    { FileName: 'icf.mmd', Base64Bytes: mmdBase64, ExistingArtifactID: target.id },
                    provider,
                    claireUser,
                ),
            ).rejects.toThrow(/can only update existing Diagram artifacts/i);
            expect(versionSave).not.toHaveBeenCalled();
        }

        // Updating an actual Diagram artifact succeeds and increments VersionNumber
        const versionSave = vi.fn().mockResolvedValue(true);
        const diagramProvider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Artifacts') {
                    return {
                        ID: 'diag-target-1',
                        Name: 'ICF Map',
                        TypeID: DIAGRAM_TYPE_ID,
                        Type: 'Diagram',
                        Load: vi.fn().mockResolvedValue(true),
                    };
                }
                return { ID: 'ver-3', Save: versionSave };
            }),
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ VersionNumber: 2 }] }),
        } as unknown as IMetadataProvider;

        const updated = await engine.ImportDiagramPayload(
            { FileName: 'icf.mmd', Base64Bytes: mmdBase64, ExistingArtifactID: 'diag-target-1' },
            diagramProvider,
            claireUser,
        );
        expect(updated.VersionNumber).toBe(3);
        expect(versionSave).toHaveBeenCalledTimes(1);
    });

    it('exports all requested PageIDs on multi-page server formats and rejects multi-page requests on SVG/Mermaid (F-11)', async () => {
        const engine = DiagramTransferEngine.Instance;
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
            IsOwner: false,
        });

        const multiDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-server-multi',
            Title: 'ICF Multi-Page Server Export',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'page-1', Name: 'Page One', Order: 0 },
                { ID: 'page-2', Name: 'Page Two', Order: 1 },
                { ID: 'page-3', Name: 'Page Three', Order: 2 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'page-1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'page-2', Name: 'L2', Order: 0, Visible: true, Locked: false },
                { ID: 'l3', PageID: 'page-3', Name: 'L3', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'One', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'l1' },
                { ID: 'n2', Kind: 'process', Label: 'Two', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [], PageID: 'page-2', LayerID: 'l2' },
                { ID: 'n3', Kind: 'process', Label: 'Three', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [], PageID: 'page-3', LayerID: 'l3' },
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });

        const provider = {
            GetEntityObject: vi.fn(async () => ({
                ID: 'diag-multi-1',
                Name: 'ICF Multi-Page Server Export',
                TypeID: DIAGRAM_TYPE_ID,
                Load: vi.fn().mockResolvedValue(true),
            })),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'v1', VersionNumber: 1, Content: SerializeDiagramJson(multiDoc, false) }],
            }),
        } as unknown as IMetadataProvider;

        const drawio = await engine.ExportDiagramPayload(
            { ArtifactID: 'diag-multi-1', Format: 'drawio', PageIDs: ['page-1', 'page-3'] },
            provider,
            claireUser,
        );
        const xml = Buffer.from(drawio.Base64Bytes, 'base64').toString('utf8');
        const reimported = ImportDiagram(xml, { Format: 'drawio', Archive: CreateDiagramArchiveAdapter() });
        expect((reimported.Document.Pages ?? []).map((p) => p.Name)).toEqual(['Page One', 'Page Three']);

        await expect(
            engine.ExportDiagramPayload(
                { ArtifactID: 'diag-multi-1', Format: 'svg', PageIDs: ['page-1', 'page-3'] },
                provider,
                claireUser,
            ),
        ).rejects.toThrow(/supports only a single page/i);
    });

    it('routes ArtifactExportDocument, LibraryImportFolder, and LibraryExportCollection server operations through DiagramTransferEngine (F-12)', async () => {
        const diagId = '11111111-1111-4111-8111-aaaaaaaaaaaa';
        const diagDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-export-op',
            Title: 'ICF Export Op',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'page-1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Nodes: [{ ID: 'n1', Kind: 'process', Label: 'Claire Check', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'l1' }],
            Edges: [],
            Groups: [],
            Annotations: [],
        });

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        const exportProvider = {
            GetEntityObject: vi.fn(async () => ({
                ID: diagId,
                Name: 'ICF Export Op',
                TypeID: DIAGRAM_TYPE_ID,
                Load: vi.fn().mockResolvedValue(true),
            })),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return { Success: true, Results: [{ ID: diagId, Name: 'ICF Export Op', TypeID: DIAGRAM_TYPE_ID, Type: 'Diagram' }] };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return { Success: true, Results: [{ ID: 'v1', VersionNumber: 1, Content: SerializeDiagramJson(diagDoc, false) }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        // 1. ArtifactExportDocumentServerOperation dispatches Diagram artifacts to DiagramTransferEngine
        const exportOp = new ArtifactExportDocumentServerOperation();
        const exportedDoc = await (
            exportOp as unknown as {
                InternalExecute: (
                    i: { ArtifactID: string },
                    p: IMetadataProvider,
                    u: UserInfo,
                ) => Promise<{ FileName: string; Base64Bytes: string; SizeBytes: number }>;
            }
        ).InternalExecute({ ArtifactID: diagId }, exportProvider, claireUser);
        expect(exportedDoc.FileName.endsWith('.drawio')).toBe(true);
        expect(Buffer.from(exportedDoc.Base64Bytes, 'base64').toString('utf8')).toContain('Claire Check');

        // 2. LibraryExportCollectionServerOperation exports Diagram artifacts into the ZIP archive
        const bulkExportOp = new LibraryExportCollectionServerOperation();
        const zipOut = await (
            bulkExportOp as unknown as {
                InternalExecute: (
                    i: { ArtifactIDs: string[]; IncludeManifest: boolean },
                    p: IMetadataProvider,
                    u: UserInfo,
                ) => Promise<{ ExportedCount: number; ZipBase64Bytes: string; Items: Array<{ ArchivePath: string }> }>;
            }
        ).InternalExecute({ ArtifactIDs: [diagId], IncludeManifest: true }, exportProvider, claireUser);
        expect(zipOut.ExportedCount).toBe(1);
        expect(zipOut.Items[0].ArchivePath).toMatch(/\.drawio$/);
        const extracted = ExtractSafeZipArchive(Base64ToBytesIsomorphic(zipOut.ZipBase64Bytes));
        expect(extracted.has('.mj-library-manifest.json')).toBe(true);
        expect(extracted.has(zipOut.Items[0].ArchivePath)).toBe(true);

        // 3. LibraryImportFolderServerOperation splits diagram files to DiagramTransferEngine and office files to LibraryTransferEngine
        const officeImportSpy = vi.spyOn(LibraryTransferEngine.Instance, 'ImportLibraryFolder').mockResolvedValue({
            TotalFiles: 1,
            ImportedCount: 1,
            UpdatedVersionCount: 0,
            SkippedCount: 0,
            FailedCount: 0,
            CollectionsCreated: 0,
            CollectionsReused: 0,
            Results: [
                {
                    RelativePath: 'notes.md',
                    FileName: 'notes.md',
                    Status: 'Imported',
                    ArtifactID: 'doc-1',
                    ArtifactVersionID: 'doc-v1',
                    DetectedFormat: 'md',
                    ImportedCommentsCount: 0,
                    ImportedSuggestionsCount: 0,
                    PreservedPartsCount: 0,
                },
            ],
            FidelitySummary: 'ok',
        });

        const importProvider = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
            GetEntityObject: vi.fn(async (entityName: string) => ({
                ID: `${entityName}-id-1`,
                NewRecord: vi.fn(),
                Save: vi.fn().mockResolvedValue(true),
                Delete: vi.fn().mockResolvedValue(true),
            })),
        } as unknown as IMetadataProvider;

        const bulkImportOp = new LibraryImportFolderServerOperation();
        const importOut = await (
            bulkImportOp as unknown as {
                InternalExecute: (
                    i: {
                        Files: Array<{ RelativePath: string; FileName: string; Base64Bytes: string }>;
                        ConflictPolicy: 'Skip' | 'NewVersion' | 'Rename';
                    },
                    p: IMetadataProvider,
                    u: UserInfo,
                ) => Promise<{ TotalFiles: number; ImportedCount: number; Results: Array<{ FileName: string; Status: string }> }>;
            }
        ).InternalExecute(
            {
                ConflictPolicy: 'Skip',
                Files: [
                    { RelativePath: 'notes.md', FileName: 'notes.md', Base64Bytes: Buffer.from('# ICF', 'utf8').toString('base64') },
                    { RelativePath: 'flow.mmd', FileName: 'flow.mmd', Base64Bytes: Buffer.from('flowchart TD\nA[Start] --> B[End]', 'utf8').toString('base64') },
                ],
            },
            importProvider,
            claireUser,
        );
        expect(officeImportSpy).toHaveBeenCalledTimes(1);
        expect(importOut.TotalFiles).toBe(2);
        expect(importOut.ImportedCount).toBe(2);
        expect(importOut.Results.map((r) => `${r.FileName}:${r.Status}`)).toEqual(['flow.mmd:Imported', 'notes.md:Imported']);
    });

    it('requires AcceptLosses=true before overwriting an existing Diagram with a lossy import in single and bulk NewVersion flows (F-3)', async () => {
        const engine = DiagramTransferEngine.Instance;
        const existingId = '22222222-2222-4222-8222-222222222222';
        const lossyDrawioXml =
            '<mxfile><diagram id="p1" name="Page 1"><mxGraphModel><root>' +
            '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
            '<mxCell id="2" value="Unsupported Cloud" style="shape=mxgraph.aws4.lambda_function;" vertex="1" parent="1">' +
            '<mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell>' +
            '</root></mxGraphModel></diagram></mxfile>';
        const lossyDrawioB64 = Buffer.from(lossyDrawioXml, 'utf8').toString('base64');
        const cleanMmdB64 = Buffer.from('flowchart TD\nA[Intake] --> B[Award]', 'utf8').toString('base64');

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        const versionSave = vi.fn().mockResolvedValue(true);
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Artifacts') {
                    return {
                        ID: existingId,
                        Name: 'icf-cloud',
                        TypeID: DIAGRAM_TYPE_ID,
                        Type: 'Diagram',
                        Load: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockResolvedValue(true),
                        Delete: vi.fn().mockResolvedValue(true),
                    };
                }
                return { ID: 'ver-next', Save: versionSave, Delete: vi.fn().mockResolvedValue(true) };
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Artifacts' && params.ExtraFilter?.includes('icf-cloud')) {
                    return { Success: true, Results: [{ ID: existingId }] };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return { Success: true, Results: [{ VersionNumber: 1, Configuration: null }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        // 1. Single replace with AcceptLosses omitted -> refused before writing
        await expect(
            engine.ImportDiagramPayload(
                { FileName: 'icf-cloud.drawio', Base64Bytes: lossyDrawioB64, ExistingArtifactID: existingId },
                provider,
                claireUser,
            ),
        ).rejects.toThrow(/LOSSY_IMPORT_CONFIRMATION_REQUIRED/);
        expect(versionSave).not.toHaveBeenCalled();

        // 2. Single replace with AcceptLosses=false -> refused before writing
        await expect(
            engine.ImportDiagramPayload(
                { FileName: 'icf-cloud.drawio', Base64Bytes: lossyDrawioB64, ExistingArtifactID: existingId, AcceptLosses: false },
                provider,
                claireUser,
            ),
        ).rejects.toThrow(/LOSSY_IMPORT_CONFIRMATION_REQUIRED/);
        expect(versionSave).not.toHaveBeenCalled();

        // 3. Single replace with AcceptLosses=true -> saves new version and returns Losses
        const accepted = await engine.ImportDiagramPayload(
            { FileName: 'icf-cloud.drawio', Base64Bytes: lossyDrawioB64, ExistingArtifactID: existingId, AcceptLosses: true },
            provider,
            claireUser,
        );
        expect(accepted.VersionNumber).toBe(2);
        expect(accepted.Losses.length).toBeGreaterThan(0);
        expect(versionSave).toHaveBeenCalledTimes(1);

        // 4. Bulk import with ConflictPolicy=NewVersion: omitted and false refuse only the lossy existing file; true updates it
        const delegateNoop = vi.fn();
        for (const acceptFlag of [undefined, false] as const) {
            versionSave.mockClear();
            const bulkRefused = await engine.ImportLibraryFolderWithDiagrams(
                {
                    ConflictPolicy: 'NewVersion',
                    ...(acceptFlag !== undefined ? { AcceptLosses: acceptFlag } : {}),
                    Files: [
                        { RelativePath: 'icf-cloud.drawio', FileName: 'icf-cloud.drawio', Base64Bytes: lossyDrawioB64 },
                        { RelativePath: 'icf-clean.mmd', FileName: 'icf-clean.mmd', Base64Bytes: cleanMmdB64 },
                    ],
                },
                provider,
                claireUser,
                delegateNoop,
            );
            expect(bulkRefused.FailedCount).toBe(1);
            expect(bulkRefused.ImportedCount).toBe(1);
            expect(bulkRefused.UpdatedVersionCount).toBe(0);
            const cloudRow = bulkRefused.Results.find((r) => r.FileName === 'icf-cloud.drawio');
            expect(cloudRow?.Status).toBe('Failed');
            expect(cloudRow?.Message).toMatch(/LOSSY_IMPORT_CONFIRMATION_REQUIRED/);
            const cleanRow = bulkRefused.Results.find((r) => r.FileName === 'icf-clean.mmd');
            expect(cleanRow?.Status).toBe('Imported');
            // Only the clean new diagram wrote a version; the refused lossy replace did not
            expect(versionSave).toHaveBeenCalledTimes(1);
        }

        versionSave.mockClear();
        const bulkAccepted = await engine.ImportLibraryFolderWithDiagrams(
            {
                ConflictPolicy: 'NewVersion',
                AcceptLosses: true,
                Files: [{ RelativePath: 'icf-cloud.drawio', FileName: 'icf-cloud.drawio', Base64Bytes: lossyDrawioB64 }],
            },
            provider,
            claireUser,
            delegateNoop,
        );
        expect(bulkAccepted.FailedCount).toBe(0);
        expect(bulkAccepted.UpdatedVersionCount).toBe(1);
        expect(bulkAccepted.Results[0].Status).toBe('UpdatedVersion');
        expect(versionSave).toHaveBeenCalledTimes(1);
    });

    it('preserves prior Version.Configuration (pending suggestions and connected-drive link) on ExistingArtifactID import and warns on orphaned suggestion targets (F-4)', async () => {
        const engine = DiagramTransferEngine.Instance;
        const existingId = '33333333-3333-4333-8333-333333333333';

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
            IsOwner: true,
        });

        const priorConfig = JSON.stringify({
            connectedDriveLink: {
                ExternalFileID: 'ICF/Diagrams/judging-pipeline.drawio',
                ProviderType: 'SharePoint',
                ProviderIntegrationID: 'drive-acct-icf-1',
                ETag: 'etag-v1-77',
            },
            suggestions: [
                {
                    SuggestionID: 'sug-orphaned-1',
                    Domain: 'diagram',
                    ArtifactID: existingId,
                    Anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'node-removed' },
                    OriginalSlice: 'Old Step',
                    ProposedReplacement: 'Renamed Step',
                    Rationale: 'Update judging step label',
                    AuthorName: 'Claire Dubois',
                    CreatedAt: '2026-12-28T10:00:00.000Z',
                    Status: 'Pending',
                },
                {
                    SuggestionID: 'sug-still-present-2',
                    Domain: 'diagram',
                    ArtifactID: existingId,
                    Anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'node-kept' },
                    OriginalSlice: 'Kept Step',
                    ProposedReplacement: 'Polished Kept Step',
                    Rationale: 'Clarify copy',
                    AuthorName: 'Claire Dubois',
                    CreatedAt: '2026-12-28T10:05:00.000Z',
                    Status: 'Pending',
                },
                {
                    SuggestionID: 'sug-accepted-3',
                    Domain: 'diagram',
                    ArtifactID: existingId,
                    Anchor: { domain: 'diagram', pageId: 'page-1', elementKind: 'node', elementId: 'node-historical' },
                    OriginalSlice: 'Legacy',
                    ProposedReplacement: 'Done',
                    Rationale: 'Already accepted',
                    AuthorName: 'Claire Dubois',
                    CreatedAt: '2026-12-27T09:00:00.000Z',
                    Status: 'Accepted',
                },
            ],
        });

        const nextDiagramDoc = NormalizeDiagramDocument({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-updated-map',
            Title: 'ICF Updated Map',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'page-1', Name: 'Judging', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                {
                    ID: 'node-kept',
                    Kind: 'process',
                    Label: 'Kept Step',
                    Position: { X: 80, Y: 80 },
                    Size: { Width: 180, Height: 64 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const nextJsonB64 = Buffer.from(SerializeDiagramJson(nextDiagramDoc, false), 'utf8').toString('base64');

        let savedConfiguration: string | null = null;
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Artifacts') {
                    return {
                        ID: existingId,
                        Name: 'ICF Updated Map',
                        TypeID: DIAGRAM_TYPE_ID,
                        Type: 'Diagram',
                        Load: vi.fn().mockResolvedValue(true),
                    };
                }
                return {
                    ID: 'ver-2',
                    Configuration: null as string | null,
                    Save: vi.fn(async function (this: { Configuration: string | null }) {
                        savedConfiguration = this.Configuration;
                        return true;
                    }),
                };
            }),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return { Success: true, Results: [{ VersionNumber: 1, Configuration: priorConfig }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const imported = await engine.ImportDiagramPayload(
            {
                FileName: 'icf-updated.json',
                Base64Bytes: nextJsonB64,
                ExistingArtifactID: existingId,
            },
            provider,
            claireUser,
        );

        expect(imported.VersionNumber).toBe(2);
        expect(savedConfiguration).toBeTruthy();
        const parsedSavedCfg = JSON.parse(savedConfiguration!) as {
            connectedDriveLink?: { ExternalFileID?: string; ProviderIntegrationID?: string; ETag?: string };
            suggestions?: Array<{ SuggestionID: string; Status: string }>;
        };
        expect(parsedSavedCfg.connectedDriveLink).toEqual({
            ExternalFileID: 'ICF/Diagrams/judging-pipeline.drawio',
            ProviderType: 'SharePoint',
            ProviderIntegrationID: 'drive-acct-icf-1',
            ETag: 'etag-v1-77',
        });
        expect(parsedSavedCfg.suggestions?.map((s) => s.SuggestionID)).toEqual([
            'sug-orphaned-1',
            'sug-still-present-2',
            'sug-accepted-3',
        ]);

        // Only the orphaned Pending suggestion ('sug-orphaned-1' targeting 'node-removed') emits a warning
        const orphanWarnings = imported.Warnings.filter((w) => w.Code === 'SUGGESTION_TARGET_MISSING');
        expect(orphanWarnings).toHaveLength(1);
        expect(orphanWarnings[0].ElementID).toBe('node-removed');
        expect(orphanWarnings[0].Message).toContain('sug-orphaned-1');
    });
});
