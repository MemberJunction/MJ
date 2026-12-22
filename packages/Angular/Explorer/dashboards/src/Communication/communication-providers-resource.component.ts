import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, Output, EventEmitter } from '@angular/core';
import {
    ResourceData,
    MJCommunicationProviderEntity,
    MJAIBridgeAgentIdentityEntity,
    MJCredentialEntity,
    type CommsProviderLogAggregate,
} from '@memberjunction/core-entities';
import {
    IndexByUUID,
    RegisterClass,
    UUIDMap,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    NavigationService,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { type IMetadataProvider, RunView, CompositeKey, type RunViewResult } from '@memberjunction/core';
import { CopyTextToClipboard, LoadCommsLogAggregates, OpenCommunicationNavItem } from './communication-ui.helpers';
import type { CommunicationLogsProviderFilter } from './communication-logs-resource.component';

type ProviderEnterpriseScopeMode = MJCommunicationProviderEntity['EnterpriseScopeMode'];
/** Columns projected for the credential-binding lookup; the row type below matches it exactly. */
const PROVIDER_CREDENTIAL_FIELDS = ['ID', 'Name', 'IsActive', 'CredentialType'] as const satisfies ReadonlyArray<keyof MJCredentialEntity>;
type ProviderCredentialRow = Pick<MJCredentialEntity, (typeof PROVIDER_CREDENTIAL_FIELDS)[number]>;
type CredentialBindStatus = 'Active' | 'Inactive' | 'Unbound';
type ComplianceTabTarget = 'senders' | 'domains';

interface EnterpriseScopeOption {
    Value: ProviderEnterpriseScopeMode;
    Label: string;
    Summary: string;
}

interface ProviderCardData {
    Entity: MJCommunicationProviderEntity;
    SentCount: number;
    SuccessRate: number;
    FailedCount: number;
    EventCount24h: number;
    CredentialStatus: CredentialBindStatus;
    CredentialName: string | null;
    IconClass: string;
    LogoClass: string;
    ScopeLabel: string;
    ScopeBadgeClass: string;
    DescriptionText: string;
}

interface WebhookIngressViewModel {
    Provider: MJCommunicationProviderEntity;
    ProviderKey: string;
    WebhookRoute: string;
    InboundRoute: string | null;
    CredentialStatus: CredentialBindStatus;
    BoundCredential: ProviderCredentialRow | null;
    EventCount24h: number;
}

@RegisterClass(BaseResourceComponent, 'CommunicationProvidersResource')
@Component({
    standalone: false,
    selector: 'mj-communication-providers-resource',
    templateUrl: './communication-providers-resource.component.html',
    styleUrls: ['./communication-providers-resource.component.css'],
    host: { '[class.comms-embedded]': 'Embedded' },
})
export class CommunicationProvidersResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.providers.prefs.v1';
    private static readonly COPIED_BADGE_DURATION_MS = 2_000; // brief visual confirmation duration after copying a route

    private static readonly STATS_WINDOW_HOURS = 24; // provider cards report "last 24h" delivery statistics

    /** When true the parent left-nav shell owns page identity; render `mj-page-header-interior` instead of the full page chrome. */
    @Input() public Embedded = false;

    /** Emits the provider (id + display name) whose logs should be shown; the Logs surface filters by `CommunicationProviderID`. */
    @Output() ViewProviderLogsRequested = new EventEmitter<CommunicationLogsProviderFilter>();
    @Output() NavigateToComplianceTab = new EventEmitter<ComplianceTabTarget>();

    private pendingProviderParam: string | null = null;
    private credentials: ProviderCredentialRow[] = [];
    private eventCountByProviderId = new UUIDMap<number>();
    private copiedResetTimer: ReturnType<typeof setTimeout> | null = null;

    public isLoading = false;
    public ProviderCards: ProviderCardData[] = [];
    public AgentUtilityMailboxes: MJAIBridgeAgentIdentityEntity[] = [];

    public readonly ScopeOptions: EnterpriseScopeOption[] = [
        {
            Value: 'UtilityMailboxesOnly',
            Label: 'Utility Mailboxes Only (Recommended Default)',
            Summary: 'Enterprise credentials only access dedicated Agent Utility Mailboxes registered in MJ: AI Bridge Agent Identities. Personal user inbox & calendar access is blocked at the server gate.',
        },
        {
            Value: 'SecurityGroupScoped',
            Label: 'Security Group / ApplicationAccessPolicy Scoped',
            Summary: 'Enterprise credentials are restricted by an Exchange Online ApplicationAccessPolicy or Google Workspace OU/Group. Live preflight verification (VerifyMailboxAccess) confirms each user mailbox before enabling personal inbox/calendar tools.',
        },
        {
            Value: 'TenantWide',
            Label: 'Tenant-Wide App Access',
            Summary: 'Enterprise app credentials can access any corporate mailbox matching AllowedEmailDomains (pinned strictly on the server to ContextUser.Email).',
        },
    ];

    public ActiveGovernanceProvider: MJCommunicationProviderEntity | null = null;
    public ActiveWebhookIngress: WebhookIngressViewModel | null = null;
    public CopiedRouteKey: 'webhook' | 'inbound' | null = null;

    public DraftEnterpriseScopeMode: ProviderEnterpriseScopeMode = 'UtilityMailboxesOnly';
    public DraftAllowedEmailDomains = '';
    public DraftSupportsCalendar = false;
    public DraftSupportsFreeBusy = false;
    public IsSavingGovernance = false;
    public GovernanceSaveMessage = '';
    public GovernanceSaveError = '';

    /** @deprecated Use {@link ProviderCards}. */
    public get providerCards(): ProviderCardData[] {
        return this.ProviderCards;
    }
    /** @deprecated Use {@link ProviderCards}. */
    public set providerCards(value: ProviderCardData[]) {
        this.ProviderCards = value;
    }

    /** Set when the provider list itself failed to load; rendered as an error alert. */
    public LoadError = '';
    /** Set when only the 24h delivery statistics are unavailable; provider cards still render with empty stats. */
    public StatsNotice = '';

    constructor(private cdr: ChangeDetectorRef, private navService: NavigationService) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<{ LastProviderId?: string }>(
            CommunicationProvidersResourceComponent.PREFS_SETTING,
            {},
            (raw) => {
                const id = raw['LastProviderId'];
                return typeof id === 'string' && id.length > 0 ? { LastProviderId: id } : {};
            },
        );
        const params = this.GetQueryParams();
        this.pendingProviderParam = params['providerId'] || prefs.LastProviderId || null;
        await this.loadData();
        if (this.pendingProviderParam && params['providerId']) {
            const match = this.findProviderCardById(this.pendingProviderParam);
            if (match) {
                this.OpenGovernanceModal(match.Entity);
            }
        }
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        // Supersede any in-flight load so it does not touch a destroyed view.
        this.loadRequestToken++;
        if (this.copiedResetTimer) {
            clearTimeout(this.copiedResetTimer);
            this.copiedResetTimer = null;
        }
        void FlushPendingUserJsonSetting(CommunicationProvidersResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        // Embedded in the Communications shell this tab has no tab id, so the base class delivers
        // every Explorer tab's params here. They are not this tab's state: ignore them.
        if (this.Embedded) {
            return;
        }
        const providerId = params['providerId'];
        if (!providerId) {
            if (this.ActiveGovernanceProvider) {
                this.CloseGovernanceModal();
            }
            return;
        }
        const match = this.findProviderCardById(providerId);
        if (match && !UUIDsEqual(this.ActiveGovernanceProvider?.ID, match.Entity.ID)) {
            this.OpenGovernanceModal(match.Entity);
        }
    }

    /** Incremented per load (and on destroy) so a slower, older response cannot overwrite a newer one. */
    private loadRequestToken = 0;

    public async loadData(): Promise<void> {
        const token = ++this.loadRequestToken;
        this.isLoading = true;
        this.cdr.detectChanges();
        try {
            const [providersResult, identitiesResult, credentialsResult] = await this.runProviderViews();
            if (token !== this.loadRequestToken) {
                return;
            }
            this.credentials = credentialsResult.Success ? (credentialsResult.Results as ProviderCredentialRow[]) : [];
            this.LoadError = providersResult.Success ? '' : (providersResult.ErrorMessage || 'Failed to load communication providers.');
            if (identitiesResult.Success) {
                this.AgentUtilityMailboxes = identitiesResult.Results as MJAIBridgeAgentIdentityEntity[];
            }
            if (providersResult.Success) {
                const providers = providersResult.Results as MJCommunicationProviderEntity[];
                const aggregatesByProvider = await this.loadProviderAggregates(providers, token);
                if (token !== this.loadRequestToken) {
                    return;
                }
                const credentialsById = IndexByUUID(this.credentials);
                this.ProviderCards = providers.map((p) =>
                    this.buildProviderCard(p, aggregatesByProvider.Get(p.ID) ?? null, credentialsById),
                );
            }
        } catch (error) {
            console.error('Error loading providers:', error);
            if (token === this.loadRequestToken) {
                this.LoadError = error instanceof Error ? error.message : 'Failed to load communication providers.';
            }
        } finally {
            // A superseded load leaves the spinner and view to the newer one.
            if (token === this.loadRequestToken) {
                this.isLoading = false;
                this.cdr.detectChanges();
            }
        }
    }

    /** One batched round trip: [providers, agent utility mailboxes, credentials]. */
    private runProviderViews(): Promise<RunViewResult[]> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        return rv.RunViews([
            {
                EntityName: 'MJ: Communication Providers',
                OrderBy: 'Name ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: AI Bridge Agent Identities',
                ExtraFilter: `IdentityType = 'Email'`,
                OrderBy: 'DisplayName ASC, IdentityValue ASC',
                ResultType: 'entity_object',
            },
            {
                EntityName: 'MJ: Credentials',
                Fields: [...PROVIDER_CREDENTIAL_FIELDS],
                ResultType: 'simple',
            },
        ]);
    }

    /**
     * 24h delivery statistics per provider. The aggregate operation is limited to communications
     * administrators, so a refusal is expected for other users: it sets {@link StatsNotice} and
     * returns an empty map, and the cards render with empty stats instead of not rendering at all.
     */
    private async loadProviderAggregates(
        providers: MJCommunicationProviderEntity[],
        token: number,
    ): Promise<UUIDMap<CommsProviderLogAggregate>> {
        const aggregatesByProvider = new UUIDMap<CommsProviderLogAggregate>();
        const aggregates = providers.length === 0
            ? null
            : await LoadCommsLogAggregates(this.ProviderToUse, {
                Scope: 'Providers',
                WindowHours: CommunicationProvidersResourceComponent.STATS_WINDOW_HOURS,
                ProviderIDs: providers.map((p) => p.ID),
            });
        // Component state is only touched by the load that is still current.
        if (token !== this.loadRequestToken) {
            return aggregatesByProvider;
        }
        this.eventCountByProviderId.Clear();
        this.StatsNotice = aggregates?.ErrorMessage ?? '';
        if (!aggregates) {
            return aggregatesByProvider;
        }
        for (const agg of aggregates.Output?.ProviderAggregates ?? []) {
            aggregatesByProvider.Set(agg.ProviderID, agg);
            this.eventCountByProviderId.Set(agg.ProviderID, agg.EventCount);
        }
        return aggregatesByProvider;
    }

    public OpenWebhookIngressPanel(provider: MJCommunicationProviderEntity): void {
        this.ActiveGovernanceProvider = null;
        const providerKey = this.deriveProviderKey(provider.Name);
        const credentialSegment = provider.DefaultCredentialID || '<credentialId>';
        const boundCredential = provider.DefaultCredentialID
            ? this.credentials.find((c) => UUIDsEqual(c.ID, provider.DefaultCredentialID)) ?? null
            : null;
        const showInbound = provider.SupportsReceiving || this.isEmailOrSmsProvider(provider.Name);

        this.ActiveWebhookIngress = {
            Provider: provider,
            ProviderKey: providerKey,
            WebhookRoute: `/comms/webhooks/${providerKey}/${credentialSegment}`,
            InboundRoute: showInbound ? `/comms/inbound/${providerKey}/${credentialSegment}` : null,
            CredentialStatus: this.resolveCredentialStatus(provider.DefaultCredentialID, boundCredential),
            BoundCredential: boundCredential,
            EventCount24h: this.eventCountByProviderId.Get(provider.ID) ?? 0,
        };
        this.CopiedRouteKey = null;
        this.cdr.detectChanges();
    }

    public CloseWebhookIngressPanel(): void {
        this.ActiveWebhookIngress = null;
        this.CopiedRouteKey = null;
        this.cdr.detectChanges();
    }

    public async CopyRouteToClipboard(route: string, key: 'webhook' | 'inbound'): Promise<void> {
        const copied = await CopyTextToClipboard(route);
        if (!copied) {
            // No "Copied" badge when nothing reached the clipboard (API unavailable or permission refused).
            return;
        }
        this.CopiedRouteKey = key;
        if (this.copiedResetTimer) {
            clearTimeout(this.copiedResetTimer);
        }
        this.copiedResetTimer = setTimeout(() => {
            this.CopiedRouteKey = null;
            this.cdr.detectChanges();
        }, CommunicationProvidersResourceComponent.COPIED_BADGE_DURATION_MS);
        this.cdr.detectChanges();
    }

    public RequestComplianceTab(tab: ComplianceTabTarget): void {
        this.CloseWebhookIngressPanel();
        if (this.Embedded) {
            this.NavigateToComplianceTab.emit(tab);
            return;
        }
        // Open as its own nav item: no shell is listening, so go to Compliance & Admin directly.
        void OpenCommunicationNavItem(this.navigationService, this.Data?.Configuration?.['applicationId'] as string | undefined, 'Compliance & Admin', { tab });
    }

    public OpenGovernanceModal(provider: MJCommunicationProviderEntity): void {
        this.ActiveWebhookIngress = null;
        this.ActiveGovernanceProvider = provider;
        WriteUserJsonSettingDebounced(CommunicationProvidersResourceComponent.PREFS_SETTING, { LastProviderId: provider.ID });
        this.UpdateQueryParams({ providerId: provider.ID });
        this.DraftEnterpriseScopeMode = provider.EnterpriseScopeMode || 'UtilityMailboxesOnly';
        this.DraftAllowedEmailDomains = provider.AllowedEmailDomains || '';
        this.DraftSupportsCalendar = provider.SupportsCalendar;
        this.DraftSupportsFreeBusy = provider.SupportsFreeBusy;
        this.GovernanceSaveMessage = '';
        this.GovernanceSaveError = '';
        this.cdr.detectChanges();
    }

    public CloseGovernanceModal(): void {
        if (this.IsSavingGovernance) {
            return;
        }
        this.ActiveGovernanceProvider = null;
        this.UpdateQueryParams({ providerId: null });
        this.GovernanceSaveMessage = '';
        this.GovernanceSaveError = '';
        this.cdr.detectChanges();
    }

    public OnScopeModeChange(mode: ProviderEnterpriseScopeMode): void {
        this.DraftEnterpriseScopeMode = mode;
        this.cdr.detectChanges();
    }

    public async SaveGovernanceConfig(): Promise<void> {
        if (!this.ActiveGovernanceProvider) {
            return;
        }
        try {
            this.IsSavingGovernance = true;
            this.GovernanceSaveMessage = '';
            this.GovernanceSaveError = '';
            this.cdr.detectChanges();

            this.ActiveGovernanceProvider.EnterpriseScopeMode = this.DraftEnterpriseScopeMode;
            const trimmedDomains = this.DraftAllowedEmailDomains.trim();
            this.ActiveGovernanceProvider.AllowedEmailDomains = trimmedDomains.length > 0 ? trimmedDomains : null;
            this.ActiveGovernanceProvider.SupportsCalendar = this.DraftSupportsCalendar;
            this.ActiveGovernanceProvider.SupportsFreeBusy = this.DraftSupportsFreeBusy;

            const savedId = this.ActiveGovernanceProvider.ID;
            const saved = await this.ActiveGovernanceProvider.Save();
            if (saved) {
                this.GovernanceSaveMessage = 'Enterprise governance and calendar capabilities saved.';
                await this.loadData();
                const refreshed = this.ProviderCards.find((c) => UUIDsEqual(c.Entity.ID, savedId))?.Entity;
                if (refreshed) {
                    this.ActiveGovernanceProvider = refreshed;
                }
            } else {
                const msg = this.ActiveGovernanceProvider.LatestResult?.CompleteMessage || 'Failed to save provider settings.';
                this.GovernanceSaveError = msg;
            }
        } catch (err) {
            this.GovernanceSaveError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSavingGovernance = false;
            this.cdr.detectChanges();
        }
    }

    public ConfigureProvider(provider: MJCommunicationProviderEntity): void {
        this.navService.OpenEntityRecord('MJ: Communication Providers', provider.PrimaryKey);
    }

    /** @deprecated Use {@link ConfigureProvider}. */
    public configureProvider(provider: MJCommunicationProviderEntity): void {
        return this.ConfigureProvider(provider);
    }

    public ViewProviderLogs(provider: MJCommunicationProviderEntity): void {
        if (this.Embedded) {
            this.ViewProviderLogsRequested.emit({ ProviderID: provider.ID, ProviderName: provider.Name });
            return;
        }
        // Open as its own nav item: no shell is listening, so go to Logs directly.
        void OpenCommunicationNavItem(this.navigationService, this.Data?.Configuration?.['applicationId'] as string | undefined, 'Logs', { providerId: provider.ID, runId: null });
    }

    /** @deprecated Use {@link ViewProviderLogs}. */
    public viewProviderLogs(provider: MJCommunicationProviderEntity): void {
        return this.ViewProviderLogs(provider);
    }

    public AddNewProvider(): void {
        this.navService.OpenEntityRecord('MJ: Communication Providers', new CompositeKey());
    }

    /** @deprecated Use {@link AddNewProvider}. */
    public addNewProvider(): void {
        return this.AddNewProvider();
    }

    public AddNewAgentIdentity(): void {
        this.navService.OpenEntityRecord('MJ: AI Bridge Agent Identities', new CompositeKey());
    }

    public OpenAgentIdentity(identity: MJAIBridgeAgentIdentityEntity): void {
        this.navService.OpenEntityRecord('MJ: AI Bridge Agent Identities', identity.PrimaryKey);
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Providers';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-server';
    }

    private findProviderCardById(id: string): ProviderCardData | undefined {
        const byId = IndexByUUID(this.ProviderCards, (c) => c.Entity.ID);
        return byId.Get(id);
    }

    private buildProviderCard(
        provider: MJCommunicationProviderEntity,
        aggregate: CommsProviderLogAggregate | null,
        credentialsById: UUIDMap<ProviderCredentialRow>,
    ): ProviderCardData {
        const sent = aggregate?.SentCount ?? 0;
        const failed = aggregate?.FailedCount ?? 0;
        const eventCount24h = aggregate?.EventCount ?? 0;
        const rate = sent > 0 ? parseFloat((((sent - failed) / sent) * 100).toFixed(1)) : 100;
        const boundCredential = provider.DefaultCredentialID ? credentialsById.Get(provider.DefaultCredentialID) ?? null : null;

        return {
            Entity: provider,
            SentCount: sent,
            SuccessRate: rate,
            FailedCount: failed,
            EventCount24h: eventCount24h,
            CredentialStatus: this.resolveCredentialStatus(provider.DefaultCredentialID, boundCredential),
            CredentialName: boundCredential?.Name ?? null,
            IconClass: this.getProviderIcon(provider.Name),
            LogoClass: this.getProviderLogoClass(provider.Name),
            ScopeLabel: this.getScopeLabel(provider.EnterpriseScopeMode),
            ScopeBadgeClass: this.getScopeBadgeClass(provider.EnterpriseScopeMode),
            DescriptionText: provider.Description || this.getProviderDescriptionFallback(provider.Name),
        };
    }

    private resolveCredentialStatus(
        defaultCredentialId: string | null,
        credential: ProviderCredentialRow | null,
    ): CredentialBindStatus {
        if (!defaultCredentialId || !credential) {
            return 'Unbound';
        }
        return credential.IsActive ? 'Active' : 'Inactive';
    }

    private deriveProviderKey(name: string): string {
        const n = (name || '').trim().toLowerCase();
        if (n.includes('sendgrid')) return 'sendgrid';
        if (n.includes('twilio')) return 'twilio';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'msgraph';
        if (n.includes('gmail') || n.includes('google')) return 'gmail';
        if (n.includes('expo')) return 'expo';
        return n.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'provider';
    }

    private isEmailOrSmsProvider(name: string): boolean {
        const n = (name || '').toLowerCase();
        return (
            n.includes('sendgrid') ||
            n.includes('twilio') ||
            n.includes('gmail') ||
            n.includes('google') ||
            n.includes('microsoft') ||
            n.includes('graph') ||
            n.includes('outlook') ||
            n.includes('ses') ||
            n.includes('postmark') ||
            n.includes('mail') ||
            n.includes('sms')
        );
    }

    private getProviderDescriptionFallback(name: string): string {
        const n = (name || '').toLowerCase();
        if (n.includes('expo')) {
            return 'Mobile push notification delivery via Expo Push Service (iOS & Android)';
        }
        return 'No description';
    }

    private getScopeLabel(mode: ProviderEnterpriseScopeMode): string {
        switch (mode) {
            case 'UtilityMailboxesOnly':
                return 'Utility Mailboxes Only';
            case 'SecurityGroupScoped':
                return 'Security Group Scoped';
            case 'TenantWide':
                return 'Tenant-Wide';
            default:
                return mode;
        }
    }

    private getScopeBadgeClass(mode: ProviderEnterpriseScopeMode): string {
        switch (mode) {
            case 'UtilityMailboxesOnly':
                return 'utility';
            case 'SecurityGroupScoped':
                return 'group';
            case 'TenantWide':
                return 'tenant';
            default:
                return 'utility';
        }
    }

    private getProviderIcon(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid') || n.includes('postmark')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('expo') || n.includes('push')) return 'fa-solid fa-mobile-screen-button';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'fa-brands fa-microsoft';
        if (n.includes('aws') || n.includes('ses')) return 'fa-brands fa-aws';
        if (n.includes('slack')) return 'fa-brands fa-slack';
        return 'fa-solid fa-server';
    }

    public ShowTestSendModal = false;
    public TestSendProviderId: string | null = null;
    public TestSendCredentialId: string | null = null;
    public TestSendModalTitle = 'Send Test Email';

    public OpenTestSendModal(provider: MJCommunicationProviderEntity): void {
        this.TestSendProviderId = provider.ID;
        this.TestSendCredentialId = provider.DefaultCredentialID ?? null;
        this.TestSendModalTitle = `Send Test Email — ${provider.Name}`;
        this.ShowTestSendModal = true;
        this.cdr.detectChanges();
    }

    public CloseTestSendModal(): void {
        this.ShowTestSendModal = false;
        this.cdr.detectChanges();
    }

    private getProviderLogoClass(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'sendgrid';
        if (n.includes('postmark')) return 'postmark';
        if (n.includes('twilio')) return 'twilio';
        if (n.includes('expo') || n.includes('push')) return 'expo-push';
        if (n.includes('gmail') || n.includes('google')) return 'gmail';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'msgraph';
        return '';
    }
}
