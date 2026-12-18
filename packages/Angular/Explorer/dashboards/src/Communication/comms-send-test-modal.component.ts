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
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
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

interface SimpleTemplateRow {
  ID: string;
  Name: string;
  Category: string | null;
}

type TestContentMode = 'template' | 'custom';
type PreviewTab = 'text' | 'html-rendered' | 'html-source';

const TEST_MESSAGE_CLASS_OPTIONS: ReadonlyArray<NonNullable<CommsSendTestMessageInput['MessageClass']>> = [
  'Transactional',
  'Operational',
  'Marketing',
];

@Component({
  selector: 'mj-comms-send-test-modal',
  standalone: true,
  imports: [FormsModule, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Open) {
      <div class="test-modal-backdrop" (click)="OnClose()">
        <div class="test-modal-dialog" (click)="$event.stopPropagation()" role="dialog" aria-modal="true" [attr.aria-label]="Title">
          <div class="test-modal-header">
            <div class="test-modal-title-group">
              <i class="fa-solid fa-paper-plane"></i>
              <div>
                <h3>{{ Title }}</h3>
                <p>Render, dry-run, or send a single test message to verify templates, credentials, and delivery.</p>
              </div>
            </div>
            <button type="button" mjButton variant="flat" size="sm" (click)="OnClose()" aria-label="Close test email dialog">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>

          <div class="test-modal-body">
            @if (IsLoadingMetadata) {
              <p class="test-muted-msg"><i class="fa-solid fa-spinner fa-spin"></i> Loading providers, senders, and templates…</p>
            } @else {
              <div class="test-grid-2">
                <label class="test-field">
                  <span>To Address *</span>
                  <input class="test-input" type="email" [(ngModel)]="ToAddress" placeholder="you@example.com" />
                </label>
                <label class="test-field">
                  <span>From Address *</span>
                  <input class="test-input" type="email" [(ngModel)]="FromAddress" placeholder="noreply@yourdomain.com" />
                </label>
              </div>

              <div class="test-grid-2">
                <label class="test-field">
                  <span>Sender (optional)</span>
                  <select class="test-select" [(ngModel)]="SelectedSenderId" (ngModelChange)="OnSenderChange()">
                    <option value="">(None — Direct Provider)</option>
                    @for (s of Senders; track s.ID) {
                      <option [value]="s.ID">{{ s.Name }}{{ s.FromEmail ? ' (' + s.FromEmail + ')' : '' }}</option>
                    }
                  </select>
                </label>
                <label class="test-field">
                  <span>Provider *</span>
                  <select class="test-select" [(ngModel)]="SelectedProviderId" (ngModelChange)="OnProviderChange()">
                    <option value="">Select a provider…</option>
                    @for (p of Providers; track p.ID) {
                      <option [value]="p.ID">{{ p.Name }}</option>
                    }
                  </select>
                </label>
              </div>

              <div class="test-grid-3">
                <label class="test-field">
                  <span>Message Type</span>
                  <select class="test-select" [(ngModel)]="SelectedMessageTypeId">
                    @for (mt of FilteredMessageTypes; track mt.ID) {
                      <option [value]="mt.ID">{{ mt.Name }}</option>
                    }
                  </select>
                </label>
                <label class="test-field">
                  <span>Credential (optional)</span>
                  <select class="test-select" [(ngModel)]="SelectedCredentialId">
                    <option value="">(Default / Environment)</option>
                    @for (c of Credentials; track c.ID) {
                      <option [value]="c.ID">{{ c.Name }}{{ c.IsActive ? '' : ' (Inactive)' }}</option>
                    }
                  </select>
                </label>
                <label class="test-field">
                  <span>Message Class</span>
                  <select class="test-select" [(ngModel)]="MessageClass">
                    @for (cls of MessageClassOptions; track cls) {
                      <option [value]="cls">{{ cls }}</option>
                    }
                  </select>
                </label>
              </div>

              <div class="test-mode-row">
                <div class="test-segmented" role="group" aria-label="Message content mode">
                  <button
                    type="button"
                    class="test-seg-btn"
                    [class.active]="ContentMode === 'custom'"
                    (click)="ContentMode = 'custom'"
                  >
                    <i class="fa-solid fa-pen"></i> Custom Message
                  </button>
                  <button
                    type="button"
                    class="test-seg-btn"
                    [class.active]="ContentMode === 'template'"
                    (click)="ContentMode = 'template'"
                  >
                    <i class="fa-solid fa-file-lines"></i> MJ Template
                  </button>
                </div>
                <label class="test-checkbox">
                  <input type="checkbox" [(ngModel)]="CheckComplianceGate" />
                  <span>Enforce compliance gate</span>
                </label>
              </div>

              @if (ContentMode === 'template') {
                <div class="test-grid-2">
                  <label class="test-field">
                    <span>Template *</span>
                    <select class="test-select" [(ngModel)]="SelectedTemplateId">
                      <option value="">Select a template…</option>
                      @for (tpl of Templates; track tpl.ID) {
                        <option [value]="tpl.ID">{{ tpl.Name }}{{ tpl.Category ? ' · ' + tpl.Category : '' }}</option>
                      }
                    </select>
                  </label>
                  <label class="test-field">
                    <span>Subject Override (optional)</span>
                    <input class="test-input" type="text" [(ngModel)]="Subject" placeholder="Uses template name if blank" />
                  </label>
                </div>
                <label class="test-field">
                  <span>Sample Merge Data (JSON)</span>
                  <textarea
                    class="test-textarea"
                    rows="3"
                    [(ngModel)]="TemplateDataJSON"
                    placeholder='{"FirstName": "Alex", "CompanyName": "Acme Corp"}'
                  ></textarea>
                </label>
              } @else {
                <label class="test-field">
                  <span>Subject *</span>
                  <input class="test-input" type="text" [(ngModel)]="Subject" placeholder="Test Email from MemberJunction" />
                </label>
                <div class="test-grid-2">
                  <label class="test-field">
                    <span>Plain-Text Body</span>
                    <textarea
                      class="test-textarea"
                      rows="5"
                      [(ngModel)]="Body"
                      placeholder="Hello from MemberJunction Communications!"
                    ></textarea>
                  </label>
                  <label class="test-field">
                    <span>HTML Body (optional)</span>
                    <textarea
                      class="test-textarea"
                      rows="5"
                      [(ngModel)]="HTMLBody"
                      placeholder="<p>Hello from <strong>MemberJunction</strong>!</p>"
                    ></textarea>
                  </label>
                </div>
              }

              @if (ErrorMessage) {
                <div class="test-alert test-alert--error">
                  <i class="fa-solid fa-triangle-exclamation"></i>
                  <span>{{ ErrorMessage }}</span>
                </div>
              }

              @if (LastResult) {
                <div
                  class="test-result-box"
                  [class.test-result-box--success]="LastResult.Success"
                  [class.test-result-box--error]="!LastResult.Success"
                >
                  <div class="test-result-header">
                    <div class="test-result-summary">
                      <i
                        class="fa-solid"
                        [class.fa-circle-check]="LastResult.Success && LastResult.Mode === 'Send'"
                        [class.fa-flask]="LastResult.Success && LastResult.Mode === 'DryRun'"
                        [class.fa-eye]="LastResult.Success && LastResult.Mode === 'Preview'"
                        [class.fa-circle-xmark]="!LastResult.Success"
                      ></i>
                      <strong>{{ ResultHeadline }}</strong>
                      @if (LastResult.ProviderName) {
                        <span class="test-meta-pill">{{ LastResult.ProviderName }}</span>
                      }
                      @if (LastResult.ProviderMessageID) {
                        <span class="test-meta-pill test-mono">Msg ID: {{ LastResult.ProviderMessageID }}</span>
                      }
                    </div>
                    @if (LastResult.CommunicationLogID) {
                      <button
                        type="button"
                        mjButton
                        variant="outline"
                        size="sm"
                        (click)="OpenCommunicationLog(LastResult.CommunicationLogID)"
                      >
                        <i class="fa-solid fa-arrow-up-right-from-square"></i> Open Log
                      </button>
                    }
                  </div>

                  @if (LastResult.ErrorMessage) {
                    <p class="test-error-detail">{{ LastResult.ErrorMessage }}</p>
                  }

                  @if (LastResult.RenderedSubject || LastResult.RenderedBody || LastResult.RenderedHTMLBody) {
                    <div class="test-preview-block">
                      <div class="test-preview-bar">
                        <span class="test-subject-line">
                          <strong>Subject:</strong> {{ LastResult.RenderedSubject || '(empty)' }}
                        </span>
                        <div class="test-segmented test-segmented--sm">
                          <button
                            type="button"
                            class="test-seg-btn"
                            [class.active]="ActivePreviewTab === 'text'"
                            (click)="ActivePreviewTab = 'text'"
                          >
                            Text
                          </button>
                          @if (LastResult.RenderedHTMLBody) {
                            <button
                              type="button"
                              class="test-seg-btn"
                              [class.active]="ActivePreviewTab === 'html-rendered'"
                              (click)="ActivePreviewTab = 'html-rendered'"
                            >
                              HTML Preview
                            </button>
                            <button
                              type="button"
                              class="test-seg-btn"
                              [class.active]="ActivePreviewTab === 'html-source'"
                              (click)="ActivePreviewTab = 'html-source'"
                            >
                              HTML Source
                            </button>
                          }
                        </div>
                      </div>
                      @if (ActivePreviewTab === 'text') {
                        <pre class="test-preview-pre">{{ LastResult.RenderedBody || '(no plain-text body)' }}</pre>
                      } @else if (ActivePreviewTab === 'html-rendered') {
                        <iframe
                          class="test-preview-html"
                          sandbox=""
                          title="Rendered HTML email preview"
                          [attr.srcdoc]="LastResult.RenderedHTMLBody">
                        </iframe>
                      } @else {
                        <pre class="test-preview-pre">{{ LastResult.RenderedHTMLBody }}</pre>
                      }
                    </div>
                  }
                </div>
              }
            }
          </div>

          <div class="test-modal-footer">
            <div class="test-footer-left">
              <button
                type="button"
                mjButton
                variant="outline"
                size="sm"
                [disabled]="!CanExecute || IsBusy"
                (click)="Execute('Preview')"
              >
                <i class="fa-solid fa-eye"></i> {{ BusyMode === 'Preview' ? 'Rendering…' : 'Preview Rendered' }}
              </button>
              <button
                type="button"
                mjButton
                variant="secondary"
                size="sm"
                [disabled]="!CanExecute || IsBusy"
                (click)="Execute('DryRun')"
              >
                <i class="fa-solid fa-flask"></i> {{ BusyMode === 'DryRun' ? 'Simulating…' : 'Run Dry-Run' }}
              </button>
            </div>
            <div class="test-footer-right">
              <button
                type="button"
                mjButton
                variant="primary"
                size="sm"
                [disabled]="!CanExecute || IsBusy"
                (click)="Execute('Send')"
              >
                <i class="fa-solid fa-paper-plane"></i> {{ BusyMode === 'Send' ? 'Sending…' : 'Send Test Email' }}
              </button>
              <button type="button" mjButton variant="flat" size="sm" (click)="OnClose()">
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    }
  `,
  styles: [`
    .test-modal-backdrop {
      position: fixed;
      inset: 0;
      background: var(--mj-bg-overlay);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      z-index: 1050;
    }
    .test-modal-dialog {
      width: 100%;
      max-width: 780px;
      max-height: 90vh;
      display: flex;
      flex-direction: column;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 12px;
      box-shadow: 0 16px 40px color-mix(in srgb, var(--mj-text-primary) 22%, transparent);
      overflow: hidden;
    }
    .test-modal-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 1rem;
      padding: 1rem 1.25rem;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
    }
    .test-modal-title-group {
      display: flex;
      align-items: flex-start;
      gap: 0.75rem;
      color: var(--mj-brand-primary);
    }
    .test-modal-title-group i {
      font-size: 1.125rem;
      margin-top: 0.15rem;
    }
    .test-modal-title-group h3 {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .test-modal-title-group p {
      margin: 0.2rem 0 0;
      font-size: 0.8125rem;
      color: var(--mj-text-muted);
    }
    .test-modal-body {
      padding: 1rem 1.25rem;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    .test-modal-footer {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.875rem 1.25rem;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
    }
    .test-footer-left,
    .test-footer-right {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .test-grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 0.75rem;
    }
    .test-grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 0.75rem;
    }
    .test-field {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
    }
    .test-field span {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .test-input,
    .test-select,
    .test-textarea {
      width: 100%;
      padding: 0.45rem 0.625rem;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font: inherit;
      font-size: 0.875rem;
    }
    .test-textarea {
      font-family: monospace;
      font-size: 0.8125rem;
      resize: vertical;
    }
    .test-mode-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding-top: 0.25rem;
    }
    .test-segmented {
      display: inline-flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      padding: 2px;
      background: var(--mj-bg-surface-sunken);
      gap: 2px;
    }
    .test-seg-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.35rem 0.65rem;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-secondary);
      font: inherit;
      font-size: 0.8125rem;
      font-weight: 500;
      cursor: pointer;
    }
    .test-segmented--sm .test-seg-btn {
      padding: 0.2rem 0.5rem;
      font-size: 0.75rem;
    }
    .test-seg-btn.active {
      background: var(--mj-bg-surface);
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .test-checkbox {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.8125rem;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .test-muted-msg {
      margin: 0.5rem 0;
      color: var(--mj-text-muted);
      font-size: 0.875rem;
    }
    .test-alert {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.625rem 0.875rem;
      border-radius: 8px;
      font-size: 0.8125rem;
    }
    .test-alert--error {
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }
    .test-result-box {
      border-radius: 8px;
      padding: 0.75rem 0.875rem;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .test-result-box--success {
      border-color: var(--mj-status-success-border);
      background: var(--mj-status-success-bg);
    }
    .test-result-box--error {
      border-color: var(--mj-status-error-border);
      background: var(--mj-status-error-bg);
    }
    .test-result-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    .test-result-summary {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.875rem;
      color: var(--mj-text-primary);
    }
    .test-meta-pill {
      padding: 0.125rem 0.5rem;
      border-radius: 999px;
      font-size: 0.75rem;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
    }
    .test-mono {
      font-family: monospace;
    }
    .test-error-detail {
      margin: 0.5rem 0 0;
      font-size: 0.8125rem;
      color: var(--mj-status-error-text);
    }
    .test-preview-block {
      margin-top: 0.75rem;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      background: var(--mj-bg-surface);
      overflow: hidden;
    }
    .test-preview-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.5rem 0.75rem;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      font-size: 0.8125rem;
    }
    .test-subject-line {
      color: var(--mj-text-primary);
    }
    .test-preview-pre {
      margin: 0;
      padding: 0.75rem;
      font-family: monospace;
      font-size: 0.8125rem;
      color: var(--mj-text-primary);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 220px;
      overflow-y: auto;
    }
    .test-preview-html {
      display: block;
      width: 100%;
      min-height: 220px;
      border: none;
      background: var(--mj-bg-surface);
    }
  `],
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
  public ActivePreviewTab: PreviewTab = 'text';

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
    if (!this.LastResult) return '';
    if (!this.LastResult.Success) {
      return this.LastResult.ComplianceBlocked ? 'Blocked by Compliance Gate' : 'Test Message Failed';
    }
    switch (this.LastResult.Mode) {
      case 'Preview':
        return 'Rendered Preview Ready';
      case 'DryRun':
        return 'Dry-Run Completed (No External Delivery)';
      case 'Send':
        return `Test Message Sent to ${this.LastResult.ToAddress ?? this.ToAddress}`;
    }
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
      const input: CommsSendTestMessageInput = {
        Mode: mode,
        ToAddress: this.ToAddress.trim(),
        FromAddress: this.FromAddress.trim(),
        MessageClass: this.MessageClass,
        CheckComplianceGate: this.CheckComplianceGate,
        ...(this.SelectedSenderId ? { SenderID: this.SelectedSenderId } : {}),
        ...(this.SelectedProviderId ? { ProviderID: this.SelectedProviderId } : {}),
        ...(this.SelectedMessageTypeId ? { ProviderMessageTypeID: this.SelectedMessageTypeId } : {}),
        ...(this.SelectedCredentialId ? { CredentialID: this.SelectedCredentialId } : {}),
      };

      if (this.ContentMode === 'template') {
        input.TemplateID = this.SelectedTemplateId;
        if (this.Subject.trim()) {
          input.Subject = this.Subject.trim();
        }
        if (this.TemplateDataJSON.trim()) {
          input.TemplateDataJSON = this.TemplateDataJSON.trim();
        }
      } else {
        input.Subject = this.Subject;
        input.Body = this.Body;
        if (this.HTMLBody.trim()) {
          input.HTMLBody = this.HTMLBody;
        }
      }

      const output = await ExecuteCommsRemoteOp<CommsSendTestMessageInput, CommsSendTestMessageOutput>(
        this.ProviderToUse,
        'Communications.SendTestMessage',
        input,
      );
      this.LastResult = output;
      this.ActivePreviewTab = output.RenderedHTMLBody ? 'html-rendered' : 'text';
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
