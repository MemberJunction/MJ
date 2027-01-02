import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    inject,
    Input,
    Output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
    BuildPostConnectApplicationItems,
    type InboxAccountLite,
    type InboxChannelTypeLite,
    type PostConnectApplicationItem,
    type PostConnectBindingsSubmission,
    type PostConnectInboxChannelOption,
} from '@memberjunction/connected-accounts-core';
import {
    FORBIDDEN_PROTOTYPE_KEYS,
    type ConnectedAccountFieldSchema,
    type MJUserConnectedAccountBindingEntity,
    type MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    MJButtonDirective,
    MJDialogActionsComponent,
    MJDialogComponent,
    MJSwitchComponent,
} from '@memberjunction/ng-ui-components';
import {
    ConnectedAccountsClientService,
    type ConnectDialogAccountTypeItem,
    type ConnectDialogTargetOption,
    type SavePostConnectBindingsResult,
} from '../connected-accounts-client.service';

/** Optional reconnect pre-selection target passed by hosts (e.g., Unified Inbox Missing Scopes CTA). */
export interface ConnectDialogReconnectTarget {
    InboxAccountId?: string | null;
    DriverClass?: string | null;
    EmailOrHandle?: string | null;
    RequiredScopes?: readonly string[];
}

/** Active step in `<mj-connect-account-dialog>`. */
export type ConnectAccountDialogStep = 'select-type' | 'configure' | 'bind-agents';

/** Option rendered in Step 1 of `<mj-connect-account-dialog>`. */
export interface ConnectDialogTypeOption {
    Type: ConnectDialogAccountTypeItem;
    ExistingActiveAccount: MJUserConnectedAccountEntity | null;
    ExistingInactiveAccount: MJUserConnectedAccountEntity | null;
    AlreadyConnectedSingleAccount: boolean;
}

/** Filtered Step 1 connector list along with count of hidden org-disabled/unconfigured types. */
export interface ConnectDialogCatalogView {
    Options: ConnectDialogTypeOption[];
    HiddenTypesCount: number;
}

/** Event emitted when Step 2 submits an OAuth2 / OAuth2 PKCE flow in controlled mode. */
export interface ConnectDialogOAuthSubmitEvent {
    Type: ConnectDialogAccountTypeItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
    Scopes: string[];
}

/** Event emitted when Step 2 submits a secret / PAT / API key form in controlled mode. */
export interface ConnectDialogSecretSubmitEvent {
    Type: ConnectDialogAccountTypeItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
    Fields: Record<string, string>;
}

/** Event emitted in self-managed mode immediately after an account finishes OAuth or secret connection. */
export interface ConnectDialogAccountConnectedEvent {
    Type: ConnectDialogAccountTypeItem;
    Account: MJUserConnectedAccountEntity;
}

/** Event emitted when Step 3 submits `Save & Enable` in controlled mode. */
export interface ConnectDialogPostConnectSaveEvent {
    Account: MJUserConnectedAccountEntity;
    Submission: PostConnectBindingsSubmission;
}

const REQUIRED_IDENTITY_DEFAULT_SCOPES = new Set<string>([
    'openid',
    'profile',
    'email',
    'offline_access',
    'user.read',
    'user:read',
]);

/** Least-privilege Google Chat OAuth scopes pre-selected on Step 2 when connecting Google from Unified Inbox with Google Chat org-enabled. */
const GOOGLE_CHAT_INBOX_PREFILL_SCOPES: ReadonlyArray<string> = [
    'https://www.googleapis.com/auth/chat.spaces.readonly',
    'https://www.googleapis.com/auth/chat.messages.readonly',
    'https://www.googleapis.com/auth/chat.messages.create',
    'https://www.googleapis.com/auth/chat.messages.reactions',
    'https://www.googleapis.com/auth/chat.memberships.readonly',
    'https://www.googleapis.com/auth/chat.users.readstate',
];

/**
 * Shared L2 Connect Account Dialog (`<mj-connect-account-dialog>`).
 *
 * Reused identically by **Unified Inbox** (self-managed mode, zero duplicated OAuth logic!)
 * and **My Connected Accounts** (controlled or self-managed mode).
 *
 * 3 guided steps:
 * 1. **Choose Type** — searchable org-enabled & configured connectors.
 * 2. **Connect & Label** — optional account label + OAuth permission picker OR dynamic secret form.
 * 3. **Grant Access** — TWO structured sections:
 *    - **Applications** (e.g., Unified Inbox with 1-click channel checkboxes like Outlook Email + Microsoft Teams or Gmail, plus other MJ Applications)
 *    - **AI Agents** (preserving all agent binding cards & `<mj-switch>` toggles)
 *    Primary `[Save & Enable]` button is ALWAYS leftmost; `[Skip / Close]` is right.
 */
@Component({
    standalone: true,
    selector: 'mj-connect-account-dialog',
    imports: [
        CommonModule,
        FormsModule,
        MJDialogComponent,
        MJDialogActionsComponent,
        MJSwitchComponent,
        MJButtonDirective,
    ],
    templateUrl: './connect-account-dialog.component.html',
    styleUrls: ['./connect-account-dialog.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJConnectAccountDialogComponent extends BaseAngularComponent {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly client = inject(ConnectedAccountsClientService);

    private visible = false;
    private controlled = false;
    private step: ConnectAccountDialogStep = 'select-type';
    private selectedType: ConnectDialogAccountTypeItem | null = null;
    private existingAccount: MJUserConnectedAccountEntity | null = null;
    private initialLabel = '';
    private accountTypes: readonly ConnectDialogAccountTypeItem[] = [];
    private connectedAccounts: readonly MJUserConnectedAccountEntity[] = [];
    private accountBindings: readonly MJUserConnectedAccountBindingEntity[] = [];
    private agentTargets: readonly ConnectDialogTargetOption[] = [];
    private applicationTargets: readonly ConnectDialogTargetOption[] = [];
    private inboxChannelTypes: readonly InboxChannelTypeLite[] = [];
    private inboxAccounts: readonly InboxAccountLite[] = [];
    private newlyConnectedAccount: MJUserConnectedAccountEntity | null = null;
    private defaultEnableInboxChannels = false;
    private busyBindingRecordIds: ReadonlySet<string> = new Set<string>();
    private loadSequence = 0;

    // Step 3 local draft selections (committed atomically when user clicks Save & Enable)
    private selectedInboxChannelIds = new UUIDSet();
    private selectedApplicationIds = new UUIDSet();
    private selectedAgentIds = new UUIDSet();
    private applicationItemsCache: PostConnectApplicationItem[] = [];
    private hydratedPostConnectAccountId: string | null = null;
    private hasUserEditedPostConnectDraft = false;

    @Input()
    public get Visible(): boolean {
        return this.visible;
    }
    public set Visible(value: boolean) {
        if (this.visible === value) {
            return;
        }
        this.visible = value;
        if (value) {
            this.onDialogOpened();
        }
    }

    /**
     * When `false` (default), the dialog loads its own catalog, executes OAuth/secret flows, and
     * persists Step 3 Applications + Agents via `ConnectedAccountsClientService` + `ProviderToUse`.
     * When `true`, the host controls steps, catalog inputs, and submission outputs.
     */
    @Input()
    public get Controlled(): boolean {
        return this.controlled;
    }
    public set Controlled(value: boolean) {
        const next = Boolean(value);
        this.controlled = next;
        if (next && this.IsLoadingCatalog) {
            this.loadSequence++;
            this.IsLoadingCatalog = false;
        }
    }

    @Input()
    public get Step(): ConnectAccountDialogStep {
        return this.step;
    }
    public set Step(value: ConnectAccountDialogStep) {
        const changed = this.step !== value;
        this.step = value;
        this.ValidationError = null;
        if (changed && value === 'configure') {
            this.resetStep2FormState();
        } else if (changed && value === 'bind-agents') {
            this.hasUserEditedPostConnectDraft = false;
            this.rebuildPostConnectState();
        }
    }

    @Input() public CanChangeType = true;
    @Input() public CanManageOrgConnectors = false;
    @Input() public ShowOpenFullBindings = false;
    @Input() public PreferredCategories: readonly string[] = [];
    @Input() public ReconnectTarget: ConnectDialogReconnectTarget | null = null;
    @Input() public IsBusy = false;
    @Input() public ErrorMessage: string | null = null;

    @Input()
    public get DefaultEnableInboxChannels(): boolean {
        return this.defaultEnableInboxChannels;
    }
    public set DefaultEnableInboxChannels(value: boolean) {
        this.defaultEnableInboxChannels = Boolean(value);
        if (this.step === 'bind-agents') {
            this.rebuildPostConnectState();
        }
    }

    @Input()
    public get AccountTypes(): readonly ConnectDialogAccountTypeItem[] {
        return this.accountTypes;
    }
    public set AccountTypes(value: readonly ConnectDialogAccountTypeItem[]) {
        this.accountTypes = value ?? [];
    }

    @Input()
    public get ConnectedAccounts(): readonly MJUserConnectedAccountEntity[] {
        return this.connectedAccounts;
    }
    public set ConnectedAccounts(value: readonly MJUserConnectedAccountEntity[]) {
        this.connectedAccounts = value ?? [];
    }

    @Input()
    public get AccountBindings(): readonly MJUserConnectedAccountBindingEntity[] {
        return this.accountBindings;
    }
    public set AccountBindings(value: readonly MJUserConnectedAccountBindingEntity[]) {
        this.accountBindings = value ?? [];
        this.rebuildPostConnectState();
    }

    @Input()
    public get AgentTargets(): readonly ConnectDialogTargetOption[] {
        return this.agentTargets;
    }
    public set AgentTargets(value: readonly ConnectDialogTargetOption[]) {
        this.agentTargets = value ?? [];
    }

    @Input()
    public get ApplicationTargets(): readonly ConnectDialogTargetOption[] {
        return this.applicationTargets;
    }
    public set ApplicationTargets(value: readonly ConnectDialogTargetOption[]) {
        this.applicationTargets = value ?? [];
        this.rebuildPostConnectState();
    }

    @Input()
    public get InboxChannelTypes(): readonly InboxChannelTypeLite[] {
        return this.inboxChannelTypes;
    }
    public set InboxChannelTypes(value: readonly InboxChannelTypeLite[]) {
        this.inboxChannelTypes = value ?? [];
        this.rebuildPostConnectState();
    }

    @Input()
    public get InboxAccounts(): readonly InboxAccountLite[] {
        return this.inboxAccounts;
    }
    public set InboxAccounts(value: readonly InboxAccountLite[]) {
        this.inboxAccounts = value ?? [];
        this.rebuildPostConnectState();
    }

    @Input()
    public get BusyBindingRecordIds(): ReadonlySet<string> {
        return this.busyBindingRecordIds;
    }
    public set BusyBindingRecordIds(value: ReadonlySet<string>) {
        this.busyBindingRecordIds = value ?? new Set<string>();
    }

    @Input()
    public get SelectedType(): ConnectDialogAccountTypeItem | null {
        return this.selectedType;
    }
    public set SelectedType(value: ConnectDialogAccountTypeItem | null) {
        this.selectedType = value;
        this.resetStep2FormState();
        if (this.step === 'bind-agents') {
            this.rebuildPostConnectState();
        }
    }

    @Input()
    public get ExistingAccount(): MJUserConnectedAccountEntity | null {
        return this.existingAccount;
    }
    public set ExistingAccount(value: MJUserConnectedAccountEntity | null) {
        this.existingAccount = value;
        this.resetStep2FormState();
    }

    @Input()
    public get InitialLabel(): string {
        return this.initialLabel;
    }
    public set InitialLabel(value: string) {
        this.initialLabel = value ?? '';
        this.LabelInput = this.initialLabel;
    }

    @Input()
    public get NewlyConnectedAccount(): MJUserConnectedAccountEntity | null {
        return this.newlyConnectedAccount;
    }
    public set NewlyConnectedAccount(value: MJUserConnectedAccountEntity | null) {
        const prevId = this.newlyConnectedAccount?.ID ?? null;
        const nextId = value?.ID ?? null;
        this.newlyConnectedAccount = value;
        if (!prevId || !nextId || !UUIDsEqual(prevId, nextId)) {
            this.hasUserEditedPostConnectDraft = false;
            this.hydratedPostConnectAccountId = null;
        }
        this.rebuildPostConnectState();
    }

    @Output() public Closed = new EventEmitter<void>();
    @Output() public SelectType = new EventEmitter<ConnectDialogTypeOption>();
    @Output() public BackToSelectType = new EventEmitter<void>();
    @Output() public SubmitOAuth = new EventEmitter<ConnectDialogOAuthSubmitEvent>();
    @Output() public SubmitSecret = new EventEmitter<ConnectDialogSecretSubmitEvent>();
    @Output() public AccountConnected = new EventEmitter<ConnectDialogAccountConnectedEvent>();
    @Output() public SavePostConnectBindings = new EventEmitter<ConnectDialogPostConnectSaveEvent>();
    @Output() public BindingsSaved = new EventEmitter<SavePostConnectBindingsResult>();
    @Output() public ToggleQuickBindAgent = new EventEmitter<{
        Account: MJUserConnectedAccountEntity;
        Target: ConnectDialogTargetOption;
    }>();
    @Output() public OpenFullBindings = new EventEmitter<{
        Type: ConnectDialogAccountTypeItem;
        Account: MJUserConnectedAccountEntity;
    }>();
    @Output() public GoToAdminConnectors = new EventEmitter<void>();

    public TypeSearchText = '';
    public LabelInput = '';
    public SecretFieldValues: Record<string, string> = {};
    public SelectedOAuthScopes = new Set<string>();
    public CurrentlyGrantedScopeKeys = new Set<string>();
    public ValidationError: string | null = null;
    public InternalBusy = false;
    public InternalSavingBindings = false;
    public IsLoadingCatalog = false;
    public InternalErrorMessage: string | null = null;

    public get EffectiveIsBusy(): boolean {
        return this.IsBusy || this.InternalBusy || this.InternalSavingBindings;
    }

    public get DialogTitle(): string {
        switch (this.step) {
            case 'select-type':
                return 'Connect Account';
            case 'configure':
                return this.selectedType
                    ? `${this.existingAccount ? 'Reconnect' : 'Connect'} ${this.selectedType.Name}`
                    : 'Connect Account';
            case 'bind-agents':
                return `${this.selectedType?.Name || 'Account'} Connected`;
        }
    }

    public get WizardCatalog(): ConnectDialogCatalogView {
        return filterConnectDialogTypes(
            this.accountTypes,
            this.connectedAccounts,
            this.TypeSearchText,
            this.PreferredCategories
        );
    }

    public get IsOAuthFlowSelected(): boolean {
        return Boolean(
            this.selectedType &&
                (this.selectedType.AuthFlow === 'OAuth2 PKCE' || this.selectedType.AuthFlow === 'OAuth2')
        );
    }

    public get IsSecretFlowSelected(): boolean {
        return Boolean(
            this.selectedType &&
                (this.selectedType.AuthFlow === 'API Key' ||
                    this.selectedType.AuthFlow === 'Personal Access Token')
        );
    }

    public get DisplayErrorMessage(): string | null {
        return this.ValidationError || this.InternalErrorMessage || this.ErrorMessage;
    }

    public get ApplicationItems(): readonly PostConnectApplicationItem[] {
        return this.applicationItemsCache;
    }

    public get EnabledApplicationsCount(): number {
        let count = 0;
        for (const item of this.applicationItemsCache) {
            if (item.Kind === 'unified-inbox') {
                if (item.InboxChannels.some((ch) => this.IsInboxChannelSelected(ch))) {
                    count++;
                }
            } else if (item.ApplicationId && this.selectedApplicationIds.Has(item.ApplicationId)) {
                count++;
            }
        }
        return count;
    }

    public get GrantedQuickBindCount(): number {
        let count = 0;
        for (const target of this.agentTargets) {
            if (this.IsAgentBound(target)) {
                count++;
            }
        }
        return count;
    }

    public get SelectedOAuthScopeCount(): number {
        return this.SelectedOAuthScopes.size;
    }

    public get AllOAuthScopesSelected(): boolean {
        const total = this.selectedType?.AvailableScopes.length ?? 0;
        return total > 0 && this.SelectedOAuthScopes.size >= total;
    }

    public IsOAuthScopeSelected(scope: string): boolean {
        return this.SelectedOAuthScopes.has(scope);
    }

    public IsOAuthScopeCurrentlyGranted(scope: string): boolean {
        return this.CurrentlyGrantedScopeKeys.has(scope.trim().toLowerCase());
    }

    public ToggleOAuthScope(scope: string): void {
        if (this.EffectiveIsBusy) return;
        const next = new Set(this.SelectedOAuthScopes);
        if (next.has(scope)) {
            next.delete(scope);
        } else {
            next.add(scope);
        }
        this.SelectedOAuthScopes = next;
        this.ValidationError = null;
    }

    public SelectAllOAuthScopes(): void {
        if (!this.selectedType || this.EffectiveIsBusy) return;
        this.SelectedOAuthScopes = new Set(this.selectedType.AvailableScopes.map((opt) => opt.scope));
        this.ValidationError = null;
    }

    public ResetOAuthScopesToDefaults(): void {
        if (!this.selectedType || this.EffectiveIsBusy) return;
        this.SelectedOAuthScopes = new Set(buildInitialOAuthScopes(this.selectedType, null));
        this.ValidationError = null;
    }

    public IsInboxChannelSelected(channel: PostConnectInboxChannelOption): boolean {
        return this.selectedInboxChannelIds.Has(channel.ChannelTypeId);
    }

    public GetEnabledChannelCountForApp(item: PostConnectApplicationItem): number {
        return item.InboxChannels.filter((ch) => this.IsInboxChannelSelected(ch)).length;
    }

    public OnInboxChannelToggle(channel: PostConnectInboxChannelOption): void {
        if (this.EffectiveIsBusy) return;
        this.hasUserEditedPostConnectDraft = true;
        if (this.selectedInboxChannelIds.Has(channel.ChannelTypeId)) {
            this.selectedInboxChannelIds.Delete(channel.ChannelTypeId);
        } else {
            this.selectedInboxChannelIds.Add(channel.ChannelTypeId);
        }
        this.ValidationError = null;
        this.cdr.markForCheck();
    }

    public IsApplicationSelected(item: PostConnectApplicationItem): boolean {
        return Boolean(item.ApplicationId && this.selectedApplicationIds.Has(item.ApplicationId));
    }

    public OnApplicationToggle(item: PostConnectApplicationItem): void {
        if (this.EffectiveIsBusy || !item.ApplicationId) return;
        this.hasUserEditedPostConnectDraft = true;
        if (this.selectedApplicationIds.Has(item.ApplicationId)) {
            this.selectedApplicationIds.Delete(item.ApplicationId);
        } else {
            this.selectedApplicationIds.Add(item.ApplicationId);
        }
        this.ValidationError = null;
        this.cdr.markForCheck();
    }

    public IsAgentBound(target: ConnectDialogTargetOption): boolean {
        return this.selectedAgentIds.Has(target.RecordID);
    }

    public OnAgentToggle(target: ConnectDialogTargetOption): void {
        if (!this.newlyConnectedAccount || this.EffectiveIsBusy || this.busyBindingRecordIds.has(target.RecordID)) {
            return;
        }
        this.hasUserEditedPostConnectDraft = true;
        if (this.selectedAgentIds.Has(target.RecordID)) {
            this.selectedAgentIds.Delete(target.RecordID);
        } else {
            this.selectedAgentIds.Add(target.RecordID);
        }
        this.ToggleQuickBindAgent.emit({
            Account: this.newlyConnectedAccount,
            Target: target,
        });
        this.cdr.markForCheck();
    }

    public HandleClose(): void {
        if (this.InternalSavingBindings) return;
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        this.Closed.emit();
    }

    public ClearTypeSearch(): void {
        this.TypeSearchText = '';
    }

    public OnTypeClicked(option: ConnectDialogTypeOption): void {
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        this.SelectType.emit(option);
        if (!this.controlled) {
            this.selectedType = option.Type;
            this.existingAccount = option.AlreadyConnectedSingleAccount ? option.ExistingActiveAccount : null;
            this.initialLabel = option.AlreadyConnectedSingleAccount
                ? option.ExistingActiveAccount?.Label ?? ''
                : '';
            this.newlyConnectedAccount = null;
            this.step = 'configure';
            this.resetStep2FormState();
            this.cdr.markForCheck();
        }
    }

    public OnBackClick(): void {
        if (this.EffectiveIsBusy) return;
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        this.BackToSelectType.emit();
        if (!this.controlled) {
            this.step = 'select-type';
            this.selectedType = null;
            this.existingAccount = null;
            this.initialLabel = '';
            this.cdr.markForCheck();
        }
    }

    public async OnContinueOAuth(): Promise<void> {
        if (!this.selectedType || this.EffectiveIsBusy) return;
        if (this.selectedType.AvailableScopes.length > 0 && this.SelectedOAuthScopes.size === 0) {
            this.ValidationError = 'Select at least one permission to continue.';
            return;
        }
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        const scopes = buildSubmittedOAuthScopes(this.selectedType, Array.from(this.SelectedOAuthScopes));
        const event: ConnectDialogOAuthSubmitEvent = {
            Type: this.selectedType,
            ExistingAccount: this.existingAccount,
            Label: this.LabelInput.trim(),
            Scopes: scopes,
        };
        this.SubmitOAuth.emit(event);
        if (!this.controlled) {
            await this.executeSelfManagedOAuth(event);
        }
    }

    public async OnSubmitSecret(): Promise<void> {
        if (!this.selectedType || this.EffectiveIsBusy) return;
        const validationError = validateSecretFields(this.selectedType.FieldSchema, this.SecretFieldValues);
        if (validationError) {
            this.ValidationError = validationError;
            return;
        }
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        const event: ConnectDialogSecretSubmitEvent = {
            Type: this.selectedType,
            ExistingAccount: this.existingAccount,
            Label: this.LabelInput.trim(),
            Fields: { ...this.SecretFieldValues },
        };
        this.SubmitSecret.emit(event);
        if (!this.controlled) {
            await this.executeSelfManagedSecret(event);
        }
    }

    /** Primary Step 3 action (LEFTMOST): persists Applications (`MJ: Inbox Accounts` + bindings) & AI Agents. */
    public async OnSaveAndEnable(): Promise<void> {
        if (!this.newlyConnectedAccount || this.EffectiveIsBusy) return;
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        const submission = this.buildPostConnectSubmission(this.newlyConnectedAccount.ID);

        if (this.controlled) {
            if (this.SavePostConnectBindings.observed) {
                this.SavePostConnectBindings.emit({
                    Account: this.newlyConnectedAccount,
                    Submission: submission,
                });
            } else {
                this.HandleClose();
            }
            return;
        }

        this.InternalSavingBindings = true;
        this.cdr.markForCheck();
        try {
            const result = await this.client.SavePostConnectBindings(
                this.ProviderToUse,
                this.newlyConnectedAccount,
                submission,
                this.accountBindings
            );
            if (!result.Success) {
                this.InternalErrorMessage = result.ErrorMessage || 'Failed to save access settings.';
                this.InternalSavingBindings = false;
                this.cdr.markForCheck();
                return;
            }
            this.InternalSavingBindings = false;
            this.BindingsSaved.emit(result);
            this.Closed.emit();
        } catch (err) {
            this.InternalErrorMessage = err instanceof Error ? err.message : String(err);
            this.InternalSavingBindings = false;
        } finally {
            this.cdr.markForCheck();
        }
    }

    public OnOpenFullBindingsClick(): void {
        if (!this.selectedType || !this.newlyConnectedAccount) return;
        this.OpenFullBindings.emit({
            Type: this.selectedType,
            Account: this.newlyConnectedAccount,
        });
    }

    public OnGoToAdminConnectorsClick(): void {
        this.GoToAdminConnectors.emit();
    }

    private onDialogOpened(): void {
        this.ValidationError = null;
        this.InternalErrorMessage = null;
        if (!this.controlled) {
            this.step = 'select-type';
            this.TypeSearchText = '';
            this.selectedType = null;
            this.existingAccount = null;
            this.initialLabel = '';
            this.newlyConnectedAccount = null;
            this.InternalBusy = false;
            this.InternalSavingBindings = false;
            void this.loadSelfManagedCatalog();
            return;
        }
        if (this.step === 'select-type') {
            this.TypeSearchText = '';
        } else if (this.step === 'configure') {
            this.resetStep2FormState();
        } else if (this.step === 'bind-agents') {
            this.rebuildPostConnectState();
        }
    }

    private async loadSelfManagedCatalog(): Promise<void> {
        const seq = ++this.loadSequence;
        this.IsLoadingCatalog = true;
        this.InternalErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const catalog = await this.client.LoadConnectDialogCatalog(this.ProviderToUse);
            if (seq !== this.loadSequence) return;
            this.accountTypes = catalog.AccountTypes;
            this.connectedAccounts = catalog.ConnectedAccounts;
            this.accountBindings = catalog.AccountBindings;
            this.agentTargets = catalog.AgentTargets;
            this.applicationTargets = catalog.ApplicationTargets;
            this.inboxChannelTypes = catalog.InboxChannelTypes;
            this.inboxAccounts = catalog.InboxAccounts;
            if (this.step === 'bind-agents') {
                this.rebuildPostConnectState();
            } else if (this.ReconnectTarget && this.step === 'select-type') {
                this.applyReconnectTarget(this.ReconnectTarget);
            }
        } catch (err) {
            if (seq === this.loadSequence) {
                this.InternalErrorMessage = err instanceof Error ? err.message : String(err);
            }
        } finally {
            if (seq === this.loadSequence) {
                this.IsLoadingCatalog = false;
                this.cdr.markForCheck();
            }
        }
    }

    private async executeSelfManagedOAuth(event: ConnectDialogOAuthSubmitEvent): Promise<void> {
        this.InternalBusy = true;
        this.InternalErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const result = await this.client.RunOAuthPopupFlow(this.ProviderToUse, {
                ProviderCode: event.Type.Code,
                AccountId: event.ExistingAccount?.ID ?? null,
                Label: event.Label || null,
                Scopes: event.Scopes.length > 0 ? event.Scopes.join(' ') : null,
                RequestedScopes: event.Scopes,
            });
            if (!result.Success) {
                if (!result.Cancelled) {
                    this.InternalErrorMessage = result.ErrorMessage || `Unable to connect ${event.Type.Name}.`;
                }
                return;
            }
            await this.completeSelfManagedConnection(event.Type, result.ConnectedAccountId ?? null);
        } catch (err) {
            this.InternalErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.InternalBusy = false;
            this.cdr.markForCheck();
        }
    }

    private async executeSelfManagedSecret(event: ConnectDialogSecretSubmitEvent): Promise<void> {
        this.InternalBusy = true;
        this.InternalErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const result = await this.client.SubmitSecretConnection(this.ProviderToUse, {
                ProviderCode: event.Type.Code,
                ProviderName: event.Type.Name,
                Fields: event.Fields,
                Label: event.Label || null,
                AccountId: event.ExistingAccount?.ID ?? null,
            });
            if (!result.Success) {
                this.InternalErrorMessage = result.ErrorMessage || `Unable to connect ${event.Type.Name}.`;
                return;
            }
            await this.completeSelfManagedConnection(event.Type, result.ConnectedAccountId ?? null);
        } catch (err) {
            this.InternalErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.InternalBusy = false;
            this.cdr.markForCheck();
        }
    }

    private async completeSelfManagedConnection(
        type: ConnectDialogAccountTypeItem,
        connectedAccountId: string | null
    ): Promise<void> {
        await this.loadSelfManagedCatalog();
        const matched = findMatchedConnectedAccount(this.connectedAccounts, type.TypeId, connectedAccountId);
        if (!matched) {
            this.Closed.emit();
            return;
        }
        this.selectedType = type;
        this.newlyConnectedAccount = matched;
        this.step = 'bind-agents';
        this.rebuildPostConnectState();
        this.AccountConnected.emit({ Type: type, Account: matched });
        this.cdr.markForCheck();
    }

    private buildPostConnectSubmission(accountId: string): PostConnectBindingsSubmission {
        const inboxSelections = this.applicationItemsCache
            .filter((item) => item.Kind === 'unified-inbox')
            .flatMap((item) =>
                item.InboxChannels.map((ch) => ({
                    ChannelTypeId: ch.ChannelTypeId,
                    DriverClass: ch.DriverClass,
                    DisplayName: ch.DisplayName,
                    ExistingInboxAccountId: ch.ExistingInboxAccountId,
                    Enabled: this.selectedInboxChannelIds.Has(ch.ChannelTypeId),
                }))
            );

        const selectedAppIds = this.applicationItemsCache
            .filter((item) => item.Kind === 'app-binding' && item.ApplicationId && this.selectedApplicationIds.Has(item.ApplicationId))
            .map((item) => item.ApplicationId!);

        const selectedAgentIds = this.agentTargets
            .filter((t) => this.selectedAgentIds.Has(t.RecordID))
            .map((t) => t.RecordID);

        return {
            AccountId: accountId,
            InboxChannelSelections: inboxSelections,
            SelectedApplicationIds: selectedAppIds,
            SelectedAgentIds: selectedAgentIds,
        };
    }

    private resetStep2FormState(): void {
        this.ValidationError = null;
        this.LabelInput = this.existingAccount?.Label ?? this.initialLabel;
        this.SecretFieldValues = this.selectedType
            ? buildInitialSecretValues(this.selectedType, this.existingAccount)
            : {};
        this.CurrentlyGrantedScopeKeys = extractGrantedScopeSet(this.existingAccount);
        const initialScopes =
            this.selectedType &&
            (this.selectedType.AuthFlow === 'OAuth2 PKCE' || this.selectedType.AuthFlow === 'OAuth2')
                ? new Set(buildInitialOAuthScopes(this.selectedType, this.existingAccount))
                : new Set<string>();
        // When connecting a new Google account from Unified Inbox and Google Chat is org-enabled,
        // pre-select Google Chat scopes so Gmail + Google Chat work in a single OAuth consent flow.
        if (
            this.defaultEnableInboxChannels &&
            !this.existingAccount &&
            this.selectedType &&
            this.selectedType.Code.trim().toLowerCase() === 'google' &&
            this.inboxChannelTypes.some((ct) => ct.DriverClass === 'GoogleChat' && ct.IsActive)
        ) {
            for (const wanted of GOOGLE_CHAT_INBOX_PREFILL_SCOPES) {
                const match = this.selectedType.AvailableScopes.find(
                    (opt) => opt.scope.trim().toLowerCase() === wanted.toLowerCase(),
                );
                if (match) {
                    initialScopes.add(match.scope);
                }
            }
        }
        this.SelectedOAuthScopes = initialScopes;
    }

    private applyReconnectTarget(target: ConnectDialogReconnectTarget): void {
        let matchedAccount: MJUserConnectedAccountEntity | null = null;
        let matchedType: ConnectDialogAccountTypeItem | null = null;

        if (target.InboxAccountId) {
            const inboxAcct = this.inboxAccounts.find((a) => UUIDsEqual(a.ID, target.InboxAccountId));
            if (inboxAcct?.UserConnectedAccountID) {
                matchedAccount =
                    this.connectedAccounts.find((c) => UUIDsEqual(c.ID, inboxAcct.UserConnectedAccountID)) ?? null;
            }
        }

        if (matchedAccount) {
            matchedType =
                this.accountTypes.find((t) => UUIDsEqual(t.TypeId, matchedAccount!.TypeID)) ?? null;
        }

        if (!matchedType && target.DriverClass) {
            const driver = target.DriverClass.trim().toLowerCase();
            const wantedCodes =
                driver.includes('outlook') || driver.includes('teams')
                    ? ['microsoft365', 'microsoft-teams', 'teams']
                    : driver.includes('gmail') || driver.includes('google')
                      ? ['google', 'google-workspace', 'gmail']
                      : driver.includes('slack')
                        ? ['slack']
                        : [];
            if (wantedCodes.length > 0) {
                matchedType =
                    this.accountTypes.find((t) => wantedCodes.includes(t.Code.trim().toLowerCase())) ?? null;
            }
        }

        if (!matchedType) {
            return;
        }

        if (!matchedAccount) {
            const emailLower = (target.EmailOrHandle ?? '').trim().toLowerCase();
            if (emailLower) {
                const typeAccounts = this.connectedAccounts.filter((c) => UUIDsEqual(c.TypeID, matchedType!.TypeId));
                const exactMatches = typeAccounts.filter(
                    (c) => (c.ExternalEmail ?? '').trim().toLowerCase() === emailLower,
                );
                // Only auto-bind to an existing account on an unambiguous exact email match (Opus H2)
                if (exactMatches.length === 1) {
                    matchedAccount = exactMatches[0]!;
                }
            }
        }

        this.selectedType = matchedType;
        this.existingAccount = matchedAccount;
        this.initialLabel = matchedAccount?.Label ?? '';
        this.step = 'configure';
        this.resetStep2FormState();

        if (target.RequiredScopes && target.RequiredScopes.length > 0 && matchedType.AvailableScopes.length > 0) {
            const nextScopes = new Set(this.SelectedOAuthScopes);
            for (const reqScope of target.RequiredScopes) {
                const reqNorm = reqScope.trim().toLowerCase();
                if (!reqNorm) continue;
                const matchedOption = matchedType.AvailableScopes.find(
                    (s) => s.scope.trim().toLowerCase() === reqNorm,
                );
                // Only pre-select scopes known to the provider catalog (Opus L2)
                if (matchedOption) {
                    nextScopes.add(matchedOption.scope);
                }
            }
            this.SelectedOAuthScopes = nextScopes;
        }
        this.cdr.markForCheck();
    }

    private rebuildPostConnectState(): void {
        const account = this.newlyConnectedAccount;
        if (!account) {
            this.selectedInboxChannelIds.Clear();
            this.selectedApplicationIds.Clear();
            this.selectedAgentIds.Clear();
            this.applicationItemsCache = [];
            this.hydratedPostConnectAccountId = null;
            this.hasUserEditedPostConnectDraft = false;
            return;
        }

        const preserveDraft =
            this.hasUserEditedPostConnectDraft &&
            this.hydratedPostConnectAccountId !== null &&
            UUIDsEqual(this.hydratedPostConnectAccountId, account.ID);

        if (!preserveDraft) {
            this.selectedInboxChannelIds.Clear();
            this.selectedApplicationIds.Clear();
            this.selectedAgentIds.Clear();
        }
        this.applicationItemsCache = [];

        const resolvedType =
            this.selectedType ??
            this.accountTypes.find((t) => UUIDsEqual(t.TypeId, account.TypeID)) ??
            null;
        const acctBindings = this.accountBindings.filter(
            (b) => UUIDsEqual(b.UserConnectedAccountID, account.ID) && Boolean(b.IsEnabled)
        );
        const appEntityIds = new UUIDSet(this.applicationTargets.map((a) => a.EntityID).filter(Boolean));
        const agentEntityIds = new UUIDSet(this.agentTargets.map((a) => a.EntityID).filter(Boolean));
        const boundAppIds: string[] = [];

        for (const binding of acctBindings) {
            const isApp =
                appEntityIds.Has(binding.TargetEntityID) ||
                binding.TargetEntity?.trim().toLowerCase() === 'mj: applications';
            const isAgent =
                agentEntityIds.Has(binding.TargetEntityID) ||
                binding.TargetEntity?.trim().toLowerCase() === 'mj: ai agents';
            if (isApp) {
                boundAppIds.push(binding.TargetRecordID);
                if (!preserveDraft) {
                    this.selectedApplicationIds.Add(binding.TargetRecordID);
                }
            } else if (isAgent && !preserveDraft) {
                this.selectedAgentIds.Add(binding.TargetRecordID);
            }
        }

        const apps = BuildPostConnectApplicationItems({
            AccountId: account.ID,
            AccountTypeId: resolvedType?.TypeId ?? account.TypeID,
            AccountTypeCode: resolvedType?.Code ?? account.Type ?? '',
            AccountTypeName: resolvedType?.Name ?? account.Type ?? 'Account',
            ChannelTypes: this.inboxChannelTypes,
            ExistingInboxAccounts: this.inboxAccounts,
            ApplicationTargets: this.applicationTargets.map((app) => ({
                EntityID: app.EntityID,
                RecordID: app.RecordID,
                Name: app.Name,
                Subtitle: app.Subtitle,
                IconClass: app.IconClass,
            })),
            BoundApplicationIds: boundAppIds,
            DefaultEnableInboxChannels: this.defaultEnableInboxChannels,
        });

        this.applicationItemsCache = apps;
        this.hydratedPostConnectAccountId = account.ID;
        if (!preserveDraft) {
            for (const app of apps) {
                for (const ch of app.InboxChannels) {
                    if (ch.InitiallyEnabled) {
                        this.selectedInboxChannelIds.Add(ch.ChannelTypeId);
                    }
                }
            }
        }
    }
}

function findMatchedConnectedAccount(
    accounts: readonly MJUserConnectedAccountEntity[],
    typeId: string,
    connectedAccountId: string | null
): MJUserConnectedAccountEntity | null {
    if (connectedAccountId) {
        const exact = accounts.find((a) => UUIDsEqual(a.ID, connectedAccountId));
        if (exact) return exact;
    }
    const candidates = accounts.filter(
        (a) => UUIDsEqual(a.TypeID, typeId) && a.Status === 'Connected'
    );
    candidates.sort((a, b) => {
        const aTime = a.ConnectedAt instanceof Date ? a.ConnectedAt.getTime() : 0;
        const bTime = b.ConnectedAt instanceof Date ? b.ConnectedAt.getTime() : 0;
        return bTime - aTime;
    });
    return candidates[0] ?? null;
}

function filterConnectDialogTypes(
    types: readonly ConnectDialogAccountTypeItem[],
    accounts: readonly MJUserConnectedAccountEntity[],
    searchText: string,
    preferredCategories: readonly string[]
): ConnectDialogCatalogView {
    const accountsByType = GroupByUUID(accounts, (a) => a.TypeID);
    const query = searchText.trim().toLowerCase();
    const preferredSet = new Set(preferredCategories.map((c) => c.trim().toLowerCase()).filter(Boolean));
    let hiddenCount = 0;
    const options: ConnectDialogTypeOption[] = [];

    for (const type of types) {
        if (type.Status !== 'Active') continue;
        if (!type.EnabledForOrg || !type.Available) {
            hiddenCount++;
            continue;
        }
        if (query) {
            const haystack = [type.Name, type.Code, type.Category, type.AuthFlow, type.Description ?? '']
                .join(' ')
                .toLowerCase();
            if (!haystack.includes(query)) continue;
        }
        const typeAccounts = accountsByType.Get(type.TypeId) ?? [];
        const existingActive = typeAccounts.find((a) => a.Status === 'Connected') ?? null;
        const existingInactive = typeAccounts.find((a) => a.Status !== 'Connected') ?? null;
        options.push({
            Type: type,
            ExistingActiveAccount: existingActive,
            ExistingInactiveAccount: existingInactive,
            AlreadyConnectedSingleAccount: !type.AllowMultiplePerUser && Boolean(existingActive),
        });
    }

    options.sort((a, b) => {
        if (a.AlreadyConnectedSingleAccount !== b.AlreadyConnectedSingleAccount) {
            return a.AlreadyConnectedSingleAccount ? 1 : -1;
        }
        if (preferredSet.size > 0) {
            const aPref = preferredSet.has(a.Type.Category.toLowerCase()) ? 0 : 1;
            const bPref = preferredSet.has(b.Type.Category.toLowerCase()) ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
        }
        return a.Type.Name.localeCompare(b.Type.Name);
    });

    return { Options: options, HiddenTypesCount: hiddenCount };
}

function parseScopeTokens(raw: string | readonly string[] | null | undefined): string[] {
    if (!raw) return [];
    const parts = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of parts) {
        const trimmed = typeof part === 'string' ? part.trim() : '';
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            out.push(trimmed);
        }
    }
    return out;
}

function extractGrantedScopeSet(
    existingAccount: Pick<MJUserConnectedAccountEntity, 'GrantedScopes'> | null | undefined
): Set<string> {
    return new Set(parseScopeTokens(existingAccount?.GrantedScopes).map((s) => s.toLowerCase()));
}

function buildInitialOAuthScopes(
    type: Pick<ConnectDialogAccountTypeItem, 'DefaultScopes' | 'AvailableScopes'>,
    existingAccount?: Pick<MJUserConnectedAccountEntity, 'GrantedScopes'> | null
): string[] {
    if (type.AvailableScopes.length === 0) return [];
    const availableByLower = new Map<string, string>();
    for (const opt of type.AvailableScopes) {
        const clean = opt.scope.trim();
        if (clean && !availableByLower.has(clean.toLowerCase())) {
            availableByLower.set(clean.toLowerCase(), clean);
        }
    }
    const defaultTokens = parseScopeTokens(type.DefaultScopes);
    const grantedTokens = parseScopeTokens(existingAccount?.GrantedScopes);
    const matchedGranted = grantedTokens
        .map((s) => availableByLower.get(s.toLowerCase()))
        .filter((s): s is string => Boolean(s));

    if (existingAccount && matchedGranted.length > 0) {
        const selected = new Set<string>(matchedGranted);
        for (const def of defaultTokens) {
            const lower = def.toLowerCase();
            const canonical = availableByLower.get(lower);
            if (canonical && REQUIRED_IDENTITY_DEFAULT_SCOPES.has(lower)) {
                selected.add(canonical);
            }
        }
        return Array.from(selected);
    }

    const matchedDefaults = defaultTokens
        .map((s) => availableByLower.get(s.toLowerCase()))
        .filter((s): s is string => Boolean(s));
    return matchedDefaults.length > 0 ? matchedDefaults : Array.from(availableByLower.values());
}

function buildSubmittedOAuthScopes(
    type: Pick<ConnectDialogAccountTypeItem, 'DefaultScopes' | 'AvailableScopes'>,
    selectedAvailableScopes: readonly string[]
): string[] {
    if (type.AvailableScopes.length === 0) return [];
    const availableLower = new Set(type.AvailableScopes.map((opt) => opt.scope.trim().toLowerCase()));
    const baseScopes = parseScopeTokens(type.DefaultScopes).filter(
        (s) => !availableLower.has(s.toLowerCase())
    );
    return parseScopeTokens([...baseScopes, ...selectedAvailableScopes]);
}

function buildInitialSecretValues(
    type: ConnectDialogAccountTypeItem,
    existingAccount?: MJUserConnectedAccountEntity | null
): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of type.FieldSchema?.fields ?? []) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(field.name)) continue;
        if (field.type === 'password') {
            values[field.name] = '';
        } else if (field.isExternalEmail && existingAccount?.ExternalEmail) {
            values[field.name] = existingAccount.ExternalEmail;
        } else if (field.isDisplayName && existingAccount?.DisplayName) {
            values[field.name] = existingAccount.DisplayName;
        } else if (field.isExternalAccountId && existingAccount?.ExternalAccountID) {
            values[field.name] = existingAccount.ExternalAccountID;
        } else {
            values[field.name] = '';
        }
    }
    return values;
}

function validateSecretFields(
    schema: ConnectedAccountFieldSchema | null,
    values: Readonly<Record<string, string>>
): string | null {
    if (!schema || !Array.isArray(schema.fields) || schema.fields.length === 0) {
        return 'This account type does not have a configured credential form schema.';
    }
    for (const field of schema.fields) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(field.name)) {
            return 'Invalid credential schema field configuration.';
        }
        const raw = Object.hasOwn(values, field.name) ? values[field.name] : '';
        const val = (typeof raw === 'string' ? raw : '').trim();
        if (field.required && !val) {
            return `${field.label || field.name} is required.`;
        }
        if (val && field.type === 'url') {
            try {
                const parsed = new URL(val);
                if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
                    return `${field.label || field.name} must be a valid HTTPS URL.`;
                }
            } catch {
                return `${field.label || field.name} must be a valid HTTPS URL.`;
            }
        }
    }
    return null;
}
