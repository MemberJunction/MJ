import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, ViewChild } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    InboxAccountLite,
    InboxChannelTypeLite,
} from '@memberjunction/connected-accounts-core';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import {
    MJConnectAccountDialogComponent,
    type ConnectDialogOAuthSubmitEvent,
    type ConnectDialogPostConnectSaveEvent,
    type ConnectDialogSecretSubmitEvent,
    type ConnectDialogTargetOption,
    type ConnectDialogTypeOption,
} from '@memberjunction/ng-connected-accounts';
import type {
    ConnectedAccountBindingTargetOption,
    ConnectedAccountTypeCatalogItem,
} from './connected-accounts-helpers';
import type { ConnectWizardTypeOption } from './connected-accounts-view-models';

/** Active step in the `+ Connect Account` guided modal wizard. */
export type ConnectWizardStep = 'select-type' | 'configure' | 'bind-agents';

/** Event emitted when Step 2 submits an OAuth2 / OAuth2 PKCE connection request. */
export interface ConnectWizardOAuthSubmitEvent {
    Type: ConnectedAccountTypeCatalogItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
    Scopes: string[];
}

/** Event emitted when Step 2 submits a dynamic `FieldSchemaJSON` API key / PAT form. */
export interface ConnectWizardSecretSubmitEvent {
    Type: ConnectedAccountTypeCatalogItem;
    ExistingAccount: MJUserConnectedAccountEntity | null;
    Label: string;
    Fields: Record<string, string>;
}

/**
 * Thin Explorer host wrapper around the shared L2 `<mj-connect-account-dialog>` from
 * `@memberjunction/ng-connected-accounts` so **My Connected Accounts** and **Unified Inbox**
 * share 100% of the 3-step Connect Account wizard UI, OAuth scope picker, and Step 3
 * Applications (Unified Inbox channels) + AI Agents binding surface with ZERO duplicated logic.
 */
@Component({
    standalone: false,
    selector: 'mj-connect-account-wizard',
    templateUrl: './connect-account-wizard.component.html',
    styleUrls: ['./connected-accounts.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectAccountWizardComponent {
    @ViewChild(MJConnectAccountDialogComponent)
    private dialogRef?: MJConnectAccountDialogComponent;

    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public Visible = false;
    @Input() public Step: ConnectWizardStep = 'select-type';
    @Input() public CanChangeType = true;
    @Input() public AccountTypes: readonly ConnectedAccountTypeCatalogItem[] = [];
    @Input() public ConnectedAccounts: readonly MJUserConnectedAccountEntity[] = [];
    @Input() public AccountBindings: readonly MJUserConnectedAccountBindingEntity[] = [];
    @Input() public AgentTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    @Input() public ApplicationTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    @Input() public InboxChannelTypes: readonly InboxChannelTypeLite[] = [];
    @Input() public InboxAccounts: readonly InboxAccountLite[] = [];
    @Input() public DefaultEnableInboxChannels = false;
    @Input() public SelectedType: ConnectedAccountTypeCatalogItem | null = null;
    @Input() public ExistingAccount: MJUserConnectedAccountEntity | null = null;
    @Input() public InitialLabel = '';
    @Input() public NewlyConnectedAccount: MJUserConnectedAccountEntity | null = null;
    @Input() public CanManageOrgConnectors = false;
    @Input() public IsBusy = false;
    @Input() public ErrorMessage: string | null = null;
    @Input() public BusyBindingRecordIds: ReadonlySet<string> = new Set<string>();

    @Output() public Closed = new EventEmitter<void>();
    @Output() public SelectType = new EventEmitter<ConnectWizardTypeOption>();
    @Output() public BackToSelectType = new EventEmitter<void>();
    @Output() public SubmitOAuth = new EventEmitter<ConnectWizardOAuthSubmitEvent>();
    @Output() public SubmitSecret = new EventEmitter<ConnectWizardSecretSubmitEvent>();
    @Output() public SavePostConnectBindings = new EventEmitter<ConnectDialogPostConnectSaveEvent>();
    @Output() public ToggleQuickBindAgent = new EventEmitter<{
        Account: MJUserConnectedAccountEntity;
        Target: ConnectedAccountBindingTargetOption;
    }>();
    @Output() public OpenFullBindings = new EventEmitter<{
        Type: ConnectedAccountTypeCatalogItem;
        Account: MJUserConnectedAccountEntity;
    }>();
    @Output() public GoToAdminConnectors = new EventEmitter<void>();

    public get LabelInput(): string {
        return this.dialogRef?.LabelInput ?? this.InitialLabel;
    }
    public set LabelInput(value: string) {
        if (this.dialogRef) {
            this.dialogRef.LabelInput = value;
        }
    }

    public get SecretFieldValues(): Record<string, string> {
        return this.dialogRef?.SecretFieldValues ?? {};
    }

    public OnAgentToggle(target: ConnectedAccountBindingTargetOption): void {
        this.dialogRef?.OnAgentToggle(target);
    }

    public OnDialogSelectType(option: ConnectDialogTypeOption): void {
        const matchedType =
            this.AccountTypes.find((t) => t.TypeId === option.Type.TypeId) ??
            (option.Type as ConnectedAccountTypeCatalogItem);
        this.SelectType.emit({
            Type: matchedType,
            ExistingActiveAccount: option.ExistingActiveAccount,
            ExistingInactiveAccount: option.ExistingInactiveAccount,
            AlreadyConnectedSingleAccount: option.AlreadyConnectedSingleAccount,
        });
    }

    public OnDialogSubmitOAuth(event: ConnectDialogOAuthSubmitEvent): void {
        const matchedType =
            this.SelectedType ??
            this.AccountTypes.find((t) => t.TypeId === event.Type.TypeId) ??
            (event.Type as ConnectedAccountTypeCatalogItem);
        this.SubmitOAuth.emit({
            Type: matchedType,
            ExistingAccount: event.ExistingAccount,
            Label: event.Label,
            Scopes: event.Scopes,
        });
    }

    public OnDialogSubmitSecret(event: ConnectDialogSecretSubmitEvent): void {
        const matchedType =
            this.SelectedType ??
            this.AccountTypes.find((t) => t.TypeId === event.Type.TypeId) ??
            (event.Type as ConnectedAccountTypeCatalogItem);
        this.SubmitSecret.emit({
            Type: matchedType,
            ExistingAccount: event.ExistingAccount,
            Label: event.Label,
            Fields: event.Fields,
        });
    }

    public OnDialogToggleQuickBindAgent(event: {
        Account: MJUserConnectedAccountEntity;
        Target: ConnectDialogTargetOption;
    }): void {
        const matchedTarget =
            this.AgentTargets.find((t) => t.RecordID === event.Target.RecordID) ??
            (event.Target as ConnectedAccountBindingTargetOption);
        this.ToggleQuickBindAgent.emit({
            Account: event.Account,
            Target: matchedTarget,
        });
    }

    public OnDialogOpenFullBindings(event: {
        Type: { TypeId: string };
        Account: MJUserConnectedAccountEntity;
    }): void {
        const matchedType =
            this.SelectedType ?? this.AccountTypes.find((t) => t.TypeId === event.Type.TypeId);
        if (!matchedType) return;
        this.OpenFullBindings.emit({
            Type: matchedType,
            Account: event.Account,
        });
    }
}
