import {
    Component,
    Input,
    Output,
    EventEmitter,
    OnInit,
    OnChanges,
    OnDestroy,
    SimpleChanges,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    ElementRef,
    TemplateRef,
    ViewChild,
    inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
    GraphLayoutEngine,
    type GraphEdgeInput,
    type GraphNodeInput,
} from '@memberjunction/display-core';
import * as d3 from 'd3';
import { GraphIdMap, GraphIdsEqual, NormalizeGraphId } from '../utils/graph-id.util';
import type {
    GraphNode,
    GraphEdge,
    GraphLayoutMode,
    GraphNodeCategory,
    GraphCategoryConfig,
    GraphViewportTransform,
    GraphPhysicsConfig,
    GraphGroundingItem,
    GraphViewState,
    GraphNodeTemplateContext,
} from '../models/graph-models';
import {
    BeforeNodeSelectEventArgs,
    NodeSelectedEventArgs,
    BeforeEdgeSelectEventArgs,
    EdgeSelectedEventArgs,
    BeforeHopExpandEventArgs,
    HopExpandedEventArgs,
    BeforeLayoutChangeEventArgs,
    LayoutChangedEventArgs,
    BeforeNodeNavigateEventArgs,
    NodeNavigatedEventArgs,
    ViewportTransformEventArgs,
    BeforeNodeActionEventArgs,
    NodeActionEventArgs,
    BeforeCategoryFilterEventArgs,
    GraphNodeActionKind,
} from '../events/graph-events';

export const DEFAULT_GRAPH_CATEGORIES: GraphCategoryConfig[] = [
    { Category: 'person', Label: 'Person', Color: '#10b981', IconClass: 'fa-solid fa-user' },
    { Category: 'organization', Label: 'Organization', Color: '#38bdf8', IconClass: 'fa-solid fa-building' },
    { Category: 'committee', Label: 'Committee', Color: '#8b5cf6', IconClass: 'fa-solid fa-landmark' },
    { Category: 'account', Label: 'Holding / Account', Color: '#f59e0b', IconClass: 'fa-solid fa-building-flag' },
    { Category: 'asset', Label: 'Asset', Color: '#ec4899', IconClass: 'fa-solid fa-gem' },
    { Category: 'group', Label: 'Group', Color: '#06b6d4', IconClass: 'fa-solid fa-users' },
    { Category: 'custom', Label: 'Custom', Color: '#64748b', IconClass: 'fa-solid fa-circle-nodes' }
];

const DYNAMIC_CATEGORY_PALETTE = [
    '#10b981', '#38bdf8', '#8b5cf6', '#f59e0b', '#ec4899',
    '#06b6d4', '#84cc16', '#f43f5e', '#a855f7', '#14b8a6'
];

const GRAPH_VIEW_CSS = `
:host {
    display: block;
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
    background: var(--mj-bg-surface-sunken, #0b1220);
    border-radius: var(--mj-radius-lg, 12px);
    border: 1px solid var(--mj-border-default, #223254);
    user-select: none;
}

.mj-graph-wrapper {
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
    display: flex;
    flex-direction: column;
}

.mj-graph-svg-canvas {
    width: 100%;
    height: 100%;
    cursor: grab;
}

.mj-graph-svg-canvas.is-panning {
    cursor: grabbing;
}

/* Floating Toolbar */
.mj-graph-toolbar {
    position: absolute;
    top: 14px;
    left: 14px;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 8px;
    background: rgba(20, 31, 54, 0.88);
    backdrop-filter: blur(10px);
    border: 1px solid var(--mj-border-default, #223254);
    padding: 6px 12px;
    border-radius: var(--mj-radius-lg, 10px);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}

.mj-graph-tool-btn {
    background: var(--mj-bg-surface-elevated, #1a2744);
    border: 1px solid var(--mj-border-default, #223254);
    color: var(--mj-text-primary, #f8fafc);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 6px;
    transition: all 0.15s ease;
}

.mj-graph-tool-btn:hover {
    border-color: var(--mj-brand-primary, #38bdf8);
    background: var(--mj-border-hover, #334876);
}

.mj-graph-tool-btn.active {
    background: var(--mj-brand-primary, #38bdf8);
    color: #090e1a;
    border-color: var(--mj-brand-primary, #38bdf8);
}

.mj-graph-separator {
    width: 1px;
    height: 18px;
    background: var(--mj-border-default, #223254);
}

.mj-graph-search-input {
    background: var(--mj-bg-surface-sunken, #090e1a);
    border: 1px solid var(--mj-border-default, #223254);
    border-radius: 6px;
    color: var(--mj-text-primary, #f8fafc);
    padding: 4px 8px 4px 24px;
    font-size: 11.5px;
    width: 150px;
}

.mj-graph-search-input:focus {
    outline: none;
    border-color: var(--mj-brand-primary, #38bdf8);
    width: 190px;
}

/* Floating Legend */
.mj-graph-legend {
    position: absolute;
    bottom: 14px;
    left: 14px;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 12px;
    background: rgba(20, 31, 54, 0.88);
    backdrop-filter: blur(10px);
    border: 1px solid var(--mj-border-default, #223254);
    padding: 6px 14px;
    border-radius: var(--mj-radius-lg, 10px);
    font-size: 11.5px;
    color: var(--mj-text-secondary, #94a3b8);
}

.mj-graph-legend-item {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid transparent;
    transition: all 0.15s ease;
    background: transparent;
    color: var(--mj-text-secondary, #94a3b8);
    font-size: 11.5px;
}

.mj-graph-legend-item:hover {
    background: var(--mj-bg-surface-elevated, #1a2744);
    color: var(--mj-text-primary, #f8fafc);
}

.mj-graph-legend-item.is-active-filter {
    background: var(--mj-bg-surface-elevated, #1a2744);
    border-color: var(--mj-brand-primary, #38bdf8);
    color: var(--mj-text-primary, #f8fafc);
    font-weight: 600;
}

.mj-graph-legend-item.is-dimmed {
    opacity: 0.42;
}

.mj-graph-legend-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex-shrink: 0;
}

/* Inspector Drawer */
.mj-graph-inspector {
    position: absolute;
    top: 14px;
    right: 14px;
    width: 340px;
    max-height: calc(100% - 28px);
    background: rgba(20, 31, 54, 0.96);
    backdrop-filter: blur(14px);
    border: 1px solid var(--mj-border-default, #223254);
    border-radius: var(--mj-radius-lg, 12px);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    z-index: 25;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
    overflow-y: auto;
    scrollbar-width: thin;
    animation: mjGraphSlide 0.2s ease;
}

.mj-graph-inspector-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.mj-graph-inspector-title {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--mj-text-muted, #64748b);
}

.mj-graph-inspector-close {
    background: none;
    border: none;
    color: var(--mj-text-muted, #64748b);
    cursor: pointer;
    font-size: 14px;
}

.mj-graph-inspector-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--mj-bg-surface, #111a2e);
    border: 1px solid var(--mj-border-default, #223254);
    border-radius: 8px;
    padding: 10px 12px;
}

.mj-graph-inspector-avatar {
    width: 40px;
    height: 40px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    color: #fff;
    flex-shrink: 0;
}

.mj-graph-inspector-section {
    background: var(--mj-bg-surface, #111a2e);
    border: 1px solid var(--mj-border-default, #223254);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 11.5px;
    color: var(--mj-text-primary, #f8fafc);
}

.mj-graph-inspector-section-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--mj-text-muted, #64748b);
    margin-bottom: 6px;
    display: block;
}

.mj-graph-conflict-box {
    background: color-mix(in srgb, var(--mj-status-error, #f43f5e) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--mj-status-error, #f43f5e) 40%, transparent);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 11.5px;
    color: var(--mj-text-primary, #f8fafc);
}

.mj-graph-grounding-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--mj-bg-surface-sunken, #090e1a);
    border: 1px solid var(--mj-border-default, #223254);
    cursor: pointer;
    transition: border-color 0.15s ease;
    width: 100%;
    text-align: left;
    color: var(--mj-text-primary, #f8fafc);
    font-size: 11px;
}

.mj-graph-grounding-item:hover {
    border-color: var(--mj-status-success, #10b981);
}

.mj-graph-inspector-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 4px;
}

/* SVG Rendering Elements */
.mj-edge-path {
    stroke: var(--mj-border-hover, #2d416b);
    stroke-width: 2;
    fill: none;
    transition: stroke 0.2s ease;
}

.mj-edge-path.is-highlighted {
    stroke: var(--mj-brand-primary, #38bdf8);
    stroke-width: 3;
}

@keyframes mjEdgeDashFlow {
    to { stroke-dashoffset: -24; }
}

.mj-edge-animated {
    animation: mjEdgeDashFlow 1.2s linear infinite;
}

.mj-edge-text {
    font-size: 10px;
    font-weight: 500;
    fill: var(--mj-text-muted, #64748b);
    text-anchor: middle;
    pointer-events: none;
    paint-order: stroke;
    stroke: var(--mj-bg-surface-sunken, #0b1220);
    stroke-width: 3px;
    stroke-linecap: butt;
    stroke-linejoin: miter;
}

.mj-node-group {
    cursor: pointer;
    transition: transform 0.1s ease;
}

.mj-node-group:hover .mj-node-circle {
    filter: drop-shadow(0 0 10px var(--mj-brand-primary, #38bdf8));
}

.mj-node-circle {
    transition: all 0.2s ease;
}

.mj-node-glyph {
    font-size: 11px;
    font-weight: 700;
    fill: var(--mj-text-primary, #ffffff);
    text-anchor: middle;
    dominant-baseline: central;
    pointer-events: none;
}

.mj-node-label {
    font-size: 11px;
    font-weight: 700;
    fill: var(--mj-text-primary, #f8fafc);
    text-anchor: middle;
    pointer-events: none;
}

.mj-node-sublabel {
    font-size: 9.5px;
    font-weight: 500;
    fill: var(--mj-text-secondary, #94a3b8);
    text-anchor: middle;
    pointer-events: none;
}

@keyframes mjGraphSlide {
    from { opacity: 0; transform: translateX(20px); }
    to { opacity: 1; transform: translateX(0); }
}

.mj-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
}

.mj-node-group:focus-visible,
.mj-edge-path:focus-visible,
.mj-graph-tool-btn:focus-visible,
.mj-graph-legend-item:focus-visible {
    outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
    outline-offset: 2px;
}

.mj-graph-empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--mj-text-secondary);
    pointer-events: none;
    font-size: 13px;
}

.mj-graph-node-tooltip {
    position: absolute;
    z-index: 30;
    pointer-events: none;
    background: var(--mj-bg-surface-elevated);
    border: 1px solid var(--mj-border-default);
    border-radius: var(--mj-radius-md, 8px);
    padding: 8px 10px;
    font-size: 11.5px;
    color: var(--mj-text-primary);
    box-shadow: var(--mj-shadow-md);
}

.mj-graph-neighborhood-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 9999px;
    font-size: 11px;
    font-weight: 600;
    background: color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
    color: var(--mj-brand-primary);
    border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
}

@media (prefers-reduced-motion: reduce) {
    .mj-graph-inspector,
    .mj-edge-animated,
    .mj-node-group,
    .mj-node-circle,
    .mj-edge-path,
    .mj-graph-tool-btn,
    .mj-graph-legend-item {
        animation: none !important;
        transition: none !important;
    }
}
`;

/**
 * `<mj-graph-view>` — Interactive network, entity relationship, and Semantic/Canon graph visualization.
 *
 * Supports force-directed, hierarchical, circular, and grid layouts, ranked concept categories,
 * hop-expansion, zoom/pan controls, customizable inspector drawer, search filters,
 * and cancelable Before/After event pairs.
 */
@Component({
    selector: 'mj-graph-view',
    standalone: true,
    imports: [CommonModule, FormsModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div
            class="mj-graph-wrapper"
            #wrapper
            role="region"
            [attr.aria-label]="AriaLabel || Title || 'Network Graph'"
            [attr.aria-describedby]="KeyboardHelpId"
            (keydown)="OnWrapperKeyDown($event)">
            <span class="mj-sr-only" [attr.id]="KeyboardHelpId">
                Use Tab and arrow keys to move between nodes. Press Enter or Space to select, E to expand 1-hop neighbors, O to open the entity record, and Escape to clear selection.
            </span>
            <div class="mj-sr-only" aria-live="polite">{{ LiveAnnouncement }}</div>

            <!-- 1. Floating Action Toolbar -->
            @if (ShowToolbar) {
                <div class="mj-graph-toolbar" role="toolbar" aria-label="Graph controls">
                    <span style="font-size: 12px; font-weight: 700; color: var(--mj-text-primary, #fff); display: flex; align-items: center; gap: 6px;">
                        <i class="fa-solid fa-circle-nodes" style="color: var(--mj-brand-primary);" aria-hidden="true"></i>
                        {{ Title || 'Network Graph' }}
                    </span>

                    <div class="mj-graph-separator"></div>

                    <!-- Layout Mode Selector -->
                    <button
                        type="button"
                        class="mj-graph-tool-btn"
                        [class.active]="LayoutMode === 'force'"
                        [attr.aria-pressed]="LayoutMode === 'force'"
                        (click)="SetLayoutMode('force')"
                        title="Force-Directed Physics">
                        <i class="fa-solid fa-atom" aria-hidden="true"></i> Force
                    </button>
                    <button
                        type="button"
                        class="mj-graph-tool-btn"
                        [class.active]="LayoutMode === 'hierarchy'"
                        [attr.aria-pressed]="LayoutMode === 'hierarchy'"
                        (click)="SetLayoutMode('hierarchy')"
                        title="Hierarchical Concept Tree">
                        <i class="fa-solid fa-sitemap" aria-hidden="true"></i> Hierarchy
                    </button>
                    <button
                        type="button"
                        class="mj-graph-tool-btn"
                        [class.active]="LayoutMode === 'circular'"
                        [attr.aria-pressed]="LayoutMode === 'circular'"
                        (click)="SetLayoutMode('circular')"
                        title="Circular Layout">
                        <i class="fa-solid fa-circle-notch" aria-hidden="true"></i> Circular
                    </button>
                    <button
                        type="button"
                        class="mj-graph-tool-btn"
                        [class.active]="LayoutMode === 'grid'"
                        [attr.aria-pressed]="LayoutMode === 'grid'"
                        (click)="SetLayoutMode('grid')"
                        title="Grid Layout">
                        <i class="fa-solid fa-table-cells" aria-hidden="true"></i> Grid
                    </button>

                    <div class="mj-graph-separator"></div>

                    <!-- Zoom Controls -->
                    <button type="button" class="mj-graph-tool-btn" (click)="ZoomIn()" title="Zoom In" aria-label="Zoom in">
                        <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="mj-graph-tool-btn" (click)="ZoomOut()" title="Zoom Out" aria-label="Zoom out">
                        <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="mj-graph-tool-btn" (click)="FitToView()" title="Fit View" aria-label="Fit graph to view">
                        <i class="fa-solid fa-expand" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="mj-graph-tool-btn" (click)="Rearrange()" title="Re-simulate Physics" aria-label="Recompute layout">
                        <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
                    </button>

                    @if (NeighborhoodFocusNodeId) {
                        <div class="mj-graph-separator"></div>
                        <span class="mj-graph-neighborhood-pill">
                            <span>{{ NeighborhoodMaxHops }}-hop focus</span>
                            <button
                                type="button"
                                class="mj-graph-inspector-close"
                                aria-label="Clear neighborhood focus"
                                (click)="ClearNeighborhoodFilter()">
                                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                            </button>
                        </span>
                    }

                    @if (ToolbarActionsTemplate) {
                        <div class="mj-graph-separator"></div>
                        <ng-container *ngTemplateOutlet="ToolbarActionsTemplate"></ng-container>
                    }

                    @if (ConflictCount > 0 || ProposedCount > 0) {
                        <div class="mj-graph-separator"></div>
                        @if (ConflictCount > 0) {
                            <span style="font-size: 11px; font-weight: 600; color: var(--mj-status-error, #fb7185); display: flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 9999px; background: color-mix(in srgb, var(--mj-status-error, #f43f5e) 15%, transparent); border: 1px solid color-mix(in srgb, var(--mj-status-error, #f43f5e) 35%, transparent);">
                                <i class="fa-solid fa-triangle-exclamation"></i>
                                {{ ConflictCount }} {{ ConflictCount === 1 ? 'Conflict' : 'Conflicts' }}
                            </span>
                        }
                        @if (ProposedCount > 0) {
                            <span style="font-size: 11px; font-weight: 600; color: var(--mj-status-warning, #fbbf24); display: flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 9999px; background: color-mix(in srgb, var(--mj-status-warning, #f59e0b) 15%, transparent); border: 1px solid color-mix(in srgb, var(--mj-status-warning, #f59e0b) 35%, transparent);">
                                ● {{ ProposedCount }} Proposed
                            </span>
                        }
                    }

                    @if (Searchable) {
                        <div class="mj-graph-separator"></div>
                        <div style="position: relative;">
                            <i class="fa-solid fa-magnifying-glass" style="position: absolute; left: 8px; top: 50%; transform: translateY(-50%); font-size: 10px; color: var(--mj-text-muted);"></i>
                            <input
                                class="mj-graph-search-input"
                                aria-label="Search graph nodes"
                                [(ngModel)]="SearchQuery"
                                (ngModelChange)="SearchNodes($event)"
                                placeholder="Search graph nodes..." />
                        </div>
                    }
                </div>
            }

            <!-- 2. Floating Dynamic Category Legend (Interactive Filter Pills) -->
            @if (ShowLegend && ActiveCategories.length > 0) {
                <div class="mj-graph-legend">
                    @for (cat of ActiveCategories; track cat.Category) {
                        <button
                            type="button"
                            class="mj-graph-legend-item"
                            [class.is-active-filter]="IsCategoryFilterActive(cat.Category)"
                            [class.is-dimmed]="ActiveCategoryFilter && !IsCategoryFilterActive(cat.Category)"
                            (click)="ToggleCategoryFilter(cat.Category)"
                            [title]="'Filter by ' + cat.Label">
                            <div class="mj-graph-legend-dot" [style.background]="cat.Color"></div>
                            <span>{{ cat.Label }}</span>
                            @if (cat.Rank !== undefined) {
                                <span style="font-size: 10px; opacity: 0.7;">#{{ cat.Rank }}</span>
                            }
                        </button>
                    }
                    @if (ActiveCategoryFilter) {
                        <button
                            type="button"
                            class="mj-graph-legend-item"
                            style="color: var(--mj-brand-primary);"
                            (click)="ToggleCategoryFilter(null)">
                            Reset
                        </button>
                    }
                </div>
            }

            <!-- 3. Selected Node Inspector Drawer -->
            @if (ShowInspector && SelectedNode) {
                <div class="mj-graph-inspector">
                    <div class="mj-graph-inspector-header">
                        <span class="mj-graph-inspector-title">Node Inspector</span>
                        <button class="mj-graph-inspector-close" type="button" (click)="ClearSelection()">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>

                    <div class="mj-graph-inspector-card">
                        <div class="mj-graph-inspector-avatar" [style.background]="GetNodeColor(SelectedNode)">
                            <i [class]="GetNodeIcon(SelectedNode)"></i>
                        </div>
                        <div style="overflow: hidden; flex: 1;">
                            <div style="font-size: 13px; font-weight: 700; color: var(--mj-text-primary, #fff); text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                                {{ SelectedNode.Label }}
                            </div>
                            <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 4px;">
                                <span style="font-size: 11px; color: var(--mj-text-secondary);">
                                    {{ SelectedNode.Sublabel || GetCategoryLabel(SelectedNode.Category) }}
                                </span>
                                @if (SelectedNode.Rank !== undefined) {
                                    <span style="font-size: 10px; padding: 1px 6px; border-radius: 9999px; background: color-mix(in srgb, var(--mj-text-secondary, #94a3b8) 15%, transparent); color: var(--mj-text-secondary, #cbd5e1); font-weight: 600;">
                                        Rank #{{ SelectedNode.Rank }}
                                    </span>
                                }
                                @if (SelectedNode.Status) {
                                    <span
                                        style="font-size: 10px; padding: 1px 6px; border-radius: 9999px; font-weight: 600;"
                                        [style.background]="SelectedNode.Status === 'Proposed' ? 'color-mix(in srgb, var(--mj-status-warning, #f59e0b) 18%, transparent)' : 'color-mix(in srgb, var(--mj-status-success, #10b981) 18%, transparent)'"
                                        [style.color]="SelectedNode.Status === 'Proposed' ? 'var(--mj-status-warning, #fbbf24)' : 'var(--mj-status-success, #34d399)'">
                                        {{ SelectedNode.Status }}
                                    </span>
                                }
                                @if (SelectedNode.AuthorityTier) {
                                    <span style="font-size: 10px; padding: 1px 6px; border-radius: 9999px; background: color-mix(in srgb, var(--mj-brand-primary, #38bdf8) 15%, transparent); color: var(--mj-brand-primary, #38bdf8); font-weight: 600;">
                                        {{ SelectedNode.AuthorityTier }}
                                    </span>
                                }
                                @if (IsFocalNode(SelectedNode)) {
                                    <span style="font-size: 10px; padding: 1px 6px; border-radius: 9999px; background: color-mix(in srgb, var(--mj-brand-primary, #38bdf8) 15%, transparent); color: var(--mj-brand-primary, #38bdf8); font-weight: 600; border: 1px solid color-mix(in srgb, var(--mj-brand-primary, #38bdf8) 30%, transparent);">Current Record</span>
                                }
                            </div>
                        </div>
                    </div>

                    @if (SelectedNode.Description) {
                        <div style="font-size: 12px; color: var(--mj-text-secondary); line-height: 1.45;">
                            {{ SelectedNode.Description }}
                        </div>
                    }

                    @if (InspectorCustomTemplate) {
                        <ng-container *ngTemplateOutlet="InspectorCustomTemplate; context: { $implicit: SelectedNode }"></ng-container>
                    } @else {
                        @if (SelectedNode.Specification) {
                            <div class="mj-graph-inspector-section">
                                <span class="mj-graph-inspector-section-label">Specification</span>
                                <pre style="margin: 0; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.45; color: var(--mj-text-primary);">{{ SelectedNode.Specification }}</pre>
                            </div>
                        }

                        @if (SelectedNode.Conflicts && SelectedNode.Conflicts.length > 0) {
                            <div class="mj-graph-conflict-box">
                                <div style="font-size: 11px; font-weight: 700; color: var(--mj-status-error, #fb7185); margin-bottom: 6px; display: flex; align-items: center; gap: 6px;">
                                    <i class="fa-solid fa-triangle-exclamation"></i>
                                    Authority Conflict (Contradicts Edge)
                                </div>
                                @for (conflict of SelectedNode.Conflicts; track conflict.HigherAuthoritySummary) {
                                    <div style="display: flex; flex-direction: column; gap: 4px; font-size: 11px;">
                                        <div><strong>Higher Tier:</strong> {{ conflict.HigherAuthoritySummary }}</div>
                                        <div><strong>Conflicting:</strong> {{ conflict.ConflictingSummary }}</div>
                                        @if (conflict.ResolutionNote) {
                                            <div style="color: var(--mj-text-secondary); margin-top: 2px;">{{ conflict.ResolutionNote }}</div>
                                        }
                                    </div>
                                }
                            </div>
                        }

                        @if (SelectedNode.Groundings && SelectedNode.Groundings.length > 0) {
                            <div class="mj-graph-inspector-section">
                                <span class="mj-graph-inspector-section-label">Grounded MJ Primitives ({{ SelectedNode.Groundings.length }})</span>
                                <div style="display: flex; flex-direction: column; gap: 6px;">
                                    @for (g of SelectedNode.Groundings; track g.TargetRecordID + g.EdgeLabel) {
                                        <button
                                            type="button"
                                            class="mj-graph-grounding-item"
                                            (click)="NavigateToGrounding(SelectedNode, g)">
                                            <span style="color: var(--mj-status-success, #34d399); font-weight: 700;">{{ g.EdgeLabel }}</span>
                                            <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right;">
                                                {{ g.TargetDisplayName }}
                                            </span>
                                            <i class="fa-solid fa-arrow-up-right-from-square" style="font-size: 10px; opacity: 0.7;"></i>
                                        </button>
                                    }
                                </div>
                            </div>
                        }

                        @if (SelectedNode.ProvenanceChunks && SelectedNode.ProvenanceChunks.length > 0) {
                            <div class="mj-graph-inspector-section">
                                <span class="mj-graph-inspector-section-label">SourcedFrom Chunks ({{ SelectedNode.ProvenanceChunks.length }})</span>
                                <div style="display: flex; flex-direction: column; gap: 6px;">
                                    @for (chunk of SelectedNode.ProvenanceChunks; track chunk.ChunkID) {
                                        <div style="padding: 6px 8px; border-radius: 6px; background: var(--mj-bg-surface-sunken, #090e1a); border: 1px solid var(--mj-border-default, #223254); font-size: 11px;">
                                            <div style="display: flex; align-items: center; justify-content: space-between; font-weight: 600; margin-bottom: 3px;">
                                                <span>{{ chunk.SourceName }}{{ chunk.Locator ? ' · ' + chunk.Locator : '' }}</span>
                                                @if (chunk.AuthorityTier) {
                                                    <span style="color: var(--mj-status-warning, #fbbf24); font-size: 10px;">{{ chunk.AuthorityTier }}</span>
                                                }
                                            </div>
                                            <div style="color: var(--mj-text-secondary); line-height: 1.4;">{{ chunk.Snippet }}</div>
                                        </div>
                                    }
                                </div>
                            </div>
                        }
                    }

                    <div style="font-size: 11.5px; color: var(--mj-text-secondary); line-height: 1.45;">
                        Direct Connected Edges: <strong>{{ GetNodeEdgeCount(SelectedNode.ID) }}</strong>
                    </div>

                    <div class="mj-graph-inspector-actions">
                        @if (CanApproveNodes && SelectedNode.Status === 'Proposed') {
                            <button
                                type="button"
                                class="mj-graph-tool-btn"
                                style="justify-content: center; width: 100%; background: var(--mj-status-success, #059669); border-color: var(--mj-status-success, #10b981); color: var(--mj-text-primary, #ffffff);"
                                (click)="TriggerNodeAction(SelectedNode, 'approve')">
                                <i class="fa-solid fa-check"></i> Approve into Canon
                            </button>
                        }
                        @if (!IsFocalNode(SelectedNode)) {
                            <button
                                type="button"
                                class="mj-graph-tool-btn active"
                                style="justify-content: center; width: 100%;"
                                (click)="NavigateToEntity(SelectedNode)">
                                <i class="fa-solid fa-arrow-up-right-from-square"></i> Open Entity Form
                            </button>
                        }
                        <button
                            type="button"
                            class="mj-graph-tool-btn"
                            style="justify-content: center; width: 100%;"
                            (click)="ExpandHops(SelectedNode.ID, 1)">
                            <i class="fa-solid fa-circle-nodes" aria-hidden="true"></i> Expand 1-Hop Neighbors
                        </button>
                        <button
                            type="button"
                            class="mj-graph-tool-btn"
                            style="justify-content: center; width: 100%;"
                            (click)="FilterByNeighborhood(SelectedNode.ID, MaxHopDistance)">
                            <i class="fa-solid fa-bullseye" aria-hidden="true"></i> Focus {{ MaxHopDistance }}-Hop Neighborhood
                        </button>
                    </div>
                </div>
            }

            @if (FilteredNodes.length === 0) {
                <div class="mj-graph-empty-state" role="status">
                    @if (EmptyStateTemplate) {
                        <ng-container *ngTemplateOutlet="EmptyStateTemplate"></ng-container>
                    } @else {
                        <i class="fa-solid fa-circle-nodes" aria-hidden="true"></i>
                        <span>No matching nodes to display.</span>
                    }
                </div>
            }

            @if (HoveredNode && NodeTooltipTemplate) {
                <div class="mj-graph-node-tooltip" [style.left.px]="TooltipX" [style.top.px]="TooltipY" role="tooltip">
                    <ng-container *ngTemplateOutlet="NodeTooltipTemplate; context: { $implicit: HoveredNode, Node: HoveredNode }"></ng-container>
                </div>
            }

            <!-- 4. Interactive SVG Graph Canvas -->
            <svg
                #svgCanvas
                class="mj-graph-svg-canvas"
                [attr.role]="(FilteredNodes.length > 0 || VisibleEdges.length > 0) ? 'group' : 'img'"
                [attr.aria-label]="AriaLabel || (Title + ' graph with ' + FilteredNodes.length + ' nodes and ' + VisibleEdges.length + ' edges')"
                [class.is-panning]="IsPanning"
                (mousedown)="OnCanvasMouseDown($event)"
                (mousemove)="OnCanvasMouseMove($event)"
                (mouseup)="OnCanvasMouseUp($event)"
                (mouseleave)="OnCanvasMouseUp($event)"
                (wheel)="OnCanvasWheel($event)">

                <defs>
                    <marker id="mj-arrow-default" viewBox="0 -5 10 10" refX="30" refY="0" markerWidth="6" markerHeight="6" orient="auto">
                        <path d="M0,-4L10,0L0,4" fill="#64748b" />
                    </marker>
                    <marker id="mj-arrow-highlight" viewBox="0 -5 10 10" refX="30" refY="0" markerWidth="6" markerHeight="6" orient="auto">
                        <path d="M0,-4L10,0L0,4" fill="#38bdf8" />
                    </marker>
                    <marker id="mj-arrow-conflict" viewBox="0 -5 10 10" refX="30" refY="0" markerWidth="6" markerHeight="6" orient="auto">
                        <path d="M0,-4L10,0L0,4" fill="#f43f5e" />
                    </marker>
                    <marker id="mj-arrow-grounding" viewBox="0 -5 10 10" refX="30" refY="0" markerWidth="6" markerHeight="6" orient="auto">
                        <path d="M0,-4L10,0L0,4" fill="#10b981" />
                    </marker>
                </defs>

                <g [attr.transform]="'translate(' + PanX + ',' + PanY + ') scale(' + Scale + ')'">
                    <!-- Edges Layer -->
                    @let edges = VisibleEdges;
                    @let lookup = CreateEdgeLookup(edges);
                    @for (edge of edges; track edge.ID) {
                        @let source = lookup ? lookup(edge.SourceID) : undefined;
                        @let target = lookup ? lookup(edge.TargetID) : undefined;
                        <g>
                            <line
                                class="mj-edge-path"
                                [class.is-highlighted]="IsEdgeHighlighted(edge)"
                                [class.mj-edge-animated]="edge.Animated"
                                [attr.tabindex]="KeyboardNavigation ? 0 : null"
                                role="button"
                                [attr.aria-label]="'Relationship ' + edge.Label + ' from ' + edge.SourceID + ' to ' + edge.TargetID"
                                [attr.x1]="lookup ? NodeX(source) : GetNodeX(edge.SourceID)"
                                [attr.y1]="lookup ? NodeY(source) : GetNodeY(edge.SourceID)"
                                [attr.x2]="lookup ? NodeX(target) : GetNodeX(edge.TargetID)"
                                [attr.y2]="lookup ? NodeY(target) : GetNodeY(edge.TargetID)"
                                [attr.stroke]="GetEdgeStroke(edge)"
                                [attr.stroke-width]="GetEdgeStrokeWidth(edge)"
                                [attr.stroke-dasharray]="GetEdgeDashArray(edge)"
                                [attr.marker-end]="GetEdgeMarkerEnd(edge)"
                                (click)="OnEdgeClick(edge, $event)"
                                (keydown)="OnEdgeKeyDown(edge, $event)">
                            </line>
                            <text
                                class="mj-edge-text"
                                [style.fill]="edge.Color || (edge.Animated ? '#fb7185' : '')"
                                [attr.x]="(lookup ? NodeX(source) + NodeX(target) : GetNodeX(edge.SourceID) + GetNodeX(edge.TargetID)) / 2"
                                [attr.y]="(lookup ? NodeY(source) + NodeY(target) : GetNodeY(edge.SourceID) + GetNodeY(edge.TargetID)) / 2 - 4">
                                {{ edge.Label }}
                            </text>
                        </g>
                    }

                    <!-- Nodes Layer -->
                    @for (node of FilteredNodes; track node.ID) {
                        <g
                            class="mj-node-group"
                            [attr.data-node-id]="node.ID"
                            [attr.tabindex]="KeyboardNavigation ? 0 : null"
                            role="button"
                            [attr.aria-label]="BuildNodeAriaLabel(node)"
                            [attr.aria-pressed]="IsNodeSelected(node)"
                            [attr.transform]="'translate(' + (node.X || 0) + ',' + (node.Y || 0) + ')'"
                            (mousedown)="OnNodeMouseDown(node, $event)"
                            (mouseenter)="OnNodeMouseEnter(node, $event)"
                            (mouseleave)="OnNodeMouseLeave()"
                            (click)="OnNodeClick(node, $event)"
                            (keydown)="OnNodeKeyDown(node, $event)"
                            (dblclick)="NavigateToEntity(node)">

                            <!-- Outer Selection / Focal / Proposed Halo -->
                            @if (IsNodeSelected(node)) {
                                <circle [attr.r]="(node.Radius || 26) + 10" fill="rgba(56, 189, 248, 0.2)" stroke="#38bdf8" stroke-width="2"></circle>
                            } @else if (IsFocalNode(node)) {
                                <circle [attr.r]="(node.Radius || 26) + 8" fill="none" stroke="rgba(56, 189, 248, 0.45)" stroke-width="2" stroke-dasharray="4 3"></circle>
                            } @else if (node.Status === 'Proposed' || node.Status === 'Draft') {
                                <circle [attr.r]="(node.Radius || 26) + 6" fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="4 3"></circle>
                            }

                            <!-- Node Body Circle -->
                            <circle
                                class="mj-node-circle"
                                [attr.r]="node.Radius || 26"
                                fill="#141f36"
                                [attr.stroke]="GetNodeColor(node)"
                                [attr.stroke-dasharray]="node.Status === 'Proposed' ? '5 3' : null"
                                stroke-width="3">
                            </circle>

                            <!-- Node Icon / Glyph Center -->
                            <circle
                                [attr.r]="(node.Radius || 26) - 8"
                                [attr.fill]="GetNodeColor(node)"
                                [attr.fill-opacity]="node.Status === 'Proposed' ? '0.35' : '0.9'">
                            </circle>
                            <text class="mj-node-glyph">
                                {{ GetNodeGlyphText(node) }}
                            </text>

                            <!-- Conflict Badge Indicator (Top-Right) -->
                            @if (node.Conflicts && node.Conflicts.length > 0) {
                                <circle
                                    [attr.cx]="(node.Radius || 26) * 0.72"
                                    [attr.cy]="-(node.Radius || 26) * 0.72"
                                    r="7"
                                    fill="#f43f5e"
                                    stroke="#0b1220"
                                    stroke-width="2">
                                </circle>
                            }

                            <!-- Labels -->
                            <text class="mj-node-label" [attr.y]="(node.Radius || 26) + 16">
                                {{ TruncateLabel(node.Label, 22) }}
                            </text>
                            @if (node.Sublabel) {
                                <text class="mj-node-sublabel" [attr.y]="(node.Radius || 26) + 28">
                                    {{ TruncateLabel(node.Sublabel, 24) }}
                                </text>
                            }
                        </g>
                    }
                </g>
            </svg>

            <!-- 5. Screen-Reader Data Table Alternative (WCAG 2.1 AA) -->
            <div class="mj-sr-only">
                <table>
                    <caption>{{ AriaLabel || Title }} — Nodes ({{ FilteredNodes.length }})</caption>
                    <thead>
                        <tr>
                            <th scope="col">Label</th>
                            <th scope="col">Category</th>
                            <th scope="col">Status</th>
                            <th scope="col">Connections</th>
                        </tr>
                    </thead>
                    <tbody>
                        @for (node of FilteredNodes; track node.ID) {
                            <tr>
                                <th scope="row">{{ node.Label }}</th>
                                <td>{{ GetCategoryLabel(node.Category) }}</td>
                                <td>{{ node.Status || 'Active' }}</td>
                                <td>{{ GetNodeEdgeCount(node.ID) }}</td>
                            </tr>
                        }
                    </tbody>
                </table>
                <table>
                    <caption>{{ AriaLabel || Title }} — Relationships ({{ VisibleEdges.length }})</caption>
                    <thead>
                        <tr>
                            <th scope="col">Relationship</th>
                            <th scope="col">Source</th>
                            <th scope="col">Target</th>
                        </tr>
                    </thead>
                    <tbody>
                        @for (edge of VisibleEdges; track edge.ID) {
                            <tr>
                                <th scope="row">{{ edge.Label }}</th>
                                <td>{{ edge.SourceID }}</td>
                                <td>{{ edge.TargetID }}</td>
                            </tr>
                        }
                    </tbody>
                </table>
            </div>
        </div>
    `,
    styles: [GRAPH_VIEW_CSS]
})
export class GraphViewComponent implements OnInit, OnChanges, OnDestroy {
    private cdr = inject(ChangeDetectorRef);

    @ViewChild('wrapper', { static: true }) public WrapperRef!: ElementRef<HTMLDivElement>;
    @ViewChild('svgCanvas', { static: true }) public CanvasRef!: ElementRef<SVGSVGElement>;

    // ── Inputs ────────────────────────────────────────────────────────
    @Input() public Title = 'Network Graph';
    @Input() public Nodes: GraphNode[] = [];
    @Input() public Edges: GraphEdge[] = [];
    @Input() public Categories: GraphCategoryConfig[] = DEFAULT_GRAPH_CATEGORIES;
    @Input() public LayoutMode: GraphLayoutMode = 'force';
    @Input() public MaxHopDistance = 2;
    @Input() public SelectedNodeId?: string;
    @Input() public FocalNodeId?: string;
    @Input() public ActiveCategoryFilter: string | null = null;
    @Input() public AutoOpenInspector = false;
    /** Whether the user may approve proposed graph concepts into Canon (fail-closed default `false`). */
    @Input() public CanApproveNodes = false;
    @Input() public ShowToolbar = true;
    @Input() public ShowLegend = true;
    @Input() public ShowInspector = true;
    @Input() public InspectorCustomTemplate?: TemplateRef<{ $implicit: GraphNode }>;
    @Input() public ToolbarActionsTemplate?: TemplateRef<void>;
    @Input() public EmptyStateTemplate?: TemplateRef<void>;
    @Input() public NodeTooltipTemplate?: TemplateRef<GraphNodeTemplateContext>;
    @Input() public AriaLabel?: string;
    @Input() public KeyboardNavigation = true;
    @Input() public Searchable = true;
    @Input() public AutoFitOnLoad = true;
    @Input() public Physics: GraphPhysicsConfig = {
        Repulsion: -500,
        LinkDistance: 130,
        Gravity: 0.05,
        Damping: 0.88,
        MaxIterations: 200
    };

    // ── Cancelable Before/After Outputs ────────────────────────────────
    @Output() public BeforeNodeSelect = new EventEmitter<BeforeNodeSelectEventArgs>();
    @Output() public NodeSelected = new EventEmitter<NodeSelectedEventArgs>();

    @Output() public BeforeEdgeSelect = new EventEmitter<BeforeEdgeSelectEventArgs>();
    @Output() public EdgeSelected = new EventEmitter<EdgeSelectedEventArgs>();

    @Output() public BeforeHopExpand = new EventEmitter<BeforeHopExpandEventArgs>();
    @Output() public HopExpanded = new EventEmitter<HopExpandedEventArgs>();

    @Output() public BeforeLayoutChange = new EventEmitter<BeforeLayoutChangeEventArgs>();
    @Output() public LayoutChanged = new EventEmitter<LayoutChangedEventArgs>();

    @Output() public BeforeNodeNavigate = new EventEmitter<BeforeNodeNavigateEventArgs>();
    @Output() public NodeNavigated = new EventEmitter<NodeNavigatedEventArgs>();

    @Output() public BeforeNodeAction = new EventEmitter<BeforeNodeActionEventArgs>();
    @Output() public NodeAction = new EventEmitter<NodeActionEventArgs>();

    @Output() public CategoryFilterChanged = new EventEmitter<string | null>();
    @Output() public BeforeCategoryFilter = new EventEmitter<BeforeCategoryFilterEventArgs<GraphViewComponent>>();

    @Output() public ViewportTransform = new EventEmitter<ViewportTransformEventArgs>();

    // ── Internal State ────────────────────────────────────────────────
    public FilteredNodes: GraphNode[] = [];
    public SelectedNode: GraphNode | null = null;
    public SelectedEdge: GraphEdge | null = null;
    public HoveredNode: GraphNode | null = null;
    public TooltipX = 0;
    public TooltipY = 0;
    public SearchQuery = '';
    public NeighborhoodFocusNodeId: string | null = null;
    public NeighborhoodMaxHops: number | null = null;
    public ConnectedComponentCount = 0;
    public HasCycles = false;
    public LiveAnnouncement = '';
    private static nextInstanceId = 0;
    public readonly KeyboardHelpId = `mj-graph-help-${++GraphViewComponent.nextInstanceId}`;

    public Scale = 1.0;
    public PanX = 200;
    public PanY = 150;
    public IsPanning = false;
    private panStartX = 0;
    private panStartY = 0;

    private draggedNode: GraphNode | null = null;
    private simulation: d3.Simulation<GraphNode, d3.SimulationLinkDatum<GraphNode>> | null = null;
    private neighborhoodNodeIds: Set<string> | null = null;
    private neighborhoodHopDistances: GraphIdMap<number> | null = null;

    public ngOnInit(): void {
        this.initializePositions();
        this.ApplyFilters();
        this.SimulatePhysics();
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['Nodes'] || changes['Edges']) {
            this.initializePositions();
            this.ApplyFilters();
            this.SimulatePhysics();
        }
        if (changes['ActiveCategoryFilter']) {
            this.ApplyFilters();
        }
        if (changes['SelectedNodeId'] && this.SelectedNodeId) {
            const found = this.Nodes.find(n => GraphIdsEqual(n.ID, this.SelectedNodeId));
            if (found && this.AutoOpenInspector) {
                this.SelectedNode = found;
            }
        }
    }

    public ngOnDestroy(): void {
        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }
    }

    // ── Positioning & L0 GraphLayoutEngine + D3 Drag Physics ────────────
    private static readonly LAYOUT_PADDING = 56; // Outer margin around laid-out nodes matching the badge/label halo clearance
    private static readonly GRID_CELL_WIDTH = 160; // Minimum horizontal spacing per grid cell (matches pre-L0 non-overlapping layout)
    private static readonly GRID_CELL_HEIGHT = 130; // Minimum vertical spacing per grid cell (matches pre-L0 non-overlapping layout)
    private static readonly HIERARCHY_COL_SPACING = 140; // Minimum horizontal spacing between sibling nodes in a hierarchy tier
    private static readonly HIERARCHY_ROW_SPACING = 140; // Minimum vertical spacing between hierarchy tiers
    private static readonly DEFAULT_CANVAS_WIDTH = 800; // Fallback viewport width when container dimensions are unavailable (e.g. SSR/jsdom)
    private static readonly DEFAULT_CANVAS_HEIGHT = 420; // Fallback viewport height when container dimensions are unavailable (e.g. SSR/jsdom)
    private static readonly DEFAULT_REPULSION = 420; // Default Coulomb repulsion constant for GraphLayoutEngine force simulation
    private static readonly DEFAULT_LINK_DISTANCE = 120; // Default ideal edge length for GraphLayoutEngine force simulation
    private static readonly DEFAULT_GRAVITY = 0.04; // Default centering gravity keeping disconnected components inside the viewport
    private static readonly DEFAULT_DAMPING = 0.85; // Default velocity damping factor for deterministic force convergence
    private static readonly DEFAULT_FORCE_SETTLE_STEPS = 160; // Tuning: default deterministic settling steps for GraphLayoutEngine force layout

    private toLayoutInputs(): { Nodes: GraphNodeInput[]; Edges: GraphEdgeInput[] } {
        const nodes: GraphNodeInput[] = this.Nodes.map((n) => ({
            ID: n.ID,
            Label: n.Label,
            Category: n.Category,
            Weight: n.Rank,
            ParentID: n.ParentID ?? null,
        }));
        const edges: GraphEdgeInput[] = this.Edges.map((e) => ({
            ID: e.ID,
            SourceID: e.SourceID,
            TargetID: e.TargetID,
            Label: e.Label,
            Weight: e.Weight,
            Directed: e.Direction !== 'undirected',
        }));
        return { Nodes: nodes, Edges: edges };
    }

    private buildHierarchyLayoutEdges(realEdges: GraphEdgeInput[]): GraphEdgeInput[] {
        const canonicalIdByNorm = new GraphIdMap<string>();
        for (const n of this.Nodes) {
            const norm = NormalizeGraphId(n.ID);
            if (norm && !canonicalIdByNorm.Has(norm)) {
                canonicalIdByNorm.Set(norm, n.ID);
            }
        }
        const existingPairs = new Set<string>();
        for (const e of realEdges) {
            existingPairs.add(`${NormalizeGraphId(e.SourceID)}->${NormalizeGraphId(e.TargetID)}`);
        }
        const merged: GraphEdgeInput[] = [...realEdges];
        for (const n of this.Nodes) {
            if (!n.ParentID) continue;
            const parentCanonicalId = canonicalIdByNorm.Get(n.ParentID);
            const nodeCanonicalId = canonicalIdByNorm.Get(n.ID);
            if (!parentCanonicalId || !nodeCanonicalId) continue;
            if (GraphIdsEqual(parentCanonicalId, nodeCanonicalId)) continue;
            const pairKey = `${NormalizeGraphId(parentCanonicalId)}->${NormalizeGraphId(nodeCanonicalId)}`;
            if (existingPairs.has(pairKey)) continue;
            existingPairs.add(pairKey);
            merged.push({
                ID: `__layout-parent__:${parentCanonicalId}->${nodeCanonicalId}`,
                SourceID: parentCanonicalId,
                TargetID: nodeCanonicalId,
                Directed: true,
            });
        }
        return merged;
    }

    private computeParentDepth(
        node: GraphNode,
        nodeById: GraphIdMap<GraphNode>,
    ): number {
        let depth = 0;
        let curr: GraphNode | undefined = node;
        const visited = new Set<string>();
        const startNorm = NormalizeGraphId(node.ID);
        if (startNorm) visited.add(startNorm);
        while (curr?.ParentID) {
            const pidNorm = NormalizeGraphId(curr.ParentID);
            if (!pidNorm || visited.has(pidNorm)) break;
            const parent = nodeById.Get(pidNorm);
            if (!parent) break;
            visited.add(pidNorm);
            depth++;
            curr = parent;
        }
        return depth;
    }

    private applyDeterministicLayout(mode: GraphLayoutMode): void {
        const width = this.getContainerWidth() || GraphViewComponent.DEFAULT_CANVAS_WIDTH;
        const height = this.getContainerHeight() || GraphViewComponent.DEFAULT_CANVAS_HEIGHT;
        const padding = GraphViewComponent.LAYOUT_PADDING;
        const { Nodes: nodeInputs, Edges: edgeInputs } = this.toLayoutInputs();

        let layoutWidth = width;
        let layoutHeight = height;
        let layoutEdges = edgeInputs;

        if (mode === 'grid' && this.Nodes.length > 0) {
            const cols = Math.max(1, Math.ceil(Math.sqrt(this.Nodes.length)));
            const rows = Math.max(1, Math.ceil(this.Nodes.length / cols));
            const maxDiameter = this.Nodes.reduce((max, n) => Math.max(max, (n.Radius || 26) * 2), 0);
            const cellW = Math.max(GraphViewComponent.GRID_CELL_WIDTH, maxDiameter + 40);
            const cellH = Math.max(GraphViewComponent.GRID_CELL_HEIGHT, maxDiameter + 40);
            layoutWidth = Math.max(width, padding * 2 + Math.max(0, cols - 1) * cellW);
            layoutHeight = Math.max(height, padding * 2 + Math.max(0, rows - 1) * cellH);
        } else if (mode === 'hierarchy' && this.Nodes.length > 0) {
            layoutEdges = this.buildHierarchyLayoutEdges(edgeInputs);
        }

        const result = GraphLayoutEngine.ComputeLayout(nodeInputs, layoutEdges, {
            Mode: mode,
            Width: layoutWidth,
            Height: layoutHeight,
            Padding: padding,
            Repulsion: Math.abs(this.Physics.Repulsion || GraphViewComponent.DEFAULT_REPULSION),
            LinkDistance: this.Physics.LinkDistance || GraphViewComponent.DEFAULT_LINK_DISTANCE,
            Gravity: this.Physics.Gravity || GraphViewComponent.DEFAULT_GRAVITY,
            Damping: this.Physics.Damping || GraphViewComponent.DEFAULT_DAMPING,
            Iterations: this.Physics.MaxIterations || GraphViewComponent.DEFAULT_FORCE_SETTLE_STEPS,
        });

        // Compute connected components and cycle stats from real edges only
        // so synthetic layout-only parent edges never distort graph metrics.
        if (layoutEdges === edgeInputs) {
            this.ConnectedComponentCount = result.ConnectedComponents.length;
            this.HasCycles = result.HasCycles;
        } else {
            this.ConnectedComponentCount = GraphLayoutEngine.FindConnectedComponents(nodeInputs, edgeInputs).length;
            this.HasCycles = GraphLayoutEngine.DetectCycle(nodeInputs, edgeInputs);
        }

        const coordMap = new GraphIdMap<{ X: number; Y: number }>();
        for (const p of result.Nodes) {
            coordMap.Set(p.ID, { X: p.X, Y: p.Y });
        }
        for (const node of this.Nodes) {
            const pt = coordMap.Get(node.ID);
            if (pt) {
                node.x = pt.X;
                node.y = pt.Y;
                node.X = pt.X;
                node.Y = pt.Y;
                node.vx = 0;
                node.vy = 0;
                node.VX = 0;
                node.VY = 0;
            }
        }

        if (mode === 'hierarchy' && this.Nodes.length > 0) {
            this.applyHierarchyTieringAndSpacing(width, padding, layoutEdges);
        }
    }

    /**
     * Ensures hierarchy mode honours explicit `HopDistance`, `ParentID` depth chains
     * (even when shortcut edges exist), and KnowledgeHub category tiers for isolated
     * mixed-category nodes, while enforcing minimum node spacing so `AutoFitToView`
     * handles zoom cleanly without overlapping nodes.
     */
    private applyHierarchyTieringAndSpacing(
        width: number,
        padding: number,
        layoutEdges: GraphEdgeInput[],
    ): void {
        const nodeById = new GraphIdMap<GraphNode>();
        const connectedIds = new Set<string>();
        const parentIds = new Set<string>();
        for (const n of this.Nodes) {
            const norm = NormalizeGraphId(n.ID);
            if (norm && !nodeById.Has(norm)) nodeById.Set(norm, n);
        }
        for (const n of this.Nodes) {
            if (n.ParentID && nodeById.Has(n.ParentID) && !GraphIdsEqual(n.ParentID, n.ID)) {
                const normParent = NormalizeGraphId(n.ParentID);
                if (normParent) parentIds.add(normParent);
            }
        }
        for (const e of layoutEdges) {
            connectedIds.add(NormalizeGraphId(e.SourceID));
            connectedIds.add(NormalizeGraphId(e.TargetID));
        }

        // Preserve L0 BFS vertical ordering as the baseline for edge-driven nodes.
        const distinctYs = Array.from(new Set(this.Nodes.map((n) => Math.round((n.Y ?? 0) * 100) / 100)))
            .sort((a, b) => a - b);
        const yToRank = new Map<number, number>();
        distinctYs.forEach((y, idx) => yToRank.set(y, idx));

        const hasMixedCategoryHints = this.Nodes.some(
            (n) => n.Category === 'Domain' || n.Category === 'grounding' || n.Category === 'chunk',
        );

        const tiers = new Map<number, GraphNode[]>();
        for (const n of this.Nodes) {
            const normId = NormalizeGraphId(n.ID);
            const hopDistance = this.getEffectiveHopDistance(n);
            let depth: number;
            if (typeof hopDistance === 'number' && Number.isFinite(hopDistance) && hopDistance >= 0) {
                depth = Math.floor(hopDistance);
            } else if (
                (n.ParentID && nodeById.Has(n.ParentID) && !GraphIdsEqual(n.ParentID, n.ID))
                || parentIds.has(normId)
            ) {
                depth = this.computeParentDepth(n, nodeById);
            } else if (connectedIds.has(normId)) {
                const roundedY = Math.round((n.Y ?? 0) * 100) / 100;
                depth = yToRank.get(roundedY) ?? 0;
            } else if (hasMixedCategoryHints) {
                if (n.Category === 'Domain') {
                    depth = 0;
                } else if (n.Category === 'grounding' || n.Category === 'chunk') {
                    depth = 2;
                } else {
                    depth = 1;
                }
            } else {
                const roundedY = Math.round((n.Y ?? 0) * 100) / 100;
                depth = yToRank.get(roundedY) ?? 0;
            }
            const bucket = tiers.get(depth) ?? [];
            bucket.push(n);
            tiers.set(depth, bucket);
        }

        const sortedDepths = Array.from(tiers.keys()).sort((a, b) => a - b);
        const maxDiameter = this.Nodes.reduce((max, n) => Math.max(max, (n.Radius || 26) * 2), 0);
        const colSpacing = Math.max(GraphViewComponent.HIERARCHY_COL_SPACING, maxDiameter + 36);
        const rowSpacing = Math.max(GraphViewComponent.HIERARCHY_ROW_SPACING, maxDiameter + 48);

        sortedDepths.forEach((depth, rowIdx) => {
            const row = tiers.get(depth) ?? [];
            row.sort((a, b) => (a.X ?? 0) - (b.X ?? 0) || a.ID.localeCompare(b.ID));
            const minSpan = Math.max(0, row.length - 1) * colSpacing;
            const rowWidth = Math.max(width - padding * 2, minSpan);
            const startX = (width - rowWidth) / 2;
            const y = padding + rowIdx * rowSpacing;
            row.forEach((node, colIdx) => {
                const x = row.length === 1
                    ? width / 2
                    : startX + (colIdx / (row.length - 1)) * rowWidth;
                node.x = Number(x.toFixed(2));
                node.y = Number(y.toFixed(2));
                node.X = node.x;
                node.Y = node.y;
            });
        });
    }

    private initializePositions(): void {
        const cx = this.getContainerWidth() / 2 || 400;
        const cy = this.getContainerHeight() / 2 || 250;

        this.Nodes.forEach((node, idx) => {
            if (node.x === undefined || node.y === undefined) {
                if (node.X !== undefined && node.Y !== undefined) {
                    node.x = node.X;
                    node.y = node.Y;
                } else {
                    // Deterministic golden-angle seeding (zero Math.random())
                    const angle = idx * 2.399963229728653;
                    const r = 40 * Math.sqrt(idx + 1);
                    node.x = cx + r * Math.cos(angle);
                    node.y = cy + r * Math.sin(angle);
                    node.X = node.x;
                    node.Y = node.y;
                }
                node.vx = 0;
                node.vy = 0;
                node.VX = 0;
                node.VY = 0;
            }
        });
    }

    public SimulatePhysics(): void {
        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }

        // Compute deterministic L0 coordinates for ALL 4 layout modes via GraphLayoutEngine
        this.applyDeterministicLayout(this.LayoutMode);

        if (this.LayoutMode !== 'force') {
            if (this.AutoFitOnLoad) {
                this.AutoFitToView();
            }
            this.cdr.markForCheck();
            return;
        }

        const cx = this.getContainerWidth() / 2 || 400;
        const cy = this.getContainerHeight() / 2 || 250;

        // Resolve endpoints to node objects so a case-skewed UUID or dangling
        // edge cannot throw "node not found" out of ngOnInit.
        const nodeById = new GraphIdMap<GraphNode>();
        for (const node of this.Nodes) {
            const key = NormalizeGraphId(node.ID);
            if (key) {
                nodeById.Set(key, node);
            }
        }
        const links: d3.SimulationLinkDatum<GraphNode>[] = [];
        for (const edge of this.Edges) {
            const source = nodeById.Get(edge.SourceID);
            const target = nodeById.Get(edge.TargetID);
            if (source && target) {
                links.push({ source, target });
            }
        }

        this.simulation = d3.forceSimulation<GraphNode>(this.Nodes)
            .force('link', d3.forceLink<GraphNode, d3.SimulationLinkDatum<GraphNode>>(links)
                .distance(this.Physics.LinkDistance || 120))
            .force('charge', d3.forceManyBody<GraphNode>()
                .strength(this.Physics.Repulsion || -450)
                .distanceMax(700))
            .force('collide', d3.forceCollide<GraphNode>((d: GraphNode) => (d.Radius || 26) + 16).iterations(2))
            .force('center', d3.forceCenter<GraphNode>(cx, cy));

        // Respect prefers-reduced-motion: settle immediately without live animation jitter
        this.simulation.stop();
        const prefersReduced = typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!prefersReduced) {
            for (let i = 0; i < 60; ++i) {
                this.simulation.tick();
            }
        }

        this.syncCoordinates();

        if (this.AutoFitOnLoad) {
            this.AutoFitToView();
        }

        this.simulation.on('tick', () => {
            this.syncCoordinates();
            this.cdr.markForCheck();
        });

        this.cdr.markForCheck();
    }

    private syncCoordinates(): void {
        for (const n of this.Nodes) {
            n.X = n.x;
            n.Y = n.y;
            n.VX = n.vx;
            n.VY = n.vy;
        }
    }

    // ── Public Programmatic Methods ───────────────────────────────────
    public ZoomIn(): void {
        this.Scale = Math.min(this.Scale * 1.2, 3.0);
        this.emitViewport();
    }

    public ZoomOut(): void {
        this.Scale = Math.max(this.Scale / 1.2, 0.3);
        this.emitViewport();
    }

    public FitToView(): void {
        this.AutoFitToView(40);
    }

    public AutoFitToView(padding = 40): void {
        if (!this.Nodes || this.Nodes.length === 0) return;

        const width = this.getContainerWidth() || 800;
        const height = this.getContainerHeight() || 420;

        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const n of this.Nodes) {
            const nx = n.x ?? n.X ?? 0;
            const ny = n.y ?? n.Y ?? 0;
            const r = (n.Radius || 26) + 20; // include badge & labels
            if (nx - r < minX) minX = nx - r;
            if (nx + r > maxX) maxX = nx + r;
            if (ny - r < minY) minY = ny - r;
            if (ny + r > maxY) maxY = ny + r;
        }

        if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minY) || !isFinite(maxY)) return;

        const bboxW = Math.max(maxX - minX, 100);
        const bboxH = Math.max(maxY - minY, 100);

        const scaleX = (width - padding * 2) / bboxW;
        const scaleY = (height - padding * 2) / bboxH;
        const targetScale = Math.min(Math.max(Math.min(scaleX, scaleY), 0.4), 1.25);

        this.Scale = targetScale;
        this.PanX = (width - (minX + maxX) * this.Scale) / 2;
        this.PanY = (height - (minY + maxY) * this.Scale) / 2;

        this.emitViewport();
        this.cdr.markForCheck();
    }

    public ResetViewport(): void {
        this.Scale = 1.0;
        this.PanX = 200;
        this.PanY = 150;
        this.emitViewport();
        this.announce('Viewport reset.');
    }

    public Refresh(): void {
        this.ApplyFilters();
        this.SimulatePhysics();
        this.announce(`Graph refreshed: ${this.FilteredNodes.length} nodes visible.`);
    }

    public Rearrange(): void {
        this.initializePositions();
        this.SimulatePhysics();
        this.announce(`Layout recomputed using ${this.LayoutMode} mode.`);
    }

    public SetLayoutMode(mode: GraphLayoutMode): void {
        const beforeEvent = new BeforeLayoutChangeEventArgs(mode, this.LayoutMode, this);
        this.BeforeLayoutChange.emit(beforeEvent);
        if (beforeEvent.Cancel) return;

        const prev = this.LayoutMode;
        this.LayoutMode = mode;
        this.SimulatePhysics();
        this.LayoutChanged.emit(new LayoutChangedEventArgs(mode, prev, this));
        this.announce(`Graph layout changed to ${mode}.`);
    }

    public SelectNode(id: string): void {
        const node = this.Nodes.find(n => GraphIdsEqual(n.ID, id));
        if (node) this.OnNodeClick(node, new MouseEvent('click'));
    }

    public ClearSelection(): void {
        this.SelectedNode = null;
        this.SelectedEdge = null;
        this.announce('Selection cleared.');
        this.cdr.markForCheck();
    }

    public SearchNodes(query: string): void {
        this.SearchQuery = query;
        this.ApplyFilters();
        this.announce(`${this.FilteredNodes.length} nodes match filter.`);
    }

    private getEffectiveHopDistance(node: GraphNode): number | undefined {
        const focusHop = this.neighborhoodHopDistances?.Get(node.ID);
        if (typeof focusHop === 'number' && Number.isFinite(focusHop) && focusHop >= 0) {
            return focusHop;
        }
        return node.HopDistance;
    }

    /** Filters the visible subgraph to the N-hop neighborhood around `nodeId` using L0 `GraphLayoutEngine`. */
    public FilterByNeighborhood(nodeId: string, maxHops: number = this.MaxHopDistance): void {
        const focusNode = this.Nodes.find((n) => GraphIdsEqual(n.ID, nodeId));
        if (!focusNode) return;
        const safeHops = Math.max(0, Math.floor(maxHops));
        const { Nodes: nodeInputs, Edges: edgeInputs } = this.toLayoutInputs();
        const result = GraphLayoutEngine.FilterNeighborhood(nodeInputs, edgeInputs, focusNode.ID, safeHops);
        this.NeighborhoodFocusNodeId = focusNode.ID;
        this.NeighborhoodMaxHops = safeHops;
        this.neighborhoodNodeIds = new Set(result.Nodes.map((n) => NormalizeGraphId(n.ID)));
        const hopDistances = new GraphIdMap<number>();
        for (const n of result.Nodes) {
            if (typeof n.HopDistance === 'number' && Number.isFinite(n.HopDistance) && n.HopDistance >= 0) {
                hopDistances.Set(n.ID, n.HopDistance);
            }
        }
        this.neighborhoodHopDistances = hopDistances;
        this.ApplyFilters();
        this.announce(`Focused ${safeHops}-hop neighborhood around ${focusNode.Label}: ${result.Nodes.length} nodes.`);
    }

    /** Clears any active N-hop neighborhood focus filter. */
    public ClearNeighborhoodFilter(): void {
        this.NeighborhoodFocusNodeId = null;
        this.NeighborhoodMaxHops = null;
        this.neighborhoodNodeIds = null;
        this.neighborhoodHopDistances = null;
        this.ApplyFilters();
        this.announce(`Neighborhood filter cleared. Showing ${this.FilteredNodes.length} nodes.`);
    }

    public GetState(): GraphViewState {
        return {
            LayoutMode: this.LayoutMode,
            ActiveCategoryFilter: this.ActiveCategoryFilter,
            SearchQuery: this.SearchQuery,
            SelectedNodeId: this.SelectedNode?.ID ?? null,
            NeighborhoodFocusNodeId: this.NeighborhoodFocusNodeId,
            NeighborhoodMaxHops: this.NeighborhoodMaxHops,
            Viewport: { Scale: this.Scale, PanX: this.PanX, PanY: this.PanY },
        };
    }

    public ApplyState(state: Partial<GraphViewState>): void {
        if (state.SearchQuery !== undefined) this.SearchQuery = state.SearchQuery;
        if (state.ActiveCategoryFilter !== undefined) this.ActiveCategoryFilter = state.ActiveCategoryFilter;
        if (state.LayoutMode !== undefined) this.LayoutMode = state.LayoutMode;
        if (state.NeighborhoodFocusNodeId) {
            this.FilterByNeighborhood(state.NeighborhoodFocusNodeId, state.NeighborhoodMaxHops ?? this.MaxHopDistance);
        } else if (state.NeighborhoodFocusNodeId === null) {
            this.NeighborhoodFocusNodeId = null;
            this.NeighborhoodMaxHops = null;
            this.neighborhoodNodeIds = null;
            this.neighborhoodHopDistances = null;
        }
        if (state.SelectedNodeId) {
            this.SelectedNode = this.Nodes.find((n) => GraphIdsEqual(n.ID, state.SelectedNodeId)) ?? null;
        } else if (state.SelectedNodeId === null) {
            this.SelectedNode = null;
        }
        if (state.Viewport) {
            this.Scale = state.Viewport.Scale;
            this.PanX = state.Viewport.PanX;
            this.PanY = state.Viewport.PanY;
        }
        this.ApplyFilters();
        this.SimulatePhysics();
    }

    public Export(format: 'json' | 'csv'): string {
        if (format === 'json') {
            return JSON.stringify(
                {
                    Nodes: this.FilteredNodes.map((n) => ({ ID: n.ID, Label: n.Label, Category: n.Category, Status: n.Status ?? 'Active', X: n.X, Y: n.Y })),
                    Edges: this.VisibleEdges.map((e) => ({ ID: e.ID, SourceID: e.SourceID, TargetID: e.TargetID, Label: e.Label })),
                },
                null,
                2,
            );
        }
        const esc = (v: string): string => {
            const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
            return `"${safe.replace(/"/g, '""')}"`;
        };
        const rows = ['Type,ID,Label,CategoryOrSource,StatusOrTarget'];
        for (const n of this.FilteredNodes) {
            rows.push(['node', esc(n.ID), esc(n.Label), esc(String(n.Category)), esc(String(n.Status ?? 'Active'))].join(','));
        }
        for (const e of this.VisibleEdges) {
            rows.push(['edge', esc(e.ID), esc(e.Label), esc(e.SourceID), esc(e.TargetID)].join(','));
        }
        return rows.join('\n');
    }

    public ExpandHops(nodeId: string, depth: number): void {
        const node = this.Nodes.find(n => GraphIdsEqual(n.ID, nodeId));
        if (!node) return;

        const currentHop = this.getEffectiveHopDistance(node) || 0;
        const beforeEvent = new BeforeHopExpandEventArgs(node, currentHop + depth, currentHop, this);
        this.BeforeHopExpand.emit(beforeEvent);
        if (beforeEvent.Cancel) return;

        // Fire after event for host listener to fetch incremental relations
        this.HopExpanded.emit(new HopExpandedEventArgs(node, [], [], currentHop + depth, this));
        this.announce(`Requested ${depth}-hop expansion from ${node.Label}.`);
    }

    // ── Event Handlers ────────────────────────────────────────────────
    public OnNodeClick(node: GraphNode, event: MouseEvent): void {
        event.stopPropagation();
        const beforeEvent = new BeforeNodeSelectEventArgs(node, this.SelectedNode, this);
        this.BeforeNodeSelect.emit(beforeEvent);
        if (beforeEvent.Cancel) return;

        const prev = this.SelectedNode;
        this.SelectedNode = node;
        this.SelectedEdge = null;
        this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
        this.announce(`Selected node ${node.Label}, ${this.GetCategoryLabel(node.Category)}.`);
        this.cdr.markForCheck();
    }

    public OnEdgeClick(edge: GraphEdge, event: MouseEvent): void {
        event.stopPropagation();
        const src = this.Nodes.find(n => GraphIdsEqual(n.ID, edge.SourceID)) || null;
        const tgt = this.Nodes.find(n => GraphIdsEqual(n.ID, edge.TargetID)) || null;

        const beforeEvent = new BeforeEdgeSelectEventArgs(edge, src, tgt, this);
        this.BeforeEdgeSelect.emit(beforeEvent);
        if (beforeEvent.Cancel) return;

        this.SelectedEdge = edge;
        this.EdgeSelected.emit(new EdgeSelectedEventArgs(edge, src, tgt, this));
        this.announce(`Selected relationship ${edge.Label}.`);
        this.cdr.markForCheck();
    }

    public OnNodeMouseEnter(node: GraphNode, event: MouseEvent): void {
        this.HoveredNode = node;
        const rect = this.WrapperRef?.nativeElement?.getBoundingClientRect();
        this.TooltipX = rect ? event.clientX - rect.left + 12 : 16;
        this.TooltipY = rect ? event.clientY - rect.top + 12 : 16;
        this.cdr.markForCheck();
    }

    public OnNodeMouseLeave(): void {
        this.HoveredNode = null;
        this.cdr.markForCheck();
    }

    public OnWrapperKeyDown(event: KeyboardEvent): void {
        if (!this.KeyboardNavigation) return;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        if (event.key === 'Escape') {
            if (this.NeighborhoodFocusNodeId) {
                this.ClearNeighborhoodFilter();
            } else {
                this.ClearSelection();
            }
        }
    }

    public OnNodeKeyDown(node: GraphNode, event: KeyboardEvent): void {
        if (!this.KeyboardNavigation) return;
        switch (event.key) {
            case 'Enter':
            case ' ':
                event.preventDefault();
                this.OnNodeClick(node, new MouseEvent('click'));
                break;
            case 'e':
            case 'E':
                event.preventDefault();
                this.ExpandHops(node.ID, 1);
                break;
            case 'f':
            case 'F':
                event.preventDefault();
                this.FilterByNeighborhood(node.ID, this.MaxHopDistance);
                break;
            case 'o':
            case 'O':
                event.preventDefault();
                this.NavigateToEntity(node);
                break;
            case 'ArrowRight':
            case 'ArrowDown':
                event.preventDefault();
                this.moveFocusToAdjacentNode(node, 1);
                break;
            case 'ArrowLeft':
            case 'ArrowUp':
                event.preventDefault();
                this.moveFocusToAdjacentNode(node, -1);
                break;
        }
    }

    public OnEdgeKeyDown(edge: GraphEdge, event: KeyboardEvent): void {
        if (!this.KeyboardNavigation) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.OnEdgeClick(edge, new MouseEvent('click'));
        }
    }

    public BuildNodeAriaLabel(node: GraphNode): string {
        const count = this.GetNodeEdgeCount(node.ID);
        const status = node.Status ? `, ${node.Status}` : '';
        return `${node.Label}, ${this.GetCategoryLabel(node.Category)}${status}, ${count} connection${count === 1 ? '' : 's'}`;
    }

    public NavigateToEntity(node: GraphNode): void {
        // Focal-node dblclick must not navigate away from the record this
        // graph is illustrating — the inspector already hides the navigate
        // button for the same reason.
        if (this.IsFocalNode(node)) {
            return;
        }
        const rawId = this.stripCategoryPrefix(String(node.Data?.['RecordID'] || node.Data?.['ID'] || node.ID));
        const defaultEntity = node.Category === 'person'
            ? 'MJ_BizApps_Common: People'
            : node.Category === 'organization'
                ? 'MJ_BizApps_Common: Organizations'
                : 'MJ: Entities';
        const entityName = String(node.Data?.['EntityName'] || defaultEntity);
        const beforeEvent = new BeforeNodeNavigateEventArgs(node, entityName, rawId, this);
        this.BeforeNodeNavigate.emit(beforeEvent);
        if (beforeEvent.Cancel) return;

        // Hosts navigate. This widget is L1A and must not import Explorer's
        // NavigationService — emit the intent and let the surface open the record.
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, entityName, rawId, this));
    }

    public NavigateToGrounding(node: GraphNode, grounding: GraphGroundingItem): void {
        const beforeEvent = new BeforeNodeNavigateEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this);
        this.BeforeNodeNavigate.emit(beforeEvent);
        if (beforeEvent.Cancel) return;
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this));
    }

    public TriggerNodeAction(node: GraphNode, action: GraphNodeActionKind, payload?: Record<string, unknown>): void {
        if (action === 'approve' && !this.CanApproveNodes) {
            return;
        }
        const beforeEvent = new BeforeNodeActionEventArgs(node, action, payload, this);
        this.BeforeNodeAction.emit(beforeEvent);
        if (beforeEvent.Cancel) return;
        this.NodeAction.emit(new NodeActionEventArgs(node, action, payload, this));
    }

    public ToggleCategoryFilter(category: string | null): void {
        const next = !category || (this.ActiveCategoryFilter && this.ActiveCategoryFilter.toLowerCase() === category.toLowerCase())
            ? null
            : category;
        const beforeEvent = new BeforeCategoryFilterEventArgs(next, this.ActiveCategoryFilter, this);
        this.BeforeCategoryFilter.emit(beforeEvent);
        if (beforeEvent.Cancel) return;
        this.ActiveCategoryFilter = next;
        this.ApplyFilters();
        this.CategoryFilterChanged.emit(this.ActiveCategoryFilter);
        this.announce(next ? `Filtered to category ${this.GetCategoryLabel(next)}.` : 'Category filter cleared.');
    }

    private moveFocusToAdjacentNode(current: GraphNode, delta: -1 | 1): void {
        const idx = this.FilteredNodes.findIndex((n) => GraphIdsEqual(n.ID, current.ID));
        if (idx < 0 || this.FilteredNodes.length === 0) return;
        const nextIdx = (idx + delta + this.FilteredNodes.length) % this.FilteredNodes.length;
        const next = this.FilteredNodes[nextIdx];
        const el = this.CanvasRef?.nativeElement?.querySelector<SVGGElement>(`[data-node-id="${next.ID}"]`);
        el?.focus();
    }

    private announce(message: string): void {
        this.LiveAnnouncement = message;
        this.cdr.markForCheck();
    }

    public IsCategoryFilterActive(category: string): boolean {
        return Boolean(this.ActiveCategoryFilter && this.ActiveCategoryFilter.toLowerCase() === category.toLowerCase());
    }

    // ── Mouse Drag & Pan Handlers ─────────────────────────────────────
    public OnCanvasMouseDown(event: MouseEvent): void {
        if (event.target === this.CanvasRef.nativeElement || (event.target as HTMLElement).tagName === 'svg') {
            this.IsPanning = true;
            this.panStartX = event.clientX - this.PanX;
            this.panStartY = event.clientY - this.PanY;
        }
    }

    public OnCanvasMouseMove(event: MouseEvent): void {
        if (this.IsPanning) {
            this.PanX = event.clientX - this.panStartX;
            this.PanY = event.clientY - this.panStartY;
            this.emitViewport();
            this.cdr.markForCheck();
        } else if (this.draggedNode) {
            const coords = this.getCanvasRelativeCoords(event);
            this.draggedNode.fx = coords.x;
            this.draggedNode.fy = coords.y;
            this.draggedNode.x = coords.x;
            this.draggedNode.y = coords.y;
            this.draggedNode.X = coords.x;
            this.draggedNode.Y = coords.y;
            this.cdr.markForCheck();
        }
    }

    public OnCanvasMouseUp(_event: MouseEvent): void {
        this.IsPanning = false;
        if (this.draggedNode) {
            this.draggedNode.fx = null;
            this.draggedNode.fy = null;
            this.draggedNode = null;
            if (this.simulation) {
                this.simulation.alphaTarget(0);
            }
        }
    }

    public OnCanvasWheel(event: WheelEvent): void {
        event.preventDefault();
        const delta = event.deltaY > 0 ? 0.9 : 1.1;
        this.Scale = Math.min(Math.max(this.Scale * delta, 0.3), 3.0);
        this.emitViewport();
        this.cdr.markForCheck();
    }

    public OnNodeMouseDown(node: GraphNode, event: MouseEvent): void {
        event.stopPropagation();
        this.draggedNode = node;
        node.fx = node.x ?? node.X;
        node.fy = node.y ?? node.Y;
        if (this.simulation) {
            this.simulation.alphaTarget(0.3).restart();
        }
    }

    private emitViewport(): void {
        this.ViewportTransform.emit(new ViewportTransformEventArgs({ Scale: this.Scale, PanX: this.PanX, PanY: this.PanY }, this));
        this.cdr.markForCheck();
    }

    private getCanvasRelativeCoords(event: MouseEvent): { x: number; y: number } {
        const canvas = this.CanvasRef?.nativeElement;
        if (!canvas) {
            return {
                x: (event.clientX - this.PanX) / this.Scale,
                y: (event.clientY - this.PanY) / this.Scale
            };
        }
        const rect = canvas.getBoundingClientRect();
        const mouseX = event.clientX - rect.left;
        const mouseY = event.clientY - rect.top;
        return {
            x: (mouseX - this.PanX) / this.Scale,
            y: (mouseY - this.PanY) / this.Scale
        };
    }

    private getContainerWidth(): number {
        return this.CanvasRef?.nativeElement?.clientWidth || this.WrapperRef?.nativeElement?.clientWidth || 800;
    }

    private getContainerHeight(): number {
        return this.CanvasRef?.nativeElement?.clientHeight || this.WrapperRef?.nativeElement?.clientHeight || 420;
    }

    // ── Helpers ───────────────────────────────────────────────────────
    public ApplyFilters(): void {
        const q = this.SearchQuery.trim().toLowerCase();
        const catFilter = this.ActiveCategoryFilter ? this.ActiveCategoryFilter.trim().toLowerCase() : null;
        const hopSet = this.neighborhoodNodeIds;
        this.FilteredNodes = this.Nodes.filter(n => {
            const matchesQuery = !q ||
                n.Label.toLowerCase().includes(q) ||
                Boolean(n.Sublabel && n.Sublabel.toLowerCase().includes(q)) ||
                Boolean(n.Description && n.Description.toLowerCase().includes(q));
            const matchesCat = !catFilter || (n.Category && n.Category.toLowerCase() === catFilter);
            const matchesHop = !hopSet || hopSet.has(NormalizeGraphId(n.ID));
            return matchesQuery && matchesCat && matchesHop;
        });
        this.cdr.markForCheck();
    }

    public get VisibleEdges(): GraphEdge[] {
        if (this.FilteredNodes.length === this.Nodes.length) {
            return this.Edges;
        }
        const visibleIds = new Set(this.FilteredNodes.map(n => NormalizeGraphId(n.ID)));
        return this.Edges.filter(
            e => visibleIds.has(NormalizeGraphId(e.SourceID)) && visibleIds.has(NormalizeGraphId(e.TargetID)),
        );
    }

    public get ConflictCount(): number {
        let count = 0;
        for (const e of this.Edges) {
            if (e.Label.toLowerCase().includes('contradict')) {
                count++;
            }
        }
        if (count === 0) {
            for (const n of this.Nodes) {
                if (n.Conflicts && n.Conflicts.length > 0) {
                    count += n.Conflicts.length;
                }
            }
        }
        return count;
    }

    public get ProposedCount(): number {
        let count = 0;
        for (const n of this.Nodes) {
            if (n.Status === 'Proposed') {
                count++;
            }
        }
        return count;
    }

    private static readonly defaultX = GraphViewComponent.prototype.GetNodeX;
    private static readonly defaultY = GraphViewComponent.prototype.GetNodeY;

    /**
     * Share a lazy first-match index for this check only. A full index on every
     * animation tick penalizes a large graph with just a few early endpoints.
     * Keep the original callback sequence when a consumer customizes either axis.
     */
    protected CreateEdgeLookup(edges: readonly GraphEdge[]): ((id: string) => GraphNode | undefined) | null {
        if (this.GetNodeX !== GraphViewComponent.defaultX || this.GetNodeY !== GraphViewComponent.defaultY) {
            return null;
        }
        if (edges.length < 2) {
            return id => this.Nodes.find(node => GraphIdsEqual(node.ID, id));
        }

        const nodes = this.Nodes;
        const byID = new GraphIdMap<GraphNode>();
        let next = 0;
        // GraphIdsEqual distinguishes absent IDs from strings that normalize to empty.
        let missing: GraphNode | undefined;
        return id => {
            const cached = id == null ? missing : byID.Get(id);
            if (cached) return cached;
            while (next < nodes.length) {
                const node = nodes[next++];
                const nodeID = node.ID;
                if (nodeID == null) {
                    missing ??= node;
                } else if (!byID.Has(nodeID)) {
                    byID.Set(nodeID, node);
                }
                if (GraphIdsEqual(nodeID, id)) return node;
            }
            return undefined;
        };
    }

    protected NodeX(node?: GraphNode): number { return node?.X ?? node?.x ?? 0; }
    protected NodeY(node?: GraphNode): number { return node?.Y ?? node?.y ?? 0; }

    public GetNodeX(id: string): number {
        return this.NodeX(this.Nodes.find(n => GraphIdsEqual(n.ID, id)));
    }

    public GetNodeY(id: string): number {
        return this.NodeY(this.Nodes.find(n => GraphIdsEqual(n.ID, id)));
    }

    public GetCategoryConfig(category?: string): GraphCategoryConfig {
        const key = String(category || '').toLowerCase();
        const found = this.Categories?.find(c => c.Category.toLowerCase() === key);
        if (found) return found;

        const builtin = DEFAULT_GRAPH_CATEGORIES.find(c => c.Category.toLowerCase() === key);
        if (builtin) return builtin;

        // Deterministic palette hash for arbitrary consumer-defined categories
        const hash = Math.abs(key.split('').reduce((acc, ch) => ((acc << 5) - acc) + ch.charCodeAt(0), 0));
        const fallbackColor = DYNAMIC_CATEGORY_PALETTE[hash % DYNAMIC_CATEGORY_PALETTE.length];
        const formattedLabel = category ? category.charAt(0).toUpperCase() + category.slice(1) : 'Item';
        return {
            Category: category || 'custom',
            Label: formattedLabel,
            Color: fallbackColor,
            IconClass: 'fa-solid fa-circle-dot'
        };
    }

    public get ActiveCategories(): GraphCategoryConfig[] {
        const present = new Set<string>();
        for (const n of this.Nodes) {
            if (n.Category) present.add(n.Category.toLowerCase());
        }
        const result: GraphCategoryConfig[] = [];
        for (const catKey of present) {
            result.push(this.GetCategoryConfig(catKey));
        }
        return result.sort((a, b) => (a.Rank ?? 999) - (b.Rank ?? 999));
    }

    public GetCategoryLabel(category?: string): string {
        return this.GetCategoryConfig(category).Label;
    }

    public GetNodeColor(node: GraphNode): string {
        return node.Color ?? this.GetCategoryConfig(node.Category).Color;
    }

    public GetNodeIcon(node: GraphNode): string {
        return node.IconClass ?? this.GetCategoryConfig(node.Category).IconClass ?? 'fa-solid fa-circle-dot';
    }

    public GetNodeGlyphText(node: GraphNode): string {
        if (node.Badge) return node.Badge;
        if (node.Rank !== undefined) return `#${node.Rank}`;
        if (node.Category === 'chunk') return '§';
        if (node.Category === 'grounding') return '⚡';
        return node.Label ? node.Label.slice(0, 2).toUpperCase() : '•';
    }

    public GetEdgeStroke(edge: GraphEdge): string {
        if (this.IsEdgeHighlighted(edge)) return '#38bdf8';
        if (edge.Color) return edge.Color;
        const lbl = edge.Label.toLowerCase();
        if (lbl.includes('contradict')) return '#f43f5e';
        if (lbl === 'defines' || lbl === 'measures' || lbl === 'implements' || lbl === 'describes') return '#10b981';
        return '#475569';
    }

    public GetEdgeStrokeWidth(edge: GraphEdge): number {
        if (this.IsEdgeHighlighted(edge)) return 3;
        if (edge.Weight !== undefined) return Math.max(1.5, Math.min(edge.Weight * 2.5, 3.5));
        if (edge.Label.toLowerCase().includes('contradict')) return 2.5;
        return 1.8;
    }

    public GetEdgeDashArray(edge: GraphEdge): string | null {
        if (edge.Style === 'dashed' || edge.Label.toLowerCase().includes('contradict')) return '6,4';
        if (edge.Style === 'dotted' || edge.Label === 'SourcedFrom' || edge.Label === 'Mentions') return '3,3';
        return null;
    }

    public GetEdgeMarkerEnd(edge: GraphEdge): string | null {
        if (edge.Direction === 'undirected') return null;
        if (this.IsEdgeHighlighted(edge)) return 'url(#mj-arrow-highlight)';
        const lbl = edge.Label.toLowerCase();
        if (lbl.includes('contradict')) return 'url(#mj-arrow-conflict)';
        if (lbl === 'defines' || lbl === 'measures' || lbl === 'implements' || lbl === 'describes') return 'url(#mj-arrow-grounding)';
        return 'url(#mj-arrow-default)';
    }

    public GetNodeEdgeCount(id: string): number {
        return this.Edges.filter(e => GraphIdsEqual(e.SourceID, id) || GraphIdsEqual(e.TargetID, id)).length;
    }

    public IsEdgeHighlighted(edge: GraphEdge): boolean {
        return GraphIdsEqual(this.SelectedEdge?.ID, edge.ID) ||
            GraphIdsEqual(this.SelectedNode?.ID, edge.SourceID) ||
            GraphIdsEqual(this.SelectedNode?.ID, edge.TargetID);
    }

    /**
     * Whether this node is the selected one. Exists as a method because the template cannot call
     * an imported function directly, and the comparison must go through GraphIdsEqual rather than ===.
     */
    public IsNodeSelected(node: GraphNode): boolean {
        return GraphIdsEqual(this.SelectedNode?.ID, node.ID);
    }

    public TruncateLabel(text: string, maxLen: number): string {
        if (!text) return '';
        return text.length > maxLen ? text.substring(0, maxLen - 1) + '…' : text;
    }

    public IsFocalNode(node: GraphNode): boolean {
        if (!node || !this.FocalNodeId) return false;
        const focalClean = this.stripCategoryPrefix(this.FocalNodeId).toLowerCase();
        const nodeClean = this.stripCategoryPrefix(node.ID).toLowerCase();
        const dataClean = node.Data?.['ID'] ? String(node.Data['ID']).toLowerCase() : '';
        return GraphIdsEqual(node.ID, this.FocalNodeId) || nodeClean === focalClean || dataClean === focalClean;
    }

    /**
     * Hosts prefix node IDs with `{category}:`. Categories are dynamic
     * (`organization`, `asset`, `group`, plus caller keys), so strip any
     * known-category prefix rather than a hardcoded subset.
     */
    private stripCategoryPrefix(id: string): string {
        const idx = id.indexOf(':');
        if (idx <= 0) {
            return id;
        }
        const prefix = id.slice(0, idx).toLowerCase();
        const known =
            this.Categories?.some(c => c.Category.toLowerCase() === prefix) ||
            DEFAULT_GRAPH_CATEGORIES.some(c => c.Category.toLowerCase() === prefix);
        return known ? id.slice(idx + 1) : id;
    }
}
