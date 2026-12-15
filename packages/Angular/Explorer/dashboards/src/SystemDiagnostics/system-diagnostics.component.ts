import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, ElementRef, ViewChild, AfterViewInit, NgZone } from '@angular/core';
import { Subject, interval } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { CompositeKey, TelemetryManager, TelemetryEvent, TelemetryPattern, TelemetryInsight, TelemetryCategory, TelemetryParamsUnion, isSingleRunViewParams, isSingleRunQueryParams, isBatchRunViewParams } from '@memberjunction/core';
import { ResourceData, MJUserSettingEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { BaseEngineRegistry, EngineMemoryStats, LocalCacheManager, CacheEntryInfo, CacheStats, CacheEntryType, Metadata } from '@memberjunction/core';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { TabConfig } from '@memberjunction/ng-ui-components';
import { ValidateEnumParam, ValidateNonNegativeNumberParam } from '../shared/agent-tool-validation';
import {
    BuildSystemDiagnosticsAgentContext,
    VALID_DIAGNOSTICS_SECTIONS,
    VALID_PERF_TABS,
    VALID_TELEMETRY_CATEGORIES,
} from './system-diagnostics-agent-context';
import * as d3 from 'd3';

/**
 * Interface representing a single engine's diagnostic info for display
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EngineDiagnosticInfo {
    className: string;
    isLoaded: boolean;
    registeredAt: Date;
    lastLoadedAt: Date | null;
    estimatedMemoryBytes: number;
    itemCount: number;
    memoryDisplay: string;
}

/**
 * Interface for engine config items for drill-down detail
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EngineConfigItemDisplay {
    propertyName: string;
    type: 'entity' | 'dataset';
    entityName?: string;
    datasetName?: string;
    filter?: string;
    orderBy?: string;
    itemCount: number;
    estimatedMemoryBytes: number;
    memoryDisplay: string;
    sampleData: unknown[];
    expanded: boolean;
    /** Whether this property loaded successfully during engine startup */
    loadedSuccessfully: boolean;
    /** Error message if the property failed to load */
    errorMessage?: string;
    // Paging support
    displayedData: unknown[];
    allDataLoaded: boolean;
    isLoadingMore: boolean;
    currentPage: number;
    pageSize: number;
}

/**
 * Engine detail panel state
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EngineDetailPanelState {
    isOpen: boolean;
    engine: EngineDiagnosticInfo | null;
    configItems: EngineConfigItemDisplay[];
    isRefreshing: boolean;
}

/**
 * Interface for redundant entity loading info
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RedundantLoadInfo {
    entityName: string;
    engines: string[];
}

/**
 * Display-friendly telemetry pattern info
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryPatternDisplay {
    fingerprint: string;
    category: TelemetryCategory;
    operation: string;
    entityName: string | null;
    filter: string | null;
    orderBy: string | null;
    count: number;
    avgElapsedMs: number;
    totalElapsedMs: number;
    minElapsedMs: number;
    maxElapsedMs: number;
    lastSeen: Date;
    sampleParams: TelemetryParamsUnion;
}

/**
 * Display-friendly telemetry event for timeline
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryEventDisplay {
    id: string;
    category: TelemetryCategory;
    operation: string;
    entityName: string | null;
    filter: string | null;
    startTime: number;
    endTime: number | undefined;
    elapsedMs: number | undefined;
    timestamp: Date;
    params: TelemetryParamsUnion;
}

/**
 * Extended insight with expansion state
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryInsightDisplay extends TelemetryInsight {
    expanded: boolean;
    relatedEvents: TelemetryEventDisplay[];
}

/**
 * Sort configuration for patterns table
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PatternSortConfig {
    column: 'category' | 'operation' | 'entity' | 'count' | 'avgMs' | 'totalMs';
    direction: 'asc' | 'desc';
}

/**
 * Event detail panel state
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EventDetailPanelState {
    isOpen: boolean;
    event: TelemetryEventDisplay | null;
    relatedPattern: TelemetryPatternDisplay | null;
}

/**
 * Summary stats for telemetry
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetrySummary {
    totalEvents: number;
    totalPatterns: number;
    totalInsights: number;
    activeEvents: number;
    byCategory: Record<TelemetryCategory, { events: number; avgMs: number }>;
}

/**
 * Settings key for persisting user preferences
 */
const SYSTEM_DIAGNOSTICS_SETTINGS_KEY = 'SystemDiagnostics.UserPreferences';

/**
 * Interface for persisted user preferences
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SystemDiagnosticsUserPreferences {
    activeSection: 'engines' | 'redundant' | 'performance' | 'cache';
    perfTab: 'monitor' | 'overview' | 'events' | 'patterns' | 'insights';
    telemetrySource: 'client' | 'server';
    categoryFilter: 'all' | TelemetryCategory;
    chartZoomLevel: number;
    chartGapCompression: boolean;
    autoRefresh: boolean;
}
/**
 * System Diagnostics Resource Component
 *
 * Provides a comprehensive view of:
 * - All registered BaseEngine instances and their memory usage
 * - Entity load tracking across engines (identifies redundant loading)
 *
 * This is a client-side only dashboard - all data comes from in-memory registries.
 */
@RegisterClass(BaseResourceComponent, 'SystemDiagnosticsResource')
@Component({
  standalone: false,
    selector: 'app-system-diagnostics',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <!--
          SystemDiagnostics renders inside Admin's "Monitoring" left-nav shell.
          L1 (outer Admin rail) is owned by the parent shell; here we use
          <mj-page-header-interior> with [toolbar]=<mj-tab-nav> to render the
          L2 section nav (Engine Registry / Redundant / Performance / Cache),
          and [actions]=auto-refresh + refresh button. The Performance section
          carries its own L3 perf-tabs strip inside its panel.
          See plans/explorer-chrome-conventions.md Section 10.
        -->
        <mj-page-header-interior
          Role="region"
          AriaLabel="System diagnostics"
          Title="System Diagnostics"
          Subtitle="Engine registry, cache, and performance telemetry">
          <div meta>
            <mj-stat-badge [Count]="engineStats?.totalEngines || 0" Label="engines"></mj-stat-badge>
            <mj-stat-badge [Count]="formatBytes(engineStats?.totalEstimatedMemoryBytes || 0)" Label="memory"></mj-stat-badge>
            <mj-stat-badge
              [Count]="redundantLoads.length"
              Label="redundant"
              [Variant]="redundantLoads.length > 0 ? 'warning' : 'default'">
            </mj-stat-badge>
          </div>
          <div toolbar>
            <mj-tab-nav
              [Tabs]="diagnosticsTabs"
              [ActiveKey]="activeSection"
              (TabChange)="onSectionTabChange($event)">
            </mj-tab-nav>
          </div>
          <div actions>
            <label class="auto-refresh-toggle">
              <input type="checkbox" [(ngModel)]="autoRefresh" (change)="toggleAutoRefresh()">
              Auto-refresh
            </label>
            <mj-refresh-button [Loading]="isLoading" Label="Refresh Now" [ShowLabel]="true" (Clicked)="refreshData()"></mj-refresh-button>
          </div>
        </mj-page-header-interior>

        <mj-page-body-interior [Padding]="false">
        <div class="system-diagnostics">

          <!-- KPI overview moved into chrome [meta] slot as <mj-stat-badge>s. -->

          <!-- Section Content (L2 nav is rendered as horizontal tabs in the interior chrome above) -->
          <div class="content-area">
              <!-- Engine Registry Section -->
              @if (activeSection === 'engines') {
                <mj-surface class="section-panel" Level="base" Padding="md" Radius="surface">
                  <div class="panel-header">
                    <h3>
                      <i class="fa-solid fa-cogs"></i>
                      Registered Engines
                    </h3>
                    <div class="panel-actions">
                      <button type="button" mjButton variant="outline" size="sm" class="action-btn" (click)="refreshAllEngines()" [disabled]="isRefreshingEngines">
                        <i class="fa-solid fa-sync" [class.spinning]="isRefreshingEngines"></i>
                        Refresh All Engines
                      </button>
                    </div>
                  </div>
        
                  <div class="section-panel-content">
                    @if (engines.length === 0) {
                      <mj-empty-state Icon="fa-solid fa-inbox"
                        Title="No engines registered yet"
                        Message="Engines register themselves when they are first configured" />
                    } @else {
                      <div class="engine-grid">
                        @for (engine of engines; track engine.className) {
                          <mj-card class="engine-card" Level="elevated" Elevation="sm" Padding="md" Gap="sm" [class.loaded]="engine.isLoaded">
                            <div class="engine-header">
                              <div class="engine-name" [title]="engine.className">{{ engine.className }}</div>
                              <mj-badge
                                class="engine-status"
                                [class.status-loaded]="engine.isLoaded"
                                [class.status-pending]="!engine.isLoaded"
                                [Tone]="engine.isLoaded ? 'success' : 'warning'"
                                Variant="subtle"
                                Size="xs"
                                Pill
                                Dot>
                                {{ engine.isLoaded ? 'Loaded' : 'Not Loaded' }}
                              </mj-badge>
                            </div>
                            <div class="engine-stats">
                              <mj-row class="stat-item" Density="xs">
                                <span mjRowLeading><i class="fa-solid fa-microchip"></i></span>
                                <span mjRowContent><span class="stat-label">Memory:</span> <span class="stat-value">{{ engine.memoryDisplay }}</span></span>
                              </mj-row>
                              <mj-row class="stat-item" Density="xs">
                                <span mjRowLeading><i class="fa-solid fa-layer-group"></i></span>
                                <span mjRowContent><span class="stat-label">Items:</span> <span class="stat-value">{{ engine.itemCount.toLocaleString() }}</span></span>
                              </mj-row>
                              @if (engine.lastLoadedAt) {
                                <mj-row class="stat-item" Density="xs">
                                  <span mjRowLeading><i class="fa-solid fa-clock"></i></span>
                                  <span mjRowContent><span class="stat-label">Loaded:</span> <span class="stat-value">{{ formatTime(engine.lastLoadedAt) }}</span></span>
                                </mj-row>
                              }
                            </div>
                            <div class="engine-actions">
                              <button class="engine-action-btn" (click)="refreshSingleEngine(engine, $event)" [disabled]="!engine.isLoaded || isRefreshingSingleEngine === engine.className" title="Refresh this engine">
                                <i class="fa-solid fa-sync" [class.spinning]="isRefreshingSingleEngine === engine.className"></i>
                              </button>
                              <button class="engine-action-btn" (click)="openEngineDetailPanel(engine)" [disabled]="!engine.isLoaded" title="View engine details">
                                <i class="fa-solid fa-arrow-right"></i>
                              </button>
                            </div>
                          </mj-card>
                        }
                      </div>
                    }
                  </div>
                </mj-surface>
              }
        
              <!-- Redundant Loading Section -->
              @if (activeSection === 'redundant') {
                <div class="section-panel">
                  <div class="panel-header">
                    <h3>
                      <i class="fa-solid fa-copy"></i>
                      Redundant Entity Loading
                    </h3>
                  </div>
        
                  <div class="section-panel-content">
                    <mj-alert Variant="info">
                      <strong>What is this?</strong>
                      This section shows entities that are loaded by multiple engines.
                      Redundant loading indicates potential optimization opportunities where engines
                      could share data or consolidate their loading logic.
                    </mj-alert>
        
                    @if (redundantLoads.length === 0) {
                      <mj-empty-state Variant="success"
                        Title="No redundant entity loading detected"
                        Message="Each entity is being loaded by only one engine" />
                    } @else {
                      <div class="redundant-loads-table-wrapper">
                        <table class="redundant-loads-table">
                          <thead>
                            <tr>
                              <th>Entity Name</th>
                              <th>Loaded By Engines</th>
                              <th class="text-right">Engine Count</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (load of redundantLoads; track load.entityName) {
                              <tr>
                                <td class="entity-name">{{ load.entityName }}</td>
                                <td class="engines-cell">
                                  <div class="engine-chips">
                                    @for (engine of load.engines; track engine) {
                                      <span class="engine-chip">{{ engine }}</span>
                                    }
                                  </div>
                                </td>
                                <td class="text-right count-cell">
                                  <span class="count-badge">{{ load.engines.length }}</span>
                                </td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      </div>
        
                      <mj-alert Variant="warning" Icon="fa-solid fa-lightbulb" class="recommendation-spacing">
                        <strong>Recommendation:</strong>
                        Consider consolidating data loading by having dependent engines
                        access data from a parent engine, or restructuring the engine
                        hierarchy to avoid duplicate data fetches.
                      </mj-alert>
                    }
                  </div>
                </div>
              }
        
              <!-- Performance Section -->
              @if (activeSection === 'performance') {
                <div class="section-panel perf-panel">
                  <div class="panel-header">
                    <h3>
                      <i class="fa-solid fa-chart-line"></i>
                      Performance Telemetry
                    </h3>
                    <div class="panel-actions">
                      <!-- Source toggle -->
                      <div class="source-toggle">
                        <button class="source-btn" [class.active]="telemetrySource === 'client'" (click)="setTelemetrySource('client')">
                          <i class="fa-solid fa-browser"></i>
                          Client
                        </button>
                        <button class="source-btn" [class.active]="telemetrySource === 'server'" (click)="setTelemetrySource('server')">
                          <i class="fa-solid fa-server"></i>
                          Server
                        </button>
                      </div>
                      <span class="action-divider"></span>
                      @if (telemetrySource === 'client') {
                        <button class="action-btn" [class.active]="telemetryEnabled" (click)="toggleTelemetry()">
                          <i class="fa-solid" [class.fa-toggle-on]="telemetryEnabled" [class.fa-toggle-off]="!telemetryEnabled"></i>
                          {{ telemetryEnabled ? 'Enabled' : 'Disabled' }}
                        </button>
                        <button class="action-btn" (click)="clearTelemetry()" [disabled]="!telemetryEnabled">
                          <i class="fa-solid fa-trash"></i>
                          Clear
                        </button>
                      } @else {
                        <span class="status-indicator" [class.enabled]="serverTelemetryEnabled" [class.disabled]="!serverTelemetryEnabled">
                          <i class="fa-solid" [class.fa-circle-check]="serverTelemetryEnabled" [class.fa-circle-xmark]="!serverTelemetryEnabled"></i>
                          {{ serverTelemetryEnabled ? 'Enabled' : 'Disabled' }}
                          <span class="config-note" title="Configure via mj.config.cjs telemetry section">(config)</span>
                        </span>
                      }
                      @if (serverTelemetryLoading) {
                        <span class="loading-indicator">
                          <i class="fa-solid fa-spinner fa-spin"></i>
                        </span>
                      }
                    </div>
                  </div>
                  @if (serverTelemetryError) {
                    <mj-alert Variant="error" Dismissible (Dismissed)="serverTelemetryError = null">
                      {{ serverTelemetryError }}
                    </mj-alert>
                  }
        
                  <!-- Performance Sub-Navigation Tabs -->
                  <div class="perf-tabs">
                    <button class="perf-tab" [class.active]="perfTab === 'monitor'" (click)="setPerfTab('monitor')">
                      <i class="fa-solid fa-chart-area"></i>
                      <span>Monitor</span>
                    </button>
                    <button class="perf-tab" [class.active]="perfTab === 'overview'" (click)="setPerfTab('overview')">
                      <i class="fa-solid fa-gauge"></i>
                      <span>Overview</span>
                      @if (slowQueries.length > 0) {
                        <span class="tab-badge warning">{{ slowQueries.length }}</span>
                      }
                    </button>
                    <button class="perf-tab" [class.active]="perfTab === 'events'" (click)="setPerfTab('events')">
                      <i class="fa-solid fa-timeline"></i>
                      <span>Events</span>
                      <span class="tab-badge">{{ telemetrySummary?.totalEvents || 0 }}</span>
                    </button>
                    <button class="perf-tab" [class.active]="perfTab === 'patterns'" (click)="setPerfTab('patterns')">
                      <i class="fa-solid fa-fingerprint"></i>
                      <span>Patterns</span>
                      <span class="tab-badge">{{ telemetrySummary?.totalPatterns || 0 }}</span>
                    </button>
                    <button class="perf-tab" [class.active]="perfTab === 'insights'" (click)="setPerfTab('insights')">
                      <i class="fa-solid fa-lightbulb"></i>
                      <span>Insights</span>
                      @if (telemetryInsights.length > 0) {
                        <span class="tab-badge insight">{{ telemetryInsights.length }}</span>
                      }
                    </button>
                  </div>
        
                  <div class="section-panel-content">
                    @if (!telemetryEnabled) {
                      <mj-alert Variant="warning">
                        <strong>Telemetry is disabled.</strong>
                        Enable telemetry to track RunView, RunQuery, and Engine loading performance.
                      </mj-alert>
                    }
        
                    <!-- Monitor Tab (PerfMon Chart) -->
                    @if (perfTab === 'monitor') {
                      <div class="perfmon-section">
                        <div class="perfmon-header">
                          <div class="perfmon-legend">
                            <span class="legend-item runview"><span class="legend-dot"></span> RunView</span>
                            <span class="legend-item runquery"><span class="legend-dot"></span> RunQuery</span>
                            <span class="legend-item engine"><span class="legend-dot"></span> Engine</span>
                            <span class="legend-item ai"><span class="legend-dot"></span> AI</span>
                          </div>
                          <div class="perfmon-controls">
                            <!-- Interaction Mode Toggle -->
                            <div class="mode-toggle" title="Chart Interaction Mode">
                              <button
                                class="mode-btn"
                                [class.active]="chartInteractionMode === 'pointer'"
                                (click)="setChartInteractionMode('pointer')"
                                title="Pointer mode - click events to view details">
                                <i class="fa-solid fa-arrow-pointer"></i>
                              </button>
                              <button
                                class="mode-btn"
                                [class.active]="chartInteractionMode === 'select'"
                                (click)="setChartInteractionMode('select')"
                                title="Select mode - drag to zoom into a time range">
                                <i class="fa-solid fa-vector-square"></i>
                              </button>
                              <button
                                class="mode-btn"
                                [class.active]="chartInteractionMode === 'pan'"
                                (click)="setChartInteractionMode('pan')"
                                title="Pan mode - drag to pan the chart">
                                <i class="fa-solid fa-hand"></i>
                              </button>
                            </div>
                            <span class="control-divider"></span>
                            <button class="chart-control-btn" (click)="zoomPerfChart('in')" title="Zoom In">
                              <i class="fa-solid fa-search-plus"></i>
                            </button>
                            <button class="chart-control-btn" (click)="zoomPerfChart('out')" title="Zoom Out">
                              <i class="fa-solid fa-search-minus"></i>
                            </button>
                            <button class="chart-control-btn" (click)="resetPerfChartZoom()" title="Reset Zoom">
                              <i class="fa-solid fa-expand"></i>
                            </button>
                            <span class="control-divider"></span>
                            <label class="compress-toggle" title="Automatically compress gaps with no activity">
                              <input type="checkbox" [(ngModel)]="chartGapCompression" (change)="onGapCompressionChange()">
                              <span>Compress Gaps</span>
                            </label>
                          </div>
                        </div>
                        <div class="perfmon-chart-container">
                          <div class="perfmon-y-axis">
                            <span class="axis-label">Duration (ms)</span>
                          </div>
                          <div #perfChart class="perfmon-chart"></div>
                        </div>
                        <div class="perfmon-footer">
                          <span class="footer-note">
                            <i class="fa-solid fa-info-circle"></i>
                            @if (chartTimeRangeStart !== null && chartTimeRangeEnd !== null) {
                              Viewing {{ formatRelativeTime(chartTimeRangeStart) }} - {{ formatRelativeTime(chartTimeRangeEnd) }}. Click Reset to show all.
                            } @else if (chartGapCompression) {
                              Drag to select a time range. Gaps >5s compressed.
                            } @else {
                              Drag to select a time range. Hover over points for details.
                            }
                          </span>
                          @if (telemetrySummary) {
                            <span class="footer-stats">
                              {{ telemetrySummary.totalEvents }} events
                              @if (chartZoomLevel !== 1) {
                                &bull; {{ (chartZoomLevel * 100) | number:'1.0-0' }}% zoom
                              }
                            </span>
                          }
                        </div>
                      </div>
                    }
        
                    <!-- Overview Tab -->
                    @if (perfTab === 'overview') {
                      <!-- Summary Stats -->
                      <div class="telemetry-summary">
                        <mj-stat-tile class="summary-card" Label="Total Events" [Value]="telemetrySummary?.totalEvents || 0" IconName="activity" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Unique Patterns" [Value]="telemetrySummary?.totalPatterns || 0" IconName="chart-line" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Insights" [Value]="telemetrySummary?.totalInsights || 0" IconName="info" IconTone="warning" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Active" [Value]="telemetrySummary?.activeEvents || 0" IconName="check" IconTone="success" Size="sm" Level="elevated" Elevation="sm" />
                      </div>
        
                      <!-- Category Breakdown -->
                      @if (telemetrySummary && telemetrySummary.totalEvents > 0) {
                        <div class="category-breakdown">
                          <h4>By Category</h4>
                          <div class="category-grid">
                            @for (cat of categoriesWithData; track cat.name) {
                              <div class="category-item" (click)="jumpToPatternsByCategory(cat.name)">
                                <span class="category-name">{{ cat.name }}</span>
                                <span class="category-events">{{ cat.events }}</span>
                                <span class="category-avg">avg {{ cat.avgMs | number:'1.0-0' }}ms</span>
                              </div>
                            }
                          </div>
                        </div>
                      }
        
                      <!-- Slow Queries Section -->
                      @if (slowQueries.length > 0) {
                        <div class="slow-queries-section">
                          <h4>
                            <i class="fa-solid fa-turtle"></i>
                            Slow Operations (>{{ slowQueryThresholdMs }}ms)
                          </h4>
                          <div class="slow-queries-list">
                            @for (query of slowQueries.slice(0, 10); track query.id) {
                              <div class="slow-query-item clickable" [class.cache-hit]="isCacheHit(query)" (click)="openEventDetailPanel(query)">
                                <div class="slow-query-main">
                                  <span class="category-chip small" [class]="'cat-' + query.category.toLowerCase()">
                                    {{ query.category }}
                                  </span>
                                  <span class="slow-query-entity">{{ query.entityName || query.operation }}</span>
                                  @if (isCacheHit(query)) {
                                    <span class="cache-hit-badge small" title="Data served from local cache">
                                      <i class="fa-solid fa-bolt"></i>
                                      CACHED
                                    </span>
                                  }
                                  <span class="slow-query-time">{{ query.elapsedMs | number:'1.0-0' }}ms</span>
                                </div>
                                <!-- Show entities for RunViews batch operation -->
                                @if (isRunViewsOperation(query)) {
                                  <div class="slow-query-entities">
                                    @for (entity of getRunViewsEntities(query, 4); track entity) {
                                      <span class="entity-pill small">{{ entity }}</span>
                                    }
                                    @if (hasMoreEntities(query, 4)) {
                                      <span class="entity-pill small more">+{{ getRunViewsEntityCount(query) - 4 }} more</span>
                                    }
                                  </div>
                                }
                                <!-- RunView parameter pills -->
                                @if (isRunViewOperation(query) && getRunViewPills(query).length > 0) {
                                  <div class="slow-query-pills">
                                    @for (pill of getRunViewPills(query); track pill.label) {
                                      <span class="param-pill small" [class]="'pill-' + pill.type" [title]="pill.value">
                                        <span class="pill-label">{{ pill.label }}:</span>
                                        <span class="pill-value">{{ pill.value }}</span>
                                      </span>
                                    }
                                  </div>
                                }
                                @if (query.filter) {
                                  <div class="slow-query-filter">{{ truncateString(query.filter, 60) }}</div>
                                }
                                <div class="slow-query-timestamp">{{ formatTimestamp(query.timestamp) }}</div>
                              </div>
                            }
                          </div>
                        </div>
                      } @else if (telemetryEnabled && telemetrySummary && telemetrySummary.totalEvents > 0) {
                        <mj-alert Variant="success" class="telemetry-success-alert">
                          <span>No slow operations detected. All operations completed under {{ slowQueryThresholdMs }}ms.</span>
                        </mj-alert>
                      }
                    }
        
                    <!-- Events Tab (Timeline) -->
                    @if (perfTab === 'events') {
                      <!-- Filter Bar for Events -->
                      <div class="filter-bar compact">
                        <div class="search-box">
                          <i class="fa-solid fa-search"></i>
                          <input type="text"
                            placeholder="Search events..."
                            [(ngModel)]="searchQuery"
                            (ngModelChange)="onSearchChange()">
                          @if (searchQuery) {
                            <button class="clear-search" (click)="clearSearch()">
                              <i class="fa-solid fa-times"></i>
                            </button>
                          }
                        </div>
                        <div class="filter-buttons">
                          <button class="filter-btn" [class.active]="categoryFilter === 'all'" (click)="setCategoryFilter('all')">
                            All
                          </button>
                          @for (cat of categoriesWithData; track cat.name) {
                            <button class="filter-btn" [class.active]="categoryFilter === cat.name" (click)="setCategoryFilterByName(cat.name)">
                              {{ cat.name }}
                            </button>
                          }
                        </div>
                      </div>
        
                      <div class="timeline-section">
                        <div class="timeline-container">
                          @if (filteredEvents.length > 0) {
                            @for (event of filteredEvents.slice(0, 50); track event.id) {
                              <div class="timeline-item clickable" [class]="'tl-' + event.category.toLowerCase()" [class.cache-hit]="isCacheHit(event)" (click)="openEventDetailPanel(event)">
                                <div class="timeline-marker">
                                  @if (isCacheHit(event)) {
                                    <div class="marker-bolt">
                                      <i class="fa-solid fa-bolt"></i>
                                    </div>
                                  } @else {
                                    <div class="marker-dot"></div>
                                  }
                                  <div class="marker-line"></div>
                                </div>
                                <div class="timeline-content">
                                  <div class="timeline-header">
                                    <span class="timeline-time">{{ formatTimestamp(event.timestamp) }}</span>
                                    <span class="category-chip small" [class]="'cat-' + event.category.toLowerCase()">
                                      {{ event.category }}
                                    </span>
                                    @if (isCacheHit(event)) {
                                      <span class="cache-hit-badge" title="Data served from local cache">
                                        <i class="fa-solid fa-bolt"></i>
                                        CACHED
                                      </span>
                                    }
                                    @if (event.elapsedMs !== undefined) {
                                      <span class="timeline-duration" [class.slow]="(event.elapsedMs || 0) >= slowQueryThresholdMs">
                                        {{ event.elapsedMs | number:'1.0-0' }}ms
                                      </span>
                                    }
                                  </div>
                                  <div class="timeline-body">
                                    <span class="timeline-operation">{{ event.operation }}</span>
                                    @if (event.entityName) {
                                      <span class="timeline-entity">{{ event.entityName }}</span>
                                    }
                                    <!-- Show entities for RunViews batch operation -->
                                    @if (isRunViewsOperation(event)) {
                                      <div class="timeline-entities">
                                        @for (entity of getRunViewsEntities(event, 3); track entity) {
                                          <span class="entity-pill">{{ entity }}</span>
                                        }
                                        @if (hasMoreEntities(event, 3)) {
                                          <span class="entity-pill more">+{{ getRunViewsEntityCount(event) - 3 }} more</span>
                                        }
                                      </div>
                                    }
                                  </div>
                                  <!-- RunView parameter pills -->
                                  @if (isRunViewOperation(event) && getRunViewPills(event).length > 0) {
                                    <div class="timeline-pills">
                                      @for (pill of getRunViewPills(event); track pill.label) {
                                        <span class="param-pill" [class]="'pill-' + pill.type" [title]="pill.value">
                                          <span class="pill-label">{{ pill.label }}:</span>
                                          <span class="pill-value">{{ pill.value }}</span>
                                        </span>
                                      }
                                    </div>
                                  }
                                  @if (event.filter) {
                                    <div class="timeline-filter">{{ truncateString(event.filter, 80) }}</div>
                                  }
                                </div>
                              </div>
                            }
                          } @else {
                            <mj-empty-state Size="compact" Icon="fa-solid fa-hourglass-start"
                              Title="No events recorded yet" />
                          }
                        </div>
                      </div>
                    }
        
                    <!-- Patterns Tab -->
                    @if (perfTab === 'patterns') {
                      <!-- Filter Bar -->
                      <div class="filter-bar compact">
                        <div class="search-box">
                          <i class="fa-solid fa-search"></i>
                          <input type="text"
                            placeholder="Search patterns..."
                            [(ngModel)]="searchQuery"
                            (ngModelChange)="onSearchChange()">
                          @if (searchQuery) {
                            <button class="clear-search" (click)="clearSearch()">
                              <i class="fa-solid fa-times"></i>
                            </button>
                          }
                        </div>
                        <div class="filter-buttons">
                          <button class="filter-btn" [class.active]="categoryFilter === 'all'" (click)="setCategoryFilter('all')">
                            All
                          </button>
                          @for (cat of categoriesWithData; track cat.name) {
                            <button class="filter-btn" [class.active]="categoryFilter === cat.name" (click)="setCategoryFilterByName(cat.name)">
                              {{ cat.name }}
                            </button>
                          }
                        </div>
                      </div>
        
                      @if (filteredPatterns.length > 0) {
                        <div class="patterns-section">
                          <div class="patterns-table-wrapper">
                            <table class="patterns-table sortable">
                              <thead>
                                <tr>
                                  <th class="sortable-header" (click)="sortPatternsBy('category')">
                                    Category
                                    <i class="fa-solid" [class]="getSortIcon('category')"></i>
                                  </th>
                                  <th class="sortable-header" (click)="sortPatternsBy('operation')">
                                    Operation
                                    <i class="fa-solid" [class]="getSortIcon('operation')"></i>
                                  </th>
                                  <th class="sortable-header" (click)="sortPatternsBy('entity')">
                                    Entity/Query
                                    <i class="fa-solid" [class]="getSortIcon('entity')"></i>
                                  </th>
                                  <th>Filter</th>
                                  <th class="sortable-header text-right" (click)="sortPatternsBy('count')">
                                    Count
                                    <i class="fa-solid" [class]="getSortIcon('count')"></i>
                                  </th>
                                  <th class="sortable-header text-right" (click)="sortPatternsBy('avgMs')">
                                    Avg (ms)
                                    <i class="fa-solid" [class]="getSortIcon('avgMs')"></i>
                                  </th>
                                  <th class="sortable-header text-right" (click)="sortPatternsBy('totalMs')">
                                    Total (ms)
                                    <i class="fa-solid" [class]="getSortIcon('totalMs')"></i>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                @for (pattern of filteredPatterns; track pattern.fingerprint) {
                                  <tr [class.duplicate-row]="pattern.count >= 2" [class.slow-row]="pattern.avgElapsedMs >= slowQueryThresholdMs">
                                    <td>
                                      <span class="category-chip" [class]="'cat-' + pattern.category.toLowerCase()">
                                        {{ pattern.category }}
                                      </span>
                                    </td>
                                    <td class="operation-cell">{{ pattern.operation }}</td>
                                    <td class="entity-cell">{{ pattern.entityName || '-' }}</td>
                                    <td class="filter-cell" [title]="pattern.filter || ''">
                                      {{ truncateString(pattern.filter, 30) }}
                                    </td>
                                    <td class="text-right">
                                      @if (pattern.count >= 2) {
                                        <span class="count-warning">{{ pattern.count }}</span>
                                      } @else {
                                        {{ pattern.count }}
                                      }
                                    </td>
                                    <td class="text-right" [class.slow-value]="pattern.avgElapsedMs >= slowQueryThresholdMs">
                                      {{ pattern.avgElapsedMs | number:'1.1-1' }}
                                    </td>
                                    <td class="text-right">{{ pattern.totalElapsedMs | number:'1.0-0' }}</td>
                                  </tr>
                                }
                              </tbody>
                            </table>
                          </div>
                        </div>
                      } @else if (telemetryEnabled && telemetryPatterns.length === 0) {
                        <mj-empty-state Icon="fa-solid fa-hourglass-start"
                          Title="No telemetry data yet"
                          Message="Navigate around the app to generate performance data" />
                      } @else if (searchQuery || categoryFilter !== 'all') {
                        <mj-empty-state Size="compact" Variant="no-results"
                          Icon="fa-solid fa-filter"
                          Title="No patterns match your filter" />
                      }
                    }
        
                    <!-- Insights Tab -->
                    @if (perfTab === 'insights') {
                      @if (telemetryInsights.length > 0) {
                        <div class="insights-section">
                          <div class="insights-list">
                            @for (insight of telemetryInsights; track insight.id) {
                              <mj-accordion-panel Size="sm" [class]="getSeverityClass(insight.severity)"
                                  [Expanded]="insight.expanded" (ExpandedChange)="onInsightExpandedChange(insight, $event)">
                                <ng-template mjAccordionTitle>
                                  <i class="fa-solid insight-icon" [class]="getSeverityIcon(insight.severity)"></i>
                                  <span class="insight-title">{{ insight.title }}</span>
                                  <span class="insight-category">{{ insight.category }}</span>
                                </ng-template>
                                <ng-template mjAccordionBody>
                                  <!-- Key info for actionability -->
                                  <div class="insight-key-info">
                                    @if (insight.entityName) {
                                      <div class="key-info-item">
                                        <span class="key-label">Entity:</span>
                                        <span class="key-value entity-name">{{ insight.entityName }}</span>
                                      </div>
                                    }
                                    @if (getInsightFilter(insight)) {
                                      <div class="key-info-item">
                                        <span class="key-label">Filter:</span>
                                        <code class="key-value filter-code">{{ getInsightFilter(insight) }}</code>
                                      </div>
                                    }
                                  </div>

                                  <div class="insight-message">{{ insight.message }}</div>
                                  <div class="insight-suggestion">
                                    <i class="fa-solid fa-arrow-right"></i>
                                    {{ insight.suggestion }}
                                  </div>

                                  <!-- Expanded Details -->
                                  <div class="insight-details">
                                    <!-- Show all params from first related event -->
                                    @if (insight.relatedEvents.length > 0) {
                                      <div class="detail-section">
                                        <div class="detail-label">Full Parameters</div>
                                        <div class="params-display">
                                          @for (param of getEventParams(insight.relatedEvents[0]); track param.key) {
                                            <div class="param-row">
                                              <span class="param-key">{{ param.key }}:</span>
                                              <span class="param-value">{{ param.value }}</span>
                                            </div>
                                          }
                                        </div>
                                      </div>
                                      <div class="detail-section">
                                        <div class="detail-label">Related Calls ({{ insight.relatedEvents.length }})</div>
                                        <div class="related-events">
                                          @for (event of insight.relatedEvents; track event.id) {
                                            <div class="related-event">
                                              <span class="event-time">{{ formatTimestamp(event.timestamp) }}</span>
                                              <span class="event-duration">{{ event.elapsedMs | number:'1.0-0' }}ms</span>
                                              @if (event.entityName) {
                                                <span class="event-entity">{{ event.entityName }}</span>
                                              }
                                              @if (event.filter) {
                                                <span class="event-filter">{{ truncateString(event.filter, 40) }}</span>
                                              }
                                            </div>
                                          }
                                        </div>
                                      </div>
                                    }
                                  </div>
                                </ng-template>
                              </mj-accordion-panel>
                            }
                          </div>
                        </div>
                      } @else {
                        <mj-empty-state Variant="success"
                          Title="No optimization insights"
                          Message="Insights will appear when potential optimizations are detected" />
                      }
                    }
                  </div>
                </div>
              }
        
              <!-- Local Cache Section -->
              @if (activeSection === 'cache') {
                <div class="section-panel">
                  <div class="panel-header">
                    <h3>
                      <i class="fa-solid fa-database"></i>
                      Local Cache
                    </h3>
                    <div class="panel-actions">
                      <button class="action-btn" (click)="clearAllCache()" [disabled]="!cacheStats || cacheStats.totalEntries === 0">
                        <i class="fa-solid fa-trash"></i>
                        Clear All
                      </button>
                    </div>
                  </div>
        
                  <div class="section-panel-content">
                    @if (!cacheInitialized) {
                      <mj-alert Variant="warning">
                        <strong>Cache not initialized.</strong>
                        The LocalCacheManager requires initialization with a storage provider during app startup.
                      </mj-alert>
                    } @else {
                      <!-- Cache Summary Stats -->
                      <mj-surface class="cache-summary" Level="base" Padding="sm" Radius="surface">
                        <mj-stat-tile class="summary-card" Label="Total Entries" [Value]="cacheStats?.totalEntries || 0" IconName="activity" IconTone="info" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Total Size" [Value]="formatBytes(cacheStats?.totalSizeBytes || 0)" IconName="info" IconTone="neutral" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Cache Hits" [Value]="cacheStats?.hits || 0" IconName="check" IconTone="success" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-stat-tile class="summary-card" Label="Cache Misses" [Value]="cacheStats?.misses || 0" IconName="alert-triangle" IconTone="warning" Size="sm" Level="elevated" Elevation="sm" />
                        <mj-card class="summary-card" Level="elevated" Elevation="sm" Padding="md" Gap="xs">
                          <mj-metric Label="Hit Rate" [Value]="(cacheHitRate | number:'1.1-1') + '%'" Size="sm" Density="sm" Tone="success" />
                        </mj-card>
                      </mj-surface>
        
                      <!-- Cache Type Breakdown -->
                      <div class="cache-type-breakdown">
                        <h4>By Type</h4>
                        <div class="type-grid">
                          <div class="type-item" (click)="setCacheTypeFilter('dataset')">
                            <span class="type-icon"><i class="fa-solid fa-layer-group"></i></span>
                            <span class="type-name">Datasets</span>
                            <span class="type-count">{{ cacheStats?.byType?.dataset?.count || 0 }}</span>
                            <span class="type-size">{{ formatBytes(cacheStats?.byType?.dataset?.sizeBytes || 0) }}</span>
                          </div>
                          <div class="type-item" (click)="setCacheTypeFilter('runview')">
                            <span class="type-icon"><i class="fa-solid fa-table"></i></span>
                            <span class="type-name">RunViews</span>
                            <span class="type-count">{{ cacheStats?.byType?.runview?.count || 0 }}</span>
                            <span class="type-size">{{ formatBytes(cacheStats?.byType?.runview?.sizeBytes || 0) }}</span>
                          </div>
                          <div class="type-item" (click)="setCacheTypeFilter('runquery')">
                            <span class="type-icon"><i class="fa-solid fa-code"></i></span>
                            <span class="type-name">RunQueries</span>
                            <span class="type-count">{{ cacheStats?.byType?.runquery?.count || 0 }}</span>
                            <span class="type-size">{{ formatBytes(cacheStats?.byType?.runquery?.sizeBytes || 0) }}</span>
                          </div>
                        </div>
                      </div>
        
                      <!-- Cache Entries Table -->
                      @if (filteredCacheEntries.length > 0) {
                        <div class="cache-entries-section">
                          <div class="section-header">
                            <h4>Cache Entries</h4>
                            <div class="filter-controls">
                              <button class="filter-btn" [class.active]="cacheTypeFilter === 'all'" (click)="setCacheTypeFilter('all')">All</button>
                              <button class="filter-btn" [class.active]="cacheTypeFilter === 'dataset'" (click)="setCacheTypeFilter('dataset')">Datasets</button>
                              <button class="filter-btn" [class.active]="cacheTypeFilter === 'runview'" (click)="setCacheTypeFilter('runview')">RunViews</button>
                              <button class="filter-btn" [class.active]="cacheTypeFilter === 'runquery'" (click)="setCacheTypeFilter('runquery')">RunQueries</button>
                            </div>
                          </div>
                          <div class="cache-entries-table-wrapper">
                            <table class="cache-entries-table">
                              <thead>
                                <tr>
                                  <th>Type</th>
                                  <th>Name</th>
                                  <th class="text-right">Size</th>
                                  <th class="text-right">Hits</th>
                                  <th>Cached At</th>
                                  <th>Last Accessed</th>
                                  <th></th>
                                </tr>
                              </thead>
                              <tbody>
                                @for (entry of filteredCacheEntries.slice(0, 50); track entry.key) {
                                  <tr>
                                    <td>
                                      <span class="cache-type-chip" [class]="'type-' + entry.type">
                                        {{ entry.type }}
                                      </span>
                                    </td>
                                    <td class="entry-name">
                                      {{ entry.name }}
                                      @if (entry.fingerprint) {
                                        <code class="entry-fingerprint">{{ truncateString(entry.fingerprint, 20) }}</code>
                                      }
                                    </td>
                                    <td class="text-right">{{ formatBytes(entry.sizeBytes) }}</td>
                                    <td class="text-right">{{ entry.accessCount }}</td>
                                    <td>{{ formatCacheTimestamp(entry.cachedAt) }}</td>
                                    <td>{{ formatCacheTimestamp(entry.lastAccessedAt) }}</td>
                                    <td>
                                      <button class="icon-btn" (click)="invalidateCacheEntry(entry)" title="Invalidate">
                                        <i class="fa-solid fa-times"></i>
                                      </button>
                                    </td>
                                  </tr>
                                }
                              </tbody>
                            </table>
                          </div>
                          @if (filteredCacheEntries.length > 50) {
                            <div class="table-footer">
                              Showing 50 of {{ filteredCacheEntries.length }} entries
                            </div>
                          }
                        </div>
                      } @else if (cacheStats && cacheStats.totalEntries === 0) {
                        <mj-empty-state Icon="fa-solid fa-database"
                          Title="No cached data"
                          Message="Data will be cached as you use the application" />
                      }
                    }
                  </div>
                </div>
              }
            </div>

          <!-- Last Updated -->
          <div class="footer">
            <span class="last-updated">
              <i class="fa-solid fa-clock"></i>
              Last updated: {{ lastUpdated | date:'medium' }}
            </span>
            <button type="button" mjButton variant="outline" size="sm" class="export-btn" (click)="exportTelemetryData()" [disabled]="!telemetryEnabled || telemetryEvents.length === 0">
              <i class="fa-solid fa-download"></i>
              Export JSON
            </button>
          </div>
        </div>
        
        <!-- Event Detail Slide-in Panel -->
        @if (eventDetailPanel.isOpen && eventDetailPanel.event) {
          <div class="event-detail-overlay" (click)="closeEventDetailPanel()"></div>
          <div class="event-detail-panel" [class.open]="eventDetailPanel.isOpen">
            <div class="panel-header">
              <div class="panel-title">
                <span class="category-chip" [class]="'cat-' + eventDetailPanel.event.category.toLowerCase()">
                  {{ eventDetailPanel.event.category }}
                </span>
                <h3>Event Details</h3>
              </div>
              <button type="button" mjButton variant="icon" size="sm" class="close-btn" (click)="closeEventDetailPanel()" title="Close" aria-label="Close">
                <i class="fa-solid fa-times"></i>
              </button>
            </div>
        
            <div class="panel-body">
              <!-- Key Metrics -->
              <div class="detail-metrics">
                <div class="metric">
                  <div class="metric-value" [class.slow]="(eventDetailPanel.event.elapsedMs || 0) >= slowQueryThresholdMs">
                    {{ eventDetailPanel.event.elapsedMs !== undefined ? (eventDetailPanel.event.elapsedMs | number:'1.0-0') + 'ms' : 'In Progress' }}
                  </div>
                  <div class="metric-label">Duration</div>
                </div>
                <div class="metric">
                  <div class="metric-value">{{ formatTimestamp(eventDetailPanel.event.timestamp) }}</div>
                  <div class="metric-label">Time</div>
                </div>
                <div class="metric">
                  <div class="metric-value">+{{ formatRelativeTime(eventDetailPanel.event.startTime - telemetryBootTime) }}</div>
                  <div class="metric-label">Relative</div>
                </div>
              </div>
        
              <!-- Operation Info -->
              <div class="detail-section">
                <h4><i class="fa-solid fa-code"></i> Operation</h4>
                <div class="detail-content">
                  <div class="detail-row">
                    <span class="detail-key">Operation:</span>
                    <span class="detail-val">{{ eventDetailPanel.event.operation }}</span>
                  </div>
                  @if (eventDetailPanel.event.entityName) {
                    <div class="detail-row">
                      <span class="detail-key">Entity:</span>
                      <span class="detail-val entity-highlight">{{ eventDetailPanel.event.entityName }}</span>
                    </div>
                  }
                  @if (eventDetailPanel.event.filter) {
                    <div class="detail-row">
                      <span class="detail-key">Filter:</span>
                      <code class="detail-val filter-val">{{ eventDetailPanel.event.filter }}</code>
                    </div>
                  }
                </div>
              </div>
        
              <!-- All Parameters -->
              <div class="detail-section">
                <h4><i class="fa-solid fa-sliders"></i> Parameters</h4>
                <div class="params-grid">
                  @for (param of getEventParams(eventDetailPanel.event); track param.key) {
                    <div class="param-item">
                      <span class="param-name">{{ param.key }}</span>
                      <span class="param-val">{{ param.value }}</span>
                    </div>
                  }
                </div>
              </div>
        
              <!-- Related Pattern -->
              @if (eventDetailPanel.relatedPattern) {
                <div class="detail-section">
                  <h4><i class="fa-solid fa-fingerprint"></i> Related Pattern</h4>
                  <div class="pattern-summary">
                    <div class="pattern-stat">
                      <span class="stat-val">{{ eventDetailPanel.relatedPattern.count }}</span>
                      <span class="stat-label">Total Calls</span>
                    </div>
                    <div class="pattern-stat">
                      <span class="stat-val">{{ eventDetailPanel.relatedPattern.avgElapsedMs | number:'1.1-1' }}ms</span>
                      <span class="stat-label">Avg Duration</span>
                    </div>
                    <div class="pattern-stat">
                      <span class="stat-val">{{ eventDetailPanel.relatedPattern.minElapsedMs | number:'1.0-0' }} - {{ eventDetailPanel.relatedPattern.maxElapsedMs | number:'1.0-0' }}ms</span>
                      <span class="stat-label">Range</span>
                    </div>
                  </div>
                  @if (eventDetailPanel.relatedPattern.count >= 2) {
                    <mj-alert Variant="warning" Size="sm" class="pattern-hint-spacing">
                      This pattern has been called {{ eventDetailPanel.relatedPattern.count }} times. Consider caching or batching.
                    </mj-alert>
                  }
                </div>
              }
        
              <!-- Actions -->
              <div class="detail-actions">
                <button type="button" mjButton variant="outline" size="sm" class="action-button" (click)="copyEventToClipboard(eventDetailPanel.event)">
                  <i class="fa-solid fa-copy"></i>
                  Copy JSON
                </button>
                @if (eventDetailPanel.event.entityName) {
                  <button type="button" mjButton variant="outline" size="sm" class="action-button" (click)="filterByEntity(eventDetailPanel.event.entityName)">
                    <i class="fa-solid fa-filter"></i>
                    Filter by Entity
                  </button>
                }
              </div>
            </div>
          </div>
        }
        
        <!-- Engine Detail Slide-in Panel -->
        @if (engineDetailPanel.isOpen && engineDetailPanel.engine) {
          <div class="engine-detail-overlay" (click)="closeEngineDetailPanel()"></div>
          <div class="engine-detail-panel" [class.open]="engineDetailPanel.isOpen">
            <div class="panel-header">
              <div class="panel-title">
                <i class="fa-solid fa-cogs"></i>
                <h3>{{ engineDetailPanel.engine.className }}</h3>
              </div>
              <div class="panel-header-actions">
                <button type="button" mjButton variant="icon" size="sm" class="icon-btn" (click)="refreshEngineInDetailPanel()" [disabled]="engineDetailPanel.isRefreshing" title="Refresh engine">
                  <i class="fa-solid fa-sync" [class.spinning]="engineDetailPanel.isRefreshing"></i>
                </button>
                <button type="button" mjButton variant="icon" size="sm" class="close-btn" (click)="closeEngineDetailPanel()" title="Close" aria-label="Close">
                  <i class="fa-solid fa-times"></i>
                </button>
              </div>
            </div>
        
            <div class="panel-body">
              <!-- Engine Summary -->
              <div class="engine-summary-section">
                <div class="summary-stat">
                  <span class="summary-label">Status</span>
                  <span class="summary-value">
                    <span class="status-dot" [class.status-loaded]="engineDetailPanel.engine.isLoaded"></span>
                    {{ engineDetailPanel.engine.isLoaded ? 'Loaded' : 'Not Loaded' }}
                  </span>
                </div>
                <div class="summary-stat">
                  <span class="summary-label">Memory</span>
                  <span class="summary-value">{{ engineDetailPanel.engine.memoryDisplay }}</span>
                </div>
                <div class="summary-stat">
                  <span class="summary-label">Items</span>
                  <span class="summary-value">{{ engineDetailPanel.engine.itemCount.toLocaleString() }}</span>
                </div>
                @if (engineDetailPanel.engine.lastLoadedAt) {
                  <div class="summary-stat">
                    <span class="summary-label">Last Loaded</span>
                    <span class="summary-value">{{ formatTime(engineDetailPanel.engine.lastLoadedAt) }}</span>
                  </div>
                }
              </div>
        
              <!-- Config Items -->
              <div class="config-items-section">
                <h4>
                  <i class="fa-solid fa-database"></i>
                  Data Configs ({{ engineDetailPanel.configItems.length }})
                </h4>
        
                @if (engineDetailPanel.configItems.length === 0) {
                  <mj-empty-state Size="compact" Icon="fa-solid fa-inbox"
                    Title="No config items found" />
                } @else {
                  <div class="config-items-list">
                    @for (item of engineDetailPanel.configItems; track item.propertyName) {
                      <mj-accordion-panel Size="sm" [Expanded]="item.expanded" (ExpandedChange)="onConfigItemExpandedChange(item, $event)">
                        <ng-template mjAccordionTitle>
                          <div class="config-item-info">
                            <i class="fa-solid config-health-icon"
                               [class.fa-circle-check]="item.loadedSuccessfully"
                               [class.fa-circle-xmark]="!item.loadedSuccessfully"
                               [class.health-success]="item.loadedSuccessfully"
                               [class.health-failure]="!item.loadedSuccessfully"
                               [title]="item.loadedSuccessfully ? 'Loaded successfully' : ('Load failed: ' + (item.errorMessage || 'unknown'))"></i>
                            <span class="config-type-chip" [class]="'type-' + item.type">{{ item.type }}</span>
                            <span class="config-name">{{ item.entityName || item.datasetName || item.propertyName }}</span>
                          </div>
                          <div class="config-item-stats">
                            <span class="config-stat">{{ item.itemCount }} items</span>
                            <span class="config-stat">{{ item.memoryDisplay }}</span>
                          </div>
                        </ng-template>
                        <ng-template mjAccordionBody>
                          <div class="config-item-details">
                            <div class="config-detail-row">
                              <span class="detail-label">Property:</span>
                              <code class="detail-value">{{ item.propertyName }}</code>
                            </div>
                            @if (item.filter) {
                              <div class="config-detail-row">
                                <span class="detail-label">Filter:</span>
                                <code class="detail-value">{{ item.filter }}</code>
                              </div>
                            }
                            @if (item.orderBy) {
                              <div class="config-detail-row">
                                <span class="detail-label">Order By:</span>
                                <code class="detail-value">{{ item.orderBy }}</code>
                              </div>
                            }
                            @if (!item.loadedSuccessfully && item.errorMessage) {
                              <div class="config-detail-row config-detail-row--error">
                                <span class="detail-label">Error:</span>
                                <span class="detail-value detail-value--error">{{ item.errorMessage }}</span>
                              </div>
                            }

                            <!-- Data Table with Paging -->
                            @if (item.displayedData.length > 0) {
                              <div class="sample-data-section">
                                <div class="sample-header">
                                  <span class="sample-title">Data ({{ item.displayedData.length }} of {{ item.itemCount }})</span>
                                  <div class="sample-header-actions">
                                    @if (!item.allDataLoaded && item.itemCount > item.displayedData.length) {
                                      <button class="load-more-btn" (click)="loadMoreData(item)" [disabled]="item.isLoadingMore" title="Load more records">
                                        @if (item.isLoadingMore) {
                                          <i class="fa-solid fa-spinner spinning"></i>
                                        } @else {
                                          <i class="fa-solid fa-plus"></i>
                                        }
                                        Load More
                                      </button>
                                      <button class="load-all-btn" (click)="loadAllData(item)" [disabled]="item.isLoadingMore" title="Load all records">
                                        @if (item.isLoadingMore) {
                                          <i class="fa-solid fa-spinner spinning"></i>
                                        } @else {
                                          <i class="fa-solid fa-download"></i>
                                        }
                                        Load All
                                      </button>
                                    }
                                    @if (item.allDataLoaded) {
                                      <span class="all-loaded-badge">
                                        <i class="fa-solid fa-check"></i>
                                        All Loaded
                                      </span>
                                    }
                                  </div>
                                </div>
                                <div class="sample-data-table-wrapper">
                                  <table class="sample-data-table">
                                    <thead>
                                      <tr>
                                        <th class="action-col"></th>
                                        @for (col of getSampleDataColumns(item); track col) {
                                          <th>{{ col }}</th>
                                        }
                                      </tr>
                                    </thead>
                                    <tbody>
                                      @for (row of item.displayedData; track $index) {
                                        <tr>
                                          <td class="action-col">
                                            @if (item.entityName && getRecordId(row)) {
                                              <button class="open-record-btn" (click)="openEntityRecord(item.entityName, row)" title="Open record">
                                                <i class="fa-solid fa-external-link-alt"></i>
                                              </button>
                                            }
                                          </td>
                                          @for (col of getSampleDataColumns(item); track col) {
                                            <td [title]="getSampleDataValue(row, col)">{{ truncateString(getSampleDataValue(row, col), 30) }}</td>
                                          }
                                        </tr>
                                      }
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            }
                          </div>
                        </ng-template>
                      </mj-accordion-panel>
                    }
                  </div>
                }
              </div>
            </div>
          </div>
        }
          </mj-page-body-interior>
        `,
    styleUrls: ['./system-diagnostics.component.css']
})
export class SystemDiagnosticsComponent extends BaseResourceComponent implements OnInit, OnDestroy, AfterViewInit {
    protected override destroy$ = new Subject<void>();

    // User settings persistence
    private metadata = this.ProviderToUse;
    private userSettingEntity: MJUserSettingEntity | null = null;
    private saveSettingsTimeout: ReturnType<typeof setTimeout> | null = null;
    private settingsLoaded = false;

    // State
    isLoading = false;
    AutoRefresh = false;

    /** @deprecated Use {@link AutoRefresh}. */
    get autoRefresh() {
      return this.AutoRefresh;
    }
    /** @deprecated Use {@link AutoRefresh}. */
    set autoRefresh(value) {
      this.AutoRefresh = value;
    }
    ActiveSection: 'engines' | 'redundant' | 'performance' | 'cache' = 'engines';

    /** @deprecated Use {@link ActiveSection}. */
    get activeSection(): 'engines' | 'redundant' | 'performance' | 'cache' {
      return this.ActiveSection;
    }
    /** @deprecated Use {@link ActiveSection}. */
    set activeSection(value: 'engines' | 'redundant' | 'performance' | 'cache') {
      this.ActiveSection = value;
    }
    LastUpdated = new Date();

    /** @deprecated Use {@link LastUpdated}. */
    get lastUpdated() {
      return this.LastUpdated;
    }
    /** @deprecated Use {@link LastUpdated}. */
    set lastUpdated(value) {
      this.LastUpdated = value;
    }
    IsRefreshingEngines = false;

    /** @deprecated Use {@link IsRefreshingEngines}. */
    get isRefreshingEngines() {
      return this.IsRefreshingEngines;
    }
    /** @deprecated Use {@link IsRefreshingEngines}. */
    set isRefreshingEngines(value) {
      this.IsRefreshingEngines = value;
    }

    // Data
    EngineStats: EngineMemoryStats | null = null;

    /** @deprecated Use {@link EngineStats}. */
    get engineStats(): EngineMemoryStats | null {
      return this.EngineStats;
    }
    /** @deprecated Use {@link EngineStats}. */
    set engineStats(value: EngineMemoryStats | null) {
      this.EngineStats = value;
    }
    Engines: EngineDiagnosticInfo[] = [];

    /** @deprecated Use {@link Engines}. */
    get engines(): EngineDiagnosticInfo[] {
      return this.Engines;
    }
    /** @deprecated Use {@link Engines}. */
    set engines(value: EngineDiagnosticInfo[]) {
      this.Engines = value;
    }
    RedundantLoads: RedundantLoadInfo[] = [];

    /** @deprecated Use {@link RedundantLoads}. */
    get redundantLoads(): RedundantLoadInfo[] {
      return this.RedundantLoads;
    }
    /** @deprecated Use {@link RedundantLoads}. */
    set redundantLoads(value: RedundantLoadInfo[]) {
      this.RedundantLoads = value;
    }

    // Telemetry data
    TelemetrySummary: TelemetrySummary | null = null;

    /** @deprecated Use {@link TelemetrySummary}. */
    get telemetrySummary(): TelemetrySummary | null {
      return this.TelemetrySummary;
    }
    /** @deprecated Use {@link TelemetrySummary}. */
    set telemetrySummary(value: TelemetrySummary | null) {
      this.TelemetrySummary = value;
    }
    TelemetryPatterns: TelemetryPatternDisplay[] = [];

    /** @deprecated Use {@link TelemetryPatterns}. */
    get telemetryPatterns(): TelemetryPatternDisplay[] {
      return this.TelemetryPatterns;
    }
    /** @deprecated Use {@link TelemetryPatterns}. */
    set telemetryPatterns(value: TelemetryPatternDisplay[]) {
      this.TelemetryPatterns = value;
    }
    TelemetryInsights: TelemetryInsightDisplay[] = [];

    /** @deprecated Use {@link TelemetryInsights}. */
    get telemetryInsights(): TelemetryInsightDisplay[] {
      return this.TelemetryInsights;
    }
    /** @deprecated Use {@link TelemetryInsights}. */
    set telemetryInsights(value: TelemetryInsightDisplay[]) {
      this.TelemetryInsights = value;
    }
    TelemetryEnabled = false;

    /** @deprecated Use {@link TelemetryEnabled}. */
    get telemetryEnabled() {
      return this.TelemetryEnabled;
    }
    /** @deprecated Use {@link TelemetryEnabled}. */
    set telemetryEnabled(value) {
      this.TelemetryEnabled = value;
    }
    CategoriesWithData: { name: string; events: number; avgMs: number }[] = [];

    /** @deprecated Use {@link CategoriesWithData}. */
    get categoriesWithData(): { name: string; events: number; avgMs: number }[] {
      return this.CategoriesWithData;
    }
    /** @deprecated Use {@link CategoriesWithData}. */
    set categoriesWithData(value: { name: string; events: number; avgMs: number }[]) {
      this.CategoriesWithData = value;
    }

    // Telemetry source toggle (client vs server)
    TelemetrySource: 'client' | 'server' = 'client';

    /** @deprecated Use {@link TelemetrySource}. */
    get telemetrySource(): 'client' | 'server' {
      return this.TelemetrySource;
    }
    /** @deprecated Use {@link TelemetrySource}. */
    set telemetrySource(value: 'client' | 'server') {
      this.TelemetrySource = value;
    }
    ServerTelemetryLoading = false;

    /** @deprecated Use {@link ServerTelemetryLoading}. */
    get serverTelemetryLoading() {
      return this.ServerTelemetryLoading;
    }
    /** @deprecated Use {@link ServerTelemetryLoading}. */
    set serverTelemetryLoading(value) {
      this.ServerTelemetryLoading = value;
    }
    ServerTelemetryError: string | null = null;

    /** @deprecated Use {@link ServerTelemetryError}. */
    get serverTelemetryError(): string | null {
      return this.ServerTelemetryError;
    }
    /** @deprecated Use {@link ServerTelemetryError}. */
    set serverTelemetryError(value: string | null) {
      this.ServerTelemetryError = value;
    }
    ServerTelemetryEnabled = false;

    /** @deprecated Use {@link ServerTelemetryEnabled}. */
    get serverTelemetryEnabled() {
      return this.ServerTelemetryEnabled;
    }
    /** @deprecated Use {@link ServerTelemetryEnabled}. */
    set serverTelemetryEnabled(value) {
      this.ServerTelemetryEnabled = value;
    } // Read from server config, not changeable at runtime

    // Timeline data
    TelemetryEvents: TelemetryEventDisplay[] = [];

    /** @deprecated Use {@link TelemetryEvents}. */
    get telemetryEvents(): TelemetryEventDisplay[] {
      return this.TelemetryEvents;
    }
    /** @deprecated Use {@link TelemetryEvents}. */
    set telemetryEvents(value: TelemetryEventDisplay[]) {
      this.TelemetryEvents = value;
    }
    TimelineView: 'insights' | 'timeline' | 'chart' = 'insights';

    /** @deprecated Use {@link TimelineView}. */
    get timelineView(): 'insights' | 'timeline' | 'chart' {
      return this.TimelineView;
    }
    /** @deprecated Use {@link TimelineView}. */
    set timelineView(value: 'insights' | 'timeline' | 'chart') {
      this.TimelineView = value;
    }

    // Performance sub-tabs
    PerfTab: 'monitor' | 'overview' | 'events' | 'patterns' | 'insights' = 'monitor';

    /** @deprecated Use {@link PerfTab}. */
    get perfTab(): 'monitor' | 'overview' | 'events' | 'patterns' | 'insights' {
      return this.PerfTab;
    }
    /** @deprecated Use {@link PerfTab}. */
    set perfTab(value: 'monitor' | 'overview' | 'events' | 'patterns' | 'insights') {
      this.PerfTab = value;
    }

    // D3 Chart reference
    @ViewChild('perfChart', { static: false }) PerfChartRef!: ElementRef<HTMLDivElement>;

    /** @deprecated Use {@link PerfChartRef}. */
    get perfChartRef(): ElementRef<HTMLDivElement> {
      return this.PerfChartRef;
    }
    /** @deprecated Use {@link PerfChartRef}. */
    set perfChartRef(value: ElementRef<HTMLDivElement>) {
      this.PerfChartRef = value;
    }
    private chartInitialized = false;

    // Chart zoom and gap compression state
    ChartZoomLevel = 1;

    /** @deprecated Use {@link ChartZoomLevel}. */
    get chartZoomLevel() {
      return this.ChartZoomLevel;
    }
    /** @deprecated Use {@link ChartZoomLevel}. */
    set chartZoomLevel(value) {
      this.ChartZoomLevel = value;
    }
    ChartGapCompression = true;

    /** @deprecated Use {@link ChartGapCompression}. */
    get chartGapCompression() {
      return this.ChartGapCompression;
    }
    /** @deprecated Use {@link ChartGapCompression}. */
    set chartGapCompression(value) {
      this.ChartGapCompression = value;
    }
    private chartViewportStart = 0;
    private chartViewportEnd = 0;
    private expandedGaps = new Set<number>(); // Track which gaps are expanded

    // Selection-based zoom state
    private isSelecting = false;
    private selectionStartX = 0;
    private selectionRect: d3.Selection<SVGRectElement, unknown, null, undefined> | null = null;
    private chartXScale: d3.ScaleLinear<number, number> | null = null;
    private chartMarginLeft = 50;
    ChartTimeRangeStart: number | null = null;

    /** @deprecated Use {@link ChartTimeRangeStart}. */
    get chartTimeRangeStart(): number | null {
      return this.ChartTimeRangeStart;
    }
    /** @deprecated Use {@link ChartTimeRangeStart}. */
    set chartTimeRangeStart(value: number | null) {
      this.ChartTimeRangeStart = value;
    }  // Currently visible time range start

    // Chart interaction mode: 'pointer' to click events, 'select' for drag-to-zoom, 'pan' for panning
    ChartInteractionMode: 'pointer' | 'select' | 'pan' = 'pointer';

    /** @deprecated Use {@link ChartInteractionMode}. */
    get chartInteractionMode(): 'pointer' | 'select' | 'pan' {
      return this.ChartInteractionMode;
    }
    /** @deprecated Use {@link ChartInteractionMode}. */
    set chartInteractionMode(value: 'pointer' | 'select' | 'pan') {
      this.ChartInteractionMode = value;
    }

    // Store gap segments for inverse mapping (x -> time)
    private chartGapSegments: Array<{ type: 'events' | 'gap'; startTime: number; endTime: number; gapIndex?: number; displayStart: number; displayEnd: number }> = [];
    ChartTimeRangeEnd: number | null = null;

    /** @deprecated Use {@link ChartTimeRangeEnd}. */
    get chartTimeRangeEnd(): number | null {
      return this.ChartTimeRangeEnd;
    }
    /** @deprecated Use {@link ChartTimeRangeEnd}. */
    set chartTimeRangeEnd(value: number | null) {
      this.ChartTimeRangeEnd = value;
    }    // Currently visible time range end

    // Slow queries
    SlowQueries: TelemetryEventDisplay[] = [];

    /** @deprecated Use {@link SlowQueries}. */
    get slowQueries(): TelemetryEventDisplay[] {
      return this.SlowQueries;
    }
    /** @deprecated Use {@link SlowQueries}. */
    set slowQueries(value: TelemetryEventDisplay[]) {
      this.SlowQueries = value;
    }
    SlowQueryThresholdMs = 500;

    /** @deprecated Use {@link SlowQueryThresholdMs}. */
    get slowQueryThresholdMs() {
      return this.SlowQueryThresholdMs;
    }
    /** @deprecated Use {@link SlowQueryThresholdMs}. */
    set slowQueryThresholdMs(value) {
      this.SlowQueryThresholdMs = value;
    }

    // Patterns sorting
    PatternSort: PatternSortConfig = { column: 'count', direction: 'desc' };

    /** @deprecated Use {@link PatternSort}. */
    get patternSort(): PatternSortConfig {
      return this.PatternSort;
    }
    /** @deprecated Use {@link PatternSort}. */
    set patternSort(value: PatternSortConfig) {
      this.PatternSort = value;
    }

    // Search/Filter
    SearchQuery = '';

    /** @deprecated Use {@link SearchQuery}. */
    get searchQuery() {
      return this.SearchQuery;
    }
    /** @deprecated Use {@link SearchQuery}. */
    set searchQuery(value) {
      this.SearchQuery = value;
    }
    CategoryFilter: TelemetryCategory | 'all' = 'all';

    /** @deprecated Use {@link CategoryFilter}. */
    get categoryFilter(): TelemetryCategory | 'all' {
      return this.CategoryFilter;
    }
    /** @deprecated Use {@link CategoryFilter}. */
    set categoryFilter(value: TelemetryCategory | 'all') {
      this.CategoryFilter = value;
    }

    // Store telemetry boot time for relative time calculations (public for template access)
    TelemetryBootTime: number = 0;

    /** @deprecated Use {@link TelemetryBootTime}. */
    get telemetryBootTime(): number {
      return this.TelemetryBootTime;
    }
    /** @deprecated Use {@link TelemetryBootTime}. */
    set telemetryBootTime(value: number) {
      this.TelemetryBootTime = value;
    }

    // Event detail panel state
    EventDetailPanel: EventDetailPanelState = {
        isOpen: false,
        event: null,
        relatedPattern: null
    };

    /** @deprecated Use {@link EventDetailPanel}. */
    get eventDetailPanel(): EventDetailPanelState {
      return this.EventDetailPanel;
    }
    /** @deprecated Use {@link EventDetailPanel}. */
    set eventDetailPanel(value: EventDetailPanelState) {
      this.EventDetailPanel = value;
    }

    // Local Cache data
    CacheStats: CacheStats | null = null;

    /** @deprecated Use {@link CacheStats}. */
    get cacheStats(): CacheStats | null {
      return this.CacheStats;
    }
    /** @deprecated Use {@link CacheStats}. */
    set cacheStats(value: CacheStats | null) {
      this.CacheStats = value;
    }
    CacheEntries: CacheEntryInfo[] = [];

    /** @deprecated Use {@link CacheEntries}. */
    get cacheEntries(): CacheEntryInfo[] {
      return this.CacheEntries;
    }
    /** @deprecated Use {@link CacheEntries}. */
    set cacheEntries(value: CacheEntryInfo[]) {
      this.CacheEntries = value;
    }
    CacheTypeFilter: CacheEntryType | 'all' = 'all';

    /** @deprecated Use {@link CacheTypeFilter}. */
    get cacheTypeFilter(): CacheEntryType | 'all' {
      return this.CacheTypeFilter;
    }
    /** @deprecated Use {@link CacheTypeFilter}. */
    set cacheTypeFilter(value: CacheEntryType | 'all') {
      this.CacheTypeFilter = value;
    }
    CacheInitialized = false;

    /** @deprecated Use {@link CacheInitialized}. */
    get cacheInitialized() {
      return this.CacheInitialized;
    }
    /** @deprecated Use {@link CacheInitialized}. */
    set cacheInitialized(value) {
      this.CacheInitialized = value;
    }
    CacheHitRate = 0;

    /** @deprecated Use {@link CacheHitRate}. */
    get cacheHitRate() {
      return this.CacheHitRate;
    }
    /** @deprecated Use {@link CacheHitRate}. */
    set cacheHitRate(value) {
      this.CacheHitRate = value;
    }

    // Engine detail panel state
    EngineDetailPanel: EngineDetailPanelState = {
        isOpen: false,
        engine: null,
        configItems: [],
        isRefreshing: false
    };

    /** @deprecated Use {@link EngineDetailPanel}. */
    get engineDetailPanel(): EngineDetailPanelState {
      return this.EngineDetailPanel;
    }
    /** @deprecated Use {@link EngineDetailPanel}. */
    set engineDetailPanel(value: EngineDetailPanelState) {
      this.EngineDetailPanel = value;
    }
    IsRefreshingSingleEngine: string | null = null;

    /** @deprecated Use {@link IsRefreshingSingleEngine}. */
    get isRefreshingSingleEngine(): string | null {
      return this.IsRefreshingSingleEngine;
    }
    /** @deprecated Use {@link IsRefreshingSingleEngine}. */
    set isRefreshingSingleEngine(value: string | null) {
      this.IsRefreshingSingleEngine = value;
    }

    constructor(
        private cdr: ChangeDetectorRef,
        private ngZone: NgZone
    ) {
        super();
    }

    async ngOnInit() {
        super.ngOnInit();
        // Load user preferences first
        await this.loadUserPreferences();

        // Apply query params (override preferences if present)
        this.applyQueryParams();

        // Back/forward and deep-link changes arrive via OnQueryParamsChanged below — the shell
        // owns URL sync, so a resource component must never subscribe to Router events itself.
        // (Explorer CACHES and reuses resource components, so a one-shot read in ngOnInit is not
        // enough either: a re-focused tab never re-runs it.)

        this.RefreshData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy() {
        super.ngOnDestroy();
        this.destroy$.next();
        this.destroy$.complete();
        // Clear any pending save timeout
        if (this.saveSettingsTimeout) {
            clearTimeout(this.saveSettingsTimeout);
        }
    }

    ngAfterViewInit() {
        // Render the PerfMon chart if we're on the monitor tab
        // Need a small delay to ensure the DOM is fully ready
        if (this.ActiveSection === 'performance' && this.PerfTab === 'monitor') {
            setTimeout(() => this.RenderPerfChart(), 100);
        }

        // Wire the agent context + read-only client tools (see SAFETY BOUNDARY below).
        this.registerAgentClientTools();
        this.publishAgentContext();
    }

    // ================================================================
    // AI Agent Context & Client Tools
    //
    // 🚨 SAFETY BOUNDARY — READ-ONLY DIAGNOSTIC METRICS ONLY 🚨
    // System Diagnostics is a monitoring surface. The agent context and the
    // client tools registered here are strictly NAVIGATIONAL + READ-ONLY:
    // section/tab switches, refresh, telemetry category filter, and the
    // slow-query display threshold. Destructive maintenance operations that
    // exist on this component (clearTelemetry, clearAllCache, toggleTelemetry,
    // refreshAllEngines) are DELIBERATELY NOT exposed to the agent — they mutate
    // runtime state and must remain human-initiated.
    //
    // Context exposes ONLY read-only diagnostic METRICS + bounded runtime SHAPE
    // names: engine class names, redundantly-loaded entity names, slow-operation
    // labels (op / entity name + duration), telemetry category breakdown, and
    // cache counts/sizes. It NEVER exposes raw telemetry payloads, filter SQL
    // bodies, cache entry VALUES, query results, connection strings, or any
    // secret — no such value is read into the published context. See
    // system-diagnostics-agent-context.ts for the read-only context contract and
    // the no-secret-leak unit test.
    // ================================================================

    /**
     * Publish the current diagnostics state to the AI agent. Re-invoked on every
     * meaningful state change (section/tab switch, data refresh, threshold change)
     * so the agent always sees a fresh, read-only snapshot of the dashboard.
     */
    private publishAgentContext(): void {
        const byType = this.CacheStats?.byType;
        this.navigationService.SetAgentContext(this, BuildSystemDiagnosticsAgentContext({
            // Navigation
            ActiveSection: this.ActiveSection,
            PerfTab: this.PerfTab,
            TelemetrySource: this.TelemetrySource,
            TelemetryEnabled: this.TelemetryEnabled,
            ServerTelemetryEnabled: this.ServerTelemetryEnabled,
            CategoryFilter: this.CategoryFilter,
            SlowQueryThresholdMs: this.SlowQueryThresholdMs,

            // Engines
            EngineCount: this.EngineStats?.totalEngines ?? this.Engines.length,
            LoadedEngineCount: this.Engines.filter(e => e.isLoaded).length,
            TotalMemoryBytes: this.EngineStats?.totalEstimatedMemoryBytes ?? 0,
            TotalMemoryDisplay: this.formatBytes(this.EngineStats?.totalEstimatedMemoryBytes ?? 0),
            EngineNames: this.Engines.map(e => e.className),

            // Redundant loading
            RedundantLoadCount: this.RedundantLoads.length,
            RedundantEntityNames: this.RedundantLoads.map(r => r.entityName),

            // Telemetry aggregates
            TotalEvents: this.TelemetrySummary?.totalEvents ?? 0,
            TotalPatterns: this.TelemetrySummary?.totalPatterns ?? 0,
            TotalInsights: this.TelemetrySummary?.totalInsights ?? 0,
            ActiveEvents: this.TelemetrySummary?.activeEvents ?? 0,
            SlowQueryCount: this.SlowQueries.length,
            SlowOperations: this.SlowQueries.map(q => ({
                Label: q.entityName || q.operation,
                Category: q.category,
                ElapsedMs: Math.round(q.elapsedMs ?? 0),
            })),
            CategoryBreakdown: this.CategoriesWithData.map(c => ({
                Name: c.name,
                Events: c.events,
                AvgMs: Math.round(c.avgMs),
            })),

            // Cache (counts + sizes only — never entry values)
            CacheInitialized: this.CacheInitialized,
            CacheTotalEntries: this.CacheStats?.totalEntries ?? 0,
            CacheTotalSizeBytes: this.CacheStats?.totalSizeBytes ?? 0,
            CacheHits: this.CacheStats?.hits ?? 0,
            CacheMisses: this.CacheStats?.misses ?? 0,
            CacheHitRate: this.CacheHitRate,
            CacheDatasetCount: byType?.dataset?.count ?? 0,
            CacheRunViewCount: byType?.runview?.count ?? 0,
            CacheRunQueryCount: byType?.runquery?.count ?? 0,
        }));
    }

    /**
     * Register the read-only / navigational client tools the agent may invoke.
     * Every Handler is tolerant: it validates input and returns
     * `{ Success: false, ErrorMessage }` rather than throwing.
     */
    private registerAgentClientTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SwitchDiagnosticsSection',
                Description: 'Switch the active System Diagnostics section. Valid sections: engines, redundant, performance, cache.',
                ParameterSchema: { type: 'object', properties: { section: { type: 'string', enum: ['engines', 'redundant', 'performance', 'cache'] } }, required: ['section'] },
                Handler: async (params: Record<string, unknown>) => this.handleSwitchSectionTool(params),
            },
            {
                Name: 'SwitchPerformanceTab',
                Description: 'Switch the active Performance sub-tab. Valid tabs: monitor, overview, events, patterns, insights.',
                ParameterSchema: { type: 'object', properties: { tab: { type: 'string', enum: ['monitor', 'overview', 'events', 'patterns', 'insights'] } }, required: ['tab'] },
                Handler: async (params: Record<string, unknown>) => this.handleSwitchPerfTabTool(params),
            },
            {
                Name: 'RefreshDiagnostics',
                Description: 'Refresh all diagnostics data (engine registry, telemetry, redundant loads). Read-only — does not clear or mutate any state.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleRefreshTool(),
            },
            {
                Name: 'FilterTelemetryByCategory',
                Description: "Filter the performance telemetry view by category. Valid categories: all, RunView, RunQuery, Engine, AI, Cache.",
                ParameterSchema: { type: 'object', properties: { category: { type: 'string', enum: ['all', 'RunView', 'RunQuery', 'Engine', 'AI', 'Cache'] } }, required: ['category'] },
                Handler: async (params: Record<string, unknown>) => this.handleFilterTelemetryTool(params),
            },
            {
                Name: 'SetSlowQueryThreshold',
                Description: 'Set the slow-query display threshold in milliseconds (controls which operations are flagged slow). Read-only display setting.',
                ParameterSchema: { type: 'object', properties: { thresholdMs: { type: 'number', minimum: 0 } }, required: ['thresholdMs'] },
                Handler: async (params: Record<string, unknown>) => this.handleSetSlowQueryThresholdTool(params),
            },
        ]);
    }

    private static readonly DIAGNOSTICS_SECTIONS = VALID_DIAGNOSTICS_SECTIONS;
    private static readonly PERF_TABS = VALID_PERF_TABS;
    private static readonly TELEMETRY_CATEGORIES = VALID_TELEMETRY_CATEGORIES;

    private handleSwitchSectionTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateEnumParam(params?.['section'], SystemDiagnosticsComponent.DIAGNOSTICS_SECTIONS, 'section');
        if (!v.ok) return v.result;
        this.SetActiveSection(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleSwitchPerfTabTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateEnumParam(params?.['tab'], SystemDiagnosticsComponent.PERF_TABS, 'tab');
        if (!v.ok) return v.result;
        this.SetPerfTab(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private async handleRefreshTool(): Promise<{ Success: boolean; ErrorMessage?: string }> {
        try {
            await this.RefreshData();
            this.publishAgentContext();
            return { Success: true };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : 'Refresh failed.' };
        }
    }

    private handleFilterTelemetryTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateEnumParam(params?.['category'], SystemDiagnosticsComponent.TELEMETRY_CATEGORIES, 'category');
        if (!v.ok) return v.result;
        this.SetCategoryFilter(v.value as TelemetryCategory | 'all');
        return { Success: true };
    }

    private handleSetSlowQueryThresholdTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateNonNegativeNumberParam(params?.['thresholdMs'], 'thresholdMs');
        if (!v.ok) return v.result;
        this.SetSlowQueryThreshold(v.value);
        return { Success: true };
    }

    /**
     * Set the slow-query display threshold (ms) and re-derive the slow-query list
     * from the already-loaded telemetry events. Read-only display control — does
     * not refetch or mutate any telemetry data.
     */
    public SetSlowQueryThreshold(thresholdMs: number): void {
        this.SlowQueryThresholdMs = thresholdMs;
        this.SlowQueries = this.TelemetryEvents
            .filter(e => e.elapsedMs !== undefined && e.elapsedMs >= this.SlowQueryThresholdMs)
            .sort((a, b) => (b.elapsedMs || 0) - (a.elapsedMs || 0))
            .slice(0, 20);
        this.cdr.markForCheck();
        this.publishAgentContext();
    }

    SetActiveSection(section: 'engines' | 'redundant' | 'performance' | 'cache'): void {
        this.ActiveSection = section;
        if (section === 'cache') {
            this.RefreshCacheData();
        }
        if (section === 'performance' && this.PerfTab === 'monitor') {
            // Need to wait for DOM to render before chart can be drawn
            setTimeout(() => this.RenderPerfChart(), 50);
        }
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
        this.publishAgentContext();
    }

    /** @deprecated Use {@link SetActiveSection}. */
    setActiveSection(section: 'engines' | 'redundant' | 'performance' | 'cache'): void {
      return this.SetActiveSection(section);
    }

    /**
     * Adapter for `<mj-tab-nav>`'s string-typed `(TabChange)` output.
     * Narrows the emitted key to the typed `activeSection` union before
     * delegating to `setActiveSection`.
     */
    OnSectionTabChange(key: string): void {
        if (key === 'engines' || key === 'redundant' || key === 'performance' || key === 'cache') {
            this.SetActiveSection(key);
        }
    }

    /** @deprecated Use {@link OnSectionTabChange}. */
    onSectionTabChange(key: string): void {
      return this.OnSectionTabChange(key);
    }

    /**
     * L2 section tabs for `<mj-tab-nav>` in the interior chrome's [toolbar] slot.
     * Badges are dynamic (engine count, redundant-load count w/ warning variant,
     * telemetry event count, cache entry count).
     */
    get DiagnosticsTabs(): TabConfig[] {
        return [
            {
                key: 'engines',
                icon: 'fa-solid fa-cogs',
                label: 'Engine Registry',
                badge: this.EngineStats?.totalEngines ?? 0
            },
            {
                key: 'redundant',
                icon: 'fa-solid fa-copy',
                label: 'Redundant Loading',
                badge: this.RedundantLoads.length,
                badgeVariant: this.RedundantLoads.length > 0 ? 'warning' : 'success'
            },
            {
                key: 'performance',
                icon: 'fa-solid fa-chart-line',
                label: 'Performance',
                badge: this.TelemetrySummary?.totalEvents ?? 0
            },
            {
                key: 'cache',
                icon: 'fa-solid fa-database',
                label: 'Local Cache',
                badge: this.CacheStats?.totalEntries ?? 0
            }
        ];
    }

    /** @deprecated Use {@link DiagnosticsTabs}. */
    get diagnosticsTabs(): TabConfig[] {
      return this.DiagnosticsTabs;
    }

    ToggleAutoRefresh(): void {
        if (this.AutoRefresh) {
            // Start auto-refresh interval
            interval(5000)
                .pipe(takeUntil(this.destroy$))
                .subscribe(() => {
                    if (this.AutoRefresh) {
                        this.RefreshData();
                    }
                });
        }
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link ToggleAutoRefresh}. */
    toggleAutoRefresh(): void {
      return this.ToggleAutoRefresh();
    }


    async RefreshData(): Promise<void> {
        this.isLoading = true;
        this.cdr.markForCheck();

        try {
            // Get engine registry stats
            this.EngineStats = BaseEngineRegistry.Instance.GetMemoryStats();

            // Transform to display format
            this.Engines = this.EngineStats.engineStats.map(engine => ({
                className: engine.className,
                isLoaded: engine.isLoaded,
                registeredAt: engine.registeredAt,
                lastLoadedAt: engine.lastLoadedAt,
                estimatedMemoryBytes: engine.estimatedMemoryBytes,
                itemCount: engine.itemCount,
                memoryDisplay: this.formatBytes(engine.estimatedMemoryBytes)
            }));

            // Get redundantly loaded entities
            const redundantMap = BaseEngineRegistry.Instance.GetRedundantlyLoadedEntities();
            this.RedundantLoads = Array.from(redundantMap.entries())
                .map(([entityName, engines]) => ({
                    entityName,
                    engines
                }))
                .sort((a, b) => b.engines.length - a.engines.length);

            // Get telemetry data
            this.refreshTelemetryData();

            this.LastUpdated = new Date();
        } catch (error) {
            console.error('Error refreshing diagnostics data:', error);
        } finally {
            this.isLoading = false;
            this.cdr.markForCheck();
            this.publishAgentContext();
        }
    }

    /** @deprecated Use {@link RefreshData}. */
    async refreshData(): Promise<void> {
      return this.RefreshData();
    }

    private refreshTelemetryData(): void {
        const tm = TelemetryManager.Instance;
        this.TelemetryEnabled = tm.IsEnabled;

        // Get summary stats
        const stats = tm.GetStats();
        this.TelemetrySummary = {
            totalEvents: stats.totalEvents,
            totalPatterns: stats.totalPatterns,
            totalInsights: stats.totalInsights,
            activeEvents: stats.activeEvents,
            byCategory: stats.byCategory
        };

        // Build categories with data for display
        const categoryNames: TelemetryCategory[] = ['RunView', 'RunQuery', 'Engine', 'AI', 'Cache'];
        this.CategoriesWithData = categoryNames
            .filter(cat => stats.byCategory[cat]?.events > 0)
            .map(cat => ({
                name: cat,
                events: stats.byCategory[cat].events,
                avgMs: stats.byCategory[cat].avgMs
            }));

        // Get patterns and apply sorting
        const patterns = tm.GetPatterns({ minCount: 1, sortBy: 'count' });
        this.TelemetryPatterns = this.sortPatterns(patterns.slice(0, 100).map(p => ({
            fingerprint: p.fingerprint,
            category: p.category,
            operation: p.operation,
            entityName: this.getEntityName(p.sampleParams),
            filter: this.GetFilter(p.sampleParams),
            orderBy: this.GetOrderBy(p.sampleParams),
            count: p.count,
            avgElapsedMs: Math.round(p.avgElapsedMs * 100) / 100,
            totalElapsedMs: Math.round(p.totalElapsedMs),
            minElapsedMs: p.minElapsedMs === Infinity ? 0 : Math.round(p.minElapsedMs),
            maxElapsedMs: Math.round(p.maxElapsedMs),
            lastSeen: new Date(p.lastSeen),
            sampleParams: p.sampleParams
        })));

        // Get all events for timeline
        const events = tm.GetEvents({ limit: 200 });
        this.TelemetryEvents = events.map(e => this.eventToDisplay(e));

        // Get slow queries (operations above threshold)
        this.SlowQueries = this.TelemetryEvents
            .filter(e => e.elapsedMs !== undefined && e.elapsedMs >= this.SlowQueryThresholdMs)
            .sort((a, b) => (b.elapsedMs || 0) - (a.elapsedMs || 0))
            .slice(0, 20);

        // Get insights and convert to display format with expansion support
        const insights = tm.GetInsights({ limit: 20 });
        this.TelemetryInsights = insights.map(insight => ({
            ...insight,
            expanded: false,
            relatedEvents: this.getRelatedEventsForInsight(insight)
        }));
    }

    private eventToDisplay(e: TelemetryEvent): TelemetryEventDisplay {
        const unixMs = e.startTime > 1e12 ? e.startTime : TelemetryManager.Instance.TimeOrigin + e.startTime;
        return {
            id: e.id,
            category: e.category,
            operation: e.operation,
            entityName: this.getEntityName(e.params),
            filter: this.GetFilter(e.params),
            startTime: e.startTime,
            endTime: e.endTime,
            elapsedMs: e.elapsedMs,
            timestamp: new Date(unixMs),
            params: e.params
        };
    }

    private getRelatedEventsForInsight(insight: TelemetryInsight): TelemetryEventDisplay[] {
        const tm = TelemetryManager.Instance;
        const events = tm.GetEvents({ limit: 500 });
        return events
            .filter(e => insight.relatedEventIds?.includes(e.id))
            .map(e => this.eventToDisplay(e));
    }

    private sortPatterns(patterns: TelemetryPatternDisplay[]): TelemetryPatternDisplay[] {
        return [...patterns].sort((a, b) => {
            let comparison = 0;
            switch (this.PatternSort.column) {
                case 'category':
                    comparison = a.category.localeCompare(b.category);
                    break;
                case 'operation':
                    comparison = a.operation.localeCompare(b.operation);
                    break;
                case 'entity':
                    comparison = (a.entityName || '').localeCompare(b.entityName || '');
                    break;
                case 'count':
                    comparison = a.count - b.count;
                    break;
                case 'avgMs':
                    comparison = a.avgElapsedMs - b.avgElapsedMs;
                    break;
                case 'totalMs':
                    comparison = a.totalElapsedMs - b.totalElapsedMs;
                    break;
            }
            return this.PatternSort.direction === 'asc' ? comparison : -comparison;
        });
    }

    SortPatternsBy(column: PatternSortConfig['column']): void {
        if (this.PatternSort.column === column) {
            // Toggle direction
            this.PatternSort.direction = this.PatternSort.direction === 'asc' ? 'desc' : 'asc';
        } else {
            this.PatternSort.column = column;
            this.PatternSort.direction = 'desc';
        }
        this.TelemetryPatterns = this.sortPatterns(this.TelemetryPatterns);
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link SortPatternsBy}. */
    sortPatternsBy(column: PatternSortConfig['column']): void {
      return this.SortPatternsBy(column);
    }

    GetSortIcon(column: PatternSortConfig['column']): string {
        if (this.PatternSort.column !== column) {
            return 'fa-sort';
        }
        return this.PatternSort.direction === 'asc' ? 'fa-sort-up' : 'fa-sort-down';
    }

    /** @deprecated Use {@link GetSortIcon}. */
    getSortIcon(column: PatternSortConfig['column']): string {
      return this.GetSortIcon(column);
    }

    OnInsightExpandedChange(insight: TelemetryInsightDisplay, expanded: boolean): void {
        insight.expanded = expanded;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnInsightExpandedChange}. */
    onInsightExpandedChange(insight: TelemetryInsightDisplay, expanded: boolean): void {
      return this.OnInsightExpandedChange(insight, expanded);
    }

    SetTimelineView(view: 'insights' | 'timeline' | 'chart'): void {
        this.TimelineView = view;
        if (view === 'chart') {
            // Render chart after view updates
            setTimeout(() => this.RenderPerfChart(), 0);
        }
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link SetTimelineView}. */
    setTimelineView(view: 'insights' | 'timeline' | 'chart'): void {
      return this.SetTimelineView(view);
    }

    SetPerfTab(tab: 'monitor' | 'overview' | 'events' | 'patterns' | 'insights'): void {
        this.PerfTab = tab;
        if (tab === 'monitor') {
            // Render chart after view updates
            setTimeout(() => this.RenderPerfChart(), 0);
        }
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
        this.publishAgentContext();
    }

    /** @deprecated Use {@link SetPerfTab}. */
    setPerfTab(tab: 'monitor' | 'overview' | 'events' | 'patterns' | 'insights'): void {
      return this.SetPerfTab(tab);
    }

    JumpToPatternsByCategory(categoryName: string): void {
        this.PerfTab = 'patterns';
        this.CategoryFilter = categoryName as TelemetryCategory;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link JumpToPatternsByCategory}. */
    jumpToPatternsByCategory(categoryName: string): void {
      return this.JumpToPatternsByCategory(categoryName);
    }

    GetInsightFilter(insight: TelemetryInsightDisplay): string | null {
        // Get filter from first related event
        if (insight.relatedEvents.length > 0) {
            return insight.relatedEvents[0].filter;
        }
        return null;
    }

    /** @deprecated Use {@link GetInsightFilter}. */
    getInsightFilter(insight: TelemetryInsightDisplay): string | null {
      return this.GetInsightFilter(insight);
    }

    GetEventParams(event: TelemetryEventDisplay): Array<{ key: string; value: string }> {
        const params: Array<{ key: string; value: string }> = [];
        if (!event.params) return params;

        // Cast to record for dynamic iteration - params have been validated by type guards
        const paramsRecord = event.params as unknown as Record<string, unknown>;

        // Show important params first
        const priorityKeys = ['EntityName', 'ViewName', 'ViewID', 'QueryName', 'ExtraFilter', 'OrderBy', 'ResultType', 'MaxRows'];
        const shownKeys = new Set<string>();

        // Add priority keys first if they exist
        for (const key of priorityKeys) {
            if (paramsRecord[key] !== undefined && paramsRecord[key] !== null) {
                const value = this.formatParamValue(paramsRecord[key]);
                if (value) {
                    params.push({ key, value });
                    shownKeys.add(key);
                }
            }
        }

        // Add remaining keys
        for (const [key, val] of Object.entries(paramsRecord)) {
            if (!shownKeys.has(key) && !key.startsWith('_')) {
                const value = this.formatParamValue(val);
                if (value) {
                    params.push({ key, value });
                }
            }
        }

        return params;
    }

    /** @deprecated Use {@link GetEventParams}. */
    getEventParams(event: TelemetryEventDisplay): Array<{ key: string; value: string }> {
      return this.GetEventParams(event);
    }

    private formatParamValue(val: unknown): string {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') return val || '(empty)';
        if (typeof val === 'boolean') return val ? 'true' : 'false';
        if (typeof val === 'number') return val.toString();
        if (Array.isArray(val)) return val.join(', ');
        if (typeof val === 'object') return JSON.stringify(val);
        return String(val);
    }

    /**
     * Check if this is a RunView/RunViews operation
     */
    IsRunViewOperation(event: TelemetryEventDisplay): boolean {
        return event.operation === 'ProviderBase.RunView' || event.operation === 'ProviderBase.RunViews';
    }

    /** @deprecated Use {@link IsRunViewOperation}. */
    isRunViewOperation(event: TelemetryEventDisplay): boolean {
      return this.IsRunViewOperation(event);
    }

    /**
     * Check if this is a batch RunViews operation
     */
    IsRunViewsOperation(event: TelemetryEventDisplay): boolean {
        return event.operation === 'ProviderBase.RunViews';
    }

    /** @deprecated Use {@link IsRunViewsOperation}. */
    isRunViewsOperation(event: TelemetryEventDisplay): boolean {
      return this.IsRunViewsOperation(event);
    }

    /**
     * Get entity names for RunViews batch operation (first few for display)
     */
    GetRunViewsEntities(event: TelemetryEventDisplay, maxDisplay: number = 3): string[] {
        if (!event.params || !isBatchRunViewParams(event.params)) return [];
        const entities = event.params.Entities;
        if (!entities || !Array.isArray(entities)) return [];
        return entities.slice(0, maxDisplay);
    }

    /** @deprecated Use {@link GetRunViewsEntities}. */
    getRunViewsEntities(event: TelemetryEventDisplay, maxDisplay: number = 3): string[] {
      return this.GetRunViewsEntities(event, maxDisplay);
    }

    /**
     * Get total entity count for RunViews batch operation
     */
    GetRunViewsEntityCount(event: TelemetryEventDisplay): number {
        if (!event.params || !isBatchRunViewParams(event.params)) return 0;
        return event.params.Entities?.length || 0;
    }

    /** @deprecated Use {@link GetRunViewsEntityCount}. */
    getRunViewsEntityCount(event: TelemetryEventDisplay): number {
      return this.GetRunViewsEntityCount(event);
    }

    /**
     * Check if there are more entities than displayed
     */
    HasMoreEntities(event: TelemetryEventDisplay, maxDisplay: number = 3): boolean {
        return this.GetRunViewsEntityCount(event) > maxDisplay;
    }

    /** @deprecated Use {@link HasMoreEntities}. */
    hasMoreEntities(event: TelemetryEventDisplay, maxDisplay: number = 3): boolean {
      return this.HasMoreEntities(event, maxDisplay);
    }

    /**
     * Check if the event was a cache hit (safe accessor for union type params)
     */
    IsCacheHit(event: TelemetryEventDisplay | { params: TelemetryParamsUnion }): boolean {
        if (!event?.params) return false;
        // Use isSingleRunViewParams or isSingleRunQueryParams to safely access cacheHit
        if (isSingleRunViewParams(event.params)) {
            return event.params.cacheHit === true;
        }
        if (isSingleRunQueryParams(event.params)) {
            return event.params.cacheHit === true;
        }
        // Handle batch RunViews operations - check cacheHits/cacheMisses counts
        if (isBatchRunViewParams(event.params)) {
            const p = event.params as { cacheHits?: number; cacheMisses?: number };
            // Consider it a cache hit if all items were served from cache
            return (p.cacheHits ?? 0) > 0 && (p.cacheMisses ?? 0) === 0;
        }
        return false;
    }

    /** @deprecated Use {@link IsCacheHit}. */
    isCacheHit(event: TelemetryEventDisplay | { params: TelemetryParamsUnion }): boolean {
      return this.IsCacheHit(event);
    }

    /**
     * Get entity name from telemetry params (safe accessor for union type)
     */
    getEntityName(params: TelemetryParamsUnion | undefined): string | null {
        if (!params) return null;
        if (isSingleRunViewParams(params)) {
            return params.EntityName || null;
        }
        if (isSingleRunQueryParams(params)) {
            return params.QueryName || null;
        }
        return null;
    }

    /**
     * Get filter from telemetry params (safe accessor for union type)
     */
    GetFilter(params: TelemetryParamsUnion | undefined): string | null {
        if (!params) return null;
        if (isSingleRunViewParams(params)) {
            return params.ExtraFilter || null;
        }
        return null;
    }

    /** @deprecated Use {@link GetFilter}. */
    getFilter(params: TelemetryParamsUnion | undefined): string | null {
      return this.GetFilter(params);
    }

    /**
     * Get order by from telemetry params (safe accessor for union type)
     */
    GetOrderBy(params: TelemetryParamsUnion | undefined): string | null {
        if (!params) return null;
        if (isSingleRunViewParams(params)) {
            return params.OrderBy || null;
        }
        return null;
    }

    /** @deprecated Use {@link GetOrderBy}. */
    getOrderBy(params: TelemetryParamsUnion | undefined): string | null {
      return this.GetOrderBy(params);
    }

    /**
     * Get RunView parameter pills for display
     */
    GetRunViewPills(event: TelemetryEventDisplay): Array<{ label: string; value: string; type: 'filter' | 'order' | 'result' | 'limit' | 'batch' | 'info' }> {
        const pills: Array<{ label: string; value: string; type: 'filter' | 'order' | 'result' | 'limit' | 'batch' | 'info' }> = [];

        // For batch operations, show batch size
        if (this.IsRunViewsOperation(event) && event.params && isBatchRunViewParams(event.params)) {
            const batchSize = event.params.BatchSize;
            if (batchSize) {
                pills.push({ label: 'Batch', value: String(batchSize), type: 'batch' });
            }
        }

        // For single RunView, show params
        if (!this.IsRunViewsOperation(event) && event.params && isSingleRunViewParams(event.params)) {
            const extraFilter = event.params.ExtraFilter;
            if (extraFilter) {
                pills.push({ label: 'Filter', value: this.TruncateString(extraFilter, 25), type: 'filter' });
            }

            const orderBy = event.params.OrderBy;
            if (orderBy) {
                pills.push({ label: 'Order', value: this.TruncateString(orderBy, 20), type: 'order' });
            }

            const resultType = event.params.ResultType;
            if (resultType && resultType !== 'simple') {
                pills.push({ label: 'Type', value: resultType, type: 'result' });
            }

            const maxRows = event.params.MaxRows;
            if (maxRows && maxRows > 0) {
                pills.push({ label: 'Limit', value: String(maxRows), type: 'limit' });
            }
        }

        return pills;
    }

    /** @deprecated Use {@link GetRunViewPills}. */
    getRunViewPills(event: TelemetryEventDisplay): Array<{ label: string; value: string; type: 'filter' | 'order' | 'result' | 'limit' | 'batch' | 'info' }> {
      return this.GetRunViewPills(event);
    }

    // === Event Detail Panel Methods ===

    OpenEventDetailPanel(event: TelemetryEventDisplay): void {
        // Find related pattern
        const relatedPattern = this.TelemetryPatterns.find(p =>
            p.category === event.category &&
            p.operation === event.operation &&
            p.entityName === event.entityName
        ) || null;

        this.EventDetailPanel = {
            isOpen: true,
            event,
            relatedPattern
        };
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OpenEventDetailPanel}. */
    openEventDetailPanel(event: TelemetryEventDisplay): void {
      return this.OpenEventDetailPanel(event);
    }

    CloseEventDetailPanel(): void {
        this.EventDetailPanel = {
            isOpen: false,
            event: null,
            relatedPattern: null
        };
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link CloseEventDetailPanel}. */
    closeEventDetailPanel(): void {
      return this.CloseEventDetailPanel();
    }

    CopyEventToClipboard(event: TelemetryEventDisplay): void {
        const eventData = {
            id: event.id,
            category: event.category,
            operation: event.operation,
            entityName: event.entityName,
            filter: event.filter,
            startTime: event.startTime,
            endTime: event.endTime,
            elapsedMs: event.elapsedMs,
            timestamp: event.timestamp.toISOString(),
            params: event.params
        };

        navigator.clipboard.writeText(JSON.stringify(eventData, null, 2))
            .then(() => {
                // Could show a toast notification here
                console.log('Event copied to clipboard');
            })
            .catch(err => {
                console.error('Failed to copy event:', err);
            });
    }

    /** @deprecated Use {@link CopyEventToClipboard}. */
    copyEventToClipboard(event: TelemetryEventDisplay): void {
      return this.CopyEventToClipboard(event);
    }

    FilterByEntity(entityName: string | null): void {
        if (!entityName) return;

        this.CloseEventDetailPanel();
        this.SearchQuery = entityName;
        this.PerfTab = 'patterns';
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link FilterByEntity}. */
    filterByEntity(entityName: string | null): void {
      return this.FilterByEntity(entityName);
    }

    ExportTelemetryData(): void {
        const exportData = {
            exportedAt: new Date().toISOString(),
            bootTime: this.TelemetryBootTime,
            summary: this.TelemetrySummary,
            events: this.TelemetryEvents.map(e => ({
                id: e.id,
                category: e.category,
                operation: e.operation,
                entityName: e.entityName,
                filter: e.filter,
                startTime: e.startTime,
                endTime: e.endTime,
                elapsedMs: e.elapsedMs,
                timestamp: e.timestamp.toISOString(),
                params: e.params
            })),
            patterns: this.TelemetryPatterns.map(p => ({
                fingerprint: p.fingerprint,
                category: p.category,
                operation: p.operation,
                entityName: p.entityName,
                filter: p.filter,
                count: p.count,
                avgElapsedMs: p.avgElapsedMs,
                totalElapsedMs: p.totalElapsedMs,
                minElapsedMs: p.minElapsedMs,
                maxElapsedMs: p.maxElapsedMs,
                lastSeen: p.lastSeen.toISOString()
            })),
            insights: this.TelemetryInsights.map(i => ({
                id: i.id,
                category: i.category,
                severity: i.severity,
                title: i.title,
                message: i.message,
                suggestion: i.suggestion,
                entityName: i.entityName,
                timestamp: typeof i.timestamp === 'number' ? new Date(i.timestamp).toISOString() : i.timestamp
            }))
        };

        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `telemetry-export-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    /** @deprecated Use {@link ExportTelemetryData}. */
    exportTelemetryData(): void {
      return this.ExportTelemetryData();
    }

    SetCategoryFilter(category: TelemetryCategory | 'all'): void {
        this.CategoryFilter = category;
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link SetCategoryFilter}. */
    setCategoryFilter(category: TelemetryCategory | 'all'): void {
      return this.SetCategoryFilter(category);
    }

    SetCategoryFilterByName(name: string): void {
        // Cast string to TelemetryCategory since we know it comes from categoriesWithData
        this.CategoryFilter = name as TelemetryCategory;
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link SetCategoryFilterByName}. */
    setCategoryFilterByName(name: string): void {
      return this.SetCategoryFilterByName(name);
    }

    OnSearchChange(): void {
        this.cdr.markForCheck();
        // Debounce URL update for search to avoid too many history changes
        this.updateQueryParamsDebounced();
    }

    /** @deprecated Use {@link OnSearchChange}. */
    onSearchChange(): void {
      return this.OnSearchChange();
    }

    ClearSearch(): void {
        this.SearchQuery = '';
        this.cdr.markForCheck();
        this.updateQueryParams();
    }

    /** @deprecated Use {@link ClearSearch}. */
    clearSearch(): void {
      return this.ClearSearch();
    }

    private searchParamsTimeout: ReturnType<typeof setTimeout> | null = null;

    private updateQueryParamsDebounced(): void {
        if (this.searchParamsTimeout) {
            clearTimeout(this.searchParamsTimeout);
        }
        this.searchParamsTimeout = setTimeout(() => {
            this.updateQueryParams();
        }, 300);
    }

    get FilteredPatterns(): TelemetryPatternDisplay[] {
        let patterns = this.TelemetryPatterns;

        // Apply category filter
        if (this.CategoryFilter !== 'all') {
            patterns = patterns.filter(p => p.category === this.CategoryFilter);
        }

        // Apply search filter
        if (this.SearchQuery.trim()) {
            const query = this.SearchQuery.toLowerCase();
            patterns = patterns.filter(p =>
                p.entityName?.toLowerCase().includes(query) ||
                p.operation.toLowerCase().includes(query) ||
                p.filter?.toLowerCase().includes(query) ||
                p.category.toLowerCase().includes(query)
            );
        }

        return patterns;
    }

    /** @deprecated Use {@link FilteredPatterns}. */
    get filteredPatterns(): TelemetryPatternDisplay[] {
      return this.FilteredPatterns;
    }

    get FilteredEvents(): TelemetryEventDisplay[] {
        let events = this.TelemetryEvents;

        // Apply category filter
        if (this.CategoryFilter !== 'all') {
            events = events.filter(e => e.category === this.CategoryFilter);
        }

        // Apply search filter
        if (this.SearchQuery.trim()) {
            const query = this.SearchQuery.toLowerCase();
            events = events.filter(e =>
                e.entityName?.toLowerCase().includes(query) ||
                e.operation.toLowerCase().includes(query) ||
                e.filter?.toLowerCase().includes(query) ||
                e.category.toLowerCase().includes(query)
            );
        }

        return events;
    }

    /** @deprecated Use {@link FilteredEvents}. */
    get filteredEvents(): TelemetryEventDisplay[] {
      return this.FilteredEvents;
    }

    FormatTimestamp(date: Date): string {
        return date.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            fractionalSecondDigits: 3
        });
    }

    /** @deprecated Use {@link FormatTimestamp}. */
    formatTimestamp(date: Date): string {
      return this.FormatTimestamp(date);
    }

    TruncateString(str: string | null, maxLength: number): string {
        if (!str) return '-';
        if (str.length <= maxLength) return str;
        return str.substring(0, maxLength) + '...';
    }

    /** @deprecated Use {@link TruncateString}. */
    truncateString(str: string | null, maxLength: number): string {
      return this.TruncateString(str, maxLength);
    }

    ToggleTelemetry(): void {
        const tm = TelemetryManager.Instance;
        tm.SetEnabled(!tm.IsEnabled);
        this.TelemetryEnabled = tm.IsEnabled;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ToggleTelemetry}. */
    toggleTelemetry(): void {
      return this.ToggleTelemetry();
    }

    ClearTelemetry(): void {
        // Only client telemetry can be cleared (server telemetry is read-only)
        TelemetryManager.Instance.Clear();
        TelemetryManager.Instance.ClearInsights();
        this.refreshTelemetryData();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ClearTelemetry}. */
    clearTelemetry(): void {
      return this.ClearTelemetry();
    }

    /**
     * Switch between client and server telemetry sources
     */
    SetTelemetrySource(source: 'client' | 'server'): void {
        if (this.TelemetrySource === source) return;

        this.TelemetrySource = source;
        this.ServerTelemetryError = null;

        if (source === 'server') {
            this.loadServerTelemetry();
        } else {
            this.refreshTelemetryData();
        }
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link SetTelemetrySource}. */
    setTelemetrySource(source: 'client' | 'server'): void {
      return this.SetTelemetrySource(source);
    }

    /**
     * Load telemetry data from the server via GraphQL
     */
    private async loadServerTelemetry(): Promise<void> {
        this.ServerTelemetryLoading = true;
        this.ServerTelemetryError = null;
        this.cdr.markForCheck();

        try {
            const gqlProvider = GraphQLDataProvider.Instance;

            // Query for server telemetry settings (read-only, configured via mj.config.cjs)
            const settingsQuery = `
                query GetServerTelemetrySettings {
                    GetServerTelemetrySettings {
                        enabled
                        level
                    }
                }
            `;

            // Query for server telemetry stats
            const statsQuery = `
                query GetServerTelemetryStats {
                    GetServerTelemetryStats {
                        totalEvents
                        totalPatterns
                        totalInsights
                        activeEvents
                        byCategory {
                            category
                            events
                            avgMs
                        }
                    }
                }
            `;

            // Query for server telemetry events
            const eventsQuery = `
                query GetServerTelemetryEvents($filter: TelemetryEventFilterInput) {
                    GetServerTelemetryEvents(filter: $filter) {
                        id
                        category
                        operation
                        fingerprint
                        startTime
                        endTime
                        elapsedMs
                        userId
                        params
                        tags
                        parentEventId
                    }
                }
            `;

            // Query for server telemetry patterns
            const patternsQuery = `
                query GetServerTelemetryPatterns($filter: TelemetryPatternFilterInput) {
                    GetServerTelemetryPatterns(filter: $filter) {
                        fingerprint
                        category
                        operation
                        sampleParams
                        count
                        totalElapsedMs
                        avgElapsedMs
                        minElapsedMs
                        maxElapsedMs
                        firstSeen
                        lastSeen
                    }
                }
            `;

            // Query for server telemetry insights
            const insightsQuery = `
                query GetServerTelemetryInsights($filter: TelemetryInsightFilterInput) {
                    GetServerTelemetryInsights(filter: $filter) {
                        id
                        severity
                        analyzerName
                        category
                        title
                        message
                        suggestion
                        relatedEventIds
                        entityName
                        metadata
                        timestamp
                    }
                }
            `;

            // Execute queries in parallel
            const [settingsResult, statsResult, eventsResult, patternsResult, insightsResult] = await Promise.all([
                gqlProvider.ExecuteGQL(settingsQuery, {}),
                gqlProvider.ExecuteGQL(statsQuery, {}),
                gqlProvider.ExecuteGQL(eventsQuery, { filter: { limit: 200 } }),
                gqlProvider.ExecuteGQL(patternsQuery, { filter: { minCount: 1 } }),
                gqlProvider.ExecuteGQL(insightsQuery, { filter: { limit: 20 } })
            ]);

            // Process settings (read-only status from server config)
            if (settingsResult?.GetServerTelemetrySettings) {
                this.ServerTelemetryEnabled = settingsResult.GetServerTelemetrySettings.enabled;
            }

            // Process stats
            if (statsResult?.GetServerTelemetryStats) {
                const stats = statsResult.GetServerTelemetryStats;
                const byCategory: Record<TelemetryCategory, { events: number; avgMs: number }> = {
                    'RunView': { events: 0, avgMs: 0 },
                    'RunQuery': { events: 0, avgMs: 0 },
                    'Engine': { events: 0, avgMs: 0 },
                    'AI': { events: 0, avgMs: 0 },
                    'Cache': { events: 0, avgMs: 0 },
                    'Coalesce': { events: 0, avgMs: 0 },
                    'Network': { events: 0, avgMs: 0 },
                    'Custom': { events: 0, avgMs: 0 },
                    'Integration': { events: 0, avgMs: 0 }
                };

                for (const cat of stats.byCategory || []) {
                    if (cat.category in byCategory) {
                        byCategory[cat.category as TelemetryCategory] = {
                            events: cat.events,
                            avgMs: cat.avgMs
                        };
                    }
                }

                this.TelemetrySummary = {
                    totalEvents: stats.totalEvents,
                    totalPatterns: stats.totalPatterns,
                    totalInsights: stats.totalInsights,
                    activeEvents: stats.activeEvents,
                    byCategory
                };

                // Build categories with data
                const categoryNames: TelemetryCategory[] = ['RunView', 'RunQuery', 'Engine', 'AI', 'Cache'];
                this.CategoriesWithData = categoryNames
                    .filter(cat => byCategory[cat]?.events > 0)
                    .map(cat => ({
                        name: cat,
                        events: byCategory[cat].events,
                        avgMs: byCategory[cat].avgMs
                    }));
            }

            // Process events
            if (eventsResult?.GetServerTelemetryEvents) {
                this.TelemetryEvents = eventsResult.GetServerTelemetryEvents.map((e: {
                    id: string;
                    category: string;
                    operation: string;
                    startTime: number;
                    endTime?: number;
                    elapsedMs?: number;
                    params: string;
                }) => {
                    const params = e.params ? JSON.parse(e.params) : {};
                    const unixMs = e.startTime > 1e12 ? e.startTime : TelemetryManager.Instance.TimeOrigin + e.startTime;
                    return {
                        id: e.id,
                        category: e.category as TelemetryCategory,
                        operation: e.operation,
                        entityName: params?.EntityName || params?.QueryName || null,
                        filter: params?.ExtraFilter || null,
                        startTime: e.startTime,
                        endTime: e.endTime,
                        elapsedMs: e.elapsedMs,
                        timestamp: new Date(unixMs),
                        params
                    };
                });

                // Update slow queries
                this.SlowQueries = this.TelemetryEvents
                    .filter(e => e.elapsedMs !== undefined && e.elapsedMs >= this.SlowQueryThresholdMs)
                    .sort((a, b) => (b.elapsedMs || 0) - (a.elapsedMs || 0))
                    .slice(0, 20);
            }

            // Process patterns
            if (patternsResult?.GetServerTelemetryPatterns) {
                this.TelemetryPatterns = patternsResult.GetServerTelemetryPatterns.slice(0, 100).map((p: {
                    fingerprint: string;
                    category: string;
                    operation: string;
                    sampleParams: string;
                    count: number;
                    avgElapsedMs: number;
                    totalElapsedMs: number;
                    minElapsedMs: number;
                    maxElapsedMs: number;
                    lastSeen: number;
                }) => {
                    const sampleParams = p.sampleParams ? JSON.parse(p.sampleParams) : {};
                    return {
                        fingerprint: p.fingerprint,
                        category: p.category as TelemetryCategory,
                        operation: p.operation,
                        entityName: sampleParams?.EntityName || sampleParams?.QueryName || null,
                        filter: sampleParams?.ExtraFilter || null,
                        orderBy: sampleParams?.OrderBy || null,
                        count: p.count,
                        avgElapsedMs: Math.round(p.avgElapsedMs * 100) / 100,
                        totalElapsedMs: Math.round(p.totalElapsedMs),
                        minElapsedMs: Math.round(p.minElapsedMs),
                        maxElapsedMs: Math.round(p.maxElapsedMs),
                        lastSeen: new Date(p.lastSeen),
                        sampleParams
                    };
                });
            }

            // Process insights
            if (insightsResult?.GetServerTelemetryInsights) {
                this.TelemetryInsights = insightsResult.GetServerTelemetryInsights.map((i: {
                    id: string;
                    severity: string;
                    analyzerName: string;
                    category: string;
                    title: string;
                    message: string;
                    suggestion: string;
                    relatedEventIds: string[];
                    entityName?: string;
                    metadata?: string;
                    timestamp: number;
                }) => ({
                    id: i.id,
                    severity: i.severity,
                    analyzerName: i.analyzerName,
                    category: i.category,
                    title: i.title,
                    message: i.message,
                    suggestion: i.suggestion,
                    relatedEventIds: i.relatedEventIds || [],
                    entityName: i.entityName,
                    metadata: i.metadata ? JSON.parse(i.metadata) : undefined,
                    timestamp: i.timestamp,
                    expanded: false,
                    relatedEvents: []
                }));
            }

            this.TelemetryEnabled = true; // Server telemetry is available
        } catch (error) {
            console.error('Failed to load server telemetry:', error);
            this.ServerTelemetryError = `Failed to load server telemetry: ${error instanceof Error ? error.message : String(error)}`;
            // Clear data on error
            this.TelemetrySummary = null;
            this.TelemetryEvents = [];
            this.TelemetryPatterns = [];
            this.TelemetryInsights = [];
            this.SlowQueries = [];
        } finally {
            this.ServerTelemetryLoading = false;
            this.cdr.markForCheck();
        }
    }

    GetSeverityClass(severity: string): string {
        switch (severity) {
            case 'info': return 'severity-info';
            case 'warning': return 'severity-warning';
            case 'optimization': return 'severity-optimization';
            default: return '';
        }
    }

    /** @deprecated Use {@link GetSeverityClass}. */
    getSeverityClass(severity: string): string {
      return this.GetSeverityClass(severity);
    }

    GetSeverityIcon(severity: string): string {
        switch (severity) {
            case 'info': return 'fa-info-circle';
            case 'warning': return 'fa-exclamation-triangle';
            case 'optimization': return 'fa-lightbulb';
            default: return 'fa-circle';
        }
    }

    /** @deprecated Use {@link GetSeverityIcon}. */
    getSeverityIcon(severity: string): string {
      return this.GetSeverityIcon(severity);
    }

    async RefreshAllEngines(): Promise<void> {
        this.IsRefreshingEngines = true;
        this.cdr.markForCheck();

        try {
            const count = await BaseEngineRegistry.Instance.RefreshAllEngines();
            console.log(`Refreshed ${count} engines`);
            this.RefreshData();
        } catch (error) {
            console.error('Error refreshing engines:', error);
        } finally {
            this.IsRefreshingEngines = false;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link RefreshAllEngines}. */
    async refreshAllEngines(): Promise<void> {
      return this.RefreshAllEngines();
    }

    formatBytes(bytes: number): string {
        if (bytes === 0) return '0 B';

        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));

        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    FormatTime(date: Date): string {
        return date.toLocaleTimeString();
    }

    /** @deprecated Use {@link FormatTime}. */
    formatTime(date: Date): string {
      return this.FormatTime(date);
    }

    FormatRelativeTime(ms: number): string {
        if (ms < 1000) {
            return `${ms.toFixed(0)}ms`;
        } else if (ms < 60000) {
            return `${(ms / 1000).toFixed(1)}s`;
        } else {
            const mins = Math.floor(ms / 60000);
            const secs = ((ms % 60000) / 1000).toFixed(0);
            return `${mins}m ${secs}s`;
        }
    }

    /** @deprecated Use {@link FormatRelativeTime}. */
    formatRelativeTime(ms: number): string {
      return this.FormatRelativeTime(ms);
    }

    /**
     * Renders a Windows PerfMon-style D3 time series chart
     * Shows performance events over time with duration spikes
     */
    RenderPerfChart(): void {
        if (!this.PerfChartRef?.nativeElement) {
            return;
        }

        const container = this.PerfChartRef.nativeElement;
        const events = this.TelemetryEvents.filter(e => e.elapsedMs !== undefined);

        if (events.length === 0) {
            container.innerHTML = '<div style="color: var(--mj-text-secondary); text-align: center; padding: 100px 20px;">No telemetry events with timing data yet.<br>Navigate around the app to generate performance data.</div>';
            return;
        }

        // Clear previous chart
        container.innerHTML = '';

        // Get dimensions
        const rect = container.getBoundingClientRect();
        const width = rect.width || 800;
        const height = rect.height || 300;
        const margin = { top: 20, right: 30, bottom: 40, left: 50 };
        const innerWidth = width - margin.left - margin.right;
        const innerHeight = height - margin.top - margin.bottom;

        // Calculate boot time (earliest event)
        this.TelemetryBootTime = Math.min(...events.map(e => e.startTime));

        // Prepare data with relative time
        const allChartData = events.map(e => ({
            ...e,
            relativeTime: e.startTime - this.TelemetryBootTime,
            duration: e.elapsedMs || 0
        })).sort((a, b) => a.relativeTime - b.relativeTime);

        // Calculate full time range
        const fullTimeRange = d3.max(allChartData, d => d.relativeTime) || 1000;

        // Determine viewport bounds
        let viewportStart = this.chartViewportStart;
        let viewportEnd = this.chartViewportEnd;

        // If no viewport set or zoom level is 1, show everything
        if (this.ChartZoomLevel <= 1 || (viewportStart === 0 && viewportEnd === 0)) {
            viewportStart = 0;
            viewportEnd = fullTimeRange;
        }

        // Filter data to only include events within the viewport (with some padding for edge visibility)
        const padding = (viewportEnd - viewportStart) * 0.05; // 5% padding
        const chartData = allChartData.filter(d =>
            d.relativeTime >= (viewportStart - padding) &&
            d.relativeTime <= (viewportEnd + padding)
        );

        // If no data in viewport, show a message
        if (chartData.length === 0) {
            container.innerHTML = '<div style="color: var(--mj-text-secondary); text-align: center; padding: 100px 20px;">No events in the current view.<br>Try zooming out or panning to see events.</div>';
            return;
        }

        // Calculate effective width with zoom
        const effectiveWidth = innerWidth * this.ChartZoomLevel;

        // Create SVG with potential scroll for zoomed view
        const svg = d3.select(container)
            .append('svg')
            .attr('width', Math.max(width, effectiveWidth + margin.left + margin.right))
            .attr('height', height);

        const g = svg.append('g')
            .attr('transform', `translate(${margin.left},${margin.top})`);

        // Handle gap compression
        let xScale: d3.ScaleLinear<number, number>;
        let gapSegments: Array<{ type: 'events' | 'gap'; startTime: number; endTime: number; gapIndex?: number; displayStart: number; displayEnd: number }> = [];

        if (this.ChartGapCompression && chartData.length > 1) {
            // Identify gaps and create compressed scale
            const segments = this.identifyGaps(chartData, 5000); // 5 second threshold
            const compressedGapWidth = 30; // Fixed width for compressed gaps

            // Calculate total display width needed
            let currentX = 0;
            for (const segment of segments) {
                const segmentDuration = segment.endTime - segment.startTime;

                if (segment.type === 'gap') {
                    const isExpanded = segment.gapIndex !== undefined && this.expandedGaps.has(segment.gapIndex);
                    const gapWidth = isExpanded ? (segmentDuration / (d3.max(chartData, d => d.relativeTime) || 1000)) * effectiveWidth : compressedGapWidth;

                    gapSegments.push({
                        ...segment,
                        displayStart: currentX,
                        displayEnd: currentX + gapWidth
                    });
                    currentX += gapWidth;
                } else {
                    // Event segments get proportional width
                    const proportionalWidth = (segmentDuration / (d3.max(chartData, d => d.relativeTime) || 1000)) * effectiveWidth;
                    const segmentWidth = Math.max(proportionalWidth, 50); // Minimum width for visibility

                    gapSegments.push({
                        ...segment,
                        displayStart: currentX,
                        displayEnd: currentX + segmentWidth
                    });
                    currentX += segmentWidth;
                }
            }

            // Create custom scale function based on segments
            const totalDisplayWidth = currentX;
            const baseScale = d3.scaleLinear()
                .domain([0, d3.max(chartData, d => d.relativeTime) || 1000])
                .range([0, Math.min(totalDisplayWidth, effectiveWidth)]);

            // Store gap segments for inverse mapping
            this.chartGapSegments = gapSegments;

            // Create a custom mapping function for segment-based positioning
            const mapTimeToX = (time: number): number => {
                // Find which segment this time falls into
                for (const seg of gapSegments) {
                    if (time >= seg.startTime && time <= seg.endTime) {
                        if (seg.type === 'gap') {
                            const isExpanded = seg.gapIndex !== undefined && this.expandedGaps.has(seg.gapIndex);
                            if (isExpanded) {
                                // Linear interpolation within expanded gap
                                const ratio = (time - seg.startTime) / (seg.endTime - seg.startTime);
                                return seg.displayStart + ratio * (seg.displayEnd - seg.displayStart);
                            }
                            // Compressed gap - map to center
                            return seg.displayStart + (seg.displayEnd - seg.displayStart) / 2;
                        } else {
                            // Event segment - linear interpolation
                            const ratio = (time - seg.startTime) / Math.max(seg.endTime - seg.startTime, 1);
                            return seg.displayStart + ratio * (seg.displayEnd - seg.displayStart);
                        }
                    }
                }
                return baseScale(time);
            };

            // Create inverse mapping function for x -> time (used by selection brush)
            const mapXToTime = (x: number): number => {
                // Find which segment this x position falls into
                for (const seg of gapSegments) {
                    if (x >= seg.displayStart && x <= seg.displayEnd) {
                        if (seg.type === 'gap') {
                            const isExpanded = seg.gapIndex !== undefined && this.expandedGaps.has(seg.gapIndex);
                            if (isExpanded) {
                                // Linear interpolation within expanded gap
                                const displayRange = seg.displayEnd - seg.displayStart;
                                if (displayRange <= 0) return seg.startTime;
                                const ratio = (x - seg.displayStart) / displayRange;
                                return seg.startTime + ratio * (seg.endTime - seg.startTime);
                            }
                            // Compressed gap - return start time (the gap itself has no meaningful selection)
                            return seg.startTime;
                        } else {
                            // Event segment - linear interpolation
                            const displayRange = seg.displayEnd - seg.displayStart;
                            if (displayRange <= 0) return seg.startTime;
                            const ratio = (x - seg.displayStart) / displayRange;
                            return seg.startTime + ratio * (seg.endTime - seg.startTime);
                        }
                    }
                }
                return baseScale.invert(x);
            };

            // Use base scale but override the call behavior via a proxy-like wrapper
            xScale = Object.assign(
                (time: number) => mapTimeToX(time),
                {
                    domain: baseScale.domain.bind(baseScale),
                    range: () => [0, Math.min(totalDisplayWidth, effectiveWidth)] as [number, number],
                    ticks: baseScale.ticks.bind(baseScale),
                    tickFormat: baseScale.tickFormat.bind(baseScale),
                    nice: baseScale.nice.bind(baseScale),
                    copy: baseScale.copy.bind(baseScale),
                    invert: mapXToTime, // Use our custom inverse function!
                    clamp: baseScale.clamp.bind(baseScale),
                    unknown: baseScale.unknown.bind(baseScale),
                    interpolate: baseScale.interpolate.bind(baseScale),
                    rangeRound: baseScale.rangeRound.bind(baseScale)
                }
            ) as unknown as d3.ScaleLinear<number, number>;

            // Draw gap indicators
            for (const seg of gapSegments) {
                if (seg.type === 'gap' && seg.gapIndex !== undefined) {
                    const isExpanded = this.expandedGaps.has(seg.gapIndex);
                    if (!isExpanded) {
                        this.drawGapIndicator(
                            g,
                            seg.displayStart,
                            seg.displayEnd - seg.displayStart,
                            innerHeight,
                            seg.endTime - seg.startTime,
                            seg.gapIndex
                        );
                    }
                }
            }
        } else {
            // Standard linear scale - clear gap segments
            this.chartGapSegments = [];
            // Use viewport bounds for domain when zoomed
            xScale = d3.scaleLinear()
                .domain([viewportStart, viewportEnd])
                .range([0, innerWidth]); // Use innerWidth, not effectiveWidth for proper fit
        }

        // Calculate Y-scale from VISIBLE data only (not all data)
        const visibleMaxDuration = d3.max(chartData, d => d.duration) || 100;
        const yScale = d3.scaleLinear()
            .domain([0, visibleMaxDuration * 1.1]) // Add 10% padding at top
            .range([innerHeight, 0])
            .nice();

        // Draw grid lines
        this.drawGridLines(g, xScale, yScale, effectiveWidth, innerHeight);

        // Draw axes
        this.drawAxes(g, xScale, yScale, innerHeight);

        // Color mapping for categories
        const categoryColors: Record<string, string> = {
            'RunView': '#00bcd4',
            'RunQuery': '#e040fb',
            'Engine': '#00ff88',
            'AI': '#ff9800',
            'Cache': '#f06292',
            'Network': '#26a69a',
            'Custom': '#78909c'
        };

        // Draw area fill for each category (like PerfMon background)
        const categories = [...new Set(chartData.map(d => d.category))];
        categories.forEach(category => {
            const categoryData = chartData.filter(d => d.category === category);
            if (categoryData.length > 1) {
                this.drawCategoryArea(g, categoryData, xScale, yScale, innerHeight, categoryColors[category] || '#78909c');
            }
        });

        // Draw event points
        this.drawEventPoints(g, chartData, xScale, yScale, categoryColors, container);

        // Draw threshold line for slow queries
        this.drawThresholdLine(g, yScale, effectiveWidth, this.SlowQueryThresholdMs);

        // Add selection brush for drag-to-zoom and pan
        this.addSelectionBrush(svg, g, xScale, innerHeight, margin, allChartData, fullTimeRange);

        // Store scale and dimensions for selection calculations
        this.chartXScale = xScale;
        this.chartMarginLeft = margin.left;

        this.chartInitialized = true;
    }

    /** @deprecated Use {@link RenderPerfChart}. */
    renderPerfChart(): void {
      return this.RenderPerfChart();
    }

    private drawGridLines(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        xScale: d3.ScaleLinear<number, number>,
        yScale: d3.ScaleLinear<number, number>,
        width: number,
        height: number
    ): void {
        // Horizontal grid lines
        const yTicks = yScale.ticks(5);
        g.selectAll('.grid-line-h')
            .data(yTicks)
            .enter()
            .append('line')
            .attr('class', 'grid-line')
            .attr('x1', 0)
            .attr('x2', width)
            .attr('y1', d => yScale(d))
            .attr('y2', d => yScale(d))
            .attr('stroke', '#333')
            .attr('stroke-dasharray', '2,2');

        // Vertical grid lines
        const xTicks = xScale.ticks(10);
        g.selectAll('.grid-line-v')
            .data(xTicks)
            .enter()
            .append('line')
            .attr('class', 'grid-line')
            .attr('x1', d => xScale(d))
            .attr('x2', d => xScale(d))
            .attr('y1', 0)
            .attr('y2', height)
            .attr('stroke', '#333')
            .attr('stroke-dasharray', '2,2');
    }

    private drawAxes(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        xScale: d3.ScaleLinear<number, number>,
        yScale: d3.ScaleLinear<number, number>,
        height: number
    ): void {
        // X axis with better time formatting
        const xDomain = xScale.domain();
        const timeRange = xDomain[1] - xDomain[0];

        // Choose appropriate number of ticks based on range
        const numTicks = Math.min(10, Math.max(5, Math.floor(timeRange / 1000)));

        const xAxis = d3.axisBottom(xScale)
            .ticks(numTicks)
            .tickFormat(d => this.formatAxisTime(d as number));

        const xAxisGroup = g.append('g')
            .attr('transform', `translate(0,${height})`)
            .call(xAxis)
            .attr('class', 'axis-line');

        xAxisGroup.selectAll('text')
            .attr('class', 'axis-text')
            .attr('fill', '#888')
            .attr('font-size', '11px');

        // X axis label
        xAxisGroup.append('text')
            .attr('class', 'axis-label')
            .attr('x', xScale.range()[1] / 2)
            .attr('y', 35)
            .attr('fill', '#666')
            .attr('font-size', '11px')
            .attr('text-anchor', 'middle')
            .text('Time since process start');

        // Y axis with proper duration formatting
        const yMax = yScale.domain()[1];
        const yAxis = d3.axisLeft(yScale)
            .ticks(6)
            .tickFormat(d => this.formatAxisDuration(d as number, yMax));

        const yAxisGroup = g.append('g')
            .call(yAxis)
            .attr('class', 'axis-line');

        yAxisGroup.selectAll('text')
            .attr('class', 'axis-text')
            .attr('fill', '#888')
            .attr('font-size', '11px');

        // Y axis label
        yAxisGroup.append('text')
            .attr('class', 'axis-label')
            .attr('transform', 'rotate(-90)')
            .attr('x', -height / 2)
            .attr('y', -40)
            .attr('fill', '#666')
            .attr('font-size', '11px')
            .attr('text-anchor', 'middle')
            .text('Duration');
    }

    /**
     * Format time for axis labels - shows relative time since process start
     */
    private formatAxisTime(ms: number): string {
        if (ms < 1000) {
            return `${Math.round(ms)}ms`;
        } else if (ms < 60000) {
            const secs = ms / 1000;
            return secs % 1 === 0 ? `${secs}s` : `${secs.toFixed(1)}s`;
        } else if (ms < 3600000) {
            const mins = Math.floor(ms / 60000);
            const secs = Math.floor((ms % 60000) / 1000);
            return secs > 0 ? `${mins}m${secs}s` : `${mins}m`;
        } else {
            const hours = Math.floor(ms / 3600000);
            const mins = Math.floor((ms % 3600000) / 60000);
            return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
        }
    }

    /**
     * Format duration for Y axis labels
     */
    private formatAxisDuration(ms: number, maxValue: number): string {
        // If max is >= 1000ms, show in seconds for values >= 1000
        if (maxValue >= 1000 && ms >= 1000) {
            return `${(ms / 1000).toFixed(1)}s`;
        }
        return `${Math.round(ms)}ms`;
    }

    private drawCategoryArea(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        data: Array<{ relativeTime: number; duration: number }>,
        xScale: d3.ScaleLinear<number, number>,
        yScale: d3.ScaleLinear<number, number>,
        height: number,
        color: string
    ): void {
        const area = d3.area<{ relativeTime: number; duration: number }>()
            .x(d => xScale(d.relativeTime))
            .y0(height)
            .y1(d => yScale(d.duration))
            .curve(d3.curveMonotoneX);

        g.append('path')
            .datum(data)
            .attr('class', 'area-fill')
            .attr('d', area)
            .attr('fill', color)
            .attr('opacity', 0.1);

        // Line on top
        const line = d3.line<{ relativeTime: number; duration: number }>()
            .x(d => xScale(d.relativeTime))
            .y(d => yScale(d.duration))
            .curve(d3.curveMonotoneX);

        g.append('path')
            .datum(data)
            .attr('class', 'line-path')
            .attr('d', line)
            .attr('stroke', color)
            .attr('fill', 'none')
            .attr('stroke-width', 1.5)
            .attr('opacity', 0.6);
    }

    private drawEventPoints(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        data: Array<TelemetryEventDisplay & { relativeTime: number; duration: number }>,
        xScale: d3.ScaleLinear<number, number>,
        yScale: d3.ScaleLinear<number, number>,
        categoryColors: Record<string, string>,
        container: HTMLDivElement
    ): void {
        // Create tooltip
        const tooltip = g.append('g')
            .attr('class', 'tooltip')
            .style('display', 'none');

        tooltip.append('rect')
            .attr('class', 'tooltip-bg')
            .attr('fill', 'rgba(0, 0, 0, 0.9)')
            .attr('rx', 4);

        const tooltipText = tooltip.append('text')
            .attr('class', 'tooltip-text')
            .attr('fill', '#fff')
            .attr('font-size', '11px')
            .attr('font-family', 'monospace');

        // Split data into cached and non-cached events
        const nonCachedData = data.filter(d => !this.IsCacheHit(d));
        const cachedData = data.filter(d => this.IsCacheHit(d));

        // Helper to show tooltip
        const showTooltip = (event: MouseEvent, d: TelemetryEventDisplay & { relativeTime: number; duration: number }) => {
            // Update tooltip content
            const isCached = this.IsCacheHit(d);
            const lines = [
                `${d.category}: ${d.operation}`,
                d.entityName ? `Entity: ${d.entityName}` : null,
                `Duration: ${d.duration.toFixed(0)}ms`,
                isCached ? '⚡ CACHED' : null,
                `Time: +${this.FormatRelativeTime(d.relativeTime)}`
            ].filter(Boolean);

            tooltipText.selectAll('tspan').remove();
            lines.forEach((line, i) => {
                tooltipText.append('tspan')
                    .attr('x', 8)
                    .attr('dy', i === 0 ? '1.2em' : '1.4em')
                    .text(line as string);
            });

            // Size tooltip background
            const textBBox = (tooltipText.node() as SVGTextElement).getBBox();
            tooltip.select('.tooltip-bg')
                .attr('width', textBBox.width + 16)
                .attr('height', textBBox.height + 12)
                .attr('y', textBBox.y - 6);

            // Position tooltip
            const x = xScale(d.relativeTime);
            const y = yScale(d.duration);
            const tooltipWidth = textBBox.width + 16;

            // Flip tooltip if too close to right edge
            const translateX = x + tooltipWidth + 20 > (container.clientWidth - 80) ? x - tooltipWidth - 10 : x + 10;
            tooltip.attr('transform', `translate(${translateX},${y - 20})`);
            tooltip.style('display', 'block');
        };

        const hideTooltip = () => {
            tooltip.style('display', 'none');
        };

        // Draw circles for non-cached events
        g.selectAll('.event-point-circle')
            .data(nonCachedData)
            .enter()
            .append('circle')
            .attr('class', 'event-point event-point-circle')
            .attr('cx', d => xScale(d.relativeTime))
            .attr('cy', d => yScale(d.duration))
            .attr('r', d => d.duration >= this.SlowQueryThresholdMs ? 5 : 3)
            .attr('fill', d => categoryColors[d.category] || '#78909c')
            .attr('stroke', d => d.duration >= this.SlowQueryThresholdMs ? '#ff5252' : 'none')
            .attr('stroke-width', 2)
            .style('cursor', 'pointer')
            .on('mouseenter', (event: MouseEvent, d) => {
                const target = event.target as SVGCircleElement;
                d3.select(target).attr('r', 7);
                showTooltip(event, d);
            })
            .on('mouseleave', (event: MouseEvent, d) => {
                const target = event.target as SVGCircleElement;
                d3.select(target).attr('r', d.duration >= this.SlowQueryThresholdMs ? 5 : 3);
                hideTooltip();
            })
            .on('click', (_event: MouseEvent, d) => {
                // Open detail panel for this event
                this.ngZone.run(() => {
                    this.OpenEventDetailPanel(d);
                });
            });

        // Draw bolt symbols for cached events
        // SVG path for a lightning bolt shape
        const boltPath = 'M-3,-6 L1,-6 L0,-1 L4,-1 L-2,6 L0,1 L-4,1 Z';

        g.selectAll('.event-point-bolt')
            .data(cachedData)
            .enter()
            .append('path')
            .attr('class', 'event-point event-point-bolt')
            .attr('d', boltPath)
            .attr('transform', d => `translate(${xScale(d.relativeTime)},${yScale(d.duration)}) scale(${d.duration >= this.SlowQueryThresholdMs ? 1.3 : 1})`)
            .attr('fill', '#f59e0b')
            .attr('stroke', d => d.duration >= this.SlowQueryThresholdMs ? '#ff5252' : categoryColors[d.category] || '#78909c')
            .attr('stroke-width', 1.5)
            .style('cursor', 'pointer')
            .style('filter', 'drop-shadow(0 0 2px rgba(245, 158, 11, 0.5))')
            .on('mouseenter', (event: MouseEvent, d) => {
                const target = event.target as SVGPathElement;
                d3.select(target)
                    .attr('transform', `translate(${xScale(d.relativeTime)},${yScale(d.duration)}) scale(1.5)`)
                    .style('filter', 'drop-shadow(0 0 4px rgba(245, 158, 11, 0.8))');
                showTooltip(event, d);
            })
            .on('mouseleave', (event: MouseEvent, d) => {
                const target = event.target as SVGPathElement;
                d3.select(target)
                    .attr('transform', `translate(${xScale(d.relativeTime)},${yScale(d.duration)}) scale(${d.duration >= this.SlowQueryThresholdMs ? 1.3 : 1})`)
                    .style('filter', 'drop-shadow(0 0 2px rgba(245, 158, 11, 0.5))');
                hideTooltip();
            })
            .on('click', (_event: MouseEvent, d) => {
                // Open detail panel for this event
                this.ngZone.run(() => {
                    this.OpenEventDetailPanel(d);
                });
            });
    }

    private drawThresholdLine(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        yScale: d3.ScaleLinear<number, number>,
        width: number,
        threshold: number
    ): void {
        const yPos = yScale(threshold);

        // Only draw if threshold is within visible range
        if (yPos > 0 && yPos < yScale.range()[0]) {
            g.append('line')
                .attr('x1', 0)
                .attr('x2', width)
                .attr('y1', yPos)
                .attr('y2', yPos)
                .attr('stroke', '#ff5252')
                .attr('stroke-width', 1)
                .attr('stroke-dasharray', '5,3')
                .attr('opacity', 0.7);

            g.append('text')
                .attr('x', width - 5)
                .attr('y', yPos - 5)
                .attr('text-anchor', 'end')
                .attr('fill', '#ff5252')
                .attr('font-size', '10px')
                .text(`Slow (>${threshold}ms)`);
        }
    }

    // === Chart Zoom and Gap Compression Methods ===

    /**
     * Zoom the chart in or out
     */
    ZoomPerfChart(direction: 'in' | 'out'): void {
        const zoomFactor = 1.5;
        if (direction === 'in') {
            this.ChartZoomLevel = Math.min(this.ChartZoomLevel * zoomFactor, 100); // Allow up to 100x zoom
        } else {
            this.ChartZoomLevel = Math.max(this.ChartZoomLevel / zoomFactor, 0.25); // Allow zoom out to 25%
        }
        this.RenderPerfChart();
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link ZoomPerfChart}. */
    zoomPerfChart(direction: 'in' | 'out'): void {
      return this.ZoomPerfChart(direction);
    }

    /**
     * Reset chart zoom to default
     */
    ResetPerfChartZoom(): void {
        this.ChartZoomLevel = 1;
        this.chartViewportStart = 0;
        this.chartViewportEnd = 0;
        this.ChartTimeRangeStart = null;
        this.ChartTimeRangeEnd = null;
        this.expandedGaps.clear();
        this.RenderPerfChart();
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link ResetPerfChartZoom}. */
    resetPerfChartZoom(): void {
      return this.ResetPerfChartZoom();
    }

    /**
     * Handle gap compression toggle
     */
    OnGapCompressionChange(): void {
        this.expandedGaps.clear();
        this.RenderPerfChart();
        this.cdr.markForCheck();
        this.saveUserPreferencesDebounced();
    }

    /** @deprecated Use {@link OnGapCompressionChange}. */
    onGapCompressionChange(): void {
      return this.OnGapCompressionChange();
    }

    /**
     * Set chart interaction mode (select for drag-to-zoom, pan for click-to-view)
     */
    SetChartInteractionMode(mode: 'pointer' | 'select' | 'pan'): void {
        this.ChartInteractionMode = mode;
        this.RenderPerfChart(); // Re-render to update cursor and behavior
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link SetChartInteractionMode}. */
    setChartInteractionMode(mode: 'pointer' | 'select' | 'pan'): void {
      return this.SetChartInteractionMode(mode);
    }

    /**
     * Returns the appropriate cursor style based on the current chart interaction mode
     */
    private getChartCursor(): string {
        switch (this.ChartInteractionMode) {
            case 'pointer':
                return 'default';
            case 'select':
                return 'crosshair';
            case 'pan':
                return 'grab';
            default:
                return 'default';
        }
    }

    /**
     * Returns whether the overlay should intercept pointer events based on the current mode
     */
    private getOverlayPointerEvents(): string {
        // In pointer mode, let events pass through to the data points
        // In select/pan mode, the overlay needs to capture events
        return this.ChartInteractionMode === 'pointer' ? 'none' : 'all';
    }

    /**
     * Identifies gaps in the data where there's no activity
     * Returns segments with their type (events or gap)
     */
    private identifyGaps(
        events: Array<{ relativeTime: number; duration: number }>,
        gapThresholdMs: number = 5000
    ): Array<{ type: 'events' | 'gap'; startTime: number; endTime: number; gapIndex?: number; events?: typeof events }> {
        if (events.length === 0) return [];

        const segments: Array<{ type: 'events' | 'gap'; startTime: number; endTime: number; gapIndex?: number; events?: typeof events }> = [];
        let gapIndex = 0;

        // Sort events by time
        const sortedEvents = [...events].sort((a, b) => a.relativeTime - b.relativeTime);

        let currentSegmentStart = sortedEvents[0].relativeTime;
        let currentSegmentEvents: typeof events = [];
        let lastEventTime = sortedEvents[0].relativeTime;

        for (let i = 0; i < sortedEvents.length; i++) {
            const event = sortedEvents[i];
            const timeSinceLastEvent = event.relativeTime - lastEventTime;

            if (timeSinceLastEvent > gapThresholdMs && currentSegmentEvents.length > 0) {
                // Close current event segment
                segments.push({
                    type: 'events',
                    startTime: currentSegmentStart,
                    endTime: lastEventTime,
                    events: currentSegmentEvents
                });

                // Add gap segment
                segments.push({
                    type: 'gap',
                    startTime: lastEventTime,
                    endTime: event.relativeTime,
                    gapIndex: gapIndex++
                });

                // Start new segment
                currentSegmentStart = event.relativeTime;
                currentSegmentEvents = [event];
            } else {
                currentSegmentEvents.push(event);
            }

            lastEventTime = event.relativeTime;
        }

        // Close final segment
        if (currentSegmentEvents.length > 0) {
            segments.push({
                type: 'events',
                startTime: currentSegmentStart,
                endTime: lastEventTime,
                events: currentSegmentEvents
            });
        }

        return segments;
    }

    /**
     * Draws a compressed gap indicator
     */
    private drawGapIndicator(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        x: number,
        width: number,
        height: number,
        gapDurationMs: number,
        gapIndex: number
    ): void {
        const isExpanded = this.expandedGaps.has(gapIndex);

        // Draw striped background
        const pattern = g.append('defs')
            .append('pattern')
            .attr('id', `gap-pattern-${gapIndex}`)
            .attr('patternUnits', 'userSpaceOnUse')
            .attr('width', 8)
            .attr('height', 8)
            .attr('patternTransform', 'rotate(45)');

        pattern.append('rect')
            .attr('width', 8)
            .attr('height', 8)
            .attr('fill', '#f5f5f5');

        pattern.append('line')
            .attr('x1', 0)
            .attr('y1', 0)
            .attr('x2', 0)
            .attr('y2', 8)
            .attr('stroke', '#e0e0e0')
            .attr('stroke-width', 4);

        // Gap rectangle
        const gapRect = g.append('rect')
            .attr('x', x)
            .attr('y', 0)
            .attr('width', width)
            .attr('height', height)
            .attr('fill', `url(#gap-pattern-${gapIndex})`)
            .attr('stroke', '#ccc')
            .attr('stroke-width', 1)
            .attr('stroke-dasharray', '4,2')
            .style('cursor', 'pointer');

        // Vertical text showing gap duration
        const gapText = this.FormatRelativeTime(gapDurationMs);
        const textG = g.append('g')
            .attr('transform', `translate(${x + width / 2}, ${height / 2})`)
            .style('pointer-events', 'none');

        textG.append('text')
            .attr('transform', 'rotate(-90)')
            .attr('text-anchor', 'middle')
            .attr('fill', '#888')
            .attr('font-size', '10px')
            .attr('font-weight', '500')
            .text(`${gapText} gap`);

        // Click handler to expand/collapse
        gapRect.on('click', () => {
            this.ngZone.run(() => {
                if (this.expandedGaps.has(gapIndex)) {
                    this.expandedGaps.delete(gapIndex);
                } else {
                    this.expandedGaps.add(gapIndex);
                }
                this.RenderPerfChart();
            });
        });
    }

    /**
     * Adds a drag-to-select brush overlay for zooming into a time range
     * Only active when chartInteractionMode is 'select'
     */
    private addSelectionBrush(
        svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        xScale: d3.ScaleLinear<number, number>,
        innerHeight: number,
        _margin: { top: number; right: number; bottom: number; left: number },
        allChartData: Array<{ relativeTime: number; duration: number }>,
        fullTimeRange: number
    ): void {
        // Create a transparent overlay for mouse events
        // Cursor and pointer-events depend on interaction mode
        const overlay = g.append('rect')
            .attr('class', 'selection-overlay')
            .attr('width', xScale.range()[1])
            .attr('height', innerHeight)
            .attr('fill', 'transparent')
            .style('cursor', this.getChartCursor())
            .style('pointer-events', this.getOverlayPointerEvents());

        // Selection rectangle (initially hidden) - only used in select mode
        const selectionRect = g.append('rect')
            .attr('class', 'selection-rect')
            .attr('fill', 'rgba(0, 255, 136, 0.15)')
            .attr('stroke', '#00ff88')
            .attr('stroke-width', 1)
            .attr('stroke-dasharray', '4,2')
            .style('display', 'none');

        let startX = 0;
        let isDragging = false;
        let isPanning = false;
        let panStartX = 0;
        let panStartViewportStart = 0;

        // Store the inverse scale function for mapping x back to time
        const getTimeFromX = (x: number): number => {
            // For gap-compressed scales, we need to use invert if available
            if (typeof xScale.invert === 'function') {
                return xScale.invert(x);
            }
            // Fallback: linear interpolation
            const domain = xScale.domain();
            const range = xScale.range();
            const ratio = (x - range[0]) / (range[1] - range[0]);
            return domain[0] + ratio * (domain[1] - domain[0]);
        };

        overlay.on('mousedown', (event: MouseEvent) => {
            if (this.ChartInteractionMode === 'select') {
                // Selection mode - drag to zoom
                isDragging = true;
                this.isSelecting = true;
                const [x] = d3.pointer(event, overlay.node());
                startX = Math.max(0, Math.min(x, xScale.range()[1]));
                this.selectionStartX = startX;

                selectionRect
                    .attr('x', startX)
                    .attr('y', 0)
                    .attr('width', 0)
                    .attr('height', innerHeight)
                    .style('display', 'block');
            } else if (this.ChartInteractionMode === 'pan') {
                // Pan mode - drag to pan
                isPanning = true;
                const [x] = d3.pointer(event, overlay.node());
                panStartX = x;
                panStartViewportStart = this.chartViewportStart;
                overlay.style('cursor', 'grabbing');
            }
        });

        svg.on('mousemove', (event: MouseEvent) => {
            if (isDragging && this.ChartInteractionMode === 'select') {
                const [x] = d3.pointer(event, g.node());
                const currentX = Math.max(0, Math.min(x, xScale.range()[1]));

                const rectX = Math.min(startX, currentX);
                const rectWidth = Math.abs(currentX - startX);

                selectionRect
                    .attr('x', rectX)
                    .attr('width', rectWidth);
            } else if (isPanning && this.ChartInteractionMode === 'pan') {
                const [x] = d3.pointer(event, g.node());
                const deltaX = x - panStartX;

                // Convert pixel delta to time delta
                const pixelsPerMs = xScale.range()[1] / ((xScale.domain()[1] - xScale.domain()[0]) || 1);
                const timeDelta = -deltaX / pixelsPerMs; // Negative because dragging right should move viewport left

                // Calculate new viewport position using the full time range
                const viewportSize = (this.chartViewportEnd - this.chartViewportStart) || fullTimeRange / this.ChartZoomLevel;

                let newStart = panStartViewportStart + timeDelta;
                // Clamp to valid range
                newStart = Math.max(0, Math.min(newStart, fullTimeRange - viewportSize));

                this.chartViewportStart = newStart;
                this.chartViewportEnd = newStart + viewportSize;

                // Re-render chart with new viewport
                this.ngZone.run(() => {
                    this.RenderPerfChart();
                });
            }
        });

        svg.on('mouseup', (event: MouseEvent) => {
            if (isDragging && this.ChartInteractionMode === 'select') {
                isDragging = false;
                this.isSelecting = false;

                const [x] = d3.pointer(event, g.node());
                const endX = Math.max(0, Math.min(x, xScale.range()[1]));

                selectionRect.style('display', 'none');

                // Only zoom if selection is significant (> 20 pixels)
                const selectionWidth = Math.abs(endX - startX);
                if (selectionWidth > 20) {
                    const startTime = getTimeFromX(Math.min(startX, endX));
                    const endTime = getTimeFromX(Math.max(startX, endX));

                    this.ngZone.run(() => {
                        this.zoomToTimeRange(startTime, endTime, allChartData);
                    });
                }
            } else if (isPanning) {
                isPanning = false;
                overlay.style('cursor', 'grab');
            }
        });

        // Cancel selection/pan on mouse leave
        svg.on('mouseleave', () => {
            if (isDragging) {
                isDragging = false;
                this.isSelecting = false;
                selectionRect.style('display', 'none');
            }
            if (isPanning) {
                isPanning = false;
                overlay.style('cursor', 'grab');
            }
        });
    }

    /**
     * Zooms the chart to show only events within the specified time range
     */
    private zoomToTimeRange(
        startTime: number,
        endTime: number,
        allData: Array<{ relativeTime: number; duration: number }>
    ): void {
        // Store the time range for filtering
        this.ChartTimeRangeStart = startTime;
        this.ChartTimeRangeEnd = endTime;

        // Calculate zoom level based on selection
        const fullRange = (d3.max(allData, d => d.relativeTime) || 1000) - (d3.min(allData, d => d.relativeTime) || 0);
        const selectedRange = endTime - startTime;
        const newZoomLevel = fullRange / Math.max(selectedRange, 10); // Allow very fine selections (down to 10ms)

        this.ChartZoomLevel = Math.min(Math.max(newZoomLevel, 1), 100); // Allow up to 100x zoom
        this.chartViewportStart = startTime;
        this.chartViewportEnd = endTime;

        this.RenderPerfChart();
        this.cdr.markForCheck();
    }

    // === Local Cache Methods ===

    /**
     * Refreshes cache data from LocalCacheManager
     */
    RefreshCacheData(): void {
        const lcm = LocalCacheManager.Instance;
        this.CacheInitialized = lcm.IsInitialized;

        if (this.CacheInitialized) {
            this.CacheStats = lcm.GetStats();
            this.CacheEntries = lcm.GetAllEntries();
            this.CacheHitRate = lcm.GetHitRate();
        } else {
            this.CacheStats = null;
            this.CacheEntries = [];
            this.CacheHitRate = 0;
        }

        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link RefreshCacheData}. */
    refreshCacheData(): void {
      return this.RefreshCacheData();
    }

    /**
     * Getter for filtered cache entries based on type filter
     */
    get FilteredCacheEntries(): CacheEntryInfo[] {
        if (this.CacheTypeFilter === 'all') {
            return this.CacheEntries;
        }
        return this.CacheEntries.filter(e => e.type === this.CacheTypeFilter);
    }

    /** @deprecated Use {@link FilteredCacheEntries}. */
    get filteredCacheEntries(): CacheEntryInfo[] {
      return this.FilteredCacheEntries;
    }

    /**
     * Sets the cache type filter
     */
    SetCacheTypeFilter(type: CacheEntryType | 'all'): void {
        this.CacheTypeFilter = type;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link SetCacheTypeFilter}. */
    setCacheTypeFilter(type: CacheEntryType | 'all'): void {
      return this.SetCacheTypeFilter(type);
    }

    /**
     * Clears all cache entries
     */
    async ClearAllCache(): Promise<void> {
        const lcm = LocalCacheManager.Instance;
        if (lcm.IsInitialized) {
            await lcm.ClearAll();
            this.RefreshCacheData();
        }
    }

    /** @deprecated Use {@link ClearAllCache}. */
    async clearAllCache(): Promise<void> {
      return this.ClearAllCache();
    }

    /**
     * Invalidates a single cache entry
     */
    async InvalidateCacheEntry(entry: CacheEntryInfo): Promise<void> {
        const lcm = LocalCacheManager.Instance;
        if (!lcm.IsInitialized) return;

        // Remove based on type
        if (entry.type === 'runview' && entry.fingerprint) {
            await lcm.InvalidateRunViewResult(entry.fingerprint);
        } else if (entry.type === 'dataset') {
            // For datasets, we need to call ClearDataset with proper params
            // Since we don't have the full params, use the key directly
            // This is a simplified approach - in production you'd want more robust handling
            await lcm.InvalidateRunViewResult(entry.key);
        } else if (entry.type === 'runquery' && entry.fingerprint) {
            await lcm.InvalidateRunViewResult(entry.fingerprint);
        }

        this.RefreshCacheData();
    }

    /** @deprecated Use {@link InvalidateCacheEntry}. */
    async invalidateCacheEntry(entry: CacheEntryInfo): Promise<void> {
      return this.InvalidateCacheEntry(entry);
    }

    /**
     * Formats a cache timestamp (unix ms) to display string
     */
    FormatCacheTimestamp(timestamp: number): string {
        const date = new Date(timestamp);
        return date.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }

    /** @deprecated Use {@link FormatCacheTimestamp}. */
    formatCacheTimestamp(timestamp: number): string {
      return this.FormatCacheTimestamp(timestamp);
    }

    // === Engine Detail Panel Methods ===

    /**
     * Refresh a single engine
     */
    async RefreshSingleEngine(engine: EngineDiagnosticInfo, event: Event): Promise<void> {
        event.stopPropagation();
        this.IsRefreshingSingleEngine = engine.className;
        this.cdr.markForCheck();

        try {
            const engineInstance = BaseEngineRegistry.Instance.GetEngine<{ RefreshAllItems: () => Promise<void> }>(engine.className);
            if (engineInstance && typeof engineInstance.RefreshAllItems === 'function') {
                await engineInstance.RefreshAllItems();
                console.log(`Refreshed engine: ${engine.className}`);
            }
            this.RefreshData();
        } catch (error) {
            console.error(`Error refreshing engine ${engine.className}:`, error);
        } finally {
            this.IsRefreshingSingleEngine = null;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link RefreshSingleEngine}. */
    async refreshSingleEngine(engine: EngineDiagnosticInfo, event: Event): Promise<void> {
      return this.RefreshSingleEngine(engine, event);
    }

    /**
     * Opens the engine detail panel for a specific engine
     */
    OpenEngineDetailPanel(engine: EngineDiagnosticInfo): void {
        const configItems = this.getEngineConfigItems(engine.className);

        this.EngineDetailPanel = {
            isOpen: true,
            engine,
            configItems,
            isRefreshing: false
        };
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OpenEngineDetailPanel}. */
    openEngineDetailPanel(engine: EngineDiagnosticInfo): void {
      return this.OpenEngineDetailPanel(engine);
    }

    /**
     * Closes the engine detail panel
     */
    CloseEngineDetailPanel(): void {
        this.EngineDetailPanel = {
            isOpen: false,
            engine: null,
            configItems: [],
            isRefreshing: false
        };
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link CloseEngineDetailPanel}. */
    closeEngineDetailPanel(): void {
      return this.CloseEngineDetailPanel();
    }

    /**
     * Refreshes the engine shown in the detail panel
     */
    async RefreshEngineInDetailPanel(): Promise<void> {
        if (!this.EngineDetailPanel.engine) return;

        this.EngineDetailPanel.isRefreshing = true;
        this.cdr.markForCheck();

        try {
            const engineInstance = BaseEngineRegistry.Instance.GetEngine<{ RefreshAllItems: () => Promise<void> }>(
                this.EngineDetailPanel.engine.className
            );
            if (engineInstance && typeof engineInstance.RefreshAllItems === 'function') {
                await engineInstance.RefreshAllItems();
            }

            // Refresh the data and reopen panel with updated info
            await this.RefreshData();

            // Update the panel with refreshed data
            const updatedEngine = this.Engines.find(e => e.className === this.EngineDetailPanel.engine?.className);
            if (updatedEngine) {
                this.EngineDetailPanel.engine = updatedEngine;
                this.EngineDetailPanel.configItems = this.getEngineConfigItems(updatedEngine.className);
            }
        } catch (error) {
            console.error('Error refreshing engine in detail panel:', error);
        } finally {
            this.EngineDetailPanel.isRefreshing = false;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link RefreshEngineInDetailPanel}. */
    async refreshEngineInDetailPanel(): Promise<void> {
      return this.RefreshEngineInDetailPanel();
    }

    /**
     * Gets config items for an engine by examining its Configs property
     */
    private getEngineConfigItems(className: string): EngineConfigItemDisplay[] {
        const engineInstance = BaseEngineRegistry.Instance.GetEngine<{
            Configs?: Array<{
                Type: 'entity' | 'dataset';
                PropertyName: string;
                EntityName?: string;
                DatasetName?: string;
                Filter?: string;
                OrderBy?: string;
            }>;
        }>(className);

        if (!engineInstance || !engineInstance.Configs) {
            return [];
        }

        const engineObj = engineInstance as Record<string, unknown>;
        const items: EngineConfigItemDisplay[] = [];

        // Get load health data from DataMapEntries (if available)
        const dataMapEntries = (engineObj as { DataMapEntries?: ReadonlyMap<string, { loadedSuccessfully: boolean; errorMessage?: string }> }).DataMapEntries;

        for (const config of engineInstance.Configs) {
            const propValue = engineObj[config.PropertyName];
            const dataArray = Array.isArray(propValue) ? propValue : [];
            const estimatedBytes = this.estimateArrayMemory(dataArray);
            const initialPageSize = 10;
            const initialData = dataArray.slice(0, initialPageSize);

            // Look up load health from _dataMap
            const healthEntry = dataMapEntries?.get(config.PropertyName);

            items.push({
                propertyName: config.PropertyName,
                type: config.Type || 'entity',
                entityName: config.EntityName,
                datasetName: config.DatasetName,
                filter: config.Filter,
                orderBy: config.OrderBy,
                itemCount: dataArray.length,
                estimatedMemoryBytes: estimatedBytes,
                memoryDisplay: this.formatBytes(estimatedBytes),
                sampleData: dataArray, // Store all data for paging
                expanded: false,
                loadedSuccessfully: healthEntry?.loadedSuccessfully ?? true,
                errorMessage: healthEntry?.errorMessage,
                // Paging support
                displayedData: initialData,
                allDataLoaded: dataArray.length <= initialPageSize,
                isLoadingMore: false,
                currentPage: 1,
                pageSize: initialPageSize
            });
        }

        return items.sort((a, b) => b.itemCount - a.itemCount);
    }

    /**
     * Estimates memory for an array of objects
     */
    private estimateArrayMemory(arr: unknown[]): number {
        if (arr.length === 0) return 0;

        // Sample first item to estimate size
        const sample = arr[0];
        let bytesPerItem = 100; // default

        if (sample && typeof sample === 'object') {
            try {
                // For MJ entity objects, use GetAll() to get just the data values
                // This avoids serializing the massive metadata/prototype chain
                const sampleObj = sample as { GetAll?: () => Record<string, unknown> };
                const dataToSerialize = sampleObj.GetAll ? sampleObj.GetAll() : sample;
                const json = JSON.stringify(dataToSerialize);
                bytesPerItem = json.length * 2; // UTF-16
            } catch {
                bytesPerItem = 500;
            }
        }

        return arr.length * bytesPerItem;
    }

    /**
     * Toggle expansion of a config item
     */
    OnConfigItemExpandedChange(item: EngineConfigItemDisplay, expanded: boolean): void {
        item.expanded = expanded;
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link OnConfigItemExpandedChange}. */
    onConfigItemExpandedChange(item: EngineConfigItemDisplay, expanded: boolean): void {
      return this.OnConfigItemExpandedChange(item, expanded);
    }

    /**
     * Get column names for sample data display
     */
    GetSampleDataColumns(item: EngineConfigItemDisplay): string[] {
        if (item.sampleData.length === 0) return [];

        const sample = item.sampleData[0];
        if (!sample || typeof sample !== 'object') return [];

        // For BaseEntity objects, try to get key properties
        const obj = sample as Record<string, unknown>;

        // Check if it's a BaseEntity with GetAll method
        if ('GetAll' in obj && typeof obj.GetAll === 'function') {
            const allData = (obj as { GetAll: () => Record<string, unknown> }).GetAll();
            // Return priority columns first
            const priorityKeys = ['ID', 'Name', 'Description', 'Code', 'Status', 'Type'];
            const availableKeys = Object.keys(allData);
            const result: string[] = [];

            for (const key of priorityKeys) {
                if (availableKeys.includes(key)) {
                    result.push(key);
                }
            }

            // Add remaining keys up to 6 total
            for (const key of availableKeys) {
                if (!result.includes(key) && result.length < 6 && !key.startsWith('_')) {
                    result.push(key);
                }
            }

            return result;
        }

        // For plain objects
        const keys = Object.keys(obj).filter(k => !k.startsWith('_'));
        return keys.slice(0, 6);
    }

    /** @deprecated Use {@link GetSampleDataColumns}. */
    getSampleDataColumns(item: EngineConfigItemDisplay): string[] {
      return this.GetSampleDataColumns(item);
    }

    /**
     * Get a value from sample data for display
     */
    GetSampleDataValue(row: unknown, column: string): string {
        if (!row || typeof row !== 'object') return '';

        const obj = row as Record<string, unknown>;

        // For BaseEntity objects, use GetAll
        if ('GetAll' in obj && typeof obj.GetAll === 'function') {
            const allData = (obj as { GetAll: () => Record<string, unknown> }).GetAll();
            const value = allData[column];
            return this.formatValueForDisplay(value);
        }

        // For plain objects
        const value = obj[column];
        return this.formatValueForDisplay(value);
    }

    /** @deprecated Use {@link GetSampleDataValue}. */
    getSampleDataValue(row: unknown, column: string): string {
      return this.GetSampleDataValue(row, column);
    }

    /**
     * Format a value for display in sample data table
     */
    private formatValueForDisplay(value: unknown): string {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string') return value;
        if (typeof value === 'number') return value.toString();
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        if (value instanceof Date) return value.toLocaleDateString();
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    }

    /**
     * Load more data for a config item (paging)
     */
    LoadMoreData(item: EngineConfigItemDisplay): void {
        if (item.isLoadingMore || item.allDataLoaded) return;

        item.isLoadingMore = true;
        this.cdr.markForCheck();

        // Simulate async loading (data is already in memory)
        setTimeout(() => {
            const nextPage = item.currentPage + 1;
            const startIndex = item.currentPage * item.pageSize;
            const endIndex = startIndex + item.pageSize;
            const newData = item.sampleData.slice(startIndex, endIndex);

            item.displayedData = [...item.displayedData, ...newData];
            item.currentPage = nextPage;
            item.allDataLoaded = item.displayedData.length >= item.sampleData.length;
            item.isLoadingMore = false;
            this.cdr.markForCheck();
        }, 100);
    }

    /** @deprecated Use {@link LoadMoreData}. */
    loadMoreData(item: EngineConfigItemDisplay): void {
      return this.LoadMoreData(item);
    }

    /**
     * Load all remaining data for a config item
     */
    LoadAllData(item: EngineConfigItemDisplay): void {
        if (item.isLoadingMore || item.allDataLoaded) return;

        item.isLoadingMore = true;
        this.cdr.markForCheck();

        // Simulate async loading (data is already in memory)
        setTimeout(() => {
            item.displayedData = [...item.sampleData];
            item.allDataLoaded = true;
            item.isLoadingMore = false;
            this.cdr.markForCheck();
        }, 100);
    }

    /** @deprecated Use {@link LoadAllData}. */
    loadAllData(item: EngineConfigItemDisplay): void {
      return this.LoadAllData(item);
    }

    /**
     * Get the record ID from a row (for opening entity records)
     */
    GetRecordId(row: unknown): string | null {
        if (!row || typeof row !== 'object') return null;

        const obj = row as Record<string, unknown>;

        // For BaseEntity objects, use the ID property
        if ('ID' in obj) {
            return String(obj.ID);
        }

        // Try GetAll for BaseEntity
        if ('GetAll' in obj && typeof obj.GetAll === 'function') {
            const allData = (obj as { GetAll: () => Record<string, unknown> }).GetAll();
            if ('ID' in allData) {
                return String(allData.ID);
            }
        }

        return null;
    }

    /** @deprecated Use {@link GetRecordId}. */
    getRecordId(row: unknown): string | null {
      return this.GetRecordId(row);
    }

    /**
     * Open an entity record using NavigationService
     */
    OpenEntityRecord(entityName: string, row: unknown): void {
        const recordId = this.GetRecordId(row);
        if (!recordId || !entityName) return;

        // Any entity can be opened here, so resolve the key column from metadata rather than assuming ID
        const compositeKey = CompositeKey.FromURLSegment(this.ProviderToUse.EntityByName(entityName), recordId);

        this.navigationService.OpenEntityRecord(entityName, compositeKey);
    }

    /** @deprecated Use {@link OpenEntityRecord}. */
    openEntityRecord(entityName: string, row: unknown): void {
      return this.OpenEntityRecord(entityName, row);
    }

    /**
     * Open an entity in the explorer (placeholder - would need routing integration)
     */
    OpenEntityInExplorer(entityName: string): void {
        // This would integrate with the app's navigation/routing system
        // For now, just log and could be extended to emit an event or use router
        console.log(`Would open entity in explorer: ${entityName}`);
        // Could emit an event or use router:
        // this.router.navigate(['/entities', entityName]);
    }

    /** @deprecated Use {@link OpenEntityInExplorer}. */
    openEntityInExplorer(entityName: string): void {
      return this.OpenEntityInExplorer(entityName);
    }

    // === Deep Linking via Query Parameters ===

    /**
     * Back/forward, deep link, or Home-pin restore. The framework calls this whenever the tab's
     * query params change after initial load — the replacement for a `route.queryParams`
     * subscription, which desyncs from the shell's cached-component lifecycle.
     */
    protected override OnQueryParamsChanged(_params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (this.settingsLoaded) this.applyQueryParams();
    }

    /**
     * Apply query parameters to component state (deep linking support)
     * Query params take precedence over saved preferences
     */
    private applyQueryParams(): void {
        const params = this.GetQueryParams();

        // Section: ?section=engines|redundant|performance|cache
        if (params['section']) {
            const section = params['section'] as string;
            if (['engines', 'redundant', 'performance', 'cache'].includes(section)) {
                this.ActiveSection = section as 'engines' | 'redundant' | 'performance' | 'cache';
            }
        }

        // Performance tab: ?tab=monitor|overview|events|patterns|insights
        if (params['tab']) {
            const tab = params['tab'] as string;
            if (['monitor', 'overview', 'events', 'patterns', 'insights'].includes(tab)) {
                this.PerfTab = tab as 'monitor' | 'overview' | 'events' | 'patterns' | 'insights';
            }
        }

        // Telemetry source: ?source=client|server
        if (params['source']) {
            const source = params['source'] as string;
            if (['client', 'server'].includes(source)) {
                this.TelemetrySource = source as 'client' | 'server';
            }
        }

        // Category filter: ?category=all|data|api|render|...
        if (params['category']) {
            const category = params['category'] as string;
            if (category === 'all') {
                this.CategoryFilter = 'all';
            } else {
                this.CategoryFilter = category as TelemetryCategory;
            }
        }

        // Search query: ?search=...
        if (params['search']) {
            this.SearchQuery = params['search'] as string;
        }

        // KPI cards collapsed: ?kpi=collapsed|expanded
        this.cdr.markForCheck();
    }

    /**
     * Update query parameters to reflect current state (for deep linking)
     * Uses NavigationService for proper URL management that respects app-scoped routes.
     */
    private updateQueryParams(): void {
        const queryParams: Record<string, string | null> = {
            section: this.ActiveSection !== 'engines' ? this.ActiveSection : null,
            tab: this.PerfTab !== 'monitor' ? this.PerfTab : null,
            source: this.TelemetrySource !== 'client' ? this.TelemetrySource : null,
            category: this.CategoryFilter !== 'all' ? this.CategoryFilter : null,
            search: this.SearchQuery.trim() || null
        };

        this.UpdateQueryParams(queryParams);
    }

    // === User Preferences Persistence ===

    /**
     * Load user preferences from MJ: User Settings entity using UserInfoEngine for cached access
     */
    private async loadUserPreferences(): Promise<void> {
        try {
            const userId = this.metadata.CurrentUser?.ID;
            if (!userId) {
                this.settingsLoaded = true;
                return;
            }

            const engine = UserInfoEngine.Instance;

            // Find setting from cached user settings
            const setting = engine.UserSettings.find(s => s.Setting === SYSTEM_DIAGNOSTICS_SETTINGS_KEY);

            if (setting) {
                this.userSettingEntity = setting;
                if (this.userSettingEntity.Value) {
                    const prefs = JSON.parse(this.userSettingEntity.Value) as Partial<SystemDiagnosticsUserPreferences>;
                    this.applyUserPreferences(prefs);
                }
            }

            this.settingsLoaded = true;
        } catch (error) {
            console.warn('Failed to load user preferences:', error);
            this.settingsLoaded = true;
        }
    }

    /**
     * Apply loaded user preferences to component state
     */
    private applyUserPreferences(prefs: Partial<SystemDiagnosticsUserPreferences>): void {
        if (prefs.activeSection !== undefined) this.ActiveSection = prefs.activeSection;
        if (prefs.perfTab !== undefined) this.PerfTab = prefs.perfTab;
        if (prefs.telemetrySource !== undefined) this.TelemetrySource = prefs.telemetrySource;
        if (prefs.categoryFilter !== undefined) this.CategoryFilter = prefs.categoryFilter;
        if (prefs.chartZoomLevel !== undefined) this.ChartZoomLevel = prefs.chartZoomLevel;
        if (prefs.chartGapCompression !== undefined) this.ChartGapCompression = prefs.chartGapCompression;
        if (prefs.autoRefresh !== undefined) this.AutoRefresh = prefs.autoRefresh;
        this.cdr.markForCheck();
    }

    /**
     * Get current preferences as an object
     */
    private getCurrentPreferences(): SystemDiagnosticsUserPreferences {
        return {
            activeSection: this.ActiveSection,
            perfTab: this.PerfTab,
            telemetrySource: this.TelemetrySource,
            categoryFilter: this.CategoryFilter,
            chartZoomLevel: this.ChartZoomLevel,
            chartGapCompression: this.ChartGapCompression,
            autoRefresh: this.AutoRefresh
        };
    }

    /**
     * Debounced save of user preferences (500ms delay)
     * Also updates query params for deep linking
     */
    private saveUserPreferencesDebounced(): void {
        if (!this.settingsLoaded) return; // Don't save until we've loaded

        // Update query params immediately for deep linking
        this.updateQueryParams();

        if (this.saveSettingsTimeout) {
            clearTimeout(this.saveSettingsTimeout);
        }

        this.saveSettingsTimeout = setTimeout(() => {
            this.saveUserPreferences();
        }, 500);
    }

    /**
     * Save user preferences to MJ: User Settings entity using UserInfoEngine for cached lookup
     */
    private async saveUserPreferences(): Promise<void> {
        try {
            const userId = this.metadata.CurrentUser?.ID;
            if (!userId) return;

            // Find existing setting from cached user settings if not already loaded
            if (!this.userSettingEntity) {
                const engine = UserInfoEngine.Instance;
                const setting = engine.UserSettings.find(s => s.Setting === SYSTEM_DIAGNOSTICS_SETTINGS_KEY);

                if (setting) {
                    this.userSettingEntity = setting;
                } else {
                    this.userSettingEntity = await this.metadata.GetEntityObject<MJUserSettingEntity>('MJ: User Settings');
                    this.userSettingEntity.UserID = userId;
                    this.userSettingEntity.Setting = SYSTEM_DIAGNOSTICS_SETTINGS_KEY;
                }
            }

            // Save the preferences as JSON
            this.userSettingEntity.Value = JSON.stringify(this.getCurrentPreferences());
            await this.userSettingEntity.Save();
        } catch (error) {
            console.warn('Failed to save user preferences:', error);
        }
    }

    // === BaseResourceComponent Required Methods ===

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'System Diagnostics';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-stethoscope';
    }
}
