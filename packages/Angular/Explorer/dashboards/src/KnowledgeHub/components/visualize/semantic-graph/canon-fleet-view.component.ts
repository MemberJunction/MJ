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
    MJApplicationEntity,
    MJApplicationSettingEntity,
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
const APPLICATIONS_ENTITY = 'MJ: Applications';
const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const FLEET_HISTORY_CAP_SETTING_KEY = 'canon.fleet.maxProposalHistoryRowsPerGraph';
const DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH = 500; // Default per-graph Fleet View scan cap (Finding 835)
const MIN_FLEET_HISTORY_ROWS_PER_GRAPH = 10; // Lower bound for configurable per-graph history cap so tiny misconfigurations still show recent decisions (Finding 835)
const MAX_FLEET_HISTORY_ROWS_PER_GRAPH = 5000; // Upper bound for configurable per-graph history cap to keep client Fleet View memory bounded (Finding 835)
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
    /** True when any readable graph's settled history hit the per-graph cap (Findings 793 & 835). */
    public HistoryTruncated = false;
    /** Active per-graph settled proposal history cap read from Knowledge Hub settings (Finding 835). */
    public HistoryLimitPerGraph = DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
    /** Names of readable graphs whose settled proposal history was truncated at `HistoryLimitPerGraph` (Finding 835). */
    public TruncatedGraphNames: string[] = [];
    public GraphGroups: FleetGraphGroup[] = [];
    public AllRows: FleetDecisionClassMatrixRow[] = [];

    async ngOnInit(): Promise<void> {
        await this.LoadFleetView();
    }

    public async LoadFleetView(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.StatusMessage = null;
        this.HistoryTruncated = false;
        this.TruncatedGraphNames = [];
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const user = provider.CurrentUser;
            const rv = RunView.FromMetadataProvider(provider);

            const readableGraphs = await this.loadReadableActiveGraphs(rv, user, provider);
            if (readableGraphs.length === 0) {
                this.GraphGroups = [];
                this.AllRows = [];
                return;
            }

            this.HistoryLimitPerGraph = await this.readFleetHistoryCapPerGraph(rv, user, provider);
            const { ClassesByGraph, StatsByGraph, TruncatedGraphIds, AllSettledProposals } =
                await this.loadPerGraphClassesAndHistory(rv, user, provider, readableGraphs, this.HistoryLimitPerGraph);

            this.TruncatedGraphNames = readableGraphs
                .filter((g) => TruncatedGraphIds.Has(g.Graph.ID))
                .map((g) => g.Graph.Name);
            this.HistoryTruncated = this.TruncatedGraphNames.length > 0;

            const { HumanSettledRequestIds, ConceptTypeById } = await this.loadHumanSettledAndConceptLookups(
                rv,
                user,
                provider,
                AllSettledProposals,
            );

            const groups: FleetGraphGroup[] = [];
            const flatRows: FleetDecisionClassMatrixRow[] = [];
            for (const entry of readableGraphs) {
                const rows = BuildFleetRowsForReadableGraph(
                    { ID: entry.Graph.ID, Name: entry.Graph.Name, CanApprove: entry.CanApprove },
                    ClassesByGraph.Get(entry.Graph.ID) ?? [],
                    StatsByGraph.Get(entry.Graph.ID) ?? [],
                    {
                        HumanSettledRequestIds,
                        ConceptTypeById,
                    },
                );
                groups.push({
                    GraphID: entry.Graph.ID,
                    GraphName: entry.Graph.Name,
                    GraphType: entry.Graph.GraphType ?? 'Custom',
                    IsCanon: (entry.Graph.GraphType ?? '').toLowerCase() === 'canon',
                    CanApprove: entry.CanApprove,
                    HistoryTruncated: TruncatedGraphIds.Has(entry.Graph.ID),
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

    private async loadReadableActiveGraphs(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
        provider: IMetadataProvider,
    ): Promise<Array<{ Graph: GraphSummaryRow; CanApprove: boolean }>> {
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
        return readableGraphs;
    }

    private async readFleetHistoryCapPerGraph(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
        provider: IMetadataProvider,
    ): Promise<number> {
        if (!provider.EntityByName?.(APPLICATIONS_ENTITY) || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)) {
            return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
        }
        const appRes = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
            {
                EntityName: APPLICATIONS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[Name] = '${EscapeSQLString(KNOWLEDGE_HUB_APP_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!appRes.Success) {
            console.warn(
                `CanonFleetViewComponent: failed resolving '${KNOWLEDGE_HUB_APP_NAME}' application for '${FLEET_HISTORY_CAP_SETTING_KEY}': ${appRes.ErrorMessage ?? 'unknown error'}; using default ${DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH}.`,
            );
            return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
        }
        const appId = appRes.Results?.[0]?.ID?.trim() || null;
        if (!appId) {
            return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
        }
        const settingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Value'],
                ExtraFilter: `[ApplicationID] = '${EscapeSQLString(appId)}' AND [Name] = '${EscapeSQLString(FLEET_HISTORY_CAP_SETTING_KEY)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!settingRes.Success) {
            console.warn(
                `CanonFleetViewComponent: failed reading '${FLEET_HISTORY_CAP_SETTING_KEY}': ${settingRes.ErrorMessage ?? 'unknown error'}; using default ${DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH}.`,
            );
            return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
        }
        const rawValue = settingRes.Results?.[0]?.Value;
        if (rawValue === undefined || rawValue === null || String(rawValue).trim().length === 0) {
            return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
        }
        const parsed = Number(rawValue);
        if (Number.isFinite(parsed) && parsed >= MIN_FLEET_HISTORY_ROWS_PER_GRAPH && parsed <= MAX_FLEET_HISTORY_ROWS_PER_GRAPH) {
            return Math.floor(parsed);
        }
        console.warn(
            `CanonFleetViewComponent: setting '${FLEET_HISTORY_CAP_SETTING_KEY}' value '${String(rawValue)}' is outside [${MIN_FLEET_HISTORY_ROWS_PER_GRAPH}, ${MAX_FLEET_HISTORY_ROWS_PER_GRAPH}]; using default ${DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH}.`,
        );
        return DEFAULT_MAX_FLEET_PROPOSAL_HISTORY_ROWS_PER_GRAPH;
    }

    private async loadPerGraphClassesAndHistory(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
        provider: IMetadataProvider,
        readableGraphs: ReadonlyArray<{ Graph: GraphSummaryRow; CanApprove: boolean }>,
        perGraphCap: number,
    ): Promise<{
        readonly ClassesByGraph: UUIDMap<DecisionClassConfigRow[]>;
        readonly StatsByGraph: UUIDMap<ProposalStatRow[]>;
        readonly TruncatedGraphIds: UUIDSet;
        readonly AllSettledProposals: ProposalStatRow[];
    }> {
        const readableIds = new UUIDSet(readableGraphs.map((g) => g.Graph.ID));
        const graphInClause = readableGraphs.map((g) => `'${EscapeSQLString(g.Graph.ID)}'`).join(', ');
        const graphsEntityId = provider.EntityByName?.(GRAPH_ENTITY_NAME)?.ID ?? null;
        const scopeFilter = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';

        const classesPromise = rv.RunView<DecisionClassConfigRow>(
            {
                EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                Fields: ['ID', 'GraphID', 'DecisionClass', 'Mode', 'LastChangedByUser', 'LastChangedAt'],
                ExtraFilter: `[GraphID] IN (${graphInClause})`,
                OrderBy: 'DecisionClass ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            user,
        );
        // Finding 835: bound settled proposal history PER GRAPH so busy graphs never push quiet ones out.
        const perGraphQueries = readableGraphs.map((g) => ({
            EntityName: PROPOSAL_LEDGER_ENTITY,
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
                `${scopeFilter}[PrimaryScopeRecordID] = '${EscapeSQLString(g.Graph.ID)}' ` +
                `AND [Status] IN ('Approved', 'Applied', 'Rejected')`,
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: perGraphCap + 1,
            ResultType: 'simple' as const,
        }));
        const [classesRes, perGraphResults] = await Promise.all([
            classesPromise,
            rv.RunViews<ProposalStatRow>(perGraphQueries, user),
        ]);
        if (!classesRes.Success) {
            throw new Error(classesRes.ErrorMessage || 'Failed loading decision classes.');
        }

        const ClassesByGraph = new UUIDMap<DecisionClassConfigRow[]>();
        for (const dc of classesRes.Results ?? []) {
            if (!readableIds.Has(dc.GraphID)) continue;
            const list = ClassesByGraph.Get(dc.GraphID) ?? [];
            list.push(dc);
            ClassesByGraph.Set(dc.GraphID, list);
        }

        const StatsByGraph = new UUIDMap<ProposalStatRow[]>();
        const TruncatedGraphIds = new UUIDSet();
        const AllSettledProposals: ProposalStatRow[] = [];
        for (let i = 0; i < readableGraphs.length; i++) {
            const gId = readableGraphs[i].Graph.ID;
            const pRes = perGraphResults[i];
            if (!pRes?.Success) {
                throw new Error(pRes?.ErrorMessage || `Failed loading settled proposal statistics for graph '${readableGraphs[i].Graph.Name}'.`);
            }
            const raw = pRes.Results ?? [];
            if (raw.length > perGraphCap || (typeof pRes.TotalRowCount === 'number' && pRes.TotalRowCount > perGraphCap)) {
                TruncatedGraphIds.Add(gId);
            }
            const bounded = raw.slice(0, perGraphCap);
            StatsByGraph.Set(gId, bounded);
            AllSettledProposals.push(...bounded);
        }
        return { ClassesByGraph, StatsByGraph, TruncatedGraphIds, AllSettledProposals };
    }

    private async loadHumanSettledAndConceptLookups(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
        provider: IMetadataProvider,
        settledProposals: readonly ProposalStatRow[],
    ): Promise<{ readonly HumanSettledRequestIds: UUIDSet; readonly ConceptTypeById: UUIDMap<string> }> {
        const requestIds = Array.from(
            new UUIDSet(settledProposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id))),
        );
        const conceptIds = Array.from(
            new UUIDSet(settledProposals.map((p) => p.AppliedGraphConceptID).filter((id): id is string => Boolean(id))),
        );
        const HumanSettledRequestIds = new UUIDSet();
        const ConceptTypeById = new UUIDMap<string>();

        if (requestIds.length > 0) {
            // Finding 839: fail closed if the MJ system user cannot be resolved (never miscount system settlements as human).
            const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            if (!sysUser?.ID) {
                throw new Error('Failed resolving system user identity; cannot distinguish human vs system settlements in Fleet View.');
            }
            const systemUserId = sysUser.ID;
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
                    if (UUIDsEqual(r.ResponseByUserID, systemUserId)) continue;
                    HumanSettledRequestIds.Add(r.ID);
                }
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
                if (c.ID && c.ConceptType) ConceptTypeById.Set(c.ID, c.ConceptType);
            }
        }
        return { HumanSettledRequestIds, ConceptTypeById };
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
