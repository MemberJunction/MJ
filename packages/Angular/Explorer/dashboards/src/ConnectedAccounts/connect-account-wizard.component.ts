import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BuildInitialSecretFieldValues,
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountTypeCatalogItem,
    IsOAuthAuthFlow,
    IsSecretAuthFlow,
    ValidateSecretFormInputs,
} from './connected-accounts-helpers';
import {
    type ConnectWizardCatalogResult,
    type ConnectWizardTypeOption,
    FilterConnectWizardTypes,
} from './connected-accounts-view-models';

/** Active step in the `+ Connect Account` guided modal wizard. */
export type ConnectWizardStep = 'select-type' | 'configure' | 'bind-agents';

/** Event emitted when Step 2 submits an OAuth2 / OAuth2 PKCE connection request. */
export interface ConnectWizardOAuthSubmitEvent {
    Type: ConnectedAccountTypeCatalogItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
}

/** Event emitted when Step 2 submits a dynamic `FieldSchemaJSON` API key / PAT form. */
export interface ConnectWizardSecretSubmitEvent {
    Type: ConnectedAccountTypeCatalogItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
    Fields: Record<string, string>;
}

/**
 * 3-step guided `<mj-dialog>` wizard for connecting a personal external account:
 * 1. Choose an organization-enabled & configured connector type.
 * 2. Enter optional Account Label + launch OAuth consent popup OR submit API Key / PAT credentials.
 * 3. Immediately toggle access bindings for personal/shared AI agents right after connecting.
 */
@Component({
    standalone: false,
    selector: 'mj-connect-account-wizard',
    templateUrl: './connect-account-wizard.component.html',
    styleUrls: ['./connected-accounts.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectAccountWizardComponent {
    private visible = false;
    private step: ConnectWizardStep = 'select-type';
    private selectedType: ConnectedAccountTypeCatalogItem | null = null;
    private existingAccount: MJUserConnectedAccountEntity | null = null;
    private initialLabel = '';
    private accountBindings: readonly MJUserConnectedAccountBindingEntity[] = [];
    private newlyConnectedAccount: MJUserConnectedAccountEntity | null = null;
    private busyBindingRecordIds: ReadonlySet<string> = new Set<string>();
    private enabledBindingsByRecordId = new UUIDMap<MJUserConnectedAccountBindingEntity>();
    private optimisticAgentToggles = new UUIDMap<boolean>();

    @Input()
    public get Visible(): boolean {
        return this.visible;
    }
    public set Visible(value: boolean) {
        if (this.visible === value) {
            return;
        }
        this.visible = value;
        if (value && this.step === 'select-type') {
            this.TypeSearchText = '';
            this.ValidationError = null;
        }
    }

    @Input()
    public get Step(): ConnectWizardStep {
        return this.step;
    }
    public set Step(value: ConnectWizardStep) {
        this.step = value;
        this.ValidationError = null;
    }

    @Input() public CanChangeType = true;
    @Input() public AccountTypes: readonly ConnectedAccountTypeCatalogItem[] = [];
    @Input() public ConnectedAccounts: readonly MJUserConnectedAccountEntity[] = [];
    @Input() public AgentTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    @Input() public CanManageOrgConnectors = false;
    @Input() public IsBusy = false;
    @Input() public ErrorMessage: string | null = null;

    @Input()
    public get BusyBindingRecordIds(): ReadonlySet<string> {
        return this.busyBindingRecordIds;
    }
    public set BusyBindingRecordIds(value: ReadonlySet<string>) {
        this.busyBindingRecordIds = value;
        if (this.optimisticAgentToggles.Size > 0) {
            const activeIds = new Set(Array.from(value, (id) => NormalizeUUID(id)));
            for (const [normId] of this.optimisticAgentToggles) {
                if (!activeIds.has(normId)) {
                    this.optimisticAgentToggles.Delete(normId);
                }
            }
        }
    }

    @Input()
    public get AccountBindings(): readonly MJUserConnectedAccountBindingEntity[] {
        return this.accountBindings;
    }
    public set AccountBindings(value: readonly MJUserConnectedAccountBindingEntity[]) {
        this.accountBindings = value;
        this.optimisticAgentToggles.Clear();
        this.rebuildBindingIndex();
    }

    @Input()
    public get SelectedType(): ConnectedAccountTypeCatalogItem | null {
        return this.selectedType;
    }
    public set SelectedType(value: ConnectedAccountTypeCatalogItem | null) {
        this.selectedType = value;
        this.resetStep2FormState();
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
        this.newlyConnectedAccount = value;
        this.rebuildBindingIndex();
    }

    @Output() public Closed = new EventEmitter<void>();
    @Output() public SelectType = new EventEmitter<ConnectWizardTypeOption>();
    @Output() public BackToSelectType = new EventEmitter<void>();
    @Output() public SubmitOAuth = new EventEmitter<ConnectWizardOAuthSubmitEvent>();
    @Output() public SubmitSecret = new EventEmitter<ConnectWizardSecretSubmitEvent>();
    @Output() public ToggleQuickBindAgent = new EventEmitter<{
        Account: MJUserConnectedAccountEntity;
        Target: ConnectedAccountBindingTargetOption;
    }>();
    @Output() public OpenFullBindings = new EventEmitter<{
        Type: ConnectedAccountTypeCatalogItem;
        Account: MJUserConnectedAccountEntity;
    }>();
    @Output() public GoToAdminConnectors = new EventEmitter<void>();

    public TypeSearchText = '';
    public LabelInput = '';
    public SecretFieldValues: Record<string, string> = {};
    public ValidationError: string | null = null;

    public get DialogTitle(): string {
        switch (this.Step) {
            case 'select-type':
                return 'Connect Account';
            case 'configure':
                return this.SelectedType
                    ? `${this.ExistingAccount ? 'Reconnect' : 'Connect'} ${this.SelectedType.Name}`
                    : 'Connect Account';
            case 'bind-agents':
                return `${this.SelectedType?.Name || 'Account'} Connected`;
        }
    }

    public get WizardCatalog(): ConnectWizardCatalogResult {
        return FilterConnectWizardTypes(this.AccountTypes, this.ConnectedAccounts, this.TypeSearchText);
    }

    public get IsOAuthFlowSelected(): boolean {
        return Boolean(this.SelectedType && IsOAuthAuthFlow(this.SelectedType.AuthFlow));
    }

    public get IsSecretFlowSelected(): boolean {
        return Boolean(this.SelectedType && IsSecretAuthFlow(this.SelectedType.AuthFlow));
    }

    public get DisplayErrorMessage(): string | null {
        return this.ValidationError || this.ErrorMessage;
    }

    public get GrantedQuickBindCount(): number {
        let count = 0;
        for (const target of this.AgentTargets) {
            if (this.IsAgentBound(target)) {
                count++;
            }
        }
        return count;
    }

    public HandleClose(): void {
        this.ValidationError = null;
        this.Closed.emit();
    }

    public OnTypeClicked(option: ConnectWizardTypeOption): void {
        this.ValidationError = null;
        this.SelectType.emit(option);
    }

    public ClearTypeSearch(): void {
        this.TypeSearchText = '';
    }

    public OnBackClick(): void {
        if (this.IsBusy) {
            return;
        }
        this.ValidationError = null;
        this.BackToSelectType.emit();
    }

    public OnContinueOAuth(): void {
        if (!this.SelectedType || this.IsBusy) {
            return;
        }
        this.ValidationError = null;
        this.SubmitOAuth.emit({
            Type: this.SelectedType,
            ExistingAccount: this.ExistingAccount,
            Label: this.LabelInput.trim(),
        });
    }

    public OnSubmitSecret(): void {
        if (!this.SelectedType || this.IsBusy) {
            return;
        }
        const validationError = ValidateSecretFormInputs(this.SelectedType.FieldSchema, this.SecretFieldValues);
        if (validationError) {
            this.ValidationError = validationError;
            return;
        }
        this.ValidationError = null;
        this.SubmitSecret.emit({
            Type: this.SelectedType,
            ExistingAccount: this.ExistingAccount,
            Label: this.LabelInput.trim(),
            Fields: { ...this.SecretFieldValues },
        });
    }

    public IsAgentBound(target: ConnectedAccountBindingTargetOption): boolean {
        const optimistic = this.optimisticAgentToggles.Get(target.RecordID);
        if (optimistic !== undefined) {
            return optimistic;
        }
        const binding = this.enabledBindingsByRecordId.Get(target.RecordID);
        return Boolean(binding && binding.IsEnabled);
    }

    public OnAgentToggle(target: ConnectedAccountBindingTargetOption): void {
        if (!this.NewlyConnectedAccount || this.BusyBindingRecordIds.has(target.RecordID)) {
            return;
        }
        const currentlyBound = this.IsAgentBound(target);
        this.optimisticAgentToggles.Set(target.RecordID, !currentlyBound);
        this.ToggleQuickBindAgent.emit({
            Account: this.NewlyConnectedAccount,
            Target: target,
        });
    }

    public OnOpenFullBindingsClick(): void {
        if (!this.SelectedType || !this.NewlyConnectedAccount) {
            return;
        }
        this.OpenFullBindings.emit({
            Type: this.SelectedType,
            Account: this.NewlyConnectedAccount,
        });
    }

    public OnGoToAdminConnectorsClick(): void {
        this.GoToAdminConnectors.emit();
    }

    private resetStep2FormState(): void {
        this.ValidationError = null;
        this.optimisticAgentToggles.Clear();
        this.LabelInput = this.existingAccount?.Label ?? this.initialLabel;
        this.SecretFieldValues = this.selectedType
            ? BuildInitialSecretFieldValues(this.selectedType, this.existingAccount)
            : {};
    }

    private rebuildBindingIndex(): void {
        const next = new UUIDMap<MJUserConnectedAccountBindingEntity>();
        const acctId = this.newlyConnectedAccount?.ID;
        if (acctId) {
            for (const binding of this.accountBindings) {
                if (UUIDsEqual(binding.UserConnectedAccountID, acctId)) {
                    next.Set(binding.TargetRecordID, binding);
                }
            }
        }
        this.enabledBindingsByRecordId = next;
    }
}
