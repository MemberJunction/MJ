/**
 * @fileoverview Canon D41 Fleet View component (Wave 5 Slice 5.4: D30, D41).
 *
 * Displays a side-by-side matrix of every readable graph's decision classes (`Mode`, `Volume`,
 * `AI Agreement %`, counts-only `Overrule Reasons`, and read-only `>95% / >=50` autonomy suggestion
 * pill). Strictly excludes unreadable graphs via `GraphEngine.Instance.CanUserReadGraph` and never
 * fetches or renders raw proposal text. Only a human with `Approve` on a graph may explicitly
 * switch a decision class's `Mode` (direct user save only — never auto-mutated).
 */

import {
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnInit,
    Output,
    inject,
} from '@angular/core';
import { CompositeKey, IMetadataProvider, RunView, WellKnownUserSource } from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    GraphEngine,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEntity,
    PROPOSAL_LEDGER_ENTITY,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildFleetRowsForReadableGraph,
    FleetDecisionClassMatrixRow,
    FleetGraphGroup,
} from './canon-review-queue.helpers';

const GRAPH_ENTITY_NAME = 'MJ: Graphs';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const MAX_FLEET_PROPOSAL_HISTORY_ROWS = 500; // Bounds Fleet View settled-proposal scan (Finding 793)
const SQL_IN_CHUNK_SIZE = 100; // Bounds SQL IN clause width for request & concept lookups (Finding 793)

type GraphSummaryRow = Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphType' | 'Status'>;
type DecisionClassConfigRow = Pick<
    MJGraphDecisionClassEntity,
    'ID' | 'GraphID' | 'DecisionClass' | 'Mode' | 'LastChangedByUser' | 'LastChangedAt'
>;
type ProposalStatRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'PrimaryScopeRecordID'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'ApprovalRequestID'
    | 'PromotionRoute'
    | 'Status'
    | 'AIReviewerDecision'
    | 'HumanOverruleReason'
    | 'ReviewBrief'
>;

@Component({
    standalone: false,
    selector: 'app-kh-canon-fleet-view',
    templateUrl: './canon-fleet-view.component.html',
    styleUrls: ['./canon-fleet-view.component.css'],
})
export class CanonFleetViewComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() override Provider: IMetadataProvider | null = null;
    @Output() GraphSelected = new EventEmitter<string>();

    public readonly AvailableModes: ReadonlyArray<MJGraphDecisionClassEntity['Mode']> = [
        'Review',
        'Auto With Audit',
        'Auto',
    ];

    public IsLoading = false;
    public SavingRowKey: string | null = null;
    public LoadError: string | null = null;
    public StatusMessage: string | null = null;
    /** True when settled proposal history exceeded `MAX_FLEET_PROPOSAL_HISTORY_ROWS` (Finding 793). */
    public HistoryTruncated = false;
    public GraphGroups: FleetGraphGroup[] = [];
    public AllRows: FleetDecisionClassMatrixRow[] = [];

    async ngOnInit(): Promise<void> {
        await this.LoadFleetView();
    }

    public async LoadFleetView(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.StatusMessage = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const user = provider.CurrentUser;
            const rv = RunView.FromMetadataProvider(provider);

            const graphsRes = await rv.RunView<GraphSummaryRow>(
                {
                    EntityName: GRAPH_ENTITY_NAME,
                    Fields: ['ID', 'Name', 'GraphType', 'Status'],
                    ExtraFilter: `[Status] = 'Active'`,
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (!graphsRes.Success) {
                throw new Error(graphsRes.ErrorMessage || 'Failed to load graphs for Fleet View.');
            }

            const readableGraphs: Array<{ Graph: GraphSummaryRow; CanApprove: boolean }> = [];
            for (const graph of graphsRes.Results ?? []) {
                if (graph.Status !== 'Active') continue;
                const canRead = await GraphEngine.Instance.CanUserReadGraph(user, graph.ID, provider);
                if (!canRead) continue;
                const canApprove = await GraphEngine.Instance.CanUserApproveGraph(user, graph.ID, provider);
                readableGraphs.push({ Graph: graph, CanApprove: canApprove });
            }

            if (readableGraphs.length === 0) {
                this.GraphGroups = [];
                this.AllRows = [];
                return;
            }

            const readableIds = new UUIDSet(readableGraphs.map((g) => g.Graph.ID));
            const graphInClause = readableGraphs.map((g) => `'${EscapeSQLString(g.Graph.ID)}'`).join(', ');
            const graphsEntityId = provider.EntityByName?.(GRAPH_ENTITY_NAME)?.ID ?? null;
            const scopeFilter = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';

            const [classesRes, proposalsRes] = await Promise.all([
                rv.RunView<DecisionClassConfigRow>(
                    {
                        EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                        Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode', 'LastChangedByUser', 'LastChangedAt'],
                        ExtraFilter: `[GraphID] IN (${graphInClause})`,
                        OrderBy: 'DecisionClass ASC',
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    user,
                ),
                rv.RunView<ProposalStatRow>(
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        // D41 / Findings 753 & 793: bounded most-recent window so Fleet View never pulls unbounded ReviewBrief blobs.
                        Fields: [
                            'PrimaryScopeRecordID',
                            'ProposalType',
                            'AppliedGraphConceptID',
                            'ApprovalRequestID',
                            'PromotionRoute',
                            'Status',
                            'AIReviewerDecision',
                            'HumanOverruleReason',
                            'ReviewBrief',
                        ],
                        ExtraFilter:
                            `${scopeFilter}[PrimaryScopeRecordID] IN (${graphInClause}) ` +
                            `AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
                        OrderBy: '__mj_UpdatedAt DESC',
                        MaxRows: MAX_FLEET_PROPOSAL_HISTORY_ROWS + 1,
                        ResultType: 'simple',
                    },
                    user,
                ),
            ]);

            if (!classesRes.Success) {
                throw new Error(classesRes.ErrorMessage || 'Failed loading decision classes.');
            }
            if (!proposalsRes.Success) {
                throw new Error(proposalsRes.ErrorMessage || 'Failed loading settled proposal statistics.');
            }

            const rawSettledProposals = proposalsRes.Results ?? [];
            this.HistoryTruncated =
                rawSettledProposals.length > MAX_FLEET_PROPOSAL_HISTORY_ROWS ||
                (typeof proposalsRes.TotalRowCount === 'number' && proposalsRes.TotalRowCount > MAX_FLEET_PROPOSAL_HISTORY_ROWS);
            const settledProposals = rawSettledProposals.slice(0, MAX_FLEET_PROPOSAL_HISTORY_ROWS);
            const requestIds = Array.from(
                new UUIDSet(settledProposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id))),
            );
            const conceptIds = Array.from(
                new UUIDSet(settledProposals.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id))),
            );
            const humanSettledRequestIds = new UUIDSet();
            const conceptTypeById = new UUIDMap<string>();

            let systemUserId: string | null = null;
            try {
                const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
                systemUserId = sysUser?.ID ?? null;
            } catch {
                systemUserId = null;
            }

            // Findings 787 & 793: chunk IN (...) lookups and fail closed (throw) on any failed read;
            // exclude system-user responses from human-settled counts.
            for (let offset = 0; offset < requestIds.length; offset += SQL_IN_CHUNK_SIZE) {
                const chunk = requestIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
                const reqRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
                    {
                        EntityName: AGENT_REQUESTS_ENTITY,
                        Fields: ['ID', 'ResponseByUserID'],
                        ExtraFilter: `[ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [ResponseByUserID] IS NOT NULL`,
                        MaxRows: chunk.length,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (!reqRes.Success) {
                    throw new Error(reqRes.ErrorMessage || 'Failed loading human settlement flags for Fleet View.');
                }
                for (const r of reqRes.Results ?? []) {
                    if (!r.ID || !r.ResponseByUserID?.trim()) continue;
                    if (systemUserId && UUIDsEqual(r.ResponseByUserID, systemUserId)) continue;
                    humanSettledRequestIds.Add(r.ID);
                }
            }

            for (let offset = 0; offset < conceptIds.length; offset += SQL_IN_CHUNK_SIZE) {
                const chunk = conceptIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
                const conceptRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'ConceptType'>>(
                    {
                        EntityName: GRAPH_CONCEPTS_ENTITY,
                        Fields: ['ID', 'ConceptType'],
                        ExtraFilter: `[ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                        MaxRows: chunk.length,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (!conceptRes.Success) {
                    throw new Error(conceptRes.ErrorMessage || 'Failed loading concept types for Fleet View.');
                }
                for (const c of conceptRes.Results ?? []) {
                    if (c.ID && c.ConceptType) conceptTypeById.Set(c.ID, c.ConceptType);
                }
            }

            const classesByGraph = new UUIDMap<DecisionClassConfigRow[]>();
            for (const dc of classesRes.Results ?? []) {
                if (!readableIds.Has(dc.GraphID)) continue;
                const list = classesByGraph.Get(dc.GraphID) ?? [];
                list.push(dc);
                classesByGraph.Set(dc.GraphID, list);
            }

            const statsByGraph = new UUIDMap<ProposalStatRow[]>();
            for (const p of settledProposals) {
                const gid = p.PrimaryScopeRecordID?.trim() ?? '';
                if (gid.length === 0 || !readableIds.Has(gid)) continue;
                const list = statsByGraph.Get(gid) ?? [];
                list.push(p);
                statsByGraph.Set(gid, list);
            }

            const groups: FleetGraphGroup[] = [];
            const flatRows: FleetDecisionClassMatrixRow[] = [];
            for (const entry of readableGraphs) {
                const rows = BuildFleetRowsForReadableGraph(
                    { ID: entry.Graph.ID, Name: entry.Graph.Name, CanApprove: entry.CanApprove },
                    classesByGraph.Get(entry.Graph.ID) ?? [],
                    statsByGraph.Get(entry.Graph.ID) ?? [],
                    {
                        HumanSettledRequestIds: humanSettledRequestIds,
                        ConceptTypeById: conceptTypeById,
                    },
                );
                groups.push({
                    GraphID: entry.Graph.ID,
                    GraphName: entry.Graph.Name,
                    GraphType: entry.Graph.GraphType ?? 'Custom',
                    IsCanon: (entry.Graph.GraphType ?? '').toLowerCase() === 'canon',
                    CanApprove: entry.CanApprove,
                    TotalDecisions: rows.reduce((sum, r) => sum + r.DecisionCount, 0),
                    Rows: rows,
                });
                flatRows.push(...rows);
            }

            this.GraphGroups = groups;
            this.AllRows = flatRows;
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    /**
     * Explicit human decision-class mode switch (D30/D41/FT#12).
     * Requires per-graph `Approve` permission and executes a direct user save on `MJ: Graph Decision Classes`.
     */
    public async OnModeChanged(
        row: FleetDecisionClassMatrixRow,
        nextMode: MJGraphDecisionClassEntity['Mode'],
    ): Promise<void> {
        if (!row.CanApprove) {
            this.LoadError = `Switching autonomy mode on "${row.GraphName}" requires Approve permission on that graph.`;
            this.cdr.detectChanges();
            return;
        }
        if (row.Mode === nextMode) return;

        const rowKey = `${row.GraphID}:${row.DecisionClass}`;
        this.SavingRowKey = rowKey;
        this.LoadError = null;
        this.StatusMessage = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const user = provider.CurrentUser;
            const entity = await provider.GetEntityObject<MJGraphDecisionClassEntity>(GRAPH_DECISION_CLASSES_ENTITY, user);

            if (row.DecisionClassID) {
                const loaded = await entity.InnerLoad(CompositeKey.FromID(row.DecisionClassID)); // first-pk-ok: MJ: Graph Decision Classes single PK ID
                if (!loaded) {
                    throw new Error(`Could not load decision class record '${row.DecisionClassID}'.`);
                }
            } else {
                entity.NewRecord();
                entity.GraphID = row.GraphID;
                entity.DecisionClass = row.DecisionClass;
            }

            entity.Mode = nextMode;
            const saved = await entity.Save();
            if (!saved) {
                throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to update decision class mode.');
            }

            this.StatusMessage = `Updated "${row.DecisionClass}" on "${row.GraphName}" to ${nextMode}.`;
            await this.LoadFleetView();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.SavingRowKey = null;
            this.cdr.detectChanges();
        }
    }

    public IsSavingRow(row: FleetDecisionClassMatrixRow): boolean {
        return this.SavingRowKey === `${row.GraphID}:${row.DecisionClass}`;
    }

    public FormatAgreementPercent(rate: number | null): string {
        if (rate === null || !Number.isFinite(rate)) return '—';
        return `${Math.round(rate * 1000) / 10}%`;
    }

    public SelectGraph(graphId: string): void {
        this.GraphSelected.emit(graphId);
    }
}

export function LoadCanonFleetViewComponent(): void {
    // Prevents tree-shaking of the component
}
