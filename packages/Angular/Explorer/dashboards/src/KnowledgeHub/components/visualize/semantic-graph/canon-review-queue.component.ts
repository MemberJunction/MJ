/**
 * @fileoverview Canon Stewards' Review Queue component (Wave 5 Slice 5.4: D28, D33, D41, D67).
 *
 * Displays pending Canon proposal review requests ordered by impact (`Critical` -> `High` -> `Medium` -> `Low`),
 * renders each request's structured `ReviewBrief` (strictly honoring D41 `IsRecommendationHidden` blind samples),
 * labels `'Provisional'` items with `[Provisional]` + `ReviewByDate` (D28), surfaces D67 similar-request batches,
 * and settles requests either individually (with `HumanOverruleReason` capture) or as a low-impact batch while
 * persisting EACH `MJ: AI Agent Requests` row singly.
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
import { CompositeKey, IMetadataProvider, RunView } from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    BuildSimilarRequestBatchGroups,
    CanonReviewQueueBatchGroup,
    CanonReviewQueueViewItem,
    IsDecisionOverrulingAI,
    ParseCanonReviewBrief,
    SortReviewQueueByImpact,
} from './canon-review-queue.helpers';

type OpenRequestRow = Pick<
    MJAIAgentRequestEntity,
    'ID' | 'Status' | 'Request' | 'RequestTypeID' | 'Priority' | 'RequestedAt' | 'ResponseSchema'
>;

type LinkedProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'ApprovalRequestID'
    | 'PrimaryScopeRecordID'
    | 'Title'
    | 'Claim'
    | 'Rationale'
    | 'ProposalType'
    | 'ImpactLevel'
    | 'ConfidenceScore'
    | 'PromotionRoute'
    | 'ReviewByDate'
    | 'ReviewBrief'
    | 'AIReviewerDecision'
    | 'AIReviewerRationale'
    | 'AIReviewerConfidence'
    | 'AIReviewerModelID'
    | 'AIReviewState'
    | 'AIReviewAttemptCount'
    | 'AIReviewLastError'
    | 'Status'
>;

export interface CanonReviewSettlementEvent {
    readonly SettledRequestIDs: string[];
    readonly FailedRequestIDs: string[];
    readonly Decision: ProposalSettlementDecision;
}

@Component({
    standalone: false,
    selector: 'app-kh-canon-review-queue',
    templateUrl: './canon-review-queue.component.html',
    styleUrls: ['./canon-review-queue.component.css'],
})
export class CanonReviewQueueComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);
    private _selectedGraphID: string | null = null;
    private isInitialized = false;

    @Input() override Provider: IMetadataProvider | null = null;

    @Input()
    set SelectedGraphID(value: string | null) {
        if (!UUIDsEqual(this._selectedGraphID, value)) {
            this._selectedGraphID = value;
            if (this.isInitialized && this.FilterBySelectedGraph) {
                this.applyFiltersAndGrouping();
            }
        }
    }
    get SelectedGraphID(): string | null {
        return this._selectedGraphID;
    }

    @Input() GraphNameByID: ReadonlyMap<string, string> | null = null;

    @Output() OpenRecordRequested = new EventEmitter<{ EntityName: string; RecordID: string }>();
    @Output() QueueSettled = new EventEmitter<CanonReviewSettlementEvent>();

    public IsLoading = false;
    public IsSettling = false;
    public LoadError: string | null = null;
    public StatusBanner: string | null = null;
    public FilterBySelectedGraph = false;
    public ImpactFilter: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All' = 'All';

    public AllItems: CanonReviewQueueViewItem[] = [];
    public VisibleItems: CanonReviewQueueViewItem[] = [];
    public BatchGroups: CanonReviewQueueBatchGroup[] = [];
    public SelectedItem: CanonReviewQueueViewItem | null = null;
    public HumanOverruleReasonInput = '';
    public ExpandedGroupIDs = new Set<string>();

    async ngOnInit(): Promise<void> {
        this.isInitialized = true;
        await this.LoadQueue();
    }

    public async LoadQueue(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const user = provider.CurrentUser;
            const rv = RunView.FromMetadataProvider(provider);

            const requestTypeFilter =
                `[RequestTypeID] IN ('${EscapeSQLString(LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID)}', '${EscapeSQLString(CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID)}')`;

            const reqRes = await rv.RunView<OpenRequestRow>(
                {
                    EntityName: AGENT_REQUESTS_ENTITY,
                    Fields: ['ID', 'Status', 'Request', 'RequestTypeID', 'Priority', 'RequestedAt', 'ResponseSchema'],
                    ExtraFilter: `[Status] = 'Requested' AND ${requestTypeFilter}`,
                    OrderBy: 'Priority DESC, RequestedAt ASC',
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (!reqRes.Success) {
                throw new Error(reqRes.ErrorMessage || 'Failed to load pending Canon review requests.');
            }

            const openRequests = reqRes.Results ?? [];
            if (openRequests.length === 0) {
                this.AllItems = [];
                this.applyFiltersAndGrouping();
                return;
            }

            const reqIdsInClause = openRequests.map((r) => `'${EscapeSQLString(r.ID)}'`).join(', ');
            const propRes = await rv.RunView<LinkedProposalRow>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: [
                        'ID',
                        'ApprovalRequestID',
                        'PrimaryScopeRecordID',
                        'Title',
                        'Claim',
                        'Rationale',
                        'ProposalType',
                        'ImpactLevel',
                        'ConfidenceScore',
                        'PromotionRoute',
                        'ReviewByDate',
                        'ReviewBrief',
                        'AIReviewerDecision',
                        'AIReviewerRationale',
                        'AIReviewerConfidence',
                        'AIReviewerModelID',
                        'AIReviewState',
                        'AIReviewAttemptCount',
                        'AIReviewLastError',
                        'Status',
                    ],
                    ExtraFilter: `[ApprovalRequestID] IN (${reqIdsInClause})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (!propRes.Success) {
                throw new Error(propRes.ErrorMessage || 'Failed to load linked proposals.');
            }

            const proposalByRequestId = new UUIDMap<LinkedProposalRow>();
            for (const p of propRes.Results ?? []) {
                if (p.ApprovalRequestID) {
                    proposalByRequestId.Set(p.ApprovalRequestID, p);
                }
            }

            const readableGraphCache = new UUIDMap<boolean>();
            const items: CanonReviewQueueViewItem[] = [];

            for (const req of openRequests) {
                const proposal = proposalByRequestId.Get(req.ID);
                if (!proposal) continue;

                const graphId = proposal.PrimaryScopeRecordID?.trim() || null;
                if (graphId) {
                    let canRead = readableGraphCache.Get(graphId);
                    if (canRead === undefined) {
                        canRead = await GraphEngine.Instance.CanUserReadGraph(user, graphId, provider);
                        readableGraphCache.Set(graphId, canRead);
                    }
                    if (!canRead) continue;
                }

                const brief = ParseCanonReviewBrief(proposal.ReviewBrief, {
                    Claim: proposal.Claim,
                    Rationale: proposal.Rationale,
                    AIReviewerDecision: proposal.AIReviewerDecision,
                    AIReviewerRationale: proposal.AIReviewerRationale,
                    AIReviewerConfidence: proposal.AIReviewerConfidence,
                    AIReviewerModelID: proposal.AIReviewerModelID,
                });

                const reviewByDate = proposal.ReviewByDate ? new Date(proposal.ReviewByDate) : null;
                const isProvisional = proposal.PromotionRoute === 'Provisional' || reviewByDate !== null;

                items.push({
                    RequestID: req.ID,
                    ProposalID: proposal.ID,
                    GraphID: graphId,
                    GraphName: this.resolveGraphName(graphId),
                    Title: proposal.Title,
                    Claim: proposal.Claim,
                    ProposalType: proposal.ProposalType,
                    ConceptTypeName: null,
                    ImpactLevel: proposal.ImpactLevel,
                    ConfidenceScore: proposal.ConfidenceScore,
                    PromotionRoute: proposal.PromotionRoute,
                    IsProvisional: isProvisional,
                    ReviewByDate: reviewByDate,
                    RequestedAt: req.RequestedAt instanceof Date ? req.RequestedAt : new Date(req.RequestedAt),
                    AIReviewerDecision: brief.IsRecommendationHidden ? null : proposal.AIReviewerDecision,
                    AIReviewerRationale: brief.IsRecommendationHidden ? null : proposal.AIReviewerRationale,
                    AIReviewerConfidence: brief.IsRecommendationHidden ? null : proposal.AIReviewerConfidence,
                    AIReviewState: proposal.AIReviewState ?? null,
                    AIReviewAttemptCount: proposal.AIReviewAttemptCount ?? 0,
                    AIReviewLastError: proposal.AIReviewLastError ?? null,
                    Brief: brief,
                });
            }

            this.AllItems = SortReviewQueueByImpact(items);
            this.applyFiltersAndGrouping();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    public SetImpactFilter(level: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All'): void {
        this.ImpactFilter = level;
        this.applyFiltersAndGrouping();
    }

    public ToggleSelectedGraphFilter(): void {
        this.FilterBySelectedGraph = !this.FilterBySelectedGraph;
        this.applyFiltersAndGrouping();
    }

    public SelectItem(item: CanonReviewQueueViewItem): void {
        this.SelectedItem = item;
        this.HumanOverruleReasonInput = '';
        this.cdr.detectChanges();
    }

    public ToggleGroupExpanded(groupId: string): void {
        if (this.ExpandedGroupIDs.has(groupId)) {
            this.ExpandedGroupIDs.delete(groupId);
        } else {
            this.ExpandedGroupIDs.add(groupId);
        }
        this.cdr.detectChanges();
    }

    public WillOverruleAI(item: CanonReviewQueueViewItem, decision: ProposalSettlementDecision): boolean {
        return IsDecisionOverrulingAI(item.Brief, decision);
    }

    public OpenEvidenceRecord(entityName: string, recordId: string): void {
        if (entityName && recordId) {
            this.OpenRecordRequested.emit({ EntityName: entityName, RecordID: recordId });
        }
    }

    /** Settles a single review request via `MJ: AI Agent Requests` save, capturing `HumanOverruleReason` when supplied. */
    public async SettleSingleItem(
        item: CanonReviewQueueViewItem,
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        const overrule = this.HumanOverruleReasonInput.trim();
        if (this.WillOverruleAI(item, decision) && overrule.length === 0) {
            this.LoadError = 'Please provide a brief Human Overrule Reason when overruling the AI reviewer recommendation (D41).';
            this.cdr.detectChanges();
            return;
        }
        await this.persistRequestSettlements([item.RequestID], decision, overrule || null);
    }

    /**
     * Clears an entire low-impact similar-request batch in one steward action, persisting EACH
     * `MJ: AI Agent Requests` row singly so every request keeps its own audit trail & ledger row.
     */
    public async BatchSettleGroup(
        group: CanonReviewQueueBatchGroup,
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        if (!group.BatchEligible || group.Items.length === 0) {
            this.LoadError = 'Only low-impact similar request groups are eligible for batch clearance.';
            this.cdr.detectChanges();
            return;
        }
        const overrule = this.HumanOverruleReasonInput.trim();
        const overrulesAnyItem = group.Items.some((item) => this.WillOverruleAI(item, decision));
        if (overrulesAnyItem && overrule.length === 0) {
            this.LoadError =
                'Please provide a brief Human Overrule Reason when batch-settling items that overrule the AI reviewer recommendation (D41 / Finding 596).';
            this.cdr.detectChanges();
            return;
        }
        await this.persistRequestSettlements(
            group.Items.map((i) => i.RequestID),
            decision,
            overrulesAnyItem ? overrule : null,
        );
    }

    private async persistRequestSettlements(
        requestIds: readonly string[],
        decision: ProposalSettlementDecision,
        overruleReason: string | null,
    ): Promise<void> {
        this.IsSettling = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        const provider = this.ProviderToUse;
        const user = provider.CurrentUser;
        const targetStatus: MJAIAgentRequestEntity['Status'] =
            decision === 'Rejected' ? 'Rejected' : decision === 'Provisional' ? 'Responded' : 'Approved';
        const responseDecision =
            decision === 'Rejected' ? 'rejected' : decision === 'Provisional' ? 'provisional' : 'approved';

        const settledIds: string[] = [];
        const failedIds: string[] = [];
        const failedMessages: string[] = [];

        try {
            const seen = new UUIDSet();
            for (const reqId of requestIds) {
                if (seen.Has(reqId)) continue;
                seen.Add(reqId);

                const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, user);
                const loaded = await request.InnerLoad(CompositeKey.FromID(reqId)); // first-pk-ok: MJ: AI Agent Requests single PK ID
                if (!loaded) {
                    failedIds.push(reqId);
                    failedMessages.push(`Could not load request ${reqId}`);
                    continue;
                }

                const payload: Record<string, string> = { decision: responseDecision };
                if (overruleReason && overruleReason.length > 0) {
                    payload['humanOverruleReason'] = overruleReason;
                }

                request.Status = targetStatus;
                request.ResponseByUserID = user.ID;
                request.RespondedAt = new Date();
                request.ResponseSource = 'Dashboard';
                request.Response = overruleReason || `Steward ${decision.toLowerCase()} in Graph Explorer`;
                request.ResponseData = JSON.stringify(payload);

                const saved = await request.Save();
                if (saved) {
                    settledIds.push(request.ID);
                } else {
                    failedIds.push(request.ID);
                    failedMessages.push(request.LatestResult?.CompleteMessage || `Failed saving ${request.ID}`);
                }
            }

            if (settledIds.length > 0) {
                const settledSet = new UUIDSet(settledIds);
                this.AllItems = this.AllItems.filter((item) => !settledSet.Has(item.RequestID));
                this.HumanOverruleReasonInput = '';
                this.applyFiltersAndGrouping();
                this.QueueSettled.emit({
                    SettledRequestIDs: settledIds,
                    FailedRequestIDs: failedIds,
                    Decision: decision,
                });
                this.StatusBanner =
                    settledIds.length === 1
                        ? `Recorded ${decision} for 1 request.`
                        : `Recorded ${decision} for ${settledIds.length} requests (each persisted singly).`;
            }

            if (failedIds.length > 0) {
                this.LoadError = `${failedIds.length} request(s) failed to settle: ${failedMessages.slice(0, 2).join('; ')}`;
            }
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSettling = false;
            this.cdr.detectChanges();
        }
    }

    private applyFiltersAndGrouping(): void {
        let filtered = this.AllItems;
        if (this.FilterBySelectedGraph && this._selectedGraphID) {
            filtered = filtered.filter((i) => UUIDsEqual(i.GraphID, this._selectedGraphID));
        }
        if (this.ImpactFilter !== 'All') {
            filtered = filtered.filter((i) => i.ImpactLevel === this.ImpactFilter);
        }

        this.VisibleItems = SortReviewQueueByImpact(filtered);
        const grouped = BuildSimilarRequestBatchGroups(this.VisibleItems);
        this.BatchGroups = grouped.Groups;

        if (!this.SelectedItem || !this.VisibleItems.some((i) => UUIDsEqual(i.RequestID, this.SelectedItem?.RequestID))) {
            this.SelectedItem = this.VisibleItems[0] ?? null;
        }
        this.cdr.detectChanges();
    }

    private resolveGraphName(graphId: string | null): string {
        if (!graphId) return 'Unscoped';
        if (this.GraphNameByID) {
            const direct = this.GraphNameByID.get(graphId) ?? this.GraphNameByID.get(NormalizeUUID(graphId));
            if (direct) return direct;
        }
        return graphId.slice(0, 8);
    }

    public FormatConfidencePercent(score: number | null | undefined): string {
        if (score === null || score === undefined || !Number.isFinite(score)) return '—';
        return `${Math.round(score * 100)}%`;
    }
}

export function LoadCanonReviewQueueComponent(): void {
    // Prevents tree-shaking of the component
}
