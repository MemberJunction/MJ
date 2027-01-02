import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import type { InboxAccountLite, InboxChannelTypeLite } from '@memberjunction/connected-accounts-core';
import {
    CanUserManageOrganizationConnectors,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ConnectedAccountsClientService,
    type ConnectDialogPostConnectSaveEvent,
} from '@memberjunction/ng-connected-accounts';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import type { FilterFieldConfig, TabConfig } from '@memberjunction/ng-ui-components';
import type {
    ConnectWizardOAuthSubmitEvent,
    ConnectWizardSecretSubmitEvent,
    ConnectWizardStep,
} from './connect-account-wizard.component';
import {
    type ConnectedAccountApiConnection,
    DisconnectConnectedAccount,
    LoadConnectedAccountsDashboardData,
    ResolveConnectedAccountsApiConnection,
    SaveWorkSurfacePreferenceToggle,
    SetConnectedAccountOrgEnabled,
    SetInboxChannelTypeOrgEnabled,
    StartConnectedAccountOAuth,
    SubmitConnectedAccountSecret,
    ToggleAccountTargetBindingRecord,
} from './connected-accounts-api';
import {
    type AdminConnectorsStatusFilter,
    BuildConnectedAccountsAgentContext,
    CompleteOAuthPendingConnection,
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountsTab,
    type ConnectedAccountTypeCatalogItem,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    LaunchOAuthConsentPopup,
    type MyAccountsStatusFilter,
    ParseUrlOriginSafe,
} from './connected-accounts-helpers';
import {
    type AdminConnectorCategoryGroup,
    BuildAdminConnectorsFilterFields,
    BuildConnectedAccountsClientTools,
    BuildConnectedAccountsQueryParams,
    BuildMyConnectedAccountItems,
    type ConnectWizardTypeOption,
    GroupAdminAccountTypeCards,
    type MyConnectedAccountItem,
    type MyConnectedAccountsResult,
    ParseConnectedAccountsQueryState,
} from './connected-accounts-view-models';
import {
    type AccountWorkSurfaceControlItem,
    BuildWorkSurfaceBusyKey,
    FormatWorkSurfaceProvenanceDate,
} from './connected-accounts-work-surfaces.helpers';

/** Confirmation payload shown before turning an active Work Surface off and purging its recorded activity. */
export interface PendingWorkSurfaceDisable {
    Account: MJUserConnectedAccountEntity;
    Surface: AccountWorkSurfaceControlItem;
}

/**
 * Top-level **My Connected Accounts** Explorer resource (`ConnectedAccountsResource`).
 *
 * Crisp 2-tab workspace:
 * - **`My Accounts` (Default for all users):** shows only the signed-in user's own connected accounts
 *   (Active + Disconnected / Expired / Revoked / Error / Disabled), with prominent `+ Connect Account`
 *   guided wizard CTA, search & status chips, and direct `Access & Bindings`, `Reconnect`, and `Disconnect`.
 * - **`Organization Connectors` (Owner-only Admin tab, completely hidden from non-Owners):** category-grouped
 *   catalog of `MJ: User Connected Account Types` with labeled `<mj-switch>` Org Access toggles, readiness
 *   badges (`Ready`, `Missing OAuth Credentials`, `Disabled for Org`), and env-var/callback setup hints.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Exposes ONLY read-only navigation, search, category-filter, and refresh client tools to the
 * co-agent. Connecting, disconnecting, org-enablement, submitting API keys/PATs, and mutating account
 * bindings remain strictly human-driven in the UI. Context NEVER includes tokens, secrets, or env hints.
 */
@RegisterClass(BaseResourceComponent, 'ConnectedAccountsResource')
@Component({
    standalone: false,
    selector: 'mj-connected-accounts-resource',
    templateUrl: './connected-accounts-resource.component.html',
    styleUrls: ['./connected-accounts.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectedAccountsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly PREFS_SETTING = 'mj.connectedAccounts.prefs.v1';
    private static readonly SUCCESS_TOAST_DURATION_MS = 3500; // Auto-hide duration for Explorer shell success toasts
    private static readonly ERROR_TOAST_DURATION_MS = 6000; // Auto-hide duration for Explorer shell action error toasts

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly connectedAccountsClient = inject(ConnectedAccountsClientService);
    private cleanupOAuthPopup: (() => void) | null = null;
    private loadSequence = 0;

    public IsLoading = false;
    public ErrorMessage: string | null = null;

    public ActiveTab: ConnectedAccountsTab = 'accounts';
    public SearchText = '';
    public MyStatusFilter: MyAccountsStatusFilter = 'all';
    public AdminCategoryFilter = 'all';
    public AdminStatusFilter: AdminConnectorsStatusFilter = 'all';

    public AccountTypes: ConnectedAccountTypeCatalogItem[] = [];
    public ConnectedAccounts: MJUserConnectedAccountEntity[] = [];
    public AccountBindings: MJUserConnectedAccountBindingEntity[] = [];
    public WorkSurfaceTypes: MJWorkSurfaceTypeEntity[] = [];
    public WorkSurfacePreferences: MJUserWorkSurfacePreferenceEntity[] = [];
    public InboxChannelTypes: InboxChannelTypeLite[] = [];
    public InboxAccounts: InboxAccountLite[] = [];
    public MyAccountsResult: MyConnectedAccountsResult = {
        Items: [],
        AllCount: 0,
        ActiveCount: 0,
        AttentionCount: 0,
    };
    public AdminCategoryGroups: AdminConnectorCategoryGroup[] = [];
    public BusyKeys = new Set<string>();

    // Work Surface turn-off confirmation state
    public PendingSurfaceDisable: PendingWorkSurfaceDisable | null = null;

    // Admin filter popover schema
    public AdminFilterFields: FilterFieldConfig[] = [];
    public AdminFilterValues: Record<string, unknown> = { category: 'all', status: 'all' };

    // Guided + Connect Account wizard modal state
    public WizardVisible = false;
    public WizardStep: ConnectWizardStep = 'select-type';
    public WizardCanChangeType = true;
    public WizardSelectedType: ConnectedAccountTypeCatalogItem | null = null;
    public WizardExistingAccount: MJUserConnectedAccountEntity | null = null;
    public WizardInitialLabel = '';
    public WizardNewlyConnectedAccount: MJUserConnectedAccountEntity | null = null;
    public WizardIsBusy = false;
    public WizardErrorMessage: string | null = null;
    public WizardBusyBindingRecordIds: ReadonlySet<string> = new Set<string>();

    // Access & Bindings slide-out drawer state
    public BindingsDrawerOpen = false;
    public SelectedAccountForBindings: MJUserConnectedAccountEntity | null = null;
    public SelectedAccountTypeForBindings: ConnectedAccountTypeCatalogItem | null = null;
    public AgentTargets: ConnectedAccountBindingTargetOption[] = [];
    public ApplicationTargets: ConnectedAccountBindingTargetOption[] = [];

    public get CanManageOrgConnectors(): boolean {
        return CanUserManageOrganizationConnectors(
            this.ProviderToUse.CurrentUser,
            this.ProviderToUse
        );
    }

    public get TabsConfig(): TabConfig[] {
        if (!this.CanManageOrgConnectors) {
            return [];
        }
        const attentionCount = this.AdminNeedsSetupCount;
        return [
            {
                key: 'accounts',
                icon: 'fa-solid fa-user-check',
                label: 'My Accounts',
                badge: this.MyAccountsResult.AllCount > 0 ? this.MyAccountsResult.AllCount : null,
            },
            {
                key: 'admin',
                icon: 'fa-solid fa-building-shield',
                label: 'Organization Connectors',
                badge: attentionCount > 0 ? attentionCount : null,
                badgeVariant: attentionCount > 0 ? 'warning' : 'default',
            },
        ];
    }

    public get HeaderSubtitle(): string {
        return this.ActiveTab === 'admin' && this.CanManageOrgConnectors
            ? 'Configure which external account connectors are enabled and ready for users in this organization'
            : 'Manage your personal connected accounts and control which AI agents and applications can use them';
    }

    public get SearchPlaceholder(): string {
        return this.ActiveTab === 'admin' && this.CanManageOrgConnectors
            ? 'Search organization connectors, categories, or env prefixes...'
            : 'Search your connected accounts by name, email, label, or status...';
    }

    public get IsMyAccountsFiltered(): boolean {
        return Boolean(this.SearchText.trim()) || this.MyStatusFilter !== 'all';
    }

    public get AdminActiveFilterCount(): number {
        let count = 0;
        if (this.AdminCategoryFilter && this.AdminCategoryFilter !== 'all') {
            count++;
        }
        if (this.AdminStatusFilter !== 'all') {
            count++;
        }
        return count;
    }

    public get AdminReadyCount(): number {
        return this.AccountTypes.filter(
            (t) => t.Status === 'Active' && t.EnabledForOrg && t.PolicyAllowed !== false && t.Configured
        ).length;
    }

    public get AdminNeedsSetupCount(): number {
        return this.AccountTypes.filter(
            (t) => t.Status === 'Active' && t.EnabledForOrg && (t.PolicyAllowed === false || !t.Configured)
        ).length;
    }

    public get ConnectedAccountCount(): number {
        return this.ConnectedAccounts.filter((a) => a.Status === 'Connected').length;
    }

    public get EnabledBindingCount(): number {
        return this.AccountBindings.filter((b) => b.IsEnabled).length;
    }

    public get EnabledWorkSurfaceCount(): number {
        return this.WorkSurfacePreferences.filter((p) => p.IsEnabled).length;
    }

    public override async GetResourceDisplayName(): Promise<string> {
        return 'My Connected Accounts';
    }

    public override async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-plug-circle-bolt';
    }

    public async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.loadPreferences();
        this.applyQueryParams(this.GetQueryParams());
        this.rebuildAdminFilterFields();
        this.registerAgentTools();
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>): void {
        this.applyQueryParams(params);
        this.recomputeViewModels();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public override ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(ConnectedAccountsResourceComponent.PREFS_SETTING);
        this.cleanupOAuthPopupListener();
        super.ngOnDestroy();
    }

    public async LoadData(background = false): Promise<void> {
        const seq = ++this.loadSequence;
        if (!background) {
            this.IsLoading = true;
            this.ErrorMessage = null;
            this.cdr.markForCheck();
        }

        try {
            const loaded = await LoadConnectedAccountsDashboardData(this.ProviderToUse);
            if (seq !== this.loadSequence) {
                return;
            }
            this.AccountTypes = loaded.AccountTypes;
            this.ConnectedAccounts = loaded.ConnectedAccounts;
            this.AccountBindings = loaded.AccountBindings;
            this.AgentTargets = loaded.AgentTargets;
            this.ApplicationTargets = loaded.ApplicationTargets;
            this.WorkSurfaceTypes = loaded.WorkSurfaceTypes;
            this.WorkSurfacePreferences = loaded.WorkSurfacePreferences;
            this.InboxChannelTypes = loaded.InboxChannelTypes;
            this.InboxAccounts = loaded.InboxAccounts;
            if (loaded.ProviderCatalogError) {
                this.ErrorMessage = loaded.ProviderCatalogError;
            }

            // Fail closed: ensure unauthorized callers can never land on the Admin tab
            if (!this.CanManageOrgConnectors && this.ActiveTab === 'admin') {
                this.ActiveTab = 'accounts';
            }

            this.refreshSelectedDrawerAccount();
            this.refreshWizardNewlyConnectedAccount();
            this.rebuildAdminFilterFields();
            this.recomputeViewModels();
            this.publishAgentContext();
        } catch (error) {
            if (seq === this.loadSequence) {
                this.ErrorMessage = error instanceof Error ? error.message : String(error);
            }
        } finally {
            if (seq === this.loadSequence) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }

    public OnTabChange(key: string): void {
        const nextTab: ConnectedAccountsTab =
            key === 'admin' && this.CanManageOrgConnectors ? 'admin' : 'accounts';
        if (nextTab === this.ActiveTab) {
            return;
        }
        this.ActiveTab = nextTab;
        this.applyFilterStateChange();
    }

    public OnSearchChange(value: string): void {
        this.SearchText = value;
        this.applyFilterStateChange();
    }

    public OnMyStatusFilterChange(status: MyAccountsStatusFilter): void {
        this.MyStatusFilter = status;
        this.applyFilterStateChange();
    }

    public ResetMyAccountFilters(): void {
        this.SearchText = '';
        this.MyStatusFilter = 'all';
        this.applyFilterStateChange();
    }

    public OnAdminFilterValuesChange(values: Record<string, unknown>): void {
        if (!this.CanManageOrgConnectors) {
            return;
        }
        const nextCategory = typeof values['category'] === 'string' ? values['category'] : 'all';
        const rawStatus = values['status'];
        const nextStatus: AdminConnectorsStatusFilter =
            rawStatus === 'ready' || rawStatus === 'needs-setup' || rawStatus === 'disabled' ? rawStatus : 'all';
        this.AdminCategoryFilter = nextCategory;
        this.AdminStatusFilter = nextStatus;
        this.AdminFilterValues = { category: nextCategory, status: nextStatus };
        this.applyFilterStateChange();
    }

    public ResetAdminFilters(): void {
        this.AdminCategoryFilter = 'all';
        this.AdminStatusFilter = 'all';
        this.AdminFilterValues = { category: 'all', status: 'all' };
        this.applyFilterStateChange();
    }

    public OpenConnectWizard(): void {
        this.WizardVisible = true;
        this.WizardStep = 'select-type';
        this.WizardCanChangeType = true;
        this.WizardSelectedType = null;
        this.WizardExistingAccount = null;
        this.WizardInitialLabel = '';
        this.WizardNewlyConnectedAccount = null;
        this.WizardIsBusy = false;
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();
    }

    public CloseConnectWizard(): void {
        this.WizardVisible = false;
        this.WizardIsBusy = false;
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();
    }

    public OnWizardSelectType(option: ConnectWizardTypeOption): void {
        this.WizardSelectedType = option.Type;
        this.WizardExistingAccount = option.AlreadyConnectedSingleAccount ? option.ExistingActiveAccount : null;
        this.WizardInitialLabel = option.AlreadyConnectedSingleAccount
            ? option.ExistingActiveAccount?.Label ?? ''
            : '';
        this.WizardNewlyConnectedAccount = null;
        this.WizardErrorMessage = null;
        this.WizardStep = 'configure';
        this.cdr.markForCheck();
    }

    public OnWizardBackToSelectType(): void {
        if (this.WizardIsBusy) {
            return;
        }
        this.WizardStep = 'select-type';
        this.WizardSelectedType = null;
        this.WizardExistingAccount = null;
        this.WizardInitialLabel = '';
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();
    }

    public async OnWizardSubmitOAuth(event: ConnectWizardOAuthSubmitEvent): Promise<void> {
        await this.launchOAuthPopup(event.Type, event.ExistingAccount, event.Label || null, true, event.Scopes);
    }

    public async OnWizardSubmitSecret(event: ConnectWizardSecretSubmitEvent): Promise<void> {
        if (this.WizardIsBusy) {
            return;
        }
        const conn = ResolveConnectedAccountsApiConnection(this.ProviderToUse);
        if (!conn) {
            this.WizardErrorMessage = 'API connection is unavailable.';
            this.cdr.markForCheck();
            return;
        }

        this.WizardIsBusy = true;
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const result = await SubmitConnectedAccountSecret(conn, event.Type.Code, event.Type.Name, {
                Fields: event.Fields,
                Label: event.Label.trim() || null,
                AccountId: event.ExistingAccount?.ID ?? null,
            });
            this.WizardIsBusy = false;
            await this.LoadData();
            this.transitionWizardToBindAgents(
                event.Type,
                result.ConnectedAccountId,
                result.ConnectedAccountId ? null : event.Type.Name
            );
        } catch (error) {
            this.WizardErrorMessage = error instanceof Error ? error.message : String(error);
            this.WizardIsBusy = false;
            this.cdr.markForCheck();
        }
    }

    public async OnWizardToggleAgentBinding(event: {
        Account: MJUserConnectedAccountEntity;
        Target: ConnectedAccountBindingTargetOption;
    }): Promise<void> {
        const nextBusy = new Set(this.WizardBusyBindingRecordIds);
        if (nextBusy.has(event.Target.RecordID)) {
            return;
        }
        nextBusy.add(event.Target.RecordID);
        this.WizardBusyBindingRecordIds = nextBusy;
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();

        try {
            await ToggleAccountTargetBindingRecord(
                this.ProviderToUse,
                this.AccountBindings,
                event.Account,
                event.Target
            );
            await this.LoadData();
        } catch (error) {
            this.WizardErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            const cleared = new Set(this.WizardBusyBindingRecordIds);
            cleared.delete(event.Target.RecordID);
            this.WizardBusyBindingRecordIds = cleared;
            this.cdr.markForCheck();
        }
    }

    public async OnWizardSavePostConnectBindings(event: ConnectDialogPostConnectSaveEvent): Promise<void> {
        if (this.WizardIsBusy) {
            return;
        }
        this.WizardIsBusy = true;
        this.WizardErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const result = await this.connectedAccountsClient.SavePostConnectBindings(
                this.ProviderToUse,
                event.Account,
                event.Submission,
                this.AccountBindings
            );
            if (!result.Success) {
                this.WizardErrorMessage = result.ErrorMessage || 'Failed to save access settings.';
                this.WizardIsBusy = false;
                this.cdr.markForCheck();
                return;
            }
            const summaryParts: string[] = [];
            if (result.EnabledChannelNames.length > 0) {
                summaryParts.push(`enabled ${result.EnabledChannelNames.join(' & ')} in Unified Inbox`);
            }
            if (result.UpdatedAppBindingCount > 0 || result.UpdatedAgentBindingCount > 0) {
                summaryParts.push('saved access bindings');
            }
            this.notifySuccess(
                summaryParts.length > 0
                    ? `Connected account ready — ${summaryParts.join(' and ')}.`
                    : 'Connected account settings saved.'
            );
            this.CloseConnectWizard();
            await this.LoadData(true);
        } catch (error) {
            this.WizardErrorMessage = error instanceof Error ? error.message : String(error);
            this.WizardIsBusy = false;
            this.cdr.markForCheck();
        }
    }

    public OnWizardOpenFullBindings(event: {
        Type: ConnectedAccountTypeCatalogItem;
        Account: MJUserConnectedAccountEntity;
    }): void {
        this.CloseConnectWizard();
        this.OpenBindingsDrawer(event.Type, event.Account);
    }

    public OnWizardGoToAdminConnectors(): void {
        if (!this.CanManageOrgConnectors) {
            return;
        }
        this.CloseConnectWizard();
        this.OnTabChange('admin');
    }

    public async ReconnectItem(item: MyConnectedAccountItem): Promise<void> {
        if (!item.CanReconnect || !item.Type) {
            return;
        }
        if (IsSecretAuthFlow(item.Type.AuthFlow) || IsOAuthAuthFlow(item.Type.AuthFlow)) {
            this.WizardVisible = true;
            this.WizardStep = 'configure';
            this.WizardCanChangeType = false;
            this.WizardSelectedType = item.Type;
            this.WizardExistingAccount = item.Account;
            this.WizardInitialLabel = item.Account.Label ?? '';
            this.WizardNewlyConnectedAccount = null;
            this.WizardIsBusy = false;
            this.WizardErrorMessage = null;
            this.cdr.markForCheck();
        }
    }

    public OpenBindingsDrawerForItem(item: MyConnectedAccountItem): void {
        this.OpenBindingsDrawer(item.Type, item.Account);
    }

    public async DisconnectItem(item: MyConnectedAccountItem): Promise<void> {
        if (!item.CanDisconnect) {
            return;
        }
        const typeCode = item.Type?.Code || item.Account.Type || '';
        const typeName = item.TypeName;
        if (!typeCode) {
            this.notifyError(`Cannot disconnect ${typeName}: account type metadata is missing.`);
            return;
        }
        await this.runBusyAction(`disconnect:${item.Account.ID}`, async () => {
            const conn = ResolveConnectedAccountsApiConnection(this.ProviderToUse);
            if (!conn) {
                throw new Error(`API connection is unavailable to disconnect ${typeName} securely.`);
            }
            await DisconnectConnectedAccount(conn, typeCode, typeName, item.Account.ID);
            this.notifySuccess(`Disconnected ${typeName} account and purged stored credentials.`);
            await this.LoadData();
        });
    }

    public async OnOrgEnabledSwitchChange(type: ConnectedAccountTypeCatalogItem, nextEnabled: boolean): Promise<void> {
        if (!this.CanManageOrgConnectors || nextEnabled === type.EnabledForOrg) {
            return;
        }
        const key = `org-toggle:${type.TypeId}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        const previousEnabled = type.EnabledForOrg;
        const previousPolicyAllowed = type.PolicyAllowed;
        const previousPolicyBlockedReason = type.PolicyBlockedReason;
        type.EnabledForOrg = nextEnabled;
        if (nextEnabled) {
            type.PolicyAllowed = true;
            type.PolicyBlockedReason = null;
        }
        type.Available = nextEnabled && type.PolicyAllowed !== false && type.Configured;
        this.BusyKeys = new Set(this.BusyKeys).add(key);
        this.recomputeViewModels();
        this.cdr.markForCheck();

        try {
            const conn = ResolveConnectedAccountsApiConnection(this.ProviderToUse);
            if (!conn) {
                throw new Error('API connection is unavailable.');
            }
            const confirmed = await SetConnectedAccountOrgEnabled(conn, type.Code, type.Name, nextEnabled);
            this.notifySuccess(`${type.Name} ${confirmed ? 'enabled' : 'disabled'} for your organization.`);
            await this.LoadData();
        } catch (error) {
            type.EnabledForOrg = previousEnabled;
            type.PolicyAllowed = previousPolicyAllowed;
            type.PolicyBlockedReason = previousPolicyBlockedReason;
            type.Available = previousEnabled && type.PolicyAllowed !== false && type.Configured;
            this.recomputeViewModels();
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.clearBusyKey(key);
            this.cdr.markForCheck();
        }
    }

    public async OnInboxChannelOrgSwitchChange(
        type: ConnectedAccountTypeCatalogItem,
        channel: InboxChannelTypeLite,
        nextEnabled: boolean
    ): Promise<void> {
        if (!this.CanManageOrgConnectors || nextEnabled === channel.IsActive) {
            return;
        }
        const key = `org-inbox-channel:${channel.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        const previousActive = channel.IsActive;
        channel.IsActive = nextEnabled;
        this.BusyKeys = new Set(this.BusyKeys).add(key);
        this.recomputeViewModels();
        this.cdr.markForCheck();

        try {
            const conn = ResolveConnectedAccountsApiConnection(this.ProviderToUse);
            if (!conn) {
                throw new Error('API connection is unavailable.');
            }
            const confirmed = await SetInboxChannelTypeOrgEnabled(
                conn,
                type.Code,
                channel.ID,
                channel.DisplayName || channel.Name,
                nextEnabled
            );
            channel.IsActive = confirmed;
            this.notifySuccess(
                `${channel.DisplayName || channel.Name} ${confirmed ? 'enabled' : 'disabled'} for Unified Inbox across your organization.`
            );
            await this.LoadData();
        } catch (error) {
            channel.IsActive = previousActive;
            this.recomputeViewModels();
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.clearBusyKey(key);
            this.cdr.markForCheck();
        }
    }

    public OpenBindingsDrawer(
        type: ConnectedAccountTypeCatalogItem | null,
        account: MJUserConnectedAccountEntity
    ): void {
        this.SelectedAccountForBindings = account;
        this.SelectedAccountTypeForBindings = type;
        this.BindingsDrawerOpen = true;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public CloseBindingsDrawer(): void {
        this.BindingsDrawerOpen = false;
        this.SelectedAccountForBindings = null;
        this.SelectedAccountTypeForBindings = null;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public async OnDrawerBindingsCommitted(): Promise<void> {
        await this.LoadData(true);
    }

    public DismissBanner(): void {
        this.ErrorMessage = null;
        this.cdr.markForCheck();
    }

    public IsWorkSurfaceBusy(accountId: string, surfaceTypeId: string): boolean {
        return this.BusyKeys.has(BuildWorkSurfaceBusyKey(accountId, surfaceTypeId));
    }

    public FormatSurfaceDate(value: Date | string | null | undefined): string | null {
        return FormatWorkSurfaceProvenanceDate(value);
    }

    public HasSurfaceMetaBadges(surface: AccountWorkSurfaceControlItem): boolean {
        return (
            surface.ExclusionsCount > 0 ||
            (surface.SupportsChannelSelection && surface.SelectedChannelsCount > 0) ||
            (surface.IsEnabled && Boolean(surface.AdminOptedInAt || surface.AdminOptedInByName)) ||
            (!surface.IsEnabled && Boolean(surface.UserOptedOutAt))
        );
    }

    public OnWorkSurfaceToggle(item: MyConnectedAccountItem, surface: AccountWorkSurfaceControlItem): void {
        if (surface.IsActiveOnOtherAccount || this.IsWorkSurfaceBusy(item.Account.ID, surface.SurfaceTypeId)) {
            return;
        }
        if (surface.IsEnabled) {
            this.PendingSurfaceDisable = { Account: item.Account, Surface: surface };
            this.cdr.markForCheck();
            return;
        }
        void this.saveWorkSurfaceState(
            item.Account,
            surface,
            true,
            undefined,
            `Enabled ${surface.Name} work surface.`
        );
    }

    public CancelPendingSurfaceDisable(): void {
        this.PendingSurfaceDisable = null;
        this.cdr.markForCheck();
    }

    public async ConfirmPendingSurfaceDisable(): Promise<void> {
        const pending = this.PendingSurfaceDisable;
        this.PendingSurfaceDisable = null;
        this.cdr.markForCheck();
        if (!pending) {
            return;
        }
        await this.saveWorkSurfaceState(
            pending.Account,
            pending.Surface,
            false,
            false,
            `Turned off ${pending.Surface.Name} and cleared recorded activity.`
        );
    }

    public async OnWorkSurfaceDirectMessagesToggle(
        item: MyConnectedAccountItem,
        surface: AccountWorkSurfaceControlItem
    ): Promise<void> {
        if (
            !surface.SupportsDirectMessages ||
            surface.IsActiveOnOtherAccount ||
            this.IsWorkSurfaceBusy(item.Account.ID, surface.SurfaceTypeId)
        ) {
            return;
        }
        const nextIncludeDMs = !surface.IncludeDirectMessages;
        const nextEnabled = nextIncludeDMs ? true : surface.IsEnabled;
        const message = nextIncludeDMs
            ? surface.IsEnabled
                ? `Enabled Direct Messages for ${surface.Name}.`
                : `Enabled ${surface.Name} and Direct Messages.`
            : `Disabled Direct Messages for ${surface.Name} and cleared recorded DM activity.`;
        await this.saveWorkSurfaceState(item.Account, surface, nextEnabled, nextIncludeDMs, message);
    }

    private async saveWorkSurfaceState(
        account: MJUserConnectedAccountEntity,
        surface: AccountWorkSurfaceControlItem,
        isEnabled: boolean,
        includeDirectMessages: boolean | undefined,
        successMessage: string
    ): Promise<void> {
        const key = BuildWorkSurfaceBusyKey(account.ID, surface.SurfaceTypeId);
        await this.runBusyAction(key, async () => {
            await SaveWorkSurfacePreferenceToggle(this.ProviderToUse, {
                Account: account,
                Surface: surface,
                IsEnabled: isEnabled,
                IncludeDirectMessages: includeDirectMessages,
            });
            this.notifySuccess(successMessage);
            await this.LoadData();
        });
    }

    private async runBusyAction(key: string, fn: () => Promise<void>): Promise<void> {
        if (this.BusyKeys.has(key)) {
            return;
        }
        const nextBusy = new Set(this.BusyKeys);
        nextBusy.add(key);
        this.BusyKeys = nextBusy;
        this.cdr.markForCheck();

        try {
            await fn();
        } catch (error) {
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.clearBusyKey(key);
            this.cdr.markForCheck();
        }
    }

    private async launchOAuthPopup(
        type: ConnectedAccountTypeCatalogItem,
        existingAccount: MJUserConnectedAccountEntity | null,
        customLabel: string | null,
        fromWizard: boolean,
        selectedScopes?: readonly string[]
    ): Promise<void> {
        const key = `connect:${type.Code}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        const conn = ResolveConnectedAccountsApiConnection(this.ProviderToUse);
        if (!conn) {
            this.reportOAuthFailure(fromWizard, 'API connection is unavailable for OAuth sign-in.');
            return;
        }

        const nextBusy = new Set(this.BusyKeys);
        nextBusy.add(key);
        this.BusyKeys = nextBusy;
        if (fromWizard) {
            this.WizardIsBusy = true;
            this.WizardErrorMessage = null;
        }
        this.cdr.markForCheck();

        try {
            const resolvedLabel = customLabel !== null ? customLabel.trim() || null : existingAccount?.Label ?? null;
            const scopesString =
                selectedScopes && selectedScopes.length > 0 ? selectedScopes.join(' ') : null;
            const startResult = await StartConnectedAccountOAuth(conn, type.Code, type.Name, {
                Origin: window.location.origin,
                AccountId: existingAccount?.ID ?? null,
                Label: resolvedLabel,
                Scopes: scopesString,
            });
            const expectedOrigin = ParseUrlOriginSafe(conn.BaseUrl);
            if (!expectedOrigin) {
                throw new Error('Unable to verify API origin for OAuth popup sign-in.');
            }
            this.cleanupOAuthPopupListener();
            this.cleanupOAuthPopup = LaunchOAuthConsentPopup({
                AuthorizeUrl: startResult.AuthorizeUrl,
                LaunchUrl: startResult.LaunchUrl,
                ExpectedOrigin: expectedOrigin,
                ExpectedTypeCode: type.Code,
                OnComplete: (payload) => {
                    this.cleanupOAuthPopup = null;
                    if (payload.status === 'pending_completion' && payload.code && payload.state) {
                        void this.finishPendingOAuthConnect(conn, type, payload.code, payload.state, key, fromWizard);
                    } else if (payload.status === 'connected') {
                        this.clearBusyKey(key);
                        void this.handleCompletedOAuthResult(type, null, payload.externalEmail ?? null, fromWizard);
                    } else {
                        this.clearBusyKey(key);
                        this.reportOAuthFailure(fromWizard, payload.error || `Unable to connect ${type.Name}.`);
                    }
                },
                OnManualClose: () => {
                    this.cleanupOAuthPopup = null;
                    this.clearBusyKey(key);
                    if (fromWizard) {
                        this.WizardIsBusy = false;
                    }
                    this.cdr.markForCheck();
                },
            });
            if (!this.cleanupOAuthPopup) {
                this.clearBusyKey(key);
                this.reportOAuthFailure(fromWizard, 'Popup was blocked by your browser. Allow popups and try again.');
            }
        } catch (error) {
            this.cleanupOAuthPopupListener();
            this.clearBusyKey(key);
            this.reportOAuthFailure(fromWizard, error instanceof Error ? error.message : String(error));
        }
    }

    private async finishPendingOAuthConnect(
        conn: ConnectedAccountApiConnection,
        type: ConnectedAccountTypeCatalogItem,
        code: string,
        state: string,
        busyKey: string,
        fromWizard: boolean
    ): Promise<void> {
        try {
            const completed = await CompleteOAuthPendingConnection({
                BaseUrl: conn.BaseUrl,
                Token: conn.Token,
                TypeCode: type.Code,
                Code: code,
                State: state,
            });
            if (!completed.Success) {
                throw new Error(completed.ErrorMessage || `Unable to complete ${type.Name} connection.`);
            }
            await this.handleCompletedOAuthResult(
                type,
                completed.ConnectedAccountId,
                completed.ExternalEmail,
                fromWizard
            );
        } catch (error) {
            this.reportOAuthFailure(fromWizard, error instanceof Error ? error.message : String(error));
        } finally {
            this.clearBusyKey(busyKey);
            if (fromWizard) {
                this.WizardIsBusy = false;
            }
            this.cdr.markForCheck();
        }
    }

    private async handleCompletedOAuthResult(
        type: ConnectedAccountTypeCatalogItem,
        connectedAccountId: string | null,
        externalEmail: string | null,
        fromWizard: boolean
    ): Promise<void> {
        await this.LoadData();
        if (fromWizard) {
            this.WizardIsBusy = false;
            this.transitionWizardToBindAgents(type, connectedAccountId, externalEmail);
            return;
        }
        this.notifySuccess(`${type.Name} account connected${externalEmail ? ` (${externalEmail})` : ''}.`);
        this.cdr.markForCheck();
    }

    private transitionWizardToBindAgents(
        type: ConnectedAccountTypeCatalogItem,
        connectedAccountId: string | null,
        externalEmail: string | null
    ): void {
        let matched = connectedAccountId
            ? this.ConnectedAccounts.find((a) => UUIDsEqual(a.ID, connectedAccountId)) ?? null
            : null;
        if (!matched) {
            const candidates = this.ConnectedAccounts.filter(
                (a) => UUIDsEqual(a.TypeID, type.TypeId) && a.Status === 'Connected'
            );
            candidates.sort((a, b) => {
                const aTime = a.ConnectedAt instanceof Date ? a.ConnectedAt.getTime() : 0;
                const bTime = b.ConnectedAt instanceof Date ? b.ConnectedAt.getTime() : 0;
                return bTime - aTime;
            });
            matched = candidates[0] ?? null;
        }
        if (matched && this.WizardVisible) {
            this.WizardSelectedType = type;
            this.WizardNewlyConnectedAccount = matched;
            this.WizardErrorMessage = null;
            this.WizardStep = 'bind-agents';
        } else {
            this.WizardVisible = false;
            this.notifySuccess(`${type.Name} account connected${externalEmail ? ` (${externalEmail})` : ''}.`);
        }
        this.cdr.markForCheck();
    }

    private reportOAuthFailure(fromWizard: boolean, message: string): void {
        if (fromWizard && this.WizardVisible) {
            this.WizardIsBusy = false;
            this.WizardErrorMessage = message;
        } else {
            this.notifyError(message);
        }
        this.cdr.markForCheck();
    }

    private notifySuccess(message: string): void {
        MJNotificationService.Instance.CreateSimpleNotification(
            message,
            'success',
            ConnectedAccountsResourceComponent.SUCCESS_TOAST_DURATION_MS
        );
    }

    private notifyError(message: string): void {
        MJNotificationService.Instance.CreateSimpleNotification(
            message,
            'error',
            ConnectedAccountsResourceComponent.ERROR_TOAST_DURATION_MS
        );
    }

    private clearBusyKey(key: string): void {
        if (!this.BusyKeys.has(key)) {
            return;
        }
        const nextBusy = new Set(this.BusyKeys);
        nextBusy.delete(key);
        this.BusyKeys = nextBusy;
    }

    private applyQueryParams(qp: Record<string, string>): void {
        const parsed = ParseConnectedAccountsQueryState(qp, this.CanManageOrgConnectors);
        this.ActiveTab = parsed.ActiveTab;
        this.SearchText = parsed.SearchText;
        this.MyStatusFilter = parsed.MyStatusFilter;
        this.AdminCategoryFilter = parsed.AdminCategoryFilter;
        this.AdminStatusFilter = parsed.AdminStatusFilter;
        this.AdminFilterValues = { category: this.AdminCategoryFilter, status: this.AdminStatusFilter };
    }

    private applyFilterStateChange(): void {
        this.savePreferences();
        this.syncQueryParams();
        this.recomputeViewModels();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private loadPreferences(): void {
        const prefs = ReadUserJsonSetting<{
            ActiveTab?: ConnectedAccountsTab;
            MyStatusFilter?: MyAccountsStatusFilter;
            AdminCategoryFilter?: string;
            AdminStatusFilter?: AdminConnectorsStatusFilter;
        }>(ConnectedAccountsResourceComponent.PREFS_SETTING, {}, (obj) => {
            const out: {
                ActiveTab?: ConnectedAccountsTab;
                MyStatusFilter?: MyAccountsStatusFilter;
                AdminCategoryFilter?: string;
                AdminStatusFilter?: AdminConnectorsStatusFilter;
            } = {};
            if (obj['ActiveTab'] === 'accounts' || (obj['ActiveTab'] === 'admin' && this.CanManageOrgConnectors)) {
                out.ActiveTab = obj['ActiveTab'];
            }
            if (obj['MyStatusFilter'] === 'all' || obj['MyStatusFilter'] === 'active' || obj['MyStatusFilter'] === 'attention') {
                out.MyStatusFilter = obj['MyStatusFilter'];
            }
            if (typeof obj['AdminCategoryFilter'] === 'string' && obj['AdminCategoryFilter'].length > 0) {
                out.AdminCategoryFilter = obj['AdminCategoryFilter'];
            }
            if (obj['AdminStatusFilter'] === 'all' || obj['AdminStatusFilter'] === 'ready' || obj['AdminStatusFilter'] === 'needs-setup' || obj['AdminStatusFilter'] === 'disabled') {
                out.AdminStatusFilter = obj['AdminStatusFilter'];
            }
            return out;
        });
        if (prefs.ActiveTab) this.ActiveTab = prefs.ActiveTab;
        if (prefs.MyStatusFilter) this.MyStatusFilter = prefs.MyStatusFilter;
        if (prefs.AdminCategoryFilter) this.AdminCategoryFilter = prefs.AdminCategoryFilter;
        if (prefs.AdminStatusFilter) this.AdminStatusFilter = prefs.AdminStatusFilter;
        this.AdminFilterValues = { category: this.AdminCategoryFilter, status: this.AdminStatusFilter };
    }

    private savePreferences(): void {
        WriteUserJsonSettingDebounced(ConnectedAccountsResourceComponent.PREFS_SETTING, {
            ActiveTab: this.ActiveTab,
            MyStatusFilter: this.MyStatusFilter,
            AdminCategoryFilter: this.AdminCategoryFilter,
            AdminStatusFilter: this.AdminStatusFilter,
        });
    }

    private rebuildAdminFilterFields(): void {
        this.AdminFilterFields = BuildAdminConnectorsFilterFields(this.AccountTypes);
        this.AdminFilterValues = { category: this.AdminCategoryFilter, status: this.AdminStatusFilter };
    }

    private recomputeViewModels(): void {
        this.MyAccountsResult = BuildMyConnectedAccountItems(
            this.ConnectedAccounts,
            this.AccountTypes,
            this.AccountBindings,
            {
                SearchText: this.SearchText,
                StatusFilter: this.MyStatusFilter,
                WorkSurfaceTypes: this.WorkSurfaceTypes,
                WorkSurfacePreferences: this.WorkSurfacePreferences,
            }
        );
        this.AdminCategoryGroups = this.CanManageOrgConnectors
            ? GroupAdminAccountTypeCards(this.AccountTypes, this.ConnectedAccounts, {
                  SearchText: this.SearchText,
                  CategoryFilter: this.AdminCategoryFilter,
                  StatusFilter: this.AdminStatusFilter,
                  InboxChannelTypes: this.InboxChannelTypes,
              })
            : [];
    }

    private refreshSelectedDrawerAccount(): void {
        if (!this.SelectedAccountForBindings) {
            return;
        }
        const updated = this.ConnectedAccounts.find((a) => UUIDsEqual(a.ID, this.SelectedAccountForBindings?.ID));
        if (!updated) {
            this.CloseBindingsDrawer();
            return;
        }
        this.SelectedAccountForBindings = updated;
        this.SelectedAccountTypeForBindings =
            this.AccountTypes.find((t) => UUIDsEqual(t.TypeId, updated.TypeID)) ?? null;
    }

    private refreshWizardNewlyConnectedAccount(): void {
        if (!this.WizardNewlyConnectedAccount) {
            return;
        }
        const updated = this.ConnectedAccounts.find((a) => UUIDsEqual(a.ID, this.WizardNewlyConnectedAccount?.ID));
        this.WizardNewlyConnectedAccount = updated ?? null;
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams(
            BuildConnectedAccountsQueryParams(
                {
                    ActiveTab: this.ActiveTab,
                    SearchText: this.SearchText,
                    MyStatusFilter: this.MyStatusFilter,
                    AdminCategoryFilter: this.AdminCategoryFilter,
                    AdminStatusFilter: this.AdminStatusFilter,
                },
                this.CanManageOrgConnectors
            )
        );
    }

    private cleanupOAuthPopupListener(): void {
        if (this.cleanupOAuthPopup) {
            this.cleanupOAuthPopup();
            this.cleanupOAuthPopup = null;
        }
    }

    private publishAgentContext(): void {
        const visibleTypeNames =
            this.ActiveTab === 'admin' && this.CanManageOrgConnectors
                ? this.AdminCategoryGroups.flatMap((g) => g.Cards.map((c) => c.Type.Name))
                : this.MyAccountsResult.Items.map((i) => i.TypeName);
        const activeAccounts = this.ConnectedAccounts.filter((a) => a.Status === 'Connected');
        const selectedLabel = this.SelectedAccountForBindings
            ? `${this.SelectedAccountForBindings.Type || 'Account'}${
                  this.SelectedAccountForBindings.Label ? ` (${this.SelectedAccountForBindings.Label})` : ''
              }`
            : null;
        this.navigationService.SetAgentContext(
            this,
            BuildConnectedAccountsAgentContext({
                ActiveTab: this.ActiveTab,
                CanManageOrgConnectors: this.CanManageOrgConnectors,
                SearchText: this.SearchText,
                CategoryFilter: this.ActiveTab === 'admin' ? this.AdminCategoryFilter : 'all',
                StatusFilter: this.ActiveTab === 'admin' ? this.AdminStatusFilter : this.MyStatusFilter,
                Types: this.AccountTypes,
                ActiveAccounts: activeAccounts,
                AttentionAccountCount: this.MyAccountsResult.AttentionCount,
                EnabledBindingCount: this.EnabledBindingCount,
                EnabledWorkSurfaceCount: this.EnabledWorkSurfaceCount,
                TotalWorkSurfaceCount: this.WorkSurfaceTypes.length,
                VisibleTypeNames: visibleTypeNames,
                SelectedAccountForBindingsLabel: selectedLabel,
            })
        );
    }

    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(
            this,
            BuildConnectedAccountsClientTools({
                CanManageOrgConnectors: () => this.CanManageOrgConnectors,
                GetActiveTab: () => this.ActiveTab,
                GetStats: () => ({
                    ConnectedAccountCount: this.ConnectedAccountCount,
                    AttentionAccountCount: this.MyAccountsResult.AttentionCount,
                    EnabledBindingCount: this.EnabledBindingCount,
                    VisibleItemCount:
                        this.ActiveTab === 'admin'
                            ? this.AdminCategoryGroups.reduce((sum, g) => sum + g.Cards.length, 0)
                            : this.MyAccountsResult.Items.length,
                    SearchText: this.SearchText,
                    AdminCategoryFilter: this.AdminCategoryFilter,
                    VisibleCategoryCount: this.AdminCategoryGroups.length,
                }),
                Refresh: () => this.LoadData(),
                SwitchTab: (tab) => this.OnTabChange(tab),
                Search: (query) => this.OnSearchChange(query),
                FilterAdminCategory: (cat) =>
                    this.OnAdminFilterValuesChange({ category: cat, status: this.AdminStatusFilter }),
            })
        );
    }
}

export function LoadConnectedAccountsResource(): void {
    // Intentionally empty: prevents tree-shaking of the @RegisterClass decorator.
}
