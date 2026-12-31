/**
 * @fileoverview L3A MJ-connected Angular wrapper mounting L1 `MJAgentGuidedSetupWizardController`
 * and invoking `Inbox.CheckAgentEmailAvailability` + `AgentInbox.CreatePersonalAgent` via `ProviderToUse`.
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
    AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY,
    type AgentChannelPresetKey,
    type AgentInboxCreatePersonalAgentInput,
    type AgentInboxCreatePersonalAgentOutput,
} from '@memberjunction/ai-core-plus';
import {
    SplitAgentEmailDraft,
    ValidateSimpleEmailLocalPart,
    type AgentGuidedSetupState,
    type AgentSimpleEmailCheckResult,
    type GuidedSetupAgentItem,
} from '@memberjunction/agent-ux-core';
import { MJAgentGuidedSetupWizardController } from '@memberjunction/agent-ux-core/dom';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

const CHECK_EMAIL_AVAILABILITY_OP_KEY = 'Inbox.CheckAgentEmailAvailability';

export interface AgentGuidedSetupSaveResult {
    readonly AgentID: string;
    readonly AgentName: string;
    readonly EmailAddress: string | null;
    readonly PhoneNumber: string | null;
    readonly PhoneVerified: boolean;
    readonly SelectedPresetKey: AgentChannelPresetKey | null;
}

function asRemote(p: unknown): IRemoteOperationProvider | null {
    return p && typeof (p as Partial<IRemoteOperationProvider>).RouteOperation === 'function'
        ? (p as IRemoteOperationProvider)
        : null;
}

@Component({
    standalone: false,
    selector: 'mj-agent-guided-setup-wizard',
    host: { 'data-mj-ui-layer': 'L3A', 'data-mj-ui-name': 'mj-agent-guided-setup-wizard' },
    template: `<div #l1Host></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJAgentGuidedSetupWizardComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnChanges, OnDestroy
{
    private readonly cdr = inject(ChangeDetectorRef);
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Input() public Visible = false;
    @Input() public OwnAgents: ReadonlyArray<GuidedSetupAgentItem> = [];
    @Input() public InitialAgentID: string | null = null;
    @Input() public AgentEmailDomain = 'agents.example.org';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly Completed = new EventEmitter<AgentGuidedSetupSaveResult>();

    private controller: MJAgentGuidedSetupWizardController | null = null;
    private state: AgentGuidedSetupState = this.createInitialState();

    private createInitialState(): AgentGuidedSetupState {
        return {
            Visible: this.Visible,
            CurrentStep: 1,
            OwnAgents: this.OwnAgents,
            SelectedAgentID: this.InitialAgentID ?? this.OwnAgents[0]?.ID ?? null,
            NewAgentNameDraft: '',
            CreateNewMode: this.OwnAgents.length === 0,
            EmailLocalPartDraft: '',
            EmailDomain: this.AgentEmailDomain,
            IsCheckingEmail: false,
            EmailCheckResult: null,
            PhoneDraft: '',
            PhoneVerified: false,
            Presets: AGENT_CHANNEL_RULE_PRESETS.map((p) => ({
                Key: p.PresetKey,
                Title: p.Title,
                Subtitle: p.Subtitle,
                PreviewSummary: p.AllowedSummary,
                AudienceSummary: p.AudienceLabel,
                ExternalAutoSendsLabel: p.AllowExternalSend ? 'Allowed' : '0 (approval required)',
                DailyCapLabel: `$${p.DefaultDailySpendCapUSD}/day`,
            })),
            SelectedPresetKey: 'owner-private-tasks',
            IsSaving: false,
            ErrorMessage: null,
        };
    }

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;
        this.controller = new MJAgentGuidedSetupWizardController({
            Container: host,
            InitialState: this.state,
            Callbacks: {
                OnClose: () => this.Closed.emit(),
                OnStepChange: (step) => this.patch({ CurrentStep: step, ErrorMessage: null }),
                OnSelectAgent: (id) => {
                    const match = this.OwnAgents.find((a) => UUIDsEqual(a.ID, id));
                    const parts = SplitAgentEmailDraft(match?.EmailAddress, this.AgentEmailDomain);
                    this.patch({
                        SelectedAgentID: id,
                        CreateNewMode: false,
                        EmailLocalPartDraft: parts.LocalPart,
                        EmailDomain: parts.Domain,
                        PhoneDraft: match?.PhoneNumber ?? '',
                        EmailCheckResult: null,
                    });
                },
                OnToggleCreateNew: (c) =>
                    this.patch(
                        c
                            ? {
                                  CreateNewMode: true,
                                  EmailLocalPartDraft: '',
                                  EmailDomain: this.AgentEmailDomain,
                                  PhoneDraft: '',
                                  PhoneVerified: false,
                                  EmailCheckResult: null,
                                  ErrorMessage: null,
                              }
                            : { CreateNewMode: false, ErrorMessage: null },
                    ),
                OnNewAgentNameChange: (n) => this.patch({ NewAgentNameDraft: n }),
                OnEmailLocalPartChange: (l) => this.patch({ EmailLocalPartDraft: l, EmailCheckResult: null }),
                OnCheckEmail: () => void this.checkEmail(),
                OnApplyEmailSuggestion: (s) => {
                    const parts = SplitAgentEmailDraft(s, this.state.EmailDomain);
                    this.patch({ EmailLocalPartDraft: parts.LocalPart || s, EmailDomain: parts.Domain, EmailCheckResult: null });
                    void this.checkEmail();
                },
                OnPhoneChange: (p) => this.patch({ PhoneDraft: p }),
                OnTogglePhoneVerified: (v) => this.patch({ PhoneVerified: v }),
                OnSelectPreset: (k) => this.patch({ SelectedPresetKey: k }),
                OnSaveAndFinish: () => void this.saveAndFinish(),
            },
        });
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['Visible'] && this.Visible) {
            const selected = this.OwnAgents.find((a) => UUIDsEqual(a.ID, this.InitialAgentID)) ?? this.OwnAgents[0] ?? null;
            const parts = SplitAgentEmailDraft(selected?.EmailAddress, this.AgentEmailDomain);
            this.patch({
                ...this.createInitialState(),
                Visible: true,
                SelectedAgentID: selected?.ID ?? null,
                CreateNewMode: !selected,
                EmailLocalPartDraft: parts.LocalPart,
                EmailDomain: parts.Domain,
                PhoneDraft: selected?.PhoneNumber ?? '',
            });
        } else {
            this.patch({
                Visible: this.Visible,
                OwnAgents: this.OwnAgents,
                EmailDomain: this.AgentEmailDomain,
            });
        }
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    private async checkEmail(): Promise<void> {
        const check = ValidateSimpleEmailLocalPart(this.state.EmailLocalPartDraft);
        if (!check.Valid) return;
        const remote = asRemote(this.ProviderToUse);
        if (!remote) return;
        this.patch({ IsCheckingEmail: true, EmailCheckResult: null });
        try {
            const res = await remote.RouteOperation<
                { LocalPart: string; Domain: string; AgentID?: string },
                AgentSimpleEmailCheckResult
            >(CHECK_EMAIL_AVAILABILITY_OP_KEY, {
                LocalPart: check.Normalized,
                Domain: this.state.EmailDomain,
                AgentID: this.state.CreateNewMode ? undefined : (this.state.SelectedAgentID ?? undefined),
            });
            if (res.Success && res.Output) {
                this.patch({ EmailCheckResult: res.Output });
            } else {
                this.patch({
                    EmailCheckResult: {
                        Available: false,
                        NormalizedAddress: `${check.Normalized}@${this.state.EmailDomain}`,
                        Message: res.ErrorMessage || 'Could not verify availability.',
                        Suggestions: [],
                    },
                });
            }
        } finally {
            this.patch({ IsCheckingEmail: false });
        }
    }

    private async saveAndFinish(): Promise<void> {
        const remote = asRemote(this.ProviderToUse);
        if (!remote) {
            this.patch({ ErrorMessage: 'Remote operation provider is unavailable.' });
            return;
        }
        this.patch({ IsSaving: true, ErrorMessage: null });
        try {
            const res = await remote.RouteOperation<
                AgentInboxCreatePersonalAgentInput,
                AgentInboxCreatePersonalAgentOutput
            >(AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY, {
                AgentID: this.state.CreateNewMode ? null : this.state.SelectedAgentID,
                AgentName: this.state.CreateNewMode ? this.state.NewAgentNameDraft : null,
                EmailLocalPart: this.state.EmailLocalPartDraft || null,
                EmailDomain: this.state.EmailDomain,
                PhoneNumber: this.state.PhoneDraft || null,
                PhoneVerified: this.state.PhoneVerified,
                StarterPresetKey: this.state.SelectedPresetKey as AgentChannelPresetKey,
            });
            if (!res.Success || !res.Output) {
                this.patch({ ErrorMessage: res.ErrorMessage || 'Failed to save personal agent setup.' });
                return;
            }
            this.Completed.emit({
                AgentID: res.Output.AgentID,
                AgentName: res.Output.AgentName,
                EmailAddress: res.Output.EmailAddress,
                PhoneNumber: res.Output.PhoneNumber,
                PhoneVerified: res.Output.PhoneVerified,
                SelectedPresetKey: res.Output.AppliedPresetKey,
            });
        } catch (err) {
            this.patch({ ErrorMessage: err instanceof Error ? err.message : 'Failed to save setup.' });
        } finally {
            this.patch({ IsSaving: false });
        }
    }

    private patch(next: Partial<AgentGuidedSetupState>): void {
        this.state = { ...this.state, ...next };
        this.controller?.SetState(this.state);
        this.cdr.markForCheck();
    }
}
