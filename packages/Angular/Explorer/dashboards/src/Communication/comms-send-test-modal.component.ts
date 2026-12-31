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
import { CompositeKey, RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJDialogTitlebarComponent,
  MJViewToggleComponent,
  type ViewToggleOption,
} from '@memberjunction/ng-ui-components';
import { IndexByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
  CommsSendTestMessageInput,
  CommsSendTestMessageOutput,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
  MJCredentialEntity,
  MJTemplateEntity,
} from '@memberjunction/core-entities';
import { OpenCommsEntityRecord } from './compliance/communications-admin.types';
import {
  type ComposeEngines,
  ExecuteSendTestMessage,
  FindEmailOrFirst,
  LoadComposeEngines,
  SortByName,
} from './comms-compose-helpers';
import {
  BuildSendTestMessageInput,
  FormatSendTestResultHeadline,
  TEST_MESSAGE_CLASS_OPTIONS,
  type TestContentMode,
} from './comms-template-test.helpers';
import { CommsTestResultPreviewComponent } from './comms-test-result-preview.component';

type SenderRow = Pick<
  MJCommunicationSenderEntity,
  'ID' | 'Name' | 'FromEmail' | 'CommunicationProviderID' | 'CredentialID' | 'IsDefault'
>;

type CredentialRow = Pick<MJCredentialEntity, 'ID' | 'Name' | 'IsActive'>;

interface PreviewEntityOption {
  EntityID: string;
  EntityName: string;
}

interface PreviewRecordOption {
  RecordID: string;
  Label: string;
}

/** Maximum candidate records returned by the optional Preview-as-Person lookup in the test modal. */
const PREVIEW_PERSON_SEARCH_LIMIT = 10; // compact dropdown list; callers narrow by typing a search query

@Component({
  selector: 'mj-comms-send-test-modal',
  standalone: true,
  imports: [
    FormsModule,
    SharedGenericModule,
    MJAlertComponent,
    MJViewToggleComponent,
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
  public readonly ContentModeOptions: ViewToggleOption[] = [
    { key: 'custom', icon: 'fa-solid fa-pen', label: 'Custom Message' },
    { key: 'template', icon: 'fa-solid fa-file-lines', label: 'MJ Template' },
  ];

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

  public Senders: SenderRow[] = [];
  public Providers: MJCommunicationProviderEntity[] = [];
  public MessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];
  /** Every credential the user can read. The dropdown shows {@link RelevantCredentials} only. */
  public Credentials: CredentialRow[] = [];
  public Templates: MJTemplateEntity[] = [];

  public ToAddress = '';
  public FromAddress = '';
  public SelectedSenderId = '';
  public SelectedProviderId = '';
  public SelectedMessageTypeId = '';
  public SelectedCredentialId = '';
  public MessageClass: NonNullable<CommsSendTestMessageInput['MessageClass']> = 'Transactional';
  /**
   * Whether the test send checks the compliance gate. Until the user sets the checkbox, it is on
   * for Marketing content, which is what the gate exists for (an unsubscribed or complained
   * address), and off for the other classes, so a delivery test is not blocked.
   */
  public get CheckComplianceGate(): boolean {
    return this.complianceGateChoice ?? this.MessageClass === 'Marketing';
  }
  public set CheckComplianceGate(value: boolean) {
    this.complianceGateChoice = value;
  }
  /** The user's own checkbox setting; null until they set it. */
  private complianceGateChoice: boolean | null = null;
  public ContentMode: TestContentMode = 'custom';
  public SelectedTemplateId = '';
  public TemplateDataJSON = '';
  public Subject = 'Test Email from MemberJunction';
  public Body = 'This is a test message sent from the MemberJunction Communications workspace.';
  public HTMLBody = '';

  /** Active principal entities that can be chosen for optional "Preview as Person" merge hydration. */
  public PreviewEntityOptions: PreviewEntityOption[] = [];
  public SelectedPreviewEntityId = '';
  public PreviewSearchText = '';
  public IsSearchingPreviewRecords = false;
  public PreviewRecordMatches: PreviewRecordOption[] = [];
  public SelectedPreviewRecordId = '';
  public SelectedPreviewRecordLabel = '';
  private previewSearchSequence = 0;

  public get IsBusy(): boolean {
    return this.BusyMode !== null;
  }

  public get FilteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    if (!this.SelectedProviderId) return [];
    return this.MessageTypes.filter((mt) => UUIDsEqual(mt.CommunicationProviderID, this.SelectedProviderId));
  }

  /**
   * The credentials the server accepts for the selected provider and sender, by the same rule as
   * `Communications.SendTestMessage`: only the sender's own credential and the provider's default
   * credential. A matching credential type is not enough (unrelated vendors share the generic
   * "API Key" type), so when neither has a credential bound the list is empty.
   */
  public get RelevantCredentials(): CredentialRow[] {
    const boundIds = this.boundCredentialIds();
    return this.Credentials.filter((c) => boundIds.Has(c.ID));
  }

  /** True when a credential can be chosen: the provider or the sender has one bound. */
  public get CanChooseCredential(): boolean {
    return this.boundCredentialIds().Size > 0;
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
    if (!sender) {
      this.dropIrrelevantCredential();
      this.cdr.markForCheck();
      return;
    }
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
    this.dropIrrelevantCredential();
    this.cdr.markForCheck();
  }

  public OnProviderChange(): void {
    const provider = this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderId));
    this.pickDefaultMessageType();
    this.dropIrrelevantCredential();
    if (provider?.DefaultCredentialID && !this.SelectedCredentialId) {
      this.SelectedCredentialId = provider.DefaultCredentialID;
    }
    this.cdr.markForCheck();
  }

  public OnContentModeChange(key: string): void {
    this.ContentMode = key === 'template' ? 'template' : 'custom';
    this.cdr.markForCheck();
  }

  public OnPreviewEntityChange(): void {
    this.SelectedPreviewRecordId = '';
    this.SelectedPreviewRecordLabel = '';
    this.PreviewRecordMatches = [];
    this.PreviewSearchText = '';
    this.previewSearchSequence++;
    this.cdr.markForCheck();
  }

  public ClearPreviewPerson(): void {
    this.SelectedPreviewRecordId = '';
    this.SelectedPreviewRecordLabel = '';
    this.cdr.markForCheck();
  }

  public SelectPreviewRecord(option: PreviewRecordOption): void {
    this.SelectedPreviewRecordId = option.RecordID;
    this.SelectedPreviewRecordLabel = option.Label;
    this.PreviewRecordMatches = [];
    this.cdr.markForCheck();
  }

  public async SearchPreviewRecords(): Promise<void> {
    const entityId = this.SelectedPreviewEntityId.trim();
    if (!entityId) return;
    const entityInfo = this.ProviderToUse?.Entities?.find((e) => UUIDsEqual(e.ID, entityId));
    if (!entityInfo) return;

    const seq = ++this.previewSearchSequence;
    this.IsSearchingPreviewRecords = true;
    this.cdr.markForCheck();

    try {
      const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
      const nameField = entityInfo.ReadableNameField(this.ProviderToUse.CurrentUser)?.Name;
      const fields = Array.from(new Set([...pkNames, ...(nameField ? [nameField] : [])]));
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<Record<string, unknown>>({
        EntityName: entityInfo.Name,
        UserSearchString: this.PreviewSearchText.trim() || undefined,
        Fields: fields,
        MaxRows: PREVIEW_PERSON_SEARCH_LIMIT,
        OrderBy: nameField ? `${nameField} ASC` : undefined,
        ResultType: 'simple',
      });
      if (seq !== this.previewSearchSequence) return;
      this.PreviewRecordMatches = res.Success
        ? (res.Results ?? []).map((row) => {
            const recordId = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
            const rawLabel = nameField ? row[nameField] : undefined;
            const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : recordId;
            return { RecordID: recordId, Label: `${label} (${entityInfo.Name})` };
          })
        : [];
    } catch {
      if (seq !== this.previewSearchSequence) return;
      this.PreviewRecordMatches = [];
    } finally {
      if (seq === this.previewSearchSequence) {
        this.IsSearchingPreviewRecords = false;
        this.cdr.markForCheck();
      }
    }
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
        PreviewEntityID: this.SelectedPreviewRecordId ? this.SelectedPreviewEntityId : null,
        PreviewRecordID: this.SelectedPreviewRecordId || null,
      });

      const output = await ExecuteSendTestMessage(this.ProviderToUse, input);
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
      const [engines] = await Promise.all([LoadComposeEngines(this.ProviderToUse), this.loadSendersAndCredentials()]);
      this.assignEngineMetadata(engines);
      this.metadataLoaded = true;
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load test email options.';
    } finally {
      this.IsLoadingMetadata = false;
      this.cdr.markForCheck();
    }
  }

  /** Providers, message types and templates come from the engines' caches; nothing is queried here. */
  private assignEngineMetadata(engines: ComposeEngines): void {
    this.Providers = SortByName(engines.Comms.Providers.filter((p) => p.Status === 'Active' && p.SupportsSending));
    this.MessageTypes = SortByName(engines.Comms.ProviderMessageTypes.filter((mt) => mt.Status === 'Active'));
    this.Templates = SortByName(engines.Templates.Templates.filter((t) => t.IsActive));
    this.PreviewEntityOptions = this.buildPreviewEntityOptions(engines);
  }

  private buildPreviewEntityOptions(engines: ComposeEngines): PreviewEntityOption[] {
    const entitiesById = IndexByUUID(this.ProviderToUse?.Entities ?? []);
    const seen = new UUIDSet();
    const options: PreviewEntityOption[] = [];
    for (const principal of engines.Comms.Principals) {
      if (principal.Status !== 'Active' || !principal.EntityID || seen.Has(principal.EntityID)) {
        continue;
      }
      const entityInfo = entitiesById.Get(principal.EntityID);
      if (!entityInfo) continue;
      seen.Add(principal.EntityID);
      options.push({ EntityID: entityInfo.ID, EntityName: entityInfo.Name });
    }
    return options.sort((a, b) => a.EntityName.localeCompare(b.EntityName));
  }

  /** Senders and credentials have no engine cache, so they load as narrow read-only rows. */
  private async loadSendersAndCredentials(): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const [sendersRes, credsRes] = await rv.RunViews([
      {
        EntityName: 'MJ: Communication Senders',
        ExtraFilter: `Status='Active'`,
        OrderBy: 'IsDefault DESC, Name ASC',
        Fields: ['ID', 'Name', 'FromEmail', 'CommunicationProviderID', 'CredentialID', 'IsDefault'],
        ResultType: 'simple',
      },
      {
        EntityName: 'MJ: Credentials',
        Fields: ['ID', 'Name', 'IsActive'],
        OrderBy: 'Name ASC',
        ResultType: 'simple',
      },
    ]);
    this.Senders = sendersRes?.Success ? (sendersRes.Results as SenderRow[]) ?? [] : [];
    this.Credentials = credsRes?.Success ? (credsRes.Results as CredentialRow[]) ?? [] : [];
  }

  /** IDs of the selected sender's credential and the selected provider's default credential. */
  private boundCredentialIds(): UUIDSet {
    const ids = new UUIDSet();
    const provider = this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderId));
    if (provider?.DefaultCredentialID) ids.Add(provider.DefaultCredentialID);
    const sender = this.Senders.find((s) => UUIDsEqual(s.ID, this.SelectedSenderId));
    if (sender?.CredentialID) ids.Add(sender.CredentialID);
    return ids;
  }

  /** Clears the selected credential when it does not belong with the selected provider/sender. */
  private dropIrrelevantCredential(): void {
    if (!this.SelectedCredentialId) return;
    const stillRelevant = this.RelevantCredentials.some((c) => UUIDsEqual(c.ID, this.SelectedCredentialId));
    if (!stillRelevant) {
      this.SelectedCredentialId = '';
    }
  }

  private applyInitialValues(): void {
    // The modal instance outlives each opening: start from a clean routing selection so the
    // sender, provider or credential picked for a previous provider cannot ride along.
    this.SelectedSenderId = '';
    this.SelectedProviderId = '';
    this.SelectedMessageTypeId = '';
    this.SelectedCredentialId = '';
    this.FromAddress = '';
    this.SelectedPreviewEntityId = '';
    this.PreviewSearchText = '';
    this.PreviewRecordMatches = [];
    this.SelectedPreviewRecordId = '';
    this.SelectedPreviewRecordLabel = '';
    this.previewSearchSequence++;
    this.applyInitialRouting();
    this.dropIrrelevantCredential();
    this.applyInitialContent();
  }

  private applyInitialRouting(): void {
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
      this.dropIrrelevantCredential();
    } else if (!this.SelectedCredentialId && this.SelectedProviderId) {
      const prov = this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderId));
      if (prov?.DefaultCredentialID) {
        this.SelectedCredentialId = prov.DefaultCredentialID;
      }
    }

    if (!this.FromAddress.trim() && userEmail) {
      this.FromAddress = userEmail;
    }
  }

  private applyInitialContent(): void {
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
    this.SelectedMessageTypeId = FindEmailOrFirst(this.FilteredMessageTypes, (mt) => mt.Name)?.ID ?? '';
  }
}
