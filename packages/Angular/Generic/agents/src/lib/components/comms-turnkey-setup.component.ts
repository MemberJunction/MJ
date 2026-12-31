/**
 * @fileoverview L3A MJ-connected Angular wrapper mounting L1 `MJCommsTurnkeySetupController`
 * and invoking `CommsSetup.GetState` + `CommsSetup.SaveOrgAgentPolicies` via `ProviderToUse`.
 * @module @memberjunction/ng-agents
 */

import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import {
    COMMS_SETUP_GET_STATE_OP_KEY,
    COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY,
    type CommsSetupGetStateOutput,
    type CommsSetupSaveOrgPoliciesInput,
    type CommsSetupSaveOrgPoliciesOutput,
} from '@memberjunction/ai-core-plus';
import type { CommsTurnkeySetupState, CommsTurnkeyStepItem } from '@memberjunction/agent-ux-core';
import { MJCommsTurnkeySetupController } from '@memberjunction/agent-ux-core/dom';
import type { IRemoteOperationProvider } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

function asRemote(p: unknown): IRemoteOperationProvider | null {
    return p && typeof (p as Partial<IRemoteOperationProvider>).RouteOperation === 'function'
        ? (p as IRemoteOperationProvider)
        : null;
}

@Component({
    standalone: false,
    selector: 'mj-comms-turnkey-setup',
    host: { 'data-mj-ui-layer': 'L3A', 'data-mj-ui-name': 'mj-comms-turnkey-setup', style: 'display:block;width:100%;' },
    template: `<div #l1Host style="width:100%;"></div>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJCommsTurnkeySetupComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnDestroy
{
    private readonly cdr = inject(ChangeDetectorRef);
    @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

    @Output() public readonly Loaded = new EventEmitter<void>();

    private controller: MJCommsTurnkeySetupController | null = null;
    private state: CommsTurnkeySetupState = {
        IsLoading: false,
        IsSavingPolicies: false,
        ActiveStepKey: 'notifications',
        Steps: [
            { StepKey: 'notifications', Title: 'Notifications', Subtitle: 'M365 Shared Mailbox + RBAC', Status: 'not_started', StatusDetail: 'Not yet checked.' },
            { StepKey: 'agent_email', Title: 'Agent Email', Subtitle: 'SendGrid Inbound Parse + DNS', Status: 'not_started', StatusDetail: 'Not yet checked.' },
            { StepKey: 'sender_dkim', Title: 'Sender DKIM', Subtitle: 'SPF / DKIM / DMARC Alignment', Status: 'not_started', StatusDetail: 'Not yet checked.' },
            { StepKey: 'texting', Title: 'Texting (SMS)', Subtitle: 'Twilio + A2P 10DLC', Status: 'not_started', StatusDetail: 'Not yet checked.' },
            { StepKey: 'org_policies', Title: 'Org Policies', Subtitle: 'Spend Caps & Colleague Domains', Status: 'not_started', StatusDetail: 'Not yet loaded.' },
        ],
        M365SharedMailbox: '',
        M365SecretExpiresAt: '',
        M365SecretExpiryWarning: null,
        M365RbacPropagationNotice: true,
        SendGridInboundDomain: '',
        SendGridBasicAuthReady: false,
        EmergencyPauseAllAgentInboxes: false,
        OrgDailySpendCapUSD: 25,
        PerSenderDailySpendCapUSD: 5,
        ColleagueDomainsText: '',
        BannerStyle: null,
        BannerText: null,
    };

    public ngAfterViewInit(): void {
        const host = this.l1Host?.nativeElement;
        if (!host) return;
        this.controller = new MJCommsTurnkeySetupController({
            Container: host,
            InitialState: this.state,
            Callbacks: {
                OnSelectStep: (k) => this.patch({ ActiveStepKey: k }),
                OnRefresh: () => void this.Refresh(),
                OnEmergencyPauseToggle: (p) => this.patch({ EmergencyPauseAllAgentInboxes: p }),
                OnOrgDailySpendCapChange: (v) => this.patch({ OrgDailySpendCapUSD: v }),
                OnPerSenderDailySpendCapChange: (v) => this.patch({ PerSenderDailySpendCapUSD: v }),
                OnColleagueDomainsChange: (t) => this.patch({ ColleagueDomainsText: t }),
                OnSaveOrgPolicies: () => void this.saveOrgPolicies(),
            },
        });
        void this.Refresh();
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    public async Refresh(): Promise<void> {
        const remote = asRemote(this.ProviderToUse);
        if (!remote) {
            this.Loaded.emit();
            return;
        }
        this.patch({ IsLoading: true, BannerText: null });
        try {
            const res = await remote.RouteOperation<Record<string, never>, CommsSetupGetStateOutput>(
                COMMS_SETUP_GET_STATE_OP_KEY,
                {} as Record<string, never>,
            );
            if (!res.Success || !res.Output || !res.Output.Success) {
                this.patch({
                    BannerStyle: 'error',
                    BannerText: res.Output?.ErrorMessage || res.ErrorMessage || 'Failed to load setup state.',
                });
                return;
            }
            const out = res.Output;
            const hasM365 = out.Providers.some((p) => p.Name.toLowerCase().includes('microsoft') && p.Status === 'Active');
            const hasSendGrid = out.Providers.some((p) => p.Name.toLowerCase().includes('sendgrid') && p.Status === 'Active');
            const hasTwilio = out.Providers.some((p) => p.Name.toLowerCase().includes('twilio') && p.Status === 'Active');
            const steps: CommsTurnkeyStepItem[] = [
                {
                    StepKey: 'notifications',
                    Title: 'Notifications',
                    Subtitle: 'M365 Shared Mailbox + RBAC',
                    Status: hasM365 ? 'configured' : 'not_started',
                    StatusDetail: hasM365 ? 'Microsoft Graph communication provider is active.' : 'Configure Microsoft Graph shared mailbox + RBAC.',
                },
                {
                    StepKey: 'agent_email',
                    Title: 'Agent Email',
                    Subtitle: 'SendGrid Inbound Parse + DNS',
                    Status: hasSendGrid ? 'configured' : 'not_started',
                    StatusDetail: hasSendGrid
                        ? `SendGrid active (${out.OrgPolicies.AgentEmailSubdomain || 'inbound parse domain configurable'}).`
                        : 'Activate SendGrid Inbound Parse and configure Basic Auth + MX.',
                },
                {
                    StepKey: 'sender_dkim',
                    Title: 'Sender DKIM',
                    Subtitle: 'SPF / DKIM / DMARC Alignment',
                    Status: out.ActiveSenderCount > 0 ? 'configured' : 'not_started',
                    StatusDetail: `${out.ActiveSenderCount} verified active sender(s) configured.`,
                },
                {
                    StepKey: 'texting',
                    Title: 'Texting (SMS)',
                    Subtitle: 'Twilio + A2P 10DLC',
                    Status: hasTwilio ? 'configured' : 'not_started',
                    StatusDetail: hasTwilio ? 'Twilio SMS provider is active.' : 'Optional: configure Twilio SMS + A2P 10DLC.',
                },
                {
                    StepKey: 'org_policies',
                    Title: 'Org Policies',
                    Subtitle: 'Spend Caps & Colleague Domains',
                    Status: out.OrgPolicies.AllAgentInboxesPaused ? 'warning' : 'configured',
                    StatusDetail: out.OrgPolicies.AllAgentInboxesPaused
                        ? 'EMERGENCY PAUSE ACTIVE — all agent inboxes halted.'
                        : `Daily cap $${out.OrgPolicies.DailySpendCapUSD ?? 25} / per-sender $${out.OrgPolicies.PerSenderDailySpendCapUSD ?? 5}.`,
                },
            ];

            this.patch({
                Steps: steps,
                SendGridInboundDomain: out.OrgPolicies.AgentEmailSubdomain ?? '',
                SendGridBasicAuthReady: hasSendGrid,
                EmergencyPauseAllAgentInboxes: Boolean(out.OrgPolicies.AllAgentInboxesPaused),
                OrgDailySpendCapUSD: out.OrgPolicies.DailySpendCapUSD ?? 25,
                PerSenderDailySpendCapUSD: out.OrgPolicies.PerSenderDailySpendCapUSD ?? 5,
                ColleagueDomainsText: (out.OrgPolicies.ColleagueDomains ?? []).join(', '),
            });
        } catch (err) {
            this.patch({
                BannerStyle: 'error',
                BannerText: err instanceof Error ? err.message : 'Failed to load communications setup state.',
            });
        } finally {
            this.patch({ IsLoading: false });
            this.Loaded.emit();
        }
    }

    private async saveOrgPolicies(): Promise<void> {
        const remote = asRemote(this.ProviderToUse);
        if (!remote) return;
        this.patch({ IsSavingPolicies: true, BannerText: null });
        try {
            const colleagueDomains = this.state.ColleagueDomainsText.split(/[,\n]/)
                .map((d) => d.trim().toLowerCase())
                .filter((d) => d.length > 0);
            const res = await remote.RouteOperation<
                CommsSetupSaveOrgPoliciesInput,
                CommsSetupSaveOrgPoliciesOutput
            >(COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY, {
                AllAgentInboxesPaused: this.state.EmergencyPauseAllAgentInboxes,
                DailySpendCapUSD: this.state.OrgDailySpendCapUSD,
                PerSenderDailySpendCapUSD: this.state.PerSenderDailySpendCapUSD,
                ColleagueDomains: colleagueDomains,
                AgentEmailSubdomain: this.state.SendGridInboundDomain || null,
            });
            if (!res.Success || !res.Output?.Success) {
                this.patch({
                    BannerStyle: 'error',
                    BannerText: res.Output?.ErrorMessage || res.ErrorMessage || 'Failed to save org policies.',
                });
                return;
            }
            this.patch({ BannerStyle: 'success', BannerText: 'Saved org-wide Agent Inbox policies.' });
        } catch (err) {
            this.patch({
                BannerStyle: 'error',
                BannerText: err instanceof Error ? err.message : 'Failed to save org policies.',
            });
        } finally {
            this.patch({ IsSavingPolicies: false });
        }
    }

    private patch(next: Partial<CommsTurnkeySetupState>): void {
        this.state = { ...this.state, ...next };
        this.controller?.SetState(this.state);
        this.cdr.markForCheck();
    }
}
