import { ChangeDetectionStrategy, Component } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentEntity,
    MJAIAgentPermissionEntity,
    MJAIAgentPersonaEntity,
    MJAIAgentPersonaEntity_IAIAgentPersonaStyleOverride,
    MJAIAgentRequestEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
    MJAIAgentUserPolicyProjectEntity,
    MJAIPersonaEntity,
    MJProjectEntity,
    MJUserRoutineEntity,
    ProjectHubEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
    BuildUpdatedAgentUserPolicySettingsBag,
    GroupAgentUserPolicySettings,
    IsAgentUserPolicySettingCustomized,
    ResolveEffectiveAgentUserPolicySettings,
    ValidateAgentUserPolicySettingsUpdate,
    type AgentUserPolicySettingDefinition,
    type AgentUserPolicySettingsGroup,
    type AgentUserPolicySettingsSchema,
    type AgentUserPolicySettingValue,
    type AgentUserPolicyStandardFieldKey,
} from '@memberjunction/ai-core-plus';
import {
    AgentWorkspaceSubTab,
    BuildPolicyDraftFromEntity,
    ChiefOfStaffPage,
    EvaluateInstructionsOverrideSize,
    HasVisibleChannelPolicyFields,
    HasVisibleGuardrailPolicyFields,
    INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD,
    InstructionsOverrideSizeReport,
    IsApprovalRequest,
    IsSpentOneShotRoutine,
    IsStandardPolicyFieldVisible,
    MyAgentsDashboardPreferences,
    PolicyCalendarChannelModeValue,
    PolicyCoordinationModeValue,
    PolicyDataAccessModeValue,
    PolicyEmailChannelModeValue,
    PolicyMessagingChannelModeValue,
    PolicyPhoneChannelModeValue,
    PolicyStatusValue,
    SelectableGovernanceAgent,
} from './chief-of-staff-agent-context';
import {
    BuildAllowInboxOrganizationFromChannelRows,
    BuildUntrustedSendersDraftFromChannelRows,
    INBOUND_UNTRUSTED_CHANNELS,
    LoadPolicyChannelRowsForPolicy,
    PersistUntrustedSenderChannelPolicies,
    UNTRUSTED_SENDERS_POLICY_OPTIONS,
    type UntrustedSendersPolicyDraft,
} from './chief-of-staff-channel-policy';
import { BaseChiefOfStaffPage } from './chief-of-staff-page-base';
import { AGENT_CHANNEL_RULE_PRESETS, type AgentChannelPresetKey, type AgentSetupDraftProposal } from '@memberjunction/ai-core-plus';
import type { SimpleAgentInboxSummary } from './chief-of-staff-simple-agent-view.component';
import type { GuidedSetupAgentOption, GuidedSetupWizardSaveResult } from './chief-of-staff-guided-setup-wizard.component';

const INBOX_APPLICATION_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';

export type AgentDetailSubTab = AgentWorkspaceSubTab;

export interface PolicySizeAuditRow {
    PolicyID: string;
    UserName: string;
    Status: PolicyStatusValue;
    Length: number;
    ExceedsThreshold: boolean;
}

export interface ShareRoleOption {
    ID: string;
    Name: string;
}

/**
 * The My Agents application's "Agents" Master-Detail workspace (`ChiefOfStaffGovernance` driver
 * class retained so saved tabs and deep links continue resolving cleanly).
 *
 * Left rail: searchable roster partitioned into `My Agents` (user-owned derived instances) and
 * `Shared` (shared derived instances + runnable platform catalog agents).
 *
 * Right pane: agent hero card (`Make Default Chat Agent`, `Make Primary`, `Personalize` /
 * `+ Create My Own Instance`) + 4 accessible sub-tabs:
 * 1. Approvals & Wakes (scoped to SelectedAgentID)
 * 2. Persona & Instructions (inline editor for owned instances, read-only summary for Shared)
 * 3. Governance Policy (`MJ: AI Agent User Policies` editor with ancestor ceiling banner)
 * 4. Sharing (2x2 RBAC visibility + `MJ: AI Agent Permissions` role grant management)
 */
@RegisterClass(BaseResourceComponent, 'ChiefOfStaffGovernance')
@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-governance',
    templateUrl: './chief-of-staff-governance.component.html',
    styleUrls: ['./chief-of-staff-pages.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffGovernanceComponent extends BaseChiefOfStaffPage {
    protected readonly Page: ChiefOfStaffPage = 'governance';

    // ── Master-Detail Roster & Sub-Tab State ─────────────────────────────────────────────
    public RosterSearchText = '';
    /** Default to Simple 1-Page 4-Question view; deep links with `?tab=` automatically open Advanced mode. */
    public ViewMode: 'simple' | 'advanced' = 'simple';
    public ActiveSubTab: AgentDetailSubTab = 'activity';
    public IsTogglingPause = false;
    public SelectedAgentInboxAccount: SimpleAgentInboxSummary | null = null;
    public ShowFiredRoutines = false;
    /** On mobile/tablet (<= 900px), toggles between the full-width Roster list and the Agent Detail pane. */
    public MobileShowingDetail = false;
    /** Explicit `?tab=` deep-link value that must win over saved/default user preferences until the user clicks another tab. */
    private explicitTabFromQueryParam: AgentDetailSubTab | null = null;

    // ── Project Access Scoping (`AIAgentUserPolicy.ProjectScopeMode` + join rows) ────────
    public AccessibleProjects: MJProjectEntity[] = [];
    public PolicyProjectRows: MJAIAgentUserPolicyProjectEntity[] = [];
    public ProjectScopeFilterText = '';
    public readonly ProjectScopeModeOptions: ReadonlyArray<{
        Value: MJAIAgentUserPolicyEntity['ProjectScopeMode'];
        Label: string;
        Description: string;
        Icon: string;
    }> = [
        {
            Value: 'All',
            Label: 'All Projects (default)',
            Description: 'Agent can access any project you have permission to view.',
            Icon: 'fa-solid fa-globe',
        },
        {
            Value: 'Include',
            Label: 'Only Selected Projects',
            Description: 'Strictly restrict search, skills, and actions to the projects checked below.',
            Icon: 'fa-solid fa-circle-check',
        },
        {
            Value: 'Exclude',
            Label: 'Exclude Selected Projects',
            Description: 'Allow all accessible projects except the projects checked below.',
            Icon: 'fa-solid fa-ban',
        },
    ];

    // ── Hero quick actions state ─────────────────────────────────────────────────────────
    public IsUpdatingPrimary = false;

    // ── Inline Persona & Instructions state (owned derived instances) ────────────────────
    public ActivePersonas: MJAIPersonaEntity[] = [];
    public DraftPersonaId: string | null = null;
    public DraftTone = '';
    public DraftSpeakingStyle = '';
    public DraftAdditionalInstructions = '';
    public PersonaDirty = false;
    public IsSavingPersona = false;
    public ConfirmArchiveOpen = false;
    public IsArchivingAgent = false;

    // ── Governance Policy state ──────────────────────────────────────────────────────────
    public IsSavingPolicy = false;
    public PolicyDirty = false;
    public PolicySettingValidationErrors: Record<string, string> = {};
    public PolicyChannelRows: MJAIAgentUserPolicyCommunicationChannelEntity[] = [];
    private policyProjectLoadSeq = 0;
    public DraftUntrustedSenders: UntrustedSendersPolicyDraft = BuildUntrustedSendersDraftFromChannelRows([]);
    public DraftAllowInboxOrganization = false;
    public readonly InboundUntrustedChannels = INBOUND_UNTRUSTED_CHANNELS;
    public readonly UntrustedSendersOptions = UNTRUSTED_SENDERS_POLICY_OPTIONS;
    public readonly InstructionsWarningThreshold = INSTRUCTIONS_OVERRIDE_WARNING_THRESHOLD;
    public AdminPolicySizeRows: PolicySizeAuditRow[] = [];
    public IsLoadingPolicySizeAudit = false;

    // ── Sharing (`MJ: AI Agent Permissions`) state ───────────────────────────────────────
    public AgentPermissions: MJAIAgentPermissionEntity[] = [];
    public IsLoadingPermissions = false;
    public IsSavingPermission = false;
    public BusyPermissionId: string | null = null;
    public SelectedShareRoleId = '';
    public ShareGrantCanView = true;
    public ShareGrantCanRun = true;
    public ShareGrantCanInstantiate = false;

    public readonly StatusOptions: readonly PolicyStatusValue[] = ['Active', 'Paused', 'Disabled'];
    public readonly CoordinationModeOptions: readonly {
        Value: PolicyCoordinationModeValue;
        Label: string;
        Description: string;
    }[] = [
        {
            Value: 'Observer',
            Label: 'Observer',
            Description: 'Monitors signals and prepares briefings; never initiates changes.',
        },
        {
            Value: 'Coordinator',
            Label: 'Coordinator',
            Description: 'Tracks priorities, drafts communications, and requests approval before high-impact actions.',
        },
        {
            Value: 'Autonomous',
            Label: 'Autonomous',
            Description: 'Executes within policy guardrails and auto-approval thresholds.',
        },
    ];
    public readonly DataAccessModeOptions: readonly {
        Value: PolicyDataAccessModeValue;
        Label: string;
    }[] = [
        { Value: 'ReadOnly', Label: 'Read Only' },
        { Value: 'AllowListOnly', Label: 'Allow-List Only' },
        { Value: 'UserCeiling', Label: 'User Ceiling (Full Delegated Access)' },
    ];
    public get EmailChannelOptions(): readonly {
        Value: PolicyEmailChannelModeValue;
        Label: string;
    }[] {
        return [
            { Value: 'Disabled', Label: 'Disabled' },
            { Value: 'ReadOnly', Label: 'Read Only' },
            { Value: 'DraftOnly', Label: 'Draft Only' },
            { Value: 'SendAsAgent', Label: `Send as ${this.SelectedAgentName}` },
            { Value: 'SendAsUser', Label: 'Send on Behalf of User' },
        ];
    }
    public readonly CalendarChannelOptions: readonly {
        Value: PolicyCalendarChannelModeValue;
        Label: string;
    }[] = [
        { Value: 'Disabled', Label: 'Disabled' },
        { Value: 'ReadOnly', Label: 'Read Only' },
        { Value: 'ProposeWithApproval', Label: 'Propose with Approval' },
        { Value: 'Autonomous', Label: 'Autonomous Scheduling' },
    ];
    public readonly PhoneChannelOptions: readonly {
        Value: PolicyPhoneChannelModeValue;
        Label: string;
    }[] = [
        { Value: 'Disabled', Label: 'Disabled' },
        { Value: 'InboundOnly', Label: 'Inbound Only' },
        { Value: 'OutboundWithApproval', Label: 'Outbound with Approval' },
        { Value: 'OutboundAutonomous', Label: 'Outbound Autonomous' },
    ];
    public readonly MessagingChannelOptions: readonly {
        Value: PolicyMessagingChannelModeValue;
        Label: string;
    }[] = [
        { Value: 'Disabled', Label: 'Disabled' },
        { Value: 'Enabled', Label: 'Enabled' },
    ];

    // ── Roster Filtering & Persisted Left-Rail Preferences ───────────────────────────────

    public get MyAgentsSectionExpanded(): boolean {
        if (this.RosterSearchText?.trim()) {
            return true;
        }
        return this.effectiveDashboardPrefs.myAgentsExpanded;
    }

    public get SharedSectionExpanded(): boolean {
        if (this.RosterSearchText?.trim()) {
            return true;
        }
        return this.effectiveDashboardPrefs.sharedExpanded;
    }

    public get ShowSystemAndDemo(): boolean {
        return this.effectiveDashboardPrefs.showSystemAndDemo;
    }

    public get HiddenSystemAndDemoCount(): number {
        return this.SharedCatalogAgents.filter((a) => Boolean(a.IsSystemOrDemo)).length;
    }

    public get FilteredMyOwnedAgents(): SelectableGovernanceAgent[] {
        return this.filterRosterList(this.MyOwnedAgents);
    }

    /**
     * Shared agents visible in the left rail: hides `IsSystemOrDemo` items by default unless the
     * user toggled "Show System & Demo" ON (or unless that agent is currently selected or the
     * user's Default Chat Agent).
     */
    public get VisibleSharedAgents(): SelectableGovernanceAgent[] {
        const showAll = this.ShowSystemAndDemo;
        return this.SharedCatalogAgents.filter((agent) => {
            if (showAll || !agent.IsSystemOrDemo) {
                return true;
            }
            return this.IsRosterAgentSelected(agent.ID) || this.IsDefaultChatAgent(agent.ID);
        });
    }

    public get FilteredSharedAgents(): SelectableGovernanceAgent[] {
        return this.filterRosterList(this.VisibleSharedAgents);
    }

    /**
     * Shared agents that stay pinned and visible even while the `Shared` section is collapsed
     * (when a shared agent is currently selected or set as the user's Default Chat Agent).
     */
    public get PinnedCollapsedSharedAgents(): SelectableGovernanceAgent[] {
        if (this.SharedSectionExpanded) {
            return [];
        }
        return this.SharedCatalogAgents.filter(
            (a) => this.IsRosterAgentSelected(a.ID) || this.IsDefaultChatAgent(a.ID),
        );
    }

    public ToggleMyAgentsSection(): void {
        const next = !this.effectiveDashboardPrefs.myAgentsExpanded;
        this.persistDashboardPreferences({ myAgentsExpanded: next });
        this.cdr.markForCheck();
    }

    public ToggleSharedSection(): void {
        const next = !this.effectiveDashboardPrefs.sharedExpanded;
        this.persistDashboardPreferences({ sharedExpanded: next });
        this.cdr.markForCheck();
    }

    public ToggleShowSystemAndDemo(event?: Event): void {
        event?.stopPropagation();
        const next = !this.effectiveDashboardPrefs.showSystemAndDemo;
        this.persistDashboardPreferences({ showSystemAndDemo: next });
        this.cdr.markForCheck();
    }

    public CanCreateInstanceFromSharedRosterItem(agent: SelectableGovernanceAgent): boolean {
        if (agent.InstantiationMode !== 'Optional' && agent.InstantiationMode !== 'Required') {
            return false;
        }
        const entity = this.GetAgentById(agent.ID);
        const user = this.ProviderToUse?.CurrentUser;
        if (!entity || !user) {
            return false;
        }
        return typeof this.aiEngine.CanUserInstantiateAgentSync === 'function'
            ? this.aiEngine.CanUserInstantiateAgentSync(entity, user)
            : true;
    }

    public OnRosterPersonalizeClick(agent: SelectableGovernanceAgent, event: Event): void {
        event.stopPropagation();
        const entity = this.GetAgentById(agent.ID);
        if (entity) {
            this.OpenEditInstanceModal(entity);
        }
    }

    public OnRosterCreateFromTemplateClick(agent: SelectableGovernanceAgent, event: Event): void {
        event.stopPropagation();
        this.OpenCreateInstanceModal(agent.ID);
    }

    private filterRosterList(list: SelectableGovernanceAgent[]): SelectableGovernanceAgent[] {
        const q = this.RosterSearchText?.trim().toLowerCase() ?? '';
        if (!q) {
            return list;
        }
        return list.filter(
            (a) =>
                a.Name.toLowerCase().includes(q) ||
                (a.BaseAgentName ?? '').toLowerCase().includes(q) ||
                (a.Category ?? '').toLowerCase().includes(q) ||
                (a.Description ?? '').toLowerCase().includes(q),
        );
    }

    private parseValidSubTab(raw: string | undefined): AgentDetailSubTab | null {
        if (
            raw === 'activity' ||
            raw === 'persona' ||
            raw === 'governance' ||
            raw === 'connected-accounts' ||
            raw === 'sharing'
        ) {
            return raw;
        }
        return null;
    }

    protected override OnDashboardPreferencesLoaded(prefs: MyAgentsDashboardPreferences): void {
        if (this.explicitTabFromQueryParam) {
            this.ActiveSubTab = this.explicitTabFromQueryParam;
            this.DashboardPrefs = {
                ...this.effectiveDashboardPrefs,
                activeAgentSubTab: this.explicitTabFromQueryParam,
            };
            if (this.ActiveSubTab === 'sharing' && this.SelectedAgentID) {
                void this.LoadAgentPermissions();
            }
            return;
        }
        if (prefs.activeAgentSubTab && this.ActiveSubTab !== prefs.activeAgentSubTab) {
            this.ActiveSubTab = prefs.activeAgentSubTab;
            if (prefs.activeAgentSubTab === 'sharing' && this.SelectedAgentID) {
                void this.LoadAgentPermissions();
            }
        }
    }

    public OnRosterSearchInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.RosterSearchText = event.target.value;
            this.cdr.markForCheck();
        }
    }

    public IsRosterAgentSelected(agentId: string): boolean {
        return Boolean(this.SelectedAgentID && UUIDsEqual(this.SelectedAgentID, agentId));
    }

    protected override OnPageInit(): void {
        const params = this.GetQueryParams();
        if (params['agent'] || params['agentId']) {
            this.MobileShowingDetail = true;
        }
        const tab = this.parseValidSubTab(params['tab']);
        if (tab) {
            this.explicitTabFromQueryParam = tab;
            this.ActiveSubTab = tab;
            this.ViewMode = 'advanced';
        }
    }

    protected override OnQueryParamsChanged(
        params: Record<string, string>,
        source: 'popstate' | 'deeplink',
    ): void {
        const tab = this.parseValidSubTab(params['tab']);
        if (tab) {
            this.explicitTabFromQueryParam = tab;
            this.ActiveSubTab = tab;
            this.ViewMode = 'advanced';
            // Sync in-memory preferences BEFORE super.OnQueryParamsChanged triggers an agent switch
            // so persisting selectedAgentId does not write a stale activeAgentSubTab and reset the tab.
            this.DashboardPrefs = {
                ...this.effectiveDashboardPrefs,
                activeAgentSubTab: tab,
            };
        }
        const previousAgentId = this.SelectedAgentID;
        super.OnQueryParamsChanged(params, source);
        if (!UUIDsEqual(this.SelectedAgentID, previousAgentId)) {
            this.SelectedAgentInboxAccount = null;
        }
        if (params['agent'] || params['agentId']) {
            this.MobileShowingDetail = true;
        }
        if (tab === 'sharing') {
            void this.LoadAgentPermissions();
        }
        this.cdr.markForCheck();
    }

    public SelectRosterAgent(agent: SelectableGovernanceAgent): void {
        const previousAgentId = this.SelectedAgentID;
        this.MobileShowingDetail = true;
        this.OnSelectedAgentChange(agent.ID);
        if (!UUIDsEqual(this.SelectedAgentID, previousAgentId)) {
            this.SelectedAgentInboxAccount = null;
        }
        this.cdr.markForCheck();
    }

    public ShowMobileRoster(): void {
        this.MobileShowingDetail = false;
        this.cdr.markForCheck();
    }

    public override async OnInstanceSaved(
        savedAgent: Parameters<BaseChiefOfStaffPage['OnInstanceSaved']>[0],
    ): Promise<void> {
        this.MobileShowingDetail = true;
        await super.OnInstanceSaved(savedAgent);
    }

    public override async OnInstanceArchived(): Promise<void> {
        this.MobileShowingDetail = false;
        await super.OnInstanceArchived();
    }

    public get IsSelectedAgentPaused(): boolean {
        const status = this.PolicyEntity?.Status ?? this.DraftPolicy.Status;
        return status === 'Paused';
    }

    public get IsSelectedAgentDisabled(): boolean {
        const status = this.PolicyEntity?.Status ?? this.DraftPolicy.Status;
        return status === 'Disabled';
    }

    public SetViewMode(mode: 'simple' | 'advanced'): void {
        if (this.ViewMode === mode) return;
        this.ViewMode = mode;
        if (mode === 'simple') {
            this.explicitTabFromQueryParam = null;
            this.UpdateQueryParams({ tab: null });
        }
        this.cdr.markForCheck();
    }

    public OnOpenAdvancedFromSimple(tab: AgentDetailSubTab): void {
        this.ViewMode = 'advanced';
        this.SetActiveSubTab(tab);
    }

    public OnAgentInboxAccountResolved(summary: SimpleAgentInboxSummary | null): void {
        this.SelectedAgentInboxAccount = summary;
        this.cdr.markForCheck();
    }

    public async OpenSelectedAgentInbox(explicitAccountId?: string): Promise<void> {
        const accountId = explicitAccountId ?? this.SelectedAgentInboxAccount?.AccountID;
        if (!accountId || !this.navigationService) return;
        await this.navigationService.SwitchToApp(INBOX_APPLICATION_ID, 'Inbox', {
            account: accountId,
        });
    }

    public async ToggleSelectedAgentPause(): Promise<void> {
        if (this.IsTogglingPause || this.IsSelectedAgentDisabled) return;
        const targetAgentId = this.SelectedAgentID ?? this.chiefOfStaffAgentId;
        const targetAgentName = this.SelectedAgentName;
        if (!targetAgentId) return;
        const previousStatus: PolicyStatusValue = this.PolicyEntity?.Status ?? this.DraftPolicy.Status;
        if (previousStatus === 'Disabled') return;
        const nextStatus: PolicyStatusValue = previousStatus === 'Paused' ? 'Active' : 'Paused';
        this.IsTogglingPause = true;
        this.cdr.markForCheck();
        let entity: MJAIAgentUserPolicyEntity | null = null;
        let mutatedExistingEntity = false;
        try {
            if (this.PolicyEntity && UUIDsEqual(this.PolicyEntity.AgentID, targetAgentId)) {
                entity = this.PolicyEntity;
                mutatedExistingEntity = true;
            } else {
                entity = await this.ProviderToUse.GetEntityObject<MJAIAgentUserPolicyEntity>(
                    'MJ: AI Agent User Policies',
                    this.ProviderToUse.CurrentUser,
                );
                entity.NewRecord();
                entity.AgentID = targetAgentId;
                const currentUserId = this.ProviderToUse.CurrentUser?.ID;
                if (currentUserId) {
                    entity.UserID = currentUserId;
                }
            }
            entity.Status = nextStatus;
            const saved = await entity.Save();
            if (!saved) {
                if (mutatedExistingEntity) {
                    entity.Status = previousStatus;
                }
                throw new Error(entity.LatestResult?.CompleteMessage ?? 'Failed to update agent pause status.');
            }
            // Guard against cross-agent race if user switched agents while Save() was in flight.
            if (!UUIDsEqual(this.SelectedAgentID ?? this.chiefOfStaffAgentId, targetAgentId)) {
                return;
            }
            this.PolicyEntity = entity;
            this.DraftPolicy = { ...this.DraftPolicy, Status: nextStatus };
            this.showBanner(
                'success',
                nextStatus === 'Paused'
                    ? `${targetAgentName} is now paused and will not process incoming messages.`
                    : `${targetAgentName} is active again.`,
            );
            this.publishAgentContext();
        } catch (err) {
            if (mutatedExistingEntity && entity) {
                entity.Status = previousStatus;
            }
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', msg);
        } finally {
            this.IsTogglingPause = false;
            this.cdr.markForCheck();
        }
    }

    public OnSimpleBannerMessage(event: { Style: 'success' | 'error' | 'info'; Text: string }): void {
        this.showBanner(event.Style === 'error' ? 'error' : 'success', event.Text);
    }

    public OnSimpleEmailSaved(nextEmail: string): void {
        const entity = this.SelectedAgentEntity;
        if (entity) {
            entity.EmailAddress = nextEmail;
        }
        this.cdr.markForCheck();
    }

    public OnSimpleRulesUpdated(): void {
        void this.LoadPolicyChannelRows();
    }

    public SetActiveSubTab(tab: AgentDetailSubTab): void {
        this.explicitTabFromQueryParam = null;
        if (this.ActiveSubTab === tab) {
            return;
        }
        this.ActiveSubTab = tab;
        this.persistDashboardPreferences({ activeAgentSubTab: tab });
        this.UpdateQueryParams({ tab });
        if (tab === 'sharing') {
            void this.LoadAgentPermissions();
        }
        this.cdr.markForCheck();
    }

    // ── Selected Agent Identity & Capabilities ───────────────────────────────────────────

    public get IsSelectedAgentOwnedDerived(): boolean {
        return this.SelectedDerivedAgentEntity !== null;
    }

    public get CanDeriveSelectedSharedAgent(): boolean {
        const entity = this.SelectedAgentEntity;
        if (!entity || this.IsSelectedAgentOwnedDerived) {
            return false;
        }
        if (entity.InstantiationMode !== 'Optional' && entity.InstantiationMode !== 'Required') {
            return false;
        }
        const user = this.ProviderToUse?.CurrentUser;
        if (!user) {
            return false;
        }
        return typeof this.aiEngine.CanUserInstantiateAgentSync === 'function'
            ? this.aiEngine.CanUserInstantiateAgentSync(entity, user)
            : true;
    }

    public get CanSetSelectedAsDefaultChatAgent(): boolean {
        const entity = this.SelectedAgentEntity;
        if (!this.SelectedAgentID || !entity) {
            return false;
        }
        if (entity.Status !== 'Active' || entity.InstantiationMode === 'Required') {
            return false;
        }
        return !this.IsDefaultChatAgent(this.SelectedAgentID);
    }

    public get SelectedAgentKindLabel(): string {
        const baseName = this.GetAgentBaseLineageById(this.SelectedAgentID);
        if (this.IsSelectedAgentOwnedDerived) {
            return baseName ? `My Agent · Inherits ${baseName}` : 'My Agent · Personal Instance';
        }
        if (baseName) {
            return `Shared · Inherits ${baseName}`;
        }
        return 'Shared · Platform Agent';
    }

    /** Root-to-leaf inheritance chain labels (e.g. "Chief of Staff -> Pepper") for derived agents. */
    public get SelectedAgentInheritanceChainLabel(): string | null {
        const entity = this.SelectedAgentEntity;
        if (!entity?.BaseAgentID) {
            return null;
        }
        try {
            const chain = this.aiEngine.GetAgentInheritanceChain(entity.ID);
            if (chain.length > 1) {
                return chain.map((a) => a.Name).join(' → ');
            }
        } catch {
            // Fall back to direct base name
        }
        const baseName = this.GetAgentBaseLineageById(entity.ID);
        return baseName ? `${baseName} → ${entity.Name}` : null;
    }

    public get SelectedAgentResolvedPersonaName(): string {
        if (!this.DraftPersonaId) {
            return 'Inherited / Default Voice';
        }
        const match = this.ActivePersonas.find((p) => UUIDsEqual(p.ID, this.DraftPersonaId));
        return match?.Name ?? 'Custom Voice';
    }

    public get SelectedAgentVisibilitySummary(): {
        Variant: 'private' | 'shared' | 'catalog';
        Title: string;
        Description: string;
    } {
        const entity = this.SelectedAgentEntity;
        if (!entity?.BaseAgentID) {
            return {
                Variant: 'catalog',
                Title: 'Shared Platform Catalog',
                Description:
                    this.AgentPermissions.length > 0
                        ? `Root platform agent scoped by ${this.AgentPermissions.length} explicit permission rule(s).`
                        : 'Root platform catalog agent available to authenticated users across your workspace.',
            };
        }
        if (this.AgentPermissions.length === 0) {
            return {
                Variant: 'private',
                Title: 'Private — Only You',
                Description:
                    'Derived instances with zero permission rows are private to their owner. Grant a role below to share this instance into teammates’ Shared section.',
            };
        }
        return {
            Variant: 'shared',
            Title: `Shared (${this.AgentPermissions.length} ${this.AgentPermissions.length === 1 ? 'grant' : 'grants'})`,
            Description:
                'Users matching the role or user grants below can see or run this derived instance (subject to ancestor CanRun permissions).',
        };
    }

    public get AvailableRolesToShare(): ShareRoleOption[] {
        const roles = this.ProviderToUse?.Roles ?? [];
        const existingRoleIds = new Set(
            this.AgentPermissions.map((p) => p.RoleID?.toLowerCase()).filter((id): id is string => Boolean(id)),
        );
        return roles
            .filter((r) => Boolean(r.ID && r.Name) && !existingRoleIds.has(r.ID.toLowerCase()))
            .map((r) => ({ ID: r.ID, Name: r.Name }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get RecentResolvedRequests(): MJAIAgentRequestEntity[] {
        return this.Requests.filter((r) => r.Status !== 'Requested' && IsApprovalRequest(r)).slice(0, 8);
    }

    public get FiredRoutineCount(): number {
        return this.Routines.filter((r) => IsSpentOneShotRoutine(r)).length;
    }

    public get VisibleAgentRoutines(): MJUserRoutineEntity[] {
        return this.ShowFiredRoutines ? this.SortedRoutines : this.UpcomingRoutines;
    }

    public ToggleShowFiredRoutines(): void {
        this.ShowFiredRoutines = !this.ShowFiredRoutines;
        this.cdr.markForCheck();
    }

    // ── Hero Actions ─────────────────────────────────────────────────────────────────────

    public async SetSelectedAsDefaultChatAgent(): Promise<void> {
        if (!this.SelectedAgentID) {
            return;
        }
        await this.SetDefaultChatAgent(this.SelectedAgentID);
    }

    public async ResetDefaultChatAgentToSage(): Promise<void> {
        await this.SetDefaultChatAgent(null);
    }

    public async MakeSelectedAgentPrimary(): Promise<void> {
        const derived = this.SelectedDerivedAgentEntity;
        const user = this.ProviderToUse?.CurrentUser;
        if (!derived || !user || derived.IsPrimaryInstance || this.IsUpdatingPrimary) {
            return;
        }
        this.IsUpdatingPrimary = true;
        this.cdr.markForCheck();
        try {
            const entity = await this.ProviderToUse.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
            const loaded = await entity.InnerLoad(CompositeKey.FromID(derived.ID));
            if (!loaded) {
                throw new Error(`Could not load "${derived.Name}" to promote as primary.`);
            }
            entity.IsPrimaryInstance = true;
            const saved = await entity.Save();
            if (!saved) {
                throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to update primary instance.');
            }
            this.showBanner('success', `"${derived.Name}" is now your primary instance.`);
            await this.LoadChiefOfStaffData();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to set primary instance: ${msg}`);
        } finally {
            this.IsUpdatingPrimary = false;
            this.cdr.markForCheck();
        }
    }

    // ── Inline Persona & Instructions Actions ────────────────────────────────────────────

    public MarkPersonaDirty(): void {
        this.PersonaDirty = true;
        this.cdr.markForCheck();
    }

    public OnPersonaToneInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.DraftTone = event.target.value;
            this.PersonaDirty = true;
            this.cdr.markForCheck();
        }
    }

    public OnPersonaStyleInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.DraftSpeakingStyle = event.target.value;
            this.PersonaDirty = true;
            this.cdr.markForCheck();
        }
    }

    public OnAdditionalInstructionsInput(event: Event): void {
        if (event.target instanceof HTMLTextAreaElement) {
            this.DraftAdditionalInstructions = event.target.value;
            this.PersonaDirty = true;
            this.cdr.markForCheck();
        }
    }

    public ResetPersonaDraft(): void {
        this.syncPersonaDraftFromCache();
        this.PersonaDirty = false;
        this.cdr.markForCheck();
    }

    public async SavePersonaAndInstructions(): Promise<void> {
        const derived = this.SelectedDerivedAgentEntity;
        const user = this.ProviderToUse?.CurrentUser;
        if (!derived || !user || this.IsSavingPersona) {
            return;
        }
        this.IsSavingPersona = true;
        this.cdr.markForCheck();
        try {
            const md = this.ProviderToUse;
            const entity = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
            const loaded = await entity.InnerLoad(CompositeKey.FromID(derived.ID));
            if (!loaded) {
                throw new Error(`Could not load "${derived.Name}" for editing.`);
            }
            entity.AdditionalInstructions = this.DraftAdditionalInstructions.trim() || null;
            const savedAgent = await entity.Save();
            if (!savedAgent) {
                throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to save standing instructions.');
            }

            const hasStyle = this.DraftTone.trim().length > 0 || this.DraftSpeakingStyle.trim().length > 0;
            const personaId =
                this.DraftPersonaId ?? (hasStyle ? (this.ActivePersonas[0]?.ID ?? null) : null);
            if (personaId) {
                const rv = RunView.FromMetadataProvider(md);
                const existingRes = await rv.RunView<MJAIAgentPersonaEntity>(
                    {
                        EntityName: 'MJ: AI Agent Personas',
                        ExtraFilter: `AgentID='${EscapeSQLString(derived.ID)}' AND IsDefault=1`,
                        MaxRows: 1,
                        ResultType: 'entity_object',
                    },
                    user,
                );
                let link: MJAIAgentPersonaEntity;
                if (existingRes.Success && existingRes.Results.length > 0) {
                    link = existingRes.Results[0];
                } else {
                    link = await md.GetEntityObject<MJAIAgentPersonaEntity>('MJ: AI Agent Personas', user);
                    link.NewRecord();
                    link.AgentID = derived.ID;
                    link.IsDefault = true;
                    link.IsAllowed = true;
                    link.Sequence = 10;
                }
                link.PersonaID = personaId;
                const styleObj: MJAIAgentPersonaEntity_IAIAgentPersonaStyleOverride = {
                    ...(link.StyleOverrideObject ?? {}),
                };
                if (this.DraftTone.trim()) {
                    styleObj.Tone = this.DraftTone.trim();
                } else {
                    delete styleObj.Tone;
                }
                if (this.DraftSpeakingStyle.trim()) {
                    styleObj.SpeakingStyle = this.DraftSpeakingStyle.trim();
                } else {
                    delete styleObj.SpeakingStyle;
                }
                link.StyleOverrideObject =
                    styleObj.Tone || styleObj.SpeakingStyle || styleObj.Visual ? styleObj : null;
                const savedPersona = await link.Save();
                if (!savedPersona) {
                    throw new Error(link.LatestResult?.CompleteMessage || 'Failed to save persona configuration.');
                }
            }

            this.PersonaDirty = false;
            this.showBanner('success', `Saved persona and standing instructions for "${derived.Name}".`);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to save persona settings: ${msg}`);
        } finally {
            this.IsSavingPersona = false;
            this.cdr.markForCheck();
        }
    }

    public RequestArchiveSelectedAgent(): void {
        this.ConfirmArchiveOpen = true;
        this.cdr.markForCheck();
    }

    public CancelArchiveSelectedAgent(): void {
        this.ConfirmArchiveOpen = false;
        this.cdr.markForCheck();
    }

    public async ConfirmArchiveSelectedAgent(): Promise<void> {
        const derived = this.SelectedDerivedAgentEntity;
        const user = this.ProviderToUse?.CurrentUser;
        if (!derived || !user || this.IsArchivingAgent) {
            return;
        }
        this.IsArchivingAgent = true;
        this.cdr.markForCheck();
        try {
            const entity = await this.ProviderToUse.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', user);
            const loaded = await entity.InnerLoad(CompositeKey.FromID(derived.ID));
            if (!loaded) {
                throw new Error(`Could not load "${derived.Name}" to archive.`);
            }
            entity.Status = 'Disabled';
            entity.IsPrimaryInstance = false;
            const saved = await entity.Save();
            if (!saved) {
                throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to archive agent instance.');
            }
            this.ConfirmArchiveOpen = false;
            this.PersonaDirty = false;
            await this.OnInstanceArchived();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to archive agent: ${msg}`);
        } finally {
            this.IsArchivingAgent = false;
            this.cdr.markForCheck();
        }
    }

    // ── Sharing (`MJ: AI Agent Permissions`) Actions ─────────────────────────────────────

    public async LoadAgentPermissions(): Promise<void> {
        const targetAgentId = this.SelectedAgentID;
        if (!targetAgentId || this.IsLoadingPermissions) {
            return;
        }
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        if (!rv || typeof rv.RunView !== 'function') {
            return;
        }
        this.IsLoadingPermissions = true;
        this.cdr.markForCheck();
        try {
            const res = await rv.RunView<MJAIAgentPermissionEntity>({
                EntityName: 'MJ: AI Agent Permissions',
                ExtraFilter: `AgentID='${EscapeSQLString(targetAgentId)}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 100,
                ResultType: 'entity_object',
            });
            this.AgentPermissions = res.Success ? res.Results : [];
        } catch {
            this.AgentPermissions = [];
        } finally {
            this.IsLoadingPermissions = false;
            this.cdr.markForCheck();
        }
    }

    public OnShareGrantCanInstantiateChange(): void {
        if (this.ShareGrantCanInstantiate) {
            this.ShareGrantCanRun = true;
            this.ShareGrantCanView = true;
        }
    }

    public OnShareGrantCanRunChange(): void {
        if (this.ShareGrantCanRun) {
            this.ShareGrantCanView = true;
        } else {
            this.ShareGrantCanInstantiate = false;
        }
    }

    public async AddRoleSharePermission(): Promise<void> {
        const derived = this.SelectedDerivedAgentEntity;
        const user = this.ProviderToUse?.CurrentUser;
        if (!derived || !user || !this.SelectedShareRoleId || this.IsSavingPermission) {
            return;
        }
        this.IsSavingPermission = true;
        this.cdr.markForCheck();
        try {
            const perm = await this.ProviderToUse.GetEntityObject<MJAIAgentPermissionEntity>(
                'MJ: AI Agent Permissions',
                user,
            );
            perm.NewRecord();
            perm.AgentID = derived.ID;
            perm.RoleID = this.SelectedShareRoleId;
            perm.UserID = null;
            perm.CanView = this.ShareGrantCanView || this.ShareGrantCanRun || this.ShareGrantCanInstantiate;
            perm.CanRun = this.ShareGrantCanRun || this.ShareGrantCanInstantiate;
            perm.CanInstantiate = this.ShareGrantCanInstantiate;
            perm.CanEdit = false;
            perm.CanDelete = false;
            const saved = await perm.Save();
            if (!saved) {
                throw new Error(perm.LatestResult?.CompleteMessage || 'Failed to add sharing permission.');
            }
            this.SelectedShareRoleId = '';
            this.ShareGrantCanView = true;
            this.ShareGrantCanRun = true;
            this.ShareGrantCanInstantiate = false;
            await this.LoadAgentPermissions();
            this.showBanner('success', `Shared "${derived.Name}" with the selected role.`);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to add permission: ${msg}`);
        } finally {
            this.IsSavingPermission = false;
            this.cdr.markForCheck();
        }
    }

    public async RemoveSharePermission(permission: MJAIAgentPermissionEntity): Promise<void> {
        if (!this.IsSelectedAgentOwnedDerived || this.BusyPermissionId) {
            return;
        }
        this.BusyPermissionId = permission.ID;
        this.cdr.markForCheck();
        try {
            const deleted = await permission.Delete();
            if (!deleted) {
                throw new Error(permission.LatestResult?.CompleteMessage || 'Failed to remove sharing permission.');
            }
            this.AgentPermissions = this.AgentPermissions.filter((p) => !UUIDsEqual(p.ID, permission.ID));
            this.showBanner('success', 'Removed sharing permission.');
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to remove permission: ${msg}`);
        } finally {
            this.BusyPermissionId = null;
            this.cdr.markForCheck();
        }
    }

    // ── Governance Policy Editor ─────────────────────────────────────────────────────────

    public get DraftInstructionsSize(): InstructionsOverrideSizeReport {
        return EvaluateInstructionsOverrideSize(
            this.DraftPolicy.InstructionsOverride,
            this.InstructionsWarningThreshold,
        );
    }

    public get IsAdminUser(): boolean {
        const user = this.ProviderToUse?.CurrentUser;
        if (!user) {
            return false;
        }
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return true;
        }
        const roles = user.UserRoles ?? [];
        return roles.some((ur) => {
            const name = ur.Role?.trim().toLowerCase() ?? '';
            return (
                name === 'administrator' ||
                name === 'system administrator' ||
                name === 'admin' ||
                name === 'administration'
            );
        });
    }

    public get OversizedPolicyCount(): number {
        return this.AdminPolicySizeRows.filter((r) => r.ExceedsThreshold).length;
    }

    /** A reload replaces the draft with the saved policy and refreshes persona/sharing caches. */
    protected override OnDataLoaded(): void {
        this.PolicyDirty = false;
        this.PersonaDirty = false;
        this.SelectedAgentInboxAccount = null;
        this.PolicySettingValidationErrors = {};
        this.ConfirmArchiveOpen = false;
        this.syncPersonaDraftFromCache();
        void this.LoadPolicyChannelRows();
        void this.LoadPolicyProjectRows();
        void this.LoadAgentPermissions();
        if (this.IsAdminUser) {
            void this.LoadAdminPolicySizeAudit();
        }
    }

    public async LoadPolicyChannelRows(): Promise<void> {
        this.PolicyChannelRows = await LoadPolicyChannelRowsForPolicy(this.ProviderToUse, this.PolicyEntity?.ID);
        this.DraftUntrustedSenders = BuildUntrustedSendersDraftFromChannelRows(this.PolicyChannelRows);
        this.DraftAllowInboxOrganization = BuildAllowInboxOrganizationFromChannelRows(this.PolicyChannelRows);
        this.cdr.markForCheck();
    }

    public async LoadPolicyProjectRows(): Promise<void> {
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (!provider || !user) {
            return;
        }
        const seq = ++this.policyProjectLoadSeq;
        const expectedPolicyId = this.PolicyEntity?.ID ?? null;
        try {
            const projects = await ProjectHubEngine.Instance.LoadAccessibleProjects(
                { IncludeArchived: false },
                user,
                provider,
            );
            if (seq !== this.policyProjectLoadSeq) {
                return;
            }
            this.AccessibleProjects = projects;
        } catch {
            if (seq !== this.policyProjectLoadSeq) {
                return;
            }
            this.AccessibleProjects = [];
        }

        if (!expectedPolicyId) {
            if (seq !== this.policyProjectLoadSeq || this.PolicyEntity?.ID) {
                return;
            }
            this.PolicyProjectRows = [];
            this.DraftPolicy = {
                ...this.DraftPolicy,
                ProjectScopeMode: this.DraftPolicy.ProjectScopeMode ?? 'All',
                ProjectScopeProjectIDs: [],
            };
            this.cdr.markForCheck();
            return;
        }

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<MJAIAgentUserPolicyProjectEntity>(
                {
                    EntityName: 'MJ: AI Agent User Policy Projects',
                    ExtraFilter: `AIAgentUserPolicyID='${EscapeSQLString(expectedPolicyId)}'`,
                    ResultType: 'entity_object',
                },
                user,
            );
            if (seq !== this.policyProjectLoadSeq || !UUIDsEqual(this.PolicyEntity?.ID, expectedPolicyId)) {
                return;
            }
            if (!res.Success) {
                this.showBanner('error', res.ErrorMessage || 'Failed to load policy project restrictions.');
                return;
            }
            this.PolicyProjectRows = res.Results ?? [];
            this.DraftPolicy = {
                ...this.DraftPolicy,
                ProjectScopeMode: this.PolicyEntity?.ProjectScopeMode ?? 'All',
                ProjectScopeProjectIDs: this.PolicyProjectRows.map((r) => r.ProjectID),
            };
        } catch (err) {
            if (seq !== this.policyProjectLoadSeq || !UUIDsEqual(this.PolicyEntity?.ID, expectedPolicyId)) {
                return;
            }
            const msg = err instanceof Error ? err.message : 'Failed to load policy project restrictions.';
            this.showBanner('error', msg);
        } finally {
            if (seq === this.policyProjectLoadSeq) {
                this.cdr.markForCheck();
            }
        }
    }

    public get FilteredAccessibleProjects(): MJProjectEntity[] {
        const q = this.ProjectScopeFilterText.trim().toLowerCase();
        if (!q) {
            return this.AccessibleProjects;
        }
        return this.AccessibleProjects.filter(
            (p) =>
                p.Name.toLowerCase().includes(q) ||
                (p.Description ?? '').toLowerCase().includes(q),
        );
    }

    public SetProjectScopeMode(mode: MJAIAgentUserPolicyEntity['ProjectScopeMode']): void {
        if (this.DraftPolicy.ProjectScopeMode === mode) {
            return;
        }
        this.DraftPolicy = {
            ...this.DraftPolicy,
            ProjectScopeMode: mode,
        };
        this.MarkPolicyDirty();
    }

    public IsProjectInScopeList(projectId: string): boolean {
        return (this.DraftPolicy.ProjectScopeProjectIDs ?? []).some((id) => UUIDsEqual(id, projectId));
    }

    public ToggleProjectInScopeList(projectId: string): void {
        const current = this.DraftPolicy.ProjectScopeProjectIDs ?? [];
        const exists = current.some((id) => UUIDsEqual(id, projectId));
        const next = exists
            ? current.filter((id) => !UUIDsEqual(id, projectId))
            : [...current, projectId];
        this.DraftPolicy = {
            ...this.DraftPolicy,
            ProjectScopeProjectIDs: next,
        };
        this.MarkPolicyDirty();
    }

    public OnProjectScopeFilterInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.ProjectScopeFilterText = event.target.value;
            this.cdr.markForCheck();
        }
    }

    private async persistPolicyProjectScopeRows(
        policyId: string,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const provider = this.ProviderToUse;
        const user = provider.CurrentUser;
        const desiredIds =
            this.DraftPolicy.ProjectScopeMode === 'All'
                ? []
                : [...new UUIDSet(this.DraftPolicy.ProjectScopeProjectIDs ?? [])];
        const desiredSet = new UUIDSet(desiredIds);
        const ownedRows = this.PolicyProjectRows.filter((r) => UUIDsEqual(r.AIAgentUserPolicyID, policyId));
        const existingSet = new UUIDSet(ownedRows.map((r) => r.ProjectID));

        const errors: string[] = [];
        const nextRows: MJAIAgentUserPolicyProjectEntity[] = [];
        for (const row of ownedRows) {
            if (!desiredSet.Has(row.ProjectID)) {
                const deleted = await row.Delete();
                if (!deleted) {
                    errors.push(row.LatestResult?.CompleteMessage || `Failed to remove project '${row.ProjectID}' from scope.`);
                    nextRows.push(row);
                }
            } else {
                nextRows.push(row);
            }
        }
        for (const projId of desiredIds) {
            if (!existingSet.Has(projId)) {
                const created = await provider.GetEntityObject<MJAIAgentUserPolicyProjectEntity>(
                    'MJ: AI Agent User Policy Projects',
                    user,
                );
                created.NewRecord();
                created.AIAgentUserPolicyID = policyId;
                created.ProjectID = projId;
                const saved = await created.Save();
                if (saved) {
                    nextRows.push(created);
                } else {
                    errors.push(created.LatestResult?.CompleteMessage || `Failed to add project '${projId}' to scope.`);
                }
            }
        }
        this.PolicyProjectRows = nextRows;
        return errors.length === 0
            ? { Success: true }
            : { Success: false, ErrorMessage: errors.join(' ') };
    }

    private syncPersonaDraftFromCache(): void {
        try {
            const engine = this.aiEngine;
            this.ActivePersonas = [...(engine.Personas ?? [])]
                .filter((p) => p.IsActive !== false)
                .sort((a, b) => a.Name.localeCompare(b.Name));
            const derived = this.SelectedDerivedAgentEntity;
            if (!derived) {
                this.DraftPersonaId = null;
                this.DraftTone = '';
                this.DraftSpeakingStyle = '';
                this.DraftAdditionalInstructions = '';
                return;
            }
            const resolved = engine.ResolveAgentPersona(derived.ID);
            this.DraftPersonaId = resolved?.Persona?.ID ?? null;
            this.DraftTone = resolved?.Tone ?? '';
            this.DraftSpeakingStyle = resolved?.SpeakingStyle ?? '';
            this.DraftAdditionalInstructions = derived.AdditionalInstructions ?? '';
        } catch {
            // Safe no-op in minimal unit test harnesses
        }
    }

    public async LoadAdminPolicySizeAudit(): Promise<void> {
        const targetAgentId = this.SelectedAgentID ?? this.chiefOfStaffAgentId;
        if (!targetAgentId || !this.IsAdminUser || this.IsLoadingPolicySizeAudit) {
            return;
        }
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        if (!rv || typeof rv.RunView !== 'function') {
            return;
        }
        this.IsLoadingPolicySizeAudit = true;
        this.cdr.markForCheck();
        try {
            const res = await rv.RunView<MJAIAgentUserPolicyEntity>({
                EntityName: 'MJ: AI Agent User Policies',
                ExtraFilter: `AgentID='${EscapeSQLString(targetAgentId)}'`,
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: 200,
                ResultType: 'entity_object',
            });
            if (res.Success) {
                this.AdminPolicySizeRows = res.Results.map((p) => {
                    const report = EvaluateInstructionsOverrideSize(
                        p.InstructionsOverride,
                        this.InstructionsWarningThreshold,
                    );
                    return {
                        PolicyID: p.ID,
                        UserName: p.User || p.UserID,
                        Status: p.Status,
                        Length: report.Length,
                        ExceedsThreshold: report.ExceedsThreshold,
                    };
                }).sort((a, b) => b.Length - a.Length);
            }
        } finally {
            this.IsLoadingPolicySizeAudit = false;
            this.cdr.markForCheck();
        }
    }

    public OpenAuditPolicyRecord(policyId: string): void {
        this.navigationService.OpenEntityRecord(
            'MJ: AI Agent User Policies',
            CompositeKey.FromID(policyId),
        );
    }

    protected override HasUnsavedPageEdits(): boolean {
        return this.PolicyDirty || this.PersonaDirty;
    }

    protected override IsPageSaveInFlight(): boolean {
        return this.IsSavingPolicy || this.IsSavingPersona;
    }

    protected override ResetUnsavedPageEdits(): void {
        this.PolicyDirty = false;
        this.PersonaDirty = false;
    }

    public OpenPolicyEntityRecord(): void {
        if (this.PolicyEntity) {
            this.navigationService.OpenEntityRecord(
                'MJ: AI Agent User Policies',
                CompositeKey.FromID(this.PolicyEntity.ID),
            );
        }
    }

    public MarkPolicyDirty(): void {
        this.PolicyDirty = true;
        this.cdr.markForCheck();
    }

    public SetCoordinationMode(mode: PolicyCoordinationModeValue): void {
        this.DraftPolicy.CoordinationMode = mode;
        this.MarkPolicyDirty();
    }

    public SetPolicyStatus(status: PolicyStatusValue): void {
        this.DraftPolicy.Status = status;
        this.MarkPolicyDirty();
    }

    public ToggleAllowInboxOrganization(): void {
        this.DraftAllowInboxOrganization = !this.DraftAllowInboxOrganization;
        this.MarkPolicyDirty();
    }

    public ToggleApprovalGuardrail(
        field:
            | 'AllowInterAgentCoordination'
            | 'RequireApprovalForExternalComms'
            | 'RequireApprovalForFinancials'
            | 'RequireApprovalForDestructiveActions',
    ): void {
        this.DraftPolicy[field] = !this.DraftPolicy[field];
        this.MarkPolicyDirty();
    }

    public OnDisplayNameInput(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.DraftPolicy.DisplayNameOverride = event.target.value;
            this.MarkPolicyDirty();
        }
    }

    public OnThresholdInputEvent(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.OnThresholdInput(event.target.value);
        }
    }

    public OnInstructionsOverrideInput(event: Event): void {
        if (event.target instanceof HTMLTextAreaElement) {
            this.DraftPolicy.InstructionsOverride = event.target.value;
            this.MarkPolicyDirty();
        }
    }

    public OnThresholdInput(rawValue: string): void {
        const trimmed = rawValue.trim();
        if (!trimmed) {
            this.DraftPolicy.AutoApproveAmountThreshold = null;
        } else {
            const parsed = Number(trimmed);
            if (Number.isFinite(parsed) && parsed >= 0) {
                this.DraftPolicy.AutoApproveAmountThreshold = parsed;
            }
        }
        this.MarkPolicyDirty();
    }

    public get ActivePolicySettingsSchema(): AgentUserPolicySettingsSchema | null {
        return this.SelectedAgentUserPolicySettingsSchema;
    }

    public get PolicySettingGroups(): AgentUserPolicySettingsGroup[] {
        return GroupAgentUserPolicySettings(this.ActivePolicySettingsSchema);
    }

    public get HasAgentSpecificPolicySettings(): boolean {
        return (this.ActivePolicySettingsSchema?.settings.length ?? 0) > 0;
    }

    public get CustomizedPolicySettingCount(): number {
        const schema = this.ActivePolicySettingsSchema;
        if (!schema || schema.settings.length === 0) {
            return 0;
        }
        return schema.settings.filter((def) => this.IsAgentSettingCustomized(def)).length;
    }

    public get ShowChannelsSection(): boolean {
        return HasVisibleChannelPolicyFields(this.ActivePolicySettingsSchema);
    }

    public get ShowGuardrailsSection(): boolean {
        return HasVisibleGuardrailPolicyFields(this.ActivePolicySettingsSchema);
    }

    public IsStandardFieldVisible(field: AgentUserPolicyStandardFieldKey): boolean {
        return IsStandardPolicyFieldVisible(this.ActivePolicySettingsSchema, field);
    }

    public GetAgentSettingValue(def: AgentUserPolicySettingDefinition): AgentUserPolicySettingValue {
        const settingsMap = this.DraftPolicy.UserPolicySettings ?? {};
        if (Object.prototype.hasOwnProperty.call(settingsMap, def.key)) {
            return settingsMap[def.key];
        }
        const effective = ResolveEffectiveAgentUserPolicySettings({ settings: [def] }, null, { Strict: true });
        return effective[def.key] ?? null;
    }

    public IsAgentSettingCustomized(def: AgentUserPolicySettingDefinition): boolean {
        return IsAgentUserPolicySettingCustomized(def, this.GetAgentSettingValue(def));
    }

    public GetGroupCustomizedCount(group: AgentUserPolicySettingsGroup): number {
        return group.Settings.filter((def) => this.IsAgentSettingCustomized(def)).length;
    }

    public GetAgentSettingError(key: string): string | null {
        return this.PolicySettingValidationErrors[key] ?? null;
    }

    public ToggleAgentBooleanSetting(def: AgentUserPolicySettingDefinition): void {
        const current = Boolean(this.GetAgentSettingValue(def));
        this.setAgentSettingDraftValue(def.key, !current);
    }

    public SetAgentEnumSetting(def: AgentUserPolicySettingDefinition, value: unknown): void {
        if (typeof value === 'string') {
            this.setAgentSettingDraftValue(def.key, value);
        }
    }

    public OnAgentNumberSettingInput(def: AgentUserPolicySettingDefinition, event: Event): void {
        if (!(event.target instanceof HTMLInputElement)) {
            return;
        }
        const trimmed = event.target.value.trim();
        if (trimmed.length === 0) {
            this.setAgentSettingDraftValue(def.key, null);
            return;
        }
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
            this.setAgentSettingDraftValue(def.key, parsed);
        }
    }

    public OnAgentStringSettingInput(def: AgentUserPolicySettingDefinition, event: Event): void {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
            this.setAgentSettingDraftValue(def.key, event.target.value);
        }
    }

    public ResetAgentSettingToDefault(def: AgentUserPolicySettingDefinition): void {
        const effective = ResolveEffectiveAgentUserPolicySettings({ settings: [def] }, null, { Strict: true });
        this.setAgentSettingDraftValue(def.key, effective[def.key] ?? null);
    }

    public ResetGroupSettingsToDefaults(group: AgentUserPolicySettingsGroup): void {
        const defaults = ResolveEffectiveAgentUserPolicySettings({ settings: group.Settings }, null, { Strict: true });
        const nextMap: Record<string, AgentUserPolicySettingValue> = {
            ...(this.DraftPolicy.UserPolicySettings ?? {}),
        };
        const nextErrors = { ...this.PolicySettingValidationErrors };
        for (const def of group.Settings) {
            nextMap[def.key] = defaults[def.key] ?? null;
            delete nextErrors[def.key];
        }
        this.DraftPolicy.UserPolicySettings = nextMap;
        this.PolicySettingValidationErrors = nextErrors;
        this.MarkPolicyDirty();
    }

    public ResetAllAgentSettingsToDefaults(): void {
        const schema = this.ActivePolicySettingsSchema;
        if (!schema || schema.settings.length === 0) {
            return;
        }
        this.DraftPolicy.UserPolicySettings = ResolveEffectiveAgentUserPolicySettings(schema, null, { Strict: true });
        this.PolicySettingValidationErrors = {};
        this.MarkPolicyDirty();
    }

    public GetAgentSettingStringLength(def: AgentUserPolicySettingDefinition): number {
        const val = this.GetAgentSettingValue(def);
        return typeof val === 'string' ? val.length : 0;
    }

    private setAgentSettingDraftValue(key: string, value: AgentUserPolicySettingValue): void {
        this.DraftPolicy.UserPolicySettings = {
            ...(this.DraftPolicy.UserPolicySettings ?? {}),
            [key]: value,
        };
        if (this.PolicySettingValidationErrors[key]) {
            const nextErrors = { ...this.PolicySettingValidationErrors };
            delete nextErrors[key];
            this.PolicySettingValidationErrors = nextErrors;
        }
        this.MarkPolicyDirty();
    }

    public ResetDraftPolicy(): void {
        this.DraftPolicy = {
            ...BuildPolicyDraftFromEntity(
                this.PolicyEntity,
                this.SelectedAgentName,
                this.ActivePolicySettingsSchema,
            ),
            ProjectScopeProjectIDs: this.PolicyProjectRows.map((r) => r.ProjectID),
        };
        this.DraftUntrustedSenders = BuildUntrustedSendersDraftFromChannelRows(this.PolicyChannelRows);
        this.DraftAllowInboxOrganization = BuildAllowInboxOrganizationFromChannelRows(this.PolicyChannelRows);
        this.PolicySettingValidationErrors = {};
        this.PolicyDirty = false;
        this.cdr.markForCheck();
    }

    public async SaveGovernancePolicy(): Promise<void> {
        if (this.IsSavingPolicy) {
            return;
        }
        const activeSchema = this.ActivePolicySettingsSchema;
        let normalizedSettings: Record<string, AgentUserPolicySettingValue> | null = null;
        if (activeSchema && activeSchema.settings.length > 0) {
            const validation = ValidateAgentUserPolicySettingsUpdate(
                activeSchema,
                this.DraftPolicy.UserPolicySettings ?? {},
            );
            if (!validation.Valid) {
                const errMap: Record<string, string> = {};
                for (const err of validation.Errors) {
                    if (err.Key) {
                        errMap[err.Key] = err.Message;
                    }
                }
                this.PolicySettingValidationErrors = errMap;
                this.showBanner('error', validation.Errors[0]?.Message ?? 'Please fix invalid agent settings before saving.');
                this.cdr.markForCheck();
                return;
            }
            normalizedSettings = validation.NormalizedValues;
        }

        this.PolicySettingValidationErrors = {};
        this.IsSavingPolicy = true;
        this.cdr.markForCheck();

        try {
            const targetAgentId = this.SelectedAgentID ?? this.chiefOfStaffAgentId;
            if (!targetAgentId) {
                throw new Error(`The "${this.SelectedAgentName}" agent id has not been resolved; reload the page.`);
            }
            let entity = this.PolicyEntity;
            if (entity && !UUIDsEqual(entity.AgentID, targetAgentId)) {
                throw new Error(
                    `Loaded policy record belongs to a different agent than "${this.SelectedAgentName}". Reload the page and try again.`,
                );
            }
            const isExistingPolicy = Boolean(entity && entity.ID);
            const priorPolicyDraft = entity
                ? BuildPolicyDraftFromEntity(entity, this.SelectedAgentName, activeSchema)
                : null;
            if (!entity) {
                entity = await this.ProviderToUse.GetEntityObject<MJAIAgentUserPolicyEntity>(
                    'MJ: AI Agent User Policies',
                    this.ProviderToUse.CurrentUser,
                );
                entity.NewRecord();
                entity.AgentID = targetAgentId;
                const currentUserId = this.ProviderToUse.CurrentUser?.ID;
                if (currentUserId) {
                    entity.UserID = currentUserId;
                }
            }

            entity.DisplayNameOverride =
                this.DraftPolicy.DisplayNameOverride.trim().length > 0
                    ? this.DraftPolicy.DisplayNameOverride.trim()
                    : null;
            entity.Status = this.DraftPolicy.Status;
            entity.OnboardingStatus = this.DraftPolicy.OnboardingStatus;
            entity.CoordinationMode = this.DraftPolicy.CoordinationMode;
            entity.DefaultDataAccessMode = this.DraftPolicy.DefaultDataAccessMode;
            entity.EmailChannelMode = this.DraftPolicy.EmailChannelMode;
            entity.CalendarChannelMode = this.DraftPolicy.CalendarChannelMode;
            entity.PhoneChannelMode = this.DraftPolicy.PhoneChannelMode;
            entity.MessagingChannelMode = this.DraftPolicy.MessagingChannelMode;
            entity.AllowInterAgentCoordination = this.DraftPolicy.AllowInterAgentCoordination;
            entity.RequireApprovalForExternalComms =
                this.DraftPolicy.RequireApprovalForExternalComms;
            entity.RequireApprovalForFinancials = this.DraftPolicy.RequireApprovalForFinancials;
            entity.RequireApprovalForDestructiveActions =
                this.DraftPolicy.RequireApprovalForDestructiveActions;
            entity.AutoApproveAmountThreshold = this.DraftPolicy.AutoApproveAmountThreshold;
            entity.InstructionsOverride =
                this.DraftPolicy.InstructionsOverride.trim().length > 0
                    ? this.DraftPolicy.InstructionsOverride.trim()
                    : null;
            entity.ProjectScopeMode = this.DraftPolicy.ProjectScopeMode ?? 'All';

            if (normalizedSettings !== null) {
                const updatedBag = BuildUpdatedAgentUserPolicySettingsBag(
                    entity.Settings ?? entity.SettingsObject ?? null,
                    normalizedSettings,
                );
                entity.Settings = updatedBag ? JSON.stringify(updatedBag) : null;
            }

            // For existing policies, persist channel policy rows BEFORE advancing the parent policy
            // record so a partial channel-row save failure leaves the parent un-advanced for clean retry.
            if (isExistingPolicy) {
                this.PolicyChannelRows = await PersistUntrustedSenderChannelPolicies({
                    provider: this.ProviderToUse,
                    policyId: entity.ID,
                    existingRows: this.PolicyChannelRows,
                    desiredDraft: this.DraftUntrustedSenders,
                    policyDraft: this.DraftPolicy,
                    priorPolicyDraft,
                    allowInboxOrganization: this.DraftAllowInboxOrganization,
                });
            }

            const saved = await entity.Save();
            if (saved) {
                this.PolicyEntity = entity;
                if (!isExistingPolicy) {
                    this.PolicyChannelRows = await PersistUntrustedSenderChannelPolicies({
                        provider: this.ProviderToUse,
                        policyId: entity.ID,
                        existingRows: this.PolicyChannelRows,
                        desiredDraft: this.DraftUntrustedSenders,
                        policyDraft: this.DraftPolicy,
                        priorPolicyDraft,
                        allowInboxOrganization: this.DraftAllowInboxOrganization,
                    });
                }
                const scopePersist = await this.persistPolicyProjectScopeRows(entity.ID);
                this.DraftUntrustedSenders = BuildUntrustedSendersDraftFromChannelRows(this.PolicyChannelRows);
                this.DraftAllowInboxOrganization = BuildAllowInboxOrganizationFromChannelRows(this.PolicyChannelRows);
                if (!scopePersist.Success) {
                    this.DraftPolicy = {
                        ...BuildPolicyDraftFromEntity(entity, this.SelectedAgentName, activeSchema),
                        ProjectScopeMode: this.DraftPolicy.ProjectScopeMode,
                        ProjectScopeProjectIDs: this.DraftPolicy.ProjectScopeProjectIDs,
                    };
                    this.PolicyDirty = true;
                    this.showBanner(
                        'error',
                        `Policy saved, but updating project access failed: ${scopePersist.ErrorMessage ?? 'Unknown error'}`,
                    );
                } else {
                    this.DraftPolicy = {
                        ...BuildPolicyDraftFromEntity(entity, this.SelectedAgentName, activeSchema),
                        ProjectScopeProjectIDs: this.PolicyProjectRows.map((r) => r.ProjectID),
                    };
                    this.PolicyDirty = false;
                    this.showBanner('success', `${this.SelectedAgentName} governance policy saved.`);
                }
                this.publishAgentContext();
            } else {
                const errText =
                    entity.LatestResult?.CompleteMessage ?? 'Failed to save governance policy.';
                this.showBanner('error', errText);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to save governance policy: ${msg}`);
        } finally {
            this.IsSavingPolicy = false;
            this.cdr.markForCheck();
        }
    }

    public ShowGuidedSetupWizard = false;
    public ShowSetupHelperPanel = false;

    protected override get SuppressChatOverlayForSurface(): boolean {
        return this.ShowSetupHelperPanel;
    }

    private cachedGuidedSetupSource: ReadonlyArray<SelectableGovernanceAgent> | null = null;
    private cachedGuidedSetupOptions: GuidedSetupAgentOption[] = [];

    public get GuidedSetupAgentOptions(): GuidedSetupAgentOption[] {
        if (this.cachedGuidedSetupSource === this.MyOwnedAgents) {
            return this.cachedGuidedSetupOptions;
        }
        this.cachedGuidedSetupSource = this.MyOwnedAgents;
        this.cachedGuidedSetupOptions = this.MyOwnedAgents.map((a) => {
            const full = this.GetAgentById(a.ID);
            return {
                ID: a.ID,
                Name: a.Name,
                EmailAddress: full?.EmailAddress ?? null,
                PhoneNumber: full?.PhoneNumber ?? null,
            };
        });
        return this.cachedGuidedSetupOptions;
    }

    public OpenGuidedSetupWizard(): void {
        this.ShowGuidedSetupWizard = true;
        this.cdr.markForCheck();
    }

    public CloseGuidedSetupWizard(): void {
        this.ShowGuidedSetupWizard = false;
        this.cdr.markForCheck();
    }

    public async OnGuidedSetupCompleted(result: GuidedSetupWizardSaveResult): Promise<void> {
        this.ShowGuidedSetupWizard = false;
        const currentUserId = this.ProviderToUse.CurrentUser?.ID ?? '';
        try {
            const agent = await this.ProviderToUse.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents');
            if (!(await agent.Load(result.AgentID))) {
                this.showBanner('error', 'Selected personal agent could not be loaded.');
                return;
            }
            if (!agent.OwnerUserID || !UUIDsEqual(agent.OwnerUserID, currentUserId)) {
                this.showBanner('error', 'You can only configure your own personal agent instances.');
                return;
            }
            let dirty = false;
            if (result.AgentName && result.AgentName !== agent.Name) {
                agent.Name = result.AgentName;
                dirty = true;
            }
            if (result.EmailAddress !== null && result.EmailAddress !== agent.EmailAddress) {
                agent.EmailAddress = result.EmailAddress;
                dirty = true;
            }
            if (dirty) {
                const saved = await agent.Save();
                if (!saved) {
                    this.showBanner('error', agent.LatestResult?.CompleteMessage ?? 'Failed to save agent setup changes.');
                    return;
                }
            }
            if (result.SelectedPresetKey) {
                const presetErr = await this.persistChannelPolicyRuleFromPreset(
                    agent.ID,
                    currentUserId,
                    result.SelectedPresetKey,
                );
                if (presetErr) {
                    this.showBanner('error', presetErr);
                    return;
                }
            }
            this.showBanner(
                'success',
                `Guided setup saved for ${result.AgentName}${result.EmailAddress ? ` (${result.EmailAddress})` : ''}.`,
            );
            await this.LoadChiefOfStaffData();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to save guided setup: ${msg}`);
        } finally {
            this.cdr.markForCheck();
        }
    }

    public ToggleSetupHelperPanel(): void {
        this.ShowSetupHelperPanel = !this.ShowSetupHelperPanel;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public CloseSetupHelperPanel(): void {
        this.ShowSetupHelperPanel = false;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public async OnSetupHelperApplyDraft(proposal: AgentSetupDraftProposal): Promise<void> {
        const currentUserId = this.ProviderToUse.CurrentUser?.ID ?? '';
        try {
            const agent = await this.ProviderToUse.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents');
            if (!(await agent.Load(proposal.TargetAgentID))) {
                this.showBanner('error', 'Target personal agent could not be loaded.');
                return;
            }
            if (!agent.OwnerUserID || !UUIDsEqual(agent.OwnerUserID, currentUserId)) {
                this.showBanner('error', 'Draft proposals can only be applied to your own personal agents.');
                return;
            }

            if (proposal.ProposalKind === 'email_address') {
                if (!proposal.ProposedEmailAddress) {
                    this.showBanner('error', 'Draft email proposal is missing an email address.');
                    return;
                }
                agent.EmailAddress = proposal.ProposedEmailAddress;
                const saved = await agent.Save();
                if (!saved) {
                    this.showBanner('error', agent.LatestResult?.CompleteMessage ?? 'Failed to save drafted email address.');
                    return;
                }
            } else if (proposal.ProposalKind === 'rule_preset') {
                const presetKey = proposal.ProposedPresetKey as AgentChannelPresetKey | null;
                if (!presetKey) {
                    this.showBanner('error', 'Draft rule preset proposal is missing PresetKey.');
                    return;
                }
                const err = await this.persistChannelPolicyRuleFromPreset(agent.ID, currentUserId, presetKey);
                if (err) {
                    this.showBanner('error', err);
                    return;
                }
            } else if (proposal.ProposalKind === 'custom_rule') {
                const err = await this.persistCustomChannelPolicyRule(agent.ID, currentUserId, proposal);
                if (err) {
                    this.showBanner('error', err);
                    return;
                }
            } else {
                this.showBanner('error', 'Unsupported draft proposal kind.');
                return;
            }

            await this.LoadChiefOfStaffData();
            this.showBanner('success', `Saved draft proposal for ${agent.Name}: ${proposal.PlainEnglishSummary}`);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.showBanner('error', `Failed to apply draft proposal: ${msg}`);
        } finally {
            this.cdr.markForCheck();
        }
    }

    private async ensureEmailPolicyChannelId(agentId: string, userId: string): Promise<{ ChannelID?: string; Error?: string }> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const emailBaseTypeRes = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Communication Base Message Types',
            Fields: ['ID'],
            ExtraFilter: "Type = 'Email'",
            MaxRows: 1,
            ResultType: 'simple',
        });
        const emailBaseTypeId = emailBaseTypeRes.Success ? emailBaseTypeRes.Results?.[0]?.ID : null;
        if (!emailBaseTypeId) {
            return { Error: 'Email communication base message type not found.' };
        }

        const policyRes = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Agent User Policies',
            Fields: ['ID'],
            ExtraFilter: `AgentID = '${EscapeSQLString(agentId)}' AND UserID = '${EscapeSQLString(userId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        });
        let policyId = policyRes.Success ? policyRes.Results?.[0]?.ID : null;
        if (!policyId) {
            const newPolicy = await this.ProviderToUse.GetEntityObject<MJAIAgentUserPolicyEntity>('MJ: AI Agent User Policies');
            newPolicy.NewRecord();
            newPolicy.AgentID = agentId;
            newPolicy.UserID = userId;
            newPolicy.Status = 'Active';
            newPolicy.RequireApprovalForExternalComms = true;
            if (!(await newPolicy.Save())) {
                return { Error: newPolicy.LatestResult?.CompleteMessage ?? 'Failed to create agent user policy.' };
            }
            policyId = newPolicy.ID;
        }

        const chRes = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Agent User Policy Communication Channels',
            Fields: ['ID'],
            ExtraFilter: `AgentUserPolicyID = '${EscapeSQLString(policyId)}' AND CommunicationBaseMessageTypeID = '${EscapeSQLString(emailBaseTypeId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        });
        let channelId = chRes.Success ? chRes.Results?.[0]?.ID : null;
        if (!channelId) {
            const newCh = await this.ProviderToUse.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
            );
            newCh.NewRecord();
            newCh.AgentUserPolicyID = policyId;
            newCh.CommunicationBaseMessageTypeID = emailBaseTypeId;
            newCh.Mode = 'Draft Only';
            if (!(await newCh.Save())) {
                return { Error: newCh.LatestResult?.CompleteMessage ?? 'Failed to create email channel policy.' };
            }
            channelId = newCh.ID;
        }
        return { ChannelID: channelId };
    }

    private async persistChannelPolicyRuleFromPreset(
        agentId: string,
        userId: string,
        presetKey: AgentChannelPresetKey,
    ): Promise<string | null> {
        const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === presetKey);
        if (!preset) {
            return `Unknown starter preset '${presetKey}'.`;
        }
        const ch = await this.ensureEmailPolicyChannelId(agentId, userId);
        if (!ch.ChannelID) return ch.Error ?? 'Failed to resolve email policy channel.';

        const rule = await this.ProviderToUse.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
            'MJ: AI Agent Channel Policy Rules',
        );
        rule.NewRecord();
        rule.AgentUserPolicyCommunicationChannelID = ch.ChannelID;
        rule.Name = preset.Title;
        rule.Description = preset.Subtitle;
        rule.RuleOrder = 100;
        rule.IsActive = true;
        rule.FilterJSON = preset.FilterJSON;
        rule.AllowedActionIDsJSON = preset.AllowedActionIDsJSON;
        rule.BoundActionParamsJSON = preset.BoundActionParamsJSON ?? null;
        rule.RequiresApproval = preset.RequiresApproval;
        rule.AllowExternalSend = preset.AllowExternalSend;
        rule.MaxAgentTurnsPerThread = preset.MaxAgentTurnsPerThread;
        rule.MaxRepliesPerThreadPerHour = preset.MaxRepliesPerThreadPerHour;
        rule.DailySpendCapUSD = preset.DefaultDailySpendCapUSD;
        rule.IsolationMode = preset.IsolationMode;
        rule.PresetKey = preset.PresetKey;
        return (await rule.Save()) ? null : (rule.LatestResult?.CompleteMessage ?? 'Failed to save starter channel rule.');
    }

    private async persistCustomChannelPolicyRule(
        agentId: string,
        userId: string,
        proposal: AgentSetupDraftProposal,
    ): Promise<string | null> {
        if (!proposal.ProposedFilterJSON) {
            return 'Custom rule draft is missing FilterJSON.';
        }
        const ch = await this.ensureEmailPolicyChannelId(agentId, userId);
        if (!ch.ChannelID) return ch.Error ?? 'Failed to resolve email policy channel.';

        const rule = await this.ProviderToUse.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
            'MJ: AI Agent Channel Policy Rules',
        );
        rule.NewRecord();
        rule.AgentUserPolicyCommunicationChannelID = ch.ChannelID;
        rule.Name = proposal.ProposedRuleName || 'Custom Channel Rule';
        rule.Description = proposal.PlainEnglishSummary;
        rule.RuleOrder = 100;
        rule.IsActive = true;
        rule.FilterJSON = proposal.ProposedFilterJSON;
        rule.AllowedActionIDsJSON = proposal.ProposedAllowedActionIDsJSON ?? '[]';
        rule.RequiresApproval = proposal.ProposedRequiresApproval ?? true;
        rule.AllowExternalSend = proposal.ProposedAllowExternalSend ?? false;
        rule.IsolationMode = 'CleanContext';
        return (await rule.Save()) ? null : (rule.LatestResult?.CompleteMessage ?? 'Failed to save custom channel rule.');
    }

    public OpenMyConnectedAccountsApp(): void {
        const app = this.ProviderToUse.Applications.find(
            (a) => a.Name.trim().toLowerCase() === 'my connected accounts'
        );
        void this.navigationService.OpenNavItemByName('Connected Accounts', undefined, app?.ID);
    }
}

export function LoadChiefOfStaffGovernance(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
