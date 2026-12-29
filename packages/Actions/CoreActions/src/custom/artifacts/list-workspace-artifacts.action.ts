import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { GovernedArtifactService, WorkspaceArtifactListItem } from '@memberjunction/ai-agents';
import { BaseGovernedArtifactAction } from './base-governed-artifact.action';

/**
 * Plain, JSON-safe DTO projected from `WorkspaceArtifactListItem` for action output params and
 * serialized messages. Explicitly excludes live `BaseEntity` references (e.g., `typeEntity`) that
 * hold database provider / `Socket` handles and fail `JSON.stringify` with circular structure errors.
 */
interface SerializedWorkspaceArtifactItem {
    artifactId: string;
    versionId?: string;
    versionNumber?: number;
    name: string;
    typeName: string;
    driverClass?: string;
    canEdit: boolean;
    sections: string[];
    embeddedCharts: WorkspaceArtifactListItem['embeddedCharts'];
    summaryPreview: string;
}

/**
 * Action that lists governed workspace artifacts readable by the current user, optionally scoped to
 * a Collection or filtered by artifact type or name search.
 */
@RegisterClass(BaseAction, '__ListWorkspaceArtifacts')
export class ListWorkspaceArtifactsAction extends BaseGovernedArtifactAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser) {
            return {
                Success: false,
                ResultCode: 'MISSING_CONTEXT_USER',
                Message: 'ContextUser is required to list workspace artifacts.',
                Params: params.Params,
            };
        }

        const collectionId = this.getStringParam(params, 'CollectionID');
        const typeFilter = this.getStringParam(params, 'TypeFilter');
        const search = this.getStringParam(params, 'Search');
        const maxResults = this.getNumericParam(params, 'MaxResults');

        const outcome = await GovernedArtifactService.Instance.ListWorkspaceArtifacts({
            provider: this.resolveProvider(params),
            contextUser: params.ContextUser,
            collectionId,
            typeFilter,
            search,
            maxResults,
        });

        if (!outcome.success) {
            return {
                Success: false,
                ResultCode: 'LIST_FAILED',
                Message: outcome.errorMessage || 'Failed to list workspace artifacts.',
                Params: params.Params,
            };
        }

        const projectedArtifacts = this.projectArtifacts(outcome.artifacts);

        this.setOutputParam(params, 'Artifacts', projectedArtifacts);
        this.setOutputParam(params, 'Count', projectedArtifacts.length);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: JSON.stringify({
                count: projectedArtifacts.length,
                artifacts: projectedArtifacts,
            }),
            Params: params.Params,
        };
    }

    private projectArtifacts(items: WorkspaceArtifactListItem[]): SerializedWorkspaceArtifactItem[] {
        return items.map((item) => {
            const projected: SerializedWorkspaceArtifactItem = {
                artifactId: item.artifactId,
                name: item.name,
                typeName: item.typeName,
                canEdit: Boolean(item.canEdit),
                sections: Array.isArray(item.sections) ? item.sections.map((s) => String(s)) : [],
                embeddedCharts: Array.isArray(item.embeddedCharts)
                    ? item.embeddedCharts.map((chart) => ({
                          ArtifactID: chart.ArtifactID,
                          ArtifactName: chart.ArtifactName,
                          ...(chart.VersionNumber !== undefined ? { VersionNumber: chart.VersionNumber } : {}),
                          WorksheetName: chart.WorksheetName,
                          ChartID: chart.ChartID,
                          ChartTitle: chart.ChartTitle,
                          RangeAddress: chart.RangeAddress,
                      }))
                    : [],
                summaryPreview: typeof item.summaryPreview === 'string' ? item.summaryPreview : '',
            };
            if (item.versionId !== undefined) {
                projected.versionId = item.versionId;
            }
            if (item.versionNumber !== undefined) {
                projected.versionNumber = item.versionNumber;
            }
            if (item.driverClass !== undefined) {
                projected.driverClass = item.driverClass;
            }
            return projected;
        });
    }
}
