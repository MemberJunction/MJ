import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import {
  ResourceData,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
} from '@memberjunction/core-entities';
import { RunView } from '@memberjunction/core';
import { ActionEngineBase } from '@memberjunction/actions-base';
import type { AudienceSource } from '@memberjunction/lists-base';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';

/**
 * "New Communication" — implements mockup 21. Composes an outbound
 * message against an `AudienceSource` (List / View / ad-hoc filter):
 *
 *   - Channel = MJ Communication Provider + Provider Message Type
 *   - Audience = picked via `<mj-audience-source-picker>`
 *   - Field mapping = which entity field carries the recipient address
 *
 * Server work happens via two existing Actions (no new GraphQL endpoint
 * needed):
 *
 *   - "Resolve Audience" — used by the "Preview" panel to show counts
 *      (TotalAudienceSize / WillReceive / Skipped) before sending.
 *   - "Send To Audience" — actually sends. Supports `PreviewOnly: true`
 *      to re-resolve + report counts with field-mapping applied without
 *      dispatching.
 *
 * Action invocation goes through the `RunAction` mutation (same path the
 * Action Test Harness uses).
 */

interface AudienceSummary {
  TotalAudienceSize: number;
  WillReceiveCount: number;
  SkippedCount: number;
  EntityName: string;
}

@RegisterClass(BaseResourceComponent, 'CommunicationsNewMessageResource')
@Component({
  standalone: false,
  selector: 'mj-communications-new-message-resource',
  template: `
    <div class="new-message-resource">
      <div class="page-header">
        <div class="title-block">
          <i class="fa-solid fa-message"></i>
          <h2>New Communication</h2>
        </div>
        <div class="header-actions">
          <button
            class="action-btn"
            (click)="onPreviewAudience()"
            [disabled]="!canPreview || isResolvingAudience || isSending">
            @if (isResolvingAudience) {
              <i class="fa-solid fa-spinner fa-spin"></i> Previewing…
            } @else {
              <i class="fa-solid fa-eye"></i> Preview Audience
            }
          </button>
          <button
            class="action-btn action-btn--primary"
            (click)="onSend()"
            [disabled]="!canSend || isResolvingAudience || isSending">
            @if (isSending) {
              <i class="fa-solid fa-spinner fa-spin"></i> Sending…
            } @else {
              <i class="fa-solid fa-paper-plane"></i> Send
            }
          </button>
        </div>
      </div>

      <div class="layout-grid">
        <!-- Message panel -->
        <div class="panel">
          <div class="panel-header">
            <i class="fa-solid fa-envelope"></i>
            <h3>Message</h3>
          </div>
          <div class="panel-body">
            @if (loadingProviders) {
              <mj-loading text="Loading channels..." size="small"></mj-loading>
            } @else {
              <label class="field-label">Channel</label>
              <select
                class="mj-input mj-select"
                [(ngModel)]="selectedProviderID"
                (ngModelChange)="onProviderChange()">
                <option [ngValue]="null">Select a channel…</option>
                @for (p of providers; track p.ID) {
                  <option [ngValue]="p.ID">{{ p.Name }}</option>
                }
              </select>

              @if (filteredMessageTypes.length > 0) {
                <label class="field-label">Message type</label>
                <select class="mj-input mj-select" [(ngModel)]="selectedMessageTypeID">
                  <option [ngValue]="null">Select a message type…</option>
                  @for (mt of filteredMessageTypes; track mt.ID) {
                    <option [ngValue]="mt.ID">{{ mt.Name }}</option>
                  }
                </select>
              }

              <label class="field-label">From</label>
              <input
                class="mj-input"
                type="text"
                [(ngModel)]="fromAddress"
                placeholder="sender@example.com" />

              <label class="field-label">Subject</label>
              <input
                class="mj-input"
                type="text"
                [(ngModel)]="subject"
                placeholder="Message subject" />

              <label class="field-label">Body</label>
              <textarea
                class="mj-input mj-textarea"
                [(ngModel)]="body"
                rows="10"
                placeholder="Hi {{ '{{FirstName}}' }},..."></textarea>
            }
          </div>
        </div>

        <!-- Audience panel -->
        <div class="panel">
          <div class="panel-header">
            <i class="fa-solid fa-bullseye"></i>
            <h3>Audience</h3>
          </div>
          <div class="panel-body">
            <mj-audience-source-picker
              [Provider]="Provider"
              [Source]="audienceSource"
              (SourceChange)="onAudienceSourceChange($event)">
            </mj-audience-source-picker>

            @if (audienceSource) {
              <label class="field-label field-label--spaced">Recipient field</label>
              <input
                class="mj-input"
                type="text"
                [(ngModel)]="recipientField"
                placeholder="e.g. Email" />
              <p class="field-hint">
                Field on the audience entity that holds the recipient address.
                Records with no value will be skipped.
              </p>
            }

            @if (audienceSummary) {
              <div class="summary-block" [class.summary-block--has-skips]="audienceSummary.SkippedCount > 0">
                <div class="summary-row">
                  <span class="summary-label">Total audience</span>
                  <span class="summary-value">{{ audienceSummary.TotalAudienceSize }}</span>
                </div>
                <div class="summary-row summary-row--will-receive">
                  <span class="summary-label">Will receive</span>
                  <span class="summary-value">{{ audienceSummary.WillReceiveCount }}</span>
                </div>
                @if (audienceSummary.SkippedCount > 0) {
                  <div class="summary-row summary-row--skipped">
                    <span class="summary-label">Skipped (missing {{ recipientField || 'recipient' }})</span>
                    <span class="summary-value">{{ audienceSummary.SkippedCount }}</span>
                  </div>
                }
                <div class="summary-row summary-row--entity">
                  <span class="summary-label">Entity</span>
                  <span class="summary-value">{{ audienceSummary.EntityName }}</span>
                </div>
              </div>
            }
          </div>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .new-message-resource {
      display: flex;
      flex-direction: column;
      gap: 16px;
      padding: 16px 24px;
      height: 100%;
      overflow: auto;
    }
    .page-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .title-block { display: flex; align-items: center; gap: 12px; }
    .title-block i { font-size: 20px; color: var(--mj-brand-primary); }
    .title-block h2 { margin: 0; font-size: 18px; font-weight: 600; color: var(--mj-text-primary); }
    .header-actions { display: flex; gap: 8px; }
    .action-btn {
      padding: 8px 14px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .action-btn:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
    }
    .action-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .action-btn--primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-text-inverse, white);
    }
    .action-btn--primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .layout-grid {
      display: grid;
      grid-template-columns: 1fr 380px;
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 1024px) {
      .layout-grid { grid-template-columns: 1fr; }
    }

    .panel {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      overflow: hidden;
    }
    .panel-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .panel-header i { color: var(--mj-text-secondary); }
    .panel-header h3 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .panel-body { padding: 16px; }

    .field-label {
      display: block;
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      margin: 12px 0 6px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .field-label--spaced { margin-top: 20px; }
    .field-hint {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin: 6px 0 0;
    }

    .summary-block {
      margin-top: 20px;
      padding: 12px 14px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
    }
    .summary-block--has-skips {
      border-color: var(--mj-status-warning);
      background: color-mix(in srgb, var(--mj-status-warning) 6%, var(--mj-bg-surface-card));
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      font-size: 13px;
      padding: 4px 0;
    }
    .summary-row + .summary-row { border-top: 1px solid var(--mj-border-subtle); }
    .summary-label { color: var(--mj-text-secondary); }
    .summary-value { font-weight: 600; color: var(--mj-text-primary); }
    .summary-row--will-receive .summary-value { color: var(--mj-status-success); }
    .summary-row--skipped .summary-value { color: var(--mj-status-warning); }
    .summary-row--entity .summary-label,
    .summary-row--entity .summary-value {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      font-weight: 500;
    }
  `],
})
export class CommunicationsNewMessageResource extends BaseResourceComponent implements OnInit, OnDestroy {
  private static readonly PREFS_SETTING = 'mj.communication.newMessage.prefs.v1';

  // BaseResourceComponent already exposes a protected `destroy$` Subject.
  // Don't re-declare it here — the import is kept only for the rxjs type.
  // (See base class comment.)
  // Local lifecycle goes through super.ngOnDestroy().

  // Channel state
  public LoadingProviders = true;

  /** @deprecated Use {@link LoadingProviders}. */
  public get loadingProviders() {
    return this.LoadingProviders;
  }
  /** @deprecated Use {@link LoadingProviders}. */
  public set loadingProviders(value) {
    this.LoadingProviders = value;
  }
  public Providers: MJCommunicationProviderEntity[] = [];

  /** @deprecated Use {@link Providers}. */
  public get providers(): MJCommunicationProviderEntity[] {
    return this.Providers;
  }
  /** @deprecated Use {@link Providers}. */
  public set providers(value: MJCommunicationProviderEntity[]) {
    this.Providers = value;
  }
  public MessageTypes: MJCommunicationProviderMessageTypeEntity[] = [];

  /** @deprecated Use {@link MessageTypes}. */
  public get messageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    return this.MessageTypes;
  }
  /** @deprecated Use {@link MessageTypes}. */
  public set messageTypes(value: MJCommunicationProviderMessageTypeEntity[]) {
    this.MessageTypes = value;
  }
  public SelectedProviderID: string | null = null;

  /** @deprecated Use {@link SelectedProviderID}. */
  public get selectedProviderID(): string | null {
    return this.SelectedProviderID;
  }
  /** @deprecated Use {@link SelectedProviderID}. */
  public set selectedProviderID(value: string | null) {
    this.SelectedProviderID = value;
  }
  public SelectedMessageTypeID: string | null = null;

  /** @deprecated Use {@link SelectedMessageTypeID}. */
  public get selectedMessageTypeID(): string | null {
    return this.SelectedMessageTypeID;
  }
  /** @deprecated Use {@link SelectedMessageTypeID}. */
  public set selectedMessageTypeID(value: string | null) {
    this.SelectedMessageTypeID = value;
  }

  // Message state
  public FromAddress = '';

  /** @deprecated Use {@link FromAddress}. */
  public get fromAddress() {
    return this.FromAddress;
  }
  /** @deprecated Use {@link FromAddress}. */
  public set fromAddress(value) {
    this.FromAddress = value;
  }
  public Subject = '';

  /** @deprecated Use {@link Subject}. */
  public get subject() {
    return this.Subject;
  }
  /** @deprecated Use {@link Subject}. */
  public set subject(value) {
    this.Subject = value;
  }
  public body = '';

  // Audience state
  public AudienceSource: AudienceSource | null = null;

  /** @deprecated Use {@link AudienceSource}. */
  public get audienceSource(): AudienceSource | null {
    return this.AudienceSource;
  }
  /** @deprecated Use {@link AudienceSource}. */
  public set audienceSource(value: AudienceSource | null) {
    this.AudienceSource = value;
  }
  public RecipientField = '';

  /** @deprecated Use {@link RecipientField}. */
  public get recipientField() {
    return this.RecipientField;
  }
  /** @deprecated Use {@link RecipientField}. */
  public set recipientField(value) {
    this.RecipientField = value;
  }
  public AudienceSummary: AudienceSummary | null = null;

  /** @deprecated Use {@link AudienceSummary}. */
  public get audienceSummary(): AudienceSummary | null {
    return this.AudienceSummary;
  }
  /** @deprecated Use {@link AudienceSummary}. */
  public set audienceSummary(value: AudienceSummary | null) {
    this.AudienceSummary = value;
  }

  // Action IDs — looked up lazily on first use to avoid an extra RunView
  // on every page open. Cached for the session.
  private resolveAudienceActionID: string | null = null;
  private sendToAudienceActionID: string | null = null;

  public IsResolvingAudience = false;

  /** @deprecated Use {@link IsResolvingAudience}. */
  public get isResolvingAudience() {
    return this.IsResolvingAudience;
  }
  /** @deprecated Use {@link IsResolvingAudience}. */
  public set isResolvingAudience(value) {
    this.IsResolvingAudience = value;
  }
  public IsSending = false;

  /** @deprecated Use {@link IsSending}. */
  public get isSending() {
    return this.IsSending;
  }
  /** @deprecated Use {@link IsSending}. */
  public set isSending(value) {
    this.IsSending = value;
  }

  constructor(
    private cdr: ChangeDetectorRef,
    private notificationService: MJNotificationService,
  ) {
    super();
  }

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    const prefs = ReadUserJsonSetting<{ SelectedProviderID?: string | null }>(
      CommunicationsNewMessageResource.PREFS_SETTING,
      {},
      (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return {};
        const v = (raw as Record<string, unknown>)['SelectedProviderID'];
        return typeof v === 'string' && v.length > 0 ? { SelectedProviderID: v } : {};
      },
    );
    const params = this.GetQueryParams();
    this.applyQueryParams(params, prefs.SelectedProviderID ?? null);
    await this.loadChannelMetadata();
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(CommunicationsNewMessageResource.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params, null);
    this.cdr.detectChanges();
  }

  private applyQueryParams(params: Record<string, string>, fallbackProviderId: string | null): void {
    if ('providerId' in params) {
      this.SelectedProviderID = params['providerId'] || null;
    } else if (!this.SelectedProviderID && fallbackProviderId) {
      this.SelectedProviderID = fallbackProviderId;
    }
    if ('messageTypeId' in params) {
      this.SelectedMessageTypeID = params['messageTypeId'] || null;
    }
    if ('subject' in params) {
      this.Subject = params['subject'] ?? '';
    }
  }

  public get FilteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    if (!this.SelectedProviderID) return [];
    return this.MessageTypes.filter(
      (mt) => mt.CommunicationProviderID === this.SelectedProviderID,
    );
  }

  /** @deprecated Use {@link FilteredMessageTypes}. */
  public get filteredMessageTypes(): MJCommunicationProviderMessageTypeEntity[] {
    return this.FilteredMessageTypes;
  }

  public get SelectedProvider(): MJCommunicationProviderEntity | null {
    return this.Providers.find((p) => UUIDsEqual(p.ID, this.SelectedProviderID)) ?? null;
  }

  /** @deprecated Use {@link SelectedProvider}. */
  public get selectedProvider(): MJCommunicationProviderEntity | null {
    return this.SelectedProvider;
  }

  public get SelectedMessageType(): MJCommunicationProviderMessageTypeEntity | null {
    return this.MessageTypes.find((mt) => UUIDsEqual(mt.ID, this.SelectedMessageTypeID)) ?? null;
  }

  /** @deprecated Use {@link SelectedMessageType}. */
  public get selectedMessageType(): MJCommunicationProviderMessageTypeEntity | null {
    return this.SelectedMessageType;
  }

  public get CanPreview(): boolean {
    return !!this.AudienceSource && this.RecipientField.trim().length > 0;
  }

  /** @deprecated Use {@link CanPreview}. */
  public get canPreview(): boolean {
    return this.CanPreview;
  }

  public get CanSend(): boolean {
    return this.CanPreview
      && !!this.SelectedProviderID
      && !!this.SelectedMessageTypeID
      && this.FromAddress.trim().length > 0;
  }

  /** @deprecated Use {@link CanSend}. */
  public get canSend(): boolean {
    return this.CanSend;
  }

  public OnProviderChange(): void {
    this.SelectedMessageTypeID = null;
    WriteUserJsonSettingDebounced(CommunicationsNewMessageResource.PREFS_SETTING, {
      SelectedProviderID: this.SelectedProviderID,
    });
    this.UpdateQueryParams({
      providerId: this.SelectedProviderID,
      messageTypeId: null,
    });
  }

  /** @deprecated Use {@link OnProviderChange}. */
  public onProviderChange(): void {
    return this.OnProviderChange();
  }

  public OnAudienceSourceChange(source: AudienceSource | null): void {
    this.AudienceSource = source;
    this.AudienceSummary = null;
  }

  /** @deprecated Use {@link OnAudienceSourceChange}. */
  public onAudienceSourceChange(source: AudienceSource | null): void {
    return this.OnAudienceSourceChange(source);
  }

  /**
   * Preview the audience without sending — calls "Send To Audience" with
   * PreviewOnly=true. Surfaces the same total/will-receive/skipped tile
   * mockup 21 shows. Cheaper than `Resolve Audience` for our purposes
   * because it also evaluates the recipient-field skip rule.
   */
  public async OnPreviewAudience(): Promise<void> {
    if (!this.CanPreview) return;
    this.IsResolvingAudience = true;
    this.AudienceSummary = null;
    this.cdr.detectChanges();
    try {
      const actionID = await this.getSendToAudienceActionID();
      if (!actionID) {
        this.notificationService.CreateSimpleNotification(
          "Couldn't find the 'Send To Audience' action — make sure CodeGen has run.",
          'error', 5000,
        );
        return;
      }
      const result = await this.invokeAction(actionID, {
        Source: JSON.stringify(this.AudienceSource!),
        RecipientField: this.RecipientField.trim(),
        ProviderName: this.SelectedProvider?.Name ?? 'Preview',
        ProviderMessageTypeName: this.SelectedMessageType?.Name ?? 'Preview',
        From: this.FromAddress || 'preview@local',
        Subject: this.Subject,
        Body: this.body,
        PreviewOnly: 'true',
      });

      const data = this.parseResultData(result);
      this.AudienceSummary = {
        TotalAudienceSize: this.coerceNumber(data['TotalAudienceSize']),
        WillReceiveCount: this.coerceNumber(data['WillReceiveCount']),
        SkippedCount: this.coerceNumber(data['SkippedCount']),
        EntityName: this.AudienceSource ? this.describeSource(this.AudienceSource) : '',
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(`Preview failed: ${message}`, 'error', 5000);
    } finally {
      this.IsResolvingAudience = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnPreviewAudience}. */
  public async onPreviewAudience(): Promise<void> {
    return this.OnPreviewAudience();
  }

  public async OnSend(): Promise<void> {
    if (!this.CanSend) return;
    this.IsSending = true;
    this.cdr.detectChanges();
    try {
      const actionID = await this.getSendToAudienceActionID();
      if (!actionID) {
        this.notificationService.CreateSimpleNotification(
          "Couldn't find the 'Send To Audience' action — make sure CodeGen has run.",
          'error', 5000,
        );
        return;
      }
      const result = await this.invokeAction(actionID, {
        Source: JSON.stringify(this.AudienceSource!),
        RecipientField: this.RecipientField.trim(),
        ProviderName: this.SelectedProvider!.Name,
        ProviderMessageTypeName: this.SelectedMessageType!.Name,
        From: this.FromAddress,
        Subject: this.Subject,
        Body: this.body,
        PreviewOnly: 'false',
      });

      const data = this.parseResultData(result);
      const sent = this.coerceNumber(data['WillReceiveCount']) - this.coerceNumber(data['FailedCount']);
      const failed = this.coerceNumber(data['FailedCount']);
      const skipped = this.coerceNumber(data['SkippedCount']);
      const okOverall = (result.Success as boolean) === true && failed === 0;
      this.notificationService.CreateSimpleNotification(
        okOverall
          ? `Sent ${sent} message(s)${skipped > 0 ? ` (${skipped} skipped)` : ''}`
          : `Sent with errors: ${sent} sent, ${failed} failed, ${skipped} skipped`,
        okOverall ? 'success' : 'warning',
        okOverall ? 3000 : 7000,
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(`Send failed: ${message}`, 'error', 5000);
    } finally {
      this.IsSending = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnSend}. */
  public async onSend(): Promise<void> {
    return this.OnSend();
  }

  // -----------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------

  /**
   * One RunView pair on init: providers + their message types. Cached on
   * the component for the session — we don't go back to the DB on every
   * channel selection. Use RunViews (plural) so it's a single round trip.
   */
  private async loadChannelMetadata(): Promise<void> {
    this.LoadingProviders = true;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [providersResult, messageTypesResult] = await rv.RunViews([
        {
          EntityName: 'MJ: Communication Providers',
          ExtraFilter: "Status='Active'",
          OrderBy: 'Name',
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Communication Provider Message Types',
          ExtraFilter: "Status='Active'",
          OrderBy: 'Name',
          ResultType: 'simple',
        },
      ]);
      this.Providers = (providersResult.Success ? providersResult.Results ?? [] : []) as MJCommunicationProviderEntity[];
      this.MessageTypes = (messageTypesResult.Success ? messageTypesResult.Results ?? [] : []) as MJCommunicationProviderMessageTypeEntity[];
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.notificationService.CreateSimpleNotification(`Failed to load channels: ${message}`, 'error', 5000);
    } finally {
      this.LoadingProviders = false;
      this.cdr.detectChanges();
    }
  }

  private async getSendToAudienceActionID(): Promise<string | null> {
    if (this.sendToAudienceActionID) return this.sendToAudienceActionID;
    // Read from the cached ActionEngineBase singleton rather than a
    // fresh RunView. Config() is idempotent — short-circuits if the
    // engine has already loaded — so calling it on every Preview/Send
    // is effectively free after the first invocation.
    const engine = ActionEngineBase.Instance;
    await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    const match = engine.Actions?.find((a) => a.Name === 'Send To Audience');
    this.sendToAudienceActionID = match?.ID ?? null;
    return this.sendToAudienceActionID;
  }

  /**
   * Invoke an Action via the RunAction GraphQL mutation. Same pattern as
   * the Action Test Harness — kept inline here so the resource component
   * stays self-contained.
   */
  private async invokeAction(
    actionID: string,
    params: Record<string, string>,
  ): Promise<{ Success: boolean; Message: string; ResultCode: string; ResultData?: string }> {
    const provider = this.ProviderToUse as unknown as GraphQLDataProvider;
    const query = `
      mutation RunAction($input: RunActionInput!) {
        RunAction(input: $input) {
          Success
          Message
          ResultCode
          ResultData
        }
      }
    `;
    const actionParams = Object.entries(params).map(([Name, Value]) => ({
      Name, Value, Type: 'string',
    }));
    const variables = { input: { ActionID: actionID, Params: actionParams, SkipActionLog: false } };
    const gqlResult = await provider.ExecuteGQL(query, variables);
    if (!gqlResult?.RunAction) {
      throw new Error('RunAction returned no result');
    }
    return gqlResult.RunAction;
  }

  private parseResultData(result: { ResultData?: string }): Record<string, unknown> {
    if (!result.ResultData) return {};
    try {
      const parsed = JSON.parse(result.ResultData);
      // RunAction returns either an object or an array of {Name,Value}.
      if (Array.isArray(parsed)) {
        const out: Record<string, unknown> = {};
        for (const item of parsed) {
          if (item && typeof item === 'object' && 'Name' in item && 'Value' in item) {
            out[String((item as { Name: unknown }).Name)] = (item as { Value: unknown }).Value;
          }
        }
        return out;
      }
      return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  private coerceNumber(v: unknown): number {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') { const n = Number(v); return isNaN(n) ? 0 : n; }
    return 0;
  }

  private describeSource(s: AudienceSource): string {
    switch (s.kind) {
      case 'list': return 'List';
      case 'view': return 'User View';
      case 'adhoc': return s.entityName;
    }
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'New Communication'; }
  async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-pen-to-square'; }
}

/** Tree-shaking prevention */
export function LoadCommunicationsNewMessageResource() {}
