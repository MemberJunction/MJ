import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ActionOutputTrustLevel } from '@memberjunction/actions-base';
import type {
    ArtifactToolArgs,
    ArtifactToolResult,
    GovernedRunArtifactSummary,
    InputArtifact,
} from '@memberjunction/ai-core-plus';
import { GovernedArtifactService } from '../GovernedArtifactService';
import { WorkflowToolLibrary } from './WorkflowToolLibrary';

export interface WorkflowDraftRegistrationHost {
    WorkspaceEnabled: boolean;
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
    AgentId?: string;
    AgentName?: string;
    AgentRunId?: string;
    InheritedTrust: { trustLevel?: ActionOutputTrustLevel; sourceName?: string };
    FindExistingAlphaId: (artifactId: string) => string | undefined;
    RegisterArtifact: (artifact: InputArtifact) => string;
    GetAvailableToolNames: (alphaId: string) => string[] | undefined;
    RecordTouchedSummary: (summary: GovernedRunArtifactSummary) => void;
}

/**
 * Opens or creates a Workflow Artifact draft via `WorkflowToolLibrary.OpenDraft`
 * and registers it in the active `ArtifactToolManager` workspace.
 */
export async function ExecuteOpenWorkflowDraftTool(
    input: ArtifactToolArgs | undefined,
    host: WorkflowDraftRegistrationHost,
): Promise<{ Result: ArtifactToolResult; Trust?: WorkflowDraftRegistrationHost['InheritedTrust'] }> {
    try {
        if (!host.WorkspaceEnabled) {
            throw new Error('The artifact workspace is disabled.');
        }
        const args = input ?? {};
        const result = await WorkflowToolLibrary.OpenDraft(args, {
            contextUser: host.ContextUser,
            provider: host.Provider,
            agentId: host.AgentId,
            agentName: host.AgentName,
        });
        const { ArtifactID, ArtifactVersionID, Draft, VersionNumber } = result;
        const name = Draft.Agent.Name;
        const inherited = host.InheritedTrust;
        // fls-guard: OpenDraft checks the caller's access and returns only their authorized version.
        const content = JSON.stringify(Draft);
        const alphaId =
            host.FindExistingAlphaId(ArtifactID) ??
            host.RegisterArtifact({
                name,
                artifactId: ArtifactID,
                versionId: ArtifactVersionID,
                versionNumber: VersionNumber,
                typeName: 'Workflow',
                toolLibraryClass: 'WorkflowToolLibrary',
                mimeType: 'application/json',
                content,
                ...inherited,
            });
        const summary: GovernedRunArtifactSummary = {
            ArtifactID,
            ArtifactVersionID,
            VersionNumber: VersionNumber ?? 1,
            Name: name,
            ArtifactTypeName: 'Workflow',
            DriverClass: 'WorkflowArtifactViewerPlugin',
            Operation: args.AgentID ? 'mutated' : 'created',
        };
        host.RecordTouchedSummary(summary);
        GovernedArtifactService.Instance.RecordTouchedArtifact(host.AgentRunId, summary);
        return {
            Trust: inherited,
            Result: {
                success: true,
                data: {
                    alphaId,
                    artifactId: ArtifactID,
                    versionId: ArtifactVersionID,
                    title: name,
                    artifactTypeName: 'Workflow',
                    persisted: true,
                    Revision: Draft.Revision,
                    availableTools: host.GetAvailableToolNames(alphaId),
                },
            },
        };
    } catch (error) {
        return {
            Result: {
                success: false,
                data: null,
                errorMessage: error instanceof Error ? error.message : 'Unable to open workflow draft.',
            },
        };
    }
}

export function MatchesArtifactId(candidate: string | undefined, target: string): boolean {
    return Boolean(candidate && UUIDsEqual(candidate, target));
}

/** Keep explicit authorized inputs (including pinned version & delivery policy); add unseen branch history. */
export function MergeAgentInputArtifacts(supplied: InputArtifact[], history: InputArtifact[]): InputArtifact[] {
    const ids = new UUIDSet(supplied.map((input) => input.artifactId));
    const versions = new UUIDSet(supplied.map((input) => input.versionId));
    return supplied.concat(
        history.filter((input) => {
            if ((input.artifactId && ids.Has(input.artifactId)) || (input.versionId && versions.Has(input.versionId))) {
                return false;
            }
            if (input.artifactId) ids.Add(input.artifactId);
            if (input.versionId) versions.Add(input.versionId);
            return true;
        }),
    );
}
