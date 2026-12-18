import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, HostListener } from '@angular/core';
import { ResourceData, MJCommunicationLogEntity, MJCommunicationActivityEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';

type LogStatus = MJCommunicationLogEntity['Status'];
type LogDirection = MJCommunicationLogEntity['Direction'];
type LogMessageClass = NonNullable<MJCommunicationLogEntity['MessageClass']>;
type ActivityEventType = MJCommunicationActivityEntity['EventType'];

type LogStatusFilter = '' | LogStatus;
type LogDirectionFilter = '' | LogDirection;
type LogMessageClassFilter = '' | LogMessageClass;
type LogDryRunFilter = '' | 'live' | 'dryrun';
type LogsViewMode = 'table' | 'threads';

interface LogsUserPrefs {
    StatusFilter?: LogStatusFilter;
    DirectionFilter?: LogDirectionFilter;
    MessageClassFilter?: LogMessageClassFilter;
    DryRunFilter?: LogDryRunFilter;
    ViewMode?: LogsViewMode;
}

interface ComplianceSummary {
    Label: string;
    Variant: 'allowed' | 'blocked' | 'shadow' | 'deferred' | 'verified' | 'neutral' | 'none';
    Icon: string;
}

interface ParsedComplianceDecision {
    IsJson: boolean;
    Decision: string | null;
    Reason: string | null;
    Detail: string | null;
    Channel: string | null;
    ProviderKey: string | null;
    SenderAuthVerified: boolean | null;
    PrettyJson: string;
}

interface LogThreadGroup {
    ThreadKey: string;
    Participant: string;
    Messages: MJCommunicationLogEntity[];
    LatestDate: Date | string;
    AuthVerified: boolean;
    CtiaKeywords: string[];
}

@RegisterClass(BaseResourceComponent, 'CommunicationLogsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-logs-resource',
    template: `
    <mj-page-layout>
      <mj-page-header Title="Logs" Icon="fa-solid fa-list-ul">
        <div actions>
          <mj-refresh-button [Loading]="IsLoading" (Clicked)="LoadData()"></mj-refresh-button>
        </div>
        <div toolbar>
          <mj-page-search
            AriaLabel="Search communication logs"
            Placeholder="Search recipient, sender, provider, thread, run, error..."
            [Value]="SearchText"
            (ValueChange)="OnSearchValue($event)">
          </mj-page-search>
          <mj-filter-popover
            [ActiveCount]="ActiveFilterCount"
            [ShowClearAll]="ActiveFilterCount > 0"
            (ClearAllRequested)="ResetFilters()">
            <mj-filter-panel
              [Fields]="FilterFields"
              [Values]="FilterValues"
              (ValuesChange)="OnFilterValuesChange($event)"
              (Reset)="ResetFilters()">
            </mj-filter-panel>
          </mj-filter-popover>
          <div class="view-mode-toggle" role="group" aria-label="Logs view mode">
            <button
              mjButton
              [Variant]="ViewMode === 'table' ? 'primary' : 'outline'"
              Size="sm"
              (click)="SetViewMode('table')">
              <i class="fa-solid fa-table-list"></i>
              <span>Table</span>
            </button>
            <button
              mjButton
              [Variant]="ViewMode === 'threads' ? 'primary' : 'outline'"
              Size="sm"
              (click)="SetViewMode('threads')">
              <i class="fa-solid fa-comments"></i>
              <span>Threads</span>
            </button>
          </div>
        </div>
      </mj-page-header>
      <mj-page-body [Flex]="true">
        @if (RunIdFilter) {
          <div class="run-filter-banner" role="status">
            <div class="run-filter-info">
              <i class="fa-solid fa-filter"></i>
              <span>Filtered to Run <code class="mono-id">#{{ShortId(RunIdFilter)}}</code></span>
            </div>
            <button mjButton Variant="flat" Size="sm" (click)="ClearRunFilter()">
              <i class="fa-solid fa-xmark"></i>
              <span>Clear</span>
            </button>
          </div>
        }

        <div class="logs-card">
          @if (ViewMode === 'table') {
            <div class="table-wrapper">
              <table class="log-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Direction</th>
                    <th>Recipient</th>
                    <th>Sender &amp; Class</th>
                    <th>Provider</th>
                    <th>Compliance</th>
                    <th>Run</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  @for (log of FilteredLogs; track log.ID) {
                    <tr
                      class="log-row"
                      tabindex="0"
                      [class.selected-row]="IsSelectedLog(log)"
                      (click)="OpenDetail(log)"
                      (keydown.enter)="OpenDetail(log)">
                      <td>
                        <div class="status-cell">
                          <span class="log-status-badge" [ngClass]="GetStatusClass(log.Status)">
                            <i [class]="GetStatusIcon(log.Status)"></i>
                            {{log.Status}}
                          </span>
                          @if (log.IsDryRun) {
                            <span class="dry-run-pill" title="Dry-run send — not delivered">
                              <i class="fa-solid fa-flask"></i>
                              Dry-Run
                            </span>
                          }
                        </div>
                      </td>
                      <td>
                        <span class="log-direction" [ngClass]="log.Direction.toLowerCase()">
                          <i [class]="log.Direction === 'Sending' ? 'fa-solid fa-paper-plane' : 'fa-solid fa-inbox'"></i>
                          {{log.Direction}}
                        </span>
                      </td>
                      <td>
                        @if (log.RecipientAddress) {
                          <span class="mono-address" [title]="log.RecipientAddress">{{log.RecipientAddress}}</span>
                        } @else {
                          <span class="muted-dash">&mdash;</span>
                        }
                      </td>
                      <td>
                        <div class="sender-cell">
                          @if (log.CommunicationSender || log.SenderAddress) {
                            <span class="sender-primary" [title]="log.CommunicationSender || log.SenderAddress || ''">
                              {{log.CommunicationSender || log.SenderAddress}}
                            </span>
                          } @else {
                            <span class="muted-dash">&mdash;</span>
                          }
                          @if (log.MessageClass) {
                            <span class="class-pill" [ngClass]="GetMessageClassStyle(log.MessageClass)">
                              {{log.MessageClass}}
                            </span>
                          }
                        </div>
                      </td>
                      <td>
                        <div class="provider-cell">
                          <span class="log-provider-badge">
                            <i [class]="GetProviderIcon(log.CommunicationProvider ?? '') + ' ' + GetProviderColorClass(log.CommunicationProvider ?? '')"></i>
                            {{log.CommunicationProvider || 'Unknown'}}
                          </span>
                          @if (log.CommunicationProviderMessageType) {
                            <span class="provider-type-sub">{{log.CommunicationProviderMessageType}}</span>
                          }
                        </div>
                      </td>
                      <td>
                        @let compliance = GetComplianceSummary(log.ComplianceDecision);
                        @if (compliance.Variant !== 'none') {
                          <span class="compliance-pill" [ngClass]="'compliance-' + compliance.Variant">
                            <i [class]="compliance.Icon"></i>
                            {{compliance.Label}}
                          </span>
                        } @else {
                          <span class="muted-dash">&mdash;</span>
                        }
                      </td>
                      <td>
                        @if (log.CommunicationRunID) {
                          <button
                            type="button"
                            class="run-chip"
                            [title]="'Filter to Run ' + log.CommunicationRunID"
                            (click)="OnRunChipClick($event, log.CommunicationRunID)">
                            #{{ShortId(log.CommunicationRunID)}}
                          </button>
                        } @else {
                          <span class="muted-dash">&mdash;</span>
                        }
                      </td>
                      <td>
                        <div class="date-cell">
                          <span>{{log.MessageDate | date:'medium'}}</span>
                          @if (log.ScheduledAt) {
                            <span class="scheduled-sub" [title]="'Scheduled for ' + (log.ScheduledAt | date:'medium')">
                              <i class="fa-solid fa-clock"></i>
                              {{log.ScheduledAt | date:'short'}}
                            </span>
                          }
                        </div>
                      </td>
                    </tr>
                  }
                  @if (FilteredLogs.length === 0 && !IsLoading) {
                    <tr>
                      <td colspan="8" class="no-data">
                        <mj-empty-state Variant="no-results" Icon="fa-solid fa-inbox"
                          Title="No logs found matching your criteria" />
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <div class="threads-wrapper">
              @if (ThreadGroups.length === 0 && UnthreadedLogs.length === 0 && !IsLoading) {
                <mj-empty-state Variant="no-results" Icon="fa-solid fa-comments"
                  Title="No threads found matching your criteria" />
              }

              @for (thread of ThreadGroups; track thread.ThreadKey) {
                <section class="thread-card">
                  <header class="thread-header">
                    <div class="thread-identity">
                      <span class="thread-key-label" [title]="thread.ThreadKey">
                        <i class="fa-solid fa-comments"></i>
                        <code class="mono-id">{{thread.ThreadKey}}</code>
                      </span>
                      <span class="thread-participant" [title]="thread.Participant">{{thread.Participant}}</span>
                    </div>
                    <div class="thread-badges">
                      @if (thread.AuthVerified) {
                        <span class="thread-badge auth-verified" title="Inbound SPF/DKIM/DMARC sender authentication verified">
                          <i class="fa-solid fa-shield-halved"></i>
                          SPF/DKIM/DMARC Verified
                        </span>
                      }
                      @for (kw of thread.CtiaKeywords; track kw) {
                        <span class="thread-badge ctia-badge" [title]="'CTIA compliance keyword detected: ' + kw">
                          <i class="fa-solid fa-triangle-exclamation"></i>
                          CTIA: {{kw}}
                        </span>
                      }
                      <span class="thread-count-pill">
                        {{thread.Messages.length}} {{thread.Messages.length === 1 ? 'message' : 'messages'}}
                      </span>
                      <span class="thread-latest-date">{{thread.LatestDate | date:'short'}}</span>
                    </div>
                  </header>
                  <div class="thread-messages">
                    @for (msg of thread.Messages; track msg.ID) {
                      <div
                        class="thread-message"
                        tabindex="0"
                        [class.inbound]="msg.Direction === 'Receiving'"
                        [class.outbound]="msg.Direction === 'Sending'"
                        [class.selected-row]="IsSelectedLog(msg)"
                        (click)="OpenDetail(msg)"
                        (keydown.enter)="OpenDetail(msg)">
                        <div class="thread-message-top">
                          <span class="log-direction" [ngClass]="msg.Direction.toLowerCase()">
                            <i [class]="msg.Direction === 'Sending' ? 'fa-solid fa-paper-plane' : 'fa-solid fa-inbox'"></i>
                            {{msg.Direction}}
                          </span>
                          <span class="log-status-badge" [ngClass]="GetStatusClass(msg.Status)">
                            <i [class]="GetStatusIcon(msg.Status)"></i>
                            {{msg.Status}}
                          </span>
                          @if (msg.IsDryRun) {
                            <span class="dry-run-pill">
                              <i class="fa-solid fa-flask"></i>
                              Dry-Run
                            </span>
                          }
                          @let msgCompliance = GetComplianceSummary(msg.ComplianceDecision);
                          @if (msgCompliance.Variant !== 'none') {
                            <span class="compliance-pill" [ngClass]="'compliance-' + msgCompliance.Variant">
                              <i [class]="msgCompliance.Icon"></i>
                              {{msgCompliance.Label}}
                            </span>
                          }
                          <span class="thread-msg-date">{{msg.MessageDate | date:'medium'}}</span>
                        </div>
                        <div class="thread-message-meta">
                          @if (msg.Direction === 'Receiving') {
                            <span>From: <code class="mono-id">{{msg.SenderAddress || '—'}}</code></span>
                            <span>To: <code class="mono-id">{{msg.RecipientAddress || '—'}}</code></span>
                          } @else {
                            <span>To: <code class="mono-id">{{msg.RecipientAddress || '—'}}</code></span>
                            @if (msg.CommunicationSender) {
                              <span>Sender: {{msg.CommunicationSender}}</span>
                            }
                          }
                          <span class="log-provider-badge compact">
                            <i [class]="GetProviderIcon(msg.CommunicationProvider ?? '') + ' ' + GetProviderColorClass(msg.CommunicationProvider ?? '')"></i>
                            {{msg.CommunicationProvider || 'Unknown'}}
                            @if (msg.CommunicationProviderMessageType) {
                              <span class="provider-type-inline">&middot; {{msg.CommunicationProviderMessageType}}</span>
                            }
                          </span>
                        </div>
                        @if (msg.ErrorMessage) {
                          <div class="thread-message-error">{{msg.ErrorMessage}}</div>
                        }
                      </div>
                    }
                  </div>
                </section>
              }

              @if (UnthreadedLogs.length > 0) {
                <section class="unthreaded-section">
                  <div class="unthreaded-header">
                    <i class="fa-solid fa-envelope"></i>
                    <span>Unthreaded Messages ({{UnthreadedLogs.length}})</span>
                  </div>
                  <div class="thread-messages">
                    @for (msg of UnthreadedLogs; track msg.ID) {
                      <div
                        class="thread-message"
                        tabindex="0"
                        [class.inbound]="msg.Direction === 'Receiving'"
                        [class.outbound]="msg.Direction === 'Sending'"
                        [class.selected-row]="IsSelectedLog(msg)"
                        (click)="OpenDetail(msg)"
                        (keydown.enter)="OpenDetail(msg)">
                        <div class="thread-message-top">
                          <span class="log-direction" [ngClass]="msg.Direction.toLowerCase()">
                            <i [class]="msg.Direction === 'Sending' ? 'fa-solid fa-paper-plane' : 'fa-solid fa-inbox'"></i>
                            {{msg.Direction}}
                          </span>
                          <span class="log-status-badge" [ngClass]="GetStatusClass(msg.Status)">
                            <i [class]="GetStatusIcon(msg.Status)"></i>
                            {{msg.Status}}
                          </span>
                          @if (msg.IsDryRun) {
                            <span class="dry-run-pill">
                              <i class="fa-solid fa-flask"></i>
                              Dry-Run
                            </span>
                          }
                          @if (msg.MessageClass) {
                            <span class="class-pill" [ngClass]="GetMessageClassStyle(msg.MessageClass)">
                              {{msg.MessageClass}}
                            </span>
                          }
                          <span class="thread-msg-date">{{msg.MessageDate | date:'medium'}}</span>
                        </div>
                        <div class="thread-message-meta">
                          <span>Recipient: <code class="mono-id">{{msg.RecipientAddress || '—'}}</code></span>
                          @if (msg.CommunicationSender || msg.SenderAddress) {
                            <span>Sender: {{msg.CommunicationSender || msg.SenderAddress}}</span>
                          }
                          <span class="log-provider-badge compact">
                            <i [class]="GetProviderIcon(msg.CommunicationProvider ?? '') + ' ' + GetProviderColorClass(msg.CommunicationProvider ?? '')"></i>
                            {{msg.CommunicationProvider || 'Unknown'}}
                          </span>
                        </div>
                      </div>
                    }
                  </div>
                </section>
              }
            </div>
          }

          @if (Logs.length > 0) {
            <div class="pagination-footer">
              <span class="pagination-summary">
                Showing {{FilteredLogs.length}} matching
                @if (TotalRowCount > 0) {
                  <span>&middot; {{Logs.length}} of {{TotalRowCount}} loaded</span>
                }
              </span>
              @if (HasMoreLogs) {
                <button mjButton Variant="outline" Size="sm" [disabled]="IsLoadingMore" (click)="LoadMore()">
                  @if (IsLoadingMore) {
                    <i class="fa-solid fa-spinner fa-spin"></i>
                    <span>Loading...</span>
                  } @else {
                    <i class="fa-solid fa-angles-down"></i>
                    <span>Load More</span>
                  }
                </button>
              }
            </div>
          }
        </div>
      </mj-page-body>
    </mj-page-layout>

    @if (SelectedLog) {
      <div class="drawer-backdrop" (click)="CloseDetail()"></div>
      <aside class="detail-drawer" role="dialog" aria-modal="true" aria-label="Communication log details">
        <header class="drawer-header">
          <div class="drawer-title-group">
            <h2 class="drawer-title" [title]="SelectedLog.RecipientAddress || SelectedLog.SenderAddress || SelectedLog.ID">
              {{SelectedLog.RecipientAddress || SelectedLog.SenderAddress || 'Communication Log'}}
            </h2>
            <div class="drawer-badges">
              <span class="log-status-badge" [ngClass]="GetStatusClass(SelectedLog.Status)">
                <i [class]="GetStatusIcon(SelectedLog.Status)"></i>
                {{SelectedLog.Status}}
              </span>
              @if (SelectedLog.IsDryRun) {
                <span class="dry-run-pill">
                  <i class="fa-solid fa-flask"></i>
                  Dry-Run
                </span>
              }
            </div>
          </div>
          <div class="drawer-header-actions">
            <button mjButton Variant="outline" Size="sm" (click)="OpenLogRecord(SelectedLog)">
              <i class="fa-solid fa-arrow-up-right-from-square"></i>
              <span>Open Record</span>
            </button>
            <button mjButton Variant="icon" Size="sm" AriaLabel="Close log details" (click)="CloseDetail()">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </header>

        <div class="drawer-body">
          @if (SelectedErrorMessage) {
            <div class="drawer-error-callout" role="alert">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <div class="callout-content">
                <div class="callout-title">Error</div>
                <div class="callout-text">{{SelectedErrorMessage}}</div>
              </div>
            </div>
          }

          <section class="drawer-section">
            <h3 class="drawer-section-title">Metadata</h3>
            <dl class="meta-grid">
              <div class="meta-item">
                <dt>Direction</dt>
                <dd>
                  <span class="log-direction" [ngClass]="SelectedLog.Direction.toLowerCase()">
                    <i [class]="SelectedLog.Direction === 'Sending' ? 'fa-solid fa-paper-plane' : 'fa-solid fa-inbox'"></i>
                    {{SelectedLog.Direction}}
                  </span>
                </dd>
              </div>
              <div class="meta-item">
                <dt>Message Date</dt>
                <dd>{{SelectedLog.MessageDate | date:'medium'}}</dd>
              </div>
              <div class="meta-item">
                <dt>Sender</dt>
                <dd>{{SelectedLog.CommunicationSender || SelectedLog.SenderAddress || '—'}}</dd>
              </div>
              <div class="meta-item">
                <dt>Preference</dt>
                <dd>{{SelectedLog.CommunicationPreference || '—'}}</dd>
              </div>
              <div class="meta-item">
                <dt>Message Class</dt>
                <dd>
                  @if (SelectedLog.MessageClass) {
                    <span class="class-pill" [ngClass]="GetMessageClassStyle(SelectedLog.MessageClass)">
                      {{SelectedLog.MessageClass}}
                    </span>
                  } @else {
                    <span class="muted-dash">&mdash;</span>
                  }
                </dd>
              </div>
              <div class="meta-item">
                <dt>Provider</dt>
                <dd>
                  <span class="log-provider-badge compact">
                    <i [class]="GetProviderIcon(SelectedLog.CommunicationProvider ?? '') + ' ' + GetProviderColorClass(SelectedLog.CommunicationProvider ?? '')"></i>
                    {{SelectedLog.CommunicationProvider || '—'}}
                  </span>
                  @if (SelectedLog.CommunicationProviderMessageType) {
                    <span class="meta-sub">{{SelectedLog.CommunicationProviderMessageType}}</span>
                  }
                </dd>
              </div>
              <div class="meta-item">
                <dt>Provider Message ID</dt>
                <dd class="mono-wrap">{{SelectedLog.ProviderMessageID || '—'}}</dd>
              </div>
              <div class="meta-item">
                <dt>External Thread Key</dt>
                <dd class="mono-wrap">{{SelectedLog.ExternalThreadKey || '—'}}</dd>
              </div>
              <div class="meta-item">
                <dt>Communication Run</dt>
                <dd>
                  @if (SelectedLog.CommunicationRunID) {
                    <button
                      type="button"
                      class="run-chip"
                      (click)="FilterToRunFromDrawer(SelectedLog.CommunicationRunID)">
                      #{{ShortId(SelectedLog.CommunicationRunID)}}
                    </button>
                  } @else {
                    <span class="muted-dash">&mdash;</span>
                  }
                </dd>
              </div>
              <div class="meta-item">
                <dt>Scheduled At</dt>
                <dd>{{SelectedLog.ScheduledAt ? (SelectedLog.ScheduledAt | date:'medium') : '—'}}</dd>
              </div>
              <div class="meta-item full-span">
                <dt>Linked Entity / Record</dt>
                <dd class="mono-wrap">
                  @if (SelectedLog.Entity || SelectedLog.RecordID) {
                    {{SelectedLog.Entity || 'Entity'}} &middot; {{SelectedLog.RecordID || '—'}}
                  } @else {
                    <span class="muted-dash">&mdash;</span>
                  }
                </dd>
              </div>
            </dl>
          </section>

          @if (IsLoadingDetail) {
            <div class="drawer-loading">
              <i class="fa-solid fa-spinner fa-spin"></i>
              <span>Loading message details &amp; activity timeline...</span>
            </div>
          } @else if (DetailError) {
            <div class="drawer-error-callout" role="alert">
              <i class="fa-solid fa-circle-xmark"></i>
              <div class="callout-content">{{DetailError}}</div>
            </div>
          }

          @let parsedDecision = SelectedComplianceDecision;
          @if (parsedDecision) {
            <section class="drawer-section">
              <div class="drawer-section-header">
                <h3 class="drawer-section-title">Compliance Decision</h3>
                @if (parsedDecision.IsJson) {
                  <button mjButton Variant="flat" Size="sm" (click)="ShowComplianceRawJson = !ShowComplianceRawJson">
                    <i [class]="ShowComplianceRawJson ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right'"></i>
                    <span>{{ShowComplianceRawJson ? 'Hide JSON' : 'Raw JSON'}}</span>
                  </button>
                }
              </div>
              <div class="compliance-card">
                @if (parsedDecision.IsJson) {
                  <div class="compliance-fields">
                    @if (parsedDecision.Decision) {
                      <div class="compliance-row">
                        <span class="compliance-label">Decision</span>
                        <span class="compliance-value strong">{{parsedDecision.Decision}}</span>
                      </div>
                    }
                    @if (parsedDecision.Reason) {
                      <div class="compliance-row">
                        <span class="compliance-label">Reason</span>
                        <span class="compliance-value">{{parsedDecision.Reason}}</span>
                      </div>
                    }
                    @if (parsedDecision.Detail) {
                      <div class="compliance-row">
                        <span class="compliance-label">Detail</span>
                        <span class="compliance-value">{{parsedDecision.Detail}}</span>
                      </div>
                    }
                    @if (parsedDecision.SenderAuthVerified !== null) {
                      <div class="compliance-row">
                        <span class="compliance-label">Sender Auth</span>
                        <span class="compliance-value">
                          {{parsedDecision.SenderAuthVerified ? 'Verified (SPF/DKIM/DMARC)' : 'Not Verified'}}
                        </span>
                      </div>
                    }
                    @if (parsedDecision.Channel) {
                      <div class="compliance-row">
                        <span class="compliance-label">Channel</span>
                        <span class="compliance-value">{{parsedDecision.Channel}}</span>
                      </div>
                    }
                  </div>
                  @if (ShowComplianceRawJson || (!parsedDecision.Decision && !parsedDecision.Reason && !parsedDecision.Detail && parsedDecision.SenderAuthVerified === null)) {
                    <pre class="code-block">{{parsedDecision.PrettyJson}}</pre>
                  }
                } @else {
                  <pre class="code-block">{{parsedDecision.PrettyJson}}</pre>
                }
              </div>
            </section>
          }

          <section class="drawer-section">
            <h3 class="drawer-section-title">
              Activity Timeline
              @if (SelectedLogActivities.length > 0) {
                <span class="section-count">({{SelectedLogActivities.length}})</span>
              }
            </h3>
            @if (SelectedLogActivities.length === 0 && !IsLoadingDetail) {
              <p class="drawer-muted-note">No delivery or engagement activity events recorded for this message.</p>
            } @else {
              <ol class="activity-timeline">
                @for (activity of SelectedLogActivities; track activity.ID) {
                  <li class="activity-item">
                    <span class="activity-dot" [ngClass]="GetActivityToneClass(activity.EventType)">
                      <i [class]="GetActivityIcon(activity.EventType)"></i>
                    </span>
                    <div class="activity-content">
                      <div class="activity-top">
                        <span class="activity-type">{{activity.EventType}}</span>
                        @if (activity.IsMachineEvent) {
                          <span class="machine-badge" title="Automated proxy or scanner event">
                            <i class="fa-solid fa-robot"></i>
                            Machine
                          </span>
                        }
                        <span class="activity-time">{{activity.OccurredAt | date:'medium'}}</span>
                      </div>
                      @if (activity.CommunicationProvider) {
                        <div class="activity-meta">{{activity.CommunicationProvider}}</div>
                      }
                      @if (activity.BounceCode || activity.BounceReason) {
                        <div class="activity-bounce">
                          @if (activity.BounceCode) {
                            <code class="mono-id">{{activity.BounceCode}}</code>
                          }
                          <span>{{activity.BounceReason}}</span>
                        </div>
                      }
                      @if (activity.TargetURL) {
                        <div class="activity-url" [title]="activity.TargetURL">
                          <i class="fa-solid fa-link"></i>
                          <span>{{activity.TargetURL}}</span>
                        </div>
                      }
                    </div>
                  </li>
                }
              </ol>
            }
          </section>

          @if (FormattedMessageContent) {
            <section class="drawer-section">
              <h3 class="drawer-section-title">Message Content</h3>
              <pre class="code-block message-content-block">{{FormattedMessageContent}}</pre>
            </section>
          }

          @if (FormattedCorrelationData) {
            <section class="drawer-section">
              <div class="drawer-section-header">
                <h3 class="drawer-section-title">Correlation Data</h3>
                <button mjButton Variant="flat" Size="sm" (click)="ShowCorrelationData = !ShowCorrelationData">
                  <i [class]="ShowCorrelationData ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right'"></i>
                  <span>{{ShowCorrelationData ? 'Collapse' : 'Expand'}}</span>
                </button>
              </div>
              @if (ShowCorrelationData) {
                <pre class="code-block">{{FormattedCorrelationData}}</pre>
              }
            </section>
          }

          @if (FormattedDeferredPayload) {
            <section class="drawer-section">
              <div class="drawer-section-header">
                <h3 class="drawer-section-title">Deferred Payload</h3>
                <button mjButton Variant="flat" Size="sm" (click)="ShowDeferredPayload = !ShowDeferredPayload">
                  <i [class]="ShowDeferredPayload ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right'"></i>
                  <span>{{ShowDeferredPayload ? 'Collapse' : 'Expand'}}</span>
                </button>
              </div>
              @if (ShowDeferredPayload) {
                <pre class="code-block">{{FormattedDeferredPayload}}</pre>
              }
            </section>
          }
        </div>
      </aside>
    }
    `,
    styles: [`
    .view-mode-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }

    .run-filter-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 14px;
        margin-bottom: 10px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
        color: var(--mj-text-primary);
        font-size: 12px;
    }
    .run-filter-info {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-weight: 500;
    }
    .run-filter-info i {
        color: var(--mj-brand-primary);
    }

    .logs-card {
        flex: 1;
        min-height: 0;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        overflow: hidden;
        display: flex;
        flex-direction: column;
    }

    /* TABLE */
    .table-wrapper { flex: 1; overflow: auto; }

    .log-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
    }
    .log-table thead {
        background: var(--mj-bg-surface-sunken);
        position: sticky; top: 0; z-index: 1;
    }
    .log-table th {
        padding: 10px 14px;
        text-align: left;
        font-weight: 700; font-size: 10px;
        text-transform: uppercase; letter-spacing: 0.5px;
        color: var(--mj-text-muted);
        border-bottom: 1px solid var(--mj-border-default);
        white-space: nowrap;
    }
    .log-table td {
        padding: 10px 14px;
        border-bottom: 1px solid var(--mj-border-default);
        color: var(--mj-text-primary);
        vertical-align: middle;
    }
    .log-table tbody tr.log-row {
        cursor: pointer;
        transition: background 0.15s;
    }
    .log-table tbody tr.log-row:hover {
        background: var(--mj-bg-surface-hover);
    }
    .log-table tbody tr.selected-row,
    .thread-message.selected-row {
        background: var(--mj-surface-base-bg-selected);
    }

    .status-cell, .sender-cell, .provider-cell, .date-cell {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 4px;
    }

    .log-status-badge {
        display: inline-flex; align-items: center;
        gap: 4px; font-size: 11px; font-weight: 600;
        padding: 3px 9px;
        border-radius: 4px;
        white-space: nowrap;
    }
    .log-status-badge.complete {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .log-status-badge.failed {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .log-status-badge.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .log-status-badge.in-progress {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }

    .dry-run-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 4px;
        background: color-mix(in srgb, var(--mj-text-violet) 14%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
        white-space: nowrap;
    }

    .log-direction {
        display: inline-flex; align-items: center;
        gap: 5px; font-size: 11px;
        color: var(--mj-text-secondary);
        white-space: nowrap;
    }
    .log-direction i { font-size: 10px; }
    .log-direction.sending i { color: var(--mj-brand-primary); }
    .log-direction.receiving i { color: var(--mj-status-success); }

    .mono-address {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        color: var(--mj-text-primary);
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        display: block;
    }
    .mono-id {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
    }
    .mono-wrap {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        word-break: break-all;
    }

    .sender-primary {
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        display: block;
        font-weight: 500;
    }
    .class-pill {
        display: inline-flex;
        align-items: center;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        white-space: nowrap;
    }
    .class-pill.class-marketing {
        background: color-mix(in srgb, var(--mj-text-violet) 14%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }
    .class-pill.class-operational {
        background: color-mix(in srgb, var(--mj-status-info) 15%, var(--mj-bg-surface));
        color: var(--mj-status-info);
    }
    .class-pill.class-transactional {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }

    .log-provider-badge {
        display: inline-flex; align-items: center;
        gap: 6px; padding: 3px 9px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        font-weight: 500;
        white-space: nowrap;
    }
    .log-provider-badge.compact {
        padding: 2px 7px;
        font-size: 11px;
    }
    .provider-type-sub {
        font-size: 11px;
        color: var(--mj-text-muted);
    }
    .provider-type-inline {
        color: var(--mj-text-muted);
        font-weight: 400;
    }
    .provider-sendgrid { color: var(--mj-brand-primary); }
    .provider-twilio { color: var(--mj-status-error); }
    .provider-gmail { color: var(--mj-status-warning); }
    .provider-msgraph { color: var(--mj-status-info); }
    .provider-default { color: var(--mj-text-secondary); }

    .compliance-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 4px;
        white-space: nowrap;
    }
    .compliance-allowed,
    .compliance-verified {
        background: color-mix(in srgb, var(--mj-status-success) 14%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .compliance-blocked {
        background: color-mix(in srgb, var(--mj-status-error) 14%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .compliance-shadow {
        background: color-mix(in srgb, var(--mj-text-violet) 14%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }
    .compliance-deferred {
        background: color-mix(in srgb, var(--mj-status-warning) 14%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .compliance-neutral {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
    }

    .run-chip {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 4px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-link);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s;
    }
    .run-chip:hover {
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        border-color: var(--mj-brand-primary);
    }

    .scheduled-sub {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        color: var(--mj-status-warning);
    }

    .muted-dash { color: var(--mj-text-muted); }
    .no-data { padding: 0 !important; }

    /* PAGINATION FOOTER */
    .pagination-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 16px;
        border-top: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
    }
    .pagination-summary {
        font-size: 12px;
        color: var(--mj-text-muted);
    }

    /* THREADS VIEW */
    .threads-wrapper {
        flex: 1;
        overflow-y: auto;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
    }
    .thread-card {
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface);
        overflow: hidden;
    }
    .thread-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
        padding: 10px 14px;
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-default);
    }
    .thread-identity {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
        flex-wrap: wrap;
    }
    .thread-key-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--mj-text-primary);
        font-weight: 600;
    }
    .thread-key-label i { color: var(--mj-brand-primary); }
    .thread-participant {
        font-size: 12px;
        color: var(--mj-text-secondary);
    }
    .thread-badges {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }
    .thread-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 999px;
    }
    .thread-badge.auth-verified {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .thread-badge.ctia-badge {
        background: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .thread-count-pill {
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        color: var(--mj-text-secondary);
    }
    .thread-latest-date {
        font-size: 11px;
        color: var(--mj-text-muted);
    }
    .thread-messages {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .thread-message {
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--mj-border-subtle);
        border-left: 3px solid var(--mj-brand-primary);
        background: var(--mj-bg-surface-card);
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s;
    }
    .thread-message:hover {
        background: var(--mj-bg-surface-hover);
    }
    .thread-message.inbound {
        margin-left: 28px;
        border-left-color: var(--mj-status-success);
    }
    .thread-message-top {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 6px;
    }
    .thread-msg-date {
        margin-left: auto;
        font-size: 11px;
        color: var(--mj-text-muted);
    }
    .thread-message-meta {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;
        font-size: 12px;
        color: var(--mj-text-secondary);
    }
    .thread-message-error {
        margin-top: 6px;
        font-size: 11px;
        color: var(--mj-status-error);
    }
    .unthreaded-section {
        border: 1px dashed var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface);
        overflow: hidden;
    }
    .unthreaded-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 14px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-muted);
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-subtle);
    }

    /* SLIDE-OVER DETAIL DRAWER */
    .drawer-backdrop {
        position: fixed;
        inset: 0;
        background: var(--mj-bg-overlay);
        z-index: 1050;
    }
    .detail-drawer {
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        width: min(640px, 95vw);
        background: var(--mj-bg-surface);
        border-left: 1px solid var(--mj-border-default);
        box-shadow: var(--mj-surface-overlay-shadow);
        z-index: 1051;
        display: flex;
        flex-direction: column;
    }
    .drawer-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 20px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
    }
    .drawer-title-group {
        min-width: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .drawer-title {
        margin: 0;
        font-size: 15px;
        font-weight: 700;
        color: var(--mj-text-primary);
        word-break: break-word;
    }
    .drawer-badges {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }
    .drawer-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
    }
    .drawer-body {
        flex: 1;
        overflow-y: auto;
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 18px;
    }
    .drawer-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .drawer-section-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .drawer-section-title {
        margin: 0;
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        color: var(--mj-text-muted);
    }
    .section-count {
        font-weight: 600;
        margin-left: 4px;
    }
    .drawer-loading {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 12px 14px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        font-size: 12px;
    }
    .drawer-muted-note {
        margin: 0;
        font-size: 12px;
        color: var(--mj-text-muted);
    }
    .drawer-error-callout {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 12px 14px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--mj-status-error) 12%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-status-error) 35%, var(--mj-border-default));
        color: var(--mj-status-error);
        font-size: 12px;
    }
    .callout-content { min-width: 0; flex: 1; }
    .callout-title { font-weight: 700; margin-bottom: 2px; }
    .callout-text { word-break: break-word; color: var(--mj-text-primary); }

    .meta-grid {
        margin: 0;
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px 14px;
        padding: 12px 14px;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
    }
    .meta-item {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
    }
    .meta-item.full-span { grid-column: 1 / -1; }
    .meta-item dt {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--mj-text-muted);
    }
    .meta-item dd {
        margin: 0;
        font-size: 12px;
        color: var(--mj-text-primary);
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }
    .meta-sub {
        font-size: 11px;
        color: var(--mj-text-muted);
    }

    .compliance-card {
        padding: 12px 14px;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .compliance-fields {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .compliance-row {
        display: grid;
        grid-template-columns: 110px minmax(0, 1fr);
        gap: 8px;
        font-size: 12px;
    }
    .compliance-label {
        color: var(--mj-text-muted);
        font-weight: 600;
    }
    .compliance-value {
        color: var(--mj-text-primary);
        word-break: break-word;
    }
    .compliance-value.strong { font-weight: 700; }

    /* ACTIVITY TIMELINE */
    .activity-timeline {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .activity-item {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
    }
    .activity-dot {
        width: 26px;
        height: 26px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        flex-shrink: 0;
    }
    .activity-dot.tone-success {
        background: color-mix(in srgb, var(--mj-status-success) 16%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .activity-dot.tone-error {
        background: color-mix(in srgb, var(--mj-status-error) 16%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .activity-dot.tone-warning {
        background: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .activity-dot.tone-info {
        background: color-mix(in srgb, var(--mj-status-info) 16%, var(--mj-bg-surface));
        color: var(--mj-status-info);
    }
    .activity-dot.tone-brand {
        background: color-mix(in srgb, var(--mj-brand-primary) 16%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .activity-dot.tone-neutral {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
    }
    .activity-content {
        min-width: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .activity-top {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
    }
    .activity-type {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
    }
    .machine-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
    }
    .activity-time {
        margin-left: auto;
        font-size: 11px;
        color: var(--mj-text-muted);
    }
    .activity-meta {
        font-size: 11px;
        color: var(--mj-text-secondary);
    }
    .activity-bounce {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 11px;
        color: var(--mj-status-error);
    }
    .activity-url {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        color: var(--mj-text-link);
        word-break: break-all;
    }

    .code-block {
        margin: 0;
        padding: 12px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-primary);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 11px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
        overflow-x: auto;
    }
    .message-content-block {
        max-height: 280px;
        overflow-y: auto;
    }
    `]
})
export class CommunicationLogsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.logs.prefs.v1';
    private static readonly PAGE_SIZE = 50; // Initial page size for interactive log browsing; Load More fetches subsequent pages without a hard total cap
    private static readonly SHORT_ID_LENGTH = 8; // Standard 8-char prefix shown for Run #xxxxxxxx chips
    private static readonly LOG_LIST_FIELDS: string[] = [
        'ID',
        'Status',
        'Direction',
        'CommunicationProvider',
        'CommunicationProviderMessageType',
        'MessageDate',
        'ErrorMessage',
        'RecipientAddress',
        'SenderAddress',
        'CommunicationSender',
        'CommunicationPreference',
        'MessageClass',
        'ComplianceDecision',
        'IsDryRun',
        'ScheduledAt',
        'ProviderMessageID',
        'ExternalThreadKey',
        'Entity',
        'RecordID',
        'CommunicationRunID',
    ];
    private static readonly LOG_DETAIL_FIELDS: string[] = [
        'ID',
        'MessageContent',
        'ComplianceDecision',
        'CorrelationData',
        'DeferredPayload',
        'ErrorMessage',
    ];
    private static readonly LOG_ACTIVITY_FIELDS: string[] = [
        'ID',
        'EventType',
        'OccurredAt',
        'IsMachineEvent',
        'TargetURL',
        'BounceCode',
        'BounceReason',
        'CommunicationProvider',
    ];

    public Logs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link Logs}. */
    public get logs(): MJCommunicationLogEntity[] {
        return this.Logs;
    }
    /** @deprecated Use {@link Logs}. */
    public set logs(value: MJCommunicationLogEntity[]) {
        this.Logs = value;
    }

    public FilteredLogs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link FilteredLogs}. */
    public get filteredLogs(): MJCommunicationLogEntity[] {
        return this.FilteredLogs;
    }
    /** @deprecated Use {@link FilteredLogs}. */
    public set filteredLogs(value: MJCommunicationLogEntity[]) {
        this.FilteredLogs = value;
    }

    public ThreadGroups: LogThreadGroup[] = [];
    public UnthreadedLogs: MJCommunicationLogEntity[] = [];
    public TotalRowCount = 0;

    public IsLoading = false;

    /** @deprecated Use {@link IsLoading}. */
    public get isLoading(): boolean {
        return this.IsLoading;
    }
    /** @deprecated Use {@link IsLoading}. */
    public set isLoading(value: boolean) {
        this.IsLoading = value;
    }

    public IsLoadingMore = false;
    public StatusFilter: LogStatusFilter = '';

    /** @deprecated Use {@link StatusFilter}. */
    public get statusFilter(): LogStatusFilter {
        return this.StatusFilter;
    }
    /** @deprecated Use {@link StatusFilter}. */
    public set statusFilter(value: string) {
        this.StatusFilter = this.parseStatusFilter(value);
    }

    public DirectionFilter: LogDirectionFilter = '';
    public MessageClassFilter: LogMessageClassFilter = '';
    public DryRunFilter: LogDryRunFilter = '';
    public RunIdFilter = '';
    public ViewMode: LogsViewMode = 'table';

    public SelectedLog: MJCommunicationLogEntity | null = null;
    public SelectedLogDetail: MJCommunicationLogEntity | null = null;
    public SelectedLogActivities: MJCommunicationActivityEntity[] = [];
    public IsLoadingDetail = false;
    public DetailError = '';
    public ShowCorrelationData = false;
    public ShowDeferredPayload = false;
    public ShowComplianceRawJson = false;

    private searchText = '';
    private detailRequestToken = 0;
    private isDestroyed = false;

    private readonly filterFieldsConfig: FilterFieldConfig[] = [
        {
            key: 'status',
            type: 'chips',
            label: 'Status',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Complete', value: 'Complete', icon: 'fa-solid fa-circle-check' },
                { text: 'In-Progress', value: 'In-Progress', icon: 'fa-solid fa-spinner' },
                { text: 'Pending', value: 'Pending', icon: 'fa-solid fa-clock' },
                { text: 'Failed', value: 'Failed', icon: 'fa-solid fa-circle-xmark' },
            ],
        },
        {
            key: 'direction',
            type: 'chips',
            label: 'Direction',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Sending', value: 'Sending', icon: 'fa-solid fa-paper-plane' },
                { text: 'Receiving', value: 'Receiving', icon: 'fa-solid fa-inbox' },
            ],
        },
        {
            key: 'messageClass',
            type: 'chips',
            label: 'Message Class',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Marketing', value: 'Marketing' },
                { text: 'Operational', value: 'Operational' },
                { text: 'Transactional', value: 'Transactional' },
            ],
        },
        {
            key: 'dryRun',
            type: 'chips',
            label: 'Delivery Mode',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Live Only', value: 'live' },
                { text: 'Dry-Run Only', value: 'dryrun', icon: 'fa-solid fa-flask' },
            ],
        },
    ];

    /** The current free-text search applied to the log list (bound to search box & agent context). */
    public get SearchText(): string {
        return this.searchText;
    }

    public get HasMoreLogs(): boolean {
        return this.Logs.length < this.TotalRowCount;
    }

    public get FilterFields(): FilterFieldConfig[] {
        return this.filterFieldsConfig;
    }

    /** @deprecated Use {@link FilterFields}. */
    public get filterFields(): FilterFieldConfig[] {
        return this.FilterFields;
    }

    public get FilterValues(): Record<string, unknown> {
        return {
            status: this.StatusFilter,
            direction: this.DirectionFilter,
            messageClass: this.MessageClassFilter,
            dryRun: this.DryRunFilter,
        };
    }

    /** @deprecated Use {@link FilterValues}. */
    public get filterValues(): Record<string, unknown> {
        return this.FilterValues;
    }

    public get ActiveFilterCount(): number {
        let count = 0;
        if (this.StatusFilter) count++;
        if (this.DirectionFilter) count++;
        if (this.MessageClassFilter) count++;
        if (this.DryRunFilter) count++;
        return count;
    }

    public get SelectedComplianceDecision(): ParsedComplianceDecision | null {
        const raw = this.SelectedLogDetail?.ComplianceDecision ?? this.SelectedLog?.ComplianceDecision;
        return this.parseComplianceDecision(raw);
    }

    public get SelectedErrorMessage(): string | null {
        const raw = this.SelectedLogDetail?.ErrorMessage ?? this.SelectedLog?.ErrorMessage;
        return raw && raw.trim().length > 0 ? raw : null;
    }

    public get FormattedMessageContent(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.MessageContent);
    }

    public get FormattedCorrelationData(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.CorrelationData);
    }

    public get FormattedDeferredPayload(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.DeferredPayload);
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.applyInitialState();
        await this.LoadData(false);
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        this.isDestroyed = true;
        void FlushPendingUserJsonSetting(CommunicationLogsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        if (this.SelectedLog) {
            this.CloseDetail();
        }
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const previousFilter = this.buildServerFilter();
        this.applyQueryParams(params, true);
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    public async LoadData(append = false): Promise<void> {
        if (append && (this.IsLoading || this.IsLoadingMore)) {
            return;
        }
        this.setLoadingState(append, true);
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJCommunicationLogEntity>({
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: this.buildServerFilter(),
                OrderBy: 'MessageDate DESC',
                StartRow: append ? this.Logs.length : 0,
                MaxRows: CommunicationLogsResourceComponent.PAGE_SIZE,
                Fields: CommunicationLogsResourceComponent.LOG_LIST_FIELDS,
                ResultType: 'simple',
            });
            if (this.isDestroyed) {
                return;
            }
            if (result.Success) {
                this.mergeLoadedLogs(result.Results ?? [], append, result.TotalRowCount);
                this.applyFilter(false);
            }
        } catch (error) {
            console.error('Error loading logs:', error);
        } finally {
            if (!this.isDestroyed) {
                this.setLoadingState(append, false);
            }
        }
    }

    /** @deprecated Use {@link LoadData}. */
    public loadData(): Promise<void> {
        return this.LoadData(false);
    }

    public async LoadMore(): Promise<void> {
        if (!this.HasMoreLogs || this.IsLoadingMore) {
            return;
        }
        await this.LoadData(true);
    }

    public OnSearchValue(value: string): void {
        this.searchText = value ?? '';
        this.applyFilter();
    }

    /** @deprecated Use {@link OnSearchValue}. */
    public onSearchValue(value: string): void {
        this.OnSearchValue(value);
    }

    public OnStatusFilter(status: string): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = this.parseStatusFilter(status);
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    /** @deprecated Use {@link OnStatusFilter}. */
    public onStatusFilter(status: string): void {
        this.OnStatusFilter(status);
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = this.parseStatusFilter(values['status']);
        this.DirectionFilter = this.parseDirectionFilter(values['direction']);
        this.MessageClassFilter = this.parseMessageClassFilter(values['messageClass']);
        this.DryRunFilter = this.parseDryRunFilter(values['dryRun']);
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    /** @deprecated Use {@link OnFilterValuesChange}. */
    public onFilterValuesChange(values: Record<string, unknown>): void {
        this.OnFilterValuesChange(values);
    }

    public ResetFilters(): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = '';
        this.DirectionFilter = '';
        this.MessageClassFilter = '';
        this.DryRunFilter = '';
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    /** @deprecated Use {@link ResetFilters}. */
    public resetFilters(): void {
        this.ResetFilters();
    }

    public async SetRunFilter(runId: string): Promise<void> {
        const normalized = (runId ?? '').trim();
        if (UUIDsEqual(this.RunIdFilter, normalized)) {
            return;
        }
        this.RunIdFilter = normalized;
        this.syncQueryParams();
        await this.LoadData(false);
    }

    public async ClearRunFilter(): Promise<void> {
        if (!this.RunIdFilter) {
            return;
        }
        this.RunIdFilter = '';
        this.syncQueryParams();
        await this.LoadData(false);
    }

    public SetViewMode(mode: LogsViewMode): void {
        if (this.ViewMode === mode) {
            return;
        }
        this.ViewMode = mode;
        this.persistPrefs();
        this.syncQueryParams();
        this.cdr.detectChanges();
    }

    public OnRunChipClick(event: MouseEvent, runId: string): void {
        event.stopPropagation();
        void this.SetRunFilter(runId);
    }

    public FilterToRunFromDrawer(runId: string): void {
        this.CloseDetail();
        void this.SetRunFilter(runId);
    }

    public async OpenDetail(log: MJCommunicationLogEntity): Promise<void> {
        const token = ++this.detailRequestToken;
        this.SelectedLog = log;
        this.SelectedLogDetail = null;
        this.SelectedLogActivities = [];
        this.IsLoadingDetail = true;
        this.DetailError = '';
        this.ShowCorrelationData = false;
        this.ShowDeferredPayload = false;
        this.ShowComplianceRawJson = false;
        this.cdr.detectChanges();

        await this.loadLogDetailAndActivities(log.ID, token);
    }

    public CloseDetail(): void {
        this.detailRequestToken++;
        this.SelectedLog = null;
        this.SelectedLogDetail = null;
        this.SelectedLogActivities = [];
        this.IsLoadingDetail = false;
        this.DetailError = '';
        this.cdr.detectChanges();
    }

    public OpenLogRecord(log: MJCommunicationLogEntity): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(log.ID));
    }

    public IsSelectedLog(log: MJCommunicationLogEntity): boolean {
        return this.SelectedLog !== null && UUIDsEqual(this.SelectedLog.ID, log.ID);
    }

    public ShortId(id: string | null | undefined): string {
        return (id ?? '').substring(0, CommunicationLogsResourceComponent.SHORT_ID_LENGTH);
    }

    public GetStatusClass(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'complete';
        if (s === 'failed') return 'failed';
        if (s === 'pending') return 'pending';
        if (s === 'in-progress') return 'in-progress';
        return '';
    }

    /** @deprecated Use {@link GetStatusClass}. */
    public getStatusClass(status: string): string {
        return this.GetStatusClass(status);
    }

    public GetStatusIcon(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'fa-solid fa-check';
        if (s === 'failed') return 'fa-solid fa-xmark';
        if (s === 'pending') return 'fa-solid fa-clock';
        if (s === 'in-progress') return 'fa-solid fa-spinner';
        return 'fa-solid fa-circle';
    }

    /** @deprecated Use {@link GetStatusIcon}. */
    public getStatusIcon(status: string): string {
        return this.GetStatusIcon(status);
    }

    public GetProviderIcon(name: string): string {
        if (!name) return 'fa-solid fa-server';
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'fa-brands fa-microsoft';
        return 'fa-solid fa-server';
    }

    /** @deprecated Use {@link GetProviderIcon}. */
    public getProviderIcon(name: string): string {
        return this.GetProviderIcon(name);
    }

    public GetProviderColorClass(name: string): string {
        if (!name) return 'provider-default';
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'provider-sendgrid';
        if (n.includes('twilio')) return 'provider-twilio';
        if (n.includes('gmail') || n.includes('google')) return 'provider-gmail';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'provider-msgraph';
        return 'provider-default';
    }

    public GetMessageClassStyle(messageClass: MJCommunicationLogEntity['MessageClass']): string {
        switch (messageClass) {
            case 'Marketing':
                return 'class-marketing';
            case 'Operational':
                return 'class-operational';
            case 'Transactional':
                return 'class-transactional';
            default:
                return '';
        }
    }

    public GetComplianceSummary(raw: string | null | undefined): ComplianceSummary {
        if (!raw || !raw.trim()) {
            return { Label: '—', Variant: 'none', Icon: '' };
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const decision = this.extractStringField(parsed, ['Decision', 'decision', 'Outcome', 'outcome']);
            if (decision) {
                return this.classifyComplianceText(decision);
            }
            if (parsed['SenderAuthVerified'] === true) {
                return { Label: 'Verified', Variant: 'verified', Icon: 'fa-solid fa-shield-halved' };
            }
            return { Label: 'Recorded', Variant: 'neutral', Icon: 'fa-solid fa-file-lines' };
        }
        return this.classifyComplianceText(raw);
    }

    public GetActivityIcon(eventType: ActivityEventType): string {
        switch (eventType) {
            case 'Delivered': return 'fa-solid fa-circle-check';
            case 'Sent': return 'fa-solid fa-paper-plane';
            case 'Queued': return 'fa-solid fa-clock';
            case 'Opened': return 'fa-solid fa-envelope-open';
            case 'Clicked': return 'fa-solid fa-hand-pointer';
            case 'Deferred': return 'fa-solid fa-hourglass-half';
            case 'Soft Bounce': return 'fa-solid fa-triangle-exclamation';
            case 'Hard Bounce': return 'fa-solid fa-circle-xmark';
            case 'Dropped': return 'fa-solid fa-ban';
            case 'Spam Complaint': return 'fa-solid fa-flag';
            case 'Unsubscribed': return 'fa-solid fa-user-slash';
            default: return 'fa-solid fa-circle';
        }
    }

    public GetActivityToneClass(eventType: ActivityEventType): string {
        switch (eventType) {
            case 'Delivered': return 'tone-success';
            case 'Sent':
            case 'Opened': return 'tone-info';
            case 'Clicked': return 'tone-brand';
            case 'Deferred':
            case 'Soft Bounce':
            case 'Unsubscribed': return 'tone-warning';
            case 'Hard Bounce':
            case 'Dropped':
            case 'Spam Complaint': return 'tone-error';
            case 'Queued':
            default: return 'tone-neutral';
        }
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Message Logs';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-list-ul';
    }

    private applyInitialState(): void {
        const prefs = ReadUserJsonSetting<LogsUserPrefs>(
            CommunicationLogsResourceComponent.PREFS_SETTING,
            {},
            (raw: Record<string, unknown>) => this.parseUserPrefs(raw),
        );
        if (prefs.StatusFilter !== undefined) this.StatusFilter = prefs.StatusFilter;
        if (prefs.DirectionFilter !== undefined) this.DirectionFilter = prefs.DirectionFilter;
        if (prefs.MessageClassFilter !== undefined) this.MessageClassFilter = prefs.MessageClassFilter;
        if (prefs.DryRunFilter !== undefined) this.DryRunFilter = prefs.DryRunFilter;
        if (prefs.ViewMode !== undefined) this.ViewMode = prefs.ViewMode;

        this.applyQueryParams(this.GetQueryParams(), false);
    }

    private parseUserPrefs(raw: Record<string, unknown>): LogsUserPrefs {
        return {
            StatusFilter: 'StatusFilter' in raw ? this.parseStatusFilter(raw['StatusFilter']) : undefined,
            DirectionFilter: 'DirectionFilter' in raw ? this.parseDirectionFilter(raw['DirectionFilter']) : undefined,
            MessageClassFilter: 'MessageClassFilter' in raw ? this.parseMessageClassFilter(raw['MessageClassFilter']) : undefined,
            DryRunFilter: 'DryRunFilter' in raw ? this.parseDryRunFilter(raw['DryRunFilter']) : undefined,
            ViewMode: 'ViewMode' in raw ? this.parseViewMode(raw['ViewMode']) : undefined,
        };
    }

    private applyQueryParams(params: Record<string, string>, resetMissing: boolean): void {
        if ('status' in params || resetMissing) this.StatusFilter = this.parseStatusFilter(params['status']);
        if ('q' in params || resetMissing) this.searchText = params['q'] ?? '';
        if ('direction' in params || resetMissing) this.DirectionFilter = this.parseDirectionFilter(params['direction']);
        if ('class' in params || resetMissing) this.MessageClassFilter = this.parseMessageClassFilter(params['class']);
        if ('dryRun' in params || resetMissing) this.DryRunFilter = this.parseDryRunFilter(params['dryRun']);
        if ('runId' in params || resetMissing) this.RunIdFilter = (params['runId'] ?? '').trim();
        if ('view' in params || resetMissing) this.ViewMode = this.parseViewMode(params['view']);
    }

    private setLoadingState(append: boolean, loading: boolean): void {
        if (append) {
            this.IsLoadingMore = loading;
        } else {
            this.IsLoading = loading;
        }
        this.cdr.detectChanges();
    }

    private buildServerFilter(): string {
        const clauses: string[] = [];
        if (this.RunIdFilter) {
            clauses.push(`CommunicationRunID = '${EscapeSQLString(this.RunIdFilter)}'`);
        }
        if (this.StatusFilter) {
            clauses.push(`Status = '${EscapeSQLString(this.StatusFilter)}'`);
        }
        if (this.DirectionFilter) {
            clauses.push(`Direction = '${EscapeSQLString(this.DirectionFilter)}'`);
        }
        if (this.MessageClassFilter) {
            clauses.push(`MessageClass = '${EscapeSQLString(this.MessageClassFilter)}'`);
        }
        return clauses.join(' AND ');
    }

    private mergeLoadedLogs(incoming: MJCommunicationLogEntity[], append: boolean, reportedTotal: number | undefined): void {
        if (!append) {
            this.Logs = incoming;
            this.TotalRowCount = Math.max(reportedTotal ?? 0, this.Logs.length);
            return;
        }
        if (incoming.length === 0) {
            this.TotalRowCount = this.Logs.length;
            return;
        }
        const seenIds = new UUIDSet(this.Logs.map(item => item.ID));
        const next = [...this.Logs];
        for (const row of incoming) {
            if (!seenIds.Has(row.ID)) {
                seenIds.Add(row.ID);
                next.push(row);
            }
        }
        this.Logs = next;
        this.TotalRowCount = Math.max(reportedTotal ?? 0, this.Logs.length);
    }

    private async loadLogDetailAndActivities(logId: string, token: number): Promise<void> {
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const escapedId = EscapeSQLString(logId);
            const [detailResult, activityResult] = await rv.RunViews<MJCommunicationLogEntity | MJCommunicationActivityEntity>([
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `ID='${escapedId}'`,
                    Fields: CommunicationLogsResourceComponent.LOG_DETAIL_FIELDS,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Activities',
                    ExtraFilter: `CommunicationLogID='${escapedId}'`,
                    OrderBy: 'OccurredAt ASC',
                    Fields: CommunicationLogsResourceComponent.LOG_ACTIVITY_FIELDS,
                    ResultType: 'simple',
                },
            ]);
            if (this.isDestroyed || token !== this.detailRequestToken) {
                return;
            }
            if (detailResult.Success && detailResult.Results.length > 0) {
                this.SelectedLogDetail = detailResult.Results[0] as MJCommunicationLogEntity;
            }
            if (activityResult.Success) {
                this.SelectedLogActivities = activityResult.Results as MJCommunicationActivityEntity[];
            }
            if (!detailResult.Success || !activityResult.Success) {
                this.DetailError = detailResult.ErrorMessage || activityResult.ErrorMessage || 'Failed to load full log details.';
            }
        } catch (error) {
            if (!this.isDestroyed && token === this.detailRequestToken) {
                this.DetailError = error instanceof Error ? error.message : 'Failed to load full log details.';
            }
        } finally {
            if (!this.isDestroyed && token === this.detailRequestToken) {
                this.IsLoadingDetail = false;
                this.cdr.detectChanges();
            }
        }
    }

    private persistPrefs(): void {
        WriteUserJsonSettingDebounced(CommunicationLogsResourceComponent.PREFS_SETTING, {
            StatusFilter: this.StatusFilter,
            DirectionFilter: this.DirectionFilter,
            MessageClassFilter: this.MessageClassFilter,
            DryRunFilter: this.DryRunFilter,
            ViewMode: this.ViewMode,
        });
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            status: this.StatusFilter || null,
            q: this.searchText || null,
            direction: this.DirectionFilter || null,
            class: this.MessageClassFilter || null,
            dryRun: this.DryRunFilter || null,
            runId: this.RunIdFilter || null,
            view: this.ViewMode === 'threads' ? 'threads' : null,
        });
    }

    private applyFilter(syncUrl = true): void {
        if (syncUrl) {
            this.persistPrefs();
            this.syncQueryParams();
        }

        const needle = this.searchText.trim().toLowerCase();
        this.FilteredLogs = this.Logs.filter(log => this.matchesFilters(log, needle));
        this.rebuildThreads();
        this.cdr.detectChanges();
    }

    private matchesFilters(log: MJCommunicationLogEntity, needle: string): boolean {
        if (this.StatusFilter && log.Status !== this.StatusFilter) return false;
        if (this.DirectionFilter && log.Direction !== this.DirectionFilter) return false;
        if (this.MessageClassFilter && log.MessageClass !== this.MessageClassFilter) return false;
        if (this.DryRunFilter === 'live' && log.IsDryRun) return false;
        if (this.DryRunFilter === 'dryrun' && !log.IsDryRun) return false;
        if (needle && !this.matchesSearch(log, needle)) return false;
        return true;
    }

    private matchesSearch(log: MJCommunicationLogEntity, needle: string): boolean {
        const fields: Array<string | null | undefined> = [
            log.RecipientAddress,
            log.SenderAddress,
            log.CommunicationSender,
            log.CommunicationPreference,
            log.CommunicationProvider,
            log.CommunicationProviderMessageType,
            log.ExternalThreadKey,
            log.ProviderMessageID,
            log.CommunicationRunID,
            log.ErrorMessage,
            log.Status,
            log.Direction,
            log.MessageClass,
        ];
        return fields.some(value => typeof value === 'string' && value.toLowerCase().includes(needle));
    }

    private rebuildThreads(): void {
        const byThread = new Map<string, MJCommunicationLogEntity[]>();
        const unthreaded: MJCommunicationLogEntity[] = [];

        for (const log of this.FilteredLogs) {
            const key = (log.ExternalThreadKey ?? '').trim();
            if (!key) {
                unthreaded.push(log);
                continue;
            }
            const bucket = byThread.get(key);
            if (bucket) {
                bucket.push(log);
            } else {
                byThread.set(key, [log]);
            }
        }

        const groups: LogThreadGroup[] = [];
        byThread.forEach((messages, threadKey) => {
            groups.push(this.buildThreadGroup(threadKey, messages));
        });
        groups.sort((a, b) => this.toTimestamp(b.LatestDate) - this.toTimestamp(a.LatestDate));

        this.ThreadGroups = groups;
        this.UnthreadedLogs = unthreaded;
    }

    private buildThreadGroup(threadKey: string, messages: MJCommunicationLogEntity[]): LogThreadGroup {
        const chronological = [...messages].sort((a, b) => this.toTimestamp(a.MessageDate) - this.toTimestamp(b.MessageDate));
        const latest = chronological[chronological.length - 1];
        return {
            ThreadKey: threadKey,
            Participant: this.resolveThreadParticipant(chronological),
            Messages: chronological,
            LatestDate: latest.MessageDate,
            AuthVerified: this.isThreadAuthVerified(chronological),
            CtiaKeywords: this.detectCtiaKeywords(chronological),
        };
    }

    private resolveThreadParticipant(messages: MJCommunicationLogEntity[]): string {
        for (const msg of messages) {
            if (msg.Direction === 'Sending' && msg.RecipientAddress) return msg.RecipientAddress;
            if (msg.Direction === 'Receiving' && msg.SenderAddress) return msg.SenderAddress;
        }
        const first = messages[0];
        return first?.RecipientAddress || first?.SenderAddress || 'Unknown participant';
    }

    private isThreadAuthVerified(messages: MJCommunicationLogEntity[]): boolean {
        return messages.some(msg => {
            const decision = this.parseComplianceDecision(msg.ComplianceDecision);
            if (decision?.SenderAuthVerified === true) {
                return true;
            }
            const combined = `${msg.ComplianceDecision ?? ''} ${msg.CorrelationData ?? ''}`.toLowerCase();
            return combined.includes('spf=pass') || combined.includes('dkim=pass') || combined.includes('dmarc=pass');
        });
    }

    private detectCtiaKeywords(messages: MJCommunicationLogEntity[]): string[] {
        const found = new Set<string>();
        const keywords: Array<'STOP' | 'HELP' | 'START'> = ['STOP', 'HELP', 'START'];
        for (const msg of messages) {
            const text = `${msg.ComplianceDecision ?? ''} ${msg.ErrorMessage ?? ''} ${msg.MessageContent ?? ''}`;
            if (!text.trim()) continue;
            for (const kw of keywords) {
                const pattern = new RegExp(`\\b${kw}\\b`, 'i');
                if (pattern.test(text)) {
                    found.add(kw);
                }
            }
        }
        return Array.from(found);
    }

    private classifyComplianceText(text: string): ComplianceSummary {
        const lower = text.toLowerCase();
        if (lower.includes('shadow')) {
            return { Label: 'Shadow', Variant: 'shadow', Icon: 'fa-solid fa-eye-slash' };
        }
        if (lower.includes('block') || lower.includes('deny') || lower.includes('reject')) {
            return { Label: 'Blocked', Variant: 'blocked', Icon: 'fa-solid fa-ban' };
        }
        if (lower.includes('defer')) {
            return { Label: 'Deferred', Variant: 'deferred', Icon: 'fa-solid fa-clock' };
        }
        if (lower.includes('allow') || lower.includes('pass') || lower.includes('permit')) {
            return { Label: 'Allowed', Variant: 'allowed', Icon: 'fa-solid fa-shield-halved' };
        }
        return { Label: 'Recorded', Variant: 'neutral', Icon: 'fa-solid fa-file-lines' };
    }

    private parseComplianceDecision(raw: string | null | undefined): ParsedComplianceDecision | null {
        if (!raw || !raw.trim()) {
            return null;
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const authFlag = typeof parsed['SenderAuthVerified'] === 'boolean' ? parsed['SenderAuthVerified'] : null;
            return {
                IsJson: true,
                Decision: this.extractStringField(parsed, ['Decision', 'decision', 'Outcome', 'outcome']),
                Reason: this.extractStringField(parsed, ['Reason', 'reason', 'FailureReason']),
                Detail: this.extractStringField(parsed, ['Detail', 'detail', 'FailureDetail', 'Message']),
                Channel: this.extractStringField(parsed, ['Channel', 'channel']),
                ProviderKey: this.extractStringField(parsed, ['ProviderKey', 'providerKey']),
                SenderAuthVerified: authFlag,
                PrettyJson: JSON.stringify(parsed, null, 2),
            };
        }
        return {
            IsJson: false,
            Decision: null,
            Reason: null,
            Detail: null,
            Channel: null,
            ProviderKey: null,
            SenderAuthVerified: null,
            PrettyJson: raw,
        };
    }

    private formatJsonOrRaw(raw: string | null | undefined): string | null {
        if (!raw || !raw.trim()) {
            return null;
        }
        const parsed = SafeJSONParse<Record<string, unknown> | unknown[]>(raw);
        if (parsed !== null && typeof parsed === 'object') {
            return JSON.stringify(parsed, null, 2);
        }
        return raw;
    }

    private extractStringField(obj: Record<string, unknown>, keys: string[]): string | null {
        for (const key of keys) {
            const value = obj[key];
            if (typeof value === 'string' && value.trim().length > 0) {
                return value.trim();
            }
        }
        return null;
    }

    private parseStatusFilter(value: unknown): LogStatusFilter {
        if (value === 'Complete' || value === 'Failed' || value === 'In-Progress' || value === 'Pending') {
            return value;
        }
        return '';
    }

    private parseDirectionFilter(value: unknown): LogDirectionFilter {
        if (value === 'Sending' || value === 'Receiving') {
            return value;
        }
        return '';
    }

    private parseMessageClassFilter(value: unknown): LogMessageClassFilter {
        if (value === 'Marketing' || value === 'Operational' || value === 'Transactional') {
            return value;
        }
        return '';
    }

    private parseDryRunFilter(value: unknown): LogDryRunFilter {
        if (value === 'live' || value === 'dryrun') {
            return value;
        }
        return '';
    }

    private parseViewMode(value: unknown): LogsViewMode {
        return value === 'threads' ? 'threads' : 'table';
    }

    private toTimestamp(value: Date | string | null | undefined): number {
        if (!value) return 0;
        const ms = value instanceof Date ? value.getTime() : Date.parse(value);
        return Number.isNaN(ms) ? 0 : ms;
    }
}
