import { describe, expect, it, vi, beforeEach } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine, type MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import {
    DiagramTransferEngine,
    MAX_SERVER_DIAGRAM_IMPORT_BYTES,
} from '../operations/diagram-transfer.js';

const DIAGRAM_TYPE_ID = '09FC9968-3B68-4266-98C8-D55E79A62885';
const WORKFLOW_TYPE_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';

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
});
