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
    ParseStrictBindingAllowedScopes,
    type AgentAccountBindingRow,
    type BatchCommitResult,
    type BindingChangeOperation,
} from '@memberjunction/connected-accounts-core';
import {
    MJAgentConnectedAccountsController,
    type MJAgentConnectedAccountsState,
} from '@memberjunction/connected-accounts-core/dom';
import { EscapeSQLString, GroupByUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    CommitConnectedAccountBindingBatch,
    MergeCommittedBindingsIntoList,
} from './connected-accounts-api';
import {
    type ConnectedAccountTypeLike,
    FindBindingForTarget,
    MapAccountToDescriptor,
} from './connected-accounts-helpers';

/** Simple-projection row returned by `MJ: User Connected Account Types` read-only view. */
interface SimpleConnectedAccountTypeRow {
    ID: string;
    Name: string;
    Code: string;
    Category: string | null;
    IconClass: string | null;
    LogoURL: string | null;
    OAuthConfigJSON: string | null;
    FieldSchemaJSON: string | null;
}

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

const ACCOUNT_TYPE_SIMPLE_FIELDS: string[] = [
    'ID',
    'Name',
    'Code',
    'Category',
    'IconClass',
    'LogoURL',
    'OAuthConfigJSON',
    'FieldSchemaJSON',
];

/**
 * Thin L4A Angular containment wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJAgentConnectedAccountsController}.
 *
 * Embedded in `My Agents → Agents → [Agent] → Connected Accounts` (`ChiefOfStaffGovernanceComponent`).
 * Shares 100% of Bind All / Unbind All, Pause / Resume, 3-column scope picker, and 2.0s debounced
 * batch commit UX with React (`@memberjunction/connected-accounts-react` `<MJAgentConnectedAccountsPanel />`)
 * and emits standard auto-hiding MJ Explorer shell toasts (zero inline green banners).
 */
@Component({
    standalone: false,
    selector: 'mj-agent-connected-accounts-panel',
    templateUrl: './agent-connected-accounts-panel.component.html',
    styleUrls: ['../../node_modules/@memberjunction/connected-accounts-core/styles/styles.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class AgentConnectedAccountsPanelComponent implements AfterViewInit, OnDestroy {
    private static readonly SUCCESS_TOAST_DURATION_MS = 3500; // Auto-hide duration for Explorer shell success toasts
    private static readonly ERROR_TOAST_DURATION_MS = 6000; // Auto-hide duration for Explorer shell action error toasts

    private agentId: string | null = null;
    private pendingAgentId: string | null = null;
    private agentName = '';
    private pendingAgentName: string | null = null;
    private isSwitchingAgent = false;
    private deferredSwitchTarget: { AgentId: string | null; AgentName: string | null } | null = null;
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
    private switchSequence = 0;

    @Input()
    public get AgentID(): string | null {
        return this.agentId;
    }
    public set AgentID(value: string | null) {
        if (UUIDsEqual(this.pendingAgentId ?? this.agentId, value) && !this.deferredSwitchTarget) {
            return;
        }
        if (UUIDsEqual(this.agentId, value)) {
            // Host reverted selection back to the currently displayed agent.
            this.deferredSwitchTarget = null;
            this.pendingAgentId = null;
            this.pendingAgentName = null;
            return;
        }
        this.deferredSwitchTarget = null;
        this.pendingAgentId = value;
        void this.switchAgentAsync(value);
    }

    @Input()
    public get AgentName(): string {
        return this.pendingAgentName ?? this.deferredSwitchTarget?.AgentName ?? this.agentName;
    }
    public set AgentName(value: string) {
        if (this.isSwitchingAgent) {
            this.pendingAgentName = value;
            return;
        }
        if (this.deferredSwitchTarget) {
            this.deferredSwitchTarget = { ...this.deferredSwitchTarget, AgentName: value };
            return;
        }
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
        if (this.viewReady && this.controller) {
            this.controller.Update({ DebounceMs: value });
        }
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

    /**
     * Loads the signed-in user's active connected accounts and current bindings for `AgentID`.
     * Pass `background = true` after commits so the list refreshes cleanly without replacing
     * the UI with a loading spinner.
     */
    public async LoadData(background = false): Promise<void> {
        const targetAgentId = this.agentId;
        if (!targetAgentId) {
            return;
        }
        const seq = ++this.loadSequence;
        if (!background) {
            this.isLoading = true;
            this.errorMessage = null;
            this.syncController();
        }

        try {
            const loaded = await this.fetchPanelData(targetAgentId);
            if (seq !== this.loadSequence || !UUIDsEqual(this.agentId, targetAgentId)) {
                return;
            }
            this.allBindings = loaded.Bindings;
            this.panelRows = loaded.Rows;
            this.errorMessage = null;
        } catch (error) {
            if (seq === this.loadSequence && !background) {
                this.errorMessage = error instanceof Error ? error.message : String(error);
            }
        } finally {
            if (seq === this.loadSequence && !this.isSwitchingAgent) {
                this.isLoading = false;
                this.syncController();
            }
        }
    }

    private async switchAgentAsync(nextAgentId: string | null): Promise<void> {
        const switchSeq = ++this.switchSequence;
        this.isSwitchingAgent = true;

        // Await any pending/in-flight save for the PREVIOUS agent while locking the panel read-only
        // so users cannot click the old agent's rows under the incoming agent's name.
        if (this.controller) {
            const state = this.controller.GetState();
            if (state.Batcher.PendingOperationCount > 0 || state.Batcher.Status === 'saving') {
                this.isLoading = true;
                this.syncController();
                const flushedOk = await this.controller.FlushNow();
                if (switchSeq !== this.switchSequence) {
                    return;
                }
                if (!flushedOk) {
                    // Hold the requested target so once the user resolves via Retry or Undo,
                    // the panel automatically finishes switching without getting stuck on the old agent.
                    this.deferredSwitchTarget = {
                        AgentId: nextAgentId,
                        AgentName: this.pendingAgentName,
                    };
                    this.isSwitchingAgent = false;
                    this.pendingAgentId = null;
                    this.pendingAgentName = null;
                    this.isLoading = false;
                    this.syncController();
                    return;
                }
            }
        }
        if (switchSeq !== this.switchSequence) {
            return;
        }
        await this.completeAgentSwitch(nextAgentId, this.pendingAgentName);
    }

    private async completeAgentSwitch(
        nextAgentId: string | null,
        nextAgentName: string | null
    ): Promise<void> {
        this.isSwitchingAgent = false;
        this.deferredSwitchTarget = null;
        this.agentId = nextAgentId;
        this.pendingAgentId = null;
        if (nextAgentName !== null) {
            this.agentName = nextAgentName;
        }
        this.pendingAgentName = null;
        this.allBindings = [];
        this.panelRows = [];
        this.errorMessage = null;
        this.isLoading = false;
        this.syncController();
        if (nextAgentId) {
            await this.LoadData(false);
        }
    }

    private async fetchPanelData(targetAgentId: string): Promise<{
        Bindings: MJUserConnectedAccountBindingEntity[];
        Rows: AgentAccountBindingRow[];
    }> {
        const md = this.resolveProvider();
        const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
        const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
        const aiAgentsEntityId = md.EntityByName('MJ: AI Agents')?.ID ?? null;
        const rv = RunView.FromMetadataProvider(md);

        const [typesRes, accountsRes, bindingsRes] = await rv.RunViews([
            {
                EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                Fields: ACCOUNT_TYPE_SIMPLE_FIELDS,
                OrderBy: 'Name ASC',
                ResultType: 'simple',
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

        if (!accountsRes.Success) {
            throw new Error(accountsRes.ErrorMessage || 'Failed to load connected accounts.');
        }
        if (!bindingsRes.Success) {
            throw new Error(bindingsRes.ErrorMessage || 'Failed to load account bindings.');
        }

        const types = typesRes.Success ? (typesRes.Results as SimpleConnectedAccountTypeRow[]) : [];
        const accounts = accountsRes.Results as MJUserConnectedAccountEntity[];
        const bindings = bindingsRes.Results as MJUserConnectedAccountBindingEntity[];
        const rows = this.buildPanelRows(accounts, types, bindings, aiAgentsEntityId, targetAgentId);
        return { Bindings: bindings, Rows: rows };
    }

    private buildPanelRows(
        accounts: readonly MJUserConnectedAccountEntity[],
        types: readonly SimpleConnectedAccountTypeRow[],
        bindings: readonly MJUserConnectedAccountBindingEntity[],
        aiAgentsEntityId: string | null,
        targetAgentId: string
    ): AgentAccountBindingRow[] {
        const typeById = new UUIDMap<ConnectedAccountTypeLike>();
        for (const typeRow of types) {
            typeById.Set(typeRow.ID, typeRow);
        }
        const bindingsByAccount = GroupByUUID(bindings, (b) => b.UserConnectedAccountID);

        return accounts.map((account) => {
            const typeRow = typeById.Get(account.TypeID) ?? null;
            const accountBindings = bindingsByAccount.Get(account.ID) ?? [];
            const bindingForAgent = FindBindingForTarget(
                accountBindings,
                account.ID,
                aiAgentsEntityId,
                'MJ: AI Agents',
                targetAgentId
            );
            const parsedScopes = bindingForAgent
                ? ParseStrictBindingAllowedScopes(bindingForAgent.AllowedScopesJSON)
                : { Valid: true, Scopes: null };

            return {
                AgentId: targetAgentId,
                Account: MapAccountToDescriptor(account, typeRow),
                BindingId: bindingForAgent?.ID ?? null,
                IsBound: Boolean(bindingForAgent),
                IsEnabled: bindingForAgent ? Boolean(bindingForAgent.IsEnabled) : true,
                AllowedScopes: parsedScopes.Valid ? parsedScopes.Scopes : [],
                HasInvalidScopes: !parsedScopes.Valid,
            };
        });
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
            OnStatusChange: (snapshot) => {
                if (
                    snapshot.Status === 'saved' &&
                    snapshot.PendingOperationCount === 0 &&
                    this.deferredSwitchTarget &&
                    !this.isSwitchingAgent
                ) {
                    const target = this.deferredSwitchTarget;
                    this.deferredSwitchTarget = null;
                    void this.completeAgentSwitch(target.AgentId, target.AgentName);
                }
            },
            OnOrphanedCommitError: (info) => {
                MJNotificationService.Instance.CreateSimpleNotification(
                    info.ErrorMessage || 'Failed to save previous connected account changes.',
                    'error',
                    AgentConnectedAccountsPanelComponent.ERROR_TOAST_DURATION_MS
                );
            },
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
            DebounceMs: this.debounceMs,
        });
    }

    private async handleCommitBatch(
        operations: readonly BindingChangeOperation[]
    ): Promise<BatchCommitResult> {
        const agentLabel = this.agentName.trim() || 'agent';
        const changeCount = operations.reduce((sum, op) => sum + op.DeltaCount, 0);

        const commitResult = await CommitConnectedAccountBindingBatch(
            this.resolveProvider(),
            this.allBindings,
            operations
        );
        // Immediately reconcile local entity cache so subsequent commits never see stale rows.
        this.allBindings = MergeCommittedBindingsIntoList(this.allBindings, commitResult);

        if (commitResult.Success) {
            const noun = changeCount === 1 ? 'connected account change' : 'connected account changes';
            MJNotificationService.Instance.CreateSimpleNotification(
                `Saved ${changeCount} ${noun} for ${agentLabel}.`,
                'success',
                AgentConnectedAccountsPanelComponent.SUCCESS_TOAST_DURATION_MS
            );
            void this.LoadData(true);
        } else {
            MJNotificationService.Instance.CreateSimpleNotification(
                commitResult.ErrorMessage || `Failed to save connected account changes for ${agentLabel}.`,
                'error',
                AgentConnectedAccountsPanelComponent.ERROR_TOAST_DURATION_MS
            );
            if (commitResult.CommittedOperationKeys && commitResult.CommittedOperationKeys.length > 0) {
                void this.LoadData(true);
            }
        }
        return commitResult;
    }

    private resolveProvider(): IMetadataProvider {
        return this.provider ?? Metadata.Provider; // global-provider-ok: fallback when embedded without explicit Provider input
    }
}
