import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { UUIDsEqual } from '@memberjunction/global';
import type { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine, type MJApplicationEntity, type MJArtifactEntity, type MJConversationEntity, type MJDashboardEntity } from '@memberjunction/core-entities';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import type { LiveKitRoomError, LiveKitRoomState } from '@memberjunction/livekit-room-core';
import { ArtifactsModule } from '@memberjunction/ng-artifacts';
import { ConversationsModule } from '@memberjunction/ng-conversations';
import { DashboardViewerModule, type DashboardOpenEvent } from '@memberjunction/ng-dashboard-viewer';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { MJLiveKitRoomComponent } from '@memberjunction/ng-mj-livekit-room';
import type { RealtimeMiniBarActionType } from '../../src/main/desktop-companion-windows';
import { DesktopCompanionBridgeService } from './desktop-companion-bridge.service';
import { DesktopControlBridgeService } from './desktop-control-bridge.service';
import type { DesktopShellViewState, DesktopWorkspaceSection } from './desktop-shell-state.service';
import {
  ClampPanelWidth,
  DEFAULT_CONVERSATIONS_WIDTH_PX,
  DEFAULT_RAIL_WIDTH_PX,
  DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY,
  DefaultDesktopWorkspaceLayout,
  KEYBOARD_RESIZE_STEP_PX,
  MAX_CONVERSATIONS_WIDTH_PX,
  MAX_RAIL_WIDTH_PX,
  MIN_CONVERSATIONS_WIDTH_PX,
  MIN_RAIL_WIDTH_PX,
  ParseDesktopWorkspaceLayout,
  SerializeDesktopWorkspaceLayout,
  type DesktopWorkspaceLayoutState,
} from './desktop-workspace-layout';

/**
 * Native L3 Desktop Workspace shell mounting MemberJunction's highest-level L1/L2 Angular widgets:
 * - Conversations (`@memberjunction/ng-conversations` `<mj-conversation-chat-area>`)
 * - Dashboards (`@memberjunction/ng-dashboard-viewer` `<mj-dashboard-browser>` + `<mj-dashboard-viewer>`)
 * - Data Explorer (`@memberjunction/ng-entity-viewer` `<mj-entity-viewer>`)
 * - Artifacts (`@memberjunction/ng-artifacts` `<mj-artifact-viewer-panel>`)
 * - LiveKit Meet (`@memberjunction/ng-mj-livekit-room` `<mj-livekit-agent-room>`)
 * - Dynamic `MJ: Applications` launcher
 */
@Component({
  selector: 'mj-desktop-workspace',
  standalone: true,
  imports: [
    ConversationsModule,
    DashboardViewerModule,
    EntityViewerModule,
    ArtifactsModule,
    MJLiveKitRoomComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-desk-workspace"
      [class.is-resizing]="IsResizing"
      data-testid="desktop-workspace"
    >
      @if (Layout.RailVisible) {
        <aside
          class="mj-desk-rail"
          [style.width.px]="Layout.RailWidth"
          aria-label="Primary Workspace Navigation"
          data-testid="desktop-rail"
        >
          <div class="mj-desk-rail-header">
            <div class="mj-desk-rail-label">Workspace</div>
            <button
              type="button"
              class="mj-desk-panel-toggle-btn"
              title="Hide Navigation"
              aria-label="Hide navigation sidebar"
              aria-expanded="true"
              data-testid="toggle-rail-btn"
              (click)="ToggleRail()"
            >
              <i class="fa-solid fa-angles-left" aria-hidden="true"></i>
            </button>
          </div>
          <div class="mj-desk-rail-group">
            <button
              type="button"
              class="mj-desk-rail-item"
              [class.active]="State.ActiveSection === 'chat'"
              data-testid="nav-chat"
              (click)="SectionSelected.emit({ Section: 'chat' })"
            >
              <i class="fa-solid fa-comments" aria-hidden="true"></i>
              <span class="mj-desk-rail-text">Conversations</span>
              <kbd class="mj-desk-kbd">{{ ModKey }}1</kbd>
            </button>
            <button
              type="button"
              class="mj-desk-rail-item"
              [class.active]="State.ActiveSection === 'dashboards'"
              data-testid="nav-dashboards"
              (click)="SectionSelected.emit({ Section: 'dashboards' })"
            >
              <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
              <span class="mj-desk-rail-text">Dashboards</span>
              <kbd class="mj-desk-kbd">{{ ModKey }}2</kbd>
            </button>
            <button
              type="button"
              class="mj-desk-rail-item"
              [class.active]="State.ActiveSection === 'explorer'"
              data-testid="nav-explorer"
              (click)="SectionSelected.emit({ Section: 'explorer' })"
            >
              <i class="fa-solid fa-table-cells-large" aria-hidden="true"></i>
              <span class="mj-desk-rail-text">Data Explorer</span>
              <kbd class="mj-desk-kbd">{{ ModKey }}3</kbd>
            </button>
            <button
              type="button"
              class="mj-desk-rail-item"
              [class.active]="State.ActiveSection === 'artifacts'"
              data-testid="nav-artifacts"
              (click)="SectionSelected.emit({ Section: 'artifacts' })"
            >
              <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
              <span class="mj-desk-rail-text">Artifacts</span>
              <kbd class="mj-desk-kbd">{{ ModKey }}4</kbd>
            </button>
            <button
              type="button"
              class="mj-desk-rail-item"
              [class.active]="State.ActiveSection === 'livekit'"
              data-testid="nav-livekit"
              (click)="SectionSelected.emit({ Section: 'livekit' })"
            >
              <i class="fa-solid fa-video" aria-hidden="true"></i>
              <span class="mj-desk-rail-text">LiveKit Meet</span>
              <kbd class="mj-desk-kbd">{{ ModKey }}5</kbd>
            </button>
          </div>

          @if (State.Applications.length > 0) {
            <div class="mj-desk-rail-group">
              <div class="mj-desk-rail-label">Applications</div>
              @for (app of State.Applications; track app.ID) {
                <button
                  type="button"
                  class="mj-desk-rail-item"
                  [class.active]="State.ActiveSection === 'app' && State.ActiveAppSlug === app.Name"
                  (click)="SectionSelected.emit({ Section: 'app', AppSlug: app.Name })"
                >
                  <i [class]="app.Icon || 'fa-solid fa-cubes'" aria-hidden="true"></i>
                  <span class="mj-desk-rail-text">{{ app.Name }}</span>
                </button>
              }
            </div>
          }
        </aside>
        <div
          class="mj-desk-resizer"
          [class.active]="ActiveResizeTarget === 'rail'"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize navigation sidebar"
          [attr.aria-valuemin]="MinRailWidth"
          [attr.aria-valuemax]="MaxRailWidth"
          [attr.aria-valuenow]="Layout.RailWidth"
          tabindex="0"
          title="Drag to resize navigation (double-click to reset)"
          data-testid="rail-resizer"
          (pointerdown)="StartRailResize($event)"
          (dblclick)="ResetRailWidth()"
          (keydown)="OnRailResizerKeydown($event)"
        ></div>
      } @else {
        <aside
          class="mj-desk-rail-collapsed"
          aria-label="Collapsed Workspace Navigation"
          data-testid="desktop-rail-collapsed"
        >
          <button
            type="button"
            class="mj-desk-panel-toggle-btn"
            title="Show Navigation"
            aria-label="Show navigation sidebar"
            aria-expanded="false"
            data-testid="expand-rail-btn"
            (click)="ToggleRail()"
          >
            <i class="fa-solid fa-angles-right" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="mj-desk-collapsed-icon-btn"
            [class.active]="State.ActiveSection === 'chat'"
            title="Conversations ({{ ModKey }}1)"
            aria-label="Conversations"
            (click)="SectionSelected.emit({ Section: 'chat' })"
          >
            <i class="fa-solid fa-comments" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="mj-desk-collapsed-icon-btn"
            [class.active]="State.ActiveSection === 'dashboards'"
            title="Dashboards ({{ ModKey }}2)"
            aria-label="Dashboards"
            (click)="SectionSelected.emit({ Section: 'dashboards' })"
          >
            <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="mj-desk-collapsed-icon-btn"
            [class.active]="State.ActiveSection === 'explorer'"
            title="Data Explorer ({{ ModKey }}3)"
            aria-label="Data Explorer"
            (click)="SectionSelected.emit({ Section: 'explorer' })"
          >
            <i class="fa-solid fa-table-cells-large" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="mj-desk-collapsed-icon-btn"
            [class.active]="State.ActiveSection === 'artifacts'"
            title="Artifacts ({{ ModKey }}4)"
            aria-label="Artifacts"
            (click)="SectionSelected.emit({ Section: 'artifacts' })"
          >
            <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="mj-desk-collapsed-icon-btn"
            [class.active]="State.ActiveSection === 'livekit'"
            title="LiveKit Meet ({{ ModKey }}5)"
            aria-label="LiveKit Meet"
            (click)="SectionSelected.emit({ Section: 'livekit' })"
          >
            <i class="fa-solid fa-video" aria-hidden="true"></i>
          </button>
        </aside>
      }

      <section class="mj-desk-content">
        @switch (State.ActiveSection) {
          @case ('chat') {
            <div class="mj-desk-split">
              @if (Layout.ConversationsVisible) {
                <div
                  class="mj-desk-sublist"
                  [style.width.px]="Layout.ConversationsWidth"
                  data-testid="conversations-sublist"
                >
                  <div class="mj-desk-sublist-header">
                    <span class="mj-desk-sublist-title">Recent Conversations</span>
                    <div class="mj-desk-sublist-actions">
                      <button
                        type="button"
                        class="mj-desk-mini-btn"
                        title="New Conversation"
                        aria-label="New Conversation"
                        (click)="ConversationSelected.emit(null)"
                      >
                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                      </button>
                      <button
                        type="button"
                        class="mj-desk-panel-toggle-btn"
                        title="Hide Conversations"
                        aria-label="Hide conversations list"
                        aria-expanded="true"
                        data-testid="toggle-conversations-btn"
                        (click)="ToggleConversations()"
                      >
                        <i class="fa-solid fa-angles-left" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>
                  <div class="mj-desk-sublist-body">
                    @for (conv of State.Conversations; track conv.ID) {
                      <button
                        type="button"
                        class="mj-desk-sublist-item"
                        [class.active]="IsSameId(State.SelectedConversationId, conv.ID)"
                        (click)="ConversationSelected.emit(conv.ID)"
                      >
                        <i class="fa-regular fa-message" aria-hidden="true"></i>
                        <span>{{ conv.Name || 'Untitled Conversation' }}</span>
                      </button>
                    } @empty {
                      <div class="mj-desk-empty-hint">Start a new conversation on the right.</div>
                    }
                  </div>
                </div>
                <div
                  class="mj-desk-resizer"
                  [class.active]="ActiveResizeTarget === 'conversations'"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize conversations list"
                  [attr.aria-valuemin]="MinConversationsWidth"
                  [attr.aria-valuemax]="MaxConversationsWidth"
                  [attr.aria-valuenow]="Layout.ConversationsWidth"
                  tabindex="0"
                  title="Drag to resize conversations list (double-click to reset)"
                  data-testid="conversations-resizer"
                  (pointerdown)="StartConversationsResize($event)"
                  (dblclick)="ResetConversationsWidth()"
                  (keydown)="OnConversationsResizerKeydown($event)"
                ></div>
              } @else {
                <div
                  class="mj-desk-sublist-collapsed"
                  data-testid="conversations-sublist-collapsed"
                >
                  <button
                    type="button"
                    class="mj-desk-panel-toggle-btn"
                    title="Show Conversations"
                    aria-label="Show conversations list"
                    aria-expanded="false"
                    data-testid="expand-conversations-btn"
                    (click)="ToggleConversations()"
                  >
                    <i class="fa-solid fa-angles-right" aria-hidden="true"></i>
                  </button>
                  <button
                    type="button"
                    class="mj-desk-collapsed-icon-btn"
                    title="New Conversation"
                    aria-label="New Conversation"
                    (click)="ConversationSelected.emit(null)"
                  >
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                  </button>
                </div>
              }
              <div class="mj-desk-pane-main">
                @if (State.CurrentUser; as user) {
                  <mj-conversation-chat-area
                    [Provider]="Provider"
                    [EnvironmentId]="State.EnvironmentId"
                    [CurrentUser]="user"
                    [ConversationId]="State.SelectedConversationId"
                    [ComposerDraft]="State.PendingComposerDraft"
                    [ComposerAgentMention]="State.PendingComposerAgentMention"
                    [AllowRealtime]="true"
                    [AllowMentions]="true"
                    [AllowSkillCommands]="true"
                    (ComposerDraftConsumed)="ComposerDraftConsumed.emit()"
                    (ComposerAgentMentionConsumed)="ComposerAgentMentionConsumed.emit()"
                  ></mj-conversation-chat-area>
                }
              </div>
            </div>
          }

          @case ('dashboards') {
            <div class="mj-desk-pane-col">
              <div class="mj-desk-pane-toolbar">
                <div class="mj-desk-toolbar-left">
                  @if (SelectedDashboard; as dash) {
                    <button
                      type="button"
                      class="mj-desk-mini-btn"
                      (click)="DashboardSelected.emit(null)"
                    >
                      <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
                      <span>All Dashboards</span>
                    </button>
                    <strong class="mj-desk-toolbar-title">{{ dash.Name }}</strong>
                  } @else {
                    <strong class="mj-desk-toolbar-title">Dashboards ({{ State.Dashboards.length }})</strong>
                  }
                </div>
                @if (State.SelectedDashboardId; as dashId) {
                  <button
                    type="button"
                    class="mj-desk-mini-btn"
                    title="Open dashboard in a separate native window"
                    data-testid="desktop-tearoff-dashboard-btn"
                    (click)="TearOffRequested.emit(dashId)"
                  >
                    <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                    <span>Tear Off Window</span>
                  </button>
                }
              </div>

              <div class="mj-desk-pane-fill">
                @if (State.SelectedDashboardId) {
                  <mj-dashboard-viewer
                    [Provider]="Provider"
                    [DashboardId]="State.SelectedDashboardId"
                    [CanEdit]="State.SelectedDashboardCanEdit"
                  ></mj-dashboard-viewer>
                } @else {
                  <mj-dashboard-browser
                    [Dashboards]="MutableDashboards"
                    [Categories]="MutableDashboardCategories"
                    [Title]="'Dashboards'"
                    (DashboardOpen)="OnDashboardBrowserOpen($event)"
                  ></mj-dashboard-browser>
                }
              </div>
            </div>
          }

          @case ('explorer') {
            <div class="mj-desk-split">
              <div class="mj-desk-sublist">
                <div class="mj-desk-sublist-header">
                  <span>Entities ({{ FilteredEntities.length }})</span>
                </div>
                <div class="mj-desk-sublist-search">
                  <input
                    type="search"
                    class="mj-desk-search-input"
                    [value]="EntityFilterText"
                    (input)="OnEntityFilterInput($event)"
                    placeholder="Filter entities..."
                  />
                </div>
                <div class="mj-desk-sublist-body">
                  @for (entity of FilteredEntities; track entity.ID) {
                    <button
                      type="button"
                      class="mj-desk-sublist-item"
                      [class.active]="State.SelectedEntityName === entity.Name"
                      (click)="EntitySelected.emit(entity.Name)"
                    >
                      <i [class]="entity.Icon || 'fa-solid fa-database'" aria-hidden="true"></i>
                      <span>{{ entity.Name }}</span>
                    </button>
                  }
                </div>
              </div>
              <div class="mj-desk-pane-main">
                @if (SelectedEntityInfo; as entity) {
                  <mj-entity-viewer
                    [Provider]="Provider"
                    [Entity]="entity"
                    [SelectedRecordID]="State.SelectedRecordId"
                  ></mj-entity-viewer>
                } @else {
                  <div class="mj-desk-empty-center">Select an entity from the left list to browse records.</div>
                }
              </div>
            </div>
          }

          @case ('artifacts') {
            <div class="mj-desk-split">
              <div class="mj-desk-sublist">
                <div class="mj-desk-sublist-header">
                  <span>Artifacts ({{ State.Artifacts.length }})</span>
                </div>
                <div class="mj-desk-sublist-body">
                  @for (artifact of State.Artifacts; track artifact.ID) {
                    <button
                      type="button"
                      class="mj-desk-sublist-item"
                      [class.active]="IsSameId(State.SelectedArtifactId, artifact.ID)"
                      (click)="ArtifactSelected.emit(artifact.ID)"
                    >
                      <i class="fa-solid fa-file-code" aria-hidden="true"></i>
                      <span>{{ artifact.Name }}</span>
                    </button>
                  } @empty {
                    <div class="mj-desk-empty-hint">No artifacts available in this workspace yet.</div>
                  }
                </div>
              </div>
              <div class="mj-desk-pane-main">
                @if (State.SelectedArtifactId && State.CurrentUser; as user) {
                  <mj-artifact-viewer-panel
                    [Provider]="Provider"
                    [artifactId]="State.SelectedArtifactId!"
                    [CurrentUser]="user"
                    [EnvironmentId]="State.EnvironmentId"
                    [ShowCloseButton]="false"
                  ></mj-artifact-viewer-panel>
                } @else {
                  <div class="mj-desk-empty-center">Select an artifact to preview documents, code, or ComponentSpec apps.</div>
                }
              </div>
            </div>
          }

          @case ('livekit') {
            <div class="mj-desk-pane-fill">
              @if (ScreenPermissionWarning) {
                <div class="mj-desk-perm-banner" role="alert" data-testid="desktop-screen-permission-banner">
                  <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                  <span>{{ ScreenPermissionWarning }}</span>
                  <button
                    type="button"
                    class="mj-desk-mini-btn"
                    (click)="OnOpenScreenSettings()"
                  >
                    Open Screen Recording Settings
                  </button>
                  <button
                    type="button"
                    class="mj-desk-mini-btn"
                    (click)="ScreenPermissionWarning = null"
                  >
                    Dismiss
                  </button>
                </div>
              }
              @if (LiveKitErrorNotice) {
                <div class="mj-desk-perm-banner" role="alert" data-testid="desktop-livekit-error-banner">
                  <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                  <span>{{ LiveKitErrorNotice }}</span>
                  <button
                    type="button"
                    class="mj-desk-mini-btn"
                    (click)="LiveKitErrorNotice = null"
                  >
                    Dismiss
                  </button>
                </div>
              }
              <mj-livekit-agent-room
                #liveKitRoom
                [Provider]="Provider"
                [Mode]="'agent'"
                [AutoStart]="State.VoiceSessionRequested"
                [TargetAgentID]="EffectiveVoiceAgentId"
                [AgentName]="EffectiveVoiceAgentName"
                [DisplayName]="State.CurrentUser?.Name || 'Desktop User'"
                [BeforeScreenShareRequest]="BeforeLiveKitScreenShare"
                (Connected)="OnLiveKitStateChanged($event)"
                (StateChanged)="OnLiveKitStateChanged($event)"
                (Disconnected)="OnLiveKitDisconnected()"
                (ErrorOccurred)="OnLiveKitError($event)"
              ></mj-livekit-agent-room>
            </div>
          }

          @case ('app') {
            <div class="mj-desk-app-overview">
              @if (SelectedApplication; as app) {
                <div class="mj-desk-app-card">
                  <div class="mj-desk-app-header">
                    <i [class]="app.Icon || 'fa-solid fa-cubes'" aria-hidden="true"></i>
                    <h2>{{ app.Name }}</h2>
                  </div>
                  <p class="mj-desk-app-desc">{{ app.Description || 'MemberJunction dynamic application workspace.' }}</p>
                  <div class="mj-desk-app-actions">
                    <button type="button" class="mj-desk-mini-btn" (click)="SectionSelected.emit({ Section: 'dashboards' })">
                      Open Dashboards
                    </button>
                    <button type="button" class="mj-desk-mini-btn" (click)="SectionSelected.emit({ Section: 'explorer' })">
                      Browse Entities
                    </button>
                  </div>
                </div>
              } @else {
                <div class="mj-desk-empty-center">Application "{{ State.ActiveAppSlug }}" is not loaded.</div>
              }
            </div>
          }
        }
      </section>
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex: 1;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }

    .mj-desk-workspace {
      flex: 1;
      display: flex;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      background: var(--mj-bg-page);
    }

    .mj-desk-workspace.is-resizing {
      user-select: none;
      cursor: col-resize;
    }

    .mj-desk-workspace.is-resizing .mj-desk-pane-main {
      pointer-events: none;
    }

    .mj-desk-rail {
      flex-shrink: 0;
      min-height: 0;
      background: var(--mj-bg-surface);
      padding: 10px 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      overflow-y: auto;
      overflow-x: hidden;
    }

    .mj-desk-rail-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 2px 0 8px;
    }

    .mj-desk-rail-collapsed {
      width: 44px;
      flex-shrink: 0;
      min-height: 0;
      background: var(--mj-bg-surface);
      border-right: 1px solid var(--mj-border-subtle);
      padding: 8px 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      overflow-y: auto;
    }

    .mj-desk-panel-toggle-btn,
    .mj-desk-collapsed-icon-btn {
      width: 28px;
      height: 28px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      font-size: 12px;
    }

    .mj-desk-panel-toggle-btn:hover,
    .mj-desk-collapsed-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-desk-collapsed-icon-btn.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .mj-desk-resizer {
      width: 5px;
      flex-shrink: 0;
      cursor: col-resize;
      background: transparent;
      border-left: 1px solid var(--mj-border-subtle);
      position: relative;
      touch-action: none;
      transition: background 0.12s ease;
    }

    .mj-desk-resizer:hover,
    .mj-desk-resizer:focus-visible,
    .mj-desk-resizer.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 28%, transparent);
      border-left-color: var(--mj-brand-primary);
      outline: none;
    }

    .mj-desk-rail-group {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .mj-desk-rail-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
      padding: 0 4px;
    }

    .mj-desk-rail-item {
      height: 34px;
      padding: 0 10px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 13px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 9px;
      cursor: pointer;
      text-align: left;
    }

    .mj-desk-rail-item:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-desk-rail-item.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .mj-desk-rail-text {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-desk-kbd {
      font-size: 10px;
      color: var(--mj-text-muted);
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      border-radius: 4px;
      padding: 1px 4px;
    }

    .mj-desk-content {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    .mj-desk-split {
      flex: 1;
      display: flex;
      min-height: 0;
    }

    .mj-desk-sublist {
      flex-shrink: 0;
      background: var(--mj-bg-surface-card);
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }

    .mj-desk-sublist-collapsed {
      width: 40px;
      flex-shrink: 0;
      border-right: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      padding: 8px 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      min-height: 0;
    }

    .mj-desk-sublist-header {
      height: 40px;
      padding: 0 8px 0 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      flex-shrink: 0;
    }

    .mj-desk-sublist-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    .mj-desk-sublist-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .mj-desk-sublist-search {
      padding: 8px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }

    .mj-desk-search-input {
      width: 100%;
      height: 30px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12px;
    }

    .mj-desk-sublist-body {
      flex: 1;
      overflow-y: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .mj-desk-sublist-item {
      height: 32px;
      padding: 0 8px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      text-align: left;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-desk-sublist-item:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-desk-sublist-item.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .mj-desk-pane-main,
    .mj-desk-pane-fill {
      flex: 1;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }

    .mj-desk-pane-col {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }

    .mj-desk-pane-toolbar {
      height: 44px;
      padding: 0 14px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-shrink: 0;
    }

    .mj-desk-toolbar-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .mj-desk-toolbar-title {
      font-size: 13px;
      color: var(--mj-text-primary);
    }

    .mj-desk-mini-btn {
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
    }

    .mj-desk-mini-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-desk-empty-hint {
      padding: 16px 10px;
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    .mj-desk-empty-center {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      color: var(--mj-text-muted);
      padding: 24px;
    }

    .mj-desk-app-overview {
      flex: 1;
      padding: 28px;
      display: flex;
      align-items: flex-start;
      justify-content: center;
    }

    .mj-desk-app-card {
      width: 100%;
      max-width: 560px;
      padding: 24px;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .mj-desk-app-header {
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--mj-text-primary);
    }

    .mj-desk-app-header h2 {
      margin: 0;
      font-size: 18px;
    }

    .mj-desk-app-desc {
      margin: 0;
      font-size: 13px;
      color: var(--mj-text-secondary);
      line-height: 1.5;
    }

    .mj-desk-app-actions {
      display: flex;
      gap: 8px;
    }

    .mj-desk-perm-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      font-size: 12px;
      background: var(--mj-status-warning-bg);
      border-bottom: 1px solid var(--mj-status-warning-border);
      color: var(--mj-status-warning-text);
      flex-shrink: 0;
    }

    .mj-desk-perm-banner span {
      flex: 1;
    }
  `],
})
export class DesktopWorkspaceComponent implements OnInit, OnDestroy {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly controlBridge = inject(DesktopControlBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly subscriptions = new Subscription();

  @ViewChild('liveKitRoom') public LiveKitRoomRef?: MJLiveKitRoomComponent;

  private _state!: DesktopShellViewState;
  private _provider: GraphQLDataProvider | null = null;
  private lastHandledVoiceNonce = 0;
  private isLiveKitConnected = false;
  private lastScreenShareActive = false;
  private isInitialized = false;
  private activeResize: {
    readonly Target: 'rail' | 'conversations';
    readonly PointerId: number;
    readonly Element: HTMLElement;
    readonly StartX: number;
    readonly StartWidth: number;
  } | null = null;
  private readonly onWindowPointerMove = (event: PointerEvent): void => this.handleResizePointerMove(event);
  private readonly onWindowPointerUp = (event: PointerEvent): void => this.handleResizePointerUp(event);

  public Layout: DesktopWorkspaceLayoutState = DefaultDesktopWorkspaceLayout();
  public readonly MinRailWidth = MIN_RAIL_WIDTH_PX;
  public readonly MaxRailWidth = MAX_RAIL_WIDTH_PX;
  public readonly MinConversationsWidth = MIN_CONVERSATIONS_WIDTH_PX;
  public readonly MaxConversationsWidth = MAX_CONVERSATIONS_WIDTH_PX;

  public get IsResizing(): boolean {
    return this.activeResize !== null;
  }

  public get ActiveResizeTarget(): 'rail' | 'conversations' | null {
    return this.activeResize?.Target ?? null;
  }

  @Input({ required: true })
  public set State(value: DesktopShellViewState) {
    this._state = value;
    if (
      value.VoiceSessionRequested &&
      value.ActiveSection === 'livekit' &&
      value.VoiceSessionRequestNonce > this.lastHandledVoiceNonce
    ) {
      this.lastHandledVoiceNonce = value.VoiceSessionRequestNonce;
      this.LiveKitErrorNotice = null;
      if (this.LiveKitRoomRef) {
        queueMicrotask(() => {
          if (this.LiveKitRoomRef) {
            void this.LiveKitRoomRef.Start();
          }
        });
      }
    }
  }
  public get State(): DesktopShellViewState {
    return this._state;
  }

  @Input()
  public set Provider(value: GraphQLDataProvider | null) {
    if (value !== this._provider) {
      this._provider = value;
      if (this.isInitialized) {
        this.loadPersistedLayout();
      }
    }
  }
  public get Provider(): GraphQLDataProvider | null {
    return this._provider;
  }

  @Output() SectionSelected = new EventEmitter<{ Section: DesktopWorkspaceSection; AppSlug?: string }>();
  @Output() ConversationSelected = new EventEmitter<string | null>();
  @Output() DashboardSelected = new EventEmitter<string | null>();
  @Output() TearOffRequested = new EventEmitter<string>();
  @Output() EntitySelected = new EventEmitter<string>();
  @Output() ArtifactSelected = new EventEmitter<string>();
  @Output() ComposerDraftConsumed = new EventEmitter<void>();
  @Output() ComposerAgentMentionConsumed = new EventEmitter<void>();
  @Output() VoiceSessionEnded = new EventEmitter<void>();

  public EntityFilterText = '';
  public ScreenPermissionWarning: string | null = null;
  public LiveKitErrorNotice: string | null = null;

  public get EffectiveVoiceAgentId(): string | null {
    return this.State.ActiveVoiceAgentId ?? this.State.SelectedAgentId ?? this.State.AvailableAgents[0]?.Id ?? null;
  }

  public get EffectiveVoiceAgentName(): string | null {
    return (
      this.State.ActiveVoiceAgentName ??
      this.State.SelectedAgentName ??
      this.State.AvailableAgents[0]?.Name ??
      'MemberJunction Agent'
    );
  }

  public readonly BeforeLiveKitScreenShare = async (): Promise<boolean> => {
    if (!this.companion.IsAvailable) {
      return true;
    }
    const status = await this.companion.GetPermissionStatus('screen');
    if (status === 'denied' || status === 'restricted') {
      this.ScreenPermissionWarning =
        'Screen Recording permission is disabled in OS Privacy settings. Enable it to share your screen or windows.';
      this.cdr.markForCheck();
      return false;
    }
    this.ScreenPermissionWarning = null;
    this.cdr.markForCheck();
    return true;
  };

  public ngOnInit(): void {
    this.isInitialized = true;
    this.loadPersistedLayout();
    this.subscriptions.add(
      this.companion.MiniBarAction$.subscribe((action) => {
        void this.handleMiniBarAction(action);
      })
    );
  }

  public ngOnDestroy(): void {
    this.stopActiveResize();
    this.syncScreenShareOverlay(false);
    this.subscriptions.unsubscribe();
  }

  public ToggleRail(): void {
    this.updateLayout({ ...this.Layout, RailVisible: !this.Layout.RailVisible });
  }

  public ToggleConversations(): void {
    this.updateLayout({ ...this.Layout, ConversationsVisible: !this.Layout.ConversationsVisible });
  }

  public StartRailResize(event: PointerEvent): void {
    this.startResize(event, 'rail', this.Layout.RailWidth);
  }

  public StartConversationsResize(event: PointerEvent): void {
    this.startResize(event, 'conversations', this.Layout.ConversationsWidth);
  }

  public ResetRailWidth(): void {
    this.updateLayout({ ...this.Layout, RailWidth: DEFAULT_RAIL_WIDTH_PX });
  }

  public ResetConversationsWidth(): void {
    this.updateLayout({ ...this.Layout, ConversationsWidth: DEFAULT_CONVERSATIONS_WIDTH_PX });
  }

  public OnRailResizerKeydown(event: KeyboardEvent): void {
    this.handleResizerKeydown(event, 'rail');
  }

  public OnConversationsResizerKeydown(event: KeyboardEvent): void {
    this.handleResizerKeydown(event, 'conversations');
  }

  private startResize(event: PointerEvent, target: 'rail' | 'conversations', startWidth: number): void {
    if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) {
      return;
    }
    event.preventDefault();
    this.stopActiveResize();
    const element = event.currentTarget;
    if (typeof element.setPointerCapture === 'function') {
      element.setPointerCapture(event.pointerId);
    }
    this.activeResize = {
      Target: target,
      PointerId: event.pointerId,
      Element: element,
      StartX: event.clientX,
      StartWidth: startWidth,
    };
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);
    this.cdr.markForCheck();
  }

  private handleResizePointerMove(event: PointerEvent): void {
    const active = this.activeResize;
    if (!active || event.pointerId !== active.PointerId) {
      return;
    }
    const delta = event.clientX - active.StartX;
    this.applyPanelWidth(active.Target, active.StartWidth + delta);
  }

  private handleResizePointerUp(event: PointerEvent): void {
    if (!this.activeResize || event.pointerId !== this.activeResize.PointerId) {
      return;
    }
    this.stopActiveResize();
  }

  private stopActiveResize(): void {
    const active = this.activeResize;
    if (!active) {
      return;
    }
    this.activeResize = null;
    if (typeof active.Element.releasePointerCapture === 'function') {
      try {
        active.Element.releasePointerCapture(active.PointerId);
      } catch {
        // Ignore if capture was already released by the browser
      }
    }
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerUp);
    this.cdr.markForCheck();
  }

  private handleResizerKeydown(event: KeyboardEvent, target: 'rail' | 'conversations'): void {
    const currentWidth = target === 'rail' ? this.Layout.RailWidth : this.Layout.ConversationsWidth;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.applyPanelWidth(target, currentWidth - KEYBOARD_RESIZE_STEP_PX);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.applyPanelWidth(target, currentWidth + KEYBOARD_RESIZE_STEP_PX);
    } else if (event.key === 'Home') {
      event.preventDefault();
      this.applyPanelWidth(target, target === 'rail' ? MIN_RAIL_WIDTH_PX : MIN_CONVERSATIONS_WIDTH_PX);
    } else if (event.key === 'End') {
      event.preventDefault();
      this.applyPanelWidth(target, target === 'rail' ? MAX_RAIL_WIDTH_PX : MAX_CONVERSATIONS_WIDTH_PX);
    }
  }

  private applyPanelWidth(target: 'rail' | 'conversations', nextWidth: number): void {
    if (target === 'rail') {
      const clamped = ClampPanelWidth(nextWidth, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX);
      if (clamped !== this.Layout.RailWidth) {
        this.updateLayout({ ...this.Layout, RailWidth: clamped });
      }
      return;
    }
    const clamped = ClampPanelWidth(
      nextWidth,
      MIN_CONVERSATIONS_WIDTH_PX,
      MAX_CONVERSATIONS_WIDTH_PX,
      DEFAULT_CONVERSATIONS_WIDTH_PX
    );
    if (clamped !== this.Layout.ConversationsWidth) {
      this.updateLayout({ ...this.Layout, ConversationsWidth: clamped });
    }
  }

  private updateLayout(next: DesktopWorkspaceLayoutState): void {
    this.Layout = next;
    this.persistLayout(next);
    this.cdr.markForCheck();
  }

  private resolveUserInfoEngine(): UserInfoEngine | null {
    try {
      const engine: UserInfoEngine = this.Provider
        ? (UserInfoEngine.GetProviderInstance<UserInfoEngine>(this.Provider, UserInfoEngine) as UserInfoEngine)
        : UserInfoEngine.Instance;
      return engine && engine.Loaded ? engine : null;
    } catch {
      return null;
    }
  }

  private loadPersistedLayout(): void {
    const engine = this.resolveUserInfoEngine();
    if (!engine) {
      return;
    }
    try {
      const raw = engine.GetSetting(DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY);
      if (raw) {
        this.Layout = ParseDesktopWorkspaceLayout(raw);
        this.cdr.markForCheck();
      }
    } catch {
      // Graceful fallback to default layout when User Settings are unavailable
    }
  }

  private persistLayout(layout: DesktopWorkspaceLayoutState): void {
    const engine = this.resolveUserInfoEngine();
    if (!engine) {
      return;
    }
    try {
      engine.SetSettingDebounced(DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY, SerializeDesktopWorkspaceLayout(layout));
    } catch {
      // Graceful fallback when User Settings cannot be persisted
    }
  }

  public OnLiveKitStateChanged(roomState: LiveKitRoomState): void {
    const isConnected = roomState.Status === 'connected' || roomState.Status === 'reconnecting';
    this.isLiveKitConnected = isConnected;
    this.syncScreenShareOverlay(isConnected && roomState.LocalMedia.ScreenShareEnabled);
    if (isConnected && this.LiveKitErrorNotice) {
      this.LiveKitErrorNotice = null;
      this.cdr.markForCheck();
    }
    if (!this.companion.IsAvailable) {
      return;
    }
    const activeSpeakerIdentity = roomState.ActiveSpeakerIdentities[0];
    const speakerParticipant = activeSpeakerIdentity
      ? roomState.Remote.find((p) => p.Identity === activeSpeakerIdentity) ??
        (roomState.Local?.Identity === activeSpeakerIdentity ? roomState.Local : undefined)
      : undefined;
    const activeSpeakerName = speakerParticipant?.DisplayName || speakerParticipant?.Identity;
    const remoteAgent = roomState.Remote.find((p) => p.Role === 'agent');
    const liveAudioLevel =
      speakerParticipant?.AudioLevel ??
      roomState.Local?.AudioLevel ??
      (activeSpeakerIdentity ? 0.72 : roomState.LocalMedia.MicrophoneEnabled ? 0.16 : 0);

    void this.companion.UpdateMiniBarState({
      Active: isConnected,
      Status:
        roomState.Status === 'connected'
          ? 'connected'
          : roomState.Status === 'reconnecting'
            ? 'reconnecting'
            : roomState.Status === 'connecting'
              ? 'connecting'
              : 'disconnected',
      ...(roomState.RoomName ? { RoomName: roomState.RoomName } : {}),
      ...(remoteAgent ? { AgentName: remoteAgent.DisplayName || remoteAgent.Identity } : {}),
      MicrophoneEnabled: roomState.LocalMedia.MicrophoneEnabled,
      CameraEnabled: roomState.LocalMedia.CameraEnabled,
      ScreenShareEnabled: roomState.LocalMedia.ScreenShareEnabled,
      ...(activeSpeakerName ? { ActiveSpeakerName: activeSpeakerName } : {}),
      AudioLevel: liveAudioLevel,
    });
  }

  public OnLiveKitDisconnected(): void {
    this.isLiveKitConnected = false;
    this.syncScreenShareOverlay(false);
    this.VoiceSessionEnded.emit();
    if (!this.companion.IsAvailable) {
      return;
    }
    void this.companion.UpdateMiniBarState({
      Active: false,
      Status: 'disconnected',
      ScreenShareEnabled: false,
      CameraEnabled: false,
      AudioLevel: 0,
    });
  }

  public OnLiveKitError(error: LiveKitRoomError): void {
    this.LiveKitErrorNotice = error.Message || 'Realtime voice session failed to connect.';
    this.cdr.markForCheck();
    if (!this.isLiveKitConnected || error.Kind === 'connect') {
      this.isLiveKitConnected = false;
      this.syncScreenShareOverlay(false);
      this.VoiceSessionEnded.emit();
      if (this.companion.IsAvailable) {
        void this.companion.UpdateMiniBarState({
          Active: false,
          Status: 'disconnected',
          ScreenShareEnabled: false,
          CameraEnabled: false,
          AudioLevel: 0,
        });
      }
    }
  }

  public OnOpenScreenSettings(): void {
    void this.companion.OpenSystemPreferences('screen');
  }

  private syncScreenShareOverlay(active: boolean): void {
    if (active === this.lastScreenShareActive) {
      return;
    }
    this.lastScreenShareActive = active;
    if (this.controlBridge.IsAvailable) {
      void this.controlBridge.SetScreenShareState(active);
    }
  }

  private async handleMiniBarAction(action: RealtimeMiniBarActionType): Promise<void> {
    const room = this.LiveKitRoomRef;
    if (!room) {
      return;
    }
    switch (action) {
      case 'toggle-mic':
        room.ToggleMicrophone();
        return;
      case 'toggle-camera':
        room.ToggleCamera();
        return;
      case 'toggle-screen-share':
        await room.ToggleScreenShare();
        return;
      case 'hang-up':
        await room.LeaveRoom();
        return;
      case 'expand-main':
      case 'toggle-desktop-control':
        return;
    }
  }

  public get ModKey(): string {
    return this.State.Platform === 'darwin' ? '⌘' : 'Ctrl+';
  }

  public get MutableDashboards(): MJDashboardEntity[] {
    return [...this.State.Dashboards];
  }

  public get MutableDashboardCategories(): typeof this.State.DashboardCategories[number][] {
    return [...this.State.DashboardCategories];
  }

  public get SelectedDashboard(): MJDashboardEntity | null {
    if (!this.State.SelectedDashboardId) {
      return null;
    }
    return this.State.Dashboards.find((d) => UUIDsEqual(d.ID, this.State.SelectedDashboardId)) ?? null;
  }

  public IsSameId(a: string | null | undefined, b: string | null | undefined): boolean {
    return UUIDsEqual(a, b);
  }

  public get SelectedEntityInfo(): EntityInfo | null {
    if (!this.State.SelectedEntityName) {
      return null;
    }
    return this.State.Entities.find((e) => e.Name === this.State.SelectedEntityName) ?? null;
  }

  public get SelectedApplication(): MJApplicationEntity | null {
    if (!this.State.ActiveAppSlug) {
      return null;
    }
    const target = this.State.ActiveAppSlug.toLowerCase();
    return this.State.Applications.find((a) => a.Name.toLowerCase() === target) ?? null;
  }

  public get FilteredEntities(): readonly EntityInfo[] {
    const query = this.EntityFilterText.trim().toLowerCase();
    if (!query) {
      return this.State.Entities;
    }
    return this.State.Entities.filter((e) => e.Name.toLowerCase().includes(query));
  }

  public OnEntityFilterInput(event: Event): void {
    this.EntityFilterText = (event.target as HTMLInputElement).value;
  }

  public OnDashboardBrowserOpen(event: DashboardOpenEvent): void {
    if (event.OpenInNewTab) {
      this.TearOffRequested.emit(event.Dashboard.ID);
      return;
    }
    this.DashboardSelected.emit(event.Dashboard.ID);
  }
}
