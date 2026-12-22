/**
 * @fileoverview Canon Read-Time Fleet Scorecard Summary (A56) and Workflow Health Service (Wave 7 Slice 7.1).
 *
 * @module @memberjunction/core-actions
 */

import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    GraphEngine,
    GetGraphPermissionProvider,
    PROPOSAL_LEDGER_ENTITY,
    type MJGraphScorecardRunEntity,
} from '@memberjunction/core-entities';
import { ResolveCanonContextConfig } from '@memberjunction/ai-agents';
import { EscapeSQLString } from '@memberjunction/global';

const GRAPH_SCORECARD_RUNS_ENTITY = 'MJ: Graph Scorecard Runs';
const SCHEDULED_JOBS_ENTITY = 'MJ: Scheduled Jobs';
const SCHEDULED_JOB_RUNS_ENTITY = 'MJ: Scheduled Job Runs';

/** Read-time fleet summary across user-readable graphs (Decision A56). */
export interface CanonFleetScorecardSummary {
    readonly GraphCount: number;
    readonly HealthCounts: { readonly Green: number; readonly Yellow: number; readonly Red: number };
    readonly Totals: {
        readonly StaleApprovalCount: number;
        readonly UnusedMemberCount: number;
        readonly RejectedProposalCount: number;
        readonly OpenContradictionCount: number;
        readonly GapAlertCount: number;
        readonly NearDuplicateGroupCount: number;
        readonly PolicyReversalCount: number;
    };
    readonly Graphs: ReadonlyArray<{
        readonly GraphID: string;
        readonly LatestScorecardRunID: string;
        readonly CompletedAt: Date | string | null;
        readonly OverallHealth: MJGraphScorecardRunEntity['OverallHealth'];
        readonly StaleApprovalCount: number;
        readonly UnusedMemberCount: number;
        readonly OpenContradictionCount: number;
        readonly GapAlertCount: number;
        readonly NearDuplicateGroupCount: number;
        readonly PolicyReversalCount: number;
    }>;
}

/** Individual workflow health check outcome. */
export interface CanonWorkflowHealthCheckItem {
    readonly CheckName: string;
    readonly Status: 'Pass' | 'Warn' | 'Fail';
    readonly Message: string;
    readonly Count?: number;
}

/** Result of {@link RunCanonWorkflowHealthCheck}. */
export interface CanonWorkflowHealthReport {
    readonly CheckedAt: string;
    readonly GraphID: string | null;
    readonly OverallHealth: 'Green' | 'Yellow' | 'Red';
    readonly Checks: readonly CanonWorkflowHealthCheckItem[];
    readonly SummaryMarkdown: string;
}

function formatCutoffIso(windowDays: number): string {
    return new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Computes a read-time fleet scorecard summary across every graph the caller has `Read`
 * permission on (Decision A56: fleet totals are never persisted; computed on demand).
 */
/**
 * A health check whose underlying read failed. A failed read is reported as a warning with the
 * reason, never as a passing check with a count of zero.
 */
function unreadableCheck(checkName: string, errorMessage: string | null | undefined): CanonWorkflowHealthCheckItem {
    const reason = errorMessage && errorMessage.trim().length > 0 ? errorMessage : 'unknown error';
    LogError(`Canon workflow health: '${checkName}' could not be read: ${reason}`);
    return {
        CheckName: checkName,
        Status: 'Warn',
        Message: `Could not be checked: ${reason}`,
    };
}

export async function ComputeCanonFleetScorecardSummary(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonFleetScorecardSummary> {
    const res = await RunView.FromMetadataProvider(provider).RunView<{
        ID: string;
        GraphID: string;
        CompletedAt: Date | string | null;
        OverallHealth: MJGraphScorecardRunEntity['OverallHealth'];
        StaleApprovalCount: number;
        UnusedMemberCount: number;
        RejectedProposalCount: number;
        OpenContradictionCount: number;
        GapAlertCount: number;
        NearDuplicateGroupCount: number;
        PolicyReversalCount: number;
    }>(
        {
            EntityName: GRAPH_SCORECARD_RUNS_ENTITY,
            ExtraFilter: `[Status] = 'Completed'`,
            OrderBy: 'CompletedAt DESC, __mj_CreatedAt DESC',
            Fields: [
                'ID',
                'GraphID',
                'CompletedAt',
                'OverallHealth',
                'StaleApprovalCount',
                'UnusedMemberCount',
                'RejectedProposalCount',
                'OpenContradictionCount',
                'GapAlertCount',
                'NearDuplicateGroupCount',
                'PolicyReversalCount',
            ],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );

    const latestByGraph = new Map<string, (typeof res.Results)[number]>();
    for (const row of res.Success && Array.isArray(res.Results) ? res.Results : []) {
        const key = row.GraphID.toLowerCase();
        if (!latestByGraph.has(key)) {
            latestByGraph.set(key, row);
        }
    }

    let green = 0;
    let yellow = 0;
    let red = 0;
    let stale = 0;
    let unused = 0;
    let rejected = 0;
    let contradictions = 0;
    let gaps = 0;
    let nearDupes = 0;
    let policyReversals = 0;

    const graphs: CanonFleetScorecardSummary['Graphs'][number][] = [];
    for (const row of latestByGraph.values()) {
        if (row.OverallHealth === 'Green') green += 1;
        else if (row.OverallHealth === 'Yellow') yellow += 1;
        else if (row.OverallHealth === 'Red') red += 1;

        stale += row.StaleApprovalCount ?? 0;
        unused += row.UnusedMemberCount ?? 0;
        rejected += row.RejectedProposalCount ?? 0;
        contradictions += row.OpenContradictionCount ?? 0;
        gaps += row.GapAlertCount ?? 0;
        nearDupes += row.NearDuplicateGroupCount ?? 0;
        policyReversals += row.PolicyReversalCount ?? 0;

        graphs.push({
            GraphID: row.GraphID,
            LatestScorecardRunID: row.ID,
            CompletedAt: row.CompletedAt,
            OverallHealth: row.OverallHealth,
            StaleApprovalCount: row.StaleApprovalCount ?? 0,
            UnusedMemberCount: row.UnusedMemberCount ?? 0,
            OpenContradictionCount: row.OpenContradictionCount ?? 0,
            GapAlertCount: row.GapAlertCount ?? 0,
            NearDuplicateGroupCount: row.NearDuplicateGroupCount ?? 0,
            PolicyReversalCount: row.PolicyReversalCount ?? 0,
        });
    }

    return {
        GraphCount: graphs.length,
        HealthCounts: { Green: green, Yellow: yellow, Red: red },
        Totals: {
            StaleApprovalCount: stale,
            UnusedMemberCount: unused,
            RejectedProposalCount: rejected,
            OpenContradictionCount: contradictions,
            GapAlertCount: gaps,
            NearDuplicateGroupCount: nearDupes,
            PolicyReversalCount: policyReversals,
        },
        Graphs: graphs,
    };
}

/**
 * Evaluates Canon operational workflow health (Slice 7.1): scheduled jobs, failed recent job runs,
 * failed AI review proposals, overdue provisional items, and graph permission sanity.
 */
export async function RunCanonWorkflowHealthCheck(
    options: { readonly GraphID?: string | null; readonly WindowDays?: number },
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonWorkflowHealthReport> {
    const windowDays =
        typeof options.WindowDays === 'number' && options.WindowDays >= 1 ? Math.floor(options.WindowDays) : 7;
    const cutoffIso = formatCutoffIso(windowDays);
    const rv = RunView.FromMetadataProvider(provider);
    const checks: CanonWorkflowHealthCheckItem[] = [];

    if (options.GraphID) {
        await GraphEngine.Instance.Config(false, contextUser, provider);
        const graph = await GraphEngine.Instance.GetGraphForUser(options.GraphID, contextUser, undefined, provider, 'Read');
        if (!graph) {
            throw new Error(`Graph '${options.GraphID}' does not exist or you do not have Read permission on it.`);
        }
    }

    const config = await ResolveCanonContextConfig(contextUser, provider);
    checks.push({
        CheckName: 'Canon Configuration',
        Status: 'Pass',
        Message: `Resolved Knowledge Hub Canon config (ContextResolver=${config.Enabled}, RetrospectiveProposals=${config.RetrospectiveProposalsEnabled}, IncludeSynonymsInPrompt=${config.IncludeSynonymsInPrompt}).`,
    });

    if (provider.EntityByName(SCHEDULED_JOBS_ENTITY)) {
        const jobsRes = await rv.RunView<{ ID: string; Name: string; Status: string }>(
            {
                EntityName: SCHEDULED_JOBS_ENTITY,
                ExtraFilter: `[Name] LIKE 'Canon%'`,
                Fields: ['ID', 'Name', 'Status'],
                ResultType: 'simple',
            },
            contextUser,
        );
        const jobs = jobsRes.Success && Array.isArray(jobsRes.Results) ? jobsRes.Results : [];
        const activeJobs = jobs.filter((j) => j.Status === 'Active');
        checks.push({
            CheckName: 'Canon Scheduled Jobs',
            Status: jobs.length > 0 ? 'Pass' : 'Warn',
            Count: jobs.length,
            Message: `Found ${jobs.length} Canon scheduled job(s) (${activeJobs.length} Active, ${jobs.length - activeJobs.length} Disabled/Other).`,
        });

        if (jobs.length > 0 && provider.EntityByName(SCHEDULED_JOB_RUNS_ENTITY)) {
            const runsRes = await rv.RunView<{ ID: string; Status: string }>(
                {
                    EntityName: SCHEDULED_JOB_RUNS_ENTITY,
                    ExtraFilter: `[ScheduledJobID] IN (${jobs.map((j) => `'${EscapeSQLString(j.ID)}'`).join(',')}) AND [Status] IN ('Failed', 'Timeout') AND [__mj_CreatedAt] >= '${EscapeSQLString(cutoffIso)}'`,
                    ResultType: 'count_only',
                },
                contextUser,
            );
            if (!runsRes.Success) {
                checks.push(unreadableCheck('Recent Scheduled Job Failures', runsRes.ErrorMessage));
            } else {
                const failedRuns = runsRes.TotalRowCount ?? 0;
                checks.push({
                    CheckName: 'Recent Scheduled Job Failures',
                    Status: failedRuns > 0 ? 'Fail' : 'Pass',
                    Count: failedRuns,
                    Message:
                        failedRuns > 0
                            ? `${failedRuns} Canon scheduled job run(s) failed or timed out in the last ${windowDays} days.`
                            : `0 failed Canon scheduled job runs in the last ${windowDays} days.`,
                });
            }
        }
    }

    if (provider.EntityByName(PROPOSAL_LEDGER_ENTITY)) {
        const graphsEntityId = provider.EntityByName('MJ: Graphs')?.ID;
        const graphScopeClause =
            options.GraphID && graphsEntityId
                ? ` AND [PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND [PrimaryScopeRecordID] = '${EscapeSQLString(options.GraphID)}'`
                : '';

        const failedReviewsRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[AIReviewState] = 'Failed' AND [Status] = 'Awaiting Approval'${graphScopeClause}`,
                ResultType: 'count_only',
            },
            contextUser,
        );
        if (!failedReviewsRes.Success) {
            checks.push(unreadableCheck('Proposal AI Review Queue', failedReviewsRes.ErrorMessage));
        } else {
            const failedReviews = failedReviewsRes.TotalRowCount ?? 0;
            checks.push({
                CheckName: 'Proposal AI Review Queue',
                Status: failedReviews > 0 ? 'Warn' : 'Pass',
                Count: failedReviews,
                Message:
                    failedReviews > 0
                        ? `${failedReviews} open proposal(s) are stuck in AIReviewState='Failed'.`
                        : 'No open proposals stuck in AIReviewState=Failed.',
            });
        }

        const nowIso = new Date().toISOString();
        const expiredProvRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[PromotionRoute] = 'Provisional' AND [ReviewByDate] < '${EscapeSQLString(nowIso)}' AND [Status] = 'Applied'${graphScopeClause}`,
                ResultType: 'count_only',
            },
            contextUser,
        );
        if (!expiredProvRes.Success) {
            checks.push(unreadableCheck('Overdue Provisional Items', expiredProvRes.ErrorMessage));
        } else {
            const expiredProv = expiredProvRes.TotalRowCount ?? 0;
            checks.push({
                CheckName: 'Overdue Provisional Items',
                Status: expiredProv > 0 ? 'Warn' : 'Pass',
                Count: expiredProv,
                Message:
                    expiredProv > 0
                        ? `${expiredProv} Provisional item(s) are past their ReviewByDate.`
                        : 'No overdue Provisional items detected.',
            });
        }
    }

    try {
        const permProvider = GetGraphPermissionProvider();
        const resources = await permProvider.GetUserResources(contextUser, 'Graphs', provider);
        const readableGraphCount = resources.filter((r) => r.Actions.includes('Read')).length;
        checks.push({
            CheckName: 'Readable Graphs',
            Status: 'Pass',
            Count: readableGraphCount,
            Message: `Caller has Read access to ${readableGraphCount} graph(s).`,
        });
    } catch (permErr: unknown) {
        // Do not fall back to the count of every graph: that would tell this caller how many graphs
        // exist, including ones they cannot read.
        const msg = permErr instanceof Error ? permErr.message : String(permErr);
        checks.push(unreadableCheck('Readable Graphs', msg));
    }

    const overallHealth: 'Green' | 'Yellow' | 'Red' = checks.some((c) => c.Status === 'Fail')
        ? 'Red'
        : checks.some((c) => c.Status === 'Warn')
          ? 'Yellow'
          : 'Green';

    const summaryMarkdown = [
        `# Canon Workflow Health (${overallHealth})`,
        ...checks.map((c) => `- **[${c.Status}] ${c.CheckName}:** ${c.Message}`),
    ].join('\n');

    return {
        CheckedAt: new Date().toISOString(),
        GraphID: options.GraphID ?? null,
        OverallHealth: overallHealth,
        Checks: checks,
        SummaryMarkdown: summaryMarkdown,
    };
}
