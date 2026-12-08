import { Component, Input, Output, EventEmitter, OnInit, OnDestroy } from '@angular/core';
import { UserInfo } from '@memberjunction/core';
import { ActiveTasksService, ActiveTask } from '../../services/active-tasks.service';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

/**
 * Enhanced tasks dropdown component for chat header.
 * Shows ALL active tasks across ALL conversations, grouped by current vs other
 */
@Component({
  standalone: false,
  selector: 'mj-tasks-dropdown',
  template: `
    <div class="tasks-dropdown-container">
      <button
        class="active-tasks-btn"
        (click)="toggleDropdown()"
        [class.active]="isOpen"
        [class.has-tasks]="allTasks.length > 0"
        [title]="allTasks.length > 0 ? allTasks.length + ' active task' + (allTasks.length > 1 ? 's' : '') : 'View tasks'">
        <i class="fas fa-bolt"></i>
        @if (allTasks.length > 0) {
          <span class="task-count-badge">{{ allTasks.length }}</span>
        }
      </button>
    
      @if (isOpen) {
        <div class="active-tasks-dropdown">
          <div class="dropdown-header">
            <div class="header-left">
              @if (allTasks.length > 0) {
                <i class="fas fa-circle-notch fa-spin"></i>
              }
              @if (allTasks.length === 0) {
                <i class="fas fa-tasks"></i>
              }
              <span>Active Tasks ({{ allTasks.length }})</span>
            </div>
            <button class="close-btn" (click)="closeDropdown()">
              <i class="fas fa-times"></i>
            </button>
          </div>
          <div class="dropdown-content">
            <!-- Current Conversation Tasks -->
            @if (currentConversationTasks.length > 0) {
              <div class="section">
                <div class="section-header">
                  <i class="fas fa-comment"></i>
                  <span>Current Conversation ({{ currentConversationTasks.length }})</span>
                </div>
                @for (task of currentConversationTasks; track task) {
                  <div class="active-task-item"
                    (click)="onTaskClick(task)">
                    <div class="task-status-indicator active"></div>
                    <div class="task-content">
                      <div class="task-title">
                        @if (getAgentLogoUrl(task.agentName)) {
                          <img
                            [src]="getAgentLogoUrl(task.agentName)"
                            class="agent-logo"
                            [alt]="task.agentName" />
                        }
                        @if (!getAgentLogoUrl(task.agentName)) {
                          <i
                          [class]="getAgentIconClass(task.agentName)"></i>
                        }
                        {{ task.agentName }}
                      </div>
                      <div class="task-status-text">{{ getTrimmedStatus(task.status) }}</div>
                      <div class="task-elapsed">{{ getElapsedTime(task) }}</div>
                    </div>
                  </div>
                }
              </div>
            }
            <!-- Other Conversations Tasks -->
            @if (otherConversationTasks.length > 0) {
              <div class="section">
                <div class="section-header">
                  <i class="fas fa-comments"></i>
                  <span>Other Conversations ({{ otherConversationTasks.length }})</span>
                </div>
                @for (task of otherConversationTasks; track task) {
                  <div class="active-task-item clickable"
                    (click)="onTaskClick(task)">
                    <div class="task-status-indicator active"></div>
                    <div class="task-content">
                      <div class="task-title">
                        @if (getAgentLogoUrl(task.agentName)) {
                          <img
                            [src]="getAgentLogoUrl(task.agentName)"
                            class="agent-logo"
                            [alt]="task.agentName" />
                        }
                        @if (!getAgentLogoUrl(task.agentName)) {
                          <i
                          [class]="getAgentIconClass(task.agentName)"></i>
                        }
                        {{ task.agentName }}
                        <span class="go-btn">
                          <i class="fas fa-arrow-right"></i>
                        </span>
                      </div>
                      @if (task.conversationName) {
                        <div class="task-conversation">
                          <i class="fas fa-message"></i>
                          {{ task.conversationName }}
                        </div>
                      }
                      <div class="task-status-text">{{ getTrimmedStatus(task.status) }}</div>
                      <div class="task-elapsed">{{ getElapsedTime(task) }}</div>
                    </div>
                  </div>
                }
              </div>
            }
            <!-- No Tasks State -->
            @if (allTasks.length === 0) {
              <div class="no-tasks">
                <i class="fas fa-check-circle"></i>
                <p>No active tasks</p>
              </div>
            }
          </div>
        </div>
      }
    </div>
    `,
  styles: [`
    .tasks-dropdown-container {
      position: relative;
    }

    .active-tasks-btn {
      background: transparent;
      padding: 8px 12px;
      border-radius: 6px;
      border: none;
      color: rgba(255,255,255,0.7);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      transition: all 0.2s;
    }

    .active-tasks-btn:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
    }

    .active-tasks-btn.active {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
    }

    .task-count-badge {
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
      padding: 2px 5px;
      border-radius: 10px;
      font-size: 11px;
      font-weight: 600;
      min-width: 18px;
      text-align: center;
      line-height: 1;
      box-shadow: var(--mj-shadow-sm);
    }

    .active-tasks-dropdown {
      position: absolute;
      top: calc(100% + 8px);
      right: 0;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 8px;
      box-shadow: var(--mj-shadow-lg);
      z-index: 1000;
      min-width: 420px;
      max-width: 500px;
    }

    .dropdown-header {
      padding: 12px 16px;
      border-bottom: 1px solid var(--mj-border-default);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .header-left i {
      color: var(--mj-brand-primary);
    }

    .close-btn {
      background: none;
      border: none;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 18px;
      padding: 0;
      width: 24px;
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 4px;
    }

    .close-btn:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
    }

    .dropdown-content {
      max-height: 500px;
      overflow-y: auto;
    }

    .section {
      padding: 12px;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .section:last-child {
      border-bottom: none;
    }

    .section-header {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 12px;
      padding: 0 4px;
    }

    .section-header i {
      font-size: 11px;
    }

    .active-task-item {
      display: flex;
      gap: 12px;
      padding: 10px 12px;
      border-radius: 6px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      margin-bottom: 8px;
      transition: all 0.2s ease;
    }

    .active-task-item.clickable {
      cursor: pointer;
    }

    .active-task-item.clickable:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-bg-surface));
      transform: translateX(2px);
    }

    .active-task-item:last-child {
      margin-bottom: 0;
    }

    .task-status-indicator {
      width: 4px;
      border-radius: 2px;
      flex-shrink: 0;
    }

    .task-status-indicator.active {
      background: var(--mj-brand-primary);
      animation: pulse 2s ease-in-out infinite;
    }

    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }

    .task-content {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .task-title {
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .task-title i {
      color: var(--mj-brand-primary);
      font-size: 12px;
    }

    .task-title .agent-logo {
      width: 14px;
      height: 14px;
      object-fit: contain;
      flex-shrink: 0;
    }

    .go-btn {
      margin-left: auto;
      color: var(--mj-brand-primary);
      font-size: 10px;
      opacity: 0.7;
    }

    .active-task-item.clickable:hover .go-btn {
      opacity: 1;
    }

    .task-conversation {
      font-size: 11px;
      color: var(--mj-text-disabled);
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .task-conversation i {
      font-size: 10px;
    }

    .task-status-text {
      font-size: 12px;
      color: var(--mj-text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .task-elapsed {
      font-size: 11px;
      color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .no-tasks {
      padding: 40px 16px;
      text-align: center;
      color: var(--mj-text-disabled);
    }

    .no-tasks i {
      font-size: 32px;
      margin-bottom: 8px;
      opacity: 0.5;
      color: var(--mj-status-success);
    }

    .no-tasks p {
      margin: 0;
      font-size: 14px;
    }

    mj-task-widget {
      display: block;
      margin-bottom: 8px;
    }

    mj-task-widget:last-child {
      margin-bottom: 0;
    }

    /* Mobile adjustments: 481px - 768px */
    @media (max-width: 768px) {
      .active-tasks-btn {
        padding: 6px 10px;
        font-size: 12px;
      }

      .active-tasks-dropdown {
        position: fixed;
        top: auto;
        right: 8px;
        left: 8px;
        bottom: 8px;
        min-width: unset;
        max-width: unset;
        max-height: 60vh;
      }

      .dropdown-header {
        padding: 10px 12px;
      }

      .dropdown-content {
        max-height: calc(60vh - 48px);
      }

      .section {
        padding: 10px;
      }

      .section-header {
        font-size: 11px;
        margin-bottom: 10px;
      }

      .active-task-item {
        padding: 8px 10px;
      }

      .task-title {
        font-size: 13px;
      }

      .task-status-text {
        font-size: 11px;
      }

      .task-elapsed {
        font-size: 10px;
      }
    }

    /* Small Phone adjustments: <= 480px */
    @media (max-width: 480px) {
      .active-tasks-btn {
        padding: 4px 8px;
        font-size: 11px;
      }

      .active-tasks-dropdown {
        right: 4px;
        left: 4px;
        bottom: 4px;
        max-height: 70vh;
      }

      .dropdown-header {
        padding: 8px 10px;
      }

      .header-left {
        font-size: 13px;
      }

      .dropdown-content {
        max-height: calc(70vh - 44px);
      }

      .section {
        padding: 8px;
      }

      .section-header {
        font-size: 10px;
        margin-bottom: 8px;
      }

      .active-task-item {
        padding: 6px 8px;
        gap: 8px;
      }

      .task-title {
        font-size: 12px;
      }

      .task-status-text {
        font-size: 10px;
      }

      .task-elapsed {
        font-size: 9px;
      }

      .no-tasks {
        padding: 30px 12px;
      }

      .no-tasks i {
        font-size: 28px;
      }

      .no-tasks p {
        font-size: 13px;
      }
    }
  `]
})
export class TasksDropdownComponent implements OnInit, OnDestroy {
  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() ConversationId: string | null = null;

  /** @deprecated Use {@link ConversationId}. */
  @Input() set conversationId(value: string | null) {
    this.ConversationId = value;
  }
  /** @deprecated Use {@link ConversationId}. */
  get conversationId(): string | null {
    return this.ConversationId;
  }
  @Output() TaskClicked = new EventEmitter<ActiveTask>();

  /**
   * @deprecated Use {@link TaskClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (taskClicked) keeps working. Must stay AFTER TaskClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() taskClicked = this.TaskClicked;
  @Output() NavigateToConversation = new EventEmitter<{conversationId: string; taskId: string}>();

  /**
   * @deprecated Use {@link NavigateToConversation}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (navigateToConversation) keeps working. Must stay AFTER NavigateToConversation: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() navigateToConversation = this.NavigateToConversation;

  public IsOpen: boolean = false;

  /** @deprecated Use {@link IsOpen}. */
  public get isOpen(): boolean {
    return this.IsOpen;
  }
  /** @deprecated Use {@link IsOpen}. */
  public set isOpen(value: boolean) {
    this.IsOpen = value;
  }
  public AllTasks: ActiveTask[] = [];

  /** @deprecated Use {@link AllTasks}. */
  public get allTasks(): ActiveTask[] {
    return this.AllTasks;
  }
  /** @deprecated Use {@link AllTasks}. */
  public set allTasks(value: ActiveTask[]) {
    this.AllTasks = value;
  }
  public CurrentConversationTasks: ActiveTask[] = [];

  /** @deprecated Use {@link CurrentConversationTasks}. */
  public get currentConversationTasks(): ActiveTask[] {
    return this.CurrentConversationTasks;
  }
  /** @deprecated Use {@link CurrentConversationTasks}. */
  public set currentConversationTasks(value: ActiveTask[]) {
    this.CurrentConversationTasks = value;
  }
  public OtherConversationTasks: ActiveTask[] = [];

  /** @deprecated Use {@link OtherConversationTasks}. */
  public get otherConversationTasks(): ActiveTask[] {
    return this.OtherConversationTasks;
  }
  /** @deprecated Use {@link OtherConversationTasks}. */
  public set otherConversationTasks(value: ActiveTask[]) {
    this.OtherConversationTasks = value;
  }

  private destroy$ = new Subject<void>();

  /**
   * Wall-clock snapshot the elapsed-time template bindings read from. The template
   * must NOT call Date.now() (directly or via getElapsedTime) — a change-detection
   * pass that straddles a second boundary would then see two different values for
   * the same binding and throw NG0100 in dev mode. Instead this snapshot is stable
   * within a CD pass and advances via a 1s interval that runs only while the
   * dropdown is open (the only time elapsed text is rendered).
   */
  private _now = Date.now();
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private activeTasksService: ActiveTasksService
  ) {}

  ngOnInit() {
    // AIEngineBase is deferred at startup; kick off the load early so the
    // template helpers (getAgentIconClass / getAgentLogoUrl) find populated
    // .Agents data when they're called from the template. Fire-and-forget —
    // the helpers fall back to defaults until it's loaded.
    AIEngineBase.Instance.EnsureLoaded();

    // Subscribe to ALL active tasks across ALL conversations
    this.activeTasksService.tasks$
      .pipe(takeUntil(this.destroy$))
      .subscribe(tasks => {
        this.AllTasks = tasks;
        this.groupTasks();
      });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
    this.stopElapsedTimer();
  }

  private groupTasks(): void {
    this.CurrentConversationTasks = this.AllTasks.filter(
      task => task.conversationId === this.ConversationId
    );

    this.OtherConversationTasks = this.AllTasks.filter(
      task => task.conversationId && task.conversationId !== this.ConversationId
    );
  }

  ToggleDropdown(): void {
    this.IsOpen = !this.IsOpen;
    if (this.IsOpen) {
      this.startElapsedTimer();
    } else {
      this.stopElapsedTimer();
    }
  }

  /** @deprecated Use {@link ToggleDropdown}. */
  toggleDropdown(): void {
    return this.ToggleDropdown();
  }

  CloseDropdown(): void {
    this.IsOpen = false;
    this.stopElapsedTimer();
  }

  /** @deprecated Use {@link CloseDropdown}. */
  closeDropdown(): void {
    return this.CloseDropdown();
  }

  private startElapsedTimer(): void {
    this._now = Date.now(); // fresh snapshot for the first render
    if (this.elapsedTimer) {
      return;
    }
    // Zone-patched interval: each tick triggers CD, so the elapsed text advances
    // once per second while the dropdown is open. Stopped on close/destroy.
    this.elapsedTimer = setInterval(() => {
      this._now = Date.now();
    }, 1000);
  }

  private stopElapsedTimer(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  OnTaskClick(task: ActiveTask): void {
    // If task is from another conversation, emit navigation event
    if (task.conversationId && task.conversationId !== this.ConversationId) {
      this.NavigateToConversation.emit({
        conversationId: task.conversationId,
        taskId: task.id
      });
    }

    this.TaskClicked.emit(task);
    this.CloseDropdown();
  }

  /** @deprecated Use {@link OnTaskClick}. */
  onTaskClick(task: ActiveTask): void {
    return this.OnTaskClick(task);
  }

  GetElapsedTime(task: ActiveTask): string {
    // Reads the CD-stable snapshot, never Date.now() — see _now for why (NG0100).
    const elapsed = Math.max(0, this._now - task.startTime);
    const seconds = Math.floor(elapsed / 1000);

    if (seconds < 60) {
      return `${seconds}s`;
    }

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
  }

  /** @deprecated Use {@link GetElapsedTime}. */
  getElapsedTime(task: ActiveTask): string {
    return this.GetElapsedTime(task);
  }

  GetTrimmedStatus(status: string): string {
    const maxLength = 50;
    if (status.length <= maxLength) {
      return status;
    }
    return status.substring(0, maxLength) + '...';
  }

  /** @deprecated Use {@link GetTrimmedStatus}. */
  getTrimmedStatus(status: string): string {
    return this.GetTrimmedStatus(status);
  }

  /**
   * Get agent icon class by looking up agent in AIEngineBase cache
   * Similar to message-item component's aiAgentInfo getter
   */
  GetAgentIconClass(agentName: string): string {
    // Look up agent from AIEngineBase cache by name
    if (AIEngineBase.Instance.ReadableAgents.length) {
      const agent = AIEngineBase.Instance.ReadableAgents.find(a => a.Name === agentName);
      if (agent?.IconClass) {
        return agent.IconClass;
      }
    }

    // Default fallback icon
    return 'fas fa-robot';
  }

  /** @deprecated Use {@link GetAgentIconClass}. */
  getAgentIconClass(agentName: string): string {
    return this.GetAgentIconClass(agentName);
  }

  /**
   * Get agent logo URL by looking up agent in AIEngineBase cache
   * Returns null if no logo URL is available
   */
  GetAgentLogoUrl(agentName: string): string | null {
    // Look up agent from AIEngineBase cache by name
    if (AIEngineBase.Instance.ReadableAgents.length) {
      const agent = AIEngineBase.Instance.ReadableAgents.find(a => a.Name === agentName);
      if (agent?.LogoURL) {
        return agent.LogoURL;
      }
    }

    return null;
  }

  /** @deprecated Use {@link GetAgentLogoUrl}. */
  getAgentLogoUrl(agentName: string): string | null {
    return this.GetAgentLogoUrl(agentName);
  }
}
