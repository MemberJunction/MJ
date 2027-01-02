import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
  BaseResourceComponent,
  FlushPendingUserJsonSetting,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import {
  type CommsSendTestMessageInput,
  type CommsSendTestMessageOutput,
  ResourceData,
  MJCommunicationBaseMessageTypeEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
  MJTemplateContentEntity,
  MJTemplateEntityExtended,
} from '@memberjunction/core-entities';
import { type IMetadataProvider, RunView } from '@memberjunction/core';
import { ActionEngineBase, type ActionParam, type ActionResult } from '@memberjunction/actions-base';
import type { AudienceSource } from '@memberjunction/lists-base';
import { GraphQLActionClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { ViewToggleOption } from '@memberjunction/ng-ui-components';
import { OpenCommsEntityRecord } from './compliance/communications-admin.types';
import {
  type ComposeEngines,
  type ComposeMessageClass,
  ExecuteSendTestMessage,
  FindEmailOrFirst,
  LoadComposeEngines,
  MessageClassRequiresCompliancePipeline,
  SortByName,
} from './comms-compose-helpers';
import {
  BuildSendTestMessageInput,
  ExtractMergeVariables,
  FormatMergeToken,
  FormatSendTestResultHeadline,
  RenderSafeSamplePreview,
  type TestContentMode,
} from './comms-template-test.helpers';

type MessageClassValue = ComposeMessageClass;
type DeliveryGuaranteeOption = '' | NonNullable<MJCommunicationProviderEntity['DeliveryGuarantee']>;
type RecipientMode = 'audience' | 'single';
type AudienceSkipReason =
  | 'MISSING_RECIPIENT_FIELD'
  | 'INVALID_RECIPIENT_FIELD'
  | 'EXCLUDED_BY_SOURCE'
  | 'PRINCIPAL_INELIGIBLE';

type SenderRow = Pick<
  MJCommunicationSenderEntity,
  'ID' | 'Name' | 'FromEmail' | 'FromName' | 'FromPhone' | 'EnforcementMode' | 'CommunicationProviderID' | 'IsDefault'
>;

type PreferenceRow = Pick<
  MJCommunicationPreferenceEntity,
  'ID' | 'Name' | 'Category' | 'MessageClass' | 'CommunicationSenderID' | 'DefaultState'
>;

/** The outcome of one `Send To Audience` run: success flag, message and output values by name. */
interface AudienceActionOutcome {
  Success: boolean;
  Message: string;
  Data: Record<string, unknown>;
}

interface SkippedReasonSummary {
  Reason: AudienceSkipReason;
  Label: string;
  Count: number;
}

interface PreviewRecipientRow {
  RecordID: string;
  To: string;
  FullName?: string;
}

interface AudienceSummary {
  TotalAudienceSize: number;
  ExcludedCount: number;
  WillReceiveCount: number;
  SkippedCount: number;
  EntityName: string;
  SkippedByReason: SkippedReasonSummary[];
  PreviewRecipients: PreviewRecipientRow[];
}

interface SendResultSummary {
  Success: boolean;
  IsDryRun: boolean;
  QueuedCount: number;
  DryRunCount: number;
  BlockedCount: number;
  DeferredCount: number;
  FailedCount: number;
  SkippedCount: number;
  ExcludedCount: number;
  CommunicationRunID: string | null;
  Message: string;
}

interface NewMessagePrefs {
  SelectedProviderID?: string | null;
  SelectedSenderID?: string | null;
}

const VALID_MESSAGE_CLASSES: ReadonlySet<string> = new Set<MessageClassValue>([
  'Marketing',
  'Operational',
  'Transactional',
]);

const NOTIFICATION_SUCCESS_DURATION_MS = 4000; // 4s toast duration for normal success notifications
const NOTIFICATION_ERROR_DURATION_MS = 6000; // 6s toast duration so users can read error/warning details
const MAX_PREVIEW_SAMPLE_ROWS = 10; // UI table cap for displaying sample masked preview recipients

/**
 * "New Message" — composes and dispatches an outbound message against an
 * `AudienceSource` (List / View / ad-hoc filter) through the Communications
 * compliance pipeline (or direct provider dispatch when no sender/envelope is selected).
 *
 * Server work happens via the `'Send To Audience'` Action over `RunAction` GraphQL:
 *   - `PreviewOnly: 'true'` — Pre-flight audience resolution, exclusions, skip breakdown,
 *     and sample masked recipients without dispatching.
 *   - `PreviewOnly: 'false'` — Compliance-gated dispatch (or Dry-Run simulation when
 *     `IsDryRun: 'true'`).
 */
@RegisterClass(BaseResourceComponent, 'CommunicationsNewMessageResource')
@Component({
  standalone: false,
  selector: 'mj-communications-new-message-resource',
  templateUrl: './communication-new-message-resource.component.html',
  styleUrls: ['./communication-new-message-resource.component.css'],
})
export class CommunicationsNewMessageResource extends BaseResourceComponent implements OnInit, OnDestroy {
  @Input() public override Provider: IMetadataProvider | null = null;
  /**
   * True when this component is rendered inside the Communication dashboard's left-nav shell.
   * It then shows `mj-page-header-interior` in place of the full page chrome.
   */
  @Input() public Embedded = false;
  private static readonly PREFS_SETTING = 'mj.communication.newMessage.prefs.v1';

  private _initialTemplateId: string | null = null;
  private referenceDataLoaded = false;

  /**
   * A template to open the composer with, e.g. handed over from the Templates tab. Setting it
   * switches to MJ Template mode and selects that template. A value that arrives before the
   * reference data has loaded is applied as soon as the load finishes, so it does not depend on
   * when the component mounts.
   */
  @Input()
  public set InitialTemplateId(value: string | null) {
    const changed = !UUIDsEqual(value, this._initialTemplateId);
    this._initialTemplateId = value || null;
    if (changed && this._initialTemplateId && this.referenceDataLoaded) {
      this.selectTemplate(this._initialTemplateId);
    }
  }
  public get InitialTemplateId(): string | null {
    return this._initialTemplateId;
  }

  public readonly MessageClassOptions: ViewToggleOption[] = [
    { key: 'Marketing', label: 'Marketing' },
    { key: 'Operational', label: 'Operational' },
    { key: 'Transactional', label: 'Transactional' },
  ];
  public readonly ContentModeOptions: ViewToggleOption[] = [
    { key: 'template', icon: 'fa-solid fa-file-lines', label: 'MJ Template' },
    { key: 'custom', icon: 'fa-solid fa-pen', label: 'Custom Body' },
  ];
  public readonly RecipientModeOptions: ViewToggleOption[] = [
    { key: 'audience', icon: 'fa-solid fa-users', label: 'Audience' },
    { key: 'single', icon: 'fa-solid fa-flask', label: 'Test Email' },
  ];

  // Loaded metadata collections
  public LoadingProviders = true;
  /** @deprecated Use {@link LoadingProviders}. */
  public get loadingProviders(): boolean { return this.LoadingProviders; }
  /** @deprecated Use {@link LoadingProviders}. */
  public set loadingProviders(value: boolean) { this.LoadingProviders = value; }

  public Providers: MJCommunicationProviderEntity[] = [];
  /** @deprecated Use {@link Providers}. */
  public get providers(): MJCommunicationProviderEntity[] { return this.Providers; }
  /** @deprecated Use {@link Providers}. */
  public set providers(value: MJCommunicationProviderEntity[]) { this.Providers = value; }

  public MessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];
  /** @deprecated Use {@link MessageTypes}. */
  public get messageTypes(): MJCommunicationProviderMessageTypeEntity[] { return this.MessageTypes; }
  /** @deprecated Use {@link MessageTypes}. */
  public set messageTypes(value: MJCommunicationProviderMessageTypeEntity[]) { this.MessageTypes = value; }

  public BaseMessageTypes: MJCommunicationBaseMessageTypeEntity[] = [];
  public Senders: SenderRow[] = [];
  public Preferences: PreferenceRow[] = [];
  /** Active templates, from the Template engine's cache. Each carries its own `Content`. */
  public Templates: MJTemplateEntityExtended[] = [];

  // Envelope & Channel state
  public SelectedSenderID: string | null = null;
  public MessageClass: MessageClassValue = 'Marketing';
  public SelectedPreferenceID: string | null = null;
  public ScheduledAt = '';
  public DeliveryGuarantee: DeliveryGuaranteeOption = '';
  public IsDryRun = false;

  public SelectedProviderID: string | null = null;
  /** @deprecated Use {@link SelectedProviderID}. */
  public get selectedProviderID(): string | null { return this.SelectedProviderID; }
  /** @deprecated Use {@link SelectedProviderID}. */
  public set selectedProviderID(value: string | null) { this.SelectedProviderID = value; }

  public SelectedMessageTypeID: string | null = null;
  /** @deprecated Use {@link SelectedMessageTypeID}. */
  public get selectedMessageTypeID(): string | null { return this.SelectedMessageTypeID; }
  /** @deprecated Use {@link SelectedMessageTypeID}. */
  public set selectedMessageTypeID(value: string | null) { this.SelectedMessageTypeID = value; }

  // Message content state
  public ContentMode: TestContentMode = 'custom';
  public SelectedTemplateID: string | null = null;

  public FromAddress = '';
  /** @deprecated Use {@link FromAddress}. */
  public get fromAddress(): string { return this.FromAddress; }
  /** @deprecated Use {@link FromAddress}. */
  public set fromAddress(value: string) { this.FromAddress = value; }

  public Subject = '';
  /** @deprecated Use {@link Subject}. */
  public get subject(): string { return this.Subject; }
  /** @deprecated Use {@link Subject}. */
  public set subject(value: string) { this.Subject = value; }

  public Body = '';
  /** @deprecated Use {@link Body}. */
  public get body(): string { return this.Body; }
  /** @deprecated Use {@link Body}. */
  public set body(value: string) { this.Body = value; }

  public HTMLBody = '';

  // Single / Test Email recipient state
  public RecipientMode: RecipientMode = 'audience';
  public SingleToAddress = '';
  public SingleTemplateDataJSON = '{\n  "FirstName": "Alex"\n}';
  /**
   * Whether the test send checks the compliance gate. Until the user sets the checkbox, it is on
   * for Marketing content, which is what the gate exists for (an unsubscribed or complained
   * address), and off for the other classes, so a delivery test is not blocked.
   */
  public get SingleCheckComplianceGate(): boolean {
    return this.singleComplianceGateChoice ?? this.MessageClass === 'Marketing';
  }
  public set SingleCheckComplianceGate(value: boolean) {
    this.singleComplianceGateChoice = value;
  }
  /** The user's own checkbox setting; null until they set it. */
  private singleComplianceGateChoice: boolean | null = null;
  public LastTestResult: CommsSendTestMessageOutput | null = null;

  // Audience & exclusions state
  public AudienceSource: AudienceSource | null = null;
  /** @deprecated Use {@link AudienceSource}. */
  public get audienceSource(): AudienceSource | null { return this.AudienceSource; }
  /** @deprecated Use {@link AudienceSource}. */
  public set audienceSource(value: AudienceSource | null) { this.AudienceSource = value; }

  public ExcludeSources: AudienceSource[] = [];
  public ShowAddExclusionPicker = false;
  public PendingExcludeSource: AudienceSource | null = null;

  public RecipientField = 'Email';
  /** @deprecated Use {@link RecipientField}. */
  public get recipientField(): string { return this.RecipientField; }
  /** @deprecated Use {@link RecipientField}. */
  public set recipientField(value: string) { this.RecipientField = value; }

  public FullNameField = 'FullName';

  public AudienceSummary: AudienceSummary | null = null;
  /** @deprecated Use {@link AudienceSummary}. */
  public get audienceSummary(): AudienceSummary | null { return this.AudienceSummary; }
  /** @deprecated Use {@link AudienceSummary}. */
  public set audienceSummary(value: AudienceSummary | null) { this.AudienceSummary = value; }

  public LastSendResult: SendResultSummary | null = null;

  // Execution state
  public IsResolvingAudience = false;
  /** @deprecated Use {@link IsResolvingAudience}. */
  public get isResolvingAudience(): boolean { return this.IsResolvingAudience; }
  /** @deprecated Use {@link IsResolvingAudience}. */
  public set isResolvingAudience(value: boolean) { this.IsResolvingAudience = value; }

  public IsSending = false;
  /** @deprecated Use {@link IsSending}. */
  public get isSending(): boolean { return this.IsSending; }
  /** @deprecated Use {@link IsSending}. */
  public set isSending(value: boolean) { this.IsSending = value; }

  private sendToAudienceActionID: string | null = null;

  constructor(
    private cdr: ChangeDetectorRef,
    private notificationService: MJNotificationService,
  ) {
    super();
  }

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = this.readUserPrefs();
    const params = this.GetQueryParams();
    this.applyQueryParams(params, prefs);
    await this.loadChannelMetadata();
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(CommunicationsNewMessageResource.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    // Embedded in the Communications shell this tab has no tab id, so the base class delivers
    // every Explorer tab's params here. They are not this tab's state: ignore them.
    if (this.Embedded) {
      return;
    }
    this.applyQueryParams(params, {});
    this.cdr.detectChanges();
  }

  /**
   * Switches the composer to MJ Template mode and pre-selects the given template ID.
   * Called when handing off from the Templates tab ("Use in New Message →").
   */
  public ApplyTemplateSelection(templateId: string): void {
    if (!templateId) return;
    this.selectTemplate(templateId);
    this.cdr.detectChanges();
  }

  /** Switches to MJ Template mode on the given template and records it in the URL. */
  private selectTemplate(templateId: string): void {
    this.ContentMode = 'template';
    this.SelectedTemplateID = templateId;
    this.UpdateQueryParams({ templateId });
  }

  // -----------------------------------------------------------------
  // Computed getters
  // -----------------------------------------------------------------

  /** True when the selected message class is sent through the compliance pipeline. */
  public get MessageClassRequiresPipeline(): boolean {
    return MessageClassRequiresCompliancePipeline(this.MessageClass);
  }

  /** The active sender marked as default, which the pipeline uses when no Sender is chosen. */
  public get DefaultSender(): SenderRow | null {
    return this.Senders.find((s) => s.IsDefault) ?? null;
  }

  /**
   * True when the send would reach the compliance pipeline with no sender to use: none is
   * selected and there is no active default sender for the pipeline to fall back on.
   */
  public get IsSenderRequiredButMissing(): boolean {
    return this.MessageClassRequiresPipeline && !this.SelectedSenderID && !this.DefaultSender;
  }

  /**
   * Why an audience send is not allowed right now, for display beside the Sender field.
   * Null when a sender is available.
   */
  public get SendBlockedReason(): string | null {
    if (this.RecipientMode !== 'audience' || !this.IsSenderRequiredButMissing) return null;
    return `${this.MessageClass} messages are sent through the compliance pipeline, which needs a Sender. `
      + 'Select a Sender, or mark an active Communication Sender as the default.';
  }

  /**
   * True when the send uses the compliance pipeline. The composer always sends a message class,
   * and the action routes every classified message through the pipeline, so this is always true
   * today; the direct provider branch of {@link buildActionParams} is kept but not reachable.
   */
  public get IsEnvelopePipelineActive(): boolean {
    return Boolean(
      this.MessageClassRequiresPipeline
      || this.SelectedSenderID
      || this.SelectedPreferenceID
      || this.ContentMode === 'template'
      || this.ScheduledAt
      || this.IsDryRun
      || this.DeliveryGuarantee,
    );
  }

  public get FilteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    if (!this.SelectedProviderID) return [];
    return this.MessageTypes.filter((mt) => UUIDsEqual(mt.CommunicationProviderID, this.SelectedProviderID));
  }
  /** @deprecated Use {@link FilteredMessageTypes}. */
  public get filteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] { return this.FilteredMessageTypes; }

  public get FilteredPreferences(): PreferenceRow[] {
    if (this.MessageClass === 'Transactional') return [];
    return this.Preferences.filter((pref) => {
      if (pref.MessageClass !== this.MessageClass) return false;
      if (!this.SelectedSenderID) return true;
      return !pref.CommunicationSenderID || UUIDsEqual(pref.CommunicationSenderID, this.SelectedSenderID);
    });
  }

  public get SelectedSender(): SenderRow | null {
    return this.Senders.find((s) => UUIDsEqual(s.ID, this.SelectedSenderID)) ?? null;
  }

  public get SelectedProvider(): MJCommunicationProviderEntity | null {
    return this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderID)) ?? null;
  }
  /** @deprecated Use {@link SelectedProvider}. */
  public get selectedProvider(): MJCommunicationProviderEntity | null { return this.SelectedProvider; }

  public get SelectedMessageType(): MJCommunicationProviderMessageTypeEntity | null {
    return this.MessageTypes.find((mt) => UUIDsEqual(mt.ID, this.SelectedMessageTypeID)) ?? null;
  }
  /** @deprecated Use {@link SelectedMessageType}. */
  public get selectedMessageType(): MJCommunicationProviderMessageTypeEntity | null { return this.SelectedMessageType; }

  public get SelectedTemplate(): MJTemplateEntityExtended | null {
    return this.Templates.find((t) => UUIDsEqual(t.ID, this.SelectedTemplateID)) ?? null;
  }

  /** The selected template's active contents, highest priority first. Read for display only. */
  public get SelectedTemplateContents(): MJTemplateContentEntity[] {
    const contents = this.SelectedTemplate?.Content ?? [];
    return contents.filter((c) => c.IsActive).sort((a, b) => a.Priority - b.Priority);
  }

  public FormatMergeToken(name: string): string {
    return FormatMergeToken(name);
  }

  public get TemplateHasUnsubscribeToken(): boolean {
    return this.SelectedTemplateContents.some((c) => /\{\{\s*UnsubscribeUrl\s*\}\}/i.test(c.TemplateText ?? ''));
  }

  public get TemplateHasPreferenceCenterToken(): boolean {
    return this.SelectedTemplateContents.some((c) => /\{\{\s*PreferenceCenterUrl\s*\}\}/i.test(c.TemplateText ?? ''));
  }

  public get TemplateMissingRequiredUnsubscribe(): boolean {
    return this.MessageClass === 'Marketing' && !this.TemplateHasUnsubscribeToken;
  }

  public get SelectedTemplateVariables(): string[] {
    return ExtractMergeVariables(this.SelectedTemplateContents.map((c) => c.TemplateText));
  }

  public get RenderedTemplatePreview(): string {
    const primary = this.SelectedTemplateContents.find((c) => (c.TemplateText ?? '').trim().length > 0);
    if (!primary?.TemplateText) return '(No active content found for this template)';
    return RenderSafeSamplePreview(primary.TemplateText);
  }

  public get CanPreview(): boolean {
    if (this.RecipientMode === 'single') {
      return this.canExecuteSingleTest();
    }
    return !!this.AudienceSource && this.RecipientField.trim().length > 0;
  }
  /** @deprecated Use {@link CanPreview}. */
  public get canPreview(): boolean { return this.CanPreview; }

  public get CanSend(): boolean {
    if (this.RecipientMode === 'single') {
      return this.canExecuteSingleTest();
    }
    if (!this.CanPreview) return false;
    if (this.IsEnvelopePipelineActive) {
      return this.canSendEnvelope();
    }
    return !!this.SelectedProviderID
      && !!this.SelectedMessageTypeID
      && this.FromAddress.trim().length > 0
      && this.hasCustomBody();
  }
  /** @deprecated Use {@link CanSend}. */
  public get canSend(): boolean { return this.CanSend; }

  public get SingleTestResultHeadline(): string {
    return FormatSendTestResultHeadline(this.LastTestResult, this.SingleToAddress);
  }

  // -----------------------------------------------------------------
  // Event handlers
  // -----------------------------------------------------------------

  public ToggleDryRun(): void {
    this.IsDryRun = !this.IsDryRun;
  }

  public DismissSendResult(): void {
    this.LastSendResult = null;
  }

  public OnSenderChange(): void {
    const sender = this.SelectedSender;
    if (sender) {
      this.applySenderDefaults(sender);
    }
    this.ensurePreferenceMatchesFilter();
    this.persistUserPrefs();
    this.UpdateQueryParams({ senderId: this.SelectedSenderID });
  }

  public OnMessageClassChange(key: string): void {
    if (!VALID_MESSAGE_CLASSES.has(key)) return;
    const cls = key as MessageClassValue;
    this.MessageClass = cls;
    this.ensurePreferenceMatchesFilter();
    this.UpdateQueryParams({
      messageClass: cls,
      preferenceId: this.SelectedPreferenceID,
    });
  }

  public OnPreferenceChange(): void {
    this.UpdateQueryParams({ preferenceId: this.SelectedPreferenceID });
  }

  public OnProviderChange(): void {
    this.SelectedMessageTypeID = null;
    this.persistUserPrefs();
    this.UpdateQueryParams({
      providerId: this.SelectedProviderID,
      messageTypeId: null,
    });
  }
  /** @deprecated Use {@link OnProviderChange}. */
  public onProviderChange(): void { return this.OnProviderChange(); }

  public OnMessageTypeChange(): void {
    this.UpdateQueryParams({ messageTypeId: this.SelectedMessageTypeID });
  }

  public OnContentModeChange(key: string): void {
    const mode: TestContentMode = key === 'template' ? 'template' : 'custom';
    this.ContentMode = mode;
    if (mode === 'custom') {
      this.UpdateQueryParams({ templateId: null });
    } else if (this.SelectedTemplateID) {
      this.UpdateQueryParams({ templateId: this.SelectedTemplateID });
    }
  }

  public OnRecipientModeChange(key: string): void {
    const mode: RecipientMode = key === 'single' ? 'single' : 'audience';
    this.RecipientMode = mode;
    if (mode === 'single' && !this.SingleToAddress.trim()) {
      const userEmail = this.ProviderToUse?.CurrentUser?.Email?.trim() ?? '';
      if (userEmail) {
        this.SingleToAddress = userEmail;
      }
    }
    this.cdr.detectChanges();
  }

  public OpenCommunicationLog(logId: string): void {
    OpenCommsEntityRecord('MJ: Communication Logs', logId);
  }

  public OnTemplateChange(): void {
    this.UpdateQueryParams({ templateId: this.SelectedTemplateID });
  }

  public OnAudienceSourceChange(source: AudienceSource | null): void {
    this.AudienceSource = source;
    this.AudienceSummary = null;
  }
  /** @deprecated Use {@link OnAudienceSourceChange}. */
  public onAudienceSourceChange(source: AudienceSource | null): void { return this.OnAudienceSourceChange(source); }

  public ToggleAddExclusionPicker(): void {
    this.ShowAddExclusionPicker = !this.ShowAddExclusionPicker;
    if (!this.ShowAddExclusionPicker) {
      this.PendingExcludeSource = null;
    }
  }

  public OnPendingExcludeSourceChange(source: AudienceSource | null): void {
    this.PendingExcludeSource = source;
  }

  public ConfirmAddExcludeSource(): void {
    if (!this.PendingExcludeSource) return;
    this.ExcludeSources = [...this.ExcludeSources, this.PendingExcludeSource];
    this.PendingExcludeSource = null;
    this.ShowAddExclusionPicker = false;
    this.AudienceSummary = null;
  }

  public CancelAddExcludeSource(): void {
    this.PendingExcludeSource = null;
    this.ShowAddExclusionPicker = false;
  }

  public RemoveExcludeSource(index: number): void {
    this.ExcludeSources = this.ExcludeSources.filter((_, idx) => idx !== index);
    this.AudienceSummary = null;
  }

  public DescribeExcludeSource(source: AudienceSource, index: number): string {
    switch (source.kind) {
      case 'list': return `List #${index + 1} (${source.listId.slice(0, 8)}…)`;
      case 'view': return `View #${index + 1} (${source.viewId.slice(0, 8)}…)`;
      case 'adhoc': return `Filter: ${source.entityName}`;
    }
  }

  // -----------------------------------------------------------------
  // Preview & Send execution
  // -----------------------------------------------------------------

  public async OnPreviewAudience(): Promise<void> {
    if (this.IsSending || this.IsResolvingAudience) return;
    if (!this.CanPreview) return;
    if (this.RecipientMode === 'single') {
      await this.executeSingleTestMessage('Preview');
      return;
    }
    this.IsResolvingAudience = true;
    this.AudienceSummary = null;
    this.cdr.detectChanges();
    try {
      const actionID = await this.getSendToAudienceActionID();
      if (!actionID) {
        this.notifyMissingAction();
        return;
      }
      const outcome = await this.invokeAction(actionID, this.buildActionParams(true));
      if (!outcome.Success) {
        throw new Error(outcome.Message || 'The pre-flight run was rejected.');
      }
      this.AudienceSummary = this.buildAudienceSummary(outcome.Data);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(
        `Pre-flight preview failed: ${message}`,
        'error',
        NOTIFICATION_ERROR_DURATION_MS,
      );
    } finally {
      this.IsResolvingAudience = false;
      this.cdr.detectChanges();
    }
  }
  /** @deprecated Use {@link OnPreviewAudience}. */
  public async onPreviewAudience(): Promise<void> { return this.OnPreviewAudience(); }

  public async OnSend(): Promise<void> {
    if (this.IsSending || this.IsResolvingAudience) return;
    if (!this.CanSend) return;
    if (this.RecipientMode === 'single') {
      await this.executeSingleTestMessage(this.IsDryRun ? 'DryRun' : 'Send');
      return;
    }
    this.IsSending = true;
    this.LastSendResult = null;
    this.cdr.detectChanges();
    try {
      const actionID = await this.getSendToAudienceActionID();
      if (!actionID) {
        this.notifyMissingAction();
        return;
      }
      const outcome = await this.invokeAction(actionID, this.buildActionParams(false));
      const summary = this.buildSendResultSummary(outcome, outcome.Data);
      this.LastSendResult = summary;
      this.notifySendOutcome(summary);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(
        `Dispatch failed: ${message}`,
        'error',
        NOTIFICATION_ERROR_DURATION_MS,
      );
    } finally {
      this.IsSending = false;
      this.cdr.detectChanges();
    }
  }
  /** @deprecated Use {@link OnSend}. */
  public async onSend(): Promise<void> { return this.OnSend(); }

  // -----------------------------------------------------------------
  // Metadata loading & preference persistence
  // -----------------------------------------------------------------

  private async loadChannelMetadata(): Promise<void> {
    this.LoadingProviders = true;
    try {
      const [engines] = await Promise.all([LoadComposeEngines(this.ProviderToUse), this.loadSendersAndPreferences()]);
      this.assignEngineMetadata(engines);
      if (this.SelectedSender) {
        this.applySenderDefaults(this.SelectedSender);
      }
      this.referenceDataLoaded = true;
      if (this._initialTemplateId) {
        this.selectTemplate(this._initialTemplateId);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(
        `Failed to load communication metadata: ${message}`,
        'error',
        NOTIFICATION_ERROR_DURATION_MS,
      );
    } finally {
      this.LoadingProviders = false;
      this.cdr.detectChanges();
    }
  }

  /** Providers, message types and templates come from the engines' caches; nothing is queried here. */
  private assignEngineMetadata(engines: ComposeEngines): void {
    this.Providers = SortByName(engines.Comms.Providers.filter((p) => p.Status === 'Active'));
    this.MessageTypes = SortByName(engines.Comms.ProviderMessageTypes.filter((mt) => mt.Status === 'Active'));
    this.BaseMessageTypes = engines.Comms.BaseMessageTypes;
    this.Templates = SortByName(engines.Templates.Templates.filter((t) => t.IsActive));
  }

  /** Senders and preferences have no engine cache, so they load as narrow read-only rows. */
  private async loadSendersAndPreferences(): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const [sendersResult, preferencesResult] = await rv.RunViews([
      {
        EntityName: 'MJ: Communication Senders',
        ExtraFilter: "Status='Active'",
        OrderBy: 'Name',
        Fields: ['ID', 'Name', 'FromEmail', 'FromName', 'FromPhone', 'EnforcementMode', 'CommunicationProviderID', 'IsDefault'],
        ResultType: 'simple',
      },
      {
        EntityName: 'MJ: Communication Preferences',
        ExtraFilter: "Status='Active'",
        OrderBy: 'DisplayOrder ASC, Name ASC',
        Fields: ['ID', 'Name', 'Category', 'MessageClass', 'CommunicationSenderID', 'DefaultState'],
        ResultType: 'simple',
      },
    ]);
    this.Senders = sendersResult?.Success ? (sendersResult.Results as SenderRow[]) ?? [] : [];
    this.Preferences = preferencesResult?.Success ? (preferencesResult.Results as PreferenceRow[]) ?? [] : [];
  }

  private readUserPrefs(): NewMessagePrefs {
    return ReadUserJsonSetting<NewMessagePrefs>(
      CommunicationsNewMessageResource.PREFS_SETTING,
      {},
      (raw) => ({
        SelectedProviderID: typeof raw['SelectedProviderID'] === 'string' && raw['SelectedProviderID'].length > 0
          ? raw['SelectedProviderID']
          : undefined,
        SelectedSenderID: typeof raw['SelectedSenderID'] === 'string' && raw['SelectedSenderID'].length > 0
          ? raw['SelectedSenderID']
          : undefined,
      }),
    );
  }

  private persistUserPrefs(): void {
    WriteUserJsonSettingDebounced(CommunicationsNewMessageResource.PREFS_SETTING, {
      SelectedProviderID: this.SelectedProviderID,
      SelectedSenderID: this.SelectedSenderID,
    });
  }

  private applyQueryParams(params: Record<string, string>, prefs: NewMessagePrefs): void {
    if ('providerId' in params) {
      this.SelectedProviderID = params['providerId'] || null;
    } else if (!this.SelectedProviderID && prefs.SelectedProviderID) {
      this.SelectedProviderID = prefs.SelectedProviderID;
    }
    if ('senderId' in params) {
      this.SelectedSenderID = params['senderId'] || null;
    } else if (!this.SelectedSenderID && prefs.SelectedSenderID) {
      this.SelectedSenderID = prefs.SelectedSenderID;
    }
    if ('messageTypeId' in params) {
      this.SelectedMessageTypeID = params['messageTypeId'] || null;
    }
    if ('subject' in params) {
      this.Subject = params['subject'] ?? '';
    }
    if ('messageClass' in params && VALID_MESSAGE_CLASSES.has(params['messageClass'])) {
      this.MessageClass = params['messageClass'] as MessageClassValue;
    }
    if ('preferenceId' in params) {
      this.SelectedPreferenceID = params['preferenceId'] || null;
    }
    if ('templateId' in params && params['templateId']) {
      this.ContentMode = 'template';
      this.SelectedTemplateID = params['templateId'];
    }
  }

  // -----------------------------------------------------------------
  // Helpers — validation, payload building, parsing, template preview
  // -----------------------------------------------------------------

  private canExecuteSingleTest(): boolean {
    if (!this.SingleToAddress.trim()) return false;
    const hasContent = this.ContentMode === 'template'
      ? !!this.SelectedTemplateID
      : (this.Subject.trim().length > 0 || this.Body.trim().length > 0 || this.HTMLBody.trim().length > 0);
    const hasSenderOrProvider = Boolean(this.SelectedSenderID || this.SelectedProviderID);
    const hasFrom = Boolean(this.FromAddress.trim() || this.SelectedSender?.FromEmail || this.ProviderToUse?.CurrentUser?.Email);
    return hasContent && hasSenderOrProvider && hasFrom;
  }

  private async executeSingleTestMessage(mode: CommsSendTestMessageInput['Mode']): Promise<void> {
    if (mode === 'Preview') {
      this.IsResolvingAudience = true;
    } else {
      this.IsSending = true;
    }
    this.LastTestResult = null;
    this.cdr.detectChanges();

    try {
      const output = await ExecuteSendTestMessage(this.ProviderToUse, this.buildSingleTestInput(mode));
      this.LastTestResult = output;
      this.notifySingleTestOutcome(mode, output);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(
        `Test message failed: ${message}`,
        'error',
        NOTIFICATION_ERROR_DURATION_MS,
      );
    } finally {
      this.IsResolvingAudience = false;
      this.IsSending = false;
      this.cdr.detectChanges();
    }
  }

  private buildSingleTestInput(mode: CommsSendTestMessageInput['Mode']): CommsSendTestMessageInput {
    return BuildSendTestMessageInput({
      Mode: mode,
      ToAddress: this.SingleToAddress,
      FromAddress: this.FromAddress,
      MessageClass: this.MessageClass,
      CheckComplianceGate: this.SingleCheckComplianceGate,
      SenderID: this.SelectedSenderID,
      ProviderID: this.SelectedProviderID,
      ProviderMessageTypeID: this.SelectedMessageTypeID,
      ContentMode: this.ContentMode,
      TemplateID: this.SelectedTemplateID,
      TemplateDataJSON: this.SingleTemplateDataJSON,
      Subject: this.Subject,
      Body: this.Body,
      HTMLBody: this.HTMLBody,
    });
  }

  private notifySingleTestOutcome(mode: CommsSendTestMessageInput['Mode'], output: CommsSendTestMessageOutput): void {
    if (!output.Success) {
      this.notificationService.CreateSimpleNotification(
        output.ErrorMessage || 'Test message failed.',
        'error',
        NOTIFICATION_ERROR_DURATION_MS,
      );
      return;
    }
    if (mode === 'Preview') return;
    const to = output.ToAddress ?? this.SingleToAddress;
    this.notificationService.CreateSimpleNotification(
      mode === 'DryRun' ? `Dry-run completed for ${to}.` : `Test email sent to ${to}.`,
      'success',
      NOTIFICATION_SUCCESS_DURATION_MS,
    );
  }

  /** True when the custom-body form has something to send: a plain-text body or an HTML body. */
  private hasCustomBody(): boolean {
    return this.Body.trim().length > 0 || this.HTMLBody.trim().length > 0;
  }

  private canSendEnvelope(): boolean {
    if (this.IsSenderRequiredButMissing) return false;
    const hasContent = this.ContentMode === 'template' ? !!this.SelectedTemplateID : this.hasCustomBody();
    return hasContent && this.resolveChannelID() !== null;
  }

  private applySenderDefaults(sender: SenderRow): void {
    const defaultFrom = sender.FromEmail || sender.FromPhone;
    if (defaultFrom) {
      this.FromAddress = defaultFrom;
    }
    if (sender.CommunicationProviderID && this.Providers.some((p) => UUIDsEqual(p.ID, sender.CommunicationProviderID))) {
      if (!UUIDsEqual(this.SelectedProviderID, sender.CommunicationProviderID)) {
        this.SelectedProviderID = sender.CommunicationProviderID;
        this.SelectedMessageTypeID = null;
      }
    }
  }

  private ensurePreferenceMatchesFilter(): void {
    if (!this.SelectedPreferenceID) return;
    const stillValid = this.FilteredPreferences.some((p) => UUIDsEqual(p.ID, this.SelectedPreferenceID));
    if (!stillValid) {
      this.SelectedPreferenceID = null;
    }
  }

  private resolveChannelID(): string | null {
    if (this.SelectedMessageType?.CommunicationBaseMessageTypeID) {
      return this.SelectedMessageType.CommunicationBaseMessageTypeID;
    }
    return FindEmailOrFirst(this.BaseMessageTypes, (b) => b.Type)?.ID ?? null;
  }

  private buildActionParams(previewOnly: boolean): Record<string, string> {
    // MessageClass goes out on BOTH paths: the action decides from it whether the direct
    // provider path is allowed, so it must never be left to the action's default.
    const params: Record<string, string> = {
      Source: JSON.stringify(this.AudienceSource!),
      RecipientField: this.RecipientField.trim(),
      PreviewOnly: String(previewOnly),
      MessageClass: this.MessageClass,
    };
    if (this.FullNameField.trim().length > 0) {
      params['FullNameField'] = this.FullNameField.trim();
    }
    if (this.ExcludeSources.length > 0) {
      params['ExcludeSources'] = JSON.stringify(this.ExcludeSources);
    }
    if (this.IsEnvelopePipelineActive) {
      this.appendEnvelopeParams(params);
    } else {
      this.appendDirectProviderParams(params, previewOnly);
    }
    return params;
  }

  private appendEnvelopeParams(params: Record<string, string>): void {
    params['IsDryRun'] = String(this.IsDryRun);
    const channelID = this.resolveChannelID();
    if (channelID) params['ChannelID'] = channelID;
    if (this.SelectedSenderID) params['SenderID'] = this.SelectedSenderID;
    if (this.SelectedPreferenceID && this.MessageClass !== 'Transactional') {
      params['PreferenceID'] = this.SelectedPreferenceID;
    }
    if (this.SelectedProviderID) params['ProviderID'] = this.SelectedProviderID;
    if (this.SelectedProvider?.Name) params['ProviderName'] = this.SelectedProvider.Name;
    if (this.SelectedMessageType?.Name) params['ProviderMessageTypeName'] = this.SelectedMessageType.Name;
    if (this.FromAddress.trim().length > 0) params['From'] = this.FromAddress.trim();
    if (this.DeliveryGuarantee) params['DeliveryGuarantee'] = this.DeliveryGuarantee;
    if (this.ScheduledAt) {
      const parsed = new Date(this.ScheduledAt);
      if (!Number.isNaN(parsed.getTime())) {
        params['ScheduledAt'] = parsed.toISOString();
      }
    }
    this.appendEnvelopeContentParams(params);
  }

  private appendEnvelopeContentParams(params: Record<string, string>): void {
    if (this.Subject.trim().length > 0) {
      params['Subject'] = this.Subject;
    }
    if (this.ContentMode === 'template' && this.SelectedTemplateID) {
      params['TemplateID'] = this.SelectedTemplateID;
    } else {
      params['Body'] = this.Body;
      if (this.HTMLBody.trim().length > 0) {
        params['HTMLBody'] = this.HTMLBody;
      }
    }
  }

  private appendDirectProviderParams(params: Record<string, string>, previewOnly: boolean): void {
    params['ProviderName'] = this.SelectedProvider?.Name ?? (previewOnly ? 'Preview' : '');
    params['ProviderMessageTypeName'] = this.SelectedMessageType?.Name ?? (previewOnly ? 'Preview' : '');
    params['From'] = this.FromAddress || (previewOnly ? 'preview@local' : '');
    params['Subject'] = this.Subject;
    params['Body'] = this.Body;
    if (this.HTMLBody.trim().length > 0) {
      params['HTMLBody'] = this.HTMLBody;
    }
  }

  private buildAudienceSummary(data: Record<string, unknown>): AudienceSummary {
    const skippedRecords = this.parseSkippedRecords(data['SkippedRecords']);
    const previewRecipients = this.parsePreviewRecipients(data['PreviewRecipients']);
    return {
      TotalAudienceSize: this.coerceNumber(data['TotalAudienceSize']),
      ExcludedCount: this.coerceNumber(data['ExcludedCount']),
      WillReceiveCount: this.coerceNumber(data['WillReceiveCount']),
      SkippedCount: this.coerceNumber(data['SkippedCount']),
      EntityName: this.AudienceSource ? this.describeSource(this.AudienceSource) : '',
      SkippedByReason: this.groupSkippedByReason(skippedRecords),
      PreviewRecipients: previewRecipients.slice(0, MAX_PREVIEW_SAMPLE_ROWS),
    };
  }

  private buildSendResultSummary(
    result: { Success: boolean; Message: string },
    data: Record<string, unknown>,
  ): SendResultSummary {
    const failedCount = this.coerceNumber(data['FailedCount']);
    const dryRunCount = this.coerceNumber(data['DryRunCount']);
    const queuedRaw = data['QueuedCount'];
    const queuedCount = queuedRaw !== undefined
      ? this.coerceNumber(queuedRaw)
      : Math.max(0, this.coerceNumber(data['WillReceiveCount']) - failedCount);
    const isDryRun = this.IsDryRun || (dryRunCount > 0 && queuedCount === 0);
    const runIdRaw = data['CommunicationRunID'];
    return {
      Success: result.Success && failedCount === 0,
      IsDryRun: isDryRun,
      QueuedCount: queuedCount,
      DryRunCount: dryRunCount,
      BlockedCount: this.coerceNumber(data['BlockedCount']),
      DeferredCount: this.coerceNumber(data['DeferredCount']),
      FailedCount: failedCount,
      SkippedCount: this.coerceNumber(data['SkippedCount']),
      ExcludedCount: this.coerceNumber(data['ExcludedCount']),
      CommunicationRunID: typeof runIdRaw === 'string' && runIdRaw.length > 0 ? runIdRaw : null,
      Message: result.Message || (isDryRun ? 'Dry-run completed' : 'Dispatch completed'),
    };
  }

  private notifySendOutcome(summary: SendResultSummary): void {
    const severity = summary.Success ? 'success' : 'warning';
    const duration = summary.Success ? NOTIFICATION_SUCCESS_DURATION_MS : NOTIFICATION_ERROR_DURATION_MS;
    this.notificationService.CreateSimpleNotification(summary.Message, severity, duration);
  }

  private notifyMissingAction(): void {
    this.notificationService.CreateSimpleNotification(
      "Couldn't find the 'Send To Audience' action — make sure CodeGen and metadata sync have run.",
      'error',
      NOTIFICATION_ERROR_DURATION_MS,
    );
  }

  private parseSkippedRecords(raw: unknown): Array<{ Reason: AudienceSkipReason }> {
    const parsed = this.parseArrayField(raw);
    const validReasons: ReadonlySet<string> = new Set([
      'EXCLUDED_BY_SOURCE',
      'PRINCIPAL_INELIGIBLE',
      'MISSING_RECIPIENT_FIELD',
      'INVALID_RECIPIENT_FIELD',
    ]);
    const out: Array<{ Reason: AudienceSkipReason }> = [];
    for (const item of parsed) {
      if (item && typeof item === 'object' && 'Reason' in item) {
        const reason = String((item as { Reason: unknown }).Reason);
        if (validReasons.has(reason)) {
          out.push({ Reason: reason as AudienceSkipReason });
        }
      }
    }
    return out;
  }

  private groupSkippedByReason(records: Array<{ Reason: AudienceSkipReason }>): SkippedReasonSummary[] {
    const counts = new Map<AudienceSkipReason, number>();
    for (const rec of records) {
      counts.set(rec.Reason, (counts.get(rec.Reason) ?? 0) + 1);
    }
    const labels: Readonly<Record<AudienceSkipReason, string>> = {
      EXCLUDED_BY_SOURCE: 'Excluded by holdout source',
      PRINCIPAL_INELIGIBLE: 'Principal ineligible',
      MISSING_RECIPIENT_FIELD: `Missing ${this.RecipientField || 'recipient'}`,
      INVALID_RECIPIENT_FIELD: `Invalid ${this.RecipientField || 'recipient'}`,
    };
    const order: AudienceSkipReason[] = [
      'EXCLUDED_BY_SOURCE',
      'PRINCIPAL_INELIGIBLE',
      'MISSING_RECIPIENT_FIELD',
      'INVALID_RECIPIENT_FIELD',
    ];
    return order
      .filter((r) => (counts.get(r) ?? 0) > 0)
      .map((r) => ({ Reason: r, Label: labels[r], Count: counts.get(r) ?? 0 }));
  }

  private parsePreviewRecipients(raw: unknown): PreviewRecipientRow[] {
    const parsed = this.parseArrayField(raw);
    const out: PreviewRecipientRow[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object' && 'To' in item && 'RecordID' in item) {
        const rec = item as { RecordID: unknown; To: unknown; FullName?: unknown };
        out.push({
          RecordID: String(rec.RecordID),
          To: String(rec.To),
          FullName: typeof rec.FullName === 'string' && rec.FullName.length > 0 ? rec.FullName : undefined,
        });
      }
    }
    return out;
  }

  private parseArrayField(raw: unknown): unknown[] {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== 'string' || raw.trim().length === 0) return [];
    const parsed = SafeJSONParse<unknown>(raw);
    return Array.isArray(parsed) ? parsed : [];
  }

  private async getSendToAudienceActionID(): Promise<string | null> {
    if (this.sendToAudienceActionID) return this.sendToAudienceActionID;
    const engine = ActionEngineBase.GetProviderInstance<ActionEngineBase>(this.ProviderToUse, ActionEngineBase) as ActionEngineBase;
    await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    const match = engine.Actions?.find((a) => a.Name === 'Send To Audience');
    this.sendToAudienceActionID = match?.ID ?? null;
    return this.sendToAudienceActionID;
  }

  private async invokeAction(actionID: string, params: Record<string, string>): Promise<AudienceActionOutcome> {
    const provider = this.ProviderToUse;
    if (!(provider instanceof GraphQLDataProvider)) {
      throw new Error('Running an action needs a GraphQL data provider.');
    }
    const actionParams: ActionParam[] = Object.entries(params).map(([Name, Value]) => ({ Name, Value, Type: 'Input' }));
    const result = await new GraphQLActionClient(provider).RunAction(actionID, actionParams);
    return { Success: result.Success, Message: result.Message ?? '', Data: this.readResultData(result) };
  }

  /**
   * Reads the action's output values. The action client has already parsed `ResultData`; it is
   * either a list of `{ Name, Value }` params or a plain object keyed by name.
   */
  private readResultData(result: ActionResult): Record<string, unknown> {
    const data: unknown = result.Result;
    if (Array.isArray(data)) {
      const out: Record<string, unknown> = {};
      for (const item of data) {
        if (item && typeof item === 'object' && 'Name' in item && 'Value' in item) {
          out[String((item as { Name: unknown }).Name)] = (item as { Value: unknown }).Value;
        }
      }
      return out;
    }
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  }

  private coerceNumber(v: unknown): number {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const n = Number(v);
      return Number.isNaN(n) ? 0 : n;
    }
    return 0;
  }

  private describeSource(s: AudienceSource): string {
    switch (s.kind) {
      case 'list': return 'List';
      case 'view': return 'User View';
      case 'adhoc': return s.entityName;
    }
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'New Message'; }
  async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-paper-plane'; }
}

/** Tree-shaking prevention */
export function LoadCommunicationsNewMessageResource(): void {}
