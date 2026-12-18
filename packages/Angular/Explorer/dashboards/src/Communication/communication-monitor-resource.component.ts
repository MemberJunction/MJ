import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import {
    ResourceData,
    MJCommunicationLogEntity,
    MJCommunicationProviderEntity,
    MJCommunicationActivityEntity,
    MJCommunicationSendingDomainEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse } from '@memberjunction/global';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView, RunViewResult } from '@memberjunction/core';
import { TimeSeriesConfig } from '../AI/components/charts/time-series-chart.component';

type MonitorLogRow = Pick<
    MJCommunicationLogEntity,
    | 'ID'
    | 'MessageDate'
    | 'Status'
    | 'Direction'
    | 'CommunicationProvider'
    | 'CommunicationProviderMessageType'
    | 'RecipientAddress'
    | 'CommunicationSender'
    | 'MessageClass'
    | 'IsDryRun'
    | 'ComplianceDecision'
>;

type MonitorProviderRow = Pick<MJCommunicationProviderEntity, 'ID' | 'Name' | 'Status'>;
type MonitorActivityRow = Pick<MJCommunicationActivityEntity, 'ID' | 'EventType' | 'IsMachineEvent' | 'OccurredAt'>;
type SendingDomainRow = Pick<
    MJCommunicationSendingDomainEntity,
    'ID' | 'Domain' | 'Status' | 'CommunicationProvider' | 'LastVerifiedAt' | 'VerifiedAt'
>;

interface MonitorPrefs {
    WindowHours?: number;
    IncludeDryRun?: boolean;
}

interface WindowOption {
    Hours: number;
    Label: string;
}

interface MonitorStats {
    totalSent: number;
    deliveryRate: number;
    pending: number;
    failed: number;
    liveOutbound: number;
    inboundReceived: number;
    deliveredCount: number;
    openRate: number;
    clickRate: number;
    openedCount: number;
    clickedCount: number;
    complianceBlocked: number;
    providerFailed: number;
    bounceSpamRate: number;
    softBounces: number;
    hardBounces: number;
    spamComplaints: number;
    scheduledQueue: number;
}

interface FunnelStage {
    EventType: MJCommunicationActivityEntity['EventType'];
    Label: string;
    Count: number;
    Percentage: number;
    IconClass: string;
    ToneClass: 'primary' | 'success' | 'warning' | 'error' | 'neutral';
}

interface DomainAlertSummary {
    VerifiedCount: number;
    PendingCount: number;
    FailedCount: number;
    PendingDoubleOptInCount: number;
}

interface ProviderHealth {
    Name: string;
    Type: string;
    SentCount: number;
    SuccessRate: number;
    IsActive: boolean;
    IconClass: string;
    ColorClass: string;
}

interface ChannelBreakdown {
    Name: string;
    IconClass: string;
    Count: number;
    Percentage: number;
    ColorClass: string;
}

interface HourlyBucket {
    timestamp: Date;
    executions: number;
    errors: number;
    cost: number;
    tokens: number;
    avgTime: number;
}

interface ComplianceDecisionPayload {
    Decision?: string;
}

@RegisterClass(BaseResourceComponent, 'CommunicationMonitorResource')
@Component({
    standalone: false,
    selector: 'mj-communication-monitor-resource',
    template: `
    <mj-page-layout>
      <mj-page-header
        Title="Monitor"
        Icon="fa-solid fa-chart-line"
        Subtitle="Live delivery health, engagement funnel, domain verification, and provider status">
        <div actions>
          <mj-refresh-button [Loading]="isLoading" (Clicked)="loadData()"></mj-refresh-button>
        </div>
        <div toolbar>
          <div class="window-selector" role="group" aria-label="Time window">
            @for (opt of WindowOptions; track opt.Hours) {
              <button
                mjButton
                [variant]="WindowHours === opt.Hours ? 'primary' : 'outline'"
                size="sm"
                (click)="SetWindowHours(opt.Hours)">
                {{opt.Label}}
              </button>
            }
          </div>
          <label class="dry-run-toggle" title="Include dry-run simulation messages in metrics and activity">
            <input
              type="checkbox"
              [checked]="IncludeDryRun"
              (change)="ToggleIncludeDryRun()" />
            <i class="fa-solid fa-flask"></i>
            <span>Include Dry-Run</span>
          </label>
        </div>
      </mj-page-header>

      <mj-page-body>
        <!-- KPI STRIP -->
        <div class="kpi-strip">
          <div class="kpi-card sent">
            <div class="kpi-icon"><i class="fa-solid fa-paper-plane"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Live Outbound</span>
              <span class="kpi-value">{{Stats.liveOutbound | number}}</span>
              <div class="delivery-bar">
                <div class="delivery-fill" [style.width.%]="Stats.deliveryRate"></div>
              </div>
              <span class="kpi-sub">{{Stats.deliveryRate}}% delivered &bull; {{WindowLabel}}</span>
            </div>
          </div>

          <div class="kpi-card inbound">
            <div class="kpi-icon"><i class="fa-solid fa-inbox"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Inbound Received</span>
              <span class="kpi-value">{{Stats.inboundReceived | number}}</span>
              <span class="kpi-delta neutral">
                <i class="fa-solid fa-arrow-down-left"></i> {{WindowLabel}} window
              </span>
            </div>
          </div>

          <div class="kpi-card engagement">
            <div class="kpi-icon"><i class="fa-solid fa-envelope-open-text"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Open / Click Rate</span>
              <span class="kpi-value">{{Stats.openRate}}% <span class="kpi-value-sep">/</span> {{Stats.clickRate}}%</span>
              <span class="kpi-sub">{{Stats.openedCount | number}} opens &bull; {{Stats.clickedCount | number}} clicks</span>
            </div>
          </div>

          <div class="kpi-card compliance">
            <div class="kpi-icon"><i class="fa-solid fa-shield-halved"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Compliance Blocked</span>
              <span class="kpi-value">{{Stats.complianceBlocked | number}}</span>
              <span class="kpi-delta" [class]="Stats.providerFailed > 0 ? 'down' : 'neutral'">
                <i class="fa-solid" [class.fa-triangle-exclamation]="Stats.providerFailed > 0" [class.fa-check]="Stats.providerFailed === 0"></i>
                {{Stats.providerFailed | number}} provider {{Stats.providerFailed === 1 ? 'failure' : 'failures'}}
              </span>
            </div>
          </div>

          <div class="kpi-card bounces">
            <div class="kpi-icon"><i class="fa-solid fa-ban"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Bounces &amp; Spam</span>
              <span class="kpi-value">{{Stats.bounceSpamRate}}%</span>
              <span class="kpi-sub">
                {{Stats.softBounces | number}} soft &bull; {{Stats.hardBounces | number}} hard &bull; {{Stats.spamComplaints | number}} spam
              </span>
            </div>
          </div>

          <div class="kpi-card pending">
            <div class="kpi-icon"><i class="fa-solid fa-calendar-clock"></i></div>
            <div class="kpi-body">
              <span class="kpi-label">Scheduled Queue</span>
              <span class="kpi-value">{{Stats.scheduledQueue | number}}</span>
              <span class="kpi-delta neutral">
                <i class="fa-solid fa-clock"></i> {{Stats.pending | number}} total pending
              </span>
            </div>
          </div>
        </div>

        <!-- DELIVERY VOLUME + RECENT ACTIVITY -->
        <div class="content-grid">
          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-chart-bar"></i> Delivery Volume ({{WindowLabel}})</h3>
              <span class="card-header-meta">{{WindowHours <= 24 ? 'Hourly buckets' : 'Daily buckets'}}</span>
            </div>
            <div class="chart-container-inner">
              <app-time-series-chart
                [data]="ChartData"
                [BucketSizeMs]="ChartBucketSizeMs"
                [showLegend]="true"
                [showControls]="false"
                [config]="ChartConfig">
              </app-time-series-chart>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-bolt"></i> Recent Activity</h3>
              @if (IncludeDryRun) {
                <span class="pill dry-run"><i class="fa-solid fa-flask"></i> Dry-Run Included</span>
              }
            </div>
            <div class="card-body no-padding">
              <div class="activity-feed">
                @for (log of RecentLogs; track log.ID) {
                  <div class="activity-item" (click)="OpenLogRecord(log)" title="Open communication log record">
                    <div class="activity-icon" [ngClass]="GetActivityIconClass(log)">
                      <i [class]="GetActivityIcon(log)"></i>
                    </div>
                    <div class="activity-body">
                      <div class="activity-title-row">
                        <span class="activity-title">{{log.RecipientAddress || log.CommunicationProviderMessageType || 'Message'}}</span>
                        @if (log.MessageClass) {
                          <span class="pill" [ngClass]="GetMessageClassBadgeClass(log.MessageClass)">{{log.MessageClass}}</span>
                        }
                        @if (log.IsDryRun) {
                          <span class="pill dry-run">Dry-Run</span>
                        }
                        @if (IsComplianceBlocked(log)) {
                          <span class="pill blocked">Blocked</span>
                        }
                      </div>
                      <span class="activity-meta">
                        @if (log.CommunicationSender) {
                          {{log.CommunicationSender}} &bull;
                        }
                        {{log.CommunicationProvider || 'Provider'}} &bull; {{log.MessageDate | date:'short'}}
                      </span>
                    </div>
                    <span class="activity-status" [ngClass]="log.Status.toLowerCase()">
                      {{log.Status}}
                    </span>
                  </div>
                }
                @if (RecentLogs.length === 0) {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-inbox"
                    Title="No recent activity" />
                }
              </div>
            </div>
          </div>
        </div>

        <!-- ENGAGEMENT FUNNEL + DOMAIN & DOUBLE OPT-IN ALERTS -->
        <div class="content-grid equal">
          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-filter-circle-dollar"></i> Engagement &amp; Deliverability Funnel</h3>
              <span class="card-header-meta" title="Automated mail-scanner and proxy events filtered via IsMachineEvent">
                <i class="fa-solid fa-robot"></i>
                @if (MachineEventCount > 0) {
                  {{MachineEventCount | number}} machine {{MachineEventCount === 1 ? 'event' : 'events'}} filtered
                } @else {
                  Machine-event filtering active
                }
              </span>
            </div>
            <div class="card-body no-padding">
              @if (HasActivityData) {
                <div class="funnel-list">
                  @for (stage of FunnelStages; track stage.EventType) {
                    <div class="funnel-row">
                      <div class="funnel-icon" [ngClass]="stage.ToneClass">
                        <i [class]="stage.IconClass"></i>
                      </div>
                      <div class="funnel-label">{{stage.Label}}</div>
                      <div class="funnel-bar-track">
                        <div class="funnel-bar-fill" [ngClass]="stage.ToneClass" [style.width.%]="stage.Percentage"></div>
                      </div>
                      <div class="funnel-count">{{stage.Count | number}}</div>
                      <div class="funnel-pct">{{stage.Percentage}}%</div>
                    </div>
                  }
                </div>
              } @else {
                <mj-empty-state Size="compact" Icon="fa-solid fa-chart-simple"
                  Title="No activity events in selected window" />
              }
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-globe"></i> Domain, Verification &amp; Double Opt-In Alerts</h3>
              <div class="domain-summary-chips">
                <span class="pill verified">{{DomainAlerts.VerifiedCount}} Verified</span>
                @if (DomainAlerts.PendingCount > 0) {
                  <span class="pill pending">{{DomainAlerts.PendingCount}} Pending</span>
                }
                @if (DomainAlerts.FailedCount > 0) {
                  <span class="pill blocked">{{DomainAlerts.FailedCount}} Failed</span>
                }
              </div>
            </div>
            <div class="card-body no-padding">
              <div class="optin-alert-banner" [class.has-pending]="DomainAlerts.PendingDoubleOptInCount > 0">
                <div class="optin-alert-icon">
                  <i class="fa-solid fa-user-check"></i>
                </div>
                <div class="optin-alert-body">
                  <div class="optin-alert-title">Pending Double Opt-In Confirmations</div>
                  <div class="optin-alert-sub">
                    @if (DomainAlerts.PendingDoubleOptInCount > 0) {
                      Awaiting recipient confirmation before marketing/subscribed sends
                    } @else {
                      All recipient opt-in requests are confirmed
                    }
                  </div>
                </div>
                <span class="optin-alert-count">{{DomainAlerts.PendingDoubleOptInCount | number}}</span>
              </div>

              <div class="domain-list">
                @for (domain of SendingDomains; track domain.ID) {
                  <div class="domain-row" (click)="OpenSendingDomainRecord(domain)" title="Open sending domain record">
                    <div class="domain-info">
                      <div class="domain-name">{{domain.Domain}}</div>
                      <div class="domain-meta">
                        {{domain.CommunicationProvider || 'Provider'}}
                        @if (domain.VerifiedAt) {
                          &bull; Verified {{domain.VerifiedAt | date:'shortDate'}}
                        } @else if (domain.LastVerifiedAt) {
                          &bull; Checked {{domain.LastVerifiedAt | date:'shortDate'}}
                        }
                      </div>
                    </div>
                    <span class="pill" [ngClass]="GetDomainStatusClass(domain.Status)">
                      {{domain.Status}}
                    </span>
                  </div>
                }
                @if (SendingDomains.length === 0) {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-globe"
                    Title="No sending domains configured" />
                }
              </div>
            </div>
          </div>
        </div>

        <!-- PROVIDER HEALTH + CHANNEL BREAKDOWN -->
        <div class="content-grid">
          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-heart-pulse"></i> Provider Health</h3>
            </div>
            <div class="card-body no-padding">
              <div class="provider-health-list">
                @for (provider of ProviderHealth; track provider.Name) {
                  <div class="provider-row">
                    <div class="provider-status-dot" [class.active]="provider.IsActive"></div>
                    <div class="provider-logo" [ngClass]="provider.ColorClass">
                      <i [class]="provider.IconClass"></i>
                    </div>
                    <div class="provider-info">
                      <div class="provider-name">{{provider.Name}}</div>
                      <div class="provider-type">{{provider.Type}} &bull; {{provider.SentCount | number}} in {{WindowLabel}}</div>
                    </div>
                    <div class="provider-health-bar">
                      <div class="provider-health-fill" [ngClass]="GetHealthClass(provider.SuccessRate)" [style.width.%]="provider.SuccessRate"></div>
                    </div>
                    <span class="provider-rate" [ngClass]="GetHealthClass(provider.SuccessRate)">{{provider.SuccessRate}}%</span>
                  </div>
                }
                @if (ProviderHealth.length === 0) {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-server"
                    Title="No providers configured" />
                }
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3><i class="fa-solid fa-layer-group"></i> Channel Breakdown</h3>
            </div>
            <div class="card-body no-padding">
              <div class="channel-breakdown">
                @for (channel of ChannelBreakdown; track channel.Name) {
                  <div class="channel-row">
                    <div class="channel-icon" [ngClass]="channel.ColorClass">
                      <i [class]="channel.IconClass"></i>
                    </div>
                    <div class="channel-info">
                      <div class="channel-name">{{channel.Name}}</div>
                      <div class="channel-count">{{channel.Count | number}} messages</div>
                    </div>
                    <div class="channel-bar-wrapper">
                      <div class="channel-bar-fill" [ngClass]="channel.ColorClass" [style.width.%]="channel.Percentage"></div>
                    </div>
                    <span class="channel-pct">{{channel.Percentage}}%</span>
                  </div>
                }
                @if (ChannelBreakdown.length === 0) {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-layer-group"
                    Title="No channel data available" />
                }
              </div>
            </div>
          </div>
        </div>
      </mj-page-body>
    </mj-page-layout>
    `,
    styles: [`
    /* TOOLBAR CONTROLS */
    .window-selector {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .dry-run-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-secondary);
        padding: 5px 10px;
        border-radius: 8px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        cursor: pointer;
        user-select: none;
    }
    .dry-run-toggle:hover {
        background: var(--mj-bg-surface-hover);
        border-color: var(--mj-border-strong);
    }
    .dry-run-toggle i {
        color: var(--mj-text-violet);
        font-size: 11px;
    }

    /* 6-CARD KPI STRIP */
    .kpi-strip {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 16px;
        margin-bottom: 20px;
    }
    .kpi-card {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        padding: 18px 20px;
        display: flex;
        align-items: flex-start;
        gap: 14px;
        transition: all 0.15s ease;
        position: relative;
        overflow: hidden;
    }
    .kpi-card:hover {
        box-shadow: 0 2px 8px var(--mj-shadow-md);
        border-color: var(--mj-border-strong);
    }
    .kpi-card::before {
        content: '';
        position: absolute;
        top: 0; left: 0; right: 0;
        height: 3px;
    }
    .kpi-card.sent::before { background: var(--mj-brand-primary); }
    .kpi-card.inbound::before { background: var(--mj-status-info); }
    .kpi-card.engagement::before { background: var(--mj-status-success); }
    .kpi-card.compliance::before { background: var(--mj-text-violet); }
    .kpi-card.bounces::before { background: var(--mj-status-error); }
    .kpi-card.pending::before { background: var(--mj-status-warning); }

    .kpi-icon {
        width: 42px; height: 42px;
        border-radius: 10px;
        display: flex; align-items: center; justify-content: center;
        font-size: 16px; flex-shrink: 0;
    }
    .kpi-card.sent .kpi-icon {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .kpi-card.inbound .kpi-icon {
        background: color-mix(in srgb, var(--mj-status-info) 15%, var(--mj-bg-surface));
        color: var(--mj-status-info);
    }
    .kpi-card.engagement .kpi-icon {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .kpi-card.compliance .kpi-icon {
        background: color-mix(in srgb, var(--mj-text-violet) 15%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }
    .kpi-card.bounces .kpi-icon {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .kpi-card.pending .kpi-icon {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }

    .kpi-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .kpi-label {
        font-size: 11px; font-weight: 600;
        text-transform: uppercase; letter-spacing: 0.5px;
        color: var(--mj-text-muted);
    }
    .kpi-value {
        font-size: 24px; font-weight: 800;
        color: var(--mj-text-primary);
        letter-spacing: -0.02em; line-height: 1.15;
    }
    .kpi-value-sep {
        color: var(--mj-text-muted);
        font-weight: 500;
        font-size: 18px;
    }
    .kpi-sub {
        font-size: 11px;
        color: var(--mj-text-muted);
        margin-top: 2px;
    }
    .kpi-delta {
        display: inline-flex; align-items: center;
        gap: 4px; font-size: 11px; font-weight: 600;
        margin-top: 3px; padding: 2px 8px;
        border-radius: 10px; width: fit-content;
    }
    .kpi-delta.up {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .kpi-delta.down {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .kpi-delta.neutral {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
    }

    .delivery-bar {
        height: 5px; margin-top: 6px;
        background: var(--mj-bg-surface-sunken);
        border-radius: 3px; overflow: hidden;
    }
    .delivery-fill {
        height: 100%; border-radius: 3px;
        background: var(--mj-status-success); transition: width 0.5s ease;
    }

    /* CONTENT GRID */
    .content-grid {
        display: grid;
        grid-template-columns: 1.5fr 1fr;
        gap: 16px;
        margin-bottom: 16px;
    }
    .content-grid.equal {
        grid-template-columns: 1fr 1fr;
    }

    .card {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        overflow: hidden;
    }
    .card-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 14px 20px 12px;
        border-bottom: 1px solid var(--mj-border-default);
        flex-wrap: wrap;
    }
    .card-header h3 {
        font-size: 13px; font-weight: 700;
        color: var(--mj-text-primary);
        display: flex; align-items: center; gap: 8px;
        margin: 0;
    }
    .card-header h3 i {
        color: var(--mj-text-muted);
        font-size: 12px;
    }
    .card-header-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
        display: inline-flex;
        align-items: center;
        gap: 5px;
    }
    .card-body { padding: 16px 20px; }
    .card-body.no-padding { padding: 0; }

    .chart-container-inner {
        padding: 16px 20px;
        min-height: 300px;
    }

    /* PILLS */
    .pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.3px;
        padding: 2px 7px;
        border-radius: 4px;
        white-space: nowrap;
    }
    .pill.dry-run {
        background: color-mix(in srgb, var(--mj-text-violet) 15%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }
    .pill.blocked {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .pill.verified {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .pill.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .pill.class-transactional {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .pill.class-operational {
        background: color-mix(in srgb, var(--mj-status-info) 15%, var(--mj-bg-surface));
        color: var(--mj-status-info);
    }
    .pill.class-marketing {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }

    /* ACTIVITY FEED */
    .activity-feed { max-height: 370px; overflow-y: auto; }
    .activity-item {
        display: flex; align-items: center; gap: 12px;
        padding: 12px 20px;
        border-bottom: 1px solid var(--mj-border-default);
        transition: background 0.15s ease; cursor: pointer;
    }
    .activity-item:last-child { border-bottom: none; }
    .activity-item:hover { background: var(--mj-bg-surface-sunken); }

    .activity-icon {
        width: 34px; height: 34px;
        border-radius: 8px;
        display: flex; align-items: center; justify-content: center;
        font-size: 12px; flex-shrink: 0;
    }
    .activity-icon.email {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .activity-icon.sms {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .activity-icon.push {
        background: color-mix(in srgb, var(--mj-text-violet) 15%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }
    .activity-icon.error {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }

    .activity-body { flex: 1; min-width: 0; }
    .activity-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
    }
    .activity-title {
        font-size: 12px; font-weight: 600;
        color: var(--mj-text-primary);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        max-width: 220px;
    }
    .activity-meta {
        font-size: 11px; color: var(--mj-text-muted); margin-top: 2px;
        display: block;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .activity-status {
        font-size: 10px; font-weight: 700;
        text-transform: uppercase; letter-spacing: 0.3px;
        padding: 3px 8px;
        border-radius: 4px;
        flex-shrink: 0;
    }
    .activity-status.complete {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .activity-status.failed {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .activity-status.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .activity-status.in-progress {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }

    /* ENGAGEMENT FUNNEL */
    .funnel-list {
        display: flex;
        flex-direction: column;
    }
    .funnel-row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 11px 20px;
        border-bottom: 1px solid var(--mj-border-default);
    }
    .funnel-row:last-child { border-bottom: none; }
    .funnel-icon {
        width: 28px; height: 28px;
        border-radius: 7px;
        display: flex; align-items: center; justify-content: center;
        font-size: 12px; flex-shrink: 0;
    }
    .funnel-icon.primary {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .funnel-icon.success {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .funnel-icon.warning {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }
    .funnel-icon.error {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .funnel-icon.neutral {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
    }
    .funnel-label {
        width: 118px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
        flex-shrink: 0;
    }
    .funnel-bar-track {
        flex: 1;
        height: 7px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        overflow: hidden;
    }
    .funnel-bar-fill {
        height: 100%;
        border-radius: 4px;
        transition: width 0.4s ease;
    }
    .funnel-bar-fill.primary { background: var(--mj-brand-primary); }
    .funnel-bar-fill.success { background: var(--mj-status-success); }
    .funnel-bar-fill.warning { background: var(--mj-status-warning); }
    .funnel-bar-fill.error { background: var(--mj-status-error); }
    .funnel-bar-fill.neutral { background: var(--mj-border-strong); }
    .funnel-count {
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-text-primary);
        min-width: 44px;
        text-align: right;
    }
    .funnel-pct {
        font-size: 11px;
        color: var(--mj-text-muted);
        min-width: 40px;
        text-align: right;
    }

    /* DOMAIN & DOUBLE OPT-IN ALERTS */
    .domain-summary-chips {
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .optin-alert-banner {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 20px;
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-default);
    }
    .optin-alert-banner.has-pending {
        background: color-mix(in srgb, var(--mj-status-warning) 10%, var(--mj-bg-surface));
    }
    .optin-alert-icon {
        width: 34px; height: 34px;
        border-radius: 8px;
        display: flex; align-items: center; justify-content: center;
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
        flex-shrink: 0;
    }
    .optin-alert-body { flex: 1; min-width: 0; }
    .optin-alert-title {
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-text-primary);
    }
    .optin-alert-sub {
        font-size: 11px;
        color: var(--mj-text-muted);
    }
    .optin-alert-count {
        font-size: 18px;
        font-weight: 800;
        color: var(--mj-text-primary);
    }
    .domain-list {
        max-height: 260px;
        overflow-y: auto;
    }
    .domain-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 11px 20px;
        border-bottom: 1px solid var(--mj-border-default);
        cursor: pointer;
        transition: background 0.15s ease;
    }
    .domain-row:last-child { border-bottom: none; }
    .domain-row:hover { background: var(--mj-bg-surface-sunken); }
    .domain-info { min-width: 0; flex: 1; }
    .domain-name {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .domain-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
    }

    /* PROVIDER HEALTH */
    .provider-health-list { display: flex; flex-direction: column; }
    .provider-row {
        display: flex; align-items: center; gap: 12px;
        padding: 14px 20px;
        border-bottom: 1px solid var(--mj-border-default);
        transition: background 0.15s ease;
    }
    .provider-row:last-child { border-bottom: none; }
    .provider-row:hover { background: var(--mj-bg-surface-sunken); }

    .provider-status-dot {
        width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
        background: var(--mj-border-strong);
    }
    .provider-status-dot.active { background: var(--mj-status-success); }

    .provider-logo {
        width: 36px; height: 36px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        display: flex; align-items: center; justify-content: center;
        font-size: 16px; flex-shrink: 0;
    }
    .provider-logo.sendgrid { color: var(--mj-brand-primary); }
    .provider-logo.twilio { color: var(--mj-status-error); }
    .provider-logo.gmail { color: var(--mj-status-error); }
    .provider-logo.msgraph { color: var(--mj-brand-primary); }
    .provider-logo.expo-push { color: var(--mj-text-violet); }

    .provider-info { flex: 1; }
    .provider-name { font-size: 13px; font-weight: 600; color: var(--mj-text-primary); }
    .provider-type { font-size: 11px; color: var(--mj-text-muted); }

    .provider-health-bar {
        width: 80px; height: 6px;
        background: var(--mj-bg-surface-sunken);
        border-radius: 3px; overflow: hidden;
    }
    .provider-health-fill {
        height: 100%; border-radius: 3px;
        transition: width 0.4s ease;
    }
    .provider-health-fill.excellent { background: var(--mj-status-success); }
    .provider-health-fill.good { background: var(--mj-status-success); }
    .provider-health-fill.warning { background: var(--mj-status-warning); }
    .provider-health-fill.critical { background: var(--mj-status-error); }

    .provider-rate {
        font-size: 12px; font-weight: 700;
        min-width: 44px; text-align: right;
    }
    .provider-rate.excellent { color: var(--mj-status-success); }
    .provider-rate.good { color: var(--mj-status-success); }
    .provider-rate.warning { color: var(--mj-status-warning); }
    .provider-rate.critical { color: var(--mj-status-error); }

    /* CHANNEL BREAKDOWN */
    .channel-breakdown { display: flex; flex-direction: column; }
    .channel-row {
        display: flex; align-items: center; gap: 12px;
        padding: 14px 20px;
        border-bottom: 1px solid var(--mj-border-default);
    }
    .channel-row:last-child { border-bottom: none; }
    .channel-icon {
        width: 32px; height: 32px;
        border-radius: 8px;
        display: flex; align-items: center; justify-content: center;
        font-size: 13px; flex-shrink: 0;
    }
    .channel-icon.email {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
    }
    .channel-icon.sms {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .channel-icon.push {
        background: color-mix(in srgb, var(--mj-text-violet) 15%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }

    .channel-info { flex: 1; }
    .channel-name { font-size: 12px; font-weight: 600; color: var(--mj-text-primary); }
    .channel-count { font-size: 11px; color: var(--mj-text-muted); }

    .channel-bar-wrapper {
        width: 100px; height: 6px;
        background: var(--mj-bg-surface-sunken);
        border-radius: 3px; overflow: hidden;
    }
    .channel-bar-fill { height: 100%; border-radius: 3px; }
    .channel-bar-fill.email { background: var(--mj-brand-primary); }
    .channel-bar-fill.sms { background: var(--mj-status-success); }
    .channel-bar-fill.push { background: var(--mj-text-violet); }

    .channel-pct {
        font-size: 12px; font-weight: 700;
        color: var(--mj-text-primary);
        min-width: 36px; text-align: right;
    }

    @media (max-width: 1280px) {
        .kpi-strip { grid-template-columns: repeat(2, 1fr); }
        .content-grid, .content-grid.equal { grid-template-columns: 1fr; }
    }
    @media (max-width: 720px) {
        .kpi-strip { grid-template-columns: 1fr; }
    }
  `]
})
export class CommunicationMonitorResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.monitor.prefs.v1';
    private static readonly MS_PER_HOUR = 3_600_000; // milliseconds in one hour for window filtering and hourly buckets
    private static readonly MS_PER_DAY = 86_400_000; // milliseconds in one day for multi-day chart bucketing
    private static readonly DEFAULT_WINDOW_HOURS = 24; // default 24-hour monitoring window
    private static readonly RECENT_ACTIVITY_ROWS = 10; // recent feed rows displayed in monitor activity card

    public readonly WindowOptions: ReadonlyArray<WindowOption> = [
        { Hours: 24, Label: '24h' },
        { Hours: 168, Label: '7d' },
        { Hours: 720, Label: '30d' },
    ];

    public WindowHours = CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS;
    public IncludeDryRun = false;
    public isLoading = false;

    public Stats: MonitorStats = this.createEmptyStats();

    /** @deprecated Use {@link Stats}. */
    public get stats(): MonitorStats {
        return this.Stats;
    }
    /** @deprecated Use {@link Stats}. */
    public set stats(value: MonitorStats) {
        this.Stats = value;
    }

    public RecentLogs: MonitorLogRow[] = [];

    /** @deprecated Use {@link RecentLogs}. */
    public get recentLogs(): MonitorLogRow[] {
        return this.RecentLogs;
    }
    /** @deprecated Use {@link RecentLogs}. */
    public set recentLogs(value: MonitorLogRow[]) {
        this.RecentLogs = value;
    }

    public ChartData: HourlyBucket[] = [];

    /** @deprecated Use {@link ChartData}. */
    public get chartData(): HourlyBucket[] {
        return this.ChartData;
    }
    /** @deprecated Use {@link ChartData}. */
    public set chartData(value: HourlyBucket[]) {
        this.ChartData = value;
    }

    public ChartConfig: TimeSeriesConfig = {
        useDualAxis: false,
        showGrid: true,
        showTooltip: true,
    };

    /** @deprecated Use {@link ChartConfig}. */
    public get chartConfig(): TimeSeriesConfig {
        return this.ChartConfig;
    }
    /** @deprecated Use {@link ChartConfig}. */
    public set chartConfig(value: TimeSeriesConfig) {
        this.ChartConfig = value;
    }

    public ProviderHealth: ProviderHealth[] = [];

    /** @deprecated Use {@link ProviderHealth}. */
    public get providerHealth(): ProviderHealth[] {
        return this.ProviderHealth;
    }
    /** @deprecated Use {@link ProviderHealth}. */
    public set providerHealth(value: ProviderHealth[]) {
        this.ProviderHealth = value;
    }

    public ChannelBreakdown: ChannelBreakdown[] = [];

    /** @deprecated Use {@link ChannelBreakdown}. */
    public get channelBreakdown(): ChannelBreakdown[] {
        return this.ChannelBreakdown;
    }
    /** @deprecated Use {@link ChannelBreakdown}. */
    public set channelBreakdown(value: ChannelBreakdown[]) {
        this.ChannelBreakdown = value;
    }

    public FunnelStages: FunnelStage[] = [];
    public MachineEventCount = 0;
    public HasActivityData = false;
    public SendingDomains: SendingDomainRow[] = [];
    public DomainAlerts: DomainAlertSummary = {
        VerifiedCount: 0,
        PendingCount: 0,
        FailedCount: 0,
        PendingDoubleOptInCount: 0,
    };

    public get WindowLabel(): string {
        const match = this.WindowOptions.find((o) => o.Hours === this.WindowHours);
        return match ? match.Label : `${this.WindowHours}h`;
    }

    public get ChartBucketSizeMs(): number {
        return this.WindowHours <= CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
            ? CommunicationMonitorResourceComponent.MS_PER_HOUR
            : CommunicationMonitorResourceComponent.MS_PER_DAY;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.restorePreferences();
        this.applyInitialQueryParams();
        this.resolveChartColors();
        await this.loadData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(CommunicationMonitorResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const nextHours = this.parseWindowHours(params['hours'], CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS);
        const nextDryRun = params['dryRun'] === 'true';
        const changed = nextHours !== this.WindowHours || nextDryRun !== this.IncludeDryRun;
        if (!changed) {
            return;
        }
        this.WindowHours = nextHours;
        this.IncludeDryRun = nextDryRun;
        this.persistPreferences();
        void this.loadData();
    }

    public SetWindowHours(hours: number): void {
        if (!Number.isFinite(hours) || hours <= 0 || hours === this.WindowHours) {
            return;
        }
        this.WindowHours = hours;
        this.persistPreferences();
        this.syncQueryParams();
        void this.loadData();
    }

    public ToggleIncludeDryRun(): void {
        this.IncludeDryRun = !this.IncludeDryRun;
        this.persistPreferences();
        this.syncQueryParams();
        void this.loadData();
    }

    public OpenLogRecord(log: MonitorLogRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(log.ID));
    }

    public OpenSendingDomainRecord(domain: SendingDomainRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Sending Domains', CompositeKey.FromID(domain.ID));
    }

    public async loadData(): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const windowStart = new Date(Date.now() - this.WindowHours * CommunicationMonitorResourceComponent.MS_PER_HOUR);
            const windowStartIso = EscapeSQLString(windowStart.toISOString());
            const dryRunClause = this.IncludeDryRun ? '' : ' AND IsDryRun = 0';
            const recentFilter = this.IncludeDryRun ? '' : 'IsDryRun = 0';
            const logFields = [
                'ID', 'MessageDate', 'Status', 'Direction', 'CommunicationProvider',
                'CommunicationProviderMessageType', 'RecipientAddress', 'CommunicationSender',
                'MessageClass', 'IsDryRun', 'ComplianceDecision',
            ];

            const results = await rv.RunViews([
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `Status = 'Pending' AND ScheduledAt IS NOT NULL${dryRunClause}`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `Status = 'Pending'${dryRunClause}`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: recentFilter,
                    OrderBy: 'MessageDate DESC',
                    MaxRows: CommunicationMonitorResourceComponent.RECENT_ACTIVITY_ROWS,
                    Fields: logFields,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `MessageDate >= '${windowStartIso}'${dryRunClause}`,
                    OrderBy: 'MessageDate ASC',
                    Fields: logFields,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Providers',
                    OrderBy: 'Name ASC',
                    Fields: ['ID', 'Name', 'Status'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Activities',
                    ExtraFilter: `OccurredAt >= '${windowStartIso}'`,
                    Fields: ['ID', 'EventType', 'IsMachineEvent', 'OccurredAt'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Sending Domains',
                    OrderBy: 'Domain ASC',
                    Fields: ['ID', 'Domain', 'Status', 'CommunicationProvider', 'LastVerifiedAt', 'VerifiedAt'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Principal Preferences',
                    ExtraFilter: `State = 'Pending'`,
                    ResultType: 'count_only',
                },
            ]);

            this.applyLoadResults(results, windowStart);
        } catch (error) {
            console.error('Error loading monitor data:', error);
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    public IsComplianceBlocked(log: MonitorLogRow): boolean {
        if (!log.ComplianceDecision) {
            return false;
        }
        const parsed = SafeJSONParse<ComplianceDecisionPayload>(log.ComplianceDecision);
        if (parsed?.Decision) {
            return parsed.Decision.toLowerCase() === 'blocked';
        }
        return log.ComplianceDecision.trim().toLowerCase() === 'blocked';
    }

    public GetActivityIconClass(log: MonitorLogRow): string {
        if (log.Status === 'Failed' || this.IsComplianceBlocked(log)) return 'error';
        const type = (log.CommunicationProviderMessageType || '').toLowerCase();
        if (type.includes('sms')) return 'sms';
        if (type.includes('push') || type.includes('expo')) return 'push';
        return 'email';
    }

    /** @deprecated Use {@link GetActivityIconClass}. */
    public getActivityIconClass(log: MonitorLogRow): string {
        return this.GetActivityIconClass(log);
    }

    public GetActivityIcon(log: MonitorLogRow): string {
        if (log.Direction === 'Receiving') return 'fa-solid fa-arrow-down';
        const type = (log.CommunicationProviderMessageType || '').toLowerCase();
        if (type.includes('sms')) return 'fa-solid fa-comment-sms';
        if (type.includes('push') || type.includes('expo')) return 'fa-solid fa-mobile-screen-button';
        return 'fa-solid fa-envelope';
    }

    /** @deprecated Use {@link GetActivityIcon}. */
    public getActivityIcon(log: MonitorLogRow): string {
        return this.GetActivityIcon(log);
    }

    public GetHealthClass(rate: number): string {
        if (rate >= 98) return 'excellent';
        if (rate >= 95) return 'good';
        if (rate >= 85) return 'warning';
        return 'critical';
    }

    /** @deprecated Use {@link GetHealthClass}. */
    public getHealthClass(rate: number): string {
        return this.GetHealthClass(rate);
    }

    public GetDomainStatusClass(status: MJCommunicationSendingDomainEntity['Status']): string {
        switch (status) {
            case 'Verified':
                return 'verified';
            case 'Pending':
                return 'pending';
            case 'Failed':
            case 'Revoked':
            default:
                return 'blocked';
        }
    }

    public GetMessageClassBadgeClass(messageClass: MJCommunicationLogEntity['MessageClass']): string {
        switch (messageClass) {
            case 'Transactional':
                return 'class-transactional';
            case 'Operational':
                return 'class-operational';
            case 'Marketing':
                return 'class-marketing';
            default:
                return '';
        }
    }

    private createEmptyStats(): MonitorStats {
        return {
            totalSent: 0,
            deliveryRate: 100,
            pending: 0,
            failed: 0,
            liveOutbound: 0,
            inboundReceived: 0,
            deliveredCount: 0,
            openRate: 0,
            clickRate: 0,
            openedCount: 0,
            clickedCount: 0,
            complianceBlocked: 0,
            providerFailed: 0,
            bounceSpamRate: 0,
            softBounces: 0,
            hardBounces: 0,
            spamComplaints: 0,
            scheduledQueue: 0,
        };
    }

    private restorePreferences(): void {
        const prefs = ReadUserJsonSetting<MonitorPrefs>(
            CommunicationMonitorResourceComponent.PREFS_SETTING,
            {},
            (raw) => {
                const parsed: MonitorPrefs = {};
                const h = raw['WindowHours'];
                if (typeof h === 'number' && Number.isFinite(h) && h > 0) {
                    parsed.WindowHours = h;
                }
                const dry = raw['IncludeDryRun'];
                if (typeof dry === 'boolean') {
                    parsed.IncludeDryRun = dry;
                }
                return parsed;
            },
        );
        if (prefs.WindowHours) {
            this.WindowHours = prefs.WindowHours;
        }
        if (prefs.IncludeDryRun !== undefined) {
            this.IncludeDryRun = prefs.IncludeDryRun;
        }
    }

    private applyInitialQueryParams(): void {
        const params = this.GetQueryParams();
        if ('hours' in params) {
            this.WindowHours = this.parseWindowHours(params['hours'], this.WindowHours);
        }
        if ('dryRun' in params) {
            this.IncludeDryRun = params['dryRun'] === 'true';
        }
    }

    private parseWindowHours(raw: string | undefined, fallback: number): number {
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    }

    private persistPreferences(): void {
        WriteUserJsonSettingDebounced(CommunicationMonitorResourceComponent.PREFS_SETTING, {
            WindowHours: this.WindowHours,
            IncludeDryRun: this.IncludeDryRun,
        });
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            hours: this.WindowHours === CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
                ? null
                : String(this.WindowHours),
            dryRun: this.IncludeDryRun ? 'true' : null,
        });
    }

    private resolveChartColors(): void {
        if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
            return;
        }
        const style = getComputedStyle(document.documentElement);
        const primary = style.getPropertyValue('--mj-brand-primary').trim();
        const error = style.getPropertyValue('--mj-status-error').trim();
        const colors = [primary, error].filter((c) => c.length > 0);
        this.ChartConfig = {
            useDualAxis: false,
            showGrid: true,
            showTooltip: true,
            ...(colors.length === 2 ? { colors } : {}),
        };
    }

    private applyLoadResults(results: RunViewResult[], windowStart: Date): void {
        const [
            scheduledQueueResult,
            pendingResult,
            recentResult,
            windowLogsResult,
            providersResult,
            activitiesResult,
            domainsResult,
            pendingOptInResult,
        ] = results;

        const nextStats = this.createEmptyStats();
        nextStats.scheduledQueue = scheduledQueueResult.Success ? (scheduledQueueResult.TotalRowCount ?? 0) : 0;
        nextStats.pending = pendingResult.Success ? (pendingResult.TotalRowCount ?? 0) : 0;

        this.RecentLogs = recentResult.Success ? (recentResult.Results as MonitorLogRow[]) : [];
        const windowLogs = windowLogsResult.Success ? (windowLogsResult.Results as MonitorLogRow[]) : [];
        const activities = activitiesResult.Success ? (activitiesResult.Results as MonitorActivityRow[]) : [];
        const providers = providersResult.Success ? (providersResult.Results as MonitorProviderRow[]) : [];
        const domains = domainsResult.Success ? (domainsResult.Results as SendingDomainRow[]) : [];
        const pendingOptIn = pendingOptInResult.Success ? (pendingOptInResult.TotalRowCount ?? 0) : 0;

        this.computeLogStats(nextStats, windowLogs);
        this.computeActivityMetrics(nextStats, activities);
        this.Stats = nextStats;
        this.ChartData = this.processTrendData(windowLogs, windowStart);
        this.ChannelBreakdown = this.buildChannelBreakdown(windowLogs);
        this.ProviderHealth = this.buildProviderHealth(providers, windowLogs);
        this.computeDomainAlerts(domains, pendingOptIn);
    }

    private computeLogStats(stats: MonitorStats, logs: MonitorLogRow[]): void {
        const outbound = logs.filter((l) => l.Direction === 'Sending');
        const inbound = logs.filter((l) => l.Direction === 'Receiving');
        const outboundFailed = outbound.filter((l) => l.Status === 'Failed').length;
        const complianceBlocked = logs.filter((l) => this.IsComplianceBlocked(l)).length;
        const providerFailed = logs.filter((l) => l.Status === 'Failed' && !this.IsComplianceBlocked(l)).length;

        stats.liveOutbound = outbound.length;
        stats.inboundReceived = inbound.length;
        stats.totalSent = outbound.length;
        stats.complianceBlocked = complianceBlocked;
        stats.providerFailed = providerFailed;
        stats.failed = complianceBlocked + providerFailed;
        stats.deliveryRate = outbound.length > 0
            ? parseFloat((((outbound.length - outboundFailed) / outbound.length) * 100).toFixed(1))
            : 100;
    }

    private computeActivityMetrics(stats: MonitorStats, activities: MonitorActivityRow[]): void {
        this.HasActivityData = activities.length > 0;
        this.MachineEventCount = activities.filter((a) => a.IsMachineEvent).length;

        const counts = new Map<MJCommunicationActivityEntity['EventType'], number>();
        for (const a of activities) {
            if (a.IsMachineEvent && (a.EventType === 'Opened' || a.EventType === 'Clicked')) {
                continue;
            }
            counts.set(a.EventType, (counts.get(a.EventType) ?? 0) + 1);
        }

        const delivered = counts.get('Delivered') ?? 0;
        const opened = counts.get('Opened') ?? 0;
        const clicked = counts.get('Clicked') ?? 0;
        const unsubscribed = counts.get('Unsubscribed') ?? 0;
        const softBounce = counts.get('Soft Bounce') ?? 0;
        const hardBounce = counts.get('Hard Bounce') ?? 0;
        const spam = counts.get('Spam Complaint') ?? 0;

        stats.deliveredCount = delivered;
        stats.openedCount = opened;
        stats.clickedCount = clicked;
        stats.softBounces = softBounce;
        stats.hardBounces = hardBounce;
        stats.spamComplaints = spam;

        const engagementBase = delivered > 0 ? delivered : stats.liveOutbound;
        stats.openRate = engagementBase > 0 ? parseFloat(((opened / engagementBase) * 100).toFixed(1)) : 0;
        stats.clickRate = engagementBase > 0 ? parseFloat(((clicked / engagementBase) * 100).toFixed(1)) : 0;

        const bounceBase = delivered + softBounce + hardBounce > 0
            ? delivered + softBounce + hardBounce
            : stats.liveOutbound;
        stats.bounceSpamRate = bounceBase > 0
            ? parseFloat((((softBounce + hardBounce + spam) / bounceBase) * 100).toFixed(1))
            : 0;

        const funnelBase = Math.max(delivered, opened, clicked, unsubscribed, softBounce, hardBounce, spam, 1);
        this.FunnelStages = [
            this.buildFunnelStage('Delivered', 'Delivered', delivered, funnelBase, 'fa-solid fa-check-double', 'primary'),
            this.buildFunnelStage('Opened', 'Opened (Human)', opened, funnelBase, 'fa-solid fa-envelope-open', 'success'),
            this.buildFunnelStage('Clicked', 'Clicked (Human)', clicked, funnelBase, 'fa-solid fa-arrow-pointer', 'success'),
            this.buildFunnelStage('Unsubscribed', 'Unsubscribed', unsubscribed, funnelBase, 'fa-solid fa-user-minus', 'neutral'),
            this.buildFunnelStage('Soft Bounce', 'Soft Bounce', softBounce, funnelBase, 'fa-solid fa-rotate-left', 'warning'),
            this.buildFunnelStage('Hard Bounce', 'Hard Bounce', hardBounce, funnelBase, 'fa-solid fa-circle-xmark', 'error'),
            this.buildFunnelStage('Spam Complaint', 'Spam Complaint', spam, funnelBase, 'fa-solid fa-flag', 'error'),
        ];
    }

    private buildFunnelStage(
        eventType: MJCommunicationActivityEntity['EventType'],
        label: string,
        count: number,
        base: number,
        iconClass: string,
        toneClass: FunnelStage['ToneClass'],
    ): FunnelStage {
        return {
            EventType: eventType,
            Label: label,
            Count: count,
            Percentage: Math.round((count / base) * 100),
            IconClass: iconClass,
            ToneClass: toneClass,
        };
    }

    private computeDomainAlerts(domains: SendingDomainRow[], pendingDoubleOptIn: number): void {
        this.SendingDomains = domains;
        this.DomainAlerts = {
            VerifiedCount: domains.filter((d) => d.Status === 'Verified').length,
            PendingCount: domains.filter((d) => d.Status === 'Pending').length,
            FailedCount: domains.filter((d) => d.Status === 'Failed' || d.Status === 'Revoked').length,
            PendingDoubleOptInCount: pendingDoubleOptIn,
        };
    }

    private processTrendData(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        return this.WindowHours <= CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
            ? this.buildHourlyBuckets(logs, startTime)
            : this.buildDailyBuckets(logs, startTime);
    }

    private buildHourlyBuckets(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        const buckets: HourlyBucket[] = [];
        const now = new Date();
        const current = new Date(startTime);
        current.setMinutes(0, 0, 0);

        while (current <= now) {
            const bucketStart = new Date(current);
            const bucketEnd = new Date(current.getTime() + CommunicationMonitorResourceComponent.MS_PER_HOUR);
            buckets.push(this.createTrendBucket(logs, bucketStart, bucketEnd));
            current.setHours(current.getHours() + 1);
        }
        return buckets;
    }

    private buildDailyBuckets(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        const buckets: HourlyBucket[] = [];
        const now = new Date();
        const current = new Date(startTime);
        current.setUTCHours(0, 0, 0, 0);

        while (current <= now) {
            const bucketStart = new Date(current);
            const bucketEnd = new Date(current.getTime() + CommunicationMonitorResourceComponent.MS_PER_DAY);
            buckets.push(this.createTrendBucket(logs, bucketStart, bucketEnd));
            current.setUTCDate(current.getUTCDate() + 1);
        }
        return buckets;
    }

    private createTrendBucket(logs: MonitorLogRow[], bucketStart: Date, bucketEnd: Date): HourlyBucket {
        const bucketLogs = logs.filter((l) => {
            const d = new Date(l.MessageDate);
            return d >= bucketStart && d < bucketEnd;
        });
        return {
            timestamp: bucketStart,
            executions: bucketLogs.length,
            errors: bucketLogs.filter((l) => l.Status === 'Failed').length,
            cost: 0,
            tokens: 0,
            avgTime: 0,
        };
    }

    private buildProviderHealth(providers: MonitorProviderRow[], logs: MonitorLogRow[]): ProviderHealth[] {
        return providers.map((p) => {
            const providerLogs = logs.filter((l) => l.CommunicationProvider === p.Name);
            const sent = providerLogs.length;
            const failed = providerLogs.filter((l) => l.Status === 'Failed').length;
            const rate = sent > 0 ? parseFloat((((sent - failed) / sent) * 100).toFixed(1)) : 100;

            return {
                Name: p.Name,
                Type: this.getProviderType(p.Name),
                SentCount: sent,
                SuccessRate: rate,
                IsActive: p.Status === 'Active',
                IconClass: this.getProviderIconClass(p.Name),
                ColorClass: this.getProviderColorClass(p.Name),
            };
        });
    }

    private buildChannelBreakdown(logs: MonitorLogRow[]): ChannelBreakdown[] {
        const total = logs.length;
        if (total === 0) return [];

        let emailCount = 0;
        let smsCount = 0;
        let pushCount = 0;
        for (const l of logs) {
            const type = (l.CommunicationProviderMessageType || '').toLowerCase();
            if (type.includes('sms')) {
                smsCount++;
            } else if (type.includes('push') || type.includes('expo')) {
                pushCount++;
            } else {
                emailCount++;
            }
        }

        const channels: ChannelBreakdown[] = [];
        if (emailCount > 0) {
            channels.push({
                Name: 'Email',
                IconClass: 'fa-solid fa-envelope',
                Count: emailCount,
                Percentage: Math.round((emailCount / total) * 100),
                ColorClass: 'email',
            });
        }
        if (smsCount > 0) {
            channels.push({
                Name: 'SMS',
                IconClass: 'fa-solid fa-comment-sms',
                Count: smsCount,
                Percentage: Math.round((smsCount / total) * 100),
                ColorClass: 'sms',
            });
        }
        if (pushCount > 0) {
            channels.push({
                Name: 'Push',
                IconClass: 'fa-solid fa-mobile-screen-button',
                Count: pushCount,
                Percentage: Math.round((pushCount / total) * 100),
                ColorClass: 'push',
            });
        }
        return channels;
    }

    private getProviderType(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('twilio')) return 'SMS';
        if (n.includes('expo') || n.includes('push')) return 'Push';
        return 'Email';
    }

    private getProviderIconClass(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('expo') || n.includes('push')) return 'fa-solid fa-mobile-screen-button';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'fa-brands fa-microsoft';
        return 'fa-solid fa-server';
    }

    private getProviderColorClass(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'sendgrid';
        if (n.includes('twilio')) return 'twilio';
        if (n.includes('expo') || n.includes('push')) return 'expo-push';
        if (n.includes('gmail') || n.includes('google')) return 'gmail';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'msgraph';
        return '';
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Monitor';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-chart-line';
    }
}
