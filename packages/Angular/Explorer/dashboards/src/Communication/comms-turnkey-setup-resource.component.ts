import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
} from '@angular/core';
import {
    ClassifyCredentialExpiry,
    COMMS_SETUP_GET_STATE_OP_KEY,
    COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY,
    IsExchangeRbacPropagationError,
    type CommsSetupGetStateOutput,
    type CommsSetupSaveOrgPoliciesInput,
    type CommsSetupSaveOrgPoliciesOutput,
    type TurnkeyCommsStepState,
    type TurnkeyCommsStepStatus,
} from '@memberjunction/ai-core-plus';
import {
    type IMetadataProvider,
    type IRemoteOperationProvider,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

const SECRET_EXPIRY_WARN_DAYS = 30; // Early-warning window before Entra ID client secret expires

function isRemoteOperationProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRemoteOperationProvider {
    return typeof (provider as unknown as Partial<IRemoteOperationProvider>).RouteOperation === 'function';
}

/**
 * 5-Step Turnkey Admin Communications Setup Resource Component.
 *
 * SAFETY BOUNDARY (Admin Governance Surface):
 * Exposes ONLY read-only navigation/inspection tools (`SelectSetupStep`, `RefreshSetupStatus`)
 * to the ambient agent context. NEVER exposes credential writes, test-send execution, DNS changes,
 * kill-switch toggling, or org-policy saves to agents — human administrators commit changes directly.
 */
@RegisterClass(BaseResourceComponent, 'CommunicationsTurnkeySetupResource')
@Component({
    standalone: false,
    selector: 'mj-comms-turnkey-setup-resource',
    templateUrl: './comms-turnkey-setup-resource.component.html',
    styleUrls: ['./comms-turnkey-setup-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommunicationsTurnkeySetupResourceComponent extends BaseResourceComponent implements AfterViewInit {
    public IsLoading = false;
    public IsSavingPolicies = false;
    public ActiveStepKey: TurnkeyCommsStepState['StepKey'] = 'notifications';

    // All steps initialize as not_started until verified against live server state
    public Steps: TurnkeyCommsStepState[] = [
        { StepKey: 'notifications', Title: 'Notifications', Subtitle: 'M365 Shared Mailbox + RBAC', Status: 'not_started', StatusDetail: 'Not yet checked.' },
        { StepKey: 'agent_email', Title: 'Agent Email', Subtitle: 'SendGrid Inbound Parse + DNS', Status: 'not_started', StatusDetail: 'Not yet checked.' },
        { StepKey: 'sender_dkim', Title: 'Sender DKIM', Subtitle: 'SPF / DKIM / DMARC Alignment', Status: 'not_started', StatusDetail: 'Not yet checked.' },
        { StepKey: 'texting', Title: 'Texting (SMS)', Subtitle: 'Twilio + A2P 10DLC', Status: 'not_started', StatusDetail: 'Not yet checked.' },
        { StepKey: 'org_policies', Title: 'Org Policies', Subtitle: 'Spend Caps & Colleague Domains', Status: 'not_started', StatusDetail: 'Not yet loaded.' },
    ];

    // Step 1 — M365 Shared Mailbox (empty until configured by admin)
    public M365SharedMailbox = '';
    public M365TenantID = '';
    public M365ClientID = '';
    public M365SecretExpiresAt = '';
    public M365SecretExpiryState: 'expired' | 'expiring' | 'healthy' | 'unknown' = 'unknown';
    public M365SecretExpiryWarningDays: number | null = null;
    public M365PropagationWaiting = false;

    // Step 2 — SendGrid Agent Email
    public AgentEmailSubdomain = '';
    public InboundParseWebhookUrl = '/webhooks/sendgrid/inbound';
    public BasicAuthPreflightPassed = false;

    // Step 4 — Twilio SMS
    public TwilioMessagingServiceSid = '';
    public TwilioA2pStatus = 'Not verified';

    // Step 5 — Org-Wide Policies (authoritative values hydrated from MJ: Application Settings)
    public OrgDailySpendCapUSD = 25;
    public OrgPerSenderSpendCapUSD = 5;
    public ColleagueDomains: string[] = [];
    public NewColleagueDomainInput = '';
    public AllAgentInboxesPaused = false;

    public StatusBannerKind: 'ok' | 'info' | 'warn' | 'error' = 'info';
    public StatusBannerMessage = '';

    constructor(private readonly cdr: ChangeDetectorRef) {
        super();
    }

    public ngAfterViewInit(): void {
        void this.RefreshSetupStatus();
        this.registerReadOnlyAgentTools();
        this.publishAgentContext();
        this.NotifyLoadComplete();
    }

    public get CompletedStepsCount(): number {
        return this.Steps.filter((s) => s.Status === 'passed').length;
    }

    public GetStep(key: TurnkeyCommsStepState['StepKey']): TurnkeyCommsStepState {
        return this.Steps.find((s) => s.StepKey === key) ?? this.Steps[0]!;
    }

    public FormatStepStatus(status: TurnkeyCommsStepStatus): string {
        switch (status) {
            case 'passed': return 'Ready';
            case 'propagating': return 'Propagating';
            case 'in_progress': return 'In Progress';
            case 'failed': return 'Action Needed';
            case 'skipped': return 'Skipped';
            default: return 'Not Configured';
        }
    }

    public SelectStep(key: TurnkeyCommsStepState['StepKey']): void {
        this.ActiveStepKey = key;
        this.StatusBannerMessage = '';
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public async RefreshSetupStatus(): Promise<void> {
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            if (!isRemoteOperationProvider(provider)) {
                this.StatusBannerKind = 'error';
                this.StatusBannerMessage = 'Active provider does not support CommsSetup Remote Operations.';
                return;
            }
            const res = await provider.RouteOperation<Record<string, never>, CommsSetupGetStateOutput>(
                COMMS_SETUP_GET_STATE_OP_KEY,
                {},
            );
            if (!res.Success || !res.Output?.Success) {
                this.StatusBannerKind = 'error';
                this.StatusBannerMessage = res.Output?.ErrorMessage || res.ErrorMessage || 'Failed to load setup state.';
                return;
            }

            const out = res.Output;
            this.OrgDailySpendCapUSD = out.OrgPolicies.DailySpendCapUSD ?? 25;
            this.OrgPerSenderSpendCapUSD = out.OrgPolicies.PerSenderDailySpendCapUSD ?? 5;
            this.ColleagueDomains = [...out.OrgPolicies.ColleagueDomains];
            this.AllAgentInboxesPaused = out.OrgPolicies.AllAgentInboxesPaused;
            if (out.OrgPolicies.AgentEmailSubdomain) {
                this.AgentEmailSubdomain = out.OrgPolicies.AgentEmailSubdomain;
            }

            const activeProviders = new Set(
                out.Providers
                    .filter((p) => p.Status.toLowerCase() === 'active')
                    .map((p) => p.Name.toLowerCase()),
            );

            this.updateStepStatus(
                'notifications',
                activeProviders.has('microsoft graph') && out.ActiveSenderCount > 0 ? 'in_progress' : 'not_started',
                activeProviders.has('microsoft graph')
                    ? 'Microsoft Graph provider active — run test send to verify Exchange RBAC.'
                    : 'Microsoft Graph provider not yet configured.',
            );
            this.updateStepStatus(
                'agent_email',
                activeProviders.has('sendgrid') && Boolean(this.AgentEmailSubdomain) ? 'in_progress' : 'not_started',
                activeProviders.has('sendgrid')
                    ? 'SendGrid provider active — verify DNS records and Basic-auth preflight.'
                    : 'SendGrid provider not yet configured.',
            );
            this.updateStepStatus(
                'sender_dkim',
                this.ColleagueDomains.length > 0 ? 'in_progress' : 'not_started',
                this.ColleagueDomains.length > 0
                    ? `${this.ColleagueDomains.length} colleague domain(s) configured — verify DKIM alignment.`
                    : 'Add a colleague domain in Org Policies first.',
            );
            this.updateStepStatus(
                'texting',
                activeProviders.has('twilio') ? 'in_progress' : 'not_started',
                activeProviders.has('twilio')
                    ? 'Twilio provider active — confirm A2P 10DLC campaign approval.'
                    : 'Twilio SMS provider not yet configured.',
            );
            this.updateStepStatus(
                'org_policies',
                out.OrgPolicies.UpdatedAtIso ? 'passed' : 'in_progress',
                this.AllAgentInboxesPaused
                    ? 'PAUSED org-wide — inbound agent execution halted.'
                    : `Daily cap $${this.OrgDailySpendCapUSD} · Per-sender cap $${this.OrgPerSenderSpendCapUSD}.`,
            );
        } catch (err) {
            this.StatusBannerKind = 'error';
            this.StatusBannerMessage = `Failed to load communications setup state: ${err instanceof Error ? err.message : String(err)}`;
        } finally {
            this.IsLoading = false;
            this.RecalculateSecretExpiry();
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public RecalculateSecretExpiry(): void {
        const cls = ClassifyCredentialExpiry(this.M365SecretExpiresAt, SECRET_EXPIRY_WARN_DAYS);
        this.M365SecretExpiryState = cls.State;
        this.M365SecretExpiryWarningDays = cls.State === 'expired' || cls.State === 'expiring' ? cls.DaysRemaining : null;
        this.cdr.markForCheck();
    }

    public RunM365TestSend(): void {
        if (!this.M365SharedMailbox.trim()) {
            this.StatusBannerKind = 'warn';
            this.StatusBannerMessage = 'Enter a shared mailbox address and configure Microsoft Graph credentials in Providers first.';
            this.cdr.markForCheck();
            return;
        }
        this.StatusBannerKind = 'info';
        this.StatusBannerMessage = 'Use the Communication Providers test-send modal to execute a live Microsoft Graph test send and capture RBAC propagation errors.';
        this.cdr.markForCheck();
    }

    public ClassifyM365ErrorMessage(rawError: string): void {
        if (IsExchangeRbacPropagationError(rawError)) {
            this.M365PropagationWaiting = true;
            this.updateStepStatus(
                'notifications',
                'propagating',
                'Waiting 30-120 minutes for Exchange Online RBAC propagation.',
            );
            this.StatusBannerKind = 'warn';
            this.StatusBannerMessage = 'Exchange Online RBAC permissions are still propagating (typically 30-120 minutes). Retry test send once propagated.';
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public RunBasicAuthPreflight(): void {
        this.StatusBannerKind = 'info';
        this.StatusBannerMessage = 'Verify your reverse proxy forwards the Authorization: Basic header on POST /webhooks/sendgrid/inbound before enabling Inbound Parse.';
        this.cdr.markForCheck();
    }

    public RunSendGridRoundTripTest(): void {
        this.StatusBannerKind = 'info';
        this.StatusBannerMessage = 'Send a test email to an active agent address on your configured subdomain to verify end-to-end SendGrid Inbound Parse delivery.';
        this.cdr.markForCheck();
    }

    public VerifySenderDkim(): void {
        this.StatusBannerKind = 'info';
        this.StatusBannerMessage = 'Send a test email from a colleague mailbox and confirm DKIM-Signature d= aligns with your domain in Inbox Message provenance.';
        this.cdr.markForCheck();
    }

    public RunTwilioTestSms(): void {
        this.StatusBannerKind = 'info';
        this.StatusBannerMessage = 'Configure Twilio credentials and A2P 10DLC campaign in Communication Providers, then run a live SMS test.';
        this.cdr.markForCheck();
    }

    public AddColleagueDomain(): void {
        const cleaned = this.NewColleagueDomainInput.trim().toLowerCase().replace(/^@/, '');
        if (!cleaned || !cleaned.includes('.') || this.ColleagueDomains.includes(cleaned)) {
            return;
        }
        this.ColleagueDomains = [...this.ColleagueDomains, cleaned];
        this.NewColleagueDomainInput = '';
        this.cdr.markForCheck();
    }

    public RemoveColleagueDomain(domain: string): void {
        this.ColleagueDomains = this.ColleagueDomains.filter((d) => d !== domain);
        this.cdr.markForCheck();
    }

    public async TogglePauseAllAgentInboxes(): Promise<void> {
        const desiredPaused = !this.AllAgentInboxesPaused;
        await this.persistOrgPolicies(desiredPaused);
    }

    public async SaveOrgPolicies(): Promise<void> {
        await this.persistOrgPolicies(this.AllAgentInboxesPaused);
    }

    private async persistOrgPolicies(allPaused: boolean): Promise<void> {
        const provider = this.ProviderToUse;
        if (!isRemoteOperationProvider(provider)) {
            this.StatusBannerKind = 'error';
            this.StatusBannerMessage = 'Cannot save org policies: active provider does not support Remote Operations.';
            this.cdr.markForCheck();
            return;
        }
        this.IsSavingPolicies = true;
        this.cdr.markForCheck();
        try {
            const payload: CommsSetupSaveOrgPoliciesInput = {
                DailySpendCapUSD: this.OrgDailySpendCapUSD,
                PerSenderDailySpendCapUSD: this.OrgPerSenderSpendCapUSD,
                ColleagueDomains: this.ColleagueDomains,
                AllAgentInboxesPaused: allPaused,
                AgentEmailSubdomain: this.AgentEmailSubdomain.trim() || null,
            };
            const res = await provider.RouteOperation<CommsSetupSaveOrgPoliciesInput, CommsSetupSaveOrgPoliciesOutput>(
                COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY,
                payload,
            );
            if (!res.Success || !res.Output?.Success || !res.Output.OrgPolicies) {
                this.StatusBannerKind = 'error';
                this.StatusBannerMessage =
                    res.Output?.ErrorMessage || res.ErrorMessage || 'Failed to save org-wide agent inbox policies.';
                return;
            }
            // Hydrate authoritative server-acknowledged state ONLY after DB save succeeds
            const saved = res.Output.OrgPolicies;
            this.OrgDailySpendCapUSD = saved.DailySpendCapUSD ?? this.OrgDailySpendCapUSD;
            this.OrgPerSenderSpendCapUSD = saved.PerSenderDailySpendCapUSD ?? this.OrgPerSenderSpendCapUSD;
            this.ColleagueDomains = [...saved.ColleagueDomains];
            this.AllAgentInboxesPaused = saved.AllAgentInboxesPaused;
            this.StatusBannerKind = saved.AllAgentInboxesPaused ? 'warn' : 'ok';
            this.StatusBannerMessage = saved.AllAgentInboxesPaused
                ? 'Saved: all personal agent inboxes are now PAUSED org-wide. Inbound messages continue to archive safely.'
                : 'Saved: org-wide agent inbox policies are active.';
            await this.RefreshSetupStatus();
        } catch (err) {
            this.StatusBannerKind = 'error';
            this.StatusBannerMessage = `Failed to persist org policies: ${err instanceof Error ? err.message : String(err)}`;
        } finally {
            this.IsSavingPolicies = false;
            this.cdr.markForCheck();
        }
    }

    public override async GetResourceDisplayName(): Promise<string> {
        return 'Communications Setup';
    }

    public override async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-wand-magic-sparkles';
    }

    private updateStepStatus(
        key: TurnkeyCommsStepState['StepKey'],
        status: TurnkeyCommsStepStatus,
        detail: string,
    ): void {
        this.Steps = this.Steps.map((s) =>
            s.StepKey === key ? { ...s, Status: status, StatusDetail: detail } : s,
        );
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(this, {
            Surface: 'CommunicationsTurnkeySetup',
            ActiveStepKey: this.ActiveStepKey,
            CompletedStepsCount: this.CompletedStepsCount,
            TotalStepsCount: this.Steps.length,
            M365SecretExpiryState: this.M365SecretExpiryState,
            M365SecretExpiryWarningDays: this.M365SecretExpiryWarningDays,
            M365PropagationWaiting: this.M365PropagationWaiting,
            BasicAuthPreflightPassed: this.BasicAuthPreflightPassed,
            AllAgentInboxesPaused: this.AllAgentInboxesPaused,
            ColleagueDomainCount: this.ColleagueDomains.length,
        });
    }

    private registerReadOnlyAgentTools(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SelectSetupStep',
                Description: 'Switch the visible turnkey communications setup step (read-only navigation).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        StepKey: {
                            type: 'string',
                            enum: ['notifications', 'agent_email', 'sender_dkim', 'texting', 'org_policies'],
                        },
                    },
                    required: ['StepKey'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const key = params['StepKey'] as TurnkeyCommsStepState['StepKey'];
                    if (!this.Steps.some((s) => s.StepKey === key)) {
                        return { Success: false, ErrorMessage: `Unknown setup step '${String(key)}'.` };
                    }
                    this.SelectStep(key);
                    return { Success: true, Data: { ActiveStepKey: this.ActiveStepKey } };
                },
            },
            {
                Name: 'RefreshSetupStatus',
                Description: 'Refresh the read-only verification status of all 5 communications setup steps.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.RefreshSetupStatus();
                    return { Success: true, Data: { CompletedStepsCount: this.CompletedStepsCount } };
                },
            },
        ]);
    }
}

export function LoadCommunicationsTurnkeySetupResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
