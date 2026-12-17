import { Component, Input, OnChanges, SimpleChanges, OnDestroy, ViewChild, ElementRef, AfterViewInit, ChangeDetectorRef, ChangeDetectionStrategy, ViewContainerRef, ComponentRef, Output, EventEmitter } from '@angular/core';
import { Subject, interval, Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { ExecutionNodeComponent } from './agent-execution-node.component';
import { MJAIAgentRunEntityExtended, MJAIAgentRunStepEntityExtended } from '@memberjunction/ai-core-plus';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Progress message with display mode
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ProgressMessage {
    id: string;
    message: string;
    timestamp: Date;
    displayMode: 'live' | 'historical' | 'both';
    metadata?: Record<string, unknown>;
}

/**
 * Mode for the execution monitor component
 */
export type ExecutionMonitorMode = 'live' | 'historical';

/**
 * Execution statistics for display
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ExecutionStats {
    totalSteps: number;
    completedSteps: number;
    failedSteps: number;
    totalTokens: number;
    totalCost: number;
    stepsByType: Record<string, number>;
    totalDuration?: number;
    totalPrompts: number;
}

/**
 * AgentExecutionMonitor Component
 * 
 * A reusable component for visualizing AI agent execution flow in real-time or historically.
 * Displays a hierarchical tree of execution steps with status, timing, and preview information.
 * 
 * Features:
 * - Real-time updates for live executions
 * - Historical playback for completed executions
 * - Collapsible tree structure
 * - Step status indicators with animations
 * - Execution statistics
 * - Token usage and cost tracking
 * - Error display
 * - Input/output preview
 */
@Component({
  standalone: false,
    selector: 'mj-agent-execution-monitor',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="execution-monitor" [class.live-mode]="mode === 'live'">
            <!-- Header -->
            <div class="monitor-header">
                <div class="header-title">
                    <i class="fa-solid fa-diagram-project"></i>
                    <span>Execution Monitor</span>
                    @if (mode === 'live') {
                        <span class="live-indicator">
                            <span class="pulse"></span>
                            LIVE
                        </span>
                    }
                </div>
                @if (currentStep && mode === 'live') {
                    <div class="current-status">
                        <span class="status-label">Current:</span>
                        <span class="step-name">{{ currentStep.StepName }}</span>
                    </div>
                }
                @if (mode === 'historical' && agentRun && isExecutionComplete()) {
                    <button class="view-run-btn" (click)="onViewRunClick()">
                        <i class="fa-solid fa-external-link-alt"></i>
                        View {{ runType === 'agent' ? 'Agent' : 'Prompt' }} Run
                    </button>
                }
            </div>

            <!-- Execution Tree -->
            <div class="execution-tree" 
                 #executionTreeContainer
                 [class.has-content]="hasContent()"
                 (scroll)="onScroll($event)"
                 (click)="onUserInteraction()">
                <!-- Always render the container, but show empty state when no data -->
                <div #executionNodesContainer class="nodes-container">
                </div>
                @if (!agentRun && liveSteps.length === 0) {
                    <mj-empty-state
                        Icon="fa-solid fa-hourglass-start"
                        Title="Waiting for execution to begin..."
                        Size="compact" />
                }
            </div>

            <!-- Statistics Footer -->
            <div class="monitor-footer">
                <div class="stats-grid">
                    <div class="stat-item">
                        <span class="stat-label">Steps</span>
                        <span class="stat-value">
                            {{ stats.completedSteps }}/{{ stats.totalSteps }}
                            @if (stats.failedSteps > 0) {
                                <span class="failed-count">({{ stats.failedSteps }} failed)</span>
                            }
                        </span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">Prompts</span>
                        <span class="stat-value">{{ stats.totalPrompts }}</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">Tokens</span>
                        <span class="stat-value">{{ stats.totalTokens.toLocaleString() }}</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-label">Cost</span>
                        <span class="stat-value">\${{ stats.totalCost.toFixed(4) }}</span>
                    </div>
                    @if (stats.totalDuration) {
                        <div class="stat-item">
                            <span class="stat-label">Duration</span>
                            <span class="stat-value">{{ formatDuration(stats.totalDuration) }}</span>
                        </div>
                    }
                </div>
                @if (getStepTypes().length > 0) {
                    <div class="step-types">
                        @for (type of getStepTypes(); track type) {
                            <span class="type-badge">
                                {{ stats.stepsByType[type] }} {{ pluralizeStepType(type, stats.stepsByType[type]) }}
                            </span>
                        }
                    </div>
                }
            </div>
        </div>
    `,
    styles: [`
        :host {
            display: flex;
            flex-direction: column;
            height: 100%;
            overflow: hidden;
        }
        
        .execution-monitor {
            display: flex;
            flex-direction: column;
            flex: 1;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            border-radius: 8px;
            overflow: hidden;
        }

        /* Header */
        .monitor-header {
            padding: 16px;
            background: var(--mj-bg-surface-card);
            border-bottom: 1px solid var(--mj-border-default);
        }

        .header-title {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 16px;
            font-weight: 600;
            color: var(--mj-text-primary);
            margin-bottom: 8px;
        }

        .header-title i {
            color: var(--mj-brand-primary);
        }

        .live-indicator {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 8px;
            background: var(--mj-status-error);
            color: var(--mj-status-on-error);
            border-radius: 4px;
            font-size: 11px;
            font-weight: 600;
            letter-spacing: 0.5px;
        }

        .pulse {
            display: inline-block;
            width: 8px;
            height: 8px;
            background: white;
            border-radius: 50%;
            animation: pulse 2s infinite;
        }

        @keyframes pulse {
            0% { opacity: 1; transform: scale(1); }
            50% { opacity: 0.5; transform: scale(0.8); }
            100% { opacity: 1; transform: scale(1); }
        }

        .current-status {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 13px;
            color: var(--mj-text-secondary);
        }

        .status-label {
            font-weight: 500;
        }

        .agent-path {
            color: var(--mj-text-muted);
        }

        .step-name {
            color: var(--mj-text-primary);
            font-weight: 500;
        }

        /* Execution Tree */
        .execution-tree {
            flex: 1;
            overflow-y: auto;
            overflow-x: auto;
            padding: 16px;
            min-height: 0;
        }
        
        .nodes-container {
            /* No extra padding needed, indentation handled by node margins */
        }

        .execution-tree mj-empty-state {
            height: 100%;
        }

        /* Tree Nodes - These styles are for reference only, actual rendering is done by ExecutionNodeComponent */
        .tree-node {
            margin-bottom: 4px;
        }

        /* Footer */
        .monitor-footer {
            padding: 16px;
            background: var(--mj-bg-surface-card);
            border-top: 1px solid var(--mj-border-default);
        }

        .stats-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
            gap: 16px;
            margin-bottom: 12px;
        }

        .stat-item {
            text-align: center;
        }

        .stat-label {
            display: block;
            font-size: 11px;
            color: var(--mj-text-secondary);
            text-transform: uppercase;
            letter-spacing: 0.5px;
            margin-bottom: 4px;
        }

        .stat-value {
            display: block;
            font-size: 16px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }

        .failed-count {
            color: var(--mj-status-error);
            font-size: 12px;
            font-weight: normal;
        }

        .step-types {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            justify-content: center;
        }

        .type-badge {
            display: inline-block;
            padding: 4px 8px;
            background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            border-radius: 4px;
            font-size: 12px;
            font-weight: 500;
        }

        /* View Run Button */
        .view-run-btn {
            background: var(--mj-brand-primary);
            color: var(--mj-text-inverse);
            border: none;
            padding: 6px 12px;
            border-radius: 4px;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            gap: 6px;
            transition: all 0.2s ease;
            margin-left: auto;
        }

        .view-run-btn:hover {
            background: var(--mj-brand-primary-hover);
            transform: translateY(-1px);
            box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        }
        
        .view-run-btn i {
            font-size: 12px;
        }

        /* Responsive */
        @media (max-width: 768px) {
            .monitor-header {
                padding: 12px;
            }

            .execution-tree {
                padding: 12px;
            }
        }
    `]
})
export class AgentExecutionMonitorComponent implements OnChanges, OnDestroy, AfterViewInit {
    @Input() Mode: ExecutionMonitorMode = 'historical';

    /** @deprecated Use {@link Mode}. */
    @Input() set mode(value: ExecutionMonitorMode) {
      this.Mode = value;
    }
    /** @deprecated Use {@link Mode}. */
    get mode(): ExecutionMonitorMode {
      return this.Mode;
    }
    @Input() AgentRun: MJAIAgentRunEntityExtended | null = null;

    /** @deprecated Use {@link AgentRun}. */
    @Input() set agentRun(value: MJAIAgentRunEntityExtended | null) {
      this.AgentRun = value;
    }
    /** @deprecated Use {@link AgentRun}. */
    get agentRun(): MJAIAgentRunEntityExtended | null {
      return this.AgentRun;
    } // For historical mode
    @Input() LiveSteps: MJAIAgentRunStepEntityExtended[] = [];

    /** @deprecated Use {@link LiveSteps}. */
    @Input() set liveSteps(value: MJAIAgentRunStepEntityExtended[]) {
      this.LiveSteps = value;
    }
    /** @deprecated Use {@link LiveSteps}. */
    get liveSteps(): MJAIAgentRunStepEntityExtended[] {
      return this.LiveSteps;
    } // For live mode streaming
    @Input() AutoExpand: boolean = true;

    /** @deprecated Use {@link AutoExpand}. */
    @Input() set autoExpand(value: boolean) {
      this.AutoExpand = value;
    }
    /** @deprecated Use {@link AutoExpand}. */
    get autoExpand(): boolean {
      return this.AutoExpand;
    } // Auto-expand nodes in live mode
    @Input() RunId: string | null = null;

    /** @deprecated Use {@link RunId}. */
    @Input() set runId(value: string | null) {
      this.RunId = value;
    }
    /** @deprecated Use {@link RunId}. */
    get runId(): string | null {
      return this.RunId;
    } // ID of the run (agent or prompt)
    @Input() RunType: 'agent' | 'prompt' = 'agent';

    /** @deprecated Use {@link RunType}. */
    @Input() set runType(value: 'agent' | 'prompt') {
      this.RunType = value;
    }
    /** @deprecated Use {@link RunType}. */
    get runType(): 'agent' | 'prompt' {
      return this.RunType;
    } // Type of run
    
    @Output() ViewRunClick = new EventEmitter<{ runId: string; runType: 'agent' | 'prompt' }>();

    /**
     * @deprecated Use {@link ViewRunClick}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (viewRunClick) keeps working. Must stay AFTER ViewRunClick: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() viewRunClick = this.ViewRunClick;
    
    @ViewChild('executionTreeContainer') ExecutionTreeContainer!: ElementRef<HTMLDivElement>;

    /** @deprecated Use {@link ExecutionTreeContainer}. */
    get executionTreeContainer(): ElementRef<HTMLDivElement> {
      return this.ExecutionTreeContainer;
    }
    /** @deprecated Use {@link ExecutionTreeContainer}. */
    set executionTreeContainer(value: ElementRef<HTMLDivElement>) {
      this.ExecutionTreeContainer = value;
    }
    @ViewChild('executionNodesContainer', { read: ViewContainerRef }) ExecutionNodesContainer!: ViewContainerRef;

    /** @deprecated Use {@link ExecutionNodesContainer}. */
    get executionNodesContainer(): ViewContainerRef {
      return this.ExecutionNodesContainer;
    }
    /** @deprecated Use {@link ExecutionNodesContainer}. */
    set executionNodesContainer(value: ViewContainerRef) {
      this.ExecutionNodesContainer = value;
    }
    
    // Store the currently rendered steps for UI state management
    CurrentStep: MJAIAgentRunStepEntityExtended | null = null;

    /** @deprecated Use {@link CurrentStep}. */
    get currentStep(): MJAIAgentRunStepEntityExtended | null {
      return this.CurrentStep;
    }
    /** @deprecated Use {@link CurrentStep}. */
    set currentStep(value: MJAIAgentRunStepEntityExtended | null) {
      this.CurrentStep = value;
    }
    
    // Track component references for dynamic components
    private nodeComponentMap = new Map<string, ComponentRef<ExecutionNodeComponent>>();
    
    // UI state management - track expanded states separately from entities
    private expandedStates = new Map<string, boolean>();
    private detailsExpandedStates = new Map<string, boolean>();
    Stats: ExecutionStats = {
        totalSteps: 0,
        completedSteps: 0,
        failedSteps: 0,
        totalTokens: 0,
        totalCost: 0,
        stepsByType: {},
        totalPrompts: 0
    };

    /** @deprecated Use {@link Stats}. */
    get stats(): ExecutionStats {
      return this.Stats;
    }
    /** @deprecated Use {@link Stats}. */
    set stats(value: ExecutionStats) {
      this.Stats = value;
    }
    
    // User interaction tracking
    private userHasInteracted = false;
    private userHasScrolled = false;
    private isAutoScrolling = false;
    private lastScrollPosition = 0;
    private scrollThreshold = 50; // pixels from bottom to consider "at bottom"
    
    // View initialization flag
    private viewInitialized = false;
    
    // Track processed step IDs to avoid duplication
    private processedStepIds = new Set<string>();
    
    // Track which nodes were added in the current update
    private newlyAddedNodeIds = new Set<string>();
    
    // Temporary storage for parsed metadata
    private lastParsedAgentData: any = null;
    private lastParsedActionData: any = null;
    
    private destroy$ = new Subject<void>();
    private updateSubscription?: Subscription;
    
    constructor(private cdr: ChangeDetectorRef) {}
    
    ngOnChanges(changes: SimpleChanges): void {
        console.log('🔄 Execution Monitor ngOnChanges:', {
            agentRunChanged: !!changes['agentRun'],
            liveStepsChanged: !!changes['liveSteps'],
            modeChanged: !!changes['mode'],
            hasAgentRun: !!this.AgentRun,
            liveStepsCount: this.LiveSteps?.length || 0
        });
        
        // Handle agent run changes (historical mode)
        if (changes['agentRun'] && this.Mode === 'historical') {
            const oldRun = changes['agentRun'].previousValue;
            const newRun = changes['agentRun'].currentValue;
            
            console.log('📊 Agent run changed:', {
                oldRunExists: !!oldRun,
                newRunExists: !!newRun,
                oldRunId: oldRun?.ID,
                newRunId: newRun?.ID,
                stepsCount: newRun?.Steps?.length
            });
            
            // Only clear if it's actually a different execution (different ID)
            const isDifferentExecution = (!oldRun && newRun) || 
                                       (oldRun && newRun && !UUIDsEqual(oldRun.ID, newRun.ID)) ||
                                       (oldRun && !newRun);
            
            if (isDifferentExecution) {
                console.log('🗑️ Clearing for different agent run');
                this.processedStepIds.clear();
                this.newlyAddedNodeIds.clear();
                this.expandedStates.clear();
                this.detailsExpandedStates.clear();
                this.clearNodeComponents();
                this.CurrentStep = null;
            }
            
            // Always process the agent run data (will handle updates to existing run)
            if (newRun) {
                this.processAgentRun();
            }
        }
        
        // Handle live steps changes (live mode)
        if (changes['liveSteps'] && this.Mode === 'live') {
            const oldSteps = changes['liveSteps'].previousValue;
            const newSteps = changes['liveSteps'].currentValue;
            
            console.log('📊 Live steps changed:', {
                oldCount: oldSteps?.length || 0,
                newCount: newSteps?.length || 0
            });
            
            // Process live steps
            this.processLiveSteps();
        }
        
        // Handle mode changes
        if (changes['mode'] && !changes['mode'].firstChange) {
            const previousMode = changes['mode'].previousValue;
            const currentMode = changes['mode'].currentValue;
            
            console.log('🔄 Mode changed:', { previousMode, currentMode });
            
            // Clear everything when switching modes
            this.processedStepIds.clear();
            this.newlyAddedNodeIds.clear();
            this.expandedStates.clear();
            this.detailsExpandedStates.clear();
            this.clearNodeComponents();
            this.CurrentStep = null;
            
            // Stop live updates when switching away from live mode
            if (previousMode === 'live' && this.updateSubscription) {
                this.updateSubscription.unsubscribe();
                this.updateSubscription = undefined;
            }
            
            // Process data for the new mode
            if (currentMode === 'historical' && this.AgentRun) {
                this.processAgentRun();
            } else if (currentMode === 'live') {
                this.setupLiveUpdates();
            }
        }
    }
    
    ngAfterViewInit(): void {
        this.viewInitialized = true;
        
        console.log('🎯 View initialized, checking for pending data:', {
            hasAgentRun: !!this.AgentRun,
            hasLiveSteps: this.LiveSteps?.length > 0,
            hasContainer: !!this.ExecutionNodesContainer
        });
        
        // Initial setup for scroll behavior
        if (this.Mode === 'live') {
            this.checkIfUserAtBottom();
        }
        
        // If we have data waiting to be rendered, render it now
        if (this.Mode === 'historical' && this.AgentRun && this.nodeComponentMap.size === 0) {
            console.log('⚡ Processing agent run after view init');
            this.processAgentRun();
        } else if (this.Mode === 'live' && this.LiveSteps?.length > 0) {
            console.log('⚡ Processing live steps after view init');
            this.processLiveSteps();
        }
    }
    
    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        if (this.updateSubscription) {
            this.updateSubscription.unsubscribe();
            this.updateSubscription = undefined;
        }
        this.clearNodeComponents();
    }
    
    /**
     * Clear all dynamically created components
     */
    private clearNodeComponents(): void {
        this.nodeComponentMap.forEach(ref => ref.destroy());
        this.nodeComponentMap.clear();
        if (this.ExecutionNodesContainer) {
            this.ExecutionNodesContainer.clear();
        }
    }
    
    /**
     * Process agent run for historical mode
     */
    private processAgentRun(): void {
        console.log('⚙️ Processing agent run:', {
            hasAgentRun: !!this.AgentRun,
            stepsCount: this.AgentRun?.Steps?.length || 0,
            viewInitialized: this.viewInitialized,
            hasContainer: !!this.ExecutionNodesContainer
        });
        
        if (!this.AgentRun || !this.viewInitialized || !this.ExecutionNodesContainer) {
            console.warn('⚠️ Cannot process agent run:', {
                agentRun: !this.AgentRun ? 'missing' : 'present',
                viewInitialized: this.viewInitialized ? 'yes' : 'no',
                container: !this.ExecutionNodesContainer ? 'missing' : 'present'
            });
            return;
        }
        
        // Clear existing components
        this.clearNodeComponents();
        
        // Render the agent run steps
        if (this.AgentRun.Steps && this.AgentRun.Steps.length > 0) {
            console.log('🎨 Rendering', this.AgentRun.Steps.length, 'steps');
            this.renderSteps(this.AgentRun.Steps, 0, []);
            console.log('✅ Finished rendering, container now has', this.ExecutionNodesContainer.length, 'components');
        } else {
            console.warn('⚠️ No steps to render');
        }
        
        // Calculate statistics
        this.calculateStats();
        
        // Trigger change detection after rendering all components
        this.cdr.detectChanges();
    }
    
    /**
     * Process live steps for live mode
     */
    private processLiveSteps(): void {
        console.log('⚙️ Processing live steps:', {
            stepsCount: this.LiveSteps?.length || 0,
            viewInitialized: this.viewInitialized,
            hasContainer: !!this.ExecutionNodesContainer
        });
        
        if (!this.LiveSteps || !this.viewInitialized || !this.ExecutionNodesContainer) {
            return;
        }
        
        // Append new steps without clearing existing ones
        this.appendNewLiveSteps(this.LiveSteps);
        
        // Trigger change detection after appending live steps
        this.cdr.detectChanges();
        
        // Set up live update monitoring if not already set up
        if (!this.updateSubscription) {
            this.setupLiveUpdates();
        }
    }
    
    /**
     * Render steps recursively with proper hierarchy
     */
    private renderSteps(steps: MJAIAgentRunStepEntityExtended[], depth: number, agentPath: string[]): void {
        console.log('🎨 Rendering steps:', {
            count: steps.length,
            depth,
            agentPath
        });
        
        // Sort steps by StepNumber to ensure proper ordering
        const sortedSteps = [...steps].sort((a, b) => (a.StepNumber || 0) - (b.StepNumber || 0));
        
        for (const step of sortedSteps) {
            // Skip if already processed in live mode
            if (this.processedStepIds.has(step.ID)) {
                continue;
            }
            
            // Create component for this step
            this.createStepComponent(step, depth, agentPath);
            
            // Mark as processed
            this.processedStepIds.add(step.ID);
            
            // Handle sub-agent recursion
            if (step.StepType === 'Sub-Agent' && step.SubAgentRun?.Steps) {
                const subAgentPath = [...agentPath, step.SubAgentRun.Agent || 'Sub-Agent'];
                this.renderSteps(step.SubAgentRun.Steps, depth + 1, subAgentPath);
            }
        }
    }
    
    /**
     * Create a component for a step
     */
    private createStepComponent(
        step: MJAIAgentRunStepEntityExtended, 
        depth: number, 
        agentPath: string[]
    ): ComponentRef<ExecutionNodeComponent> {
        // Ensure container exists
        if (!this.ExecutionNodesContainer) {
            console.error('❌ executionNodesContainer not available');
            throw new Error('executionNodesContainer ViewContainerRef not initialized');
        }
        
        const componentRef = this.ExecutionNodesContainer.createComponent(ExecutionNodeComponent);
        const instance = componentRef.instance;
        
        console.log('🔨 Creating component for step:', {
            stepId: step.ID,
            stepName: step.StepName,
            depth,
            containerLength: this.ExecutionNodesContainer.length,
            hostElement: componentRef.location.nativeElement
        });
        
        // Pass the step data with UI state information
        instance.step = step;
        instance.depth = depth;
        instance.agentPath = agentPath;
        instance.expanded = this.expandedStates.get(step.ID) || false;
        instance.detailsExpanded = this.detailsExpandedStates.get(step.ID) || false;
        
        // Subscribe to outputs
        instance.toggleNode.subscribe(() => this.toggleStepExpansion(step));
        instance.toggleDetails.subscribe(() => this.toggleStepDetails(step));
        instance.userInteracted.subscribe(() => this.OnUserInteraction());
        
        // Store reference
        this.nodeComponentMap.set(step.ID, componentRef);
        
        // Log the component state after setup
        console.log('✅ Component created and configured:', {
            stepId: step.ID,
            hasData: !!instance.step,
            isAttached: componentRef.hostView.destroyed === false
        });
        
        return componentRef;
    }
    
    /**
     * Toggle step expansion
     */
    private toggleStepExpansion(step: MJAIAgentRunStepEntityExtended): void {
        const currentState = this.expandedStates.get(step.ID) || false;
        this.expandedStates.set(step.ID, !currentState);
        this.userHasInteracted = true;
        
        // Update the component
        const componentRef = this.nodeComponentMap.get(step.ID);
        if (componentRef) {
            componentRef.instance.expanded = !currentState;
            componentRef.changeDetectorRef.detectChanges();
        }
        
        this.cdr.markForCheck();
    }
    
    /**
     * Toggle step details expansion
     */
    private toggleStepDetails(step: MJAIAgentRunStepEntityExtended): void {
        const currentState = this.detailsExpandedStates.get(step.ID) || false;
        this.detailsExpandedStates.set(step.ID, !currentState);
        
        // Update the component
        const componentRef = this.nodeComponentMap.get(step.ID);
        if (componentRef) {
            componentRef.instance.detailsExpanded = !currentState;
            componentRef.changeDetectorRef.detectChanges();
        }
    }
    
    
    /**
     * Get step type CSS class for styling
     */
    private getStepTypeClass(stepType: string): string {
        const typeMap: Record<string, string> = {
            'Validation': 'validation',
            'Prompt': 'prompt',
            'Actions': 'action',
            'Sub-Agent': 'sub-agent',
            'Decision': 'decision',
            'Chat': 'chat'
        };
        return typeMap[stepType] || 'prompt';
    }
    
    /**
     * Get status CSS class for styling
     */
    private getStatusClass(status: string): string {
        const statusMap: Record<string, string> = {
            'Pending': 'pending',
            'Running': 'running',
            'Completed': 'completed',
            'Failed': 'failed',
            'Cancelled': 'failed',
            'Paused': 'pending'
        };
        return statusMap[status] || 'pending';
    }
    
    /**
     * Helper function to safely convert a value to a preview string
     */
    private valueToPreviewString(value: any): string {
        if (value === null || value === undefined) {
            return '';
        }
        if (typeof value === 'object') {
            return JSON.stringify(value, null, 2);
        }
        return String(value);
    }

    /**
     * Create a preview string from data
     */
    private createPreview(data: any): string | undefined {
        if (!data) return undefined;
        
        try {
            const parsed = typeof data === 'string' ? JSON.parse(data) : data;
            
            // Extract meaningful preview and store metadata
            if (parsed.promptName) return `Prompt: ${parsed.promptName}`;
            if (parsed.actionName) {
                // Store action metadata if available
                this.lastParsedActionData = {
                    actionName: parsed.actionName,
                    actionId: parsed.actionId,
                    actionIconClass: parsed.actionIconClass
                };
                return `Action: ${parsed.actionName}`;
            }
            if (parsed.subAgentName) {
                // Store agent metadata if available
                this.lastParsedAgentData = {
                    agentName: parsed.subAgentName,
                    agentId: parsed.subAgentId || parsed.agentId,
                    agentIconClass: parsed.subAgentIconClass || parsed.agentIconClass,
                    agentLogoURL: parsed.subAgentLogoURL || parsed.agentLogoURL
                };
                return `Sub-agent: ${parsed.subAgentName}`;
            }
            if (parsed.message) return this.valueToPreviewString(parsed.message);
            if (parsed.userMessage) return this.valueToPreviewString(parsed.userMessage);
            
            // Show action results clearly
            if (parsed.actionResult) {
                const result = parsed.actionResult;
                let preview = '';
                if (result.success !== undefined) {
                    preview += `Success: ${result.success}\n`;
                }
                if (result.resultCode) {
                    preview += `Result Code: ${result.resultCode}\n`;
                }
                if (result.message) {
                    preview += `Message: ${this.valueToPreviewString(result.message)}\n`;
                }
                if (result.result) {
                    preview += `Result: ${typeof result.result === 'object' ? JSON.stringify(result.result, null, 2) : result.result}`;
                }
                return preview.trim();
            }
            
            // Legacy action result format
            if (parsed.result) {
                return this.valueToPreviewString(parsed.result);
            }
            
            // Show prompt results
            if (parsed.promptResult) {
                const result = parsed.promptResult;
                let preview = '';
                if (result.success !== undefined) {
                    preview += `Success: ${result.success}\n`;
                }
                if (result.content) {
                    preview += `Content: ${this.valueToPreviewString(result.content)}`;
                }
                return preview;
            }
            
            // Fallback to stringified preview
            const str = JSON.stringify(parsed, null, 2);
            return str.length > 500 ? str.substring(0, 500) + '...' : str;
        } catch {
            return typeof data === 'string' ? data : JSON.stringify(data);
        }
    }
    
    /**
     * Extract token count from output data
     */
    private extractTokens(data: any): number | undefined {
        if (!data) return undefined;
        try {
            const parsed = typeof data === 'string' ? JSON.parse(data) : data;
            return parsed.promptResult?.tokensUsed || parsed.tokensUsed;
        } catch {
            return undefined;
        }
    }
    
    /**
     * Extract cost from output data
     */
    private extractCost(data: any): number | undefined {
        if (!data) return undefined;
        try {
            const parsed = typeof data === 'string' ? JSON.parse(data) : data;
            return parsed.promptResult?.totalCost || parsed.totalCost;
        } catch {
            return undefined;
        }
    }
    
    /**
     * Calculate duration from timestamps
     */
    private calculateDuration(start: any, end: any): number | undefined {
        if (!start || !end) return undefined;
        const startTime = new Date(start).getTime();
        const endTime = new Date(end).getTime();
        return endTime - startTime;
    }
    
    /**
     * Set up live updates for real-time execution
     */
    private setupLiveUpdates(): void {
        console.log('⚡ Setting up live updates');
        
        // Process initial live steps if any
        if (this.LiveSteps && this.LiveSteps.length > 0) {
            this.appendNewLiveSteps(this.LiveSteps);
        }
        
        // Set up interval to check for updates (if not already set up)
        if (this.Mode === 'live' && !this.updateSubscription) {
            this.updateSubscription = interval(500)
                .pipe(takeUntil(this.destroy$))
                .subscribe(() => {
                    // Update current step indicator
                    this.updateCurrentStep();
                    
                    // Recalculate stats periodically
                    this.calculateStats();
                });
        }
    }
    
    /**
     * Update current step indicator
     */
    private updateCurrentStep(): void {
        // Find the first running step from all rendered components
        let runningStep: MJAIAgentRunStepEntityExtended | null = null;
        
        this.nodeComponentMap.forEach((componentRef, stepId) => {
            const step = componentRef.instance.step;
            if (step && step.Status === 'Running' && !runningStep) {
                runningStep = step;
            }
        });
        
        this.CurrentStep = runningStep;
        this.cdr.markForCheck();
    }
    
    /**
     * Mark previously new nodes as completed
     */
    private markPreviouslyNewNodesAsComplete(): void {
        // Mark ALL running steps as completed (not just previously new ones)
        // This ensures only the latest step shows as running
        this.nodeComponentMap.forEach((componentRef, stepId) => {
            const step = componentRef.instance.step;
            if (step.Status === 'Running') {
                // Create a copy with updated status
                const updatedStep = Object.assign({}, step, { Status: 'Completed' });
                componentRef.instance.step = updatedStep;
                componentRef.changeDetectorRef.detectChanges();
            }
        });
    }
    
    /**
     * Ensure only the last step in the execution order shows as running
     */
    private ensureOnlyLastStepIsRunning(): void {
        // Find the last step by step number
        let lastRunningStep: { stepId: string; stepNumber: number; componentRef: ComponentRef<ExecutionNodeComponent> } | null = null;
        
        this.nodeComponentMap.forEach((componentRef, stepId) => {
            const step = componentRef.instance.step;
            if (step.Status === 'Running') {
                const stepNumber = step.StepNumber || 0;
                if (!lastRunningStep || stepNumber > lastRunningStep.stepNumber) {
                    lastRunningStep = { stepId, stepNumber, componentRef };
                }
            }
        });
        
        // Set override display status for all running steps
        this.nodeComponentMap.forEach((componentRef, stepId) => {
            const step = componentRef.instance.step;
            if (step.Status === 'Running') {
                // Override display to show as completed, except for the last one
                if (lastRunningStep && stepId === lastRunningStep.stepId) {
                    componentRef.instance.overrideDisplayStatus = 'Running';
                } else {
                    componentRef.instance.overrideDisplayStatus = 'Completed';
                }
                componentRef.changeDetectorRef.detectChanges();
            }
        });
    }
    
    
    /**
     * Calculate execution statistics
     */
    private calculateStats(): void {
        this.Stats = {
            totalSteps: 0,
            completedSteps: 0,
            failedSteps: 0,
            totalTokens: 0,
            totalCost: 0,
            stepsByType: {},
            totalDuration: 0,
            totalPrompts: 0
        };
        
        // Use token data from agent run if available
        if (this.AgentRun) {
            this.Stats.totalTokens = this.AgentRun.TotalTokensUsed || 0;
            this.Stats.totalCost = this.AgentRun.TotalCost || 0;
            
            // Calculate duration
            if (this.AgentRun.StartedAt && this.AgentRun.CompletedAt) {
                this.Stats.totalDuration = new Date(this.AgentRun.CompletedAt).getTime() - 
                                          new Date(this.AgentRun.StartedAt).getTime();
            }
            
            // Count steps recursively
            if (this.AgentRun.Steps) {
                this.countSteps(this.AgentRun.Steps);
            }
        }
        
        console.log('📈 Stats calculated:', {
            totalSteps: this.Stats.totalSteps,
            totalTokens: this.Stats.totalTokens,
            totalCost: this.Stats.totalCost
        });
    }
    
    /**
     * Count steps recursively
     */
    private countSteps(steps: MJAIAgentRunStepEntityExtended[]): void {
        for (const step of steps) {
            this.Stats.totalSteps++;
            
            // Map to display types for consistency
            const displayType = this.getStepTypeClass(step.StepType);
            this.Stats.stepsByType[displayType] = (this.Stats.stepsByType[displayType] || 0) + 1;
            
            if (step.Status === 'Completed') this.Stats.completedSteps++;
            if (step.Status === 'Failed' || step.Status === 'Cancelled') this.Stats.failedSteps++;
            
            // Count prompts
            if (step.StepType === 'Prompt') {
                this.Stats.totalPrompts++;
            }
            
            // Recurse for sub-agents
            if (step.StepType === 'Sub-Agent' && step.SubAgentRun?.Steps) {
                this.countSteps(step.SubAgentRun.Steps);
            }
        }
    }
    
    
    
    /**
     * Handle scroll events
     */
    OnScroll(event: Event): void {
        if (this.isAutoScrolling) {
            // Ignore scroll events triggered by auto-scrolling
            return;
        }
        
        const element = event.target as HTMLDivElement;
        const isAtBottom = this.isScrolledToBottom(element);
        
        // If user scrolled up from bottom, mark as user interaction
        if (!isAtBottom && this.lastScrollPosition !== element.scrollTop) {
            this.userHasScrolled = true;
            this.userHasInteracted = true;
        }
        
        // If user scrolled back to bottom, reset interaction flags
        if (isAtBottom) {
            this.userHasScrolled = false;
            this.userHasInteracted = false;
        }
        
        this.lastScrollPosition = element.scrollTop;
    }

    /** @deprecated Use {@link OnScroll}. */
    onScroll(event: Event): void {
      return this.OnScroll(event);
    }
    
    /**
     * Handle user clicks (interaction detection)
     */
    OnUserInteraction(): void {
        // This is called when user clicks anywhere in the execution tree
        // The toggleNode method will set userHasInteracted for specific interactions
    }

    /** @deprecated Use {@link OnUserInteraction}. */
    onUserInteraction(): void {
      return this.OnUserInteraction();
    }
    
    /**
     * Check if scroll is at bottom
     */
    private isScrolledToBottom(element: HTMLElement): boolean {
        const threshold = this.scrollThreshold;
        return element.scrollHeight - element.scrollTop - element.clientHeight < threshold;
    }
    
    /**
     * Check if user is at bottom (for initial setup)
     */
    private checkIfUserAtBottom(): void {
        if (!this.ExecutionTreeContainer) return;
        
        const element = this.ExecutionTreeContainer.nativeElement;
        if (this.isScrolledToBottom(element)) {
            this.userHasScrolled = false;
        }
    }
    
    /**
     * Auto-scroll to bottom if user hasn't interacted
     */
    private autoScrollToBottom(): void {
        if (!this.ExecutionTreeContainer || this.userHasInteracted || this.userHasScrolled) {
            return;
        }
        
        const element = this.ExecutionTreeContainer.nativeElement;
        this.isAutoScrolling = true;
        
        // Use smooth scrolling for better UX
        element.scrollTo({
            top: element.scrollHeight,
            behavior: 'smooth'
        });
        
        // Reset auto-scrolling flag after animation
        setTimeout(() => {
            this.isAutoScrolling = false;
        }, 300);
    }
    
    /**
     * Format agent path for display
     */
    FormatAgentPath(path: string[]): string {
        return path.join(' → ');
    }

    /** @deprecated Use {@link FormatAgentPath}. */
    formatAgentPath(path: string[]): string {
      return this.FormatAgentPath(path);
    }
    
    /**
     * Format duration for display
     */
    formatDuration(ms: number): string {
        if (ms < 1000) return `${ms}ms`;
        if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
        const minutes = Math.floor(ms / 60000);
        const seconds = Math.floor((ms % 60000) / 1000);
        return `${minutes}m ${seconds}s`;
    }
    
    /**
     * Get step types for display
     */
    GetStepTypes(): string[] {
        return Object.keys(this.Stats.stepsByType).sort();
    }

    /** @deprecated Use {@link GetStepTypes}. */
    getStepTypes(): string[] {
      return this.GetStepTypes();
    }
    
    /**
     * Pluralize step type based on count
     */
    PluralizeStepType(type: string, count: number): string {
        if (count === 1) {
            return type;
        }
        
        // Handle special cases
        switch (type.toLowerCase()) {
            case 'analysis':
                return 'Analyses';
            case 'summary':
                return 'Summaries';
            default:
                // Default pluralization - just add 's'
                return type + 's';
        }
    }

    /** @deprecated Use {@link PluralizeStepType}. */
    pluralizeStepType(type: string, count: number): string {
      return this.PluralizeStepType(type, count);
    }
    
    /**
     * Format markdown content for display
     */
    FormatMarkdown(markdown: string): string {
        // Basic markdown formatting
        // This is a simple implementation - you might want to use a proper markdown library
        let html = markdown;
        
        // Headers
        html = html.replace(/^### (.*$)/gim, '<h4>$1</h4>');
        html = html.replace(/^## (.*$)/gim, '<h3>$1</h3>');
        html = html.replace(/^# (.*$)/gim, '<h2>$1</h2>');
        
        // Bold
        html = html.replace(/\*\*(.*)\*\*/g, '<strong>$1</strong>');
        
        // Italic
        html = html.replace(/\*(.*)\*/g, '<em>$1</em>');
        
        // Detect and linkify URLs
        // This regex matches URLs starting with http://, https://, or www.
        const urlRegex = /(?:https?:\/\/|www\.)[^\s<]+/gi;
        html = html.replace(urlRegex, (url) => {
            // Ensure the URL has a protocol
            const href = url.startsWith('http') ? url : `https://${url}`;
            // Truncate long URLs for display
            const displayUrl = url.length > 50 ? url.substring(0, 50) + '...' : url;
            return `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color: #2196f3; text-decoration: underline; font-size: inherit;">${displayUrl}</a>`;
        });
        
        // Line breaks
        html = html.replace(/\n/g, '<br>');
        
        // Lists
        html = html.replace(/^\* (.+)$/gim, '<li>$1</li>');
        html = html.replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');
        
        // Code blocks
        html = html.replace(/```(.*?)```/gs, '<pre><code>$1</code></pre>');
        
        // Inline code
        html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
        
        return html;
    }

    /** @deprecated Use {@link FormatMarkdown}. */
    formatMarkdown(markdown: string): string {
      return this.FormatMarkdown(markdown);
    }
    
    /**
     * Append new live steps without re-rendering entire tree
     */
    private appendNewLiveSteps(newSteps: MJAIAgentRunStepEntityExtended[]): void {
        if (!newSteps || newSteps.length === 0 || !this.viewInitialized || !this.ExecutionNodesContainer) {
            return;
        }
        
        console.log('📝 Appending', newSteps.length, 'live steps');
        
        // Sort steps by StepNumber
        const sortedSteps = [...newSteps].sort((a, b) => (a.StepNumber || 0) - (b.StepNumber || 0));
        
        // Mark previously new steps as completed
        if (this.newlyAddedNodeIds.size > 0) {
            this.markPreviouslyNewNodesAsComplete();
            this.newlyAddedNodeIds.clear();
        }
        
        let hasNewSteps = false;
        
        for (const step of sortedSteps) {
            // Skip if already processed
            if (this.processedStepIds.has(step.ID)) {
                // Update existing step if status changed
                const componentRef = this.nodeComponentMap.get(step.ID);
                if (componentRef && componentRef.instance.step.Status !== step.Status) {
                    componentRef.instance.step = step;
                    componentRef.changeDetectorRef.detectChanges();
                }
                continue;
            }
            
            // Mark as processed and newly added
            this.processedStepIds.add(step.ID);
            this.newlyAddedNodeIds.add(step.ID);
            hasNewSteps = true;
            
            // Determine depth based on parent hierarchy
            const depth = this.calculateStepDepth(step);
            const agentPath = this.buildAgentPath(step);
            
            // Create component for new step
            this.createStepComponent(step, depth, agentPath);
            
            // Handle sub-agent steps recursively
            if (step.StepType === 'Sub-Agent' && step.SubAgentRun?.Steps) {
                const subAgentPath = [...agentPath, step.SubAgentRun.Agent || 'Sub-Agent'];
                this.renderSteps(step.SubAgentRun.Steps, depth + 1, subAgentPath);
            }
        }
        
        if (hasNewSteps) {
            // After processing all new steps, ensure only the last one shows as running
            this.ensureOnlyLastStepIsRunning();
            
            this.updateCurrentStep();
            this.calculateStats();
            
            // Force change detection to ensure new components are rendered
            this.cdr.detectChanges();
            
            // Auto-scroll if user hasn't interacted
            setTimeout(() => {
                this.autoScrollToBottom();
            }, 100);
        }
    }
    
    /**
     * Calculate step depth based on parent hierarchy
     */
    private calculateStepDepth(step: MJAIAgentRunStepEntityExtended): number {
        // For now, return 0 for top-level steps
        // In live mode, depth information should come from the streaming data
        return 0;
    }
    
    /**
     * Build agent path for a step
     */
    private buildAgentPath(step: MJAIAgentRunStepEntityExtended): string[] {
        // In live mode, agent path should come from streaming data
        // For now, return empty array
        return [];
    }
    
    
    /**
     * Check if execution is complete
     */
    IsExecutionComplete(): boolean {
        return this.Stats.completedSteps > 0 && 
               this.Stats.completedSteps === this.Stats.totalSteps - this.Stats.failedSteps;
    }

    /** @deprecated Use {@link IsExecutionComplete}. */
    isExecutionComplete(): boolean {
      return this.IsExecutionComplete();
    }
    
    /**
     * Handle view run button click
     */
    OnViewRunClick(): void {
        if (this.AgentRun) {
            this.ViewRunClick.emit({ runId: this.AgentRun.ID, runType: 'agent' });
        }
    }

    /** @deprecated Use {@link OnViewRunClick}. */
    onViewRunClick(): void {
      return this.OnViewRunClick();
    }
    
    
    /**
     * Expands all nodes that have sub-agent children
     */
    private expandAllNodes(): void {
        console.log('🔄 Auto-expanding nodes with sub-agents');
        
        // Expand all steps that have sub-agent runs
        this.nodeComponentMap.forEach((componentRef, stepId) => {
            const step = componentRef.instance.step;
            if (step.StepType === 'Sub-Agent' && step.SubAgentRun?.Steps?.length) {
                this.expandedStates.set(stepId, true);
                componentRef.instance.expanded = true;
                componentRef.changeDetectorRef.detectChanges();
                console.log(`Expanded sub-agent: ${step.StepName}`);
            }
        });
        
        // Trigger change detection
        this.cdr.markForCheck();
        this.cdr.detectChanges();
        
        // Scroll to top after expansion
        setTimeout(() => {
            this.scrollToTop();
        }, 100);
    }
    
    /**
     * Scroll the execution tree to the top
     */
    private scrollToTop(): void {
        if (this.ExecutionTreeContainer) {
            const element = this.ExecutionTreeContainer.nativeElement;
            element.scrollTo({
                top: 0,
                behavior: 'smooth'
            });
        }
    }
    
    /**
     * Check if there is content to display
     */
    hasContent(): boolean {
        return this.nodeComponentMap.size > 0;
    }
}