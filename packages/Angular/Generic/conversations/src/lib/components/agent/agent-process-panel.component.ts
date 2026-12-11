import { Component, Input, OnInit, OnDestroy } from '@angular/core';
import { UserInfo, RunView } from '@memberjunction/core';
import { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { Subscription, interval } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { DialogService } from '../../services/dialog.service';
import { AgentStateService, AgentStatus, AgentWithStatus } from '../../services/agent-state.service';
import { UUIDsEqual } from '@memberjunction/global';

interface AgentProcess extends AgentWithStatus {
  expanded: boolean;
}

@Component({
  standalone: false,
  selector: 'mj-agent-process-panel',
  template: `
    @if (activeProcesses.length > 0) {
      <div class="agent-panel" [class.minimized]="isMinimized">
        <div class="panel-header">
          <h3>
            <i class="fas fa-robot"></i>
            Active Agents ({{ activeProcesses.length }})
          </h3>
          <div class="header-actions">
            <button class="header-btn" (click)="isMinimized = !isMinimized" [title]="isMinimized ? 'Expand' : 'Minimize'">
              <i class="fas" [ngClass]="isMinimized ? 'fa-chevron-up' : 'fa-chevron-down'"></i>
            </button>
          </div>
        </div>

        @if (!isMinimized) {
          <div class="panel-content">
            @for (process of activeProcesses; track process.run.ID) {
              <div class="process-item">
                <div class="process-header" (click)="toggleProcess(process)">
                  <div class="process-info">
                    <div class="agent-avatar-small"
                         [class.status-acknowledging]="process.status === 'acknowledging'"
                         [class.status-working]="process.status === 'working'"
                         [class.status-completing]="process.status === 'completing'"
                         [class.status-completed]="process.status === 'completed'"
                         [class.status-error]="process.status === 'error'">
                      <i class="fas fa-robot"></i>
                      @if (process.status !== 'completed') {
                        <div class="pulse-dot"></div>
                      }
                    </div>
                    <div class="agent-details">
                      <span class="process-name">{{ process.run.Agent || 'Agent' }}</span>
                      <span class="process-status" [class]="'status-' + process.status">
                        {{ getStatusText(process.status) }}
                      </span>
                    </div>
                    @if (process.confidence != null) {
                      <div class="confidence-indicator" [title]="'Confidence: ' + (process.confidence * 100).toFixed(0) + '%'">
                        <i class="fas fa-gauge-high"></i>
                        <span>{{ (process.confidence * 100).toFixed(0) }}%</span>
                      </div>
                    }
                  </div>
                  <i class="fas" [ngClass]="process.expanded ? 'fa-chevron-up' : 'fa-chevron-down'"></i>
                </div>

                @if (process.expanded) {
                  <div class="process-details">
                    @if (process.run.StartedAt) {
                      <div class="detail-row">
                        <i class="fas fa-clock"></i>
                        <span>Started: {{ process.run.StartedAt | date:'short' }}</span>
                      </div>
                    }
                    @if (getElapsedTime(process.run)) {
                      <div class="detail-row">
                        <i class="fas fa-hourglass-half"></i>
                        <span>Duration: {{ getElapsedTime(process.run) }}</span>
                      </div>
                    }
                    <div class="process-actions">
                      @if (process.run.Status === 'Running' || process.run.Status === 'Paused') {
                        <button type="button" mjButton variant="danger" size="sm" class="btn-action btn-cancel" (click)="onCancelProcess(process)">
                          <i class="fas fa-stop"></i> Cancel
                        </button>
                      }
                      <button type="button" mjButton variant="primary" size="sm" class="btn-action" (click)="onViewDetails(process)">
                        <i class="fas fa-external-link-alt"></i> View Details
                      </button>
                    </div>
                  </div>
                }
              </div>
            }
          </div>
        }
      </div>
    }
  `,
  styles: [`
    .agent-panel {
      position: fixed;
      bottom: 24px;
      right: 24px;
      width: 450px;
      max-height: 600px;
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.12);
      z-index: 1000;
      transition: all 300ms ease;
      overflow: hidden;
    }
    .agent-panel.minimized { width: 280px; max-height: 60px; }

    .panel-header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-border-default);
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: var(--mj-bg-surface-card);
      border-radius: 12px 12px 0 0;
    }
    .panel-header h3 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--mj-text-primary);
    }
    .header-actions { display: flex; gap: 4px; }
    .header-btn {
      padding: 8px;
      background: transparent;
      border: none;
      cursor: pointer;
      border-radius: 6px;
      color: var(--mj-text-muted);
      transition: all 150ms ease;
    }
    .header-btn:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); }

    .panel-content {
      max-height: 500px;
      overflow-y: auto;
      overflow-x: hidden;
    }

    .process-item {
      border-bottom: 1px solid var(--mj-border-subtle);
      transition: background 150ms ease;
    }
    .process-item:last-child { border-bottom: none; }
    .process-item:hover { background: var(--mj-bg-surface-hover); }

    .process-header {
      padding: 14px 20px;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }

    .process-info {
      display: flex;
      align-items: center;
      gap: 12px;
      flex: 1;
      min-width: 0;
    }

    .agent-avatar-small {
      position: relative;
      width: 36px;
      height: 36px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      color: var(--mj-brand-on-primary);
      flex-shrink: 0;
    }

    .agent-avatar-small.status-acknowledging { background: linear-gradient(135deg, var(--mj-status-info), var(--mj-brand-primary)); }
    .agent-avatar-small.status-working { background: linear-gradient(135deg, var(--mj-status-warning), var(--mj-status-warning-hover)); }
    .agent-avatar-small.status-completing { background: linear-gradient(135deg, var(--mj-status-success), var(--mj-status-success-hover)); }
    .agent-avatar-small.status-completed { background: var(--mj-text-muted); opacity: 0.6; }
    .agent-avatar-small.status-error { background: linear-gradient(135deg, var(--mj-status-error), var(--mj-status-error-hover)); }

    .pulse-dot {
      position: absolute;
      top: -2px;
      right: -2px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--mj-status-success);
      animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }

    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.5; transform: scale(1.5); }
    }

    .agent-details {
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
      min-width: 0;
    }

    .process-name {
      font-size: 14px;
      font-weight: 500;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .process-status {
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      display: inline-block;
      width: fit-content;
    }

    .status-acknowledging { background: var(--mj-status-info-bg); color: var(--mj-status-info-text); }
    .status-working { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); }
    .status-completing { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
    .status-completed { background: var(--mj-bg-surface-sunken); color: var(--mj-text-muted); }
    .status-error { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }

    .confidence-indicator {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      background: var(--mj-bg-surface-sunken);
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-primary);
      flex-shrink: 0;
    }

    .process-details {
      padding: 0 20px 16px 68px;
      animation: slideDown 200ms ease;
    }

    @keyframes slideDown {
      from { opacity: 0; transform: translateY(-10px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .detail-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 0;
      font-size: 13px;
      color: var(--mj-text-muted);
    }
    .detail-row i {
      width: 16px;
      color: var(--mj-text-disabled);
      text-align: center;
    }

    .process-actions {
      display: flex;
      gap: 8px;
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid var(--mj-border-subtle);
    }

    .btn-action {
      padding: 8px 14px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      border: none;
      border-radius: 6px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 6px;
      transition: all 150ms ease;
    }
    .btn-action:hover {
      background: var(--mj-brand-primary-hover);
      transform: translateY(-1px);
      box-shadow: 0 2px 4px color-mix(in srgb, var(--mj-brand-primary) 30%, transparent);
    }

    .btn-cancel {
      background: var(--mj-status-error);
    }
    .btn-cancel:hover {
      background: var(--mj-status-error-hover);
      box-shadow: 0 2px 4px color-mix(in srgb, var(--mj-status-error) 30%, transparent);
    }
  `]
})
export class AgentProcessPanelComponent implements OnInit, OnDestroy {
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

  public ActiveProcesses: AgentProcess[] = [];

  /** @deprecated Use {@link ActiveProcesses}. */
  public get activeProcesses(): AgentProcess[] {
    return this.ActiveProcesses;
  }
  /** @deprecated Use {@link ActiveProcesses}. */
  public set activeProcesses(value: AgentProcess[]) {
    this.ActiveProcesses = value;
  }
  public IsMinimized: boolean = false;

  /** @deprecated Use {@link IsMinimized}. */
  public get isMinimized(): boolean {
    return this.IsMinimized;
  }
  /** @deprecated Use {@link IsMinimized}. */
  public set isMinimized(value: boolean) {
    this.IsMinimized = value;
  }

  private subscription?: Subscription;

  constructor(
    private dialogService: DialogService,
    private agentStateService: AgentStateService
  ) {}

  ngOnInit(): void {
    // Start polling for active agents
    this.agentStateService.startPolling(this.CurrentUser, this.ConversationId);

    // Subscribe to active agents
    this.subscription = this.agentStateService
      .getActiveAgents(this.ConversationId)
      .subscribe(agents => {
        // Preserve expanded state for existing processes
        this.ActiveProcesses = agents.map(agent => {
          const existing = this.ActiveProcesses.find(p => UUIDsEqual(p.run.ID, agent.run.ID));
          return {
            ...agent,
            expanded: existing ? existing.expanded : false
          };
        });
      });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    // Note: We don't stop polling here as other components may be using the service
  }

  ToggleProcess(process: AgentProcess): void {
    process.expanded = !process.expanded;
  }

  /** @deprecated Use {@link ToggleProcess}. */
  toggleProcess(process: AgentProcess): void {
    return this.ToggleProcess(process);
  }

  GetStatusText(status: AgentStatus): string {
    switch (status) {
      case 'acknowledging': return 'Acknowledging';
      case 'working': return 'Working';
      case 'completing': return 'Completing';
      case 'completed': return 'Completed';
      case 'error': return 'Error';
      default: return 'Active';
    }
  }

  /** @deprecated Use {@link GetStatusText}. */
  getStatusText(status: AgentStatus): string {
    return this.GetStatusText(status);
  }

  GetElapsedTime(run: MJAIAgentRunEntity): string | null {
    if (!run.StartedAt) return null;

    const start = new Date(run.StartedAt).getTime();
    const end = run.CompletedAt ? new Date(run.CompletedAt).getTime() : Date.now();
    const elapsed = end - start;

    const seconds = Math.floor(elapsed / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  }

  /** @deprecated Use {@link GetElapsedTime}. */
  getElapsedTime(run: MJAIAgentRunEntity): string | null {
    return this.GetElapsedTime(run);
  }

  async OnCancelProcess(process: AgentProcess): Promise<void> {
    const confirmed = await this.dialogService.confirm({
      title: 'Cancel Agent',
      message: `Cancel agent "${process.run.Agent || 'Agent'}"?`,
      okText: 'Cancel Agent',
      cancelText: 'Keep Running'
    });

    if (!confirmed) return;

    try {
      const success = await this.agentStateService.cancelAgent(process.run.ID);
      if (!success) {
        await this.dialogService.alert('Error', 'Failed to cancel agent process');
      }
    } catch (error) {
      console.error('Failed to cancel agent process:', error);
      await this.dialogService.alert('Error', 'Failed to cancel agent process');
    }
  }

  /** @deprecated Use {@link OnCancelProcess}. */
  async onCancelProcess(process: AgentProcess): Promise<void> {
    return this.OnCancelProcess(process);
  }

  OnViewDetails(process: AgentProcess): void {
    // TODO: Navigate to agent run details page or open modal
    console.log('View agent run details:', process.run.ID);
  }

  /** @deprecated Use {@link OnViewDetails}. */
  onViewDetails(process: AgentProcess): void {
    return this.OnViewDetails(process);
  }
}