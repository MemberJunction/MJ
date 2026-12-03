/**
 * @fileoverview Canon Stewards' Review Queue component (Wave 5 Slice 5.4: D28, D33, D41, D67).
 *
 * Displays pending Canon proposal review requests ordered by impact (`Critical` -> `High` -> `Medium` -> `Low`),
 * renders each request's structured `ReviewBrief` (strictly honoring D41 `IsRecommendationHidden` blind samples),
 * labels `'Provisional'` items with `[Provisional]` + `ReviewByDate` (D28), fetches server-authoritative D67
 * similar-request clusters via `GraphQLCanonStewardClient`, and settles batches through the server's
 * direct-client-boundary single-row settlement mutation (Findings 598, 601, 617, 618).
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
import { ActionParam } from '@memberjunction/actions-base';
import {
    GraphQLActionClient,
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonBatchSettleClientResult,
    type CanonReviewQueueGroupsClientResult,
} from '@memberjunction/graphql-dataprovider';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CanonReviewQueueBatchGroup,
    CanonReviewQueueViewItem,
    FormatAIReviewStatusLabel,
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
                void this.applyFiltersAndGrouping();
            }
        }
    }
    get SelectedGraphID(): string | null {
        return this._selectedGraphID;
    }

    @Input() GraphNameByID: ReadonlyMap<string, string> | null = null;
    /** Optional override handler for triggering `Review Canon Proposals` reset in unit tests / custom hosts (Finding 782). */
    @Input() ResetAIReviewHandler:
        | ((proposalId: string, graphName: string) => Promise<{ Success: boolean; Message?: string }>)
        | null = null;
    /** Optional override handler for server D67 grouping in unit tests / custom hosts (Finding 598). */
    @Input() ReviewQueueGroupsHandler:
        | ((input: { GraphID?: string | null; ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All' }) => Promise<CanonReviewQueueGroupsClientResult>)
        | null = null;
    /** Optional override handler for server single-row batch settlement in unit tests / custom hosts (Finding 601). */
    @Input() BatchSettleHandler:
        | ((input: { RequestIDs: readonly string[]; Decision: ProposalSettlementDecision; HumanOverruleReason?: string | null }) => Promise<CanonBatchSettleClientResult>)
        | null = null;

    @Output() OpenRecordRequested = new EventEmitter<{ EntityName: string; RecordID: string }>();
    @Output() QueueSettled = new EventEmitter<CanonReviewSettlementEvent>();
    @Output() ResetAIReviewRequested = new EventEmitter<{ ProposalID: string; GraphName: string }>();

    public IsLoading = false;
    public IsSettling = false;
    public IsResettingAIReview = false;
    public LoadError: string | null = null;
    public StatusBanner: string | null = null;
    public FilterBySelectedGraph = false;
    public ImpactFilter: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All' = 'All';

    public AllItems: CanonReviewQueueViewItem[] = [];
    public VisibleItems: CanonReviewQueueViewItem[] = [];
    public BatchGroups: CanonReviewQueueBatchGroup[] = [];
    public SelectedItem: CanonReviewQueueViewItem | null = null;
    public HumanOverruleReasonInput = '';
    /** Written reason required when extending a D28 `Ratify Provisional Item` window (Finding 785). */
    public ExtensionReasonInput = '';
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
            const openRequests = await this.loadOpenCanonRequests(rv, user);
            if (openRequests.length === 0) {
                this.AllItems = [];
                await this.applyFiltersAndGrouping();
                return;
            }
            const proposalByRequestId = await this.loadLinkedProposals(rv, user, openRequests);
            const items = await this.buildReadableQueueItems(openRequests, proposalByRequestId, user, provider);
            this.AllItems = SortReviewQueueByImpact(items);
            await this.applyFiltersAndGrouping();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    private async loadOpenCanonRequests(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
    ): Promise<OpenRequestRow[]> {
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
        return reqRes.Results ?? [];
    }

    private async loadLinkedProposals(
        rv: RunView,
        user: IMetadataProvider['CurrentUser'],
        openRequests: readonly OpenRequestRow[],
    ): Promise<UUIDMap<LinkedProposalRow>> {
        const reqIdsInClause = openRequests.map((r) => `'${EscapeSQLString(r.ID)}'`).join(', ');
        const propRes = await rv.RunView<LinkedProposalRow>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: [
                    'ID', 'ApprovalRequestID', 'PrimaryScopeRecordID', 'Title', 'Claim', 'Rationale',
                    'ProposalType', 'ImpactLevel', 'ConfidenceScore', 'PromotionRoute', 'ReviewByDate',
                    'ReviewBrief', 'AIReviewerDecision', 'AIReviewerRationale', 'AIReviewerConfidence',
                    'AIReviewerModelID', 'AIReviewState', 'AIReviewAttemptCount', 'AIReviewLastError', 'Status',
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
        const map = new UUIDMap<LinkedProposalRow>();
        for (const p of propRes.Results ?? []) {
            if (p.ApprovalRequestID) map.Set(p.ApprovalRequestID, p);
        }
        return map;
    }

    private async buildReadableQueueItems(
        openRequests: readonly OpenRequestRow[],
        proposalByRequestId: UUIDMap<LinkedProposalRow>,
        user: IMetadataProvider['CurrentUser'],
        provider: IMetadataProvider,
    ): Promise<CanonReviewQueueViewItem[]> {
        const readableCache = new UUIDMap<boolean>();
        const approvableCache = new UUIDMap<boolean>();
        const items: CanonReviewQueueViewItem[] = [];

        for (const req of openRequests) {
            const proposal = proposalByRequestId.Get(req.ID);
            if (!proposal) continue;

            const graphId = proposal.PrimaryScopeRecordID?.trim() || null;
            let canApprove = (user?.Type ?? '').toLowerCase() === 'owner';
            if (graphId) {
                let canRead = readableCache.Get(graphId);
                if (canRead === undefined) {
                    canRead = await GraphEngine.Instance.CanUserReadGraph(user, graphId, provider);
                    readableCache.Set(graphId, canRead);
                }
                if (!canRead) continue;
                let cachedApprove = approvableCache.Get(graphId);
                if (cachedApprove === undefined) {
                    cachedApprove = await GraphEngine.Instance.CanUserApproveGraph(user, graphId, provider);
                    approvableCache.Set(graphId, cachedApprove);
                }
                canApprove = cachedApprove;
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
                IsProvisional: proposal.PromotionRoute === 'Provisional' || reviewByDate !== null,
                ReviewByDate: reviewByDate,
                RequestedAt: req.RequestedAt instanceof Date ? req.RequestedAt : new Date(req.RequestedAt),
                AIReviewerDecision: brief.IsRecommendationHidden ? null : proposal.AIReviewerDecision,
                AIReviewerRationale: brief.IsRecommendationHidden ? null : proposal.AIReviewerRationale,
                AIReviewerConfidence: brief.IsRecommendationHidden ? null : proposal.AIReviewerConfidence,
                AIReviewState: proposal.AIReviewState ?? null,
                AIReviewAttemptCount: proposal.AIReviewAttemptCount ?? 0,
                AIReviewLastError: proposal.AIReviewLastError ?? null,
                CanApprove: canApprove,
                Brief: brief,
            });
        }
        return items;
    }

    public SetImpactFilter(level: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All'): void {
        this.ImpactFilter = level;
        void this.applyFiltersAndGrouping();
    }

    public ToggleSelectedGraphFilter(): void {
        this.FilterBySelectedGraph = !this.FilterBySelectedGraph;
        void this.applyFiltersAndGrouping();
    }

    public SelectItem(item: CanonReviewQueueViewItem): void {
        this.SelectedItem = item;
        this.HumanOverruleReasonInput = '';
        this.ExtensionReasonInput = '';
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

    public FormatAIReviewStatus(item: CanonReviewQueueViewItem): string | null {
        return FormatAIReviewStatusLabel(item.AIReviewState, item.AIReviewAttemptCount);
    }

    public IsRatificationProposal(item: CanonReviewQueueViewItem): boolean {
        return item.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
    }

    /**
     * Resets a `'Failed'` AI review state back to `'Pending'` via the `Review Canon Proposals`
     * action (`ResetProposalID`, `RunAIReview: false`, `RunProvisionalExpiry: false`, Finding 782).
     */
    public async ResetFailedAIReview(item: CanonReviewQueueViewItem): Promise<void> {
        if (this.IsResettingAIReview || item.AIReviewState !== 'Failed' || item.CanApprove === false) {
            return;
        }
        this.IsResettingAIReview = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const result = this.ResetAIReviewHandler
                ? await this.ResetAIReviewHandler(item.ProposalID, item.GraphName)
                : await this.runResetAIReviewAction(item);

            if (!result.Success) {
                this.LoadError = result.Message || 'Failed to reset AI review state.';
                return;
            }
            this.ResetAIReviewRequested.emit({ ProposalID: item.ProposalID, GraphName: item.GraphName });
            this.StatusBanner = `Reset AI review state for "${item.Title}" to Pending.`;
            await this.LoadQueue();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsResettingAIReview = false;
            this.cdr.detectChanges();
        }
    }

    private async runResetAIReviewAction(item: CanonReviewQueueViewItem): Promise<{ Success: boolean; Message?: string }> {
        const provider = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(provider);
        const actionRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Actions',
                Fields: ['ID'],
                ExtraFilter: `[Name] = 'Review Canon Proposals'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            provider.CurrentUser,
        );
        const actionId = actionRes.Success ? actionRes.Results?.[0]?.ID : undefined;
        if (!actionId) {
            throw new Error(`Action 'Review Canon Proposals' could not be resolved to reset AI review.`);
        }
        const params: ActionParam[] = [
            { Name: 'ResetProposalID', Value: item.ProposalID, Type: 'Input' },
            { Name: 'RunAIReview', Value: 'false', Type: 'Input' },
            { Name: 'RunProvisionalExpiry', Value: 'false', Type: 'Input' },
        ];
        if (item.GraphName && item.GraphName !== 'Unscoped') {
            params.push({ Name: 'GraphName', Value: item.GraphName, Type: 'Input' });
        }
        const actionClient = new GraphQLActionClient(provider as GraphQLDataProvider);
        const actionResult = await actionClient.RunAction(actionId, params);
        return { Success: actionResult.Success, Message: actionResult.Message };
    }

    public WillOverruleAI(item: CanonReviewQueueViewItem, decision: ProposalSettlementDecision): boolean {
        return IsDecisionOverrulingAI(item.Brief, decision);
    }

    public OpenEvidenceRecord(entityName: string, recordId: string): void {
        if (entityName && recordId) {
            this.OpenRecordRequested.emit({ EntityName: entityName, RecordID: recordId });
        }
    }

    /** Settles a single review request via direct `MJ: AI Agent Requests` save (Findings 596 & 785). */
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
        const extensionReason = this.ExtensionReasonInput.trim();
        if (this.IsRatificationProposal(item) && decision === 'Provisional' && extensionReason.length === 0) {
            this.LoadError = 'Please provide a written Extension Reason when extending a Provisional ratification window (D28).';
            this.cdr.detectChanges();
            return;
        }
        await this.persistSingleRequestSettlement(
            item.RequestID,
            decision,
            overrule || null,
            this.IsRatificationProposal(item) && decision === 'Provisional' ? extensionReason : null,
        );
    }

    /**
     * Clears an entire low-impact similar-request batch in one steward action via the server's
     * `CanonBatchSettleReviewRequests` mutation (which runs inside `RunInClientCrudBoundary` and
     * persists EACH `MJ: AI Agent Requests` row singly, Finding 601).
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

        this.IsSettling = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const reqIds = group.Items.map((i) => i.RequestID);
            const result = await this.invokeServerBatchSettle(reqIds, decision, overrulesAnyItem ? overrule : null);
            const settledIds = result.Results.filter((r) => r.Succeeded).map((r) => r.RequestID);
            const failedItems = result.Results.filter((r) => !r.Succeeded);
            const failedIds = failedItems.map((r) => r.RequestID);
            const failedMessages = failedItems.map((r) => r.ErrorMessage || `Failed settling ${r.RequestID}`);
            if (failedMessages.length === 0 && !result.Success && result.ErrorMessage) {
                failedMessages.push(result.ErrorMessage);
            }
            await this.finalizeSettlementUI(settledIds, failedIds, failedMessages, decision);
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSettling = false;
            this.cdr.detectChanges();
        }
    }

    private async invokeServerBatchSettle(
        requestIds: readonly string[],
        decision: ProposalSettlementDecision,
        overruleReason: string | null,
    ): Promise<CanonBatchSettleClientResult> {
        if (this.BatchSettleHandler) {
            return this.BatchSettleHandler({
                RequestIDs: requestIds,
                Decision: decision,
                HumanOverruleReason: overruleReason,
            });
        }
        const provider = this.ProviderToUse;
        if (this.canUseGraphQLStewardClient(provider)) {
            const client = new GraphQLCanonStewardClient(provider);
            return client.BatchSettleReviewRequests({
                RequestIDs: requestIds,
                Decision: decision,
                HumanOverruleReason: overruleReason,
            });
        }
        // Fallback for non-GraphQL test providers: persist each request singly via provider entity saves.
        return this.persistRequestsDirectly(requestIds, decision, overruleReason, null);
    }

    private async persistSingleRequestSettlement(
        requestId: string,
        decision: ProposalSettlementDecision,
        overruleReason: string | null,
        extensionReason: string | null,
    ): Promise<void> {
        this.IsSettling = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const result = await this.persistRequestsDirectly([requestId], decision, overruleReason, extensionReason);
            const settledIds = result.Results.filter((r) => r.Succeeded).map((r) => r.RequestID);
            const failedItems = result.Results.filter((r) => !r.Succeeded);
            await this.finalizeSettlementUI(
                settledIds,
                failedItems.map((r) => r.RequestID),
                failedItems.map((r) => r.ErrorMessage || `Failed settling ${r.RequestID}`),
                decision,
            );
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSettling = false;
            this.cdr.detectChanges();
        }
    }

    private async persistRequestsDirectly(
        requestIds: readonly string[],
        decision: ProposalSettlementDecision,
        overruleReason: string | null,
        extensionReason: string | null,
    ): Promise<CanonBatchSettleClientResult> {
        const provider = this.ProviderToUse;
        const user = provider.CurrentUser;
        const targetStatus: MJAIAgentRequestEntity['Status'] =
            decision === 'Rejected' ? 'Rejected' : decision === 'Provisional' ? 'Responded' : 'Approved';
        const responseDecision =
            decision === 'Rejected' ? 'rejected' : decision === 'Provisional' ? 'provisional' : 'approved';

        const results: Array<{ RequestID: string; Succeeded: boolean; ErrorMessage: string | null; RecordedStatus: MJAIAgentRequestEntity['Status'] | null }> = [];
        const seen = new UUIDSet();
        for (const reqId of requestIds) {
            if (seen.Has(reqId)) continue;
            seen.Add(reqId);
            const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, user);
            const loaded = await request.InnerLoad(CompositeKey.FromID(reqId)); // first-pk-ok: MJ: AI Agent Requests single PK ID
            if (!loaded) {
                results.push({ RequestID: reqId, Succeeded: false, ErrorMessage: `Could not load request ${reqId}`, RecordedStatus: null });
                continue;
            }
            const payload: Record<string, string> = { decision: responseDecision };
            if (overruleReason && overruleReason.length > 0) payload['humanOverruleReason'] = overruleReason;
            if (extensionReason && extensionReason.length > 0) payload['extensionReason'] = extensionReason;

            request.Status = targetStatus;
            request.ResponseByUserID = user.ID;
            request.RespondedAt = new Date();
            request.ResponseSource = 'Dashboard';
            request.Response = overruleReason || extensionReason || `Steward ${decision.toLowerCase()} in Graph Explorer`;
            request.ResponseData = JSON.stringify(payload);

            const saved = await request.Save();
            results.push({
                RequestID: request.ID,
                Succeeded: saved,
                ErrorMessage: saved ? null : (request.LatestResult?.CompleteMessage || `Failed saving ${request.ID}`),
                RecordedStatus: saved ? request.Status : null,
            });
        }
        const succeeded = results.filter((r) => r.Succeeded).length;
        return {
            Success: succeeded === results.length,
            TotalRequested: results.length,
            SucceededCount: succeeded,
            FailedCount: results.length - succeeded,
            Results: results,
        };
    }

    private async finalizeSettlementUI(
        settledIds: string[],
        failedIds: string[],
        failedMessages: string[],
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        if (settledIds.length > 0) {
            const settledSet = new UUIDSet(settledIds);
            this.AllItems = this.AllItems.filter((item) => !settledSet.Has(item.RequestID));
            this.HumanOverruleReasonInput = '';
            this.ExtensionReasonInput = '';
            await this.applyFiltersAndGrouping();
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
        // Finding 617: surface ALL failure messages without truncating to 2.
        if (failedMessages.length > 0) {
            const count = failedIds.length || failedMessages.length;
            this.LoadError = `${count} request(s) failed to settle: ${failedMessages.join('; ')}`;
        }
    }

    private async applyFiltersAndGrouping(): Promise<void> {
        let filtered = this.AllItems;
        if (this.FilterBySelectedGraph && this._selectedGraphID) {
            filtered = filtered.filter((i) => UUIDsEqual(i.GraphID, this._selectedGraphID));
        }
        if (this.ImpactFilter !== 'All') {
            filtered = filtered.filter((i) => i.ImpactLevel === this.ImpactFilter);
        }

        this.VisibleItems = SortReviewQueueByImpact(filtered);
        this.BatchGroups = await this.fetchServerBatchGroups(this.VisibleItems);

        if (!this.SelectedItem || !this.VisibleItems.some((i) => UUIDsEqual(i.RequestID, this.SelectedItem?.RequestID))) {
            this.SelectedItem = this.VisibleItems[0] ?? null;
        }
        this.cdr.detectChanges();
    }

    /** Calls the server-side `CanonReviewQueueGroups` D67 clusterer (`ClusteringEngine.RunPipeline`, Finding 598). */
    private async fetchServerBatchGroups(visibleItems: readonly CanonReviewQueueViewItem[]): Promise<CanonReviewQueueBatchGroup[]> {
        if (visibleItems.length < 2) return [];
        const queryInput = {
            GraphID: this.FilterBySelectedGraph ? this._selectedGraphID : null,
            ImpactFilter: this.ImpactFilter,
        };
        let response: CanonReviewQueueGroupsClientResult | null = null;
        if (this.ReviewQueueGroupsHandler) {
            response = await this.ReviewQueueGroupsHandler(queryInput);
        } else {
            const provider = this.ProviderToUse;
            if (this.canUseGraphQLStewardClient(provider)) {
                const client = new GraphQLCanonStewardClient(provider);
                response = await client.GetReviewQueueGroups(queryInput);
            }
        }
        if (!response || !response.Success) return [];

        const itemByReqId = new UUIDMap<CanonReviewQueueViewItem>();
        for (const item of visibleItems) itemByReqId.Set(item.RequestID, item);

        const resolved: CanonReviewQueueBatchGroup[] = [];
        for (const serverGroup of response.Groups) {
            const matchedItems = serverGroup.Items
                .map((wire) => itemByReqId.Get(wire.RequestID))
                .filter((item): item is CanonReviewQueueViewItem => Boolean(item));
            if (matchedItems.length < 2) continue;
            resolved.push({
                GroupID: serverGroup.GroupID,
                Label: serverGroup.Label,
                ProposalTypeSummary: serverGroup.ProposalTypeSummary,
                HighestImpactLevel: serverGroup.HighestImpactLevel,
                BatchEligible: serverGroup.BatchEligible,
                Items: SortReviewQueueByImpact(matchedItems),
                IsSuggestionOnly: true,
            });
        }
        return resolved;
    }

    private canUseGraphQLStewardClient(provider: IMetadataProvider | null | undefined): provider is GraphQLDataProvider {
        return Boolean(provider && typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL === 'function');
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
