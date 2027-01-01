/**
 * @fileoverview L3A MJ-connected Angular wrapper mounting L1 `MJAgentRuleBuilderSimulatorController`
 * (which composes MJ's canonical `@memberjunction/filter-core/dom` Filter Builder & Pill Bar!)
 * and executing `AgentInbox.GetAgentOverview`, `AgentInbox.SaveChannelPolicyRule`, and
 * `AgentInbox.SimulateChannelPolicy` via `ProviderToUse`.
 * @module @memberjunction/ng-agents
 */

import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnChanges,
    OnDestroy,
    Output,
    SimpleChanges,
    ViewChild,
    inject,
} from '@angular/core';
import {
    ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID,
    AGENT_CHANNEL_RULE_PRESETS,
    AGENT_INBOX_GET_OVERVIEW_OP_KEY,
    AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY,
    AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY,
    BuildColleagueFreeBusyBoundParamsJSON,
    type AgentInboxChannelRuleSummaryDTO,
    type AgentInboxGetOverviewInput,
    type AgentInboxGetOverviewOutput,
    type AgentInboxSaveChannelRuleInput,
    type AgentInboxSaveChannelRuleOutput,
    type AgentInboxSimulateChannelPolicyInput,
    type AgentInboxSimulateChannelPolicyOutput,
} from '@memberjunction/ai-core-plus';
import {
    AGENT_CHANNEL_FILTER_FIELDS,
    type AgentRuleBuilderSimulatorState,
} from '@memberjunction/agent-ux-core';
import { MJAgentRuleBuilderSimulatorController } from '@memberjunction/agent-ux-core/dom';
import {
    CreateEmptyFilter,
    type CompositeFilterDescriptor,
} from '@memberjunction/filter-core';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

function asRemote(p: unknown): IRemoteOperationProvider | null {
    return p && typeof (p as Partial<IRemoteOperationProvider>).RouteOperation === 'function'
        ? (p as IRemoteOperationProvider)
        : null;
}

function parseFilterJsonSafe(raw: string | null | undefined): CompositeFilterDescriptor {
    if (!raw || !raw.trim()) return CreateEmptyFilter('and');
    try {
        const parsed = JSON.parse(raw) as CompositeFilterDescriptor;
        if (parsed && (parsed.logic === 'and' || parsed.logic === 'or') && Array.isArray(parsed.filters)) {
            return parsed;
        }
    } catch {
        // Fallback to empty filter
    }
    return CreateEmptyFilter('and');
}

const QUICK_SCENARIOS = [
    { Key: 'owner-alone', Label: 'Owner alone', IconClass: 'fa-solid fa-user' },
    { Key: 'owner-forwarded', Label: 'Owner forwarded', IconClass: 'fa-solid fa-share' },
    { Key: 'colleague-freebusy', Label: 'Colleague free/busy', IconClass: 'fa-solid fa-calendar-check' },
    { Key: 'external-verified', Label: 'External (DKIM OK)', IconClass: 'fa-solid fa-envelope-circle-check' },
    { Key: 'spoofed', Label: 'Spoofed / Unverified', IconClass: 'fa-solid fa-shield-halved' },
];

@Component({
    standalone: false,
    selector: 'mj-agent-rule-builder-simulator',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-agent-rule-builder-simulator',
        style: 'display:block;width:100%;',
    },
    template: `<div #l1Host style="width:100%;"></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJAgentRuleBuilderSimulatorComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnChanges, OnDestroy
{
    private readonly cdr = inject(ChangeDetectorRef);
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;

    @Output() public readonly RulesChanged = new EventEmitter<void>();

    private controller: MJAgentRuleBuilderSimulatorController | null = null;
    private persistedRules: AgentInboxChannelRuleSummaryDTO[] = [];
    private draftPresetKey: string | null = 'colleague-free-busy';
    private editingRuleOriginal: AgentInboxChannelRuleSummaryDTO | null = null;
    private draftActionsTouched = false;
    private loadGeneration = 0;
    private simGeneration = 0;
    private state: AgentRuleBuilderSimulatorState = this.buildInitialState();

    private buildInitialState(): AgentRuleBuilderSimulatorState {
        const colleaguePreset =
            AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === 'colleague-free-busy') ??
            AGENT_CHANNEL_RULE_PRESETS[0];
        return {
            AgentID: this.AgentID,
            AgentName: this.AgentName,
            IsLoading: false,
            IsSaving: false,
            LoadError: null,
            SaveBanner: null,
            Fields: AGENT_CHANNEL_FILTER_FIELDS,
            PresetChips: AGENT_CHANNEL_RULE_PRESETS.map((p) => ({
                PresetKey: p.PresetKey,
                Title: p.Title,
            })),
            EditingRuleID: null,
            DraftName: colleaguePreset?.Title ?? 'Custom Channel Rule',
            DraftFilter: parseFilterJsonSafe(colleaguePreset?.FilterJSON),
            DraftAllowCalendarFreeBusyOnly: colleaguePreset?.PresetKey === 'colleague-free-busy',
            DraftRequiresApproval: true,
            DraftIsolationMode: colleaguePreset?.IsolationMode ?? 'CleanContext',
            DraftDailyCapUSD: colleaguePreset?.DefaultDailySpendCapUSD ?? 2,
            SavedRules: [],
            TogglingRuleID: null,
            Scenarios: QUICK_SCENARIOS,
            ActiveScenarioKey: 'colleague-freebusy',
            SimSenderEmail: 'colleague@team.example.org',
            ConfiguredColleagueDomains: [],
            SimColleagueDomainsOverride: '',
            SimIsAuthenticated: true,
            SimIsOwnerAndAgentOnly: false,
            SimHasExternalParticipants: false,
            SimHasQuotedOrForwarded: false,
            SimHasAttachments: false,
            SimUnmatchedExternalMode: 'none',
            SimResult: null,
        };
    }

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;
        this.controller = new MJAgentRuleBuilderSimulatorController({
            Container: host,
            InitialState: this.state,
            Callbacks: {
                OnLoadPreset: (key) => this.applyPresetToDraft(key),
                OnDraftNameChange: (name) => {
                    this.draftPresetKey = null;
                    this.patch({ DraftName: name });
                    void this.runSimulation();
                },
                OnDraftFilterChange: (filter) => {
                    this.draftPresetKey = null;
                    this.patch({ DraftFilter: filter });
                    void this.runSimulation();
                },
                OnToggleCalendarFreeBusy: (enabled) => {
                    this.draftPresetKey = null;
                    this.draftActionsTouched = true;
                    this.patch({ DraftAllowCalendarFreeBusyOnly: enabled });
                    void this.runSimulation();
                },
                OnIsolationModeChange: (mode) => {
                    this.draftPresetKey = null;
                    this.patch({ DraftIsolationMode: mode });
                    void this.runSimulation();
                },
                OnDailyCapChange: (cap) => {
                    this.draftPresetKey = null;
                    this.patch({ DraftDailyCapUSD: cap });
                    void this.runSimulation();
                },
                OnSaveRule: () => void this.saveDraftRule(),
                OnEditSavedRule: (ruleId) => this.loadRuleIntoDraft(ruleId),
                OnToggleSavedRuleActive: (ruleId, nextActive) => void this.toggleRuleActive(ruleId, nextActive),
                OnSelectScenario: (key) => this.selectScenario(key),
                OnSimFieldChange: (p) => {
                    this.patch({ ...p, ActiveScenarioKey: null });
                    void this.runSimulation();
                },
            },
        });
        if (this.AgentID) {
            void this.refreshRulesAndSimulate();
        }
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['AgentID'] || changes['PolicyEntity'] || changes['Provider']) {
            if (changes['AgentID']) {
                this.simGeneration++;
                this.editingRuleOriginal = null;
                this.draftActionsTouched = false;
                this.draftPresetKey = 'colleague-free-busy';
                this.persistedRules = [];
                this.patch({
                    ...this.buildInitialState(),
                    AgentID: this.AgentID,
                    AgentName: this.AgentName,
                });
            } else {
                this.patch({
                    AgentID: this.AgentID,
                    AgentName: this.AgentName,
                    LoadError: null,
                    SaveBanner: null,
                });
            }
            if (this.AgentID) {
                void this.refreshRulesAndSimulate();
            }
        }
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    private applyPresetToDraft(presetKey: string): void {
        const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === presetKey);
        if (!preset) return;
        this.editingRuleOriginal = null;
        this.draftActionsTouched = true;
        this.draftPresetKey = preset.PresetKey;
        this.patch({
            EditingRuleID: null,
            DraftName: preset.Title,
            DraftFilter: parseFilterJsonSafe(preset.FilterJSON),
            DraftAllowCalendarFreeBusyOnly: preset.PresetKey === 'colleague-free-busy',
            DraftIsolationMode: preset.IsolationMode,
            DraftDailyCapUSD: preset.DefaultDailySpendCapUSD,
            SaveBanner: null,
        });
        void this.runSimulation();
    }

    private loadRuleIntoDraft(ruleId: string): void {
        const found = this.persistedRules.find((r) => UUIDsEqual(r.ID, ruleId));
        if (!found) return;
        this.editingRuleOriginal = found;
        this.draftActionsTouched = false;
        this.draftPresetKey = found.PresetKey ?? null;
        this.patch({
            EditingRuleID: found.ID,
            DraftName: found.Name,
            DraftFilter: parseFilterJsonSafe(found.FilterJSON),
            DraftAllowCalendarFreeBusyOnly: Boolean(
                found.BoundActionParamsJSON?.includes('GetFreeBusy'),
            ),
            DraftIsolationMode: found.IsolationMode,
            DraftDailyCapUSD: found.DailySpendCapUSD ?? 2,
            SaveBanner: null,
        });
        void this.runSimulation();
    }

    private selectScenario(key: string): void {
        const ownerEmail = this.ProviderToUse?.CurrentUser?.Email || 'owner@team.example.org';
        const colleagueDomain = this.state.ConfiguredColleagueDomains[0] || 'team.example.org';
        if (key === 'owner-alone') {
            this.patch({
                ActiveScenarioKey: key,
                SimSenderEmail: ownerEmail,
                SimIsAuthenticated: true,
                SimIsOwnerAndAgentOnly: true,
                SimHasExternalParticipants: false,
                SimHasQuotedOrForwarded: false,
                SimHasAttachments: false,
                SimUnmatchedExternalMode: 'none',
            });
        } else if (key === 'owner-forwarded') {
            this.patch({
                ActiveScenarioKey: key,
                SimSenderEmail: ownerEmail,
                SimIsAuthenticated: true,
                SimIsOwnerAndAgentOnly: false,
                SimHasExternalParticipants: false,
                SimHasQuotedOrForwarded: true,
                SimHasAttachments: false,
                SimUnmatchedExternalMode: 'none',
            });
        } else if (key === 'colleague-freebusy') {
            this.patch({
                ActiveScenarioKey: key,
                SimSenderEmail: `colleague@${colleagueDomain}`,
                SimIsAuthenticated: true,
                SimIsOwnerAndAgentOnly: false,
                SimHasExternalParticipants: false,
                SimHasQuotedOrForwarded: false,
                SimHasAttachments: false,
                SimUnmatchedExternalMode: 'none',
            });
        } else if (key === 'external-verified') {
            this.patch({
                ActiveScenarioKey: key,
                SimSenderEmail: 'prospect@external.example.org',
                SimIsAuthenticated: true,
                SimIsOwnerAndAgentOnly: false,
                SimHasExternalParticipants: true,
                SimHasQuotedOrForwarded: false,
                SimHasAttachments: false,
                SimUnmatchedExternalMode: 'polite_decline',
            });
        } else {
            this.patch({
                ActiveScenarioKey: key,
                SimSenderEmail: ownerEmail,
                SimIsAuthenticated: false,
                SimIsOwnerAndAgentOnly: false,
                SimHasExternalParticipants: true,
                SimHasQuotedOrForwarded: false,
                SimHasAttachments: false,
                SimUnmatchedExternalMode: 'none',
            });
        }
        void this.runSimulation();
    }

    private async refreshRulesAndSimulate(): Promise<void> {
        const agentId = this.AgentID;
        const remote = asRemote(this.ProviderToUse);
        if (!agentId || !remote) return;

        const gen = ++this.loadGeneration;
        this.patch({ IsLoading: true, LoadError: null });
        try {
            const res = await remote.RouteOperation<AgentInboxGetOverviewInput, AgentInboxGetOverviewOutput>(
                AGENT_INBOX_GET_OVERVIEW_OP_KEY,
                { AgentID: agentId, PolicyID: this.PolicyEntity?.ID ?? null },
            );
            if (gen !== this.loadGeneration) return;
            if (!res.Success || !res.Output) {
                this.patch({ LoadError: res.ErrorMessage || 'Could not load channel rules.' });
                return;
            }
            this.persistedRules = res.Output.Rules;
            this.patch({
                SavedRules: res.Output.Rules.map((r) => ({
                    ID: r.ID,
                    Name: r.Name,
                    IsActive: r.IsActive,
                    IsolationMode: r.IsolationMode,
                    DailySpendCapUSD: r.DailySpendCapUSD,
                })),
            });
            await this.runSimulation();
        } catch (err) {
            if (gen === this.loadGeneration) {
                this.patch({ LoadError: err instanceof Error ? err.message : 'Failed to load channel rules.' });
            }
        } finally {
            if (gen === this.loadGeneration) {
                this.patch({ IsLoading: false });
            }
        }
    }

    private async saveDraftRule(): Promise<void> {
        const agentId = this.AgentID;
        const policyId = this.PolicyEntity?.ID;
        const remote = asRemote(this.ProviderToUse);
        if (!agentId || !policyId || !remote) {
            this.patch({ SaveBanner: { Style: 'error', Text: 'Save your agent governance policy before adding channel rules.' } });
            return;
        }
        this.patch({ IsSaving: true, SaveBanner: null });
        try {
            const draftResolved = this.resolveDraftRuleConfig();
            const allowedIds = draftResolved.AllowedActionIDsJSON;
            const boundParams = draftResolved.BoundActionParamsJSON;
            const res = await remote.RouteOperation<
                AgentInboxSaveChannelRuleInput,
                AgentInboxSaveChannelRuleOutput
            >(AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY, {
                AgentID: agentId,
                PolicyID: policyId,
                RuleID: this.state.EditingRuleID,
                Name: this.state.DraftName,
                IsActive: draftResolved.IsActive,
                FilterJSON: JSON.stringify(this.state.DraftFilter),
                AllowedActionIDsJSON: allowedIds,
                BoundActionParamsJSON: boundParams,
                RequiresApproval: true,
                AllowExternalSend: false,
                IsolationMode: this.state.DraftIsolationMode,
                DailySpendCapUSD: this.state.DraftDailyCapUSD,
                PresetKey: this.draftPresetKey,
            });
            if (!res.Success || !res.Output) {
                this.patch({ SaveBanner: { Style: 'error', Text: res.ErrorMessage || 'Failed to save rule.' } });
                return;
            }
            this.editingRuleOriginal = {
                ID: res.Output.RuleID,
                Name: res.Output.Name,
                Description: this.editingRuleOriginal?.Description ?? null,
                IsActive: res.Output.IsActive,
                RuleOrder: this.editingRuleOriginal?.RuleOrder ?? this.persistedRules.length + 1,
                AgentUserPolicyCommunicationChannelID: res.Output.ChannelID,
                FilterJSON: JSON.stringify(this.state.DraftFilter),
                AllowedActionIDsJSON: allowedIds,
                BoundActionParamsJSON: boundParams,
                RequiresApproval: true,
                AllowExternalSend: false,
                IsolationMode: this.state.DraftIsolationMode,
                DailySpendCapUSD: this.state.DraftDailyCapUSD,
                PresetKey: this.draftPresetKey,
            };
            this.draftActionsTouched = false;
            this.patch({
                EditingRuleID: res.Output.RuleID,
                SaveBanner: { Style: 'success', Text: `Saved channel rule "${res.Output.Name}".` },
            });
            this.RulesChanged.emit();
            await this.refreshRulesAndSimulate();
        } catch (err) {
            this.patch({ SaveBanner: { Style: 'error', Text: err instanceof Error ? err.message : 'Failed to save rule.' } });
        } finally {
            this.patch({ IsSaving: false });
        }
    }

    private async toggleRuleActive(ruleId: string, nextActive: boolean): Promise<void> {
        const agentId = this.AgentID;
        const policyId = this.PolicyEntity?.ID;
        const remote = asRemote(this.ProviderToUse);
        if (!agentId || !policyId || !remote) return;
        this.patch({ TogglingRuleID: ruleId });
        try {
            const res = await remote.RouteOperation<
                AgentInboxSaveChannelRuleInput,
                AgentInboxSaveChannelRuleOutput
            >(AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY, {
                AgentID: agentId,
                PolicyID: policyId,
                RuleID: ruleId,
                Name: '',
                IsActive: nextActive,
                FilterJSON: '{}',
                AllowedActionIDsJSON: null,
                RequiresApproval: true,
                AllowExternalSend: false,
                IsolationMode: 'CleanContext',
                DailySpendCapUSD: null,
                ToggleOnly: true,
            });
            if (!res.Success) {
                this.patch({ SaveBanner: { Style: 'error', Text: res.ErrorMessage || 'Failed to toggle rule.' } });
                return;
            }
            if (this.editingRuleOriginal && UUIDsEqual(this.editingRuleOriginal.ID, ruleId)) {
                this.editingRuleOriginal = { ...this.editingRuleOriginal, IsActive: nextActive };
            }
            this.RulesChanged.emit();
            await this.refreshRulesAndSimulate();
        } finally {
            this.patch({ TogglingRuleID: null });
        }
    }

    private async runSimulation(): Promise<void> {
        const agentId = this.AgentID;
        const remote = asRemote(this.ProviderToUse);
        if (!agentId || !remote) return;

        const simGen = ++this.simGeneration;
        const overrideDomains = this.state.SimColleagueDomainsOverride.split(/[,\n]/)
            .map((d) => d.trim().toLowerCase())
            .filter((d) => d.length > 0);
        const draftResolved = this.resolveDraftRuleConfig();
        const allowedIds = draftResolved.AllowedActionIDsJSON;
        const boundParams = draftResolved.BoundActionParamsJSON;

        try {
            const res = await remote.RouteOperation<
                AgentInboxSimulateChannelPolicyInput,
                AgentInboxSimulateChannelPolicyOutput
            >(AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY, {
                AgentID: agentId,
                PolicyID: this.PolicyEntity?.ID ?? null,
                SenderEmail: this.state.SimSenderEmail,
                IsAuthenticated: this.state.SimIsAuthenticated,
                IsOwnerAndAgentOnly: this.state.SimIsOwnerAndAgentOnly,
                HasExternalParticipants: this.state.SimHasExternalParticipants,
                HasQuotedOrForwardedText: this.state.SimHasQuotedOrForwarded,
                HasAttachments: this.state.SimHasAttachments,
                UnmatchedExternalMode: this.state.SimUnmatchedExternalMode,
                ColleagueDomainsOverride: overrideDomains.length > 0 ? overrideDomains : null,
                DraftRule: {
                    ID: this.state.EditingRuleID,
                    Name: `${this.state.DraftName || 'Draft Rule'} (Draft)`,
                    IsActive: draftResolved.IsActive,
                    FilterJSON: JSON.stringify(this.state.DraftFilter),
                    AllowedActionIDsJSON: allowedIds,
                    BoundActionParamsJSON: boundParams,
                    RequiresApproval: true,
                    AllowExternalSend: false,
                    IsolationMode: this.state.DraftIsolationMode,
                    DailySpendCapUSD: this.state.DraftDailyCapUSD,
                },
            });
            if (simGen !== this.simGeneration) return;
            if (!res.Success || !res.Output) {
                this.patch({ SimResult: null, LoadError: res.ErrorMessage || 'Simulation failed.' });
                return;
            }
            const out = res.Output;
            const boundLines: string[] = [];
            if (out.BoundActionParams) {
                for (const [actId, paramsObj] of Object.entries(out.BoundActionParams)) {
                    const label = UUIDsEqual(actId, ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID)
                        ? 'Get My Calendar Events and Availability'
                        : actId;
                    const kv = Object.entries(paramsObj)
                        .map(([k, v]) => `${k} = ${String(v)}`)
                        .join(', ');
                    boundLines.push(`${label} -> ${kv}`);
                }
            }
            const actionLabels = out.AllowedActionIDs.map((id) =>
                UUIDsEqual(id, ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID)
                    ? 'Get My Calendar Events and Availability'
                    : id,
            );
            this.patch({
                ConfiguredColleagueDomains: out.ConfiguredColleagueDomains,
                SimResult: {
                    ClassifiedSenderTrustLevel: out.ClassifiedSenderTrustLevel,
                    IsAuthenticated: out.IsAuthenticated,
                    IsolationMode: out.IsolationMode,
                    IsRunTainted: out.IsRunTainted,
                    RequiresApproval: out.RequiresApproval,
                    MatchedRuleNames: out.MatchedRuleNames,
                    AllowedActionLabels: actionLabels,
                    BoundParamSummaryLines: boundLines,
                    EligibleForPoliteDecline: out.EligibleForPoliteDecline,
                    VerdictBanner: out.VerdictBanner,
                },
            });
        } catch (err) {
            if (simGen === this.simGeneration) {
                this.patch({ SimResult: null, LoadError: err instanceof Error ? err.message : 'Simulation failed.' });
            }
        }
    }

    private resolveDraftRuleConfig(): {
        AllowedActionIDsJSON: string | null;
        BoundActionParamsJSON: string | null;
        IsActive: boolean;
    } {
        const preserveOrig = this.editingRuleOriginal && !this.draftActionsTouched;
        return {
            AllowedActionIDsJSON: preserveOrig
                ? this.editingRuleOriginal!.AllowedActionIDsJSON
                : this.state.DraftAllowCalendarFreeBusyOnly
                  ? JSON.stringify([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID])
                  : '[]',
            BoundActionParamsJSON: preserveOrig
                ? this.editingRuleOriginal!.BoundActionParamsJSON
                : this.state.DraftAllowCalendarFreeBusyOnly
                  ? BuildColleagueFreeBusyBoundParamsJSON()
                  : null,
            IsActive: this.editingRuleOriginal ? this.editingRuleOriginal.IsActive : true,
        };
    }

    private patch(next: Partial<AgentRuleBuilderSimulatorState>): void {
        this.state = { ...this.state, ...next };
        this.controller?.SetState(this.state);
        this.cdr.markForCheck();
    }
}
