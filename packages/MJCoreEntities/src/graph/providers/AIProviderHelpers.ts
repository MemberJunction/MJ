import { LogError, LogStatus, RunView } from '@memberjunction/core';
import type { UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJAIAgentEntityType } from '../../generated/entities/__mj';
import { BuildSqlInClause, type GraphProviderContext } from '../BaseGraphEdgeProvider';
import { FilterViewableAIAgentIds } from '../policies/AIAccessHelpers';

/** `MJ: AI Agents` columns required by derived providers including `IsRestricted` & RBAC fields (Findings 231 & 237). */
export type AgentProviderRow = { ID: string } & Pick<
    MJAIAgentEntityType,
    'Name' | 'TypeID' | 'Status' | 'IsRestricted' | 'OwnerUserID' | 'BaseAgentID'
>;

/** Admitted `MJ: AI Agents` row paired with its Canon edge status. */
export interface AdmittedAgentRow {
    readonly Row: AgentProviderRow;
    readonly Status: 'Approved' | 'Proposed';
}

/**
 * Shared `MJ: AI Agents` loader enforcing `IsRestricted`, `MJ: AI Agent Permissions` (`CanView`),
 * optional `restrictTypeIds` (e.g. Flow agent types), and `Status` (`Active` / `Pending`)
 * (Findings 231, 235, 237, Review 9 decoupling from `BaseGraphEdgeProvider`).
 */
export async function LoadAndAdmitAgents<TConfig>(
    ids: UUIDSet,
    restrictTypeIds: UUIDSet | null,
    includeProposed: boolean,
    maxRows: number,
    cache: UUIDMap<AdmittedAgentRow | null>,
    ctx: GraphProviderContext<TConfig>,
    providerName: string,
): Promise<void> {
    if (ids.Size === 0) {
        return;
    }
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<AgentProviderRow>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: BuildSqlInClause('ID', ids),
            Fields: ['ID', 'Name', 'TypeID', 'Status', 'IsRestricted', 'OwnerUserID', 'BaseAgentID'],
            OrderBy: '[ID]',
            ResultType: 'simple',
            MaxRows: maxRows,
        },
        ctx.User,
    );
    if (!res.Success) {
        LogError(`${providerName}: failed loading MJ: AI Agents in graph "${ctx.Graph.Name}": ${res.ErrorMessage}`);
    } else if (Array.isArray(res.Results)) {
        if (res.Results.length >= maxRows) {
            LogStatus(
                `${providerName}: the per-step read of "MJ: AI Agents" in graph "${ctx.Graph.Name}" reached its ${maxRows}-row cap; ` +
                    'this expansion step may be missing edges. Raise MaxRowsPerStep or narrow the frontier.',
            );
        }
        const viewableIds = await FilterViewableAIAgentIds(res.Results, ctx.User, ctx.Provider);
        if (!viewableIds) {
            LogError(`${providerName}: failed checking MJ: AI Agent Permissions in graph "${ctx.Graph.Name}"; hiding affected agents.`);
        } else {
            for (const row of res.Results) {
                if (!viewableIds.Has(row.ID)) {
                    cache.Set(row.ID, null);
                    continue;
                }
                const matchesType = !restrictTypeIds || (Boolean(row.TypeID) && restrictTypeIds.Has(row.TypeID!));
                if (!matchesType) {
                    cache.Set(row.ID, null);
                } else if (row.Status === 'Active') {
                    cache.Set(row.ID, { Row: row, Status: 'Approved' });
                } else if (includeProposed && row.Status === 'Pending') {
                    cache.Set(row.ID, { Row: row, Status: 'Proposed' });
                } else {
                    cache.Set(row.ID, null);
                }
            }
        }
    }
    for (const id of ids) {
        if (!cache.Has(id)) {
            cache.Set(id, null);
        }
    }
}
