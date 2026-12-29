/**
 * @fileoverview Thin Canon Stewards' Review Queue component (Wave 5 Slice 5.4, Decisions A53 & A54,
 * Findings 596, 598, 601, 617, 618, 980, 1014, 1015, 1016).
 *
 * Delegates queue loading, filtering, impact ordering, wording-based D67 clustering, AND both
 * single-item and batch settlement to the server (`GraphQLCanonStewardClient` -> `CanonStewardResolver`).
 * Browser code never loads/sorts queue rows itself or persists `MJ: AI Agent Requests` directly.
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
import { IMetadataProvider, RunView } from '@memberjunction/core';
import { ActionParam } from '@memberjunction/actions-base';
import {
    GraphQLActionClient,
    GraphQLCanonStewardClient,
    GraphQLDataProvider,
    type CanonBatchSettleClientResult,
    type CanonReviewQueueGroupsClientResult,
    type CanonReviewQueueItemWire,
} from '@memberjunction/graphql-dataprovider';
import {
    MJAIAgentLearningCycleProposalEntity,
    ProposalSettlementDecision,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    CanonReviewQueueBatchGroup,
    CanonReviewQueueViewItem,
    DescribeEvidenceMatch,
    FormatAIReviewStatusLabel,
    IsDecisionOverrulingAI,
    ParseCanonReviewBrief,
} from './canon-review-queue.helpers';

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
                void this.LoadQueue();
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
    /** Optional override handler for server queue loading + D67 grouping in unit tests / custom hosts (Findings 598 & 980). */
    @Input() ReviewQueueGroupsHandler:
        | ((input: { GraphID?: string | null; ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All' }) => Promise<CanonReviewQueueGroupsClientResult>)
        | null = null;
    /** Optional override handler for server single-row / batch settlement in unit tests / custom hosts (Findings 601, 980, 1014). */
    @Input() BatchSettleHandler:
        | ((input: {
              RequestIDs: readonly string[];
              Decision: ProposalSettlementDecision;
              HumanOverruleReason?: string | null;
              ItemOverruleReasons?: Readonly<Record<string, string>>;
              ExtensionReason?: string | null;
              ResponseText?: string | null;
          }) => Promise<CanonBatchSettleClientResult>)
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

    /** Effective clustering settings returned by the server (Decision A53). */
    public GroupingBasis = 'wording';
    public EffectiveEpsilon: number | null = null;
    public EffectiveMinPoints: number | null = null;

    public VisibleItems: CanonReviewQueueViewItem[] = [];
    public BatchGroups: CanonReviewQueueBatchGroup[] = [];
    public SelectedItem: CanonReviewQueueViewItem | null = null;
    public HumanOverruleReasonInput = '';
    /** Written reason required when extending a D28 `Ratify Provisional Item` window (Finding 785). */
    public ExtensionReasonInput = '';
    /** Per-group written reason owned by each Provisional group Extend action (Decision A58 / Finding 1157). */
    public GroupExtensionReasonByGroupID: Record<string, string> = {};
    public ExpandedGroupIDs = new Set<string>();

    async ngOnInit(): Promise<void> {
        this.isInitialized = true;
        await this.LoadQueue();
    }

    /** Loads impact-ordered queue items and wording-based D67 groups in one server call (Findings 598, 980 & 1016). */
    public async LoadQueue(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const queryInput = {
                GraphID: this.FilterBySelectedGraph ? this._selectedGraphID : null,
                ImpactFilter: this.ImpactFilter,
            };
            const response = await this.invokeServerQueueLoad(queryInput);
            if (!response.Success) {
                // Finding 1016: surface server load/grouping errors explicitly instead of silently showing empty/no groups.
                this.VisibleItems = [];
                this.BatchGroups = [];
                this.SelectedItem = null;
                this.LoadError = response.ErrorMessage || 'Failed to load and group the Canon review queue.';
                return;
            }
            this.GroupingBasis = response.GroupingBasis || 'wording';
            this.EffectiveEpsilon = response.EffectiveEpsilon > 0 ? response.EffectiveEpsilon : null;
            this.EffectiveMinPoints = response.EffectiveMinPoints > 0 ? response.EffectiveMinPoints : null;

            const items = response.Items.map((wire) => this.mapWireItemToView(wire));
            this.VisibleItems = items;
            this.BatchGroups = this.assembleClientGroups(response, items);

            if (!this.SelectedItem || !items.some((i) => UUIDsEqual(i.RequestID, this.SelectedItem?.RequestID))) {
                this.SelectedItem = items[0] ?? null;
            }
        } catch (err) {
            this.VisibleItems = [];
            this.BatchGroups = [];
            this.SelectedItem = null;
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    public SetImpactFilter(level: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All'): void {
        this.ImpactFilter = level;
        void this.LoadQueue();
    }

    public ToggleSelectedGraphFilter(): void {
        this.FilterBySelectedGraph = !this.FilterBySelectedGraph;
        void this.LoadQueue();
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
     * True only when the group is batch-eligible, the caller can approve every item, and NO item
     * in the group would overrule a visible AI recommendation on Approve (Findings 1015 & 1082).
     */
    public CanBatchApproveGroup(group: CanonReviewQueueBatchGroup): boolean {
        return (
            group.BatchEligible &&
            group.Items.length > 0 &&
            group.Items.every((i) => i.CanApprove === true && !this.WillOverruleAI(i, 'Approved'))
        );
    }

    /**
     * True when every item in `group` is a non-blind `Ratify Provisional Item` that the steward
     * can approve without overruling visible AI on `'Provisional'`, and at least one item has
     * remaining Provisional extensions under `canon.provisional.maxExtensions` (Finding 841 / 1157 / A58).
     */
    public CanBatchExtendGroup(group: CanonReviewQueueBatchGroup): boolean {
        if (group.Items.length === 0) return false;
        const allEligibleRatify = group.Items.every(
            (i) =>
                this.IsRatificationProposal(i) &&
                !i.Brief.IsRecommendationHidden &&
                i.CanApprove === true &&
                !this.WillOverruleAI(i, 'Provisional'),
        );
        if (!allEligibleRatify) return false;
        return group.Items.some(
            (i) => i.ProvisionalExtensionsRemaining == null || i.ProvisionalExtensionsRemaining > 0,
        );
    }

    /**
     * Extends a group of `Ratify Provisional Item` requests in one steward action using a reason
     * entered specifically for that group (Decision A58 / Findings 841 & 1157). Never borrows the
     * selected single-item `ExtensionReasonInput`.
     */
    public async BatchExtendProvisionalGroup(group: CanonReviewQueueBatchGroup): Promise<void> {
        if (!this.CanBatchExtendGroup(group)) {
            this.LoadError = 'Only non-blind Provisional ratification groups with Approve permission and remaining extensions may be group-extended.';
            this.cdr.detectChanges();
            return;
        }
        const reason = (this.GroupExtensionReasonByGroupID[group.GroupID] ?? '').trim();
        if (reason.length === 0) {
            this.LoadError = 'Please enter a written Extension Reason for this group before extending Provisional items (D28 / A58).';
            this.cdr.detectChanges();
            return;
        }
        const anySucceeded = await this.executeServerSettlement({
            RequestIDs: group.Items.map((i) => i.RequestID),
            Decision: 'Provisional',
            ExtensionReason: reason,
            ResponseText: null,
        });
        if (anySucceeded) {
            delete this.GroupExtensionReasonByGroupID[group.GroupID];
        }
    }

    /**
     * Resets a `'Failed'` AI review state back to `'Pending'` via the `Review Canon Proposals`
     * action (`ResetProposalID`, `RunAIReview: false`, `RunProvisionalExpiry: false`, Finding 782).
     */
    public async ResetFailedAIReview(item: CanonReviewQueueViewItem): Promise<void> {
        if (this.IsResettingAIReview || item.AIReviewState !== 'Failed' || item.CanApprove !== true) {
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

    public WillOverruleAI(item: CanonReviewQueueViewItem, decision: ProposalSettlementDecision): boolean {
        if (item.Brief.IsRecommendationHidden) {
            return false;
        }
        // Finding 1081: prefer the server's authoritative per-item overrule list when present.
        if (item.OverruleRequiredForDecisions !== undefined) {
            return item.OverruleRequiredForDecisions.includes(decision);
        }
        return IsDecisionOverrulingAI(item.Brief, decision);
    }

    /** Plain-language label for how an evidence quote was found in the source (template helper). */
    public DescribeEvidenceMatch(status: string): string {
        return DescribeEvidenceMatch(status);
    }

    public OpenEvidenceRecord(entityName: string, recordId: string): void {
        if (entityName && recordId) {
            this.OpenRecordRequested.emit({ EntityName: entityName, RecordID: recordId });
        }
    }

    /** Settles a single review request through the canonical server mutation (Findings 596, 785, 980, 1014, 1015). */
    public async SettleSingleItem(
        item: CanonReviewQueueViewItem,
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        if (item.CanApprove !== true) {
            this.LoadError = 'You do not have Approve permission on this graph to settle this request.';
            this.cdr.detectChanges();
            return;
        }
        const notes = this.HumanOverruleReasonInput.trim();
        const isOverrule = this.WillOverruleAI(item, decision);
        if (isOverrule && notes.length === 0) {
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

        // Finding 1014: only pass overrule reason when actually overruling a visible AI recommendation;
        // never fabricate default fallback text for ResponseText.
        const itemOverruleReasons: Record<string, string> = {};
        if (isOverrule) {
            itemOverruleReasons[item.RequestID] = notes;
        }
        await this.executeServerSettlement({
            RequestIDs: [item.RequestID],
            Decision: decision,
            ItemOverruleReasons: isOverrule ? itemOverruleReasons : undefined,
            ExtensionReason: this.IsRatificationProposal(item) && decision === 'Provisional' ? extensionReason : null,
            ResponseText: !isOverrule && notes.length > 0 ? notes : null,
        });
    }

    /**
     * Clears an eligible low-impact similar-request batch in one steward action via the server's
     * `CanonBatchSettleReviewRequests` mutation (Findings 601, 1014, 1015 & 1082).
     * Never copies the selected item's textarea into a batch: groups containing any overruling item
     * must be settled individually so each overrule carries its own written reason.
     */
    public async BatchSettleGroup(
        group: CanonReviewQueueBatchGroup,
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        const overrulingItems = group.Items.filter((item) => this.WillOverruleAI(item, decision));
        if (overrulingItems.length > 0) {
            this.LoadError =
                'This group contains items where this decision overrules a visible AI reviewer recommendation; settle overruling items individually with a specific reason (D41 / Finding 1082).';
            this.cdr.detectChanges();
            return;
        }
        if (!this.CanBatchApproveGroup(group)) {
            this.LoadError = 'Only batch-eligible low-impact groups where you hold Approve permission may be batch-cleared.';
            this.cdr.detectChanges();
            return;
        }

        await this.executeServerSettlement({
            RequestIDs: group.Items.map((i) => i.RequestID),
            Decision: decision,
            ResponseText: null,
        });
    }

    private async executeServerSettlement(input: {
        readonly RequestIDs: readonly string[];
        readonly Decision: ProposalSettlementDecision;
        readonly ItemOverruleReasons?: Readonly<Record<string, string>>;
        readonly ExtensionReason?: string | null;
        readonly ResponseText?: string | null;
    }): Promise<boolean> {
        this.IsSettling = true;
        this.LoadError = null;
        this.StatusBanner = null;
        this.cdr.detectChanges();

        try {
            const result = await this.invokeServerBatchSettle(input);
            const settledIds = result.Results.filter((r) => r.Succeeded).map((r) => r.RequestID);
            const failedItems = result.Results.filter((r) => !r.Succeeded);
            const failedIds = failedItems.map((r) => r.RequestID);
            const failedMessages = failedItems.map((r) => r.ErrorMessage || `Failed settling ${r.RequestID}`);
            if (failedMessages.length === 0 && !result.Success && result.ErrorMessage) {
                failedMessages.push(result.ErrorMessage);
            }
            await this.finalizeSettlementUI(settledIds, failedIds, failedMessages, input.Decision);
            return settledIds.length > 0;
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
            return false;
        } finally {
            this.IsSettling = false;
            this.cdr.detectChanges();
        }
    }

    private async invokeServerQueueLoad(input: {
        readonly GraphID?: string | null;
        readonly ImpactFilter?: MJAIAgentLearningCycleProposalEntity['ImpactLevel'] | 'All';
    }): Promise<CanonReviewQueueGroupsClientResult> {
        if (this.ReviewQueueGroupsHandler) {
            return this.ReviewQueueGroupsHandler(input);
        }
        const provider = this.ProviderToUse;
        if (!this.canUseGraphQLStewardClient(provider)) {
            return {
                Success: false,
                ErrorMessage: 'GraphQL provider is required to load the server-authoritative Canon review queue.',
                IsSuggestionOnly: true,
                GroupingBasis: 'wording',
                EffectiveEpsilon: 0,
                EffectiveMinPoints: 0,
                Items: [],
                Groups: [],
            };
        }
        const client = new GraphQLCanonStewardClient(provider);
        return client.GetReviewQueueGroups(input);
    }

    private async invokeServerBatchSettle(input: {
        readonly RequestIDs: readonly string[];
        readonly Decision: ProposalSettlementDecision;
        readonly ItemOverruleReasons?: Readonly<Record<string, string>>;
        readonly ExtensionReason?: string | null;
        readonly ResponseText?: string | null;
    }): Promise<CanonBatchSettleClientResult> {
        if (this.BatchSettleHandler) {
            return this.BatchSettleHandler(input);
        }
        const provider = this.ProviderToUse;
        if (!this.canUseGraphQLStewardClient(provider)) {
            return {
                Success: false,
                ErrorMessage: 'GraphQL provider is required to settle Canon review requests.',
                TotalRequested: input.RequestIDs.length,
                SucceededCount: 0,
                FailedCount: input.RequestIDs.length,
                MaxBatchSize: 0,
                BatchSizeLimitReached: false,
                Results: [],
            };
        }
        const client = new GraphQLCanonStewardClient(provider);
        return client.BatchSettleReviewRequests(input);
    }

    private async finalizeSettlementUI(
        settledIds: string[],
        failedIds: string[],
        failedMessages: string[],
        decision: ProposalSettlementDecision,
    ): Promise<void> {
        if (settledIds.length > 0) {
            const settledSet = new UUIDSet(settledIds);
            this.VisibleItems = this.VisibleItems.filter((item) => !settledSet.Has(item.RequestID));
            this.BatchGroups = this.BatchGroups
                .map((g) => ({ ...g, Items: g.Items.filter((i) => !settledSet.Has(i.RequestID)) }))
                .filter((g) => g.Items.length >= 2);
            if (!this.SelectedItem || settledSet.Has(this.SelectedItem.RequestID)) {
                this.SelectedItem = this.VisibleItems[0] ?? null;
            }
            this.HumanOverruleReasonInput = '';
            this.ExtensionReasonInput = '';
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
        // Finding 617: surface ALL failure messages without truncating.
        if (failedMessages.length > 0) {
            const count = failedIds.length || failedMessages.length;
            this.LoadError = `${count} request(s) failed to settle: ${failedMessages.join('; ')}`;
        }
    }

    private mapWireItemToView(wire: CanonReviewQueueItemWire): CanonReviewQueueViewItem {
        const brief = ParseCanonReviewBrief(wire.ReviewBrief, {
            Claim: wire.Claim ?? '',
            Rationale: wire.Rationale,
            AIReviewerDecision: wire.IsBlindSample ? null : wire.AIReviewerDecision,
            AIReviewerRationale: wire.IsBlindSample ? null : wire.AIReviewerRationale,
            AIReviewerConfidence: wire.IsBlindSample ? null : wire.AIReviewerConfidence,
            AIReviewerModelID: wire.IsBlindSample ? null : wire.AIReviewerModelID,
        });
        const reviewByDate = wire.ReviewByDate ? new Date(wire.ReviewByDate) : null;
        return {
            RequestID: wire.RequestID,
            ProposalID: wire.ProposalID,
            GraphID: wire.GraphID,
            GraphName: wire.GraphName || this.resolveGraphName(wire.GraphID),
            Title: wire.Title,
            Claim: wire.Claim ?? '',
            ProposalType: wire.ProposalType,
            ConceptTypeName: wire.ConceptTypeName ?? null,
            ImpactLevel: wire.ImpactLevel,
            ConfidenceScore: wire.ConfidenceScore,
            PromotionRoute: wire.PromotionRoute ?? null,
            IsProvisional: wire.IsProvisional ?? (wire.PromotionRoute === 'Provisional' || reviewByDate !== null),
            ReviewByDate: reviewByDate,
            RequestedAt: wire.RequestedAt instanceof Date ? wire.RequestedAt : new Date(wire.RequestedAt),
            AIReviewerDecision: brief.IsRecommendationHidden ? null : (wire.AIReviewerDecision ?? null),
            AIReviewerRationale: brief.IsRecommendationHidden ? null : (wire.AIReviewerRationale ?? null),
            AIReviewerConfidence: brief.IsRecommendationHidden ? null : (wire.AIReviewerConfidence ?? null),
            AIReviewState: wire.AIReviewState ?? null,
            AIReviewAttemptCount: wire.AIReviewAttemptCount ?? 0,
            AIReviewLastError: wire.AIReviewLastError ?? null,
            OverruleRequiredForDecisions: brief.IsRecommendationHidden ? [] : wire.OverruleRequiredForDecisions,
            CanApprove: wire.CanApprove ?? false,
            ProvisionalExtensionsUsed: wire.ProvisionalExtensionsUsed ?? null,
            ProvisionalExtensionsRemaining: wire.ProvisionalExtensionsRemaining ?? null,
            MaxProvisionalExtensions: wire.MaxProvisionalExtensions ?? null,
            Brief: brief,
        };
    }

    private assembleClientGroups(
        response: CanonReviewQueueGroupsClientResult,
        items: readonly CanonReviewQueueViewItem[],
    ): CanonReviewQueueBatchGroup[] {
        const itemByReqId = new UUIDMap<CanonReviewQueueViewItem>();
        for (const item of items) itemByReqId.Set(item.RequestID, item);

        const resolved: CanonReviewQueueBatchGroup[] = [];
        for (const serverGroup of response.Groups) {
            const matchedItems = serverGroup.Items
                .map((member) => itemByReqId.Get(member.RequestID))
                .filter((item): item is CanonReviewQueueViewItem => Boolean(item));
            if (matchedItems.length < 2) continue;
            resolved.push({
                GroupID: serverGroup.GroupID,
                Label: serverGroup.Label,
                ProposalTypeSummary: serverGroup.ProposalTypeSummary,
                HighestImpactLevel: serverGroup.HighestImpactLevel,
                BatchEligible: serverGroup.BatchEligible,
                Items: matchedItems,
                IsSuggestionOnly: true,
            });
        }
        return resolved;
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
