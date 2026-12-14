import { Component, OnInit, OnDestroy, Output, EventEmitter } from '@angular/core';
import { ActiveTasksService, ActiveTask } from '../../services/active-tasks.service';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

/**
 * Global floating tasks panel that shows all active tasks across all conversations
 * Appears in bottom-right corner, minimizable, shows only when tasks > 0
 */
@Component({
  standalone: false,
  selector: 'mj-global-tasks-panel',
  template: `
    @if (tasks.length > 0) {
      <div class="global-tasks-panel">
        <!-- Minimized State -->
        @if (isMinimized) {
          <button
            class="minimized-badge"
            (click)="expand()"
            title="View active tasks">
            <i class="fas fa-bolt"></i>
            <span class="task-count">{{ tasks.length }}</span>
          </button>
        }
        <!-- Expanded State -->
        @if (!isMinimized) {
          <div class="expanded-panel">
            <div class="panel-header">
              <div class="header-left">
                <i class="fas fa-circle-notch fa-spin"></i>
                <span>Active Tasks ({{ tasks.length }})</span>
              </div>
              <button class="minimize-btn" (click)="minimize()" title="Minimize">
                <i class="fas fa-minus"></i>
              </button>
            </div>
            <div class="panel-content">
              @for (task of tasks; track task) {
                <div class="task-item" (click)="onTaskClick(task)">
                  <div class="task-header">
                    <i class="fas fa-robot"></i>
                    <span class="task-agent">{{ task.agentName }}</span>
                  </div>
                  @if (task.conversationName) {
                    <div class="task-conversation">
                      <i class="fas fa-message"></i>
                      <span>{{ task.conversationName }}</span>
                    </div>
                  }
                  <div class="task-status">
                    <span class="status-indicator active"></span>
                    <span class="status-text">{{ getTrimmedStatus(task.status) }}</span>
                  </div>
                  <div class="task-elapsed">{{ getElapsedTime(task) }}</div>
                </div>
              }
            </div>
          </div>
        }
      </div>
    }
    `,
  styles: [`
    .global-tasks-panel {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 9999;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }

    /* Minimized Badge */
    .minimized-badge {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      border-radius: 50%;
      width: 56px;
      height: 56px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      box-shadow: var(--mj-shadow-md);
      transition: all 0.3s ease;
      position: relative;
      animation: pulse 2s ease-in-out infinite;
    }

    .minimized-badge:hover {
      transform: scale(1.1);
      box-shadow: var(--mj-shadow-lg);
    }

    .minimized-badge i {
      font-size: 20px;
      margin-right: 4px;
    }

    .minimized-badge .task-count {
      position: absolute;
      top: -4px;
      right: -4px;
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
      border-radius: 50%;
      width: 24px;
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      font-weight: 600;
      border: 2px solid var(--mj-bg-surface);
    }

    @keyframes pulse {
      0%, 100% {
        box-shadow: var(--mj-shadow-md);
      }
      50% {
        box-shadow: var(--mj-shadow-lg);
      }
    }

    /* Expanded Panel */
    .expanded-panel {
      background: var(--mj-bg-surface);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-lg);
      width: 360px;
      max-height: 480px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      animation: slideIn 0.3s ease-out;
    }

    @keyframes slideIn {
      from {
        opacity: 0;
        transform: translateY(20px) scale(0.95);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }

    .panel-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 16px;
      border-bottom: 1px solid var(--mj-border-default);
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    .header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 14px;
    }

    .header-left i {
      font-size: 16px;
    }

    .minimize-btn {
      background: rgba(255, 255, 255, 0.2);
      color: var(--mj-text-inverse);
      border: none;
      border-radius: 6px;
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.2s;
    }

    .minimize-btn:hover {
      background: rgba(255, 255, 255, 0.3);
    }

    .panel-content {
      overflow-y: auto;
      max-height: 420px;
    }

    .task-item {
      padding: 12px 16px;
      border-bottom: 1px solid var(--mj-border-default);
      cursor: pointer;
      transition: background 0.2s;
    }

    .task-item:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .task-item:last-child {
      border-bottom: none;
    }

    .task-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }

    .task-header i {
      color: var(--mj-brand-primary);
      font-size: 14px;
    }

    .task-agent {
      font-weight: 600;
      font-size: 13px;
      color: var(--mj-text-primary);
    }

    .task-conversation {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--mj-text-muted);
      margin-bottom: 6px;
    }

    .task-conversation i {
      font-size: 11px;
    }

    .task-status {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
    }

    .status-indicator {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .status-indicator.active {
      background: var(--mj-status-success);
      animation: blink 2s ease-in-out infinite;
    }

    @keyframes blink {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.4; }
    }

    .status-text {
      font-size: 12px;
      color: var(--mj-text-secondary);
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .task-elapsed {
      font-size: 11px;
      color: var(--mj-text-disabled);
      font-variant-numeric: tabular-nums;
    }

    /* Scrollbar Styling */
    .panel-content::-webkit-scrollbar {
      width: 6px;
    }

    .panel-content::-webkit-scrollbar-track {
      background: var(--mj-bg-surface-sunken);
    }

    .panel-content::-webkit-scrollbar-thumb {
      background: var(--mj-border-strong);
      border-radius: 3px;
    }

    .panel-content::-webkit-scrollbar-thumb:hover {
      background: var(--mj-text-disabled);
    }
  `]
})
export class GlobalTasksPanelComponent implements OnInit, OnDestroy {
  public Tasks: ActiveTask[] = [];

  /** @deprecated Use {@link Tasks}. */
  public get tasks(): ActiveTask[] {
    return this.Tasks;
  }
  /** @deprecated Use {@link Tasks}. */
  public set tasks(value: ActiveTask[]) {
    this.Tasks = value;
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

  private destroy$ = new Subject<void>();

  @Output() TaskClicked = new EventEmitter<ActiveTask>();

  /**
   * @deprecated Use {@link TaskClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (taskClicked) keeps working. Must stay AFTER TaskClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() taskClicked = this.TaskClicked;

  constructor(private activeTasksService: ActiveTasksService) {}

  ngOnInit() {
    // Subscribe to active tasks
    this.activeTasksService.tasks$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(tasks => {
      this.Tasks = tasks;

      // Auto-expand if tasks appear and panel was minimized
      if (this.Tasks.length > 0 && this.IsMinimized) {
        // Keep minimized, let user expand manually
      }
    });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  Expand() {
    this.IsMinimized = false;
  }

  /** @deprecated Use {@link Expand}. */
  expand() {
    return this.Expand();
  }

  Minimize() {
    this.IsMinimized = true;
  }

  /** @deprecated Use {@link Minimize}. */
  minimize() {
    return this.Minimize();
  }

  OnTaskClick(task: ActiveTask) {
    this.TaskClicked.emit(task);
  }

  /** @deprecated Use {@link OnTaskClick}. */
  onTaskClick(task: ActiveTask) {
    return this.OnTaskClick(task);
  }

  GetTrimmedStatus(status: string): string {
    // Remove emojis and trim to 50 chars
    const cleaned = status.replace(/[\u{1F600}-\u{1F64F}]/gu, '').trim();
    return cleaned.length > 50 ? cleaned.substring(0, 47) + '...' : cleaned;
  }

  /** @deprecated Use {@link GetTrimmedStatus}. */
  getTrimmedStatus(status: string): string {
    return this.GetTrimmedStatus(status);
  }

  GetElapsedTime(task: ActiveTask): string {
    const elapsed = Date.now() - task.startTime;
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
  getElapsedTime(task: ActiveTask): string {
    return this.GetElapsedTime(task);
  }
}
