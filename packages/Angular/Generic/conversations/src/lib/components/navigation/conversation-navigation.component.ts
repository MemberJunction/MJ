import { Component, Input, Output, EventEmitter } from '@angular/core';
import { NavigationTab } from '../../models/conversation-state.model';
import { UserInfo } from '@memberjunction/core';

@Component({
  standalone: false,
  selector: 'mj-conversation-navigation',
  template: `
    <div class="conversation-navigation">
      <div class="nav-left">
        <button class="nav-btn sidebar-toggle" (click)="sidebarToggled.emit()">
          <i class="fa-solid fa-bars"></i>
        </button>
      </div>
      <div class="nav-tabs">
        <button
          class="nav-tab"
          [class.active]="activeTab === 'conversations'"
          (click)="tabChanged.emit('conversations')">
          <i class="fa-solid fa-comments"></i>
          <span>Chats</span>
        </button>
        <button
          class="nav-tab"
          [class.active]="activeTab === 'collections'"
          (click)="tabChanged.emit('collections')">
          <i class="fa-solid fa-folder"></i>
          <span>Collections</span>
        </button>
        <button
          class="nav-tab"
          [class.active]="activeTab === 'tasks'"
          (click)="tabChanged.emit('tasks')">
          <i class="fa-solid fa-diagram-project"></i>
          <span>Agent Activity</span>
        </button>
      </div>
      <div class="nav-right">
        <mj-tasks-dropdown
          [currentUser]="currentUser"
          [conversationId]="conversationId"
          (navigateToConversation)="navigateToConversation.emit($event)">
        </mj-tasks-dropdown>
        <button class="nav-btn search-btn" (click)="searchTriggered.emit()" title="Search (Ctrl+K)">
          <i class="fa-solid fa-search"></i>
        </button>
        <button class="nav-btn refresh-btn" (click)="refreshTriggered.emit()" title="Refresh agent cache">
          <i class="fa-solid fa-sync-alt"></i>
        </button>
      </div>
    </div>
  `,
  styles: [`
    .conversation-navigation {
      display: flex;
      align-items: center;
      height: 100%;
      padding: 0 20px;
      gap: 24px;
      color: white;
    }
    .nav-left { display: flex; align-items: center; gap: 12px; }
    .nav-title { margin: 0; font-size: 18px; font-weight: 600; }
    .nav-tabs {
      display: flex;
      gap: 4px;
      flex: 1;
      height: 100%;
    }
    .nav-tab {
      padding: 0 20px;
      height: 100%;
      background: transparent;
      border: none;
      color: rgba(255,255,255,0.7);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      font-weight: 500;
      transition: all 0.2s;
      border-bottom: 3px solid transparent;
    }
    .nav-tab:hover {
      background: rgba(255,255,255,0.05);
      color: white;
    }
    .nav-tab.active {
      color: var(--mj-brand-on-primary);
      background: rgba(255,255,255,0.1);
      border-bottom-color: var(--mj-brand-on-primary);
    }
    .nav-right { display: flex; gap: 8px; }
    .nav-btn {
      width: 36px;
      height: 36px;
      border-radius: 6px;
      background: transparent;
      border: none;
      color: rgba(255,255,255,0.7);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.2s;
    }
    .nav-btn:hover {
      background: rgba(255,255,255,0.1);
      color: white;
    }
    .sidebar-toggle {
      display: flex;
    }

    /* Mobile adjustments: 481px - 768px */
    @media (max-width: 768px) {
      .conversation-navigation {
        padding: 0 12px;
        gap: 12px;
      }
      .sidebar-toggle {
        display: flex;
      }
      .nav-tab {
        padding: 0 12px;
        font-size: 13px;
        gap: 6px;
      }
      .nav-tab span {
        display: none;
      }
      .nav-tab i {
        font-size: 16px;
      }
      .nav-btn {
        width: 32px;
        height: 32px;
      }
      .nav-right {
        gap: 4px;
      }
    }

    /* Small Phone adjustments: <= 480px */
    @media (max-width: 480px) {
      .conversation-navigation {
        padding: 0 8px;
        gap: 8px;
      }
      .nav-tab {
        padding: 0 8px;
        font-size: 12px;
      }
      .nav-btn {
        width: 28px;
        height: 28px;
      }
      .nav-btn i {
        font-size: 14px;
      }
      .nav-right .nav-btn:last-child {
        display: none;
      }
    }
  `]
})
export class ConversationNavigationComponent {
  @Input() ActiveTab: NavigationTab = 'conversations';

  /** @deprecated Use {@link ActiveTab}. */
  @Input() set activeTab(value: NavigationTab) {
    this.ActiveTab = value;
  }
  /** @deprecated Use {@link ActiveTab}. */
  get activeTab(): NavigationTab {
    return this.ActiveTab;
  }
  @Input() EnvironmentId!: string;

  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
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
  @Input() ConversationId: string | null = null;

  /** @deprecated Use {@link ConversationId}. */
  @Input() set conversationId(value: string | null) {
    this.ConversationId = value;
  }
  /** @deprecated Use {@link ConversationId}. */
  get conversationId(): string | null {
    return this.ConversationId;
  }
  @Output() TabChanged = new EventEmitter<NavigationTab>();

  /**
   * @deprecated Use {@link TabChanged}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (tabChanged) keeps working. Must stay AFTER TabChanged: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() tabChanged = this.TabChanged;
  @Output() SidebarToggled = new EventEmitter<void>();

  /**
   * @deprecated Use {@link SidebarToggled}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (sidebarToggled) keeps working. Must stay AFTER SidebarToggled: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() sidebarToggled = this.SidebarToggled;
  @Output() SearchTriggered = new EventEmitter<void>();

  /**
   * @deprecated Use {@link SearchTriggered}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (searchTriggered) keeps working. Must stay AFTER SearchTriggered: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() searchTriggered = this.SearchTriggered;
  @Output() RefreshTriggered = new EventEmitter<void>();

  /**
   * @deprecated Use {@link RefreshTriggered}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (refreshTriggered) keeps working. Must stay AFTER RefreshTriggered: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() refreshTriggered = this.RefreshTriggered;
  @Output() NavigateToConversation = new EventEmitter<{conversationId: string; taskId: string}>();

  /**
   * @deprecated Use {@link NavigateToConversation}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (navigateToConversation) keeps working. Must stay AFTER NavigateToConversation: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() navigateToConversation = this.NavigateToConversation;
}