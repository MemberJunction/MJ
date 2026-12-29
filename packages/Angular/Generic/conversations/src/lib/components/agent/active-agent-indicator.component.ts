import { Component, Input, Output, EventEmitter, OnInit, OnDestroy } from '@angular/core';
import { UserInfo } from '@memberjunction/core';
import { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { AgentStateService, AgentStatus } from '../../services/agent-state.service';
import { Subscription } from 'rxjs';

/**
 * Displays active agent indicators in the chat header with status animations
 * Shows multiple agents with avatars, status colors, and click-to-expand functionality
 */
@Component({
  standalone: false,
  selector: 'mj-active-agent-indicator',
  template: `
    @if (activeAgents.length > 0) {
      <div class="active-agents-container">
        <span class="active-agents-label">Active:</span>
        <div class="agents-wrapper" [class.expanded]="isExpanded">
          @for (agent of displayAgents; track agent.run.ID) {
            <div class="agent-avatar"
              [class.status-acknowledging]="agent.status === 'acknowledging'"
              [class.status-working]="agent.status === 'working'"
              [class.status-completing]="agent.status === 'completing'"
              [class.status-completed]="agent.status === 'completed'"
              [class.status-error]="agent.status === 'error'"
              [title]="getAgentTooltip(agent)"
              (click)="onAgentClick(agent)">
              <div class="avatar-content">
                <i class="fas fa-robot"></i>
              </div>
              @if (agent.status !== 'completed') {
                <div class="status-indicator">
                  <div class="pulse-ring"></div>
                </div>
              }
              @if (agent.confidence != null) {
                <div class="confidence-badge" [title]="'Confidence: ' + (agent.confidence * 100).toFixed(0) + '%'">
                  {{ (agent.confidence * 100).toFixed(0) }}%
                </div>
              }
            </div>
          }
          @if (activeAgents.length > maxVisibleAgents && !isExpanded) {
            <button class="more-agents" (click)="toggleExpanded()" [title]="'Show all ' + activeAgents.length + ' agents'">
              +{{ activeAgents.length - maxVisibleAgents }}
            </button>
          }
        </div>
        <button class="panel-toggle" (click)="onTogglePanel()" title="Open agent process panel">
          <i class="fas fa-chart-line"></i>
          <span class="agent-count">{{ activeAgents.length }}</span>
        </button>
      </div>
    }
    `,
  styles: [`
    .active-agents-container {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      background-color: var(--mj-bg-surface-sunken);
      border-radius: 20px;
      font-size: 12px;
      color: var(--mj-text-muted);
      height: 32px;
    }

    .active-agents-label {
      font-weight: 500;
      color: var(--mj-text-muted);
    }

    .agents-wrapper {
      display: flex;
      align-items: center;
      gap: 6px;
      max-width: 200px;
      overflow: hidden;
      transition: max-width 300ms ease;
    }

    .agents-wrapper.expanded {
      max-width: 600px;
    }

    .agent-avatar {
      position: relative;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 200ms ease;
      flex-shrink: 0;
      font-size: 10px;
      font-weight: 600;
    }

    .agent-avatar:hover {
      transform: scale(1.1);
    }

    .avatar-content {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      color: var(--mj-brand-on-primary);
      position: relative;
      z-index: 1;
    }

    /* Status-based colors */
    .status-acknowledging .avatar-content {
      background: linear-gradient(135deg, var(--mj-status-info), var(--mj-brand-primary));
    }

    .status-working .avatar-content {
      background: linear-gradient(135deg, var(--mj-status-warning), var(--mj-status-warning-hover));
    }

    .status-completing .avatar-content {
      background: linear-gradient(135deg, var(--mj-status-success), var(--mj-status-success-hover));
    }

    .status-completed .avatar-content {
      background: var(--mj-text-muted);
      opacity: 0.6;
    }

    .status-error .avatar-content {
      background: linear-gradient(135deg, var(--mj-status-error), var(--mj-status-error-hover));
    }

    /* Animated status indicator */
    .status-indicator {
      position: absolute;
      top: -2px;
      right: -2px;
      width: 10px;
      height: 10px;
      z-index: 2;
    }

    .pulse-ring {
      width: 100%;
      height: 100%;
      border-radius: 50%;
      background: currentColor;
      animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    .status-acknowledging .pulse-ring {
      background: var(--mj-status-info);
    }

    .status-working .pulse-ring {
      background: var(--mj-status-warning);
      animation: pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    .status-completing .pulse-ring {
      background: var(--mj-status-success);
      animation: pulse 1s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    @keyframes pulse {
      0%, 100% {
        opacity: 1;
        transform: scale(1);
      }
      50% {
        opacity: 0.5;
        transform: scale(1.5);
      }
    }

    /* Confidence badge */
    .confidence-badge {
      position: absolute;
      bottom: -4px;
      right: -4px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 4px;
      padding: 1px 3px;
      font-size: 9px;
      font-weight: 600;
      color: var(--mj-text-primary);
      z-index: 3;
      line-height: 1;
    }

    .more-agents {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: var(--mj-border-default);
      border: none;
      color: var(--mj-text-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 200ms ease;
      flex-shrink: 0;
    }

    .more-agents:hover {
      background: var(--mj-border-strong);
      transform: scale(1.05);
    }

    .panel-toggle {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 6px 10px;
      background: var(--mj-brand-primary);
      border: none;
      border-radius: 6px;
      color: var(--mj-brand-on-primary);
      font-size: 12px;
      cursor: pointer;
      transition: all 200ms ease;
      position: relative;
    }

    .panel-toggle:hover {
      background: var(--mj-brand-primary-hover);
      transform: translateY(-1px);
      box-shadow: 0 2px 4px color-mix(in srgb, var(--mj-brand-primary) 30%, transparent);
    }

    .agent-count {
      background: rgba(255, 255, 255, 0.2);
      padding: 2px 6px;
      border-radius: 10px;
      font-weight: 600;
      min-width: 20px;
      text-align: center;
    }
  `]
})
export class ActiveAgentIndicatorComponent implements OnInit, OnDestroy {
  @Input() ConversationId?: string;

  /** @deprecated Use {@link ConversationId}. */
  @Input() set conversationId(value: string | undefined) {
    this.ConversationId = value;
  }
  /** @deprecated Use {@link ConversationId}. */
  get conversationId(): string | undefined {
    return this.ConversationId;
  }
  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() MaxVisibleAgents: number = 3;

  /** @deprecated Use {@link MaxVisibleAgents}. */
  @Input() set maxVisibleAgents(value: number) {
    this.MaxVisibleAgents = value;
  }
  /** @deprecated Use {@link MaxVisibleAgents}. */
  get maxVisibleAgents(): number {
    return this.MaxVisibleAgents;
  }

  @Output() TogglePanel = new EventEmitter<void>();

  /**
   * @deprecated Use {@link TogglePanel}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (togglePanel) keeps working. Must stay AFTER TogglePanel: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() togglePanel = this.TogglePanel;
  @Output() AgentSelected = new EventEmitter<MJAIAgentRunEntity>();

  /**
   * @deprecated Use {@link AgentSelected}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (agentSelected) keeps working. Must stay AFTER AgentSelected: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() agentSelected = this.AgentSelected;

  public ActiveAgents: Array<{ run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }> = [];

  /** @deprecated Use {@link ActiveAgents}. */
  public get activeAgents(): Array<{ run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }> {
    return this.ActiveAgents;
  }
  /** @deprecated Use {@link ActiveAgents}. */
  public set activeAgents(value: Array<{ run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }>) {
    this.ActiveAgents = value;
  }
  public IsExpanded: boolean = false;

  /** @deprecated Use {@link IsExpanded}. */
  public get isExpanded(): boolean {
    return this.IsExpanded;
  }
  /** @deprecated Use {@link IsExpanded}. */
  public set isExpanded(value: boolean) {
    this.IsExpanded = value;
  }

  private subscription?: Subscription;

  constructor(private agentStateService: AgentStateService) {}

  ngOnInit(): void {
    // Subscribe to active agents for this conversation
    this.subscription = this.agentStateService
      .getActiveAgents(this.ConversationId)
      .subscribe(agents => {
        this.ActiveAgents = agents;
      });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  get DisplayAgents(): Array<{ run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }> {
    if (this.IsExpanded) {
      return this.ActiveAgents;
    }
    return this.ActiveAgents.slice(0, this.MaxVisibleAgents);
  }

  /** @deprecated Use {@link DisplayAgents}. */
  get displayAgents(): Array<{ run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }> {
    return this.DisplayAgents;
  }

  GetAgentTooltip(agent: { run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }): string {
    const statusText = this.GetStatusText(agent.status);
    const confidenceText = agent.confidence != null
      ? ` (Confidence: ${(agent.confidence * 100).toFixed(0)}%)`
      : '';
    return `${agent.run.Agent || 'Agent'} - ${statusText}${confidenceText}`;
  }

  /** @deprecated Use {@link GetAgentTooltip}. */
  getAgentTooltip(agent: { run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }): string {
    return this.GetAgentTooltip(agent);
  }

  GetStatusText(status: AgentStatus): string {
    switch (status) {
      case 'acknowledging': return 'Acknowledging request';
      case 'working': return 'Working on task';
      case 'completing': return 'Completing';
      case 'completed': return 'Completed';
      case 'error': return 'Error occurred';
      default: return 'Active';
    }
  }

  /** @deprecated Use {@link GetStatusText}. */
  getStatusText(status: AgentStatus): string {
    return this.GetStatusText(status);
  }

  ToggleExpanded(): void {
    this.IsExpanded = !this.IsExpanded;
  }

  /** @deprecated Use {@link ToggleExpanded}. */
  toggleExpanded(): void {
    return this.ToggleExpanded();
  }

  OnAgentClick(agent: { run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }): void {
    this.AgentSelected.emit(agent.run);
  }

  /** @deprecated Use {@link OnAgentClick}. */
  onAgentClick(agent: { run: MJAIAgentRunEntity; status: AgentStatus; confidence: number | null }): void {
    return this.OnAgentClick(agent);
  }

  OnTogglePanel(): void {
    this.TogglePanel.emit();
  }

  /** @deprecated Use {@link OnTogglePanel}. */
  onTogglePanel(): void {
    return this.OnTogglePanel();
  }
}
