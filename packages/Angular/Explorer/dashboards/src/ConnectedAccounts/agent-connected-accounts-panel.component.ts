import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { type IMetadataProvider, Metadata, RunView } from '@memberjunction/core';
import {
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountScopeOption,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GroupByUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    FindBindingForTarget,
    FormatAccountIdentityBadge,
    ParseBindingAllowedScopes,
    SanitizeConnectedAccountIconClass,
    SerializeBindingAllowedScopes,
} from './connected-accounts-helpers';

/** View-model for one connected account shown inside an agent's "Connected Accounts" tab. */
export interface AgentConnectedAccountRow {
    Account: MJUserConnectedAccountEntity;
    Type: MJUserConnectedAccountTypeEntity | null;
    IdentityBadge: string;
    IconClass: string;
    AvailableScopes: readonly ConnectedAccountScopeOption[];
    BindingForAgent: MJUserConnectedAccountBindingEntity | null;
    TotalBindingsOnAccount: number;
    IsBoundAndEnabled: boolean;
    SelectedScopes: string[];
}

/**
 * Reusable panel embedded in `My Agents → Agents → [Agent] → Connected Accounts` allowing the
 * signed-in user to toggle which of their personal connected accounts are bound to `AgentID`
 * (`MJ: User Connected Account Bindings`) and optionally narrow `AllowedScopesJSON`.
 */
@Component({
    standalone: false,
    selector: 'mj-agent-connected-accounts-panel',
    templateUrl: './agent-connected-accounts-panel.component.html',
    styleUrls: ['./connected-accounts.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentConnectedAccountsPanelComponent {
    private static readonly SUCCESS_TOAST_DURATION_MS = 3500; // Auto-hide duration for Explorer shell success toasts
    private static readonly ERROR_TOAST_DURATION_MS = 6000; // Auto-hide duration for Explorer shell action error toasts

    private readonly cdr = inject(ChangeDetectorRef);
    private agentId: string | null = null;
    private provider: IMetadataProvider | null = null;

    @Input()
    public get AgentID(): string | null {
        return this.agentId;
    }
    public set AgentID(value: string | null) {
        if (UUIDsEqual(this.agentId, value)) {
            return;
        }
        this.agentId = value;
        if (value) {
            void this.LoadData();
        } else {
            this.AccountRows = [];
            this.cdr.markForCheck();
        }
    }

    @Input() public AgentName = '';

    @Input()
    public get Provider(): IMetadataProvider | null {
        return this.provider;
    }
    public set Provider(value: IMetadataProvider | null) {
        if (this.provider === value) {
            return;
        }
        this.provider = value;
        if (this.agentId) {
            void this.LoadData();
        }
    }

    @Output() public OpenConnectedAccountsRequested = new EventEmitter<void>();

    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public AccountRows: AgentConnectedAccountRow[] = [];
    public BusyAccountIds = new Set<string>();

    private aiAgentsEntityId: string | null = null;

    public async LoadData(): Promise<void> {
        if (!this.agentId) {
            return;
        }
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.resolveProvider();
            const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
            const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
            this.aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
            const rv = RunView.FromMetadataProvider(md);

            const [typesRes, accountsRes, bindingsRes] = await rv.RunViews([
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                    OrderBy: 'Name ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: `${ownerFilter} AND Status='Connected'`,
                    OrderBy: 'Type ASC, Label ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    ResultType: 'entity_object',
                },
            ]);

            const types = typesRes.Success ? (typesRes.Results as MJUserConnectedAccountTypeEntity[]) : [];
            const accounts = accountsRes.Success ? (accountsRes.Results as MJUserConnectedAccountEntity[]) : [];
            const bindings = bindingsRes.Success ? (bindingsRes.Results as MJUserConnectedAccountBindingEntity[]) : [];

            const typesById = new UUIDMap<MJUserConnectedAccountTypeEntity>();
            for (const t of types) {
                typesById.Set(t.ID, t);
            }
            const bindingsByAccountId = GroupByUUID(bindings, (b) => b.UserConnectedAccountID);

            this.AccountRows = accounts.map((acct) => {
                const acctType = typesById.Get(acct.TypeID) ?? null;
                const accountBindings = bindingsByAccountId.Get(acct.ID) ?? [];
                const agentBinding = FindBindingForTarget(
                    accountBindings,
                    acct.ID,
                    this.aiAgentsEntityId,
                    'MJ: AI Agents',
                    this.agentId ?? ''
                );
                return {
                    Account: acct,
                    Type: acctType,
                    IdentityBadge: FormatAccountIdentityBadge(acct),
                    IconClass: SanitizeConnectedAccountIconClass(acctType?.IconClass),
                    AvailableScopes: this.extractAvailableScopes(acctType),
                    BindingForAgent: agentBinding,
                    TotalBindingsOnAccount: accountBindings.length,
                    IsBoundAndEnabled: Boolean(agentBinding?.IsEnabled),
                    SelectedScopes: ParseBindingAllowedScopes(agentBinding?.AllowedScopesJSON),
                };
            });
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public async ToggleAgentBinding(row: AgentConnectedAccountRow): Promise<void> {
        if (!this.agentId || this.BusyAccountIds.has(row.Account.ID)) {
            return;
        }
        this.BusyAccountIds.add(row.Account.ID);
        this.cdr.markForCheck();

        try {
            const md = this.resolveProvider();
            const currentUser = md.CurrentUser;
            if (!currentUser?.ID) {
                throw new Error('No authenticated user session.');
            }
            if (!this.aiAgentsEntityId) {
                throw new Error('Unable to resolve MJ: AI Agents entity metadata.');
            }

            const agentLabel = this.AgentName || 'this agent';
            const accountLabel = row.Account.Type || 'account';
            if (row.BindingForAgent) {
                if (row.BindingForAgent.IsEnabled) {
                    const deleted = await row.BindingForAgent.Delete();
                    if (!deleted) {
                        throw new Error(
                            row.BindingForAgent.LatestResult?.CompleteMessage || 'Failed to remove account binding.'
                        );
                    }
                    this.notifySuccess(`Removed ${accountLabel} binding from ${agentLabel}.`);
                } else {
                    row.BindingForAgent.IsEnabled = true;
                    const saved = await row.BindingForAgent.Save();
                    if (!saved) {
                        throw new Error(
                            row.BindingForAgent.LatestResult?.CompleteMessage || 'Failed to enable account binding.'
                        );
                    }
                    this.notifySuccess(`Enabled ${accountLabel} binding for ${agentLabel}.`);
                }
            } else {
                const binding = await md.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
                    currentUser
                );
                binding.UserConnectedAccountID = row.Account.ID;
                binding.UserID = currentUser.ID;
                binding.TargetEntityID = this.aiAgentsEntityId;
                binding.TargetRecordID = this.agentId;
                binding.IsEnabled = true;
                binding.AllowedScopesJSON = null;
                const saved = await binding.Save();
                if (!saved) {
                    throw new Error(binding.LatestResult?.CompleteMessage || 'Failed to bind account to agent.');
                }
                this.notifySuccess(`Bound ${accountLabel} to ${agentLabel}.`);
            }

            await this.LoadData();
        } catch (error) {
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.BusyAccountIds.delete(row.Account.ID);
            this.cdr.markForCheck();
        }
    }

    public async ToggleBindingScope(row: AgentConnectedAccountRow, scope: string): Promise<void> {
        if (!row.BindingForAgent || this.BusyAccountIds.has(row.Account.ID)) {
            return;
        }
        this.BusyAccountIds.add(row.Account.ID);
        this.cdr.markForCheck();

        try {
            const current = new Set(row.SelectedScopes);
            if (current.has(scope)) {
                current.delete(scope);
            } else {
                current.add(scope);
            }
            row.BindingForAgent.AllowedScopesJSON = SerializeBindingAllowedScopes(Array.from(current), false);
            const saved = await row.BindingForAgent.Save();
            if (!saved) {
                throw new Error(
                    row.BindingForAgent.LatestResult?.CompleteMessage || 'Failed to update allowed scopes.'
                );
            }
            await this.LoadData();
        } catch (error) {
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.BusyAccountIds.delete(row.Account.ID);
            this.cdr.markForCheck();
        }
    }

    public async ResetBindingScopesToAll(row: AgentConnectedAccountRow): Promise<void> {
        if (!row.BindingForAgent || this.BusyAccountIds.has(row.Account.ID)) {
            return;
        }
        this.BusyAccountIds.add(row.Account.ID);
        this.cdr.markForCheck();

        try {
            row.BindingForAgent.AllowedScopesJSON = SerializeBindingAllowedScopes([], true);
            const saved = await row.BindingForAgent.Save();
            if (!saved) {
                throw new Error(
                    row.BindingForAgent.LatestResult?.CompleteMessage || 'Failed to reset allowed scopes.'
                );
            }
            await this.LoadData();
        } catch (error) {
            this.notifyError(error instanceof Error ? error.message : String(error));
        } finally {
            this.BusyAccountIds.delete(row.Account.ID);
            this.cdr.markForCheck();
        }
    }

    public IsScopeSelected(row: AgentConnectedAccountRow, scope: string): boolean {
        return row.SelectedScopes.includes(scope);
    }

    public OnOpenConnectedAccountsClick(): void {
        this.OpenConnectedAccountsRequested.emit();
    }

    private notifySuccess(message: string): void {
        MJNotificationService.Instance.CreateSimpleNotification(
            message,
            'success',
            AgentConnectedAccountsPanelComponent.SUCCESS_TOAST_DURATION_MS
        );
    }

    private notifyError(message: string): void {
        MJNotificationService.Instance.CreateSimpleNotification(
            message,
            'error',
            AgentConnectedAccountsPanelComponent.ERROR_TOAST_DURATION_MS
        );
    }

    private extractAvailableScopes(type: MJUserConnectedAccountTypeEntity | null): readonly ConnectedAccountScopeOption[] {
        if (!type) {
            return [];
        }
        const oauthCfg = type.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(type.OAuthConfigJSON)
            : null;
        if (oauthCfg?.availableScopes?.length) {
            return oauthCfg.availableScopes;
        }
        const fieldSchema = type.FieldSchemaJSON
            ? SafeJSONParse<ConnectedAccountFieldSchema>(type.FieldSchemaJSON)
            : null;
        return fieldSchema?.availableScopes ?? [];
    }

    private resolveProvider(): IMetadataProvider {
        return this.provider ?? Metadata.Provider; // global-provider-ok: fallback when embedded without explicit Provider input
    }
}
