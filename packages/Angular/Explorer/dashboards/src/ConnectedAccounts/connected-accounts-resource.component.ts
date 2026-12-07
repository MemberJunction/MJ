import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { ResolveMJAPIURL, RunView } from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, TrimTrailingSlashes, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import type { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import {
    BuildBindingTargetOptions,
    BuildConnectedAccountsAgentContext,
    BuildConnectedAccountsFilterFields,
    BuildInitialSecretFieldValues,
    CompleteOAuthPendingConnection,
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountCategoryGroup,
    type ConnectedAccountStatusFilter,
    type ConnectedAccountTypeCatalogItem,
    FindBindingForTarget,
    FormatAccountIdentityBadge,
    GroupConnectedAccountCards,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    LaunchOAuthConsentPopup,
    MergeConnectedAccountTypeCatalog,
    ParseBindingAllowedScopes,
    ParseUrlOriginSafe,
    type RawConnectedAccountProviderAvailability,
    SerializeBindingAllowedScopes,
    type SimpleAgentBindingRow,
    type SimpleApplicationBindingRow,
    ValidateSecretFormInputs,
} from './connected-accounts-helpers';

/**
 * Top-level **My Connected Accounts** Explorer resource (`ConnectedAccountsResource`).
 *
 * Driven 100% by `MJ: User Connected Account Types`, enabling end users to:
 * - Browse integrations grouped by `Category` with search and concise popover filters.
 * - Connect accounts with 1-click OAuth2 / OAuth2 PKCE popups OR dynamic `FieldSchemaJSON`
 *   credential modals (`API Key` / `Personal Access Token`), reconnect, or disconnect.
 * - Manage polymorphic `MJ: User Connected Account Bindings` for AI Agents and Applications
 *   with 1-click toggle and optional `AllowedScopesJSON` scope narrowing.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Exposes ONLY read-only navigation, search, category-filter, and refresh client tools to the
 * co-agent. Connecting, disconnecting, submitting API keys/PATs, and mutating account bindings
 * remain strictly human-driven in the UI. Context NEVER includes tokens or secret field values.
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
    private readonly cdr = inject(ChangeDetectorRef);
    private cleanupOAuthPopup: (() => void) | null = null;

    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public SuccessMessage: string | null = null;

    public SearchText = '';
    public CategoryFilter = 'all';
    public StatusFilter: ConnectedAccountStatusFilter = 'all';

    public AccountTypes: ConnectedAccountTypeCatalogItem[] = [];
    public ConnectedAccounts: MJUserConnectedAccountEntity[] = [];
    public AccountBindings: MJUserConnectedAccountBindingEntity[] = [];
    public CategoryGroups: ConnectedAccountCategoryGroup[] = [];
    public BusyKeys = new Set<string>();

    // Filter popover schema
    public FilterFields: FilterFieldConfig[] = [];
    public FilterValues: Record<string, unknown> = { category: 'all', status: 'all' };

    // Secret credential dialog state (API Key / Personal Access Token)
    public SecretDialogOpen = false;
    public SecretDialogType: ConnectedAccountTypeCatalogItem | null = null;
    public SecretDialogAccountId: string | null = null;
    public SecretDialogLabel = '';
    public SecretFieldValues: Record<string, string> = {};
    public SecretDialogError: string | null = null;
    public SecretDialogSaving = false;

    // Access & Bindings slide-out drawer state
    public BindingsDrawerOpen = false;
    public SelectedAccountForBindings: MJUserConnectedAccountEntity | null = null;
    public SelectedAccountTypeForBindings: ConnectedAccountTypeCatalogItem | null = null;
    public BindingSearchText = '';
    public AgentTargets: ConnectedAccountBindingTargetOption[] = [];
    public ApplicationTargets: ConnectedAccountBindingTargetOption[] = [];

    private aiAgentsEntityId: string | null = null;
    private applicationsEntityId: string | null = null;

    public get IsOwnerAdmin(): boolean {
        return this.ProviderToUse.CurrentUser?.Type?.trim() === 'Owner';
    }

    public get ActiveFilterCount(): number {
        let count = 0;
        if (this.CategoryFilter && this.CategoryFilter !== 'all') {
            count++;
        }
        if (this.StatusFilter !== 'all') {
            count++;
        }
        return count;
    }

    public get ConnectedAccountCount(): number {
        return this.ConnectedAccounts.filter((a) => a.Status === 'Connected').length;
    }

    public get EnabledBindingCount(): number {
        return this.AccountBindings.filter((b) => b.IsEnabled).length;
    }

    public get SelectedAccountBindings(): MJUserConnectedAccountBindingEntity[] {
        if (!this.SelectedAccountForBindings) {
            return [];
        }
        const acctId = this.SelectedAccountForBindings.ID;
        return this.AccountBindings.filter((b) => UUIDsEqual(b.UserConnectedAccountID, acctId));
    }

    public get FilteredAgentTargets(): ConnectedAccountBindingTargetOption[] {
        const q = this.BindingSearchText.trim().toLowerCase();
        if (!q) {
            return this.AgentTargets;
        }
        return this.AgentTargets.filter(
            (t) => t.Name.toLowerCase().includes(q) || (t.Subtitle ?? '').toLowerCase().includes(q)
        );
    }

    public get FilteredApplicationTargets(): ConnectedAccountBindingTargetOption[] {
        const q = this.BindingSearchText.trim().toLowerCase();
        if (!q) {
            return this.ApplicationTargets;
        }
        return this.ApplicationTargets.filter(
            (t) => t.Name.toLowerCase().includes(q) || (t.Subtitle ?? '').toLowerCase().includes(q)
        );
    }

    public override async GetResourceDisplayName(): Promise<string> {
        return 'My Connected Accounts';
    }

    public override async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-plug-circle-bolt';
    }

    public async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.applyQueryParams(this.GetQueryParams());
        this.rebuildFilterFields();
        this.registerAgentTools();
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>): void {
        this.applyQueryParams(params);
        this.FilterValues = { category: this.CategoryFilter, status: this.StatusFilter };
        this.recomputeGroups();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private applyQueryParams(qp: Record<string, string>): void {
        this.SearchText = qp['search'] ?? '';
        this.CategoryFilter = qp['category'] ?? 'all';
        this.StatusFilter = qp['status'] === 'connected' || qp['status'] === 'available' ? qp['status'] : 'all';
    }

    public override ngOnDestroy(): void {
        this.cleanupOAuthPopupListener();
        super.ngOnDestroy();
    }

    public async LoadData(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse;
            const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
            const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
            this.aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
            this.applicationsEntityId = md.EntityByName('MJ: Applications')?.ID ?? null;
            const rv = RunView.FromMetadataProvider(md);

            const [typesRes, accountsRes, bindingsRes, agentsRes, appsRes] = await rv.RunViews([
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                    ExtraFilter: `Status='Active'`,
                    OrderBy: 'Category ASC, Name ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    OrderBy: 'Type ASC, Label ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    ResultType: 'entity_object',
                },
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active'`,
                    OrderBy: 'Name ASC',
                    Fields: ['ID', 'Name', 'ParentID', 'BaseAgentID', 'OwnerUserID', 'IconClass'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Applications',
                    OrderBy: 'Name ASC',
                    Fields: ['ID', 'Name', 'Description', 'Icon'],
                    ResultType: 'simple',
                },
            ]);

            const typeEntities = typesRes.Success ? (typesRes.Results as MJUserConnectedAccountTypeEntity[]) : [];
            this.ConnectedAccounts = accountsRes.Success
                ? (accountsRes.Results as MJUserConnectedAccountEntity[])
                : [];
            this.AccountBindings = bindingsRes.Success
                ? (bindingsRes.Results as MJUserConnectedAccountBindingEntity[])
                : [];

            const agents = agentsRes.Success ? (agentsRes.Results as SimpleAgentBindingRow[]) : [];
            const apps = appsRes.Success ? (appsRes.Results as SimpleApplicationBindingRow[]) : [];
            const targets = BuildBindingTargetOptions({
                Agents: agents,
                Applications: apps,
                AiAgentsEntityId: this.aiAgentsEntityId,
                ApplicationsEntityId: this.applicationsEntityId,
                CurrentUserId: this.ProviderToUse.CurrentUser?.ID ?? null,
            });
            this.AgentTargets = targets.AgentTargets;
            this.ApplicationTargets = targets.ApplicationTargets;

            const availabilityMap = await this.fetchServerProviderAvailability();
            this.AccountTypes = MergeConnectedAccountTypeCatalog(typeEntities, availabilityMap);

            // Refresh selected account reference if the Access & Bindings drawer is open
            if (this.SelectedAccountForBindings) {
                const updated = this.ConnectedAccounts.find((a) =>
                    UUIDsEqual(a.ID, this.SelectedAccountForBindings?.ID)
                );
                if (!updated || updated.Status !== 'Connected') {
                    this.CloseBindingsDrawer();
                } else {
                    this.SelectedAccountForBindings = updated;
                    this.SelectedAccountTypeForBindings =
                        this.AccountTypes.find((t) => UUIDsEqual(t.TypeId, updated.TypeID)) ?? null;
                }
            }

            this.rebuildFilterFields();
            this.recomputeGroups();
            this.publishAgentContext();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OnSearchChange(value: string): void {
        this.SearchText = value;
        this.syncQueryParams();
        this.recomputeGroups();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        const nextCategory = typeof values['category'] === 'string' ? values['category'] : 'all';
        const rawStatus = values['status'];
        const nextStatus: ConnectedAccountStatusFilter =
            rawStatus === 'connected' || rawStatus === 'available' ? rawStatus : 'all';
        this.CategoryFilter = nextCategory;
        this.StatusFilter = nextStatus;
        this.FilterValues = { category: nextCategory, status: nextStatus };
        this.syncQueryParams();
        this.recomputeGroups();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public ResetFilters(): void {
        this.CategoryFilter = 'all';
        this.StatusFilter = 'all';
        this.FilterValues = { category: 'all', status: 'all' };
        this.syncQueryParams();
        this.recomputeGroups();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public FormatIdentity(account: MJUserConnectedAccountEntity): string {
        return FormatAccountIdentityBadge(account);
    }

    public GetAccountBindingCount(accountId: string): number {
        return this.AccountBindings.filter((b) => UUIDsEqual(b.UserConnectedAccountID, accountId) && b.IsEnabled)
            .length;
    }

    public IsOAuthType(type: ConnectedAccountTypeCatalogItem): boolean {
        return IsOAuthAuthFlow(type.AuthFlow);
    }

    public IsSecretType(type: ConnectedAccountTypeCatalogItem): boolean {
        return IsSecretAuthFlow(type.AuthFlow);
    }

    public async StartConnect(
        type: ConnectedAccountTypeCatalogItem,
        existingAccount?: MJUserConnectedAccountEntity
    ): Promise<void> {
        if (!type.Available) {
            return;
        }
        if (IsSecretAuthFlow(type.AuthFlow)) {
            this.OpenSecretConnectDialog(type, existingAccount);
            return;
        }
        await this.launchOAuthPopup(type, existingAccount ?? null);
    }

    public OpenSecretConnectDialog(
        type: ConnectedAccountTypeCatalogItem,
        existingAccount?: MJUserConnectedAccountEntity
    ): void {
        this.SecretDialogType = type;
        this.SecretDialogAccountId = existingAccount?.ID ?? null;
        this.SecretDialogLabel = existingAccount?.Label ?? '';
        this.SecretFieldValues = BuildInitialSecretFieldValues(type, existingAccount);
        this.SecretDialogError = null;
        this.SecretDialogOpen = true;
        this.cdr.markForCheck();
    }

    public CloseSecretConnectDialog(): void {
        this.SecretDialogOpen = false;
        this.SecretDialogType = null;
        this.SecretDialogAccountId = null;
        this.SecretDialogLabel = '';
        this.SecretFieldValues = {};
        this.SecretDialogError = null;
        this.SecretDialogSaving = false;
        this.cdr.markForCheck();
    }

    public async SubmitSecretConnect(): Promise<void> {
        const type = this.SecretDialogType;
        if (!type || this.SecretDialogSaving) {
            return;
        }
        const validationError = ValidateSecretFormInputs(type.FieldSchema, this.SecretFieldValues);
        if (validationError) {
            this.SecretDialogError = validationError;
            this.cdr.markForCheck();
            return;
        }

        const conn = this.resolveApiConnection();
        if (!conn) {
            this.SecretDialogError = 'API connection is unavailable.';
            this.cdr.markForCheck();
            return;
        }

        this.SecretDialogSaving = true;
        this.SecretDialogError = null;
        this.cdr.markForCheck();

        try {
            const response = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(type.Code)}/connect-secret`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({
                        fields: this.SecretFieldValues,
                        label: this.SecretDialogLabel.trim() || null,
                        accountId: this.SecretDialogAccountId,
                    }),
                }
            );
            const data = (await response.json().catch(() => ({}))) as {
                success?: boolean;
                errorMessage?: string;
            };
            if (!response.ok || !data.success) {
                throw new Error(data.errorMessage || `Unable to connect ${type.Name}.`);
            }
            const typeName = type.Name;
            this.CloseSecretConnectDialog();
            this.SuccessMessage = `${typeName} account connected securely.`;
            await this.LoadData();
        } catch (error) {
            this.SecretDialogError = error instanceof Error ? error.message : String(error);
            this.SecretDialogSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async DisconnectAccount(
        type: ConnectedAccountTypeCatalogItem,
        account: MJUserConnectedAccountEntity
    ): Promise<void> {
        const key = `disconnect:${account.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.SuccessMessage = null;
        this.cdr.markForCheck();

        try {
            const conn = this.resolveApiConnection();
            if (!conn) {
                throw new Error(`API connection is unavailable to disconnect ${type.Name} securely.`);
            }
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(type.Code)}/disconnect`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({ accountId: account.ID }),
                }
            );
            if (!resp.ok) {
                const body = (await resp.json().catch(() => ({}))) as { errorMessage?: string };
                throw new Error(body.errorMessage || `Unable to disconnect ${type.Name}.`);
            }
            this.SuccessMessage = `Disconnected ${type.Name} account and purged stored credentials.`;
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public OpenBindingsDrawer(
        type: ConnectedAccountTypeCatalogItem,
        account: MJUserConnectedAccountEntity
    ): void {
        this.SelectedAccountForBindings = account;
        this.SelectedAccountTypeForBindings = type;
        this.BindingSearchText = '';
        this.BindingsDrawerOpen = true;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public CloseBindingsDrawer(): void {
        this.BindingsDrawerOpen = false;
        this.SelectedAccountForBindings = null;
        this.SelectedAccountTypeForBindings = null;
        this.BindingSearchText = '';
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public GetBindingForDrawerTarget(
        target: ConnectedAccountBindingTargetOption
    ): MJUserConnectedAccountBindingEntity | null {
        if (!this.SelectedAccountForBindings) {
            return null;
        }
        return FindBindingForTarget(
            this.AccountBindings,
            this.SelectedAccountForBindings.ID,
            target.EntityID,
            target.EntityName,
            target.RecordID
        );
    }

    public async ToggleDrawerBinding(target: ConnectedAccountBindingTargetOption): Promise<void> {
        const account = this.SelectedAccountForBindings;
        if (!account) {
            return;
        }
        const key = `bind:${account.ID}:${target.RecordID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse;
            const currentUser = md.CurrentUser;
            if (!currentUser?.ID) {
                throw new Error('No authenticated user session.');
            }
            const existing = this.GetBindingForDrawerTarget(target);
            if (existing) {
                const deleted = await existing.Delete();
                if (!deleted) {
                    throw new Error(existing.LatestResult?.CompleteMessage || 'Failed to remove binding.');
                }
            } else {
                const binding = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                    currentUser
                );
                binding.UserConnectedAccountID = account.ID;
                binding.UserID = currentUser.ID;
                binding.TargetEntityID = target.EntityID;
                binding.TargetRecordID = target.RecordID;
                binding.IsEnabled = true;
                binding.AllowedScopesJSON = null;
                const saved = await binding.Save();
                if (!saved) {
                    throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to add binding.');
                }
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public async ToggleDrawerBindingEnabled(binding: MJUserConnectedAccountBindingEntity): Promise<void> {
        const key = `toggle:${binding.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            binding.IsEnabled = !binding.IsEnabled;
            const saved = await binding.Save();
            if (!saved) {
                throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to update binding status.');
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public IsDrawerScopeChecked(binding: MJUserConnectedAccountBindingEntity, scope: string): boolean {
        return ParseBindingAllowedScopes(binding.AllowedScopesJSON).includes(scope);
    }

    public async ToggleTypeEnabledForOrg(type: ConnectedAccountTypeCatalogItem): Promise<void> {
        if (!this.IsOwnerAdmin) {
            return;
        }
        const key = `org-toggle:${type.TypeId}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.SuccessMessage = null;
        this.cdr.markForCheck();

        try {
            const conn = this.resolveApiConnection();
            if (!conn) {
                throw new Error('API connection is unavailable.');
            }
            const nextEnabled = !type.EnabledForOrg;
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(type.Code)}/org-enabled`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({ enabled: nextEnabled }),
                }
            );
            const data = (await resp.json().catch(() => ({}))) as {
                success?: boolean;
                enabledForOrg?: boolean;
                errorMessage?: string;
            };
            if (!resp.ok || !data.success) {
                throw new Error(data.errorMessage || `Failed to update '${type.Name}'.`);
            }
            this.SuccessMessage = `${type.Name} ${data.enabledForOrg ? 'enabled' : 'disabled'} for your organization.`;
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public async ToggleDrawerScope(binding: MJUserConnectedAccountBindingEntity, scope: string): Promise<void> {
        const key = `scope:${binding.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const set = new Set(ParseBindingAllowedScopes(binding.AllowedScopesJSON));
            if (set.has(scope)) {
                set.delete(scope);
            } else {
                set.add(scope);
            }
            // Never silently widen to null when the last checkbox is unchecked; keep '[]' (zero scopes)
            // until the user explicitly chooses "Allow all scopes".
            binding.AllowedScopesJSON = SerializeBindingAllowedScopes(Array.from(set), false);
            const saved = await binding.Save();
            if (!saved) {
                throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to update allowed scopes.');
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public async ResetDrawerScopesToAll(binding: MJUserConnectedAccountBindingEntity): Promise<void> {
        const key = `scope:${binding.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            binding.AllowedScopesJSON = SerializeBindingAllowedScopes([], true);
            const saved = await binding.Save();
            if (!saved) {
                throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to reset allowed scopes.');
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public DismissBanner(): void {
        this.ErrorMessage = null;
        this.SuccessMessage = null;
        this.cdr.markForCheck();
    }

    private async launchOAuthPopup(
        type: ConnectedAccountTypeCatalogItem,
        existingAccount: MJUserConnectedAccountEntity | null
    ): Promise<void> {
        const key = `connect:${type.Code}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        const conn = this.resolveApiConnection();
        if (!conn) {
            this.ErrorMessage = 'API connection is unavailable for OAuth sign-in.';
            this.cdr.markForCheck();
            return;
        }

        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.SuccessMessage = null;
        this.cdr.markForCheck();

        try {
            const response = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(type.Code)}/start`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({
                        origin: window.location.origin,
                        accountId: existingAccount?.ID ?? null,
                        label: existingAccount?.Label ?? null,
                    }),
                }
            );
            const data = (await response.json()) as {
                authorizeUrl?: string;
                launchUrl?: string;
                errorMessage?: string;
            };
            if (!response.ok || !data.authorizeUrl) {
                throw new Error(data.errorMessage || `Unable to start ${type.Name} connection flow.`);
            }

            const expectedOrigin = ParseUrlOriginSafe(conn.BaseUrl);
            if (!expectedOrigin) {
                throw new Error('Unable to verify API origin for OAuth popup sign-in.');
            }
            this.cleanupOAuthPopupListener();
            this.cleanupOAuthPopup = LaunchOAuthConsentPopup({
                AuthorizeUrl: data.authorizeUrl,
                LaunchUrl: data.launchUrl ?? null,
                ExpectedOrigin: expectedOrigin,
                ExpectedTypeCode: type.Code,
                OnComplete: (payload) => {
                    this.cleanupOAuthPopup = null;
                    if (payload.status === 'pending_completion' && payload.code && payload.state) {
                        void this.finishPendingOAuthConnect(conn, type, payload.code, payload.state, key);
                    } else if (payload.status === 'connected') {
                        this.BusyKeys.delete(key);
                        this.SuccessMessage = `${type.Name} account connected${payload.externalEmail ? ` (${payload.externalEmail})` : ''}.`;
                        void this.LoadData();
                    } else {
                        this.BusyKeys.delete(key);
                        this.ErrorMessage = payload.error || `Unable to connect ${type.Name}.`;
                        this.cdr.markForCheck();
                    }
                },
                OnManualClose: () => {
                    this.cleanupOAuthPopup = null;
                    this.BusyKeys.delete(key);
                    this.cdr.markForCheck();
                },
            });
            if (!this.cleanupOAuthPopup) {
                this.BusyKeys.delete(key);
                this.ErrorMessage = 'Popup was blocked by your browser. Allow popups and try again.';
                this.cdr.markForCheck();
            }
        } catch (error) {
            this.cleanupOAuthPopupListener();
            this.BusyKeys.delete(key);
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
            this.cdr.markForCheck();
        }
    }

    private async finishPendingOAuthConnect(
        conn: { BaseUrl: string; Token: string },
        type: ConnectedAccountTypeCatalogItem,
        code: string,
        state: string,
        busyKey: string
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
            this.SuccessMessage = `${type.Name} account connected${completed.ExternalEmail ? ` (${completed.ExternalEmail})` : ''}.`;
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(busyKey);
            this.cdr.markForCheck();
        }
    }

    private async fetchServerProviderAvailability(): Promise<UUIDMap<RawConnectedAccountProviderAvailability>> {
        const map = new UUIDMap<RawConnectedAccountProviderAvailability>();
        const conn = this.resolveApiConnection();
        if (!conn) {
            return map;
        }
        try {
            const resp = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/providers`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${conn.Token}`, Accept: 'application/json' },
            });
            if (!resp.ok) {
                return map;
            }
            const data = (await resp.json()) as { providers?: RawConnectedAccountProviderAvailability[] };
            for (const item of data.providers ?? []) {
                if (item.typeId) {
                    map.Set(item.typeId, item);
                }
            }
        } catch {
            // Non-fatal: fall back to entity metadata when REST endpoint is unreachable.
        }
        return map;
    }

    private rebuildFilterFields(): void {
        this.FilterFields = BuildConnectedAccountsFilterFields(this.AccountTypes);
        this.FilterValues = { category: this.CategoryFilter, status: this.StatusFilter };
    }

    private recomputeGroups(): void {
        this.CategoryGroups = GroupConnectedAccountCards(
            this.AccountTypes,
            this.ConnectedAccounts,
            this.AccountBindings,
            {
                SearchText: this.SearchText,
                CategoryFilter: this.CategoryFilter,
                StatusFilter: this.StatusFilter,
            }
        );
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            search: this.SearchText.trim() || null,
            category: this.CategoryFilter !== 'all' ? this.CategoryFilter : null,
            status: this.StatusFilter !== 'all' ? this.StatusFilter : null,
        });
    }

    private resolveApiConnection(): { BaseUrl: string; Token: string } | null {
        const provider = this.ProviderToUse;
        if (!(provider instanceof GraphQLDataProvider)) {
            return null;
        }
        const cfg = provider.ConfigData;
        const explicitUrl = ResolveMJAPIURL(cfg?.MJAPIURL);
        const fallbackUrl = cfg?.URL ? TrimTrailingSlashes(cfg.URL.replace(/\/graphql\/?$/i, '')) : '';
        const baseUrl = explicitUrl || fallbackUrl;
        const token = cfg?.Token?.trim() ?? '';
        if (!baseUrl || !token) {
            return null;
        }
        return { BaseUrl: TrimTrailingSlashes(baseUrl), Token: token };
    }

    private cleanupOAuthPopupListener(): void {
        if (this.cleanupOAuthPopup) {
            this.cleanupOAuthPopup();
            this.cleanupOAuthPopup = null;
        }
    }

    private publishAgentContext(): void {
        const visibleTypeNames = this.CategoryGroups.flatMap((g) => g.Cards.map((c) => c.Type.Name));
        const activeAccounts = this.ConnectedAccounts.filter((a) => a.Status === 'Connected');
        const selectedLabel = this.SelectedAccountForBindings
            ? `${this.SelectedAccountForBindings.Type || 'Account'}${
                  this.SelectedAccountForBindings.Label ? ` (${this.SelectedAccountForBindings.Label})` : ''
              }`
            : null;
        this.navigationService.SetAgentContext(
            this,
            BuildConnectedAccountsAgentContext({
                SearchText: this.SearchText,
                CategoryFilter: this.CategoryFilter,
                StatusFilter: this.StatusFilter,
                Types: this.AccountTypes,
                ActiveAccounts: activeAccounts,
                EnabledBindingCount: this.EnabledBindingCount,
                VisibleTypeNames: visibleTypeNames,
                SelectedAccountForBindingsLabel: selectedLabel,
            })
        );
    }

    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshConnectedAccounts',
                Description: 'Reload available connected account types, your connected accounts, and bindings.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.LoadData();
                    return {
                        Success: true,
                        Data: {
                            ConnectedAccountCount: this.ConnectedAccountCount,
                            EnabledBindingCount: this.EnabledBindingCount,
                        },
                    };
                },
            },
            {
                Name: 'SearchConnectedAccounts',
                Description: 'Filter the My Connected Accounts catalog by search text (empty string clears).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'Search text to filter integrations or accounts.' },
                    },
                    required: ['query'],
                },
                Handler: async (params) => {
                    const query = typeof params['query'] === 'string' ? params['query'] : '';
                    this.OnSearchChange(query);
                    return {
                        Success: true,
                        Data: {
                            SearchText: this.SearchText,
                            VisibleCategoryCount: this.CategoryGroups.length,
                        },
                    };
                },
            },
            {
                Name: 'FilterConnectedAccountsByCategory',
                Description: 'Filter My Connected Accounts by category name (or "all" to show every category).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        category: { type: 'string', description: 'Category name or "all".' },
                    },
                    required: ['category'],
                },
                Handler: async (params) => {
                    const cat = typeof params['category'] === 'string' && params['category'].trim() ? params['category'].trim() : 'all';
                    this.OnFilterValuesChange({ category: cat, status: this.StatusFilter });
                    return {
                        Success: true,
                        Data: {
                            CategoryFilter: this.CategoryFilter,
                            VisibleCategoryCount: this.CategoryGroups.length,
                        },
                    };
                },
            },
        ]);
    }
}

export function LoadConnectedAccountsResource(): void {
    // Intentionally empty: prevents tree-shaking of the @RegisterClass decorator.
}
