/**
 * @fileoverview L3A MJ-connected Angular wrapper mounting the L1 `MJAgentSimpleOverviewController`
 * from `@memberjunction/agent-ux-core/dom` and executing high-level Remotable Operations via `ProviderToUse`.
 * Zero `@angular/router` and zero Explorer imports.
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
    AGENT_CHANNEL_RULE_PRESETS,
    AGENT_INBOX_APPLY_PRESET_OP_KEY,
    AGENT_INBOX_GET_OVERVIEW_OP_KEY,
    AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
    type AgentChannelPresetKey,
    type AgentInboxApplyPresetInput,
    type AgentInboxApplyPresetOutput,
    type AgentInboxGetOverviewInput,
    type AgentInboxGetOverviewOutput,
    type AgentInboxUpdateHandleInput,
    type AgentInboxUpdateHandleOutput,
} from '@memberjunction/ai-core-plus';
import {
    CanSaveSimpleEmailDraft,
    CreateEmptySimpleOverviewState,
    SplitAgentEmailDraft,
    ValidateSimpleEmailLocalPart,
    type AgentSimpleEmailCheckResult,
    type AgentSimpleOverviewState,
    type AgentSimplePresetOption,
} from '@memberjunction/agent-ux-core';
import { MJAgentSimpleOverviewController } from '@memberjunction/agent-ux-core/dom';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

const CHECK_EMAIL_AVAILABILITY_OP_KEY = 'Inbox.CheckAgentEmailAvailability';

interface CheckEmailAvailabilityInput {
    LocalPart: string;
    Domain: string;
    AgentID?: string;
}

export interface AgentSimpleOverviewInboxAccount {
    AccountID: string;
    DisplayLabel: string;
    AddressOrHandle: string;
}

function asRemoteProvider(provider: unknown): IRemoteOperationProvider | null {
    if (provider && typeof (provider as Partial<IRemoteOperationProvider>).RouteOperation === 'function') {
        return provider as IRemoteOperationProvider;
    }
    return null;
}

async function routeOpOrThrow<TIn, TOut>(
    remote: IRemoteOperationProvider,
    key: string,
    input: TIn,
): Promise<TOut> {
    const res = await remote.RouteOperation<TIn, TOut>(key, input);
    if (!res.Success || res.Output === undefined) {
        throw new Error(res.ErrorMessage || 'Operation ' + key + ' failed.');
    }
    return res.Output;
}

function mapPresetsToOptions(): AgentSimplePresetOption[] {
    return AGENT_CHANNEL_RULE_PRESETS.map((p) => ({
        Key: p.PresetKey,
        Title: p.Title,
        Subtitle: p.Subtitle,
        PreviewSummary: p.AllowedSummary,
        AudienceSummary: p.AudienceLabel,
        ExternalAutoSendsLabel: p.AllowExternalSend ? 'Allowed' : '0 (approval required)',
        DailyCapLabel: `$${p.DefaultDailySpendCapUSD}/day`,
    }));
}

@Component({
    standalone: false,
    selector: 'mj-agent-simple-overview',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-agent-simple-overview',
        style: 'display:block;width:100%;',
    },
    template: `<div #l1Host style="width:100%;"></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJAgentSimpleOverviewComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnChanges, OnDestroy
{
    private readonly cdr = inject(ChangeDetectorRef);
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public AgentEmail: string | null = null;
    @Input() public IsOwnedDerived = false;
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;
    @Input() public PendingApprovalCount = 0;
    @Input() public IsPaused = false;
    @Input() public IsTogglingPause = false;
    @Input() public RequireApprovalForExternalComms = true;

    @Output() public OpenInboxRequested = new EventEmitter<string>();
    @Output() public OpenAdvancedTabRequested = new EventEmitter<'activity' | 'persona' | 'policies' | 'rules-simulator'>();
    @Output() public TogglePauseRequested = new EventEmitter<void>();
    @Output() public AgentInboxAccountResolved = new EventEmitter<AgentSimpleOverviewInboxAccount | null>();
    @Output() public EmailSaved = new EventEmitter<string>();
    @Output() public RulesUpdated = new EventEmitter<void>();
    @Output() public BannerMessage = new EventEmitter<{ Style: 'success' | 'error' | 'info'; Text: string }>();

    private controller: MJAgentSimpleOverviewController | null = null;
    private loadGeneration = 0;
    private mutationGeneration = 0;
    private state: AgentSimpleOverviewState = {
        ...CreateEmptySimpleOverviewState(),
        Presets: mapPresetsToOptions(),
    };

    public get CanSaveEmailDraft(): boolean {
        return CanSaveSimpleEmailDraft({
            IsOwnedDerived: this.state.IsOwnedDerived,
            IsSavingEmail: this.state.IsSavingEmail,
            LocalPartDraft: this.state.EmailLocalPartDraft,
            DomainDraft: this.state.EmailDomainDraft,
            CheckResult: this.state.EmailCheckResult,
        });
    }

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;
        this.controller = new MJAgentSimpleOverviewController({
            Container: host,
            InitialState: this.state,
            Callbacks: {
                OnOpenEmailEditor: () => this.OpenEmailEditor(),
                OnCloseEmailEditor: () => this.CloseEmailEditor(),
                OnEmailLocalPartChange: (val) => this.OnEmailLocalPartChange(val),
                OnCheckEmailAvailability: () => void this.CheckEmailAvailability(),
                OnApplyEmailSuggestion: (s) => this.ApplyEmailSuggestion(s),
                OnSaveEmail: () => void this.SaveAgentEmailAddress(),
                OnOpenInbox: (id) => this.OpenInboxRequested.emit(id),
                OnOpenPresetEditor: () => this.patchState({ PresetEditorOpen: true }),
                OnClosePresetEditor: () => this.patchState({ PresetEditorOpen: false }),
                OnSelectPreset: (key) => this.patchState({ SelectedPresetKey: key }),
                OnApplyPreset: (key) => void this.ApplySelectedPreset(key as AgentChannelPresetKey),
                OnOpenAdvancedTab: (tab) => this.OpenAdvancedTabRequested.emit(tab),
                OnTogglePause: () => this.TogglePauseRequested.emit(),
            },
        });
    }

    public ngOnChanges(changes: SimpleChanges): void {
        const nextBase: Partial<AgentSimpleOverviewState> = {
            AgentID: this.AgentID,
            AgentName: this.AgentName,
            IsOwnedDerived: this.IsOwnedDerived,
            PendingApprovalCount: this.PendingApprovalCount,
            IsPaused: this.IsPaused,
            IsTogglingPause: this.IsTogglingPause,
            RequireApprovalForExternalComms: this.RequireApprovalForExternalComms,
            Presets: mapPresetsToOptions(),
        };
        if (changes['AgentEmail'] && !this.state.AgentInboxAccount) {
            nextBase.EffectiveEmailAddress = this.AgentEmail;
        }
        if (changes['AgentID']) {
            nextBase.EmailEditorOpen = false;
            nextBase.PresetEditorOpen = false;
            nextBase.EmailCheckResult = null;
            nextBase.ErrorMessage = null;
        }
        this.patchState(nextBase);

        if (changes['AgentID'] || changes['PolicyEntity'] || changes['Provider']) {
            void this.Refresh();
        }
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    public OpenEmailEditor(): void {
        const parts = SplitAgentEmailDraft(this.state.EffectiveEmailAddress ?? this.AgentEmail);
        this.patchState({
            EmailEditorOpen: true,
            EmailLocalPartDraft: parts.LocalPart,
            EmailDomainDraft: parts.Domain,
            EmailCheckResult: null,
        });
    }

    public CloseEmailEditor(): void {
        this.patchState({ EmailEditorOpen: false, EmailCheckResult: null });
    }

    public OnEmailLocalPartChange(localPart: string): void {
        this.patchState({ EmailLocalPartDraft: localPart, EmailCheckResult: null });
    }

    public ApplyEmailSuggestion(suggestion: string): void {
        const parts = SplitAgentEmailDraft(suggestion, this.state.EmailDomainDraft);
        this.patchState({
            EmailLocalPartDraft: parts.LocalPart || suggestion,
            EmailDomainDraft: parts.Domain,
            EmailCheckResult: null,
        });
        void this.CheckEmailAvailability();
    }

    public async CheckEmailAvailability(): Promise<void> {
        const localCheck = ValidateSimpleEmailLocalPart(this.state.EmailLocalPartDraft);
        if (!localCheck.Valid) {
            this.patchState({ EmailCheckResult: null });
            return;
        }
        const remote = asRemoteProvider(this.ProviderToUse);
        if (!remote) {
            this.patchState({
                EmailCheckResult: {
                    Available: false,
                    NormalizedAddress: `${localCheck.Normalized}@${this.state.EmailDomainDraft}`,
                    Message: 'Server availability check is unavailable in this environment.',
                    Suggestions: [],
                },
            });
            return;
        }
        const gen = this.loadGeneration;
        this.patchState({ IsCheckingEmail: true, EmailCheckResult: null });
        try {
            const res = await routeOpOrThrow<CheckEmailAvailabilityInput, AgentSimpleEmailCheckResult>(remote, CHECK_EMAIL_AVAILABILITY_OP_KEY,
                {
                    LocalPart: localCheck.Normalized,
                    Domain: this.state.EmailDomainDraft,
                    AgentID: this.AgentID ?? undefined,
                },
            );
            if (gen === this.loadGeneration) {
                this.patchState({ EmailCheckResult: res });
            }
        } catch (err) {
            if (gen === this.loadGeneration) {
                this.patchState({
                    EmailCheckResult: {
                        Available: false,
                        NormalizedAddress: `${localCheck.Normalized}@${this.state.EmailDomainDraft}`,
                        Message: err instanceof Error ? err.message : 'Unable to check availability right now.',
                        Suggestions: [],
                    },
                });
            }
        } finally {
            if (gen === this.loadGeneration) {
                this.patchState({ IsCheckingEmail: false });
            }
        }
    }

    public async SaveAgentEmailAddress(): Promise<void> {
        const targetAgentId = this.AgentID;
        if (!targetAgentId || !this.CanSaveEmailDraft) return;
        const remote = asRemoteProvider(this.ProviderToUse);
        if (!remote) {
            this.BannerMessage.emit({ Style: 'error', Text: 'Remote operation provider is unavailable.' });
            return;
        }
        const gen = this.loadGeneration;
        this.patchState({ IsSavingEmail: true });
        try {
            const out = await routeOpOrThrow<AgentInboxUpdateHandleInput, AgentInboxUpdateHandleOutput>(remote, AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
                {
                    AgentID: targetAgentId,
                    LocalPart: this.state.EmailLocalPartDraft,
                    Domain: this.state.EmailDomainDraft,
                },
            );
            if (gen === this.loadGeneration && UUIDsEqual(this.AgentID, targetAgentId)) {
                this.patchState({
                    EmailEditorOpen: false,
                    EmailCheckResult: null,
                    EffectiveEmailAddress: out.NormalizedAddress,
                    AgentInboxAccount: out.InboxAccount
                        ? {
                              ID: out.InboxAccount.AccountID,
                              DisplayLabel: out.InboxAccount.DisplayLabel,
                              AddressOrHandle: out.InboxAccount.AddressOrHandle,
                              IsActive: out.InboxAccount.IsActive,
                          }
                        : this.state.AgentInboxAccount,
                });
                if (out.InboxAccount) {
                    this.AgentInboxAccountResolved.emit({
                        AccountID: out.InboxAccount.AccountID,
                        DisplayLabel: out.InboxAccount.DisplayLabel,
                        AddressOrHandle: out.InboxAccount.AddressOrHandle,
                    });
                }
                this.EmailSaved.emit(out.NormalizedAddress);
                this.BannerMessage.emit({
                    Style: 'success',
                    Text: `Updated ${this.AgentName || 'agent'} email address to ${out.NormalizedAddress}.`,
                });
            }
        } catch (err) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: err instanceof Error ? err.message : 'Failed to save agent email address.',
            });
        } finally {
            if (gen === this.loadGeneration) {
                this.patchState({ IsSavingEmail: false });
            }
        }
    }

    public async ApplySelectedPreset(presetKey: AgentChannelPresetKey): Promise<void> {
        const targetAgentId = this.AgentID;
        const targetPolicy = this.PolicyEntity;
        if (!targetAgentId || !targetPolicy?.ID || this.state.IsApplyingPreset) {
            if (!targetPolicy?.ID) {
                this.BannerMessage.emit({
                    Style: 'info',
                    Text: 'Save your governance policy once in Advanced view before adding channel rules.',
                });
            }
            return;
        }
        if (!UUIDsEqual(targetPolicy.AgentID, targetAgentId)) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: 'Governance policy is still syncing for this agent — please try again.',
            });
            return;
        }
        const remote = asRemoteProvider(this.ProviderToUse);
        if (!remote) {
            this.BannerMessage.emit({ Style: 'error', Text: 'Remote operation provider is unavailable.' });
            return;
        }
        const mutGen = ++this.mutationGeneration;
        this.patchState({ IsApplyingPreset: true });
        try {
            const out = await routeOpOrThrow<AgentInboxApplyPresetInput, AgentInboxApplyPresetOutput>(remote, AGENT_INBOX_APPLY_PRESET_OP_KEY,
                {
                    AgentID: targetAgentId,
                    PolicyID: targetPolicy.ID,
                    PresetKey: presetKey,
                },
            );
            if (mutGen === this.mutationGeneration && UUIDsEqual(this.AgentID, targetAgentId)) {
                this.patchState({ PresetEditorOpen: false });
                this.RulesUpdated.emit();
                await this.Refresh();
                this.BannerMessage.emit({
                    Style: 'success',
                    Text: `Applied "${out.RuleName}" rule to ${this.AgentName || 'agent'}.`,
                });
            }
        } catch (err) {
            this.BannerMessage.emit({
                Style: 'error',
                Text: err instanceof Error ? err.message : 'Failed to apply preset.',
            });
        } finally {
            if (mutGen === this.mutationGeneration) {
                this.patchState({ IsApplyingPreset: false });
            }
        }
    }

    public async Refresh(): Promise<void> {
        const targetAgentId = this.AgentID;
        if (!targetAgentId) return;
        const remote = asRemoteProvider(this.ProviderToUse);
        if (!remote) return;

        const gen = ++this.loadGeneration;
        this.patchState({ IsLoading: true, ErrorMessage: null });
        try {
            const out = await routeOpOrThrow<AgentInboxGetOverviewInput, AgentInboxGetOverviewOutput>(remote, AGENT_INBOX_GET_OVERVIEW_OP_KEY,
                {
                    AgentID: targetAgentId,
                    PolicyID: this.PolicyEntity?.ID ?? null,
                },
            );
            if (gen !== this.loadGeneration || !UUIDsEqual(this.AgentID, targetAgentId)) {
                return;
            }
            const resolvedAcct = out.InboxAccount
                ? {
                      ID: out.InboxAccount.AccountID,
                      DisplayLabel: out.InboxAccount.DisplayLabel,
                      AddressOrHandle: out.InboxAccount.AddressOrHandle,
                      IsActive: out.InboxAccount.IsActive,
                  }
                : null;
            this.patchState({
                IsLoading: false,
                EffectiveEmailAddress: out.EffectiveEmailAddress ?? this.AgentEmail,
                PhoneNumbers: out.PhoneNumbers,
                AgentInboxAccount: resolvedAcct,
                PlainEnglishSummary: {
                    AudienceKind: out.PlainEnglishSummary.AudienceKind,
                    Headline: out.PlainEnglishSummary.AudienceHeadline,
                    DetailLines: out.PlainEnglishSummary.Sentences ?? [],
                    SafetyNote: out.PlainEnglishSummary.AudienceDetail,
                },
                HandledMessageCount: out.HandledMessageCount,
                HeldMessageCount: out.HeldMessageCount,
                RecentActivity: out.RecentActivity,
            });
            this.AgentInboxAccountResolved.emit(
                out.InboxAccount
                    ? {
                          AccountID: out.InboxAccount.AccountID,
                          DisplayLabel: out.InboxAccount.DisplayLabel,
                          AddressOrHandle: out.InboxAccount.AddressOrHandle,
                      }
                    : null,
            );
        } catch (err) {
            if (gen === this.loadGeneration) {
                this.patchState({
                    IsLoading: false,
                    ErrorMessage: err instanceof Error ? err.message : 'Failed to load agent overview.',
                });
            }
        }
    }

    private patchState(patch: Partial<AgentSimpleOverviewState>): void {
        this.state = { ...this.state, ...patch };
        this.controller?.SetState(this.state);
        this.cdr.markForCheck();
    }
}
