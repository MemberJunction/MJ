import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, type MJArtifactTypeEntity } from '@memberjunction/core-entities';
import {
    BuildTitleOnlyArtifactMessage,
    IsTitleOnlyMessagingArtifact,
    ResolveViewerDriverClass,
    type LatestArtifact,
} from '../base/artifact-source.js';

const JSON_ID = '11111111-1111-1111-1111-111111111111';
const DIAGRAM_ID = '22222222-2222-2222-2222-222222222222';
const WORKFLOW_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
const DOC_ID = '33333333-3333-3333-3333-333333333333';

function makeType(
    overrides: Partial<Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID' | 'DriverClass' | 'IsEnabled'>>,
): MJArtifactTypeEntity {
    return {
        ID: overrides.ID ?? JSON_ID,
        Name: overrides.Name ?? 'JSON',
        ParentID: overrides.ParentID ?? null,
        DriverClass: overrides.DriverClass ?? null,
        IsEnabled: overrides.IsEnabled ?? true,
    } as MJArtifactTypeEntity;
}

describe('MessagingAdapters artifact-source leaf resolution & title-only messaging (PR1-S24 / Patch 11)', () => {
    const contextUser = { ID: 'user-icf-1', Name: 'ICF Coordinator' } as UserInfo;

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    function installCatalog(types: MJArtifactTypeEntity[]): void {
        const engine = ArtifactMetadataEngine.Instance;
        Reflect.set(engine, '_artifactTypes', types);
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
    }

    it('resolves exact leaf drivers for Diagram and Workflow without degrading Workflow to Diagram/JSON', async () => {
        installCatalog([
            makeType({ ID: JSON_ID, Name: 'JSON', DriverClass: 'JsonArtifactViewerPlugin' }),
            makeType({ ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, DriverClass: 'DiagramArtifactViewerPlugin' }),
            makeType({ ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, DriverClass: null }),
        ]);

        expect(await ResolveViewerDriverClass(DIAGRAM_ID.toUpperCase(), contextUser)).toBe('DiagramArtifactViewerPlugin');
        // Workflow with null DriverClass gets literal Workflow fallback — never DiagramArtifactViewerPlugin!
        expect(await ResolveViewerDriverClass(WORKFLOW_ID.toLowerCase(), contextUser)).toBe('WorkflowArtifactViewerPlugin');
    });

    it('handles cyclic and missing parent chains safely without infinite loops', async () => {
        const customA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        const customB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
        installCatalog([
            makeType({ ID: customA, Name: 'CustomA', ParentID: customB, DriverClass: null }),
            makeType({ ID: customB, Name: 'CustomB', ParentID: customA, DriverClass: null }),
        ]);

        expect(await ResolveViewerDriverClass(customA, contextUser)).toBeNull();
    });

    it('builds title-only messaging summaries for Diagram & Workflow without exposing raw JSON or secrets', async () => {
        installCatalog([
            makeType({ ID: JSON_ID, Name: 'JSON', DriverClass: 'JsonArtifactViewerPlugin' }),
            makeType({ ID: DIAGRAM_ID, Name: 'Diagram', ParentID: JSON_ID, DriverClass: 'DiagramArtifactViewerPlugin' }),
            makeType({ ID: WORKFLOW_ID, Name: 'Workflow', ParentID: DIAGRAM_ID, DriverClass: 'WorkflowArtifactViewerPlugin' }),
            makeType({ ID: DOC_ID, Name: 'Markdown Document', DriverClass: 'MarkdownArtifactViewerPlugin' }),
        ]);

        expect(await IsTitleOnlyMessagingArtifact(DIAGRAM_ID, contextUser)).toBe(true);
        expect(await IsTitleOnlyMessagingArtifact(WORKFLOW_ID, contextUser)).toBe(true);
        expect(await IsTitleOnlyMessagingArtifact(DOC_ID, contextUser)).toBe(false);

        const latest: LatestArtifact = {
            Artifact: { ID: 'art-1', Name: 'ICF Judging Architecture', Description: 'Internal', TypeID: DIAGRAM_ID },
            Version: {
                ID: 'ver-1',
                VersionNumber: 3,
                Name: 'ICF Judging Architecture v3',
                Description: 'Draft',
                Content: JSON.stringify({ secretPayload: 'DO_NOT_LEAK_IN_SLACK' }),
                Configuration: null,
                ContentMode: 'Text',
                FileID: null,
                FileName: null,
                MimeType: 'application/vnd.mj.diagram+json',
                ContentSizeBytes: 64,
            },
        };

        const summary = await BuildTitleOnlyArtifactMessage(latest, contextUser);
        expect(summary).toEqual({
            ArtifactID: 'art-1',
            VersionID: 'ver-1',
            VersionNumber: 3,
            Title: 'ICF Judging Architecture v3',
            ArtifactTypeName: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
            TitleOnly: true,
        });
        expect(JSON.stringify(summary)).not.toContain('DO_NOT_LEAK_IN_SLACK');
    });
});
