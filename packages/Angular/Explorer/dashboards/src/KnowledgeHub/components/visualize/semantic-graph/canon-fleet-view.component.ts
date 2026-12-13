/**
 * @fileoverview Canon D41 Fleet View component (Wave 5 Slice 5.4: D30, D41).
 *
 * Thin client component that loads the server-authoritative counts-only D41 Fleet View via
 * `GraphQLCanonStewardClient.GetCanonFleetView()` (`BuildCanonFleetView` on the server,
 * Findings 600, 601, 618). Only a human with `Approve` on a graph may explicitly switch a
 * decision class's `Mode` (direct user save on `MJ: Graph Decision Classes` — Frozen Test #12).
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
import { CompositeKey, IMetadataProvider } from '@memberjunction/core';
import {
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonFleetViewClientResult,
    type CanonFleetViewPayloadWire,
} from '@memberjunction/graphql-dataprovider';
import { MJGraphDecisionClassEntity } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    FleetDecisionClassMatrixRow,
    FleetGraphGroup,
} from './canon-review-queue.helpers';

const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const DEFAULT_HISTORY_LIMIT_PER_GRAPH = 500; // Initial display default matching server canon.fleet.maxProposalHistoryRowsPerGraph before payload loads

@Component({
    standalone: false,
    selector: 'app-kh-canon-fleet-view',
    templateUrl: './canon-fleet-view.component.html',
    styleUrls: ['./canon-fleet-view.component.css'],
})
export class CanonFleetViewComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() override Provider: IMetadataProvider | null = null;
    /** Optional override handler for loading the server Fleet View payload in unit tests (Finding 600). */
    @Input() LoadFleetViewHandler: (() => Promise<CanonFleetViewClientResult>) | null = null;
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
    /** True when any readable graph's settled history hit the server per-graph cap. */
    public HistoryTruncated = false;
    /** Active per-graph settled proposal history cap reported by the server. */
    public HistoryLimitPerGraph = DEFAULT_HISTORY_LIMIT_PER_GRAPH;
    /** Names of readable graphs whose settled proposal history was truncated on the server. */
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
            const response = await this.fetchServerFleetView();
            if (!response.Success || !response.FleetView) {
                throw new Error(response.ErrorMessage || 'Failed to load Canon Fleet View from server.');
            }
            this.applyFleetViewPayload(response.FleetView);
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    private async fetchServerFleetView(): Promise<CanonFleetViewClientResult> {
        if (this.LoadFleetViewHandler) {
            return this.LoadFleetViewHandler();
        }
        const provider = this.ProviderToUse;
        if (!provider || typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL !== 'function') {
            return {
                Success: false,
                ErrorMessage: 'GraphQL provider is required to load the server-authoritative Canon Fleet View.',
                FleetView: null,
            };
        }
        const client = new GraphQLCanonStewardClient(provider as GraphQLDataProvider);
        return client.GetCanonFleetView();
    }

    private applyFleetViewPayload(payload: CanonFleetViewPayloadWire): void {
        this.HistoryLimitPerGraph = payload.HistoryLimitPerGraph ?? DEFAULT_HISTORY_LIMIT_PER_GRAPH;
        this.HistoryTruncated = payload.HistoryTruncated === true;
        this.TruncatedGraphNames = [...(payload.TruncatedGraphNames ?? [])];

        const groups: FleetGraphGroup[] = [];
        const flatRows: FleetDecisionClassMatrixRow[] = [];

        for (const graph of payload.Graphs ?? []) {
            const rows: FleetDecisionClassMatrixRow[] = (graph.Classes ?? []).map((cls) => ({
                GraphID: cls.GraphID,
                GraphName: cls.GraphName,
                DecisionClassID: cls.DecisionClassID,
                DecisionClass: cls.DecisionClass,
                Mode: cls.Mode,
                LastChangedByUser: cls.LastChangedByUser,
                LastChangedAt: cls.LastChangedAt ? new Date(cls.LastChangedAt) : null,
                DecisionCount: cls.DecisionCount,
                BlindDecisionCount: cls.BlindDecisionCount,
                AgreedWithAICount: cls.AgreedWithAICount,
                OverruledAICount: cls.OverruledAICount,
                AgreementRate: cls.AgreementRate,
                OverallAgreedWithAICount: cls.OverallAgreedWithAICount,
                OverallOverruledAICount: cls.OverallOverruledAICount,
                OverallAgreementRate: cls.OverallAgreementRate,
                OverruleReasonCounts: cls.OverruleReasonCounts ?? [],
                AutonomySuggestion: cls.AutonomySuggestion,
                AutonomySuggestionNote: cls.AutonomySuggestionNote,
                CanApprove: graph.CanApprove,
            }));
            groups.push({
                GraphID: graph.GraphID,
                GraphName: graph.GraphName,
                GraphType: graph.GraphType,
                IsCanon: graph.IsCanon,
                CanApprove: graph.CanApprove,
                HistoryTruncated: graph.HistoryTruncated,
                TotalDecisions: graph.TotalDecisions,
                Rows: rows,
            });
            flatRows.push(...rows);
        }

        this.GraphGroups = groups;
        this.AllRows = flatRows;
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
