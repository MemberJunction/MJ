import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { map, takeUntil, debounceTime } from 'rxjs/operators';
import {
  AIInstrumentationService,
  DashboardKPIs,
  TrendData,
  LiveExecution,
  ChartData,
  ExecutionDetails
} from '../services/ai-instrumentation.service';
import { ComputeCoveragePercent, GetBucketSizeMs } from '../services/ai-usage-analytics.compute';
import { DataPointClickEvent } from './charts/time-series-chart.component';
import { KPICardData } from './widgets/kpi-card.component';
import { HeatmapData } from './charts/performance-heatmap.component';
import { RunView, CompositeKey } from '@memberjunction/core';
import { ResourceData } from "@memberjunction/core-entities";
import { MJAIPromptRunEntityExtended, MJAIAgentRunEntityExtended, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';

export interface DrillDownTab {
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  title: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  type: 'chart' | 'executions' | 'model-detail';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  data?: any;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  timestamp?: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  metric?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  closeable: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface ExecutionRecord {
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  type: 'prompt' | 'agent';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  name: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  model?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  status: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  startTime: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  endTime?: Date;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  duration: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  cost: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  tokens: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  errorMessage?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface ExecutionMonitoringState {
  selectedTimeRange: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  refreshInterval: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  panelStates: {  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    cost: boolean;
    efficiency: boolean;
    executions: boolean;
  };
  drillDownTabs: Array<{  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    id: string;
    title: string;
    type: string;
    timestamp?: string;
    metric?: string;
  }>;
  activeTabId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  splitterSizes?: number[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}
/**
 * AI Monitor Resource - displays AI execution monitoring and analytics
 * Extends BaseResourceComponent to work with the resource type system
 */
@RegisterClass(BaseResourceComponent, 'AIExecutionMonitoringResource')
@Component({
  standalone: false,
  selector: 'app-execution-monitoring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="execution-monitoring" [class.loading]="isLoading">
      <!-- Loading Overlay -->
      @if (isLoading) {
        <div class="loading-overlay">
          <mj-loading text="Loading dashboard data..." size="large"></mj-loading>
        </div>
      }
      <!-- Header Controls -->
      <div class="monitoring-header">
        <h2 class="monitoring-title">
          <i class="fa-solid fa-chart-line"></i>
          AI Execution Monitoring
        </h2>
        
        <div class="monitoring-controls">
          <div class="time-range-control">
            <label>Time Range:</label>
            <select [(ngModel)]="selectedTimeRange" (change)="onTimeRangeChange()" [disabled]="isLoading">
              <option value="1h">Last Hour</option>
              <option value="6h">Last 6 Hours</option>
              <option value="24h">Last 24 Hours</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
            </select>
          </div>
          
          <button class="refresh-btn" (click)="refreshData()" [disabled]="isLoading">
            <i class="fa-solid fa-refresh" [class.spinning]="isLoading"></i>
            Refresh
          </button>
        </div>
      </div>

      <!-- KPI Dashboard -->
      <div class="kpi-dashboard">
        <div class="kpi-grid">
          @for (kpi of kpiCards$ | async; track kpi.title) {
            <app-kpi-card 
              [data]="kpi"
              (click)="onKpiClick(kpi)"
              [class.clickable]="isKpiClickable(kpi)"
            ></app-kpi-card>
          }
        </div>
      </div>

      <!-- Main Dashboard with Splitter -->
      <as-split direction="vertical" class="dashboard-splitter">
        <!-- Top Row: System Health and Trends Chart -->
        <as-split-area [size]="45">
          <as-split direction="horizontal">
            <!-- System Health -->
            <as-split-area [size]="30">
              <div class="dashboard-section system-status">
                <div class="status-container">
                  <div class="chart-header">
                    <h4 class="chart-title">
                      <i class="fa-solid fa-heartbeat"></i>
                      System Health
                    </h4>
                  </div>
                  @if (kpis$ | async; as kpis) {
                    <div class="status-metrics">
                      <div class="status-metric">
                        <div class="status-icon status-icon--success">
                          <i class="fa-solid fa-check"></i>
                        </div>
                        <div class="status-info">
                          <div class="status-label">Success Rate</div>
                          <div class="status-value">{{ (kpis.successRate * 100).toFixed(1) }}%</div>
                          <div class="status-subtitle">Last {{ selectedTimeRange }}</div>
                        </div>
                      </div>
                      
                      <div class="status-metric">
                        <div class="status-icon status-icon--warning">
                          <i class="fa-solid fa-exclamation-triangle"></i>
                        </div>
                        <div class="status-info">
                          <div class="status-label">Error Rate</div>
                          <div class="status-value">{{ (kpis.errorRate * 100).toFixed(1) }}%</div>
                          <div class="status-subtitle">{{ kpis.totalExecutions }} total executions</div>
                        </div>
                      </div>
                      
                      <div class="status-metric">
                        <div class="status-icon status-icon--info">
                          <i class="fa-solid fa-clock"></i>
                        </div>
                        <div class="status-info">
                          <div class="status-label">Avg Response Time</div>
                          <div class="status-value">{{ (kpis.avgExecutionTime / 1000).toFixed(2) }}s</div>
                          <div class="status-subtitle">Across all models</div>
                        </div>
                      </div>
                      
                      <div class="status-metric">
                        <div class="status-icon status-icon--primary">
                          <i class="fa-solid fa-bolt"></i>
                        </div>
                        <div class="status-info">
                          <div class="status-label">Active Executions</div>
                          <div class="status-value">{{ kpis.activeExecutions }}</div>
                          <div class="status-subtitle">Currently running</div>
                        </div>
                      </div>
                    </div>
                  }
                </div>
              </div>
            </as-split-area>

            <!-- Drill-down Tab Container -->
            <as-split-area [size]="70">
              <div class="dashboard-section drill-down-container">
                <div class="drill-down-tabs">
                  <div class="tab-header">
                    @for (tab of drillDownTabs; track tab.id) {
                      <div 
                        class="tab-item"
                        [class.active]="activeTabId === tab.id"
                        (click)="selectTab(tab.id)"
                      >
                        <span class="tab-title">{{ tab.title }}</span>
                        @if (tab.closeable) {
                          <button 
                            class="tab-close"
                            (click)="closeTab($event, tab.id)"
                            title="Close tab"
                          >
                            <i class="fa-solid fa-times"></i>
                          </button>
                        }
                      </div>
                    }
                  </div>
                  
                  <div class="tab-content">
                    @if (activeTab?.type === 'chart') {
                      <div class="tab-pane trends-chart">
                        <app-time-series-chart
                          [data]="(trends$ | async) ?? []"
                          title="Execution Trends"
                          [config]="timeSeriesConfig"
                          [BucketSizeMs]="TrendBucketMs"
                          (dataPointClick)="onDataPointClick($event)"
                          (timeRangeChange)="onChartTimeRangeChange($event)"
                        ></app-time-series-chart>
                      </div>
                    }
                    
                    @if (activeTab?.type === 'executions') {
                      <div class="tab-pane executions-drill-down">
                        <div class="drill-down-header">
                          <h4>
                            <i class="fa-solid fa-list"></i>
                            {{ activeTab?.title }}
                          </h4>
                          <div class="drill-down-meta">
                            @if (activeTab?.timestamp) {
                              <span class="timestamp">{{ getFormattedTimestamp(activeTab) }}</span>
                            }
                            @if (activeTab?.metric) {
                              <span class="metric-badge">{{ getFormattedMetricLabel(activeTab) }}</span>
                            }
                          </div>
                        </div>
                        
                        @if (loadingDrillDown) {
                          <div class="loading-spinner">
                            <mj-loading text="Loading execution details..." size="small"></mj-loading>
                          </div>
                        } @else if (activeTab?.data?.length > 0) {
                          <div class="executions-table">
                            <div class="table-header">
                              <div class="header-cell">Type</div>
                              <div class="header-cell">Name</div>
                              <div class="header-cell">Model</div>
                              <div class="header-cell">Status</div>
                              <div class="header-cell">Duration</div>
                              <div class="header-cell">Cost</div>
                              <div class="header-cell">Tokens</div>
                              <div class="header-cell">Time</div>
                            </div>
                            @for (execution of activeTab?.data; track execution.id) {
                              <div 
                                class="table-row"
                                (click)="viewExecutionDetail(execution)"
                              >
                                <div class="table-cell">
                                  <span class="type-badge" [class]="'type-badge--' + execution.type">
                                    {{ execution.type }}
                                  </span>
                                </div>
                                <div class="table-cell">{{ execution.name }}</div>
                                <div class="table-cell">{{ execution.model || 'N/A' }}</div>
                                <div class="table-cell">
                                  <span class="status-badge" [class]="'status-badge--' + execution.status">
                                    {{ execution.status }}
                                  </span>
                                </div>
                                <div class="table-cell">{{ formatDuration(execution.duration) }}</div>
                                <div class="table-cell">{{ formatCurrency(execution.cost) }}</div>
                                <div class="table-cell">{{ execution.tokens.toLocaleString() }}</div>
                                <div class="table-cell">{{ formatTime(execution.startTime) }}</div>
                              </div>
                            }
                          </div>
                        } @else {
                          <mj-empty-state Size="compact" Icon="fa-solid fa-inbox"
                            Title="No executions found for this time period" />
                        }
                      </div>
                    }
                    
                    @if (activeTab?.type === 'model-detail') {
                      <div class="tab-pane model-detail">
                        <div class="drill-down-header">
                          <h4>
                            <i class="fa-solid fa-microchip"></i>
                            Model Details: {{ activeTab?.data?.name }}
                          </h4>
                        </div>
                        
                        @if (loadingDrillDown) {
                          <div class="loading-spinner">
                            <mj-loading text="Loading model details..." size="small"></mj-loading>
                          </div>
                        } @else if (activeTab?.data) {
                          <div class="model-details">
                            <div class="model-info-grid">
                              <div class="info-item">
                                <label>Model Name:</label>
                                <span>{{ activeTab?.data?.name }}</span>
                              </div>
                              <div class="info-item">
                                <label>Vendor:</label>
                                <span>{{ activeTab?.data?.vendor }}</span>
                              </div>
                              <div class="info-item">
                                <label>API Name:</label>
                                <span>{{ activeTab?.data?.apiName }}</span>
                              </div>
                              <div class="info-item">
                                <label>Input Cost:</label>
                                <span>\${{ activeTab?.data?.inputTokenCost?.toFixed(6) || '0' }} per token</span>
                              </div>
                              <div class="info-item">
                                <label>Output Cost:</label>
                                <span>\${{ activeTab?.data?.outputTokenCost?.toFixed(6) || '0' }} per token</span>
                              </div>
                              <div class="info-item">
                                <label>Active:</label>
                                <span class="status-indicator" [class.active]="activeTab?.data?.isActive">
                                  {{ activeTab?.data?.isActive ? 'Yes' : 'No' }}
                                </span>
                              </div>
                            </div>
                            
                            @if (activeTab?.data?.description) {
                              <div class="model-description">
                                <h5>Description</h5>
                                <p>{{ activeTab?.data?.description }}</p>
                              </div>
                            }
                          </div>
                        }
                      </div>
                    }
                  </div>
                </div>
              </div>
            </as-split-area>
          </as-split>
        </as-split-area>

        <!-- Bottom Row: Analysis Panels with Expansion Layout -->
        <as-split-area [size]="55">
          <as-split direction="horizontal">
            <!-- Left: Performance Heatmap -->
            <as-split-area [size]="50">
              <div class="dashboard-section performance-matrix">
                <app-performance-heatmap
                  [data]="(performanceMatrix$ | async) ?? []"
                  title="Agent vs Model Performance"
                  [config]="heatmapConfig"
                ></app-performance-heatmap>
              </div>
            </as-split-area>

            <!-- Right: Analysis Panels with Collapsible Sections -->
            <as-split-area [size]="50">
              <div class="dashboard-section analysis-panels">
                
                <!-- Cost Analysis Panel -->
                <mj-accordion-panel Size="sm" [FlushBody]="true" [Expanded]="panelStates.cost" (ExpandedChange)="onPanelExpandedChange('cost', $event)">
                  <ng-template mjAccordionTitle>
                    <span class="panel-title">
                      <i class="fa-solid fa-dollar-sign"></i>
                      Cost Analysis
                    </span>
                  </ng-template>
                  <ng-template mjAccordionBody>
                    <div class="panel-content">
                      @if (costData$ | async; as costData) {
                        <div class="cost-bars">
                          @for (item of costData.slice(0, 8); track item.model) {
                            <div class="cost-bar-item">
                              <div class="cost-bar-info">
                                <span class="model-name">{{ item.model }}</span>
                                <span class="cost-value">{{ formatCurrency(item.cost) }}</span>
                              </div>
                              <div class="cost-bar-container">
                                <div 
                                  class="cost-bar"
                                  [style.width.%]="getCostBarWidth(item.cost, getMaxCost(costData))"
                                ></div>
                              </div>
                              <div class="token-info">
                                {{ formatTokens(item.tokens) }} tokens
                              </div>
                            </div>
                          }
                        </div>
                      }
                    </div>
                  </ng-template>
                </mj-accordion-panel>

                <!-- Token Efficiency Panel -->
                <mj-accordion-panel Size="sm" [FlushBody]="true" [Expanded]="panelStates.efficiency" (ExpandedChange)="onPanelExpandedChange('efficiency', $event)">
                  <ng-template mjAccordionTitle>
                    <span class="panel-title">
                      <i class="fa-solid fa-chart-pie"></i>
                      Token Efficiency
                    </span>
                  </ng-template>
                  <ng-template mjAccordionBody>
                    <div class="panel-content">
                      @if (tokenEfficiency$ | async; as efficiencyData) {
                        <div class="efficiency-items">
                          @for (item of efficiencyData.slice(0, 6); track item.model) {
                            <div class="efficiency-item">
                              <div class="efficiency-header">
                                <span class="model-name">{{ item.model }}</span>
                                <span class="efficiency-ratio">
                                  {{ getTokenRatio(item.inputTokens, item.outputTokens) }}
                                </span>
                              </div>
                              <div class="token-breakdown">
                                <div class="token-bar">
                                  <div 
                                    class="token-segment token-segment--input"
                                    [style.width.%]="getTokenPercentage(item.inputTokens, item.inputTokens + item.outputTokens)"
                                  ></div>
                                  <div 
                                    class="token-segment token-segment--output"
                                    [style.width.%]="getTokenPercentage(item.outputTokens, item.inputTokens + item.outputTokens)"
                                  ></div>
                                </div>
                                <div class="token-labels">
                                  <span class="input-label">Input: {{ formatTokens(item.inputTokens) }}</span>
                                  <span class="output-label">Output: {{ formatTokens(item.outputTokens) }}</span>
                                </div>
                              </div>
                              <div class="cost-per-token">
                                {{ formatCostPerToken(item.cost, item.inputTokens + item.outputTokens) }}
                              </div>
                            </div>
                          }
                        </div>
                      }
                    </div>
                  </ng-template>
                </mj-accordion-panel>

                <!-- Live Executions Panel -->
                <mj-accordion-panel Size="sm" [FlushBody]="true" [Expanded]="panelStates.executions" (ExpandedChange)="onPanelExpandedChange('executions', $event)">
                  <ng-template mjAccordionTitle>
                    <span class="panel-title">
                      <i class="fa-solid fa-bolt"></i>
                      Live Executions
                    </span>
                  </ng-template>
                  <ng-template mjAccordionBody>
                    <div class="panel-content live-executions-panel">
                      <app-live-execution-widget
                        [executions]="(liveExecutions$ | async) ?? []"
                        (executionClick)="onExecutionClick($event)"
                      ></app-live-execution-widget>
                    </div>
                  </ng-template>
                </mj-accordion-panel>
              </div>
            </as-split-area>
          </as-split>
        </as-split-area>
      </as-split>

      <!-- Execution Details Modal -->
      @if (selectedExecution) {
        <div class="execution-modal" (click)="closeExecutionModal()">
        <div class="execution-modal-content" (click)="$event.stopPropagation()">
          <div class="execution-modal-header">
            <h3>Execution Details</h3>
            <div class="modal-header-actions">
              <button class="open-record-btn" (click)="openFullRecord()">
                <i class="fa-solid fa-external-link-alt"></i>
                Open
              </button>
              <button class="close-btn" (click)="closeExecutionModal()">
                <i class="fa-solid fa-times"></i>
              </button>
            </div>
          </div>
          <div class="execution-modal-body">
            @if (executionDetails) {
              <div class="execution-details">
              <div class="detail-section">
                <h4>Basic Information</h4>
                <div class="detail-grid">
                  <div class="detail-item">
                    <label>Type:</label>
                    <span>{{ executionDetails.type | titlecase }}</span>
                  </div>
                  <div class="detail-item">
                    <label>Name:</label>
                    <span>{{ executionDetails.name }}</span>
                  </div>
                  <div class="detail-item">
                    <label>Status:</label>
                    <span class="status-badge" [class]="'status-badge--' + executionDetails.status">
                      {{ executionDetails.status | titlecase }}
                    </span>
                  </div>
                  <div class="detail-item">
                    <label>Started:</label>
                    <span>{{ executionDetails.startTime | date:'medium' }}</span>
                  </div>
                  @if (executionDetails.endTime) {
                    <div class="detail-item">
                      <label>Completed:</label>
                      <span>{{ executionDetails.endTime | date:'medium' }}</span>
                    </div>
                  }
                  <div class="detail-item">
                    <label>Duration:</label>
                    <span>{{ formatDuration(getDuration(executionDetails)) }}</span>
                  </div>
                </div>
              </div>
              
              <div class="detail-section">
                <h4>Resource Usage</h4>
                <div class="detail-grid">
                  <div class="detail-item">
                    <label>Cost:</label>
                    <span>{{ formatCurrency(executionDetails.cost, 6) }}</span>
                  </div>
                  <div class="detail-item">
                    <label>Tokens:</label>
                    <span>{{ executionDetails.tokens.toLocaleString() }}</span>
                  </div>
                  @if (executionDetails.model) {
                    <div class="detail-item">
                      <label>Model:</label>
                      <span>{{ executionDetails.model }}</span>
                    </div>
                  }
                </div>
              </div>
              
              @if (executionDetails.errorMessage) {
                <div class="detail-section">
                  <h4>Error Information</h4>
                  <div class="error-message">{{ executionDetails.errorMessage }}</div>
                </div>
              }
              
              @if (executionDetails.children.length > 0) {
                <div class="detail-section">
                  <h4>Child Executions ({{ executionDetails.children.length }})</h4>
                  <div class="child-executions">
                    @for (child of executionDetails.children; track child.id) {
                      <div class="child-execution">
                    <div class="child-info">
                      <span class="child-name">{{ child.name }}</span>
                      <span class="child-type">{{ child.type }}</span>
                      <span class="child-status" [class]="'status-badge--' + child.status">
                        {{ child.status }}
                      </span>
                    </div>
                    <div class="child-metrics">
                        <span>{{ formatCurrency(child.cost) }}</span>
                        <span>{{ child.tokens.toLocaleString() }} tokens</span>
                      </div>
                      </div>
                    }
                  </div>
                </div>
              }
              </div>
            }
            
            @if (loadingExecutionDetails) {
              <div class="loading-details">
                <mj-loading text="Loading execution details..." size="medium"></mj-loading>
              </div>
            }
          </div>
        </div>
        </div>
      }
    </div>
  `,
  styles: [`
    .execution-monitoring {
      padding: 0;
      background: var(--mj-bg-surface-card);
      width: 100%;
      height: 100%;
      position: relative;
      overflow: auto;
      display: flex;
      flex-direction: column;
    }

    .execution-monitoring.loading {
      overflow: hidden;
    }

    /* Loading Overlay */
    .loading-overlay {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: color-mix(in srgb, var(--mj-bg-surface) 70%, transparent);
      z-index: 999;
      display: flex;
      align-items: center;
      justify-content: center;
      backdrop-filter: blur(4px);
    }

    /* === Dashboard Header - Clean White Style === */
    .monitoring-header {
      background: var(--mj-bg-surface);
      padding: 16px 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 16px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
      border-bottom: 1px solid var(--mj-border-default);
      position: relative;
      z-index: 10;
    }

    .monitoring-title {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .monitoring-title i {
      color: var(--mj-brand-primary);
      font-size: 22px;
    }

    .monitoring-controls {
      display: flex;
      gap: 12px;
      align-items: center;
      flex-wrap: wrap;
    }

    .time-range-control {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
    }

    .time-range-control label {
      color: var(--mj-text-muted);
      font-weight: 500;
    }

    .time-range-control select {
      padding: 8px 14px;
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      font-size: 13px;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      cursor: pointer;
      transition: all 0.2s ease;
    }

    .time-range-control select:hover:not(:disabled) {
      background: var(--mj-bg-surface-sunken);
      border-color: var(--mj-border-strong);
    }

    .time-range-control select:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    .time-range-control select:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .time-range-control select option {
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }

    .refresh-btn {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.2s ease;
      box-shadow: 0 2px 8px color-mix(in srgb, var(--mj-brand-primary) 25%, transparent);
    }

    .refresh-btn:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
      transform: translateY(-1px);
      box-shadow: 0 4px 12px color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
    }

    .refresh-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
      transform: none;
    }

    .refresh-btn i.spinning {
      animation: spin 1s linear infinite;
    }

    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }

    .kpi-dashboard {
      padding: 20px;
    }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 16px;
    }

    .dashboard-splitter {
      flex: 1;
      min-height: 500px;
      margin: 0 20px 20px 20px;
    }

    .dashboard-section {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: 0 4px 16px color-mix(in srgb, var(--mj-brand-primary) 8%, transparent);
      overflow: hidden;
      height: 100%;
      display: flex;
      flex-direction: column;
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 8%, transparent);
      transition: box-shadow 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    }

    .dashboard-section:hover {
      box-shadow: 0 8px 24px color-mix(in srgb, var(--mj-brand-primary) 12%, transparent);
    }

    /* Ensure splitter areas take full height */
    :host ::ng-deep as-split-area > .as-split-area-content {
      overflow: hidden;
      padding: 10px;
    }

    /* Cost Analysis Styles */
    .cost-chart-container, .efficiency-chart-container, .status-container {
      padding: 20px;
      height: 100%;
      display: flex;
      flex-direction: column;
    }

    .chart-header {
      margin-bottom: 16px;
    }

    .chart-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .chart-title i {
      color: var(--mj-brand-primary);
    }

    .cost-bars, .efficiency-items {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .cost-bar-item {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 0;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .cost-bar-item:last-child {
      border-bottom: none;
    }

    .cost-bar-info {
      min-width: 120px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .model-name {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-primary);
    }

    .cost-value {
      font-size: 11px;
      color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .cost-bar-container {
      flex: 1;
      height: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      border-radius: 4px;
      overflow: hidden;
    }

    .cost-bar {
      height: 100%;
      background: var(--mj-brand-primary);
      border-radius: 4px;
      transition: width 0.4s cubic-bezier(0.4, 0, 0.2, 1);
    }

    .token-info {
      font-size: 10px;
      color: var(--mj-text-muted);
      min-width: 80px;
      text-align: right;
    }

    /* Token Efficiency Styles */
    .efficiency-item {
      padding: 12px 0;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .efficiency-item:last-child {
      border-bottom: none;
    }

    .efficiency-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
    }

    .efficiency-ratio {
      font-size: 11px;
      color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .token-breakdown {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .token-bar {
      height: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      border-radius: 4px;
      overflow: hidden;
      display: flex;
    }

    .token-segment {
      height: 100%;
      transition: width 0.4s cubic-bezier(0.4, 0, 0.2, 1);
    }

    .token-segment--input {
      background: var(--mj-brand-primary);
    }

    .token-segment--output {
      background: var(--mj-brand-accent);
    }

    .token-labels {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: var(--mj-text-muted);
    }

    .input-label {
      color: var(--mj-brand-primary);
      font-weight: 500;
    }

    .output-label {
      color: var(--mj-brand-accent);
      font-weight: 500;
    }

    .cost-per-token {
      font-size: 10px;
      color: var(--mj-text-disabled);
      margin-top: 4px;
    }

    /* System Status Styles */
    .status-metrics {
      display: flex;
      flex-direction: column;
      gap: 16px;
      flex: 1;
    }

    .status-metric {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-radius: 6px;
    }

    .status-icon {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .status-icon--success {
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    .status-icon--warning {
      background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
      color: var(--mj-status-warning);
    }

    .status-icon--info {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .status-icon--primary {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .status-info {
      flex: 1;
    }

    .status-label {
      font-size: 12px;
      color: var(--mj-text-muted);
      font-weight: 500;
    }

    .status-value {
      font-size: 18px;
      font-weight: 700;
      color: var(--mj-text-primary);
      margin: 2px 0;
    }

    .status-subtitle {
      font-size: 10px;
      color: var(--mj-text-disabled);
    }

    /* Execution Modal Styles */
    .execution-modal {
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(0, 0, 0, 0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 1000;
      padding: 20px;
    }

    .execution-modal-content {
      background: var(--mj-bg-surface);
      border-radius: 8px;
      max-width: 800px;
      width: 100%;
      max-height: 80vh;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .execution-modal-header {
      padding: 20px;
      border-bottom: 1px solid var(--mj-border-default);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .execution-modal-header h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .modal-header-actions {
      display: flex;
      gap: 12px;
      align-items: center;
    }

    .open-record-btn {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      box-shadow: 0 2px 8px color-mix(in srgb, var(--mj-brand-primary) 25%, transparent);
    }

    .open-record-btn:hover {
      background: var(--mj-brand-primary-hover);
      transform: translateY(-1px);
      box-shadow: 0 4px 12px color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
    }

    .open-record-btn i {
      font-size: 12px;
    }

    .close-btn {
      background: none;
      border: none;
      font-size: 16px;
      color: var(--mj-text-disabled);
      cursor: pointer;
      padding: 4px;
    }

    .close-btn:hover {
      color: var(--mj-text-primary);
    }

    .execution-modal-body {
      padding: 20px;
      overflow-y: auto;
      flex: 1;
    }

    .execution-details {
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    .detail-section h4 {
      margin: 0 0 12px 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      border-bottom: 1px solid var(--mj-border-default);
      padding-bottom: 6px;
    }

    .detail-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 12px;
    }

    .detail-item {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .detail-item label {
      font-size: 11px;
      color: var(--mj-text-muted);
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .detail-item span {
      font-size: 13px;
      color: var(--mj-text-primary);
    }

    .status-badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 10px;
      font-weight: 500;
      text-transform: uppercase;
    }

    .status-badge--completed {
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    .status-badge--running {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .status-badge--failed {
      background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
      color: var(--mj-status-error);
    }

    .error-message {
      background: color-mix(in srgb, var(--mj-status-warning) 10%, var(--mj-bg-surface));
      border: 1px solid var(--mj-status-warning);
      border-radius: 4px;
      padding: 12px;
      font-size: 12px;
      color: var(--mj-status-error);
      font-family: monospace;
    }

    .child-executions {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .child-execution {
      background: var(--mj-bg-surface-card);
      border-radius: 4px;
      padding: 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .child-info {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .child-name {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-primary);
    }

    .child-type {
      font-size: 10px;
      background: var(--mj-border-default);
      padding: 2px 6px;
      border-radius: 3px;
      color: var(--mj-text-muted);
    }

    .child-status {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 3px;
    }

    .child-metrics {
      display: flex;
      gap: 12px;
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .loading-details {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 40px;
      gap: 12px;
    }

    /* Drill-down Tab Styles */
    .drill-down-container {
      height: 100%;
      display: flex;
      flex-direction: column;
    }

    .drill-down-tabs {
      height: 100%;
      display: flex;
      flex-direction: column;
    }

    .tab-header {
      display: flex;
      border-bottom: 1px solid color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      background: var(--mj-bg-surface-card);
      min-height: 44px;
      overflow-x: auto;
    }

    .tab-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 18px;
      background: transparent;
      border: none;
      border-bottom: 2px solid transparent;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-muted);
      white-space: nowrap;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      min-width: 120px;
      justify-content: space-between;
    }

    .tab-item:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 5%, transparent);
      color: var(--mj-brand-primary);
    }

    .tab-item.active {
      background: var(--mj-bg-surface);
      color: var(--mj-brand-primary);
      border-bottom-color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .tab-title {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .tab-close {
      background: none;
      border: none;
      color: var(--mj-text-disabled);
      cursor: pointer;
      padding: 2px;
      border-radius: 2px;
      font-size: 10px;
      width: 16px;
      height: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.2s ease;
    }

    .tab-close:hover {
      background: rgba(0, 0, 0, 0.1);
      color: var(--mj-text-primary);
    }

    .tab-content {
      flex: 1;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .tab-pane {
      height: 100%;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .trends-chart {
      padding: 0;
    }

    .trends-chart app-time-series-chart {
      height: 100%;
      display: block;
      overflow: hidden;
    }

    /* Ensure chart fits within tab pane */
    .tab-pane.trends-chart {
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* Drill-down specific styles */
    .executions-drill-down {
      padding: 20px;
      overflow-y: auto;
    }

    .drill-down-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 20px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .drill-down-header h4 {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .drill-down-meta {
      display: flex;
      gap: 12px;
      align-items: center;
      font-size: 12px;
    }

    .timestamp {
      color: var(--mj-text-muted);
      background: var(--mj-bg-surface-sunken);
      padding: 4px 8px;
      border-radius: 4px;
    }

    .metric-badge {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      padding: 4px 10px;
      border-radius: 6px;
      font-weight: 600;
      box-shadow: 0 2px 4px color-mix(in srgb, var(--mj-brand-primary) 25%, transparent);
    }

    .loading-spinner {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 40px;
      color: var(--mj-text-muted);
      gap: 12px;
    }

    .executions-table {
      display: flex;
      flex-direction: column;
      gap: 0;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
    }

    .table-header {
      display: grid;
      grid-template-columns: 80px 1fr 120px 100px 100px 80px 100px 120px;
      gap: 12px;
      background: var(--mj-bg-surface-card);
      padding: 12px 16px;
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .table-row {
      display: grid;
      grid-template-columns: 80px 1fr 120px 100px 100px 80px 100px 120px;
      gap: 12px;
      padding: 12px 16px;
      border-top: 1px solid var(--mj-bg-surface-sunken);
      cursor: pointer;
      transition: background 0.2s ease;
      align-items: center;
    }

    .table-row:hover {
      background: var(--mj-bg-surface-card);
    }

    .table-cell {
      font-size: 12px;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .type-badge {
      background: color-mix(in srgb, var(--mj-text-muted) 10%, var(--mj-bg-surface));
      color: var(--mj-text-muted);
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }

    .type-badge--prompt {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .type-badge--agent {
      background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      color: var(--mj-status-success);
    }

    /* Model detail styles */
    .model-detail {
      padding: 20px;
      overflow-y: auto;
    }

    .model-details {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }

    .model-info-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 16px;
    }

    .info-item {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 16px;
      background: var(--mj-bg-surface-card);
      border-radius: 6px;
    }

    .info-item label {
      font-size: 11px;
      color: var(--mj-text-muted);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin: 0;
    }

    .info-item span {
      font-size: 14px;
      color: var(--mj-text-primary);
      font-weight: 500;
    }

    .status-indicator {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
    }

    .status-indicator.active {
      color: var(--mj-status-success);
    }

    .status-indicator.active::before {
      content: '';
      width: 6px;
      height: 6px;
      background: var(--mj-status-success);
      border-radius: 50%;
    }

    .model-description {
      padding: 20px;
      background: var(--mj-bg-surface-card);
      border-radius: 8px;
    }

    .model-description h5 {
      margin: 0 0 12px 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .model-description p {
      margin: 0;
      font-size: 13px;
      color: var(--mj-text-muted);
      line-height: 1.5;
    }

    /* Clickable KPI cards */
    .clickable {
      cursor: pointer;
      transition: transform 0.2s ease, box-shadow 0.2s ease;
    }

    .clickable:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    }

    /* Collapsible Panel Styles */
    .analysis-panels {
      padding: 12px;
      height: 100%;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
    }

    /* Analysis panel chrome (wrapper/header/toggle-icon) now owned by <mj-accordion-panel>. */
    .panel-title {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      color: var(--mj-text-primary);
      font-size: 14px;
    }

    .panel-title i {
      color: var(--mj-brand-primary);
      width: 18px;
    }

    .panel-content {
      padding: 18px;
    }

    .live-executions-panel {
      padding: 0;
    }

    .live-executions-panel app-live-execution-widget {
      height: 300px;
      display: block;
    }

    /* Responsive Design */
    @media (max-width: 1200px) {
      .dashboard-splitter {
        min-height: 400px;
      }
      
      .table-header,
      .table-row {
        grid-template-columns: 60px 1fr 100px 80px 80px 60px 80px 100px;
        gap: 8px;
      }
      
      .model-info-grid {
        grid-template-columns: 1fr;
      }
      
      .analysis-panels {
        padding: 8px;
      }
    }

    @media (max-width: 768px) {
      .execution-monitoring {
        padding: 12px;
      }
      
      .monitoring-header {
        flex-direction: column;
        align-items: flex-start;
      }
      
      .monitoring-controls {
        width: 100%;
        justify-content: flex-start;
      }
      
      .dashboard-splitter {
        min-height: 350px;
      }
      
      .kpi-grid {
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      }

      /* Reduce padding on smaller screens */
      :host ::ng-deep as-split-area > .as-split-area-content {
        padding: 5px;
      }

      .tab-header {
        overflow-x: auto;
      }
      
      .tab-item {
        min-width: 100px;
        padding: 6px 12px;
      }
      
      .table-header,
      .table-row {
        grid-template-columns: 1fr;
        gap: 4px;
        text-align: left;
      }
      
      .table-row {
        display: block;
        padding: 16px;
      }
      
      .table-cell {
        display: block;
        margin-bottom: 8px;
      }
      
      .table-cell:before {
        content: attr(data-label) ': ';
        font-weight: 600;
        color: var(--mj-text-muted);
        font-size: 11px;
        text-transform: uppercase;
      }
      
      .executions-drill-down,
      .model-detail {
        padding: 12px;
      }
      
      .panel-content {
        padding: 12px;
      }

      .panel-title {
        font-size: 13px;
      }
    }
  `]
})
export class ExecutionMonitoringComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  protected override destroy$ = new Subject<void>();
  private stateChangeSubject$ = new Subject<ExecutionMonitoringState>();

  // Configuration
  SelectedTimeRange = '24h';

  /** @deprecated Use {@link SelectedTimeRange}. */
  get selectedTimeRange() {
    return this.SelectedTimeRange;
  }
  /** @deprecated Use {@link SelectedTimeRange}. */
  set selectedTimeRange(value) {
    this.SelectedTimeRange = value;
  }
  isLoading = false;

  // Chart configurations
  TimeSeriesConfig = {
    showGrid: true,
    showTooltip: true,
    animationDuration: 500,
    useDualAxis: true
  };

  /** @deprecated Use {@link TimeSeriesConfig}. */
  get timeSeriesConfig() {
    return this.TimeSeriesConfig;
  }
  /** @deprecated Use {@link TimeSeriesConfig}. */
  set timeSeriesConfig(value) {
    this.TimeSeriesConfig = value;
  }

  HeatmapConfig = {
    height: 350,
    showTooltip: true,
    animationDuration: 300
  };

  /** @deprecated Use {@link HeatmapConfig}. */
  get heatmapConfig() {
    return this.HeatmapConfig;
  }
  /** @deprecated Use {@link HeatmapConfig}. */
  set heatmapConfig(value) {
    this.HeatmapConfig = value;
  }

  // Data streams
  Kpis$: Observable<DashboardKPIs>;

  /** @deprecated Use {@link Kpis$}. */
  get kpis$(): Observable<DashboardKPIs> {
    return this.Kpis$;
  }
  /** @deprecated Use {@link Kpis$}. */
  set kpis$(value: Observable<DashboardKPIs>) {
    this.Kpis$ = value;
  }
  Trends$: Observable<TrendData[]>;

  /** @deprecated Use {@link Trends$}. */
  get trends$(): Observable<TrendData[]> {
    return this.Trends$;
  }
  /** @deprecated Use {@link Trends$}. */
  set trends$(value: Observable<TrendData[]>) {
    this.Trends$ = value;
  }
  LiveExecutions$: Observable<LiveExecution[]>;

  /** @deprecated Use {@link LiveExecutions$}. */
  get liveExecutions$(): Observable<LiveExecution[]> {
    return this.LiveExecutions$;
  }
  /** @deprecated Use {@link LiveExecutions$}. */
  set liveExecutions$(value: Observable<LiveExecution[]>) {
    this.LiveExecutions$ = value;
  }
  ChartData$: Observable<ChartData>;

  /** @deprecated Use {@link ChartData$}. */
  get chartData$(): Observable<ChartData> {
    return this.ChartData$;
  }
  /** @deprecated Use {@link ChartData$}. */
  set chartData$(value: Observable<ChartData>) {
    this.ChartData$ = value;
  }

  // Derived data streams
  KpiCards$: Observable<KPICardData[]>;

  /** @deprecated Use {@link KpiCards$}. */
  get kpiCards$(): Observable<KPICardData[]> {
    return this.KpiCards$;
  }
  /** @deprecated Use {@link KpiCards$}. */
  set kpiCards$(value: Observable<KPICardData[]>) {
    this.KpiCards$ = value;
  }
  PerformanceMatrix$: Observable<HeatmapData[]>;

  /** @deprecated Use {@link PerformanceMatrix$}. */
  get performanceMatrix$(): Observable<HeatmapData[]> {
    return this.PerformanceMatrix$;
  }
  /** @deprecated Use {@link PerformanceMatrix$}. */
  set performanceMatrix$(value: Observable<HeatmapData[]>) {
    this.PerformanceMatrix$ = value;
  }
  CostData$: Observable<{ model: string; cost: number | null; tokens: number }[]>;

  /** @deprecated Use {@link CostData$}. */
  get costData$(): Observable<{ model: string; cost: number | null; tokens: number }[]> {
    return this.CostData$;
  }
  /** @deprecated Use {@link CostData$}. */
  set costData$(value: Observable<{ model: string; cost: number | null; tokens: number }[]>) {
    this.CostData$ = value;
  }
  TokenEfficiency$: Observable<{ inputTokens: number; outputTokens: number; cost: number | null; model: string }[]>;

  /** @deprecated Use {@link TokenEfficiency$}. */
  get tokenEfficiency$(): Observable<{ inputTokens: number; outputTokens: number; cost: number | null; model: string }[]> {
    return this.TokenEfficiency$;
  }
  /** @deprecated Use {@link TokenEfficiency$}. */
  set tokenEfficiency$(value: Observable<{ inputTokens: number; outputTokens: number; cost: number | null; model: string }[]>) {
    this.TokenEfficiency$ = value;
  }

  // Modal state
  SelectedExecution: LiveExecution | null = null;

  /** @deprecated Use {@link SelectedExecution}. */
  get selectedExecution(): LiveExecution | null {
    return this.SelectedExecution;
  }
  /** @deprecated Use {@link SelectedExecution}. */
  set selectedExecution(value: LiveExecution | null) {
    this.SelectedExecution = value;
  }
  ExecutionDetails: ExecutionDetails | null = null;

  /** @deprecated Use {@link ExecutionDetails}. */
  get executionDetails(): ExecutionDetails | null {
    return this.ExecutionDetails;
  }
  /** @deprecated Use {@link ExecutionDetails}. */
  set executionDetails(value: ExecutionDetails | null) {
    this.ExecutionDetails = value;
  }
  LoadingExecutionDetails = false;

  /** @deprecated Use {@link LoadingExecutionDetails}. */
  get loadingExecutionDetails() {
    return this.LoadingExecutionDetails;
  }
  /** @deprecated Use {@link LoadingExecutionDetails}. */
  set loadingExecutionDetails(value) {
    this.LoadingExecutionDetails = value;
  }

  // Drill-down tab state
  DrillDownTabs: DrillDownTab[] = [];

  /** @deprecated Use {@link DrillDownTabs}. */
  get drillDownTabs(): DrillDownTab[] {
    return this.DrillDownTabs;
  }
  /** @deprecated Use {@link DrillDownTabs}. */
  set drillDownTabs(value: DrillDownTab[]) {
    this.DrillDownTabs = value;
  }
  ActiveTabId: string = 'main-chart';

  /** @deprecated Use {@link ActiveTabId}. */
  get activeTabId(): string {
    return this.ActiveTabId;
  }
  /** @deprecated Use {@link ActiveTabId}. */
  set activeTabId(value: string) {
    this.ActiveTabId = value;
  }
  LoadingDrillDown = false;

  /** @deprecated Use {@link LoadingDrillDown}. */
  get loadingDrillDown() {
    return this.LoadingDrillDown;
  }
  /** @deprecated Use {@link LoadingDrillDown}. */
  set loadingDrillDown(value) {
    this.LoadingDrillDown = value;
  }

  // Panel state for collapsible sections
  PanelStates = {
    cost: true,
    efficiency: true,  // Expanded by default
    executions: false
  };

  /** @deprecated Use {@link PanelStates}. */
  get panelStates() {
    return this.PanelStates;
  }
  /** @deprecated Use {@link PanelStates}. */
  set panelStates(value) {
    this.PanelStates = value;
  }

  get ActiveTab(): DrillDownTab | undefined {
    return this.DrillDownTabs.find(tab => tab.id === this.ActiveTabId);
  }

  /** @deprecated Use {@link ActiveTab}. */
  get activeTab(): DrillDownTab | undefined {
    return this.ActiveTab;
  }

  constructor(
    private instrumentationService: AIInstrumentationService,
    private cdr: ChangeDetectorRef
  ) {
    super();
    // Initialize data streams
    this.Kpis$ = this.instrumentationService.kpis$;
    this.Trends$ = this.instrumentationService.trends$;
    this.LiveExecutions$ = this.instrumentationService.liveExecutions$;
    this.ChartData$ = this.instrumentationService.chartData$;

    // Subscribe to loading state from service
    this.instrumentationService.isLoading$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(loading => {
      this.isLoading = loading;
      this.cdr.markForCheck();
    });

    // Derived streams
    this.KpiCards$ = this.Kpis$.pipe(
      map(kpis => this.createKPICards(kpis))
    );

    this.PerformanceMatrix$ = this.ChartData$.pipe(
      map(data => data.performanceMatrix.map(item => ({
        agent: item.agent,
        model: item.model,
        avgTime: item.avgTime,
        successRate: item.successRate
      })))
    );

    this.CostData$ = this.ChartData$.pipe(
      map(data => data.costByModel)
    );

    this.TokenEfficiency$ = this.ChartData$.pipe(
      map(data => data.tokenEfficiency)
    );
  }

  ngOnInit() {
    super.ngOnInit();
    this.instrumentationService.Provider = this.ProviderToUse;
    // Load initial state if provided from resource configuration
    if (this.Data?.Configuration) {
      this.LoadUserState(this.Data.Configuration);
    } else {
      // Default initialization
      this.setTimeRange(this.SelectedTimeRange);
      
      // Initialize with main chart tab
      this.DrillDownTabs = [
        {
          id: 'main-chart',
          title: 'Execution Trends',
          type: 'chart',
          closeable: false
        }
      ];
    
      // Trigger initial data load
      this.instrumentationService.refresh();
    }
    
    // Set up debounced state change - could be used for persistence in the future
    this.stateChangeSubject$.pipe(
      debounceTime(2000), // 2 second debounce
      takeUntil(this.destroy$)
    ).subscribe(_state => {
      // State change handling placeholder
    });

    // Notify that the resource has finished loading
    this.NotifyLoadComplete();
  }

  ngOnDestroy() {
    super.ngOnDestroy();
    this.destroy$.next();
    this.destroy$.complete();
    this.stateChangeSubject$.complete();
  }

  private getCurrentState(): ExecutionMonitoringState {
    return {
      selectedTimeRange: this.SelectedTimeRange,
      refreshInterval: 0, // Always manual refresh now
      panelStates: { ...this.PanelStates },
      drillDownTabs: this.DrillDownTabs.map(tab => ({
        id: tab.id,
        title: tab.title,
        type: tab.type,
        timestamp: tab.timestamp?.toISOString(),
        metric: tab.metric
      })),
      activeTabId: this.ActiveTabId
    };
  }

  private emitStateChange(): void {
    const currentState = this.getCurrentState();
    this.stateChangeSubject$.next(currentState);
  }

  public LoadUserState(state: Partial<ExecutionMonitoringState>): void {
    
    if (state.selectedTimeRange) {
      this.SelectedTimeRange = state.selectedTimeRange;
      this.setTimeRange(state.selectedTimeRange);
    }
    
    // No longer need to handle refreshInterval since we removed auto-refresh
    
    if (state.panelStates) {
      // Only override if state has explicit panel states, otherwise keep defaults
      this.PanelStates = { ...this.PanelStates, ...state.panelStates };
    }
    
    if (state.drillDownTabs && state.drillDownTabs.length > 0) {
      this.DrillDownTabs = state.drillDownTabs.map(tab => ({
        ...tab,
        type: tab.type as 'chart' | 'executions' | 'model-detail',
        timestamp: tab.timestamp ? new Date(tab.timestamp) : undefined,
        closeable: tab.id !== 'main-chart'
      }));
    } else {
      // Initialize with default tab if not provided
      this.DrillDownTabs = [
        {
          id: 'main-chart',
          title: 'Execution Trends',
          type: 'chart',
          closeable: false
        }
      ];
    }
    
    if (state.activeTabId) {
      this.ActiveTabId = state.activeTabId;
    }
  }

  /** @deprecated Use {@link LoadUserState}. */
  public loadUserState(state: Partial<ExecutionMonitoringState>): void {
    return this.LoadUserState(state);
  }

  private createKPICards(kpis: DashboardKPIs): KPICardData[] {
    const covPriced = kpis.Coverage?.PricedRuns ?? 0;
    const covUnpriced = kpis.Coverage?.UnpricedRuns ?? 0;
    const covTotal = covPriced + covUnpriced;
    const coveragePct = Math.round(ComputeCoveragePercent(kpis.Coverage));

    return [
      {
        title: 'Total Executions',
        value: kpis.totalExecutions,
        icon: 'fa-chart-bar',
        color: 'primary',
        subtitle: `${kpis.activeExecutions} active`
      },
      {
        title: 'Total Cost',
        value: kpis.totalCost !== null
          ? `${kpis.costCurrency === 'USD' ? '$' : kpis.costCurrency + ' '}${kpis.totalCost.toFixed(4)}`
          : '\u2014',
        icon: 'fa-dollar-sign',
        color: 'warning',
        // Mixed currencies: the total is in one of them; the others are left out rather than added at 1:1.
        subtitle: `covers ${coveragePct}% of runs` + (kpis.IsMixedCurrency ? ` \u00b7 ${kpis.costCurrency} only` : '')
      },
      {
        title: 'Coverage',
        value: `${coveragePct}%`,
        icon: 'fa-shield-halved',
        color: coveragePct >= 90 ? 'success' : coveragePct >= 70 ? 'warning' : 'danger',
        subtitle: `${covPriced} of ${covTotal} runs priced`
      },
      {
        title: 'Success Rate',
        value: `${(kpis.successRate * 100).toFixed(1)}%`,
        icon: 'fa-check-circle',
        color: 'success',
        subtitle: `${(kpis.errorRate * 100).toFixed(1)}% errors`
      },
      {
        title: 'Avg Response Time',
        value: `${(kpis.avgExecutionTime / 1000).toFixed(2)}s`,
        icon: 'fa-clock',
        color: 'info',
        subtitle: 'All models average'
      },
      {
        title: 'Token Usage',
        value: this.FormatTokens(kpis.totalTokens),
        icon: 'fa-coins',
        color: 'primary',
        subtitle: kpis.costPerToken !== null ? `$${kpis.costPerToken.toFixed(6)}/token` : '\u2014'
      },
      {
        title: 'Top Model',
        value: kpis.topModel,
        icon: 'fa-microchip',
        color: 'info',
        subtitle: 'Most used'
      }
    ];
  }

  OnTimeRangeChange(): void {
    // Simply change time range - loading state is managed by the service
    this.setTimeRange(this.SelectedTimeRange);
    this.emitStateChange();
  }

  /** @deprecated Use {@link OnTimeRangeChange}. */
  onTimeRangeChange(): void {
    return this.OnTimeRangeChange();
  }

  /** Width of each trend bucket, the same rule the service buckets by. */
  public TrendBucketMs: number | null = null;

  private setTimeRange(range: string): void {
    const { start, end } = this.getTimeRangeFromSelection(range);
    this.TrendBucketMs = GetBucketSizeMs(start, end);
    this.instrumentationService.setDateRange(start, end);
  }
  
  private getTimeRangeFromSelection(range?: string): { start: Date; end: Date } {
    const now = new Date();
    const selectedRange = range || this.SelectedTimeRange;
    let start: Date;

    switch (selectedRange) {
      case '1h':
        start = new Date(now.getTime() - 60 * 60 * 1000);
        break;
      case '6h':
        start = new Date(now.getTime() - 6 * 60 * 60 * 1000);
        break;
      case '24h':
        start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        break;
      case '7d':
        start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case '30d':
        start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      default:
        start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    }

    return { start, end: now };
  }

  RefreshData(): void {
    // Simply trigger refresh - loading state is managed by the service
    this.instrumentationService.refresh();
  }

  /** @deprecated Use {@link RefreshData}. */
  refreshData(): void {
    return this.RefreshData();
  }

  OnExecutionClick(execution: LiveExecution): void {
    this.SelectedExecution = execution;
    this.loadExecutionDetails(execution);
  }

  /** @deprecated Use {@link OnExecutionClick}. */
  onExecutionClick(execution: LiveExecution): void {
    return this.OnExecutionClick(execution);
  }

  OnDataPointClick(event: DataPointClickEvent): void {
    const timestamp = event.data.timestamp;
    const metric = event.metric;
    
    // Create new drill-down tab
    const tabId = `drill-down-${timestamp.getTime()}-${metric}`;
    const tabTitle = `${this.GetMetricDisplayLabel(metric)} - ${this.FormatTimestamp(timestamp)}`;
    
    const newTab: DrillDownTab = {
      id: tabId,
      title: tabTitle,
      type: 'executions',
      timestamp: timestamp,
      metric: metric,
      closeable: true
    };
    
    // Add tab if it doesn't exist
    if (!this.DrillDownTabs.find(tab => tab.id === tabId)) {
      this.DrillDownTabs.push(newTab);
      this.emitStateChange(); // Emit state when new tab is added
      this.cdr.markForCheck();
    }
    
    // Switch to the new tab
    this.SelectTab(tabId);
    
    // Load drill-down data
    this.loadDrillDownData(newTab);
  }

  /** @deprecated Use {@link OnDataPointClick}. */
  onDataPointClick(event: DataPointClickEvent): void {
    return this.OnDataPointClick(event);
  }

  OnChartTimeRangeChange(range: string): void {
    this.SelectedTimeRange = range;
    this.setTimeRange(range);
  }

  /** @deprecated Use {@link OnChartTimeRangeChange}. */
  onChartTimeRangeChange(range: string): void {
    return this.OnChartTimeRangeChange(range);
  }

  private getMetricValue(data: TrendData, metric: string): number | null {
    switch (metric) {
      case 'executions': return data.executions;
      case 'cost': return data.cost;
      case 'tokens': return data.tokens;
      case 'avgTime': return data.avgTime;
      case 'errors': return data.errors;
      default: return null;
    }
  }

  private formatMetricValue(metric: string, value: number | null): string {
    if (value === null || value === undefined) {
      return '\u2014';
    }
    switch (metric) {
      case 'executions': return value.toLocaleString();
      case 'cost': return `$${value.toFixed(4)}`;
      case 'tokens': return value.toLocaleString();
      case 'avgTime': return `${(value / 1000).toFixed(1)}s`;
      case 'errors': return value.toString();
      default: return String(value);
    }
  }

  private async loadExecutionDetails(execution: LiveExecution): Promise<void> {
    this.LoadingExecutionDetails = true;
    this.ExecutionDetails = null;

    try {
      const details = await this.instrumentationService.getExecutionDetails(
        execution.id,
        execution.type
      );
      this.ExecutionDetails = details;
    } catch (error) {
      console.error('Error loading execution details:', error);
    } finally {
      this.LoadingExecutionDetails = false;
    }
  }

  CloseExecutionModal(): void {
    this.SelectedExecution = null;
    this.ExecutionDetails = null;
    this.LoadingExecutionDetails = false;
  }

  /** @deprecated Use {@link CloseExecutionModal}. */
  closeExecutionModal(): void {
    return this.CloseExecutionModal();
  }

  OpenFullRecord(): void {
    if (this.SelectedExecution) {
      // Determine the entity name based on the execution type
      const entityName = this.SelectedExecution.type === 'prompt'
        ? 'MJ: AI Prompt Runs'
        : 'MJ: AI Agent Runs';

      // Open the record using NavigationService
      const compositeKey = CompositeKey.FromID(this.SelectedExecution.id);
      this.navigationService.OpenEntityRecord(entityName, compositeKey);

      // Close the modal
      this.CloseExecutionModal();
    }
  }

  /** @deprecated Use {@link OpenFullRecord}. */
  openFullRecord(): void {
    return this.OpenFullRecord();
  }

  // Utility methods for templates
  TrackByKpiTitle(index: number, kpi: KPICardData): string {
    return kpi.title;
  }

  /** @deprecated Use {@link TrackByKpiTitle}. */
  trackByKpiTitle(index: number, kpi: KPICardData): string {
    return this.TrackByKpiTitle(index, kpi);
  }

  TrackByCostModel(index: number, item: { model: string; cost: number; tokens: number }): string {
    return item.model;
  }

  /** @deprecated Use {@link TrackByCostModel}. */
  trackByCostModel(index: number, item: { model: string; cost: number; tokens: number }): string {
    return this.TrackByCostModel(index, item);
  }

  TrackByEfficiencyModel(index: number, item: { model: string; inputTokens: number; outputTokens: number; cost: number | null }): string {
    return item.model;
  }

  /** @deprecated Use {@link TrackByEfficiencyModel}. */
  trackByEfficiencyModel(index: number, item: { model: string; inputTokens: number; outputTokens: number; cost: number | null }): string {
    return this.TrackByEfficiencyModel(index, item);
  }

  FormatTokens(tokens: number): string {
    if (tokens >= 1000000) {
      return `${(tokens / 1000000).toFixed(1)}M`;
    } else if (tokens >= 1000) {
      return `${(tokens / 1000).toFixed(1)}K`;
    }
    return tokens.toString();
  }

  /** @deprecated Use {@link FormatTokens}. */
  formatTokens(tokens: number): string {
    return this.FormatTokens(tokens);
  }

  formatCurrency(amount: number | null | undefined, decimals: number = 4): string {
    if (amount === null || amount === undefined) {
      return '\u2014';
    }
    return `$${amount.toFixed(decimals)}`;
  }

  FormatCostPerToken(cost: number | null | undefined, tokens: number): string {
    if (cost === null || cost === undefined || tokens <= 0) {
      return '\u2014';
    }
    const costPer1K = (cost / tokens) * 1000;
    return `$${costPer1K.toFixed(4)}/1K tokens`;
  }

  /** @deprecated Use {@link FormatCostPerToken}. */
  formatCostPerToken(cost: number | null | undefined, tokens: number): string {
    return this.FormatCostPerToken(cost, tokens);
  }

  GetCostBarWidth(cost: number | null | undefined, maxCost: number): number {
    if (cost === null || cost === undefined || maxCost <= 0) {
      return 0;
    }
    return (cost / maxCost) * 100;
  }

  /** @deprecated Use {@link GetCostBarWidth}. */
  getCostBarWidth(cost: number | null | undefined, maxCost: number): number {
    return this.GetCostBarWidth(cost, maxCost);
  }

  GetMaxCost(costData: { cost: number | null }[]): number {
    const priced = costData.map(item => item.cost).filter((c): c is number => c !== null && c !== undefined);
    return priced.length > 0 ? Math.max(...priced) : 0;
  }

  /** @deprecated Use {@link GetMaxCost}. */
  getMaxCost(costData: { cost: number | null }[]): number {
    return this.GetMaxCost(costData);
  }

  GetTokenRatio(input: number, output: number): string {
    const total = input + output;
    if (total === 0) return '0:0';
    const ratio = output / input;
    return `1:${ratio.toFixed(1)}`;
  }

  /** @deprecated Use {@link GetTokenRatio}. */
  getTokenRatio(input: number, output: number): string {
    return this.GetTokenRatio(input, output);
  }

  GetTokenPercentage(tokens: number, total: number): number {
    return total > 0 ? (tokens / total) * 100 : 0;
  }

  /** @deprecated Use {@link GetTokenPercentage}. */
  getTokenPercentage(tokens: number, total: number): number {
    return this.GetTokenPercentage(tokens, total);
  }

  GetCostPerToken(cost: number, tokens: number): string {
    const costPer1K = tokens > 0 ? (cost / tokens) * 1000 : 0;
    return costPer1K.toFixed(4);
  }

  /** @deprecated Use {@link GetCostPerToken}. */
  getCostPerToken(cost: number, tokens: number): string {
    return this.GetCostPerToken(cost, tokens);
  }

  // Tab management methods
  SelectTab(tabId: string): void {
    this.ActiveTabId = tabId;
    // Trigger chart resize after tab switch to fix chart rendering
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 100);
    this.emitStateChange();
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link SelectTab}. */
  selectTab(tabId: string): void {
    return this.SelectTab(tabId);
  }

  CloseTab(event: MouseEvent, tabId: string): void {
    event.stopPropagation();
    
    const tabIndex = this.DrillDownTabs.findIndex(tab => tab.id === tabId);
    if (tabIndex === -1) return;
    
    // Remove the tab
    this.DrillDownTabs.splice(tabIndex, 1);
    
    // If we closed the active tab, switch to another tab
    if (this.ActiveTabId === tabId) {
      if (this.DrillDownTabs.length > 0) {
        // Switch to the previous tab or first tab
        const newActiveIndex = Math.max(0, tabIndex - 1);
        this.ActiveTabId = this.DrillDownTabs[newActiveIndex].id;
        // Trigger resize after tab switch
        setTimeout(() => {
          window.dispatchEvent(new Event('resize'));
        }, 100);
      } else {
        // No tabs left, this shouldn't happen as main chart is not closeable
        this.ActiveTabId = 'main-chart';
      }
    }
    
    this.emitStateChange();
  }

  /** @deprecated Use {@link CloseTab}. */
  closeTab(event: MouseEvent, tabId: string): void {
    return this.CloseTab(event, tabId);
  }

  // KPI click handling
  OnKpiClick(kpi: KPICardData): void {
    if (kpi.title === 'Top Model' && kpi.value !== 'N/A') {
      this.openModelDrillDown(String(kpi.value));
    }
    // Add other KPI drill-downs as needed
  }

  /** @deprecated Use {@link OnKpiClick}. */
  onKpiClick(kpi: KPICardData): void {
    return this.OnKpiClick(kpi);
  }

  IsKpiClickable(kpi: KPICardData): boolean {
    return kpi.title === 'Top Model' && kpi.value !== 'N/A';
  }

  /** @deprecated Use {@link IsKpiClickable}. */
  isKpiClickable(kpi: KPICardData): boolean {
    return this.IsKpiClickable(kpi);
  }

  private async openModelDrillDown(modelName: string): Promise<void> {
    const tabId = `model-detail-${modelName.replace(/[^a-zA-Z0-9]/g, '-')}`;
    const tabTitle = `Model: ${modelName}`;
    
    // Check if tab already exists
    if (this.DrillDownTabs.find(tab => tab.id === tabId)) {
      this.SelectTab(tabId);
      return;
    }
    
    // Create new model detail tab
    const newTab: DrillDownTab = {
      id: tabId,
      title: tabTitle,
      type: 'model-detail',
      closeable: true
    };
    
    this.DrillDownTabs.push(newTab);
    this.SelectTab(tabId);
    
    // Load model details
    this.loadModelDetails(newTab, modelName);
  }

  private async loadDrillDownData(tab: DrillDownTab): Promise<void> {
    if (!tab.timestamp) return;
    
    this.LoadingDrillDown = true;
    
    try {
      // Determine bucket size based on selected time range
      const { start, end } = this.getTimeRangeFromSelection();
      const duration = end.getTime() - start.getTime();
      const hours = duration / (1000 * 60 * 60);
      
      let windowSizeMs: number;
      let alignToDay = false;
      
      if (hours <= 24) {
        // For up to 24 hours, use 1 hour window (30 min before and after)
        windowSizeMs = 30 * 60 * 1000;
      } else if (hours <= 24 * 7) {
        // For up to 7 days, use full day window
        // Since data is aggregated into 4-hour buckets, we need to capture the full day
        windowSizeMs = 12 * 60 * 60 * 1000; // 12 hours before/after = 24 hour window
        alignToDay = true;
      } else {
        // For more than 7 days, use full day window
        windowSizeMs = 12 * 60 * 60 * 1000; // 12 hours before/after = 24 hour window
        alignToDay = true;
      }
      
      // Create time window around the clicked point
      let startTime = new Date(tab.timestamp.getTime() - windowSizeMs);
      let endTime = new Date(tab.timestamp.getTime() + windowSizeMs);
      
      // For day-aligned queries, expand to full day boundaries
      if (alignToDay) {
        // Set start to beginning of the day
        startTime = new Date(tab.timestamp);
        startTime.setHours(0, 0, 0, 0);
        
        // Set end to end of the day
        endTime = new Date(tab.timestamp);
        endTime.setHours(23, 59, 59, 999);
      }
      
      // Load executions for this time period in a single batched RunViews call with lightweight scalar projections
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [promptResults, agentResults] = await rv.RunViews([
        {
          EntityName: 'MJ: AI Prompt Runs',
          ExtraFilter: `RunAt >= '${startTime.toISOString()}' AND RunAt <= '${endTime.toISOString()}'`,
          OrderBy: 'RunAt DESC',
          MaxRows: 500,
          Fields: ['ID', 'Prompt', 'Model', 'Success', 'RunAt', 'CompletedAt', 'Cost', 'TokensUsed', 'ErrorMessage'],
          ResultType: 'simple'
        },
        {
          EntityName: 'MJ: AI Agent Runs',
          ExtraFilter: `StartedAt >= '${startTime.toISOString()}' AND StartedAt <= '${endTime.toISOString()}'`,
          OrderBy: 'StartedAt DESC',
          MaxRows: 500,
          Fields: ['ID', 'Agent', 'Status', 'StartedAt', 'CompletedAt', 'TotalCost', 'TotalTokensUsed', 'ErrorMessage'],
          ResultType: 'simple'
        }
      ]);
      
      // Convert to ExecutionRecord format
      const executions: ExecutionRecord[] = [];
      
      // Add prompt executions
      for (const run of promptResults.Results as MJAIPromptRunEntityExtended[]) {
        const duration = run.CompletedAt ? 
          new Date(run.CompletedAt).getTime() - new Date(run.RunAt).getTime() : 
          Date.now() - new Date(run.RunAt).getTime();
          
        executions.push({
          id: run.ID,
          type: 'prompt',
          name: run.Prompt || 'Unnamed Prompt',
          model: run.Model || undefined,
          status: run.Success ? 'completed' : (run.Success === false ? 'failed' : 'running'),
          startTime: new Date(run.RunAt),
          endTime: run.CompletedAt ? new Date(run.CompletedAt) : undefined,
          duration: duration,
          cost: run.Cost || 0,
          tokens: run.TokensUsed || 0,
          errorMessage: run.ErrorMessage || undefined
        });
      }
      
      // Add agent executions
      for (const run of agentResults.Results as MJAIAgentRunEntityExtended[]) {
        const duration = run.CompletedAt ? 
          new Date(run.CompletedAt).getTime() - new Date(run.StartedAt).getTime() : 
          Date.now() - new Date(run.StartedAt).getTime();
          
        executions.push({
          id: run.ID,
          type: 'agent',
          name: run.Agent || 'Unnamed Agent',
          status: run.Status.toLowerCase(),
          startTime: new Date(run.StartedAt),
          endTime: run.CompletedAt ? new Date(run.CompletedAt) : undefined,
          duration: duration,
          cost: run.TotalCost || 0,
          tokens: run.TotalTokensUsed || 0,
          errorMessage: run.ErrorMessage || undefined
        });
      }
      
      // Sort by start time (most recent first)
      executions.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
      
      // Update tab data
      tab.data = executions;
      this.cdr.markForCheck();
      
    } catch (error) {
      console.error('Error loading drill-down data:', error);
      tab.data = [];
      this.cdr.markForCheck();
    } finally {
      this.LoadingDrillDown = false;
      this.cdr.markForCheck();
    }
  }

  private async loadModelDetails(tab: DrillDownTab, modelName: string): Promise<void> {
    this.LoadingDrillDown = true;
    
    try {
      // Consult AIEngineBase in-memory cache first before issuing a network RunView
      await AIEngineBase.Instance.Config(false);
      let model: MJAIModelEntityExtended | undefined = AIEngineBase.Instance.Models.find(m => m.Name === modelName);
      if (!model) {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<MJAIModelEntityExtended>({
          EntityName: 'MJ: AI Models',
          ExtraFilter: `Name = '${modelName.replace(/'/g, "''")}'`,
          Fields: ['ID', 'Name', 'Vendor', 'APIName', 'IsActive', 'Description'],
          ResultType: 'simple'
        });
        model = result.Results[0];
      }
      if (model) {
        tab.data = {
          name: model.Name,
          vendor: model.Vendor,
          apiName: model.APIName,
          inputTokenCost: 0, // Not available in current model
          outputTokenCost: 0, // Not available in current model  
          isActive: model.IsActive,
          description: model.Description
        };
      } else {
        tab.data = null;
      }
      
    } catch (error) {
      console.error('Error loading model details:', error);
      tab.data = null;
    } finally {
      this.LoadingDrillDown = false;
    }
  }

  // Helper methods for drill-down

  FormatTimestamp(timestamp: Date): string {
    return timestamp.toLocaleString();
  }

  /** @deprecated Use {@link FormatTimestamp}. */
  formatTimestamp(timestamp: Date): string {
    return this.FormatTimestamp(timestamp);
  }

  FormatTime(time: Date): string {
    return time.toLocaleTimeString();
  }

  /** @deprecated Use {@link FormatTime}. */
  formatTime(time: Date): string {
    return this.FormatTime(time);
  }

  GetMetricDisplayLabel(metric: string): string {
    const labels: { [key: string]: string } = {
      executions: 'Executions',
      cost: 'Cost',
      tokens: 'Tokens',
      avgTime: 'Avg Time',
      errors: 'Errors'
    };
    return labels[metric] || metric;
  }

  /** @deprecated Use {@link GetMetricDisplayLabel}. */
  getMetricDisplayLabel(metric: string): string {
    return this.GetMetricDisplayLabel(metric);
  }

  GetFormattedTimestamp(tab: DrillDownTab | undefined): string {
    return tab?.timestamp ? this.FormatTimestamp(tab.timestamp) : '';
  }

  /** @deprecated Use {@link GetFormattedTimestamp}. */
  getFormattedTimestamp(tab: DrillDownTab | undefined): string {
    return this.GetFormattedTimestamp(tab);
  }

  GetFormattedMetricLabel(tab: DrillDownTab | undefined): string {
    return tab?.metric ? this.GetMetricDisplayLabel(tab.metric) : '';
  }

  /** @deprecated Use {@link GetFormattedMetricLabel}. */
  getFormattedMetricLabel(tab: DrillDownTab | undefined): string {
    return this.GetFormattedMetricLabel(tab);
  }

  // Panel management methods
  OnPanelExpandedChange(panelName: 'cost' | 'efficiency' | 'executions', expanded: boolean): void {
    this.PanelStates[panelName] = expanded;
    this.emitStateChange();
  }

  /** @deprecated Use {@link OnPanelExpandedChange}. */
  onPanelExpandedChange(panelName: 'cost' | 'efficiency' | 'executions', expanded: boolean): void {
    return this.OnPanelExpandedChange(panelName, expanded);
  }

  ViewExecutionDetail(execution: ExecutionRecord): void {
    // Convert ExecutionRecord to LiveExecution format for the modal
    const liveExecution: LiveExecution = {
      id: execution.id,
      type: execution.type,
      name: execution.name,
      status: execution.status as 'running' | 'completed' | 'failed',
      startTime: execution.startTime,
      duration: execution.duration,
      cost: execution.cost,
      tokens: execution.tokens
    };
    
    this.OnExecutionClick(liveExecution);
  }

  /** @deprecated Use {@link ViewExecutionDetail}. */
  viewExecutionDetail(execution: ExecutionRecord): void {
    return this.ViewExecutionDetail(execution);
  }

  formatDuration(milliseconds: number): string {
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  GetDuration(details: ExecutionDetails): number {
    const start = details.startTime.getTime();
    const end = details.endTime ? details.endTime.getTime() : Date.now();
    return end - start;
  }

  /** @deprecated Use {@link GetDuration}. */
  getDuration(details: ExecutionDetails): number {
    return this.GetDuration(details);
  }

  OnSplitterLayoutChange(event: any): void {
    // Trigger window resize event to force charts to recalculate dimensions
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 100);

    // Emit state change when splitter changes
    this.emitStateChange();
  }

  /** @deprecated Use {@link OnSplitterLayoutChange}. */
  onSplitterLayoutChange(event: any): void {
    return this.OnSplitterLayoutChange(event);
  }

  // === BaseResourceComponent Required Methods ===

  /**
   * Get the display name for this resource
   */
  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Monitor';
  }

  /**
   * Get the icon class for this resource
   */
  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-chart-line';
  }
}

/** Tree-shaking prevention for AIExecutionMonitoringResource */
export function LoadExecutionMonitoringResource(): void {
  // intentionally empty
}