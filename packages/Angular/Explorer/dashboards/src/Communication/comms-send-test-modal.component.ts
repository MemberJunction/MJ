import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJDialogTitlebarComponent,
} from '@memberjunction/ng-ui-components';
import { UUIDsEqual } from '@memberjunction/global';
import type {
  CommsSendTestMessageInput,
  CommsSendTestMessageOutput,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
} from '@memberjunction/core-entities';
import {
  ExecuteCommsRemoteOp,
  OpenCommsEntityRecord,
  type CommsCredentialSummary,
} from './compliance/communications-admin.types';
import {
  BuildSendTestMessageInput,
  FormatSendTestResultHeadline,
  TEST_MESSAGE_CLASS_OPTIONS,
  type TestContentMode,
} from './comms-template-test.helpers';
import { CommsTestResultPreviewComponent } from './comms-test-result-preview.component';

interface SimpleTemplateRow {
  ID: string;
  Name: string;
  Category: string | null;
}

@Component({
  selector: 'mj-comms-send-test-modal',
  standalone: true,
  imports: [
    FormsModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogTitlebarComponent,
    MJDialogActionsComponent,
    CommsTestResultPreviewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './comms-send-test-modal.component.html',
  styleUrls: ['./comms-send-test-modal.component.css'],
})
export class CommsSendTestModalComponent extends BaseAngularComponent {
  public readonly MessageClassOptions = TEST_MESSAGE_CLASS_OPTIONS;

  private _open = false;

  @Input()
  public set Open(value: boolean) {
    const wasOpen = this._open;
    this._open = value;
    if (value && !wasOpen) {
      void this.onModalOpened();
    }
  }
  public get Open(): boolean {
    return this._open;
  }
  @Input() public Title = 'Send Test Email';
  @Input() public InitialProviderId: string | null = null;
  @Input() public InitialCredentialId: string | null = null;
  @Input() public InitialSenderId: string | null = null;
  @Input() public InitialTemplateId: string | null = null;
  @Input() public InitialTemplateDataJSON = '';
  @Input() public InitialSubject = '';
  @Input() public InitialBody = '';
  @Input() public InitialHTMLBody = '';

  @Output() public Closed = new EventEmitter<void>();
  @Output() public Sent = new EventEmitter<CommsSendTestMessageOutput>();

  private readonly cdr = inject(ChangeDetectorRef);
  private metadataLoaded = false;

  public IsLoadingMetadata = false;
  public BusyMode: CommsSendTestMessageInput['Mode'] | null = null;
  public ErrorMessage = '';
  public LastResult: CommsSendTestMessageOutput | null = null;

  public Senders: MJCommunicationSenderEntity[] = [];
  public Providers: MJCommunicationProviderEntity[] = [];
  public MessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];
  public Credentials: CommsCredentialSummary[] = [];
  public Templates: SimpleTemplateRow[] = [];

  public ToAddress = '';
  public FromAddress = '';
  public SelectedSenderId = '';
  public SelectedProviderId = '';
  public SelectedMessageTypeId = '';
  public SelectedCredentialId = '';
  public MessageClass: NonNullable<CommsSendTestMessageInput['MessageClass']> = 'Transactional';
  public CheckComplianceGate = false;
  public ContentMode: TestContentMode = 'custom';
  public SelectedTemplateId = '';
  public TemplateDataJSON = '';
  public Subject = 'Test Email from MemberJunction';
  public Body = 'This is a test message sent from the MemberJunction Communications workspace.';
  public HTMLBody = '';

  public get IsBusy(): boolean {
    return this.BusyMode !== null;
  }

  public get FilteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    if (!this.SelectedProviderId) return [];
    return this.MessageTypes.filter((mt) => UUIDsEqual(mt.CommunicationProviderID, this.SelectedProviderId));
  }

  public get CanExecute(): boolean {
    if (!this.ToAddress.trim() || !this.FromAddress.trim() || !this.SelectedProviderId) {
      return false;
    }
    if (this.ContentMode === 'template') {
      return this.SelectedTemplateId.trim().length > 0;
    }
    return this.Subject.trim().length > 0 || this.Body.trim().length > 0 || this.HTMLBody.trim().length > 0;
  }

  public get ResultHeadline(): string {
    return FormatSendTestResultHeadline(this.LastResult, this.ToAddress);
  }

  private async onModalOpened(): Promise<void> {
    this.ErrorMessage = '';
    this.LastResult = null;
    await this.ensureMetadataLoaded();
    this.applyInitialValues();
    this.cdr.markForCheck();
  }

  public OnClose(): void {
    this.Closed.emit();
  }

  public OnSenderChange(): void {
    const sender = this.Senders.find((s) => UUIDsEqual(s.ID, this.SelectedSenderId));
    if (!sender) return;
    if (sender.FromEmail) {
      this.FromAddress = sender.FromEmail;
    }
    if (sender.CommunicationProviderID) {
      this.SelectedProviderId = sender.CommunicationProviderID;
      this.pickDefaultMessageType();
    }
    if (sender.CredentialID) {
      this.SelectedCredentialId = sender.CredentialID;
    }
    this.cdr.markForCheck();
  }

  public OnProviderChange(): void {
    const provider = this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderId));
    this.pickDefaultMessageType();
    if (provider?.DefaultCredentialID && !this.SelectedCredentialId) {
      this.SelectedCredentialId = provider.DefaultCredentialID;
    }
    this.cdr.markForCheck();
  }

  public OpenCommunicationLog(logId: string): void {
    OpenCommsEntityRecord('MJ: Communication Logs', logId);
  }

  public async Execute(mode: CommsSendTestMessageInput['Mode']): Promise<void> {
    if (!this.CanExecute || this.IsBusy) return;
    this.BusyMode = mode;
    this.ErrorMessage = '';
    this.LastResult = null;
    this.cdr.markForCheck();

    try {
      const input = BuildSendTestMessageInput({
        Mode: mode,
        ToAddress: this.ToAddress,
        FromAddress: this.FromAddress,
        MessageClass: this.MessageClass,
        CheckComplianceGate: this.CheckComplianceGate,
        SenderID: this.SelectedSenderId,
        ProviderID: this.SelectedProviderId,
        ProviderMessageTypeID: this.SelectedMessageTypeId,
        CredentialID: this.SelectedCredentialId,
        ContentMode: this.ContentMode,
        TemplateID: this.SelectedTemplateId,
        TemplateDataJSON: this.TemplateDataJSON,
        Subject: this.Subject,
        Body: this.Body,
        HTMLBody: this.HTMLBody,
      });

      const output = await ExecuteCommsRemoteOp<CommsSendTestMessageInput, CommsSendTestMessageOutput>(
        this.ProviderToUse,
        'Communications.SendTestMessage',
        input,
      );
      this.LastResult = output;
      if (output.Success) {
        this.Sent.emit(output);
      }
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to execute test message operation.';
    } finally {
      this.BusyMode = null;
      this.cdr.markForCheck();
    }
  }

  private async ensureMetadataLoaded(): Promise<void> {
    if (this.metadataLoaded) return;
    this.IsLoadingMetadata = true;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [sendersRes, providersRes, typesRes, credsRes, templatesRes] = await rv.RunViews([
        {
          EntityName: 'MJ: Communication Senders',
          ExtraFilter: `Status='Active'`,
          OrderBy: 'IsDefault DESC, Name ASC',
          ResultType: 'entity_object',
        },
        {
          EntityName: 'MJ: Communication Providers',
          ExtraFilter: `Status='Active' AND SupportsSending=1`,
          OrderBy: 'Name ASC',
          ResultType: 'entity_object',
        },
        {
          EntityName: 'MJ: Communication Provider Message Types',
          ExtraFilter: `Status='Active'`,
          OrderBy: 'Name ASC',
          ResultType: 'entity_object',
        },
        {
          EntityName: 'MJ: Credentials',
          Fields: ['ID', 'Name', 'IsActive', 'CredentialType'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Templates',
          ExtraFilter: `IsActive=1`,
          Fields: ['ID', 'Name', 'Category'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        },
      ]);

      this.Senders = sendersRes.Success ? (sendersRes.Results as MJCommunicationSenderEntity[]) : [];
      this.Providers = providersRes.Success ? (providersRes.Results as MJCommunicationProviderEntity[]) : [];
      this.MessageTypes = typesRes.Success ? (typesRes.Results as MJCommunicationProviderMessageTypeEntity[]) : [];
      this.Credentials = credsRes.Success ? (credsRes.Results as CommsCredentialSummary[]) : [];
      this.Templates = templatesRes.Success ? (templatesRes.Results as SimpleTemplateRow[]) : [];
      this.metadataLoaded = true;
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load test email options.';
    } finally {
      this.IsLoadingMetadata = false;
      this.cdr.markForCheck();
    }
  }

  private applyInitialValues(): void {
    const userEmail = this.ProviderToUse?.CurrentUser?.Email?.trim() ?? '';
    if (!this.ToAddress.trim() && userEmail) {
      this.ToAddress = userEmail;
    }

    if (this.InitialSenderId) {
      this.SelectedSenderId = this.InitialSenderId;
      this.OnSenderChange();
    } else if (!this.InitialProviderId && this.Senders.length > 0 && !this.SelectedSenderId) {
      const def = this.Senders.find((s) => s.IsDefault) ?? this.Senders[0];
      this.SelectedSenderId = def.ID;
      this.OnSenderChange();
    }

    if (this.InitialProviderId) {
      this.SelectedProviderId = this.InitialProviderId;
      this.pickDefaultMessageType();
    } else if (!this.SelectedProviderId && this.Providers.length > 0) {
      this.SelectedProviderId = this.Providers[0].ID;
      this.pickDefaultMessageType();
    }

    if (this.InitialCredentialId) {
      this.SelectedCredentialId = this.InitialCredentialId;
    } else if (!this.SelectedCredentialId && this.SelectedProviderId) {
      const prov = this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderId));
      if (prov?.DefaultCredentialID) {
        this.SelectedCredentialId = prov.DefaultCredentialID;
      }
    }

    if (!this.FromAddress.trim() && userEmail) {
      this.FromAddress = userEmail;
    }

    if (this.InitialTemplateId) {
      this.ContentMode = 'template';
      this.SelectedTemplateId = this.InitialTemplateId;
      this.TemplateDataJSON = this.InitialTemplateDataJSON || '{\n  "FirstName": "Alex"\n}';
      this.Subject = this.InitialSubject || '';
    } else {
      this.ContentMode = 'custom';
      this.Subject = this.InitialSubject || 'Test Email from MemberJunction';
      this.Body = this.InitialBody || 'This is a test message sent from the MemberJunction Communications workspace.';
      this.HTMLBody = this.InitialHTMLBody || '';
    }
  }

  private pickDefaultMessageType(): void {
    const types = this.FilteredMessageTypes;
    if (types.length === 0) {
      this.SelectedMessageTypeId = '';
      return;
    }
    const emailType = types.find((mt) => mt.Name.trim().toLowerCase() === 'email') ?? types[0];
    this.SelectedMessageTypeId = emailType.ID;
  }
}
