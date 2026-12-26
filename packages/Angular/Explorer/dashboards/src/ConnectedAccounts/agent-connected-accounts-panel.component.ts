import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    ViewEncapsulation,
} from '@angular/core';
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
import {
    DEFAULT_BINDINGS_DEBOUNCE_MS,
    type AgentAccountBindingRow,
    type BatchCommitResult,
    type BindingChangeOperation,
    type ConnectedAccountDescriptor,
} from '@memberjunction/connected-accounts-core';
import {
    MJAgentConnectedAccountsController,
    type MJAgentConnectedAccountsState,
} from '@memberjunction/connected-accounts-core/dom';
import { EscapeSQLString, GroupByUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CommitConnectedAccountBindingBatch } from './connected-accounts-api';
import {
    FindBindingForTarget,
    FormatAccountIdentityBadge,
    ParseBindingAllowedScopesNullable,
    SanitizeConnectedAccountIconClass,
} from './connected-accounts-helpers';

/** View-model retained for backward compatibility with `@memberjunction/ng-dashboards` public exports. */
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
 * Thin L4A Angular containment wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJAgentConnectedAccountsController}.
 *
 * Embedded in `My Agents → Agents → [Agent] → Connected Accounts` (`ChiefOfStaffGovernanceComponent`).
 * Shares 100% of Bind All / Unbind All, 3-column scope picker, and 2.0s debounced batch commit UX
 * with React (`@memberjunction/connected-accounts-react` `<MJAgentConnectedAccountsPanel />`)
 * and emits standard auto-hiding MJ Explorer shell toasts (zero inline green banners).
 */
@Component({
    standalone: false,
    selector: 'mj-agent-connected-accounts-panel',
    templateUrl: './agent-connected-accounts-panel.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class AgentConnectedAccountsPanelComponent implements AfterViewInit, OnDestroy {
    private static readonly SUCCESS_TOAST_DURATION_MS = 3500; // Auto-hide duration for Explorer shell success toasts
    private static readonly ERROR_TOAST_DURATION_MS = 6000; // Auto-hide duration for Explorer shell action error toasts

    private agentId: string | null = null;
    private agentName = '';
    private provider: IMetadataProvider | null = null;
    private debounceMs = DEFAULT_BINDINGS_DEBOUNCE_MS;

    @ViewChild('panelHost', { static: true })
    private panelHostRef?: ElementRef<HTMLDivElement>;

    private controller: MJAgentConnectedAccountsController | null = null;
    private viewReady = false;
    private allBindings: MJUserConnectedAccountBindingEntity[] = [];
    private panelRows: AgentAccountBindingRow[] = [];
    private isLoading = false;
    private errorMessage: string | null = null;
    private loadSequence = 0;

    @Input()
    public get AgentID(): string | null {
        return this.agentId;
    }
    public set AgentID(value: string | null) {
        if (UUIDsEqual(this.agentId, value)) {
            return;
        }
        if (this.controller && this.controller.GetState().Batcher.PendingOperationCount > 0) {
            void this.controller.FlushNow();
        }
        this.agentId = value;
        if (value) {
            void this.LoadData();
        } else {
            this.allBindings = [];
            this.panelRows = [];
            this.errorMessage = null;
            this.syncController();
        }
    }

    @Input()
    public get AgentName(): string {
        return this.agentName;
    }
    public set AgentName(value: string) {
        if (this.agentName === value) {
            return;
        }
        this.agentName = value;
        this.syncController();
    }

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

    @Input()
    public get DebounceMs(): number {
        return this.debounceMs;
    }
    public set DebounceMs(value: number) {
        this.debounceMs = value;
    }

    @Output() public OpenConnectedAccountsRequested = new EventEmitter<void>();

    public ngAfterViewInit(): void {
        this.viewReady = true;
        this.mountController();
    }

    public ngOnDestroy(): void {
        const ctrl = this.controller;
        this.controller = null;
        if (!ctrl) {
            return;
        }
        if (ctrl.GetState().Batcher.PendingOperationCount > 0) {
            void ctrl.FlushNow().finally(() => ctrl.Destroy());
        } else {
            ctrl.Destroy();
        }
    }

    /** Immediately commits any pending edits in one batch. */
    public async FlushNow(): Promise<boolean> {
        return this.controller ? this.controller.FlushNow() : true;
    }

    /** Reverts unsaved draft edits back to the last committed snapshot. */
    public UndoPending(): void {
        this.controller?.UndoPending();
    }

    /** Exposes the L1 controller state snapshot for host/test inspection. */
    public GetControllerState(): MJAgentConnectedAccountsState | null {
        return this.controller?.GetState() ?? null;
    }

    /** Loads the signed-in user's active connected accounts and current bindings for `AgentID`. */
    public async LoadData(): Promise<void> {
        const targetAgentId = this.agentId;
        if (!targetAgentId) {
            return;
        }
        const seq = ++this.loadSequence;
        this.isLoading = true;
        this.errorMessage = null;
        this.syncController();

        try {
            const md = this.resolveProvider();
            const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
            const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
            const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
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

            if (seq !== this.loadSequence || !UUIDsEqual(this.agentId, targetAgentId)) {
                return;
            }

            if (!accountsRes.Success) {
                throw new Error(accountsRes.ErrorMessage || 'Failed to load connected accounts.');
            }
            if (!bindingsRes.Success) {
                throw new Error(bindingsRes.ErrorMessage || 'Failed to load account bindings.');
            }

            const types = typesRes.Success ? (typesRes.Results as MJUserConnectedAccountTypeEntity[]) : [];
            const accounts = accountsRes.Results as MJUserConnectedAccountEntity[];
            const bindings = bindingsRes.Results as MJUserConnectedAccountBindingEntity[];

            const typeById = new UUIDMap<MJUserConnectedAccountTypeEntity>();
            for (const typeEntity of types) {
                typeById.Set(typeEntity.ID, typeEntity);
            }
            const bindingsByAccount = GroupByUUID(bindings, (b) => b.UserConnectedAccountID);

            this.allBindings = bindings;
            this.panelRows = accounts.map((account) => {
                const typeEntity = typeById.Get(account.TypeID) ?? null;
                const accountBindings = bindingsByAccount.Get(account.ID) ?? [];
                const bindingForAgent = FindBindingForTarget(
                    accountBindings,
                    account.ID,
                    aiAgentsEntityId,
                    'MJ: AI Agents',
                    targetAgentId
                );
                return this.buildPanelRow(account, typeEntity, bindingForAgent);
            });
        } catch (error) {
            if (seq === this.loadSequence) {
                this.errorMessage = error instanceof Error ? error.message : String(error);
            }
        } finally {
            if (seq === this.loadSequence) {
                this.isLoading = false;
                this.syncController();
            }
        }
    }

    private mountController(): void {
        const host = this.panelHostRef?.nativeElement;
        if (!host) {
            return;
        }
        this.controller = new MJAgentConnectedAccountsController(host, {
            AgentId: this.agentId ?? '',
            AgentName: this.agentName,
            Rows: this.panelRows,
            IsLoading: this.isLoading,
            ErrorMessage: this.errorMessage,
            DebounceMs: this.debounceMs,
            OnCommitBatch: (ops) => this.handleCommitBatch(ops),
            OnOpenConnectedAccounts: () => this.OpenConnectedAccountsRequested.emit(),
        });
    }

    private syncController(): void {
        if (!this.viewReady || !this.controller) {
            return;
        }
        this.controller.Update({
            AgentId: this.agentId ?? '',
            AgentName: this.agentName,
            Rows: this.panelRows,
            IsLoading: this.isLoading,
            ErrorMessage: this.errorMessage,
        });
    }

    private async handleCommitBatch(
        operations: readonly BindingChangeOperation[]
    ): Promise<BatchCommitResult> {
        const agentLabel = this.agentName.trim() || 'agent';
        const changeCount = operations.reduce((sum, op) => sum + op.DeltaCount, 0);

        const result = await CommitConnectedAccountBindingBatch(
            this.resolveProvider(),
            this.allBindings,
            operations
        );

        if (result.Success) {
            const noun = changeCount === 1 ? 'connected account change' : 'connected account changes';
            MJNotificationService.Instance.CreateSimpleNotification(
                `Saved ${changeCount} ${noun} for ${agentLabel}.`,
                'success',
                AgentConnectedAccountsPanelComponent.SUCCESS_TOAST_DURATION_MS
            );
            await this.LoadData();
        } else {
            MJNotificationService.Instance.CreateSimpleNotification(
                result.ErrorMessage || `Failed to save connected account changes for ${agentLabel}.`,
                'error',
                AgentConnectedAccountsPanelComponent.ERROR_TOAST_DURATION_MS
            );
            if (result.CommittedOperationKeys && result.CommittedOperationKeys.length > 0) {
                await this.LoadData();
            }
        }
        return result;
    }

    private buildPanelRow(
        account: MJUserConnectedAccountEntity,
        typeEntity: MJUserConnectedAccountTypeEntity | null,
        bindingForAgent: MJUserConnectedAccountBindingEntity | null
    ): AgentAccountBindingRow {
        const availableScopes = this.extractAvailableScopes(typeEntity);
        const identity =
            account.ExternalEmail?.trim() ||
                account.DisplayName?.trim() ||
            account.ExternalAccountID?.trim() ||
            FormatAccountIdentityBadge(account);

        const descriptor: ConnectedAccountDescriptor = {
            AccountId: account.ID,
            AccountTypeId: typeEntity?.ID ?? account.TypeID ?? null,
            ProviderName: typeEntity?.Name || account.Type || 'Connected Account',
            ProviderCode: typeEntity?.Code || account.Type || '',
            ProviderCategory: typeEntity?.Category ?? null,
            Label: account.Label?.trim() || null,
            IdentitySummary: identity,
            Status: account.Status || 'Connected',
            IconClass: SanitizeConnectedAccountIconClass(typeEntity?.IconClass),
            LogoUrl: typeEntity?.LogoURL ?? null,
            AvailableScopes: availableScopes.map((opt) => ({
                Scope: opt.scope,
                Label: opt.label,
                Description: opt.description ?? null,
            })),
        };

        return {
            Account: descriptor,
            BindingId: bindingForAgent?.ID ?? null,
            IsBound: Boolean(bindingForAgent),
            IsEnabled: bindingForAgent ? Boolean(bindingForAgent.IsEnabled) : true,
            AllowedScopes: bindingForAgent
                ? ParseBindingAllowedScopesNullable(bindingForAgent.AllowedScopesJSON)
                : null,
        };
    }

    private extractAvailableScopes(
        type: MJUserConnectedAccountTypeEntity | null
    ): readonly ConnectedAccountScopeOption[] {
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
