import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
    inject,
} from '@angular/core';
import { IMetadataProvider, Metadata, RunView, type FilterOperator } from '@memberjunction/core';
import {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID,
    AGENT_CHANNEL_RULE_PRESETS,
    AGENT_INBOX_ORG_POLICY_SETTING_NAME,
    BuildColleagueFreeBusyBoundParamsJSON,
    BuildCompositeFilterFromRows,
    CHANNEL_RULE_FILTER_FIELD_SPECS,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    ParseAgentInboxOrgPolicyConfig,
    ParseCompositeFilterToRows,
    RunChannelPolicySimulation,
    type AgentChannelPresetKey,
    type BuiltCompositeFilterResult,
    type ChannelPolicyRuleDefinition,
    type ChannelPolicySimulationPreview,
    type ChannelRuleFilterConditionRow,
    type ChannelRuleFilterFieldSpec,
    type SampleChannelMessageInput,
} from '@memberjunction/ai-core-plus';

const MAX_LOADED_CHANNEL_RULES = 200; // Caps single-view rule load while flagging truncation cleanly

interface SimulatorScenarioPreset {
    readonly Key: string;
    readonly Label: string;
    readonly Icon: string;
    readonly BuildSample: (
        ownerEmail: string,
        firstColleagueDomain: string,
        persistedExternalMode: 'None' | 'PoliteDecline',
    ) => SampleChannelMessageInput;
}

const SIMULATOR_SCENARIOS: ReadonlyArray<SimulatorScenarioPreset> = [
    {
        Key: 'owner-private',
        Label: 'Owner alone',
        Icon: 'fa-user-check',
        BuildSample: (ownerEmail, _dom, mode) => ({
            SenderEmail: ownerEmail || 'owner@example.org',
            Channel: 'Email',
            SenderAuthVerified: true,
            IsOwnerAndAgentOnly: true,
            HasExternalParticipants: false,
            HasQuotedOrForwardedText: false,
            HasAttachments: false,
            UnmatchedExternalMode: mode,
        }),
    },
    {
        Key: 'owner-forwarded',
        Label: 'Owner forwarded',
        Icon: 'fa-share',
        BuildSample: (ownerEmail, _dom, mode) => ({
            SenderEmail: ownerEmail || 'owner@example.org',
            Channel: 'Email',
            SenderAuthVerified: true,
            IsOwnerAndAgentOnly: true,
            HasExternalParticipants: false,
            HasQuotedOrForwardedText: true,
            HasAttachments: false,
            UnmatchedExternalMode: mode,
        }),
    },
    {
        Key: 'colleague-freebusy',
        Label: 'Colleague free/busy',
        Icon: 'fa-calendar-check',
        BuildSample: (_ownerEmail, colleagueDomain, mode) => ({
            SenderEmail: `colleague@${colleagueDomain || 'team.example.org'}`,
            Channel: 'Email',
            SenderAuthVerified: true,
            IsOwnerAndAgentOnly: false,
            HasExternalParticipants: false,
            HasQuotedOrForwardedText: false,
            HasAttachments: false,
            UnmatchedExternalMode: mode,
        }),
    },
    {
        Key: 'external-verified',
        Label: 'External (DKIM OK)',
        Icon: 'fa-envelope-open-text',
        BuildSample: () => ({
            SenderEmail: 'prospect@external.example.org',
            Channel: 'Email',
            SenderAuthVerified: true,
            IsOwnerAndAgentOnly: false,
            HasExternalParticipants: true,
            HasQuotedOrForwardedText: false,
            HasAttachments: false,
            UnmatchedExternalMode: 'PoliteDecline',
        }),
    },
    {
        Key: 'spoofed-unauth',
        Label: 'Spoofed / Unverified',
        Icon: 'fa-shield-exclamation',
        BuildSample: (ownerEmail) => ({
            SenderEmail: ownerEmail || 'owner@example.org',
            Channel: 'Email',
            SenderAuthVerified: false,
            IsOwnerAndAgentOnly: true,
            HasExternalParticipants: false,
            HasQuotedOrForwardedText: false,
            HasAttachments: false,
            UnmatchedExternalMode: 'PoliteDecline',
        }),
    },
];

@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-rule-builder-simulator',
    templateUrl: './chief-of-staff-rule-builder-simulator.component.html',
    styleUrls: ['./chief-of-staff-rule-builder-simulator.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffRuleBuilderSimulatorComponent implements OnChanges {
    private readonly cdr = inject(ChangeDetectorRef);
    private rowSeq = 1;
    private loadGen = 0;

    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public IsOwnedDerived = false;
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;
    @Input() public PolicyChannelRows: ReadonlyArray<MJAIAgentUserPolicyCommunicationChannelEntity> = [];

    @Output() public RulesChanged = new EventEmitter<void>();
    @Output() public BannerMessage = new EventEmitter<{ Style: 'success' | 'error' | 'info'; Text: string }>();

    public readonly FieldSpecs: ReadonlyArray<ChannelRuleFilterFieldSpec> = CHANNEL_RULE_FILTER_FIELD_SPECS;
    public readonly Scenarios: ReadonlyArray<SimulatorScenarioPreset> = SIMULATOR_SCENARIOS;
    public readonly Presets = AGENT_CHANNEL_RULE_PRESETS;

    // ── Loaded state ──
    public IsLoading = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public RulesTruncated = false;
    public TogglingRuleID: string | null = null;
    public ExistingRules: MJAIAgentChannelPolicyRuleEntity[] = [];
    public ConfiguredColleagueDomains: string[] = [];
    public PersistedExternalReplyMode: 'None' | 'PoliteDecline' = 'None';

    // ── Complete Draft Rule Definition (shared verbatim between simulation & save!) ──
    public DraftRuleName = "Colleagues — check when I'm free";
    public DraftDescription = 'Authenticated colleagues on configured org domains can check calendar free/busy slots in Clean Context.';
    public DraftPresetKey: AgentChannelPresetKey | null = 'colleague-free-busy';
    public DraftAllowedActionIDsJSON: string | null = JSON.stringify([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]);
    public DraftBoundActionParamsJSON: string | null = BuildColleagueFreeBusyBoundParamsJSON();
    public DraftMaxAgentTurnsPerThread = 2;
    public DraftMaxRepliesPerThreadPerHour = 4;
    public DraftPoliteDeclineEnabled = false;
    public HasUnsupportedNestedFilter = false;
    public FilterLogic: 'and' | 'or' = 'and';
    public FilterRows: ChannelRuleFilterConditionRow[] = [
        { RowID: 'init-1', Field: 'Sender.IsColleague', Operator: 'eq', Value: true },
        { RowID: 'init-2', Field: 'Sender.IsAuthenticated', Operator: 'eq', Value: true },
        { RowID: 'init-3', Field: 'Message.HasQuotedOrForwardedText', Operator: 'eq', Value: false },
    ];
    public LockCalendarFreeBusyOnly = true;
    public IsolationMode: 'CleanContext' | 'HomeThread' = 'CleanContext';
    public RequiresApproval = true;
    public DailySpendCapUSD = 2.0;
    public BuiltFilter: BuiltCompositeFilterResult = BuildCompositeFilterFromRows('and', this.FilterRows);

    // ── Live Sample-Message Simulator state ──
    public ActiveScenarioKey = 'colleague-freebusy';
    public IncludeUnsavedDraftInSim = true;
    public SimSenderEmail = 'colleague@team.example.org';
    public SimChannel: 'Email' | 'SMS' = 'Email';
    public SimSenderAuthVerified = true;
    public SimIsOwnerAndAgentOnly = false;
    public SimHasExternalParticipants = false;
    public SimHasQuotedOrForwardedText = false;
    public SimHasAttachments = false;
    public SimUnmatchedExternalMode: 'None' | 'PoliteDecline' = 'None';
    public IsHypotheticalExternalModeOverride = false;
    public SimOverrideColleagueDomainsText = '';
    public SimulationResult: ChannelPolicySimulationPreview | null = null;

    private get providerToUse(): IMetadataProvider {
        return this.Provider ?? Metadata.Provider;
    }

    private get ownerEmail(): string {
        return (this.providerToUse.CurrentUser?.Email ?? '').trim().toLowerCase();
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['AgentID'] || changes['Provider']) {
            // Clear all stale agent-specific state, sender, external mode, and overrides on identity switch
            this.ExistingRules = [];
            this.ConfiguredColleagueDomains = [];
            this.PersistedExternalReplyMode = 'None';
            this.SimUnmatchedExternalMode = 'None';
            this.SimSenderEmail = 'colleague@team.example.org';
            this.SimOverrideColleagueDomainsText = '';
            this.LoadError = null;
            this.RulesTruncated = false;
            this.IsHypotheticalExternalModeOverride = false;
            this.SimulationResult = null;
        }
        if (changes['AgentID'] || changes['Provider'] || changes['PolicyChannelRows']) {
            void this.loadRulesAndOrgPolicy();
        }
    }

    public async Refresh(): Promise<void> {
        await this.loadRulesAndOrgPolicy();
    }

    public LoadPresetIntoBuilder(presetKey: AgentChannelPresetKey): void {
        const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === presetKey);
        if (!preset) return;
        this.DraftRuleName = preset.Title;
        this.DraftDescription = preset.Subtitle;
        this.DraftPresetKey = preset.PresetKey;
        this.DraftAllowedActionIDsJSON = preset.AllowedActionIDsJSON;
        this.DraftBoundActionParamsJSON = preset.BoundActionParamsJSON ?? null;
        this.DraftMaxAgentTurnsPerThread = preset.MaxAgentTurnsPerThread;
        this.DraftMaxRepliesPerThreadPerHour = preset.MaxRepliesPerThreadPerHour;
        this.DraftPoliteDeclineEnabled = Boolean(preset.PoliteDeclineEnabled);

        const parsed = ParseCompositeFilterToRows(preset.FilterJSON);
        this.HasUnsupportedNestedFilter = parsed.IsComplexNested;
        this.FilterLogic = parsed.Logic;
        this.FilterRows =
            parsed.Rows.length > 0
                ? parsed.Rows.map((r) => ({ ...r, RowID: `row-${++this.rowSeq}` }))
                : [{ RowID: `row-${++this.rowSeq}`, Field: 'Sender.IsAuthenticated', Operator: 'eq', Value: true }];
        this.LockCalendarFreeBusyOnly = Boolean(preset.BoundActionParamsJSON?.includes('GetFreeBusy'));
        this.IsolationMode = preset.IsolationMode;
        this.RequiresApproval = preset.RequiresApproval;
        this.DailySpendCapUSD = preset.DefaultDailySpendCapUSD;
        if (this.DraftPoliteDeclineEnabled) {
            this.SimUnmatchedExternalMode = 'PoliteDecline';
            this.IsHypotheticalExternalModeOverride = this.PersistedExternalReplyMode !== 'PoliteDecline';
        }
        this.recomputeFilterAndSimulation();
    }

    public SetFilterLogic(logic: 'and' | 'or'): void {
        if (logic === this.FilterLogic) return;
        this.FilterLogic = logic;
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        this.recomputeFilterAndSimulation();
    }

    public AddConditionRow(): void {
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        this.FilterRows = [
            ...this.FilterRows,
            {
                RowID: `row-${++this.rowSeq}`,
                Field: 'Sender.IsAuthenticated',
                Operator: 'eq',
                Value: true,
            },
        ];
        this.recomputeFilterAndSimulation();
    }

    public RemoveConditionRow(rowId: string): void {
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        this.FilterRows = this.FilterRows.filter((r) => r.RowID !== rowId);
        this.recomputeFilterAndSimulation();
    }

    public OnRowFieldChange(rowId: string, field: string): void {
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        const spec = this.GetFieldSpec(field);
        this.FilterRows = this.FilterRows.map((r) =>
            r.RowID === rowId
                ? {
                      ...r,
                      Field: field,
                      Operator: spec.AllowedOperators[0] ?? 'eq',
                      Value: spec.DefaultValue,
                  }
                : r,
        );
        this.recomputeFilterAndSimulation();
    }

    public OnRowOperatorChange(rowId: string, op: FilterOperator): void {
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        this.FilterRows = this.FilterRows.map((r) => (r.RowID === rowId ? { ...r, Operator: op } : r));
        this.recomputeFilterAndSimulation();
    }

    public OnRowValueChange(rowId: string, raw: string | boolean): void {
        this.HasUnsupportedNestedFilter = false;
        this.DraftPresetKey = null;
        this.DraftPoliteDeclineEnabled = false;
        const row = this.FilterRows.find((r) => r.RowID === rowId);
        if (!row) return;
        const spec = this.GetFieldSpec(row.Field);
        const val: string | boolean =
            spec.ValueType === 'boolean' ? raw === true || String(raw) === 'true' : String(raw ?? '');
        this.FilterRows = this.FilterRows.map((r) => (r.RowID === rowId ? { ...r, Value: val } : r));
        this.recomputeFilterAndSimulation();
    }

    public OnLockCalendarFreeBusyToggle(enabled: boolean): void {
        this.LockCalendarFreeBusyOnly = enabled;
        this.DraftPresetKey = enabled ? 'colleague-free-busy' : null;
        this.DraftAllowedActionIDsJSON = enabled
            ? JSON.stringify([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID])
            : '[]';
        this.DraftBoundActionParamsJSON = enabled ? BuildColleagueFreeBusyBoundParamsJSON() : null;
        this.recomputeFilterAndSimulation();
    }

    public GetFieldSpec(field: string): ChannelRuleFilterFieldSpec {
        return this.FieldSpecs.find((s) => s.Field === field) ?? this.FieldSpecs[0];
    }

    public OnBuilderOptionChanged(): void {
        this.recomputeFilterAndSimulation();
    }

    public ApplyScenario(scenarioKey: string): void {
        const scenario = this.Scenarios.find((s) => s.Key === scenarioKey);
        if (!scenario) return;
        this.ActiveScenarioKey = scenarioKey;
        const effectiveDomains = this.effectiveColleagueDomains();
        const sample = scenario.BuildSample(
            this.ownerEmail,
            effectiveDomains[0] ?? '',
            this.PersistedExternalReplyMode,
        );
        this.SimSenderEmail = sample.SenderEmail;
        this.SimChannel = sample.Channel;
        this.SimSenderAuthVerified = sample.SenderAuthVerified;
        this.SimIsOwnerAndAgentOnly = sample.IsOwnerAndAgentOnly;
        this.SimHasExternalParticipants = sample.HasExternalParticipants;
        this.SimHasQuotedOrForwardedText = sample.HasQuotedOrForwardedText;
        this.SimHasAttachments = sample.HasAttachments;
        this.SimUnmatchedExternalMode = sample.UnmatchedExternalMode ?? this.PersistedExternalReplyMode;
        this.IsHypotheticalExternalModeOverride =
            this.SimUnmatchedExternalMode !== this.PersistedExternalReplyMode;
        this.recomputeFilterAndSimulation();
    }

    public OnSimulatorInputChanged(): void {
        this.ActiveScenarioKey = 'custom';
        this.IsHypotheticalExternalModeOverride =
            this.SimUnmatchedExternalMode !== this.PersistedExternalReplyMode;
        this.recomputeFilterAndSimulation();
    }

    public async SaveCustomRule(): Promise<void> {
        if (this.IsSaving || this.IsLoading || !this.AgentID || !this.IsOwnedDerived) return;
        this.recomputeFilterAndSimulation();
        if (this.HasUnsupportedNestedFilter) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: 'This preset uses nested OR/AND logic that cannot be edited as a flat condition list. Apply it from Simple Overview or clear and build flat conditions.',
            });
            return;
        }
        if (!this.BuiltFilter.Valid) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: this.BuiltFilter.Errors[0] ?? 'Fix filter validation errors before saving.',
            });
            return;
        }
        const name = this.DraftRuleName.trim();
        if (!name) {
            this.BannerMessage.emit({ Style: 'error', Text: 'Enter a rule name before saving.' });
            return;
        }

        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const channelId = await this.ensureEmailChannelRowId();
            if (!channelId) {
                this.BannerMessage.emit({
                    Style: 'error',
                    Text: 'Could not resolve an active Email channel policy for this agent.',
                });
                return;
            }
            const draftDef = this.buildDraftRuleDefinition();
            const rule = await this.providerToUse.GetEntityObject<MJAIAgentChannelPolicyRuleEntity>(
                'MJ: AI Agent Channel Policy Rules',
                this.providerToUse.CurrentUser,
            );
            rule.NewRecord();
            rule.AgentUserPolicyCommunicationChannelID = channelId;
            rule.Name = draftDef.Name;
            rule.Description = this.DraftDescription.trim() || null;
            rule.RuleOrder = draftDef.RuleOrder;
            rule.IsActive = true;
            rule.FilterJSON = draftDef.FilterJSON;
            rule.AllowedActionIDsJSON = draftDef.AllowedActionIDsJSON ?? '[]';
            rule.AllowedSubAgentIDsJSON = draftDef.AllowedSubAgentIDsJSON ?? '[]';
            rule.AllowedSkillIDsJSON = draftDef.AllowedSkillIDsJSON ?? '[]';
            rule.BoundActionParamsJSON = draftDef.BoundActionParamsJSON ?? null;
            rule.RequiresApproval = draftDef.RequiresApproval;
            rule.AllowExternalSend = false;
            rule.IsolationMode = draftDef.IsolationMode;
            rule.MaxAgentTurnsPerThread = draftDef.MaxAgentTurnsPerThread ?? 2;
            rule.MaxRepliesPerThreadPerHour = draftDef.MaxRepliesPerThreadPerHour ?? 4;
            rule.DailySpendCapUSD = draftDef.DailySpendCapUSD ?? 0;
            rule.PresetKey = this.DraftPresetKey;

            const saved = await rule.Save();
            if (!saved) {
                this.BannerMessage.emit({
                    Style: 'error',
                    Text: rule.LatestResult?.CompleteMessage ?? 'Failed to save channel policy rule.',
                });
                return;
            }

            this.BannerMessage.emit({ Style: 'success', Text: `Saved channel policy rule "${draftDef.Name}".` });
            await this.loadRulesAndOrgPolicy();
            this.RulesChanged.emit();
        } catch (err) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: err instanceof Error ? err.message : 'Unexpected error while saving rule.',
            });
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async ToggleRuleActive(rule: MJAIAgentChannelPolicyRuleEntity): Promise<void> {
        if (!this.IsOwnedDerived || this.TogglingRuleID) return;
        const previousState = rule.IsActive;
        this.TogglingRuleID = rule.ID;
        rule.IsActive = !previousState;
        this.cdr.markForCheck();
        try {
            const ok = await rule.Save();
            if (!ok) {
                rule.IsActive = previousState;
                this.BannerMessage.emit({
                    Style: 'error',
                    Text: rule.LatestResult?.CompleteMessage ?? 'Failed to update rule state.',
                });
            } else {
                this.RulesChanged.emit();
            }
        } catch (err) {
            rule.IsActive = previousState;
            this.BannerMessage.emit({
                Style: 'error',
                Text: err instanceof Error ? err.message : 'Unexpected error updating rule state.',
            });
        } finally {
            this.TogglingRuleID = null;
            this.recomputeFilterAndSimulation();
        }
    }

    public FormatActionLabel(actionId: string): string {
        if (UUIDsEqual(actionId, ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID)) {
            return 'Get My Calendar Events and Availability';
        }
        return actionId;
    }

    public FormatBoundParamsEntries(params: Record<string, unknown>): string {
        return Object.entries(params)
            .map(([k, v]) => `${k} = ${String(v)}`)
            .join(', ');
    }

    private effectiveColleagueDomains(): string[] {
        const override = this.SimOverrideColleagueDomainsText.trim();
        if (!override) return [...this.ConfiguredColleagueDomains];
        return override
            .split(',')
            .map((d) => d.trim().toLowerCase().replace(/^@+/, ''))
            .filter(Boolean);
    }

    /** Single shared draft-to-rule conversion used identically by simulation and SaveCustomRule. */
    private buildDraftRuleDefinition(): ChannelPolicyRuleDefinition {
        return {
            ID: '00000000-0000-4000-8000-000000000000',
            Name: this.DraftRuleName.trim() || 'Unsaved Draft Rule',
            RuleOrder: (this.ExistingRules.length + 1) * 10,
            IsActive: true,
            FilterJSON: this.BuiltFilter.FilterJSON,
            AllowedActionIDsJSON: this.DraftAllowedActionIDsJSON ?? '[]',
            AllowedSubAgentIDsJSON: '[]',
            AllowedSkillIDsJSON: '[]',
            BoundActionParamsJSON: this.DraftBoundActionParamsJSON,
            RequiresApproval: this.RequiresApproval,
            AllowExternalSend: false,
            MaxAgentTurnsPerThread: this.DraftMaxAgentTurnsPerThread,
            MaxRepliesPerThreadPerHour: this.DraftMaxRepliesPerThreadPerHour,
            DailySpendCapUSD: Math.max(0, Number(this.DailySpendCapUSD) || 0),
            IsolationMode: this.IsolationMode,
        };
    }

    private channelIdsForChannel(channel: 'Email' | 'SMS'): string[] {
        const targetTypeId =
            channel === 'SMS'
                ? COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS
                : COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL;
        return this.PolicyChannelRows.filter((c) =>
            UUIDsEqual(c.CommunicationBaseMessageTypeID, targetTypeId),
        ).map((c) => c.ID);
    }

    private recomputeFilterAndSimulation(): void {
        this.BuiltFilter = BuildCompositeFilterFromRows(this.FilterLogic, this.FilterRows);

        const matchingChannelIdSet = new UUIDSet(this.channelIdsForChannel(this.SimChannel));
        const scopedExisting = this.ExistingRules.filter(
            (r) =>
                r.IsActive &&
                (matchingChannelIdSet.Size === 0 ||
                    matchingChannelIdSet.Has(r.AgentUserPolicyCommunicationChannelID)),
        );

        const activeRules: ChannelPolicyRuleDefinition[] = scopedExisting.map((r) => ({
            ID: r.ID,
            Name: r.Name,
            RuleOrder: r.RuleOrder,
            IsActive: r.IsActive,
            FilterJSON: r.FilterJSON,
            AllowedActionIDsJSON: r.AllowedActionIDsJSON,
            AllowedSubAgentIDsJSON: r.AllowedSubAgentIDsJSON,
            AllowedSkillIDsJSON: r.AllowedSkillIDsJSON,
            BoundActionParamsJSON: r.BoundActionParamsJSON,
            RequiresApproval: r.RequiresApproval,
            AllowExternalSend: r.AllowExternalSend,
            MaxAgentTurnsPerThread: r.MaxAgentTurnsPerThread,
            MaxRepliesPerThreadPerHour: r.MaxRepliesPerThreadPerHour,
            DailySpendCapUSD: r.DailySpendCapUSD,
            PerSenderDailySpendCapUSD: r.PerSenderDailySpendCapUSD,
            IsolationMode: r.IsolationMode === 'HomeThread' ? 'HomeThread' : 'CleanContext',
        }));

        if (this.IncludeUnsavedDraftInSim && this.BuiltFilter.Valid && !this.HasUnsupportedNestedFilter && this.SimChannel === 'Email') {
            const draftDef = this.buildDraftRuleDefinition();
            activeRules.push({
                ...draftDef,
                Name: `${draftDef.Name} (Draft)`,
            });
        }

        // Always honor the visibly selected simulator external mode (no silent hidden override)
        const effectiveExternalMode: 'None' | 'PoliteDecline' = this.SimUnmatchedExternalMode;

        const sample: SampleChannelMessageInput = {
            SenderEmail: this.SimSenderEmail,
            Channel: this.SimChannel,
            SenderAuthVerified: this.SimSenderAuthVerified,
            IsOwnerAndAgentOnly: this.SimIsOwnerAndAgentOnly,
            HasExternalParticipants: this.SimHasExternalParticipants,
            HasQuotedOrForwardedText: this.SimHasQuotedOrForwardedText,
            HasAttachments: this.SimHasAttachments,
            UnmatchedExternalMode: effectiveExternalMode,
        };

        this.SimulationResult = RunChannelPolicySimulation(
            activeRules,
            sample,
            this.ownerEmail,
            this.effectiveColleagueDomains(),
        );
        this.cdr.markForCheck();
    }

    private async loadRulesAndOrgPolicy(): Promise<void> {
        const gen = ++this.loadGen;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.providerToUse);
            const emailChannelIds = this.channelIdsForChannel('Email');
            const escapedSetting = EscapeSQLString(AGENT_INBOX_ORG_POLICY_SETTING_NAME);

            const [rulesRes, orgRes] = await Promise.all([
                emailChannelIds.length > 0 && this.providerToUse.EntityByName('MJ: AI Agent Channel Policy Rules')
                    ? rv.RunView<MJAIAgentChannelPolicyRuleEntity>(
                          {
                              EntityName: 'MJ: AI Agent Channel Policy Rules',
                              ExtraFilter: `AgentUserPolicyCommunicationChannelID IN (${emailChannelIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
                              OrderBy: 'RuleOrder ASC',
                              MaxRows: MAX_LOADED_CHANNEL_RULES,
                              ResultType: 'entity_object',
                          },
                          this.providerToUse.CurrentUser,
                      )
                    : Promise.resolve({ Success: true, Results: [] as MJAIAgentChannelPolicyRuleEntity[], ErrorMessage: '' }),
                rv.RunView<{ Value?: string | null }>(
                    {
                        EntityName: 'MJ: Application Settings',
                        Fields: ['Value'],
                        ExtraFilter: `Name = '${escapedSetting}'`,
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                    this.providerToUse.CurrentUser,
                ),
            ]);

            if (gen !== this.loadGen) return;

            if (!rulesRes.Success) {
                this.LoadError = rulesRes.ErrorMessage || 'Failed to load channel policy rules.';
                this.ExistingRules = [];
            } else {
                this.ExistingRules = rulesRes.Results ?? [];
                this.RulesTruncated = this.ExistingRules.length >= MAX_LOADED_CHANNEL_RULES;
            }

            if (!orgRes.Success) {
                this.LoadError = this.LoadError
                    ? `${this.LoadError} Also failed to load org colleague domains.`
                    : (orgRes.ErrorMessage || 'Failed to load organization colleague domain policy.');
            }
            const orgPolicy = ParseAgentInboxOrgPolicyConfig(orgRes.Success ? orgRes.Results?.[0]?.Value : null);
            this.ConfiguredColleagueDomains = [...orgPolicy.ColleagueDomains];
            this.PersistedExternalReplyMode = this.ExistingRules.some(
                (r) => r.IsActive && r.PresetKey === 'external-polite-decline',
            )
                ? 'PoliteDecline'
                : 'None';
            if (!this.IsHypotheticalExternalModeOverride) {
                this.SimUnmatchedExternalMode = this.PersistedExternalReplyMode;
            }
            if (this.ActiveScenarioKey === 'colleague-freebusy' && !this.SimOverrideColleagueDomainsText && this.ConfiguredColleagueDomains.length > 0) {
                this.SimSenderEmail = `colleague@${this.ConfiguredColleagueDomains[0]}`;
            }
            this.recomputeFilterAndSimulation();
        } catch (err) {
            if (gen !== this.loadGen) return;
            this.LoadError = err instanceof Error ? err.message : 'Unable to load channel policy rules.';
            this.ExistingRules = [];
            this.SimulationResult = null;
        } finally {
            if (gen === this.loadGen) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    private async ensureEmailChannelRowId(): Promise<string | null> {
        const existingEmail = this.PolicyChannelRows.find((c) =>
            UUIDsEqual(c.CommunicationBaseMessageTypeID, COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL),
        );
        if (existingEmail) return existingEmail.ID;
        if (!this.PolicyEntity?.ID) return null;

        const ch = await this.providerToUse.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
            'MJ: AI Agent User Policy Communication Channels',
            this.providerToUse.CurrentUser,
        );
        ch.NewRecord();
        ch.AgentUserPolicyID = this.PolicyEntity.ID;
        ch.CommunicationBaseMessageTypeID = COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL;
        ch.Mode = 'Draft Only';
        const saved = await ch.Save();
        return saved ? ch.ID : null;
    }
}
