import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { GroupByUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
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
  MJCommunicationPreferenceEntity,
  MJCommunicationProviderEntity,
  MJCommunicationProviderMessageTypeEntity,
  MJCommunicationSenderEntity,
} from '@memberjunction/core-entities';
import { type IMetadataProvider, RunView } from '@memberjunction/core';
import { ActionEngineBase } from '@memberjunction/actions-base';
import type { AudienceSource } from '@memberjunction/lists-base';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ExecuteCommsRemoteOp, OpenCommsEntityRecord } from './compliance/communications-admin.types';

type MessageClassValue = NonNullable<MJCommunicationPreferenceEntity['MessageClass']>;
type EnforcementModeValue = MJCommunicationSenderEntity['EnforcementMode'];
type DeliveryGuaranteeOption = '' | NonNullable<MJCommunicationProviderEntity['DeliveryGuarantee']>;
type ContentMode = 'template' | 'custom';
type RecipientMode = 'audience' | 'single';
type TestPreviewTab = 'text' | 'html-rendered' | 'html-source';
type AudienceSkipReason = 'MISSING_RECIPIENT_FIELD' | 'INVALID_RECIPIENT_FIELD' | 'EXCLUDED_BY_SOURCE';

interface BaseMessageTypeRow {
  ID: string;
  Type: string;
}

interface SenderRow {
  ID: string;
  Name: string;
  FromEmail: string | null;
  FromName: string | null;
  FromPhone: string | null;
  EnforcementMode: EnforcementModeValue;
  CommunicationProviderID: string | null;
  IsDefault: boolean;
}

interface PreferenceRow {
  ID: string;
  Name: string;
  Category: string | null;
  MessageClass: MessageClassValue;
  CommunicationSenderID: string | null;
  DefaultState: MJCommunicationPreferenceEntity['DefaultState'];
}

interface TemplateRow {
  ID: string;
  Name: string;
  Description: string | null;
  Category: string | null;
}

interface TemplateContentRow {
  ID: string;
  TemplateID: string;
  TemplateText: string | null;
  Type: string | null;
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

const SAMPLE_MERGE_VALUES: Readonly<Record<string, string>> = {
  firstname: 'Alex',
  lastname: 'Rivera',
  fullname: 'Alex Rivera',
  name: 'Alex Rivera',
  email: 'alex.rivera@example.com',
  company: 'Acme Corp',
  unsubscribeurl: 'https://preferences.example.com/unsubscribe/sample',
  preferencecenterurl: 'https://preferences.example.com/manage/sample',
};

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
  template: `
    <mj-page-layout>
      <mj-page-header
        Title="New Message"
        Icon="fa-solid fa-paper-plane"
        Subtitle="Compose and dispatch via the compliance pipeline">
        <div actions class="header-actions-group">
          <button
            type="button"
            mjButton
            [variant]="IsDryRun ? 'primary' : 'outline'"
            size="sm"
            (click)="ToggleDryRun()"
            title="Simulate the compliance pipeline without sending to downstream providers">
            <i class="fa-solid" [class.fa-flask]="IsDryRun" [class.fa-shield-halved]="!IsDryRun"></i>
            <span>{{ IsDryRun ? 'Dry-Run: ON' : 'Dry-Run: OFF' }}</span>
          </button>
          <button
            type="button"
            mjButton
            variant="outline"
            size="sm"
            (click)="OnPreviewAudience()"
            [disabled]="!CanPreview || IsResolvingAudience || IsSending">
            @if (IsResolvingAudience) {
              <i class="fa-solid fa-spinner fa-spin"></i> {{ RecipientMode === 'single' ? 'Rendering…' : 'Running Pre-Flight…' }}
            } @else {
              <i class="fa-solid" [class.fa-eye]="RecipientMode === 'single'" [class.fa-clipboard-check]="RecipientMode === 'audience'"></i>
              {{ RecipientMode === 'single' ? 'Preview Rendered' : 'Run Compliance Pre-Flight' }}
            }
          </button>
          <button
            type="button"
            mjButton
            variant="primary"
            size="sm"
            (click)="OnSend()"
            [disabled]="!CanSend || IsResolvingAudience || IsSending">
            @if (IsSending) {
              <i class="fa-solid fa-spinner fa-spin"></i> {{ IsDryRun ? 'Simulating…' : 'Dispatching…' }}
            } @else {
              <i class="fa-solid" [class.fa-flask]="IsDryRun" [class.fa-paper-plane]="!IsDryRun"></i>
              {{ RecipientMode === 'single'
                ? (IsDryRun ? 'Run Test Dry-Run' : 'Send Test Email')
                : (IsDryRun ? 'Run Dry-Run' : 'Send Envelope') }}
            }
          </button>
        </div>
      </mj-page-header>

      <mj-page-body>
        @if (LastSendResult) {
          <div
            class="result-banner"
            [class.result-banner--success]="LastSendResult.Success && !LastSendResult.IsDryRun"
            [class.result-banner--info]="LastSendResult.Success && LastSendResult.IsDryRun"
            [class.result-banner--warning]="!LastSendResult.Success">
            <div class="result-banner-header">
              <div class="result-banner-title">
                <i
                  class="fa-solid"
                  [class.fa-circle-check]="LastSendResult.Success && !LastSendResult.IsDryRun"
                  [class.fa-flask]="LastSendResult.Success && LastSendResult.IsDryRun"
                  [class.fa-triangle-exclamation]="!LastSendResult.Success"></i>
                <span>{{ LastSendResult.Message }}</span>
              </div>
              <button
                type="button"
                mjButton
                variant="flat"
                size="sm"
                (click)="DismissSendResult()">
                <i class="fa-solid fa-xmark"></i>
              </button>
            </div>
            <div class="result-banner-metrics">
              @if (LastSendResult.IsDryRun) {
                <span class="result-pill">Dry-Run: <strong>{{ LastSendResult.DryRunCount }}</strong></span>
              } @else {
                <span class="result-pill">Queued/Sent: <strong>{{ LastSendResult.QueuedCount }}</strong></span>
              }
              <span class="result-pill">Blocked: <strong>{{ LastSendResult.BlockedCount }}</strong></span>
              <span class="result-pill">Deferred: <strong>{{ LastSendResult.DeferredCount }}</strong></span>
              <span class="result-pill">Excluded: <strong>{{ LastSendResult.ExcludedCount }}</strong></span>
              <span class="result-pill">Skipped: <strong>{{ LastSendResult.SkippedCount }}</strong></span>
              @if (LastSendResult.FailedCount > 0) {
                <span class="result-pill result-pill--error">Failed: <strong>{{ LastSendResult.FailedCount }}</strong></span>
              }
              @if (LastSendResult.CommunicationRunID) {
                <span class="result-pill result-pill--mono">
                  Run ID: <code>{{ LastSendResult.CommunicationRunID }}</code>
                </span>
              }
            </div>
          </div>
        }

        @if (LoadingProviders) {
          <div class="loading-wrap">
            <mj-loading text="Loading senders, channels, preferences, and templates..." size="small"></mj-loading>
          </div>
        } @else {
          <div class="composer-grid">
            <!-- Left column: Sender & Compliance Envelope + Message Content -->
            <div class="composer-main">
              <!-- Section 1: Sender & Compliance Envelope -->
              <div class="panel">
                <div class="panel-header">
                  <i class="fa-solid fa-shield-halved"></i>
                  <h3>1. Sender &amp; Compliance Envelope</h3>
                  <span class="pipeline-badge" [class.pipeline-badge--envelope]="IsEnvelopePipelineActive">
                    {{ IsEnvelopePipelineActive ? 'Compliance Pipeline' : 'Direct Provider' }}
                  </span>
                </div>
                <div class="panel-body">
                  <div class="field-row field-row--two">
                    <div class="field-group">
                      <label class="field-label">Sender</label>
                      <select
                        class="mj-input mj-select"
                        [(ngModel)]="SelectedSenderID"
                        (ngModelChange)="OnSenderChange()">
                        <option [ngValue]="null">(Direct Provider — No Sender)</option>
                        @for (s of Senders; track s.ID) {
                          <option [ngValue]="s.ID">
                            {{ s.Name }} ({{ s.EnforcementMode || 'Default' }}){{ s.IsDefault ? ' ★' : '' }}
                          </option>
                        }
                      </select>
                    </div>

                    <div class="field-group">
                      <label class="field-label">Message Class</label>
                      <div class="segmented-control" role="group" aria-label="Message Class">
                        @for (cls of MessageClassOptions; track cls) {
                          <button
                            type="button"
                            class="segmented-option"
                            [class.segmented-option--active]="MessageClass === cls"
                            (click)="OnMessageClassChange(cls)">
                            {{ cls }}
                          </button>
                        }
                      </div>
                    </div>
                  </div>

                  <div class="field-row field-row--two">
                    <div class="field-group">
                      <label class="field-label">Preference</label>
                      <select
                        class="mj-input mj-select"
                        [(ngModel)]="SelectedPreferenceID"
                        (ngModelChange)="OnPreferenceChange()"
                        [disabled]="MessageClass === 'Transactional'">
                        <option [ngValue]="null">
                          {{ MessageClass === 'Transactional' ? 'Not applicable (Transactional)' : 'None / Sender default…' }}
                        </option>
                        @for (pref of FilteredPreferences; track pref.ID) {
                          <option [ngValue]="pref.ID">
                            {{ pref.Name }}{{ pref.Category ? ' · ' + pref.Category : '' }} ({{ pref.DefaultState }})
                          </option>
                        }
                      </select>
                      @if (MessageClass === 'Transactional') {
                        <p class="field-hint">
                          Transactional messages bypass preference opt-in/out checks.
                        </p>
                      }
                    </div>

                    <div class="field-group">
                      <label class="field-label">From Address</label>
                      <input
                        class="mj-input"
                        type="text"
                        [(ngModel)]="FromAddress"
                        placeholder="sender@example.com" />
                    </div>
                  </div>

                  <div class="field-row field-row--two">
                    <div class="field-group">
                      <label class="field-label">Channel / Provider</label>
                      <select
                        class="mj-input mj-select"
                        [(ngModel)]="SelectedProviderID"
                        (ngModelChange)="OnProviderChange()">
                        <option [ngValue]="null">Select a provider…</option>
                        @for (p of Providers; track p.ID) {
                          <option [ngValue]="p.ID">{{ p.Name }}</option>
                        }
                      </select>
                    </div>

                    <div class="field-group">
                      <label class="field-label">Provider Message Type</label>
                      <select
                        class="mj-input mj-select"
                        [(ngModel)]="SelectedMessageTypeID"
                        (ngModelChange)="OnMessageTypeChange()"
                        [disabled]="FilteredMessageTypes.length === 0">
                        <option [ngValue]="null">
                          {{ FilteredMessageTypes.length === 0 ? 'Select a provider first…' : 'Select a message type…' }}
                        </option>
                        @for (mt of FilteredMessageTypes; track mt.ID) {
                          <option [ngValue]="mt.ID">{{ mt.Name }}</option>
                        }
                      </select>
                    </div>
                  </div>

                  <div class="field-row field-row--three">
                    <div class="field-group">
                      <label class="field-label">Schedule Send (Optional)</label>
                      <input
                        class="mj-input"
                        type="datetime-local"
                        [(ngModel)]="ScheduledAt" />
                    </div>

                    <div class="field-group">
                      <label class="field-label">Delivery Guarantee</label>
                      <select
                        class="mj-input mj-select"
                        [(ngModel)]="DeliveryGuarantee">
                        <option value="">Inherit from Sender / Provider</option>
                        <option value="At Most Once">At Most Once</option>
                        <option value="At Least Once">At Least Once</option>
                      </select>
                    </div>

                    <div class="field-group field-group--checkbox">
                      <label class="checkbox-label">
                        <input
                          type="checkbox"
                          [(ngModel)]="IsDryRun" />
                        <span>Dry-Run Simulation</span>
                      </label>
                      <p class="field-hint">
                        Evaluates all compliance gates and logs outcomes without calling the provider.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Section 2: Message Content -->
              <div class="panel">
                <div class="panel-header">
                  <i class="fa-solid fa-envelope-open-text"></i>
                  <h3>2. Message Content</h3>
                  <div class="segmented-control segmented-control--compact" role="group" aria-label="Content Mode">
                    <button
                      type="button"
                      class="segmented-option"
                      [class.segmented-option--active]="ContentMode === 'template'"
                      (click)="OnContentModeChange('template')">
                      <i class="fa-solid fa-file-lines"></i> MJ Template
                    </button>
                    <button
                      type="button"
                      class="segmented-option"
                      [class.segmented-option--active]="ContentMode === 'custom'"
                      (click)="OnContentModeChange('custom')">
                      <i class="fa-solid fa-pen"></i> Custom Body
                    </button>
                  </div>
                </div>
                <div class="panel-body">
                  @if (ContentMode === 'template') {
                    <div class="field-row field-row--two">
                      <div class="field-group">
                        <label class="field-label">MJ Template</label>
                        <select
                          class="mj-input mj-select"
                          [(ngModel)]="SelectedTemplateID"
                          (ngModelChange)="OnTemplateChange()">
                          <option [ngValue]="null">Select an active template…</option>
                          @for (tpl of Templates; track tpl.ID) {
                            <option [ngValue]="tpl.ID">
                              {{ tpl.Name }}{{ tpl.Category ? ' · ' + tpl.Category : '' }}
                            </option>
                          }
                        </select>
                      </div>

                      <div class="field-group">
                        <label class="field-label">Subject Override (Optional)</label>
                        <input
                          class="mj-input"
                          type="text"
                          [(ngModel)]="Subject"
                          placeholder="Leave blank or enter email subject…" />
                      </div>
                    </div>

                    @if (SelectedTemplate) {
                      <div class="compliance-token-row">
                        @if (TemplateMissingRequiredUnsubscribe) {
                          <span class="token-badge token-badge--warning">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                            Missing {{ '{{UnsubscribeUrl}}' }} — required for Marketing sends
                          </span>
                        } @else {
                          <span class="token-badge token-badge--success">
                            <i class="fa-solid fa-circle-check"></i>
                            {{ TemplateHasUnsubscribeToken ? 'Compliance tokens verified' : 'Valid for ' + MessageClass + ' sends' }}
                          </span>
                        }
                        @if (TemplateHasPreferenceCenterToken) {
                          <span class="token-badge token-badge--info">
                            <i class="fa-solid fa-sliders"></i>
                            {{ '{{PreferenceCenterUrl}}' }}
                          </span>
                        }
                      </div>

                      @if (SelectedTemplateVariables.length > 0) {
                        <div class="variables-row">
                          <span class="variables-label">Merge Tokens:</span>
                          @for (v of SelectedTemplateVariables; track v) {
                            <span class="variable-pill">{{ FormatMergeToken(v) }}</span>
                          }
                        </div>
                      }

                      <div class="template-preview-card">
                        <div class="template-preview-header">
                          <span><i class="fa-solid fa-eye"></i> Sample Rendered Preview (Text-Safe)</span>
                          <span class="template-preview-name">{{ SelectedTemplate.Name }}</span>
                        </div>
                        <pre class="template-preview-body">{{ RenderedTemplatePreview }}</pre>
                      </div>
                    } @else {
                      <div class="empty-template-hint">
                        <i class="fa-solid fa-file-lines"></i>
                        <span>Choose an active MJ Template above to inspect compliance tokens and sample output.</span>
                      </div>
                    }
                  } @else {
                    <div class="field-group">
                      <label class="field-label">Subject</label>
                      <input
                        class="mj-input"
                        type="text"
                        [(ngModel)]="Subject"
                        placeholder="Message subject" />
                    </div>

                    <div class="field-group field-group--spaced">
                      <label class="field-label">Body (Plain Text)</label>
                      <textarea
                        class="mj-input mj-textarea"
                        [(ngModel)]="Body"
                        rows="8"
                        placeholder="Hi {{ '{{FirstName}}' }},..."></textarea>
                    </div>

                    <div class="field-group field-group--spaced">
                      <label class="field-label">HTML Body (Optional)</label>
                      <textarea
                        class="mj-input mj-textarea"
                        [(ngModel)]="HTMLBody"
                        rows="6"
                        placeholder="<p>Hi {{ '{{FirstName}}' }}, ...</p>"></textarea>
                    </div>
                  }
                </div>
              </div>
            </div>

            <!-- Right column: Section 3 — Audience or Single / Test Email -->
            <div class="composer-side">
              <div class="panel">
                <div class="panel-header">
                  <i class="fa-solid" [class.fa-bullseye]="RecipientMode === 'audience'" [class.fa-envelope]="RecipientMode === 'single'"></i>
                  <h3>{{ RecipientMode === 'single' ? '3. Single / Test Recipient' : '3. Audience, Exclusions & Pre-Flight' }}</h3>
                  <div class="segmented-control segmented-control--compact" role="group" aria-label="Recipient Mode">
                    <button
                      type="button"
                      class="segmented-option"
                      [class.segmented-option--active]="RecipientMode === 'audience'"
                      (click)="OnRecipientModeChange('audience')">
                      <i class="fa-solid fa-users"></i> Audience
                    </button>
                    <button
                      type="button"
                      class="segmented-option"
                      [class.segmented-option--active]="RecipientMode === 'single'"
                      (click)="OnRecipientModeChange('single')">
                      <i class="fa-solid fa-flask"></i> Test Email
                    </button>
                  </div>
                </div>
                <div class="panel-body">
                  @if (RecipientMode === 'single') {
                    <div class="field-group">
                      <label class="field-label field-label--first">To Email Address *</label>
                      <input
                        class="mj-input"
                        type="email"
                        [(ngModel)]="SingleToAddress"
                        placeholder="you@example.com" />
                      <p class="field-hint">
                        Send a single test email directly (or preview the server-rendered template) without needing a saved List or View.
                      </p>
                    </div>

                    @if (ContentMode === 'template') {
                      <div class="field-group field-group--spaced">
                        <label class="field-label">Sample Merge Data (JSON)</label>
                        <textarea
                          class="mj-input mj-textarea"
                          rows="4"
                          [(ngModel)]="SingleTemplateDataJSON"
                          placeholder='{"FirstName": "Alex"}'></textarea>
                      </div>
                    }

                    <div class="field-group field-group--spaced">
                      <label class="checkbox-label">
                        <input
                          type="checkbox"
                          [(ngModel)]="SingleCheckComplianceGate" />
                        <span>Enforce compliance gate on test send</span>
                      </label>
                      <p class="field-hint">
                        Leave unchecked to test provider delivery even if the address is unsubscribed; check to test suppression blocking.
                      </p>
                    </div>

                    @if (LastTestResult) {
                      <div
                        class="single-test-result"
                        [class.single-test-result--success]="LastTestResult.Success"
                        [class.single-test-result--error]="!LastTestResult.Success">
                        <div class="single-test-result-header">
                          <div class="single-test-result-title">
                            <i
                              class="fa-solid"
                              [class.fa-circle-check]="LastTestResult.Success && LastTestResult.Mode === 'Send'"
                              [class.fa-flask]="LastTestResult.Success && LastTestResult.Mode === 'DryRun'"
                              [class.fa-eye]="LastTestResult.Success && LastTestResult.Mode === 'Preview'"
                              [class.fa-circle-xmark]="!LastTestResult.Success"></i>
                            <strong>{{ SingleTestResultHeadline }}</strong>
                          </div>
                          @if (LastTestResult.CommunicationLogID) {
                            <button
                              type="button"
                              mjButton
                              variant="outline"
                              size="sm"
                              (click)="OpenCommunicationLog(LastTestResult.CommunicationLogID)">
                              <i class="fa-solid fa-arrow-up-right-from-square"></i> Open Log
                            </button>
                          }
                        </div>

                        @if (LastTestResult.ProviderMessageID) {
                          <div class="field-hint">Provider Message ID: <code>{{ LastTestResult.ProviderMessageID }}</code></div>
                        }
                        @if (LastTestResult.ErrorMessage) {
                          <p class="single-test-error">{{ LastTestResult.ErrorMessage }}</p>
                        }

                        @if (LastTestResult.RenderedSubject || LastTestResult.RenderedBody || LastTestResult.RenderedHTMLBody) {
                          <div class="template-preview-card single-test-preview">
                            <div class="template-preview-header">
                              <span><strong>Subject:</strong> {{ LastTestResult.RenderedSubject || '(empty)' }}</span>
                              <div class="segmented-control segmented-control--compact">
                                <button
                                  type="button"
                                  class="segmented-option"
                                  [class.segmented-option--active]="ActiveTestPreviewTab === 'text'"
                                  (click)="ActiveTestPreviewTab = 'text'">
                                  Text
                                </button>
                                @if (LastTestResult.RenderedHTMLBody) {
                                  <button
                                    type="button"
                                    class="segmented-option"
                                    [class.segmented-option--active]="ActiveTestPreviewTab === 'html-rendered'"
                                    (click)="ActiveTestPreviewTab = 'html-rendered'">
                                    HTML
                                  </button>
                                  <button
                                    type="button"
                                    class="segmented-option"
                                    [class.segmented-option--active]="ActiveTestPreviewTab === 'html-source'"
                                    (click)="ActiveTestPreviewTab = 'html-source'">
                                    Source
                                  </button>
                                }
                              </div>
                            </div>
                            @if (ActiveTestPreviewTab === 'text') {
                              <pre class="template-preview-body">{{ LastTestResult.RenderedBody || '(no plain-text body)' }}</pre>
                            } @else if (ActiveTestPreviewTab === 'html-rendered') {
                              <iframe
                                class="single-test-html"
                                sandbox=""
                                title="Rendered HTML email preview"
                                [attr.srcdoc]="LastTestResult.RenderedHTMLBody">
                              </iframe>
                            } @else {
                              <pre class="template-preview-body">{{ LastTestResult.RenderedHTMLBody }}</pre>
                            }
                          </div>
                        }
                      </div>
                    }
                  } @else {
                  <label class="field-label field-label--first">Primary Audience Source</label>
                  <mj-audience-source-picker
                    [Provider]="ProviderToUse"
                    [Source]="AudienceSource"
                    (SourceChange)="OnAudienceSourceChange($event)">
                  </mj-audience-source-picker>

                  <!-- Exclusion Holdout Sources -->
                  <div class="exclusions-section">
                    <div class="exclusions-header">
                      <label class="field-label field-label--first">
                        Exclusion Holdouts ({{ ExcludeSources.length }})
                      </label>
                      <button
                        type="button"
                        mjButton
                        variant="outline"
                        size="sm"
                        (click)="ToggleAddExclusionPicker()">
                        <i class="fa-solid" [class.fa-minus]="ShowAddExclusionPicker" [class.fa-plus]="!ShowAddExclusionPicker"></i>
                        {{ ShowAddExclusionPicker ? 'Hide Picker' : 'Add Exclusion Holdout' }}
                      </button>
                    </div>

                    @if (ExcludeSources.length > 0) {
                      <div class="exclusion-chips">
                        @for (ex of ExcludeSources; track $index) {
                          <span class="exclusion-chip">
                            <i class="fa-solid fa-ban"></i>
                            <span>{{ DescribeExcludeSource(ex, $index) }}</span>
                            <button
                              type="button"
                              class="exclusion-chip-remove"
                              (click)="RemoveExcludeSource($index)"
                              aria-label="Remove exclusion holdout">
                              <i class="fa-solid fa-xmark"></i>
                            </button>
                          </span>
                        }
                      </div>
                    }

                    @if (ShowAddExclusionPicker) {
                      <div class="exclusion-picker-box">
                        <mj-audience-source-picker
                          [Provider]="ProviderToUse"
                          [Source]="PendingExcludeSource"
                          (SourceChange)="OnPendingExcludeSourceChange($event)">
                        </mj-audience-source-picker>
                        <div class="exclusion-picker-actions">
                          <button
                            type="button"
                            mjButton
                            variant="primary"
                            size="sm"
                            [disabled]="!PendingExcludeSource"
                            (click)="ConfirmAddExcludeSource()">
                            <i class="fa-solid fa-check"></i> Attach Exclusion
                          </button>
                          <button
                            type="button"
                            mjButton
                            variant="flat"
                            size="sm"
                            (click)="CancelAddExcludeSource()">
                            Cancel
                          </button>
                        </div>
                      </div>
                    }
                  </div>

                  <!-- Field Mapping -->
                  @if (AudienceSource) {
                    <div class="field-row field-row--two field-row--spaced">
                      <div class="field-group">
                        <label class="field-label">Recipient Field</label>
                        <input
                          class="mj-input"
                          type="text"
                          [(ngModel)]="RecipientField"
                          placeholder="e.g. Email" />
                      </div>
                      <div class="field-group">
                        <label class="field-label">Full Name Field</label>
                        <input
                          class="mj-input"
                          type="text"
                          [(ngModel)]="FullNameField"
                          placeholder="e.g. FullName" />
                      </div>
                    </div>
                    <p class="field-hint">
                      Recipient field carries the destination address; records without a value are skipped.
                    </p>
                  }

                  <!-- Pre-Flight Resolution & Gate Estimate -->
                  @if (AudienceSummary) {
                    <div class="preflight-panel">
                      <div class="preflight-header">
                        <i class="fa-solid fa-chart-simple"></i>
                        <span>Pre-Flight Estimate · {{ AudienceSummary.EntityName }}</span>
                      </div>

                      <div class="preflight-metrics">
                        <div class="metric-card">
                          <span class="metric-label">Source</span>
                          <span class="metric-value">{{ AudienceSummary.TotalAudienceSize }}</span>
                        </div>
                        <div class="metric-card metric-card--muted">
                          <span class="metric-label">Excluded</span>
                          <span class="metric-value">{{ AudienceSummary.ExcludedCount }}</span>
                        </div>
                        <div class="metric-card" [class.metric-card--warning]="AudienceSummary.SkippedCount > 0">
                          <span class="metric-label">Skipped</span>
                          <span class="metric-value">{{ AudienceSummary.SkippedCount }}</span>
                        </div>
                        <div class="metric-card metric-card--success">
                          <span class="metric-label">Will Receive</span>
                          <span class="metric-value">{{ AudienceSummary.WillReceiveCount }}</span>
                        </div>
                      </div>

                      @if (AudienceSummary.SkippedByReason.length > 0) {
                        <div class="skip-breakdown">
                          <div class="sub-heading">Skipped Breakdown</div>
                          @for (item of AudienceSummary.SkippedByReason; track item.Reason) {
                            <div class="skip-row">
                              <span class="skip-reason">{{ item.Label }}</span>
                              <span class="skip-count">{{ item.Count }}</span>
                            </div>
                          }
                        </div>
                      }

                      @if (AudienceSummary.PreviewRecipients.length > 0) {
                        <div class="preview-recipients">
                          <div class="sub-heading">
                            Sample Recipients (Masked · {{ AudienceSummary.PreviewRecipients.length }})
                          </div>
                          <div class="recipient-list">
                            @for (rec of AudienceSummary.PreviewRecipients; track rec.RecordID) {
                              <div class="recipient-row">
                                <span class="recipient-to">{{ rec.To }}</span>
                                @if (rec.FullName) {
                                  <span class="recipient-name">{{ rec.FullName }}</span>
                                }
                              </div>
                            }
                          </div>
                        </div>
                      }
                    </div>
                  }
                  }
                </div>
              </div>
            </div>
          </div>
        }
      </mj-page-body>
    </mj-page-layout>
  `,
  styles: [`
    .header-actions-group {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .loading-wrap {
      display: flex;
      justify-content: center;
      padding: 64px 0;
    }

    .result-banner {
      margin-bottom: 16px;
      padding: 12px 16px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .result-banner--success {
      border-color: var(--mj-status-success);
      background: color-mix(in srgb, var(--mj-status-success) 8%, var(--mj-bg-surface));
    }
    .result-banner--info {
      border-color: var(--mj-status-info);
      background: color-mix(in srgb, var(--mj-status-info) 8%, var(--mj-bg-surface));
    }
    .result-banner--warning {
      border-color: var(--mj-status-warning);
      background: color-mix(in srgb, var(--mj-status-warning) 8%, var(--mj-bg-surface));
    }
    .result-banner-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .result-banner-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .result-banner-metrics {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;
    }
    .result-pill {
      font-size: 12px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-secondary);
    }
    .result-pill--error {
      border-color: var(--mj-status-error);
      color: var(--mj-status-error-text);
    }
    .result-pill--mono code {
      font-size: 11px;
    }

    .composer-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.85fr);
      gap: 16px;
      align-items: start;
    }
    @media (max-width: 1100px) {
      .composer-grid { grid-template-columns: 1fr; }
    }
    .composer-main,
    .composer-side {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
    }

    .panel {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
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
    .panel-header i { color: var(--mj-brand-primary); }
    .panel-header h3 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      flex: 1;
    }
    .panel-body { padding: 16px; }

    .pipeline-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-default);
    }
    .pipeline-badge--envelope {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      border-color: color-mix(in srgb, var(--mj-brand-primary) 35%, var(--mj-border-default));
    }

    .field-row {
      display: grid;
      gap: 12px;
      margin-bottom: 12px;
    }
    .field-row:last-child { margin-bottom: 0; }
    .field-row--two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .field-row--three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .field-row--spaced { margin-top: 16px; }
    @media (max-width: 768px) {
      .field-row--two,
      .field-row--three { grid-template-columns: 1fr; }
    }

    .field-group { min-width: 0; }
    .field-group--spaced { margin-top: 12px; }
    .field-group--checkbox {
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      padding-top: 18px;
    }
    .checkbox-label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
      cursor: pointer;
    }

    .field-label {
      display: block;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      margin: 0 0 6px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .field-label--first { margin-top: 0; }
    .field-hint {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin: 5px 0 0;
      line-height: 1.4;
    }

    .segmented-control {
      display: inline-flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
      background: var(--mj-bg-surface-sunken);
      width: 100%;
    }
    .segmented-control--compact {
      width: auto;
    }
    .segmented-option {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .segmented-option:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .segmented-option--active {
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }
    .segmented-option--active:hover {
      background: var(--mj-brand-primary-hover);
      color: var(--mj-brand-on-primary);
    }

    .compliance-token-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 10px;
    }
    .token-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 500;
      border: 1px solid var(--mj-border-default);
    }
    .token-badge--success {
      background: color-mix(in srgb, var(--mj-status-success) 12%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-success) 40%, var(--mj-border-default));
      color: var(--mj-status-success-text);
    }
    .token-badge--warning {
      background: color-mix(in srgb, var(--mj-status-warning) 12%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-warning) 45%, var(--mj-border-default));
      color: var(--mj-status-warning-text);
    }
    .token-badge--info {
      background: color-mix(in srgb, var(--mj-status-info) 10%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-info) 35%, var(--mj-border-default));
      color: var(--mj-status-info-text);
    }

    .variables-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
    }
    .variables-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--mj-text-muted);
    }
    .variable-pill {
      font-family: monospace;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 4px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-primary);
    }

    .template-preview-card {
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      overflow: hidden;
      background: var(--mj-bg-surface-sunken);
    }
    .template-preview-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .template-preview-name {
      color: var(--mj-text-muted);
      font-weight: 500;
    }
    .template-preview-body {
      margin: 0;
      padding: 12px;
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--mj-text-primary);
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 220px;
      overflow-y: auto;
    }

    .empty-template-hint {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 16px;
      border-radius: 8px;
      border: 1px dashed var(--mj-border-strong);
      color: var(--mj-text-muted);
      font-size: 12.5px;
      background: var(--mj-bg-surface-card);
    }

    .exclusions-section {
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .exclusions-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .exclusion-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 10px;
    }
    .exclusion-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 999px;
      font-size: 11.5px;
      background: color-mix(in srgb, var(--mj-status-warning) 10%, var(--mj-bg-surface));
      border: 1px solid color-mix(in srgb, var(--mj-status-warning) 40%, var(--mj-border-default));
      color: var(--mj-status-warning-text);
    }
    .exclusion-chip-remove {
      border: none;
      background: transparent;
      color: inherit;
      cursor: pointer;
      padding: 0 2px;
      display: inline-flex;
      align-items: center;
    }
    .exclusion-picker-box {
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      margin-top: 8px;
    }
    .exclusion-picker-actions {
      display: flex;
      gap: 8px;
      margin-top: 10px;
    }

    .preflight-panel {
      margin-top: 18px;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .preflight-header {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-primary);
      margin-bottom: 10px;
    }
    .preflight-header i { color: var(--mj-brand-primary); }

    .preflight-metrics {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .metric-card {
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .metric-card--success {
      border-color: color-mix(in srgb, var(--mj-status-success) 40%, var(--mj-border-subtle));
      background: color-mix(in srgb, var(--mj-status-success) 8%, var(--mj-bg-surface));
    }
    .metric-card--warning {
      border-color: color-mix(in srgb, var(--mj-status-warning) 45%, var(--mj-border-subtle));
      background: color-mix(in srgb, var(--mj-status-warning) 8%, var(--mj-bg-surface));
    }
    .metric-card--muted {
      background: var(--mj-bg-surface-sunken);
    }
    .metric-label {
      font-size: 11px;
      color: var(--mj-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .metric-value {
      font-size: 18px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }
    .metric-card--success .metric-value { color: var(--mj-status-success-text); }
    .metric-card--warning .metric-value { color: var(--mj-status-warning-text); }

    .skip-breakdown,
    .preview-recipients {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .sub-heading {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      color: var(--mj-text-muted);
      margin-bottom: 6px;
    }
    .skip-row {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      padding: 3px 0;
      color: var(--mj-text-secondary);
    }
    .skip-count {
      font-weight: 600;
      color: var(--mj-status-warning-text);
    }
    .recipient-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 150px;
      overflow-y: auto;
    }
    .recipient-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      padding: 4px 8px;
      border-radius: 4px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-subtle);
    }
    .recipient-to {
      font-family: monospace;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .recipient-name {
      color: var(--mj-text-muted);
      white-space: nowrap;
    }
    .single-test-result {
      margin-top: 14px;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }
    .single-test-result--success {
      border-color: var(--mj-status-success-border);
      background: var(--mj-status-success-bg);
    }
    .single-test-result--error {
      border-color: var(--mj-status-error-border);
      background: var(--mj-status-error-bg);
    }
    .single-test-result-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .single-test-result-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      color: var(--mj-text-primary);
    }
    .single-test-error {
      margin: 6px 0 0;
      font-size: 12px;
      color: var(--mj-status-error-text);
    }
    .single-test-preview {
      margin-top: 10px;
    }
    .single-test-html {
      padding: 12px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
      max-height: 240px;
      overflow-y: auto;
    }
  `],
})
export class CommunicationsNewMessageResource extends BaseResourceComponent implements OnInit, OnDestroy {
  @Input() public override Provider: IMetadataProvider | null = null;
  private static readonly PREFS_SETTING = 'mj.communication.newMessage.prefs.v1';

  public readonly MessageClassOptions: readonly MessageClassValue[] = ['Marketing', 'Operational', 'Transactional'];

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

  public BaseMessageTypes: BaseMessageTypeRow[] = [];
  public Senders: SenderRow[] = [];
  public Preferences: PreferenceRow[] = [];
  public Templates: TemplateRow[] = [];
  public TemplateContents: TemplateContentRow[] = [];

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
  public ContentMode: ContentMode = 'custom';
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
  public SingleCheckComplianceGate = false;
  public LastTestResult: CommsSendTestMessageOutput | null = null;
  public ActiveTestPreviewTab: TestPreviewTab = 'text';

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
  private templateContentsByTemplate = new UUIDMap<TemplateContentRow[]>();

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
    this.applyQueryParams(params, {});
    this.cdr.detectChanges();
  }

  /**
   * Switches the composer to MJ Template mode and pre-selects the given template ID.
   * Called when handing off from the Templates tab ("Use in New Message →").
   */
  public ApplyTemplateSelection(templateId: string): void {
    if (!templateId) return;
    this.ContentMode = 'template';
    this.SelectedTemplateID = templateId;
    this.UpdateQueryParams({ templateId });
    this.cdr.detectChanges();
  }

  // -----------------------------------------------------------------
  // Computed getters
  // -----------------------------------------------------------------

  public get IsEnvelopePipelineActive(): boolean {
    return Boolean(
      this.SelectedSenderID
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

  public get SelectedTemplate(): TemplateRow | null {
    return this.Templates.find((t) => UUIDsEqual(t.ID, this.SelectedTemplateID)) ?? null;
  }

  public get SelectedTemplateContents(): TemplateContentRow[] {
    if (!this.SelectedTemplateID) return [];
    return this.templateContentsByTemplate.Get(this.SelectedTemplateID) ?? [];
  }

  public FormatMergeToken(name: string): string {
    return '{{' + name + '}}';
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
    return this.extractMergeVariables(this.SelectedTemplateContents);
  }

  public get RenderedTemplatePreview(): string {
    const primary = this.SelectedTemplateContents.find((c) => (c.TemplateText ?? '').trim().length > 0);
    if (!primary?.TemplateText) return '(No active content found for this template)';
    return this.renderSafeSamplePreview(primary.TemplateText);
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
      && this.FromAddress.trim().length > 0;
  }
  /** @deprecated Use {@link CanSend}. */
  public get canSend(): boolean { return this.CanSend; }

  public get SingleTestResultHeadline(): string {
    if (!this.LastTestResult) return '';
    if (!this.LastTestResult.Success) {
      return this.LastTestResult.ComplianceBlocked ? 'Blocked by Compliance Gate' : 'Test Send Failed';
    }
    switch (this.LastTestResult.Mode) {
      case 'Preview':
        return 'Server-Rendered Preview Ready';
      case 'DryRun':
        return 'Test Dry-Run Completed (No External Delivery)';
      case 'Send':
        return `Test Email Sent to ${this.LastTestResult.ToAddress ?? this.SingleToAddress}`;
    }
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

  public OnMessageClassChange(cls: MessageClassValue): void {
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

  public OnContentModeChange(mode: ContentMode): void {
    this.ContentMode = mode;
    if (mode === 'custom') {
      this.UpdateQueryParams({ templateId: null });
    } else if (this.SelectedTemplateID) {
      this.UpdateQueryParams({ templateId: this.SelectedTemplateID });
    }
  }

  public OnRecipientModeChange(mode: RecipientMode): void {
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
      const result = await this.invokeAction(actionID, this.buildActionParams(true));
      this.AudienceSummary = this.buildAudienceSummary(this.parseResultData(result));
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
      const result = await this.invokeAction(actionID, this.buildActionParams(false));
      const summary = this.buildSendResultSummary(result, this.parseResultData(result));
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
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const results = await rv.RunViews([
        { EntityName: 'MJ: Communication Providers', ExtraFilter: "Status='Active'", OrderBy: 'Name', ResultType: 'simple' },
        {
          EntityName: 'MJ: Communication Provider Message Types',
          ExtraFilter: "Status='Active'",
          OrderBy: 'Name',
          Fields: ['ID', 'Name', 'CommunicationProviderID', 'CommunicationBaseMessageTypeID'],
          ResultType: 'simple',
        },
        { EntityName: 'MJ: Communication Base Message Types', OrderBy: 'Type', Fields: ['ID', 'Type'], ResultType: 'simple' },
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
        {
          EntityName: 'MJ: Templates',
          ExtraFilter: 'IsActive = 1',
          OrderBy: 'Name ASC',
          Fields: ['ID', 'Name', 'Description', 'Category'],
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Template Contents',
          ExtraFilter: 'IsActive = 1',
          OrderBy: 'Priority ASC',
          Fields: ['ID', 'TemplateID', 'TemplateText', 'Type'],
          ResultType: 'simple',
        },
      ]);
      this.assignLoadedMetadata(results);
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

  private assignLoadedMetadata(results: Array<{ Success: boolean; Results: unknown[] }>): void {
    this.Providers = (results[0]?.Success ? results[0].Results ?? [] : []) as MJCommunicationProviderEntity[];
    this.MessageTypes = (results[1]?.Success ? results[1].Results ?? [] : []) as MJCommunicationProviderMessageTypeEntity[];
    this.BaseMessageTypes = (results[2]?.Success ? results[2].Results ?? [] : []) as BaseMessageTypeRow[];
    this.Senders = (results[3]?.Success ? results[3].Results ?? [] : []) as SenderRow[];
    this.Preferences = (results[4]?.Success ? results[4].Results ?? [] : []) as PreferenceRow[];
    this.Templates = (results[5]?.Success ? results[5].Results ?? [] : []) as TemplateRow[];
    this.TemplateContents = (results[6]?.Success ? results[6].Results ?? [] : []) as TemplateContentRow[];
    this.templateContentsByTemplate = GroupByUUID(this.TemplateContents, (c) => c.TemplateID);

    if (this.SelectedSender) {
      this.applySenderDefaults(this.SelectedSender);
    }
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
      const input: CommsSendTestMessageInput = {
        Mode: mode,
        ToAddress: this.SingleToAddress.trim(),
        MessageClass: this.MessageClass,
        CheckComplianceGate: this.SingleCheckComplianceGate,
        ...(this.SelectedSenderID ? { SenderID: this.SelectedSenderID } : {}),
        ...(this.SelectedProviderID ? { ProviderID: this.SelectedProviderID } : {}),
        ...(this.SelectedMessageTypeID ? { ProviderMessageTypeID: this.SelectedMessageTypeID } : {}),
        ...(this.FromAddress.trim() ? { FromAddress: this.FromAddress.trim() } : {}),
      };
      if (this.ContentMode === 'template' && this.SelectedTemplateID) {
        input.TemplateID = this.SelectedTemplateID;
        if (this.Subject.trim()) input.Subject = this.Subject.trim();
        if (this.SingleTemplateDataJSON.trim()) input.TemplateDataJSON = this.SingleTemplateDataJSON.trim();
      } else {
        input.Subject = this.Subject;
        input.Body = this.Body;
        if (this.HTMLBody.trim()) input.HTMLBody = this.HTMLBody;
      }

      const output = await ExecuteCommsRemoteOp<CommsSendTestMessageInput, CommsSendTestMessageOutput>(
        this.ProviderToUse,
        'Communications.SendTestMessage',
        input,
      );
      this.LastTestResult = output;
      this.ActiveTestPreviewTab = output.RenderedHTMLBody ? 'html-rendered' : 'text';
      if (output.Success) {
        if (mode !== 'Preview') {
          this.notificationService.CreateSimpleNotification(
            mode === 'DryRun'
              ? `Dry-run completed for ${output.ToAddress ?? this.SingleToAddress}.`
              : `Test email sent to ${output.ToAddress ?? this.SingleToAddress}.`,
            'success',
            NOTIFICATION_SUCCESS_DURATION_MS,
          );
        }
      } else {
        this.notificationService.CreateSimpleNotification(
          output.ErrorMessage || 'Test message failed.',
          'error',
          NOTIFICATION_ERROR_DURATION_MS,
        );
      }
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

  private canSendEnvelope(): boolean {
    const hasContent = this.ContentMode === 'template'
      ? !!this.SelectedTemplateID
      : (this.Body.trim().length > 0 || this.HTMLBody.trim().length > 0 || this.Subject.trim().length > 0);
    const hasSenderOrChannel = !!this.SelectedSenderID
      || (!!this.SelectedProviderID && !!this.SelectedMessageTypeID && this.FromAddress.trim().length > 0);
    return hasContent && hasSenderOrChannel && this.resolveChannelID() !== null;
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
    const emailChannel = this.BaseMessageTypes.find((b) => b.Type.toLowerCase() === 'email');
    return emailChannel?.ID ?? this.BaseMessageTypes[0]?.ID ?? null;
  }

  private buildActionParams(previewOnly: boolean): Record<string, string> {
    const params: Record<string, string> = {
      Source: JSON.stringify(this.AudienceSource!),
      RecipientField: this.RecipientField.trim(),
      PreviewOnly: String(previewOnly),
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
    params['MessageClass'] = this.MessageClass;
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
      MISSING_RECIPIENT_FIELD: `Missing ${this.RecipientField || 'recipient'}`,
      INVALID_RECIPIENT_FIELD: `Invalid ${this.RecipientField || 'recipient'}`,
    };
    const order: AudienceSkipReason[] = ['EXCLUDED_BY_SOURCE', 'MISSING_RECIPIENT_FIELD', 'INVALID_RECIPIENT_FIELD'];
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
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private extractMergeVariables(contents: TemplateContentRow[]): string[] {
    const found = new Set<string>();
    const tokenRegex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    for (const content of contents) {
      const text = content.TemplateText ?? '';
      let match: RegExpExecArray | null;
      while ((match = tokenRegex.exec(text)) !== null) {
        found.add(match[1]);
      }
    }
    return Array.from(found).sort();
  }

  private renderSafeSamplePreview(templateText: string): string {
    const plain = templateText
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return plain.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, token: string) => {
      const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
      return sample ?? `[${token}]`;
    });
  }

  private async getSendToAudienceActionID(): Promise<string | null> {
    if (this.sendToAudienceActionID) return this.sendToAudienceActionID;
    const engine = ActionEngineBase.Instance;
    await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    const match = engine.Actions?.find((a) => a.Name === 'Send To Audience');
    this.sendToAudienceActionID = match?.ID ?? null;
    return this.sendToAudienceActionID;
  }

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
    const actionParams = Object.entries(params).map(([Name, Value]) => ({ Name, Value, Type: 'string' }));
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
      const parsed = JSON.parse(result.ResultData) as unknown;
      if (Array.isArray(parsed)) {
        const out: Record<string, unknown> = {};
        for (const item of parsed) {
          if (item && typeof item === 'object' && 'Name' in item && 'Value' in item) {
            out[String((item as { Name: unknown }).Name)] = (item as { Value: unknown }).Value;
          }
        }
        return out;
      }
      return (parsed && typeof parsed === 'object') ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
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
