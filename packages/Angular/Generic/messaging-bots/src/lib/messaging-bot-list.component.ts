import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { LogError } from '@memberjunction/core';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    DEFAULT_ICON_ACCENT,
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MessagingBotsDeleteOperation,
    MessagingBotsGetIconOperation,
    MessagingBotsGetSetupInfoOperation,
    type MJMessagingBotEntityExtended,
    type MessagingBotsGetSetupInfoOutput,
    type MessagingBotsPlatformInfo,
    type MessagingBotsPublisherDetails,
} from '@memberjunction/core-entities';
import { IndexByUUID, UUIDSet } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJConfirmService,
    MJEmptyStateComponent,
    MJMenuComponent,
    MJMenuDividerComponent,
    MJMenuItemComponent,
    MJMenuTriggerDirective,
} from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { AgentIconViewFor, type AgentIconView } from './agent-icon-view';
import { DownloadBotPackage, SetBotStatus } from './bot-actions';
import { EndpointPath } from './bot-panel-view';
import { BuildBotRows, SetupCounts, TeamsPlatformInfo, type BotMenuAction, type BotRowView } from './bot-row-view';
import {
    BotRowSubtitle,
    ChatAppsEmptyStatesFor,
    ReadyAgentsShown,
    SetupSummaryText,
    ShortURL,
    READY_AGENTS_PREVIEW_COUNT,
    type ChatAppsEmptyStates,
} from './chat-apps-view';
import { MessagingBotEditPanelComponent } from './messaging-bot-edit-panel.component';
import { DeleteResultMessage } from './messaging-bot-form';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import { MessagingBotPublishPanelComponent } from './messaging-bot-publish-panel.component';
import { TeamsPublisherDialogComponent } from './teams-publisher-dialog.component';

/** A bot row with what the page shows next to it. */
export interface ChatAppRow extends BotRowView {
    Icon: AgentIconView;
    Subtitle: string;
    EndpointPath: string | null;
}

/** An agent that has no Teams bot yet. */
export interface ReadyAgent {
    ID: string;
    Name: string;
    Icon: AgentIconView;
}

const MENU_LABELS: Record<Exclude<BotMenuAction, 'ToggleStatus'>, string> = {
    Edit: 'Edit',
    CopyEndpoint: 'Copy endpoint URL',
    Download: 'Download app package',
    Delete: 'Delete…',
};

const MENU_ICONS: Record<BotMenuAction, string> = {
    Edit: 'fa-solid fa-pen',
    CopyEndpoint: 'fa-regular fa-copy',
    Download: 'fa-solid fa-download',
    ToggleStatus: 'fa-solid fa-power-off',
    Delete: 'fa-solid fa-trash',
};

/**
 * The Chat Apps page: the Teams setup, the bots with their live state and a menu of actions,
 * the publisher details and the agents that are ready to publish. It opens the publish panel,
 * the edit panel and the publisher dialog.
 */
@Component({
    selector: 'mj-messaging-bot-list',
    standalone: true,
    imports: [
        SharedGenericModule,
        MJAlertComponent,
        MJButtonDirective,
        MJEmptyStateComponent,
        MJMenuComponent,
        MJMenuDividerComponent,
        MJMenuItemComponent,
        MJMenuTriggerDirective,
        MessagingBotIconComponent,
        MessagingBotPublishPanelComponent,
        MessagingBotEditPanelComponent,
        TeamsPublisherDialogComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <div class="ca">
      <div class="ca-toolbar">
        <p class="ca-lede">Put MJ agents in Teams. Each agent gets its own app. The main bot reaches all agents.</p>
        <span class="ca-status" role="status">{{ CopyStatus }}</span>
        @if (CanCreate) {
          <button mjButton variant="primary" [disabled]="Loading" (click)="OpenPublish(null)">
            <i class="fa-solid fa-plus" aria-hidden="true"></i>Publish an agent
          </button>
        }
      </div>

      @if (Message; as message) {
        <mj-alert Variant="error" [Message]="message" Dismissible (Dismissed)="Message = null"></mj-alert>
      }

      @if (Loading) {
        <mj-loading Text="Loading the bots…" Size="medium" role="status"></mj-loading>
      } @else {
        @if (SetupInfo && !Teams.Enabled) {
          <mj-alert Variant="warning" Message="Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs."></mj-alert>
        }

        @if (SetupInfo; as setup) {
          <section class="ca-setup" aria-label="Setup">
            <div class="ca-card ca-setup-item">
              <i class="ca-setup-icon fa-solid" aria-hidden="true"
                [class.fa-circle-check]="Teams.Enabled" [class.ca-ok]="Teams.Enabled"
                [class.fa-circle-xmark]="!Teams.Enabled" [class.ca-off]="!Teams.Enabled"></i>
              <div class="ca-grow">
                <div class="ca-strong">{{ Teams.Enabled ? 'Teams is on' : 'Teams is off' }}</div>
                <div class="ca-muted ca-small">{{ Teams.Enabled ? SummaryText : 'No bot can run in this server.' }}</div>
              </div>
            </div>
            <div class="ca-card ca-setup-item ca-setup-endpoint">
              <i class="ca-setup-icon ca-link fa-solid fa-link" aria-hidden="true"></i>
              <div class="ca-grow">
                <div class="ca-strong">Messaging endpoint base</div>
                @if (Teams.EndpointBaseURL; as base) {
                  <code class="ca-code">{{ base }}</code>
                } @else {
                  <div class="ca-muted ca-small">Teams is not set up in this server</div>
                }
              </div>
              @if (Teams.EndpointBaseURL; as base) {
                <button mjButton variant="icon" AriaLabel="Copy the endpoint base URL" (click)="Copy(base, 'the endpoint base URL')">
                  <i class="fa-regular fa-copy" aria-hidden="true"></i>
                </button>
              }
            </div>
            <div class="ca-card ca-setup-item">
              @if (PublisherMissing) {
                <i class="ca-setup-icon ca-warn fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <div class="ca-grow">
                  <div class="ca-strong">Publisher details</div>
                  <div class="ca-muted ca-small">Publisher details are missing</div>
                </div>
                <button mjButton variant="secondary" size="sm" (click)="PublisherDialogVisible = true">Set them</button>
              } @else {
                <i class="ca-setup-icon ca-ok fa-solid fa-circle-check" aria-hidden="true"></i>
                <div class="ca-grow">
                  <div class="ca-strong">Publisher details</div>
                  <div class="ca-muted ca-small">Complete · used by every package</div>
                </div>
              }
            </div>
          </section>
        }

        <div class="ca-columns">
          <section class="ca-card ca-bots" aria-labelledby="ca-bots-title">
            <div class="ca-bots-head">
              <h2 class="ca-h2" id="ca-bots-title">Bots</h2>
              <span class="ca-count">{{ Rows.length }}</span>
              <span class="ca-muted ca-small ca-push">Changes apply with no restart</span>
              <button mjButton variant="icon" AriaLabel="Refresh bot states" [disabled]="SetupLoading || Busy" (click)="RefreshStates()">
                <i class="fa-solid fa-rotate-right" [class.fa-spin]="SetupLoading" aria-hidden="true"></i>
              </button>
            </div>
            @if (Rows.length > 0) {
              <ul class="ca-rows">
                @for (row of Rows; track row.ID) {
                  <li class="ca-row">
                    <mj-messaging-bot-icon [View]="row.Icon" [Size]="40" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
                    <div class="ca-row-main">
                      <div class="ca-row-title">
                        @if (CanUpdate) {
                          <button type="button" class="ca-name" (click)="OpenEdit(row.ID, false)">{{ row.Name }}</button>
                        } @else {
                          <span class="ca-name-text">{{ row.Name }}</span>
                        }
                        @if (row.IsMain) { <span class="ca-main-tag">Main bot</span> }
                      </div>
                      <div class="ca-muted ca-small">{{ row.Subtitle }}</div>
                    </div>
                    <span class="ca-state"><span [class]="'ca-chip ca-chip-' + row.State">{{ row.State }}</span></span>
                    <div class="ca-endpoint">
                      @if (row.EndpointURL; as url) {
                        <code class="ca-code" [title]="url">{{ row.EndpointPath }}</code>
                        <button mjButton variant="icon" [AriaLabel]="'Copy the endpoint URL of ' + row.Name" (click)="Copy(url, 'the endpoint URL')">
                          <i class="fa-regular fa-copy" aria-hidden="true"></i>
                        </button>
                      } @else {
                        <span class="ca-muted ca-small">No endpoint</span>
                      }
                    </div>
                    <div class="ca-tags">
                      @if (row.SendsFiles) { <span class="ca-tag">Export files</span> }
                      <span class="ca-tag">v{{ row.AppVersion }}</span>
                    </div>
                    @if (row.MenuActions.length > 0) {
                      <button mjButton variant="icon" [AriaLabel]="'Actions for ' + row.Name" [disabled]="Busy" [mjMenuTriggerFor]="rowMenu">
                        <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
                      </button>
                      <ng-template #rowMenu>
                        <mj-menu [AriaLabel]="'Actions for ' + row.Name">
                          @for (action of row.MenuActions; track action) {
                            @if (action === 'Delete' && !$first) { <mj-menu-divider></mj-menu-divider> }
                            <mj-menu-item [Icon]="MenuIcon(action)" [class.ca-danger]="action === 'Delete'"
                              [Disabled]="action === 'Download' && !EmptyStates.CanDownload" (Triggered)="RunMenuAction(row, action)">
                              {{ MenuLabel(row, action) }}
                            </mj-menu-item>
                          }
                        </mj-menu>
                      </ng-template>
                    }
                    @if (row.State === 'Failed') {
                      <div class="ca-failed">
                        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                        <span class="ca-failed-text">{{ row.Reason ?? 'The bot did not start.' }}</span>
                        @if (row.ShowFixLogin) {
                          <button mjButton variant="danger" size="sm" (click)="OpenEdit(row.ID, true)">Fix login</button>
                        }
                      </div>
                    }
                  </li>
                }
              </ul>
            } @else if (EmptyStates.ShowNoBots) {
              <mj-empty-state Icon="fa-brands fa-microsoft" Title="No bots yet"
                Message="Publish an agent, or the main bot that reaches all agents, to Teams."
                [ActionText]="CanCreate ? 'Publish a bot' : ''" (Action)="OpenPublish(null)"></mj-empty-state>
            }
          </section>

          <aside class="ca-aside">
            <section class="ca-card ca-side" aria-labelledby="ca-publisher-title">
              <div class="ca-side-head">
                <h2 class="ca-h2 ca-grow" id="ca-publisher-title">Publisher details</h2>
                <button mjButton variant="secondary" size="sm" (click)="PublisherDialogVisible = true">Edit</button>
              </div>
              <p class="ca-muted ca-small ca-side-lede">Every app package of this MJ instance uses these values.</p>
              @if (Publisher; as details) {
                <dl class="ca-details">
                  <dt>Name</dt><dd>{{ details.PublisherName || 'Not set' }}</dd>
                  <dt>Website</dt><dd>@if (details.WebsiteURL) { <a [href]="details.WebsiteURL" target="_blank" rel="noopener">{{ Short(details.WebsiteURL) }}</a> } @else { Not set }</dd>
                  <dt>Privacy</dt><dd>@if (details.PrivacyURL) { <a [href]="details.PrivacyURL" target="_blank" rel="noopener">{{ Short(details.PrivacyURL) }}</a> } @else { Not set }</dd>
                  <dt>Terms</dt><dd>@if (details.TermsURL) { <a [href]="details.TermsURL" target="_blank" rel="noopener">{{ Short(details.TermsURL) }}</a> } @else { Not set }</dd>
                  <dt>Tenant</dt><dd>{{ details.DefaultTenantID ? 'Set · new bots use it' : 'Not set' }}</dd>
                  <dt>Icon color</dt>
                  <dd class="ca-color"><span class="ca-swatch" [style.background]="AccentColor" aria-hidden="true"></span>{{ AccentColor }}@if (!details.AccentColor) { (default) }</dd>
                </dl>
              } @else if (EmptyStates.ShowNoPublisher) {
                <p class="ca-muted ca-small">No publisher details are saved.</p>
              }
            </section>

            @if (CanCreate) {
              <section class="ca-card ca-side" aria-labelledby="ca-ready-title">
                <h2 class="ca-h2" id="ca-ready-title">Ready to publish</h2>
                <p class="ca-muted ca-small ca-side-lede">Active agents that have no Teams app yet.</p>
                @if (ReadyAgents.length > 0) {
                  <ul class="ca-ready">
                    @for (agent of ReadyShown; track agent.ID) {
                      <li class="ca-ready-item">
                        <mj-messaging-bot-icon [View]="agent.Icon" [Size]="32" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
                        <span class="ca-grow ca-ready-name">{{ agent.Name }}</span>
                        <button mjButton variant="flat" size="sm" [AriaLabel]="'Publish ' + agent.Name" (click)="OpenPublish(agent.ID)">Publish</button>
                      </li>
                    }
                  </ul>
                  @if (ReadyAgents.length > ReadyPreviewCount) {
                    <button mjButton variant="flat" size="sm" [attr.aria-expanded]="ShowAllAgents" (click)="ShowAllAgents = !ShowAllAgents">
                      {{ ShowAllAgents ? 'Show fewer' : 'Show all agents' }}
                    </button>
                  }
                } @else {
                  <p class="ca-muted ca-small">Every active agent has a Teams app.</p>
                }
              </section>
            }
          </aside>
        </div>
      }
    </div>

    <mj-messaging-bot-publish-panel [Provider]="Provider" [Visible]="PublishVisible" [AgentID]="PublishAgentID"
      [SetupInfo]="SetupInfo" [MJIconSrc]="MJIconSrc" (Published)="OnBotsChanged()" (Closed)="PublishVisible = false"></mj-messaging-bot-publish-panel>
    <mj-messaging-bot-edit-panel [Provider]="Provider" [Visible]="EditVisible" [BotID]="EditBotID" [OpenSecret]="EditOpenSecret"
      [SetupInfo]="SetupInfo" [MJIconSrc]="MJIconSrc" (Changed)="OnBotsChanged()" (Closed)="EditVisible = false"></mj-messaging-bot-edit-panel>
    <mj-teams-publisher-dialog [Provider]="Provider" [Visible]="PublisherDialogVisible"
      (Saved)="OnPublisherSaved()" (Closed)="PublisherDialogVisible = false"></mj-teams-publisher-dialog>
    `,
    styles: [`
      :host { display: block; container-type: inline-size; color: var(--mj-text-primary); }
      .ca { display: flex; flex-direction: column; gap: var(--mj-space-6); }
      .ca-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--mj-space-3); }
      .ca-toolbar button i { margin-right: var(--mj-space-2); }
      .ca-lede { flex: 1 1 320px; margin: 0; color: var(--mj-text-secondary); }
      .ca-status { font-size: var(--mj-text-sm); color: var(--mj-text-muted); }
      .ca-grow { flex: 1; min-width: 0; }
      .ca-push { margin-left: auto; }
      .ca-strong { font-weight: var(--mj-font-semibold); }
      .ca-muted { color: var(--mj-text-muted); }
      .ca-small { font-size: var(--mj-text-sm); }
      .ca-h2 { margin: 0; font-size: var(--mj-text-base); font-weight: var(--mj-font-semibold); }
      .ca-card { background: var(--mj-bg-surface-card); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-lg); }
      .ca-code {
        display: block; min-width: 0; font-family: var(--mj-font-family-mono); font-size: var(--mj-text-xs);
        color: var(--mj-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }

      .ca-setup { display: flex; flex-wrap: wrap; gap: var(--mj-space-3); }
      .ca-setup-item { flex: 1 1 220px; display: flex; align-items: center; gap: var(--mj-space-3); padding: var(--mj-space-3) var(--mj-space-4); min-width: 0; }
      .ca-setup-endpoint { flex: 2 1 380px; padding: var(--mj-space-1-5) var(--mj-space-2) var(--mj-space-1-5) var(--mj-space-4); }
      .ca-setup-icon { font-size: var(--mj-text-xl); flex-shrink: 0; }
      .ca-ok { color: var(--mj-status-success); }
      .ca-off { color: var(--mj-text-muted); }
      .ca-warn { color: var(--mj-status-warning); }
      .ca-link { color: var(--mj-brand-primary); }

      .ca-columns { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--mj-space-6); align-items: start; }
      @container (min-width: 1100px) {
        .ca-columns { grid-template-columns: minmax(0, 1fr) 340px; }
      }

      .ca-bots-head {
        display: flex; flex-wrap: wrap; align-items: center; gap: var(--mj-space-2-5);
        padding: var(--mj-space-2) var(--mj-space-3) var(--mj-space-2) var(--mj-space-5); border-bottom: 1px solid var(--mj-border-default);
      }
      .ca-count {
        font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); padding: 1px var(--mj-space-2);
        border-radius: var(--mj-radius-full); background: var(--mj-bg-surface-sunken); color: var(--mj-text-secondary);
      }
      .ca-rows { list-style: none; margin: 0; padding: 0; }
      .ca-row {
        display: flex; flex-wrap: wrap; align-items: center; gap: var(--mj-space-3);
        padding: var(--mj-space-3-5) var(--mj-space-3) var(--mj-space-3-5) var(--mj-space-5); border-bottom: 1px solid var(--mj-border-subtle);
      }
      .ca-row:last-child { border-bottom: none; }
      .ca-row:hover { background: var(--mj-bg-surface-hover); }
      .ca-row-main { flex: 1 1 170px; min-width: 0; }
      .ca-row-title { display: flex; align-items: center; gap: var(--mj-space-2); }
      .ca-name {
        padding: 0; border: 0; background: transparent; cursor: pointer; text-align: left;
        font: inherit; font-weight: var(--mj-font-semibold); font-size: var(--mj-text-base); color: var(--mj-text-primary);
      }
      .ca-name:hover { text-decoration: underline; }
      .ca-name:focus-visible { outline: 2px solid var(--mj-border-focus); outline-offset: 2px; border-radius: var(--mj-radius-sm); }
      .ca-name-text { font-weight: var(--mj-font-semibold); font-size: var(--mj-text-base); }
      .ca-main-tag {
        font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); padding: 2px var(--mj-space-2);
        border-radius: var(--mj-radius-full); background: var(--mj-status-info-bg); color: var(--mj-status-info-text);
      }
      .ca-state { width: 104px; flex: 0 0 auto; }
      .ca-chip {
        display: inline-flex; align-items: center; gap: var(--mj-space-1-5); padding: var(--mj-space-1) var(--mj-space-2-5);
        border-radius: var(--mj-radius-full); font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); white-space: nowrap;
        background: var(--mj-bg-surface-sunken); color: var(--mj-text-muted);
      }
      .ca-chip::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
      .ca-chip-Running { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
      .ca-chip-Failed { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
      .ca-chip-Active { background: var(--mj-status-info-bg); color: var(--mj-status-info-text); }
      .ca-endpoint { display: flex; align-items: center; gap: var(--mj-space-0-5); flex: 0 1 240px; min-width: 0; }
      .ca-tags { display: flex; gap: var(--mj-space-1-5); flex: 0 0 150px; justify-content: flex-end; }
      .ca-tag {
        font-size: var(--mj-text-xs); padding: 3px var(--mj-space-2); border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-default); color: var(--mj-text-secondary); white-space: nowrap;
      }
      .ca-failed {
        flex: 1 0 100%; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: var(--mj-space-3);
        margin-left: 52px; max-width: calc(100% - 52px); padding: var(--mj-space-2) var(--mj-space-2) var(--mj-space-2) var(--mj-space-3);
        border-radius: var(--mj-radius-md); background: var(--mj-status-error-bg);
        border: 1px solid color-mix(in srgb, var(--mj-status-error) 35%, transparent); color: var(--mj-status-error-text);
      }
      .ca-failed-text { flex: 1 1 240px; font-size: var(--mj-text-sm); }
      mj-menu-item.ca-danger { color: var(--mj-status-error-text); }

      .ca-aside { display: flex; flex-direction: column; gap: var(--mj-space-6); min-width: 0; }
      .ca-side { padding: var(--mj-space-4) var(--mj-space-5) var(--mj-space-5); }
      .ca-side-head { display: flex; align-items: center; gap: var(--mj-space-2); }
      .ca-side-lede { margin: var(--mj-space-1) 0 var(--mj-space-2); }
      .ca-details {
        display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--mj-space-2-5) var(--mj-space-4);
        margin: var(--mj-space-4) 0 0; font-size: var(--mj-text-sm);
      }
      .ca-details dt { color: var(--mj-text-muted); }
      .ca-details dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
      .ca-color { display: flex; align-items: center; gap: var(--mj-space-2); }
      .ca-swatch { width: 16px; height: 16px; border-radius: var(--mj-radius-sm); border: 1px solid var(--mj-border-default); flex-shrink: 0; }
      .ca-ready { list-style: none; margin: 0; padding: 0; }
      .ca-ready-item { display: flex; align-items: center; gap: var(--mj-space-3); padding: var(--mj-space-1) 0; }
      .ca-ready-name { font-weight: var(--mj-font-medium); }
    `],
})
export class MessagingBotListComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    public Bots: MJMessagingBotEntityExtended[] = [];
    public SetupInfo: MessagingBotsGetSetupInfoOutput | null = null;

    /** The Teams entry of the setup. */
    public get Teams(): MessagingBotsPlatformInfo {
        return TeamsPlatformInfo(this.SetupInfo);
    }
    public Rows: ChatAppRow[] = [];
    public ReadyAgents: ReadyAgent[] = [];
    public MJIconSrc: string | null = null;
    public CanCreate = false;
    public CanUpdate = false;
    public CanDelete = false;
    public Loading = true;
    public SetupLoading = false;
    public Busy = false;
    public Message: string | null = null;
    public CopyStatus = '';
    public ShowAllAgents = false;
    public PublishVisible = false;
    public PublishAgentID: string | null = null;
    public EditVisible = false;
    public EditBotID: string | null = null;
    public EditOpenSecret = false;
    public PublisherDialogVisible = false;
    public readonly ReadyPreviewCount = READY_AGENTS_PREVIEW_COUNT;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly confirm = inject(MJConfirmService);
    private readonly subscriptions: Subscription[] = [];
    private setupCounter = 0;
    private destroyed = false;
    private botsLoaded = false;
    private setupLoaded = false;
    /** The error text of the last failed setup load, cleared by a later good load. */
    private setupError: string | null = null;

    public async ngOnInit(): Promise<void> {
        this.readPermissions();
        void this.loadMJIcon();
        try {
            const provider = this.ProviderToUse;
            await this.botEngine.Config(false, undefined, provider);
            await this.agentEngine.Config(false, undefined, provider);
            if (this.destroyed) {
                return;
            }
            this.botsLoaded = true;
            this.subscribeToEngines();
            await this.loadSetupInfo();
        } catch (error) {
            LogError('The Chat Apps page could not be loaded.', null, error);
            this.Message = error instanceof Error ? error.message : 'The bots could not be loaded.';
        } finally {
            this.Loading = false;
            this.cdr.markForCheck();
        }
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.subscriptions.forEach((subscription) => subscription.unsubscribe());
    }

    public get Publisher(): MessagingBotsPublisherDetails | null {
        return this.SetupInfo?.PublisherDetails ?? null;
    }

    public get PublisherMissing(): boolean {
        return (this.SetupInfo?.MissingPublisherFields.length ?? 0) > 0;
    }

    public get EmptyStates(): ChatAppsEmptyStates {
        return ChatAppsEmptyStatesFor({
            BotsLoaded: this.botsLoaded,
            SetupLoaded: this.setupLoaded,
            BotCount: this.Rows.length,
            HasPublisher: !!this.Publisher,
            MissingPublisherFieldCount: this.SetupInfo?.MissingPublisherFields.length ?? 0,
        });
    }

    public get AccentColor(): string {
        return this.Publisher?.AccentColor?.trim() || DEFAULT_ICON_ACCENT;
    }

    public get SummaryText(): string {
        return SetupSummaryText(SetupCounts(this.Rows));
    }

    public get ReadyShown(): ReadyAgent[] {
        return ReadyAgentsShown(this.ReadyAgents, this.ShowAllAgents);
    }

    public Short(url: string): string {
        return ShortURL(url);
    }

    public MenuLabel(row: ChatAppRow, action: BotMenuAction): string {
        return action === 'ToggleStatus' ? row.ToggleLabel : MENU_LABELS[action];
    }

    public MenuIcon(action: BotMenuAction): string {
        return MENU_ICONS[action];
    }

    /** Opens the publish panel: at step 1 with no agent, at step 2 with an agent. */
    public OpenPublish(agentID: string | null): void {
        this.PublishAgentID = agentID;
        this.PublishVisible = true;
        this.cdr.markForCheck();
    }

    /** Opens the edit panel. With `openSecret`, the client secret field is open and focused. */
    public OpenEdit(botID: string, openSecret: boolean): void {
        this.EditBotID = botID;
        this.EditOpenSecret = openSecret;
        this.EditVisible = true;
        this.cdr.markForCheck();
    }

    public async RunMenuAction(row: ChatAppRow, action: BotMenuAction): Promise<void> {
        switch (action) {
            case 'Edit':
                this.OpenEdit(row.ID, false);
                return;
            case 'CopyEndpoint':
                if (row.EndpointURL) {
                    await this.Copy(row.EndpointURL, 'the endpoint URL');
                }
                return;
            case 'Download':
                await this.runAction(() => DownloadBotPackage(this.ProviderToUse, row.ID));
                return;
            case 'ToggleStatus':
                await this.runAction(() => SetBotStatus(this.ProviderToUse, row.ID, row.ToggleLabel === 'Enable' ? 'Active' : 'Disabled'));
                return;
            case 'Delete':
                await this.deleteBot(row);
                return;
        }
    }

    public async Copy(text: string, what: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            this.CopyStatus = `Copied ${what}.`;
        } catch (error) {
            LogError(`Could not copy ${what}.`, null, error);
            this.CopyStatus = `Could not copy ${what}.`;
        }
        this.cdr.markForCheck();
    }

    /** Loads the bot states again. */
    public async RefreshStates(): Promise<void> {
        await this.loadSetupInfo();
    }

    /** Loads the bots and the setup again after a panel saved, published or deleted a bot. */
    public async OnBotsChanged(): Promise<void> {
        await this.reloadAll();
    }

    public async OnPublisherSaved(): Promise<void> {
        await this.loadSetupInfo();
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** The agent cache of this component's provider. */
    private get agentEngine(): AIEngineBase {
        return AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    }

    private readPermissions(): void {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanCreate = !!permissions?.CanCreate;
        this.CanUpdate = !!permissions?.CanUpdate;
        this.CanDelete = !!permissions?.CanDelete;
    }

    /** Rebuilds the rows when the bots or the agents change. */
    private subscribeToEngines(): void {
        this.subscriptions.push(
            this.botEngine.Bots$.subscribe((bots) => {
                this.Bots = bots.filter((bot) => bot.Platform === 'Teams');
                this.rebuild();
            }),
            this.agentEngine.DataChange$.subscribe((event) => {
                if (event.config.PropertyName === '_agents') {
                    this.rebuild();
                }
            }),
        );
    }

    /** Loads the MJ icon once. A failure keeps the "MJ" text icon. */
    private async loadMJIcon(): Promise<void> {
        try {
            const result = await new MessagingBotsGetIconOperation().Execute({}, { provider: this.ProviderToUse });
            this.MJIconSrc = result.Success && result.Output ? `data:image/png;base64,${result.Output.PngBase64}` : null;
        } catch (error) {
            LogError('The MJ icon could not be loaded.', null, error);
            this.MJIconSrc = null;
        }
        this.cdr.markForCheck();
    }

    /** Loads the Teams setup and the bot states. A newer load wins. */
    private async loadSetupInfo(): Promise<void> {
        const load = ++this.setupCounter;
        this.SetupLoading = true;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
            if (load !== this.setupCounter) {
                return;
            }
            if (result.Success && result.Output) {
                this.SetupInfo = result.Output;
                this.onSetupLoaded();
            } else {
                this.onSetupFailed(result.ErrorMessage ?? 'Could not read the Teams setup.');
            }
        } catch (error) {
            LogError('The Teams setup could not be loaded.', null, error);
            if (load === this.setupCounter) {
                this.onSetupFailed('Could not read the Teams setup.');
            }
        } finally {
            if (load === this.setupCounter) {
                this.SetupLoading = false;
                this.rebuild();
            }
        }
    }

    /** Marks the setup as loaded and removes the error of an earlier failed setup load. */
    private onSetupLoaded(): void {
        this.setupLoaded = true;
        if (this.setupError !== null && this.Message === this.setupError) {
            this.Message = null;
        }
        this.setupError = null;
    }

    /** Marks the setup as not loaded and shows the error. */
    private onSetupFailed(message: string): void {
        this.setupLoaded = false;
        this.setupError = message;
        this.Message = message;
    }

    /** Loads the bots and the setup again. */
    private async reloadAll(): Promise<void> {
        try {
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
            this.botsLoaded = true;
        } catch (error) {
            LogError('The Teams bots could not be loaded again.', null, error);
            this.botsLoaded = false;
            this.Message = 'The bots could not be loaded again.';
        }
        await this.loadSetupInfo();
    }

    /** Makes the rows and the ready agents from the bots, the setup and the agents. */
    private rebuild(): void {
        const accent = this.SetupInfo?.PublisherDetails?.AccentColor;
        const agentsByID = IndexByUUID(this.agentEngine.Agents);
        const agentFor = (agentID: string | null) => (agentID ? agentsByID.Get(agentID) : undefined);
        const rows = BuildBotRows(
            this.Bots.map((bot) => ({
                ID: bot.ID,
                Name: bot.Name,
                AgentID: bot.AgentID,
                Path: bot.Path,
                Status: bot.Status,
                AppVersion: bot.AppVersion,
                SendsFiles: bot.AppSettingsObject?.SendArtifactFiles === true,
            })),
            {
                EndpointBaseURL: this.Teams.EndpointBaseURL,
                States: this.Teams.States,
                AgentName: (agentID) => agentFor(agentID)?.Name ?? agentID,
                CanUpdate: this.CanUpdate,
                CanDelete: this.CanDelete,
            },
        );
        this.Rows = rows.map((row) => ({
            ...row,
            Icon: AgentIconViewFor(agentFor(row.AgentID) ?? null, accent),
            Subtitle: BotRowSubtitle(row),
            EndpointPath: EndpointPath(row.EndpointURL),
        }));
        this.ReadyAgents = this.buildReadyAgents(accent);
        this.cdr.markForCheck();
    }

    /** Active agents that the user can run and that have no Teams bot, by name. */
    private buildReadyAgents(accent: string | null | undefined): ReadyAgent[] {
        const withBot = new UUIDSet(this.Bots.flatMap((bot) => (bot.AgentID ? [bot.AgentID] : [])));
        return this.agentEngine.Agents
            .filter((agent) => agent.Status === 'Active' && !!agent.Name && AIAgentPermissionHelper.IsDirectlyDiscoverable(agent))
            .filter((agent) => !withBot.Has(agent.ID))
            .map((agent) => ({ ID: agent.ID, Name: agent.Name ?? '', Icon: AgentIconViewFor(agent, accent) }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /** Asks, then deletes the bot. */
    private async deleteBot(row: ChatAppRow): Promise<void> {
        if (!(await this.askDelete(row.Name))) {
            return;
        }
        await this.runAction(async () => {
            const result = await new MessagingBotsDeleteOperation().Execute({ BotID: row.ID }, { provider: this.ProviderToUse });
            return DeleteResultMessage(result);
        });
    }

    /** Asks the user to confirm the delete. A failed question counts as no. */
    private async askDelete(name: string): Promise<boolean> {
        try {
            return await this.confirm.ConfirmDelete({
                title: `Delete ${name}?`,
                message: `Delete the bot ${name} and its login?`,
                detail: 'The Azure Bot and the Teams app stay. You cannot undo this.',
            });
        } catch (error) {
            LogError('The delete question could not be shown.', null, error);
            return false;
        }
    }

    /** Runs one bot action with the busy flag on, shows its error, then loads the bots and the setup again. */
    private async runAction(action: () => Promise<string | null>): Promise<void> {
        this.Busy = true;
        this.Message = null;
        this.cdr.markForCheck();
        try {
            this.Message = await action();
        } catch (error) {
            LogError('The bot action failed.', null, error);
            this.Message = 'The action failed.';
        }
        try {
            await this.reloadAll();
        } finally {
            this.Busy = false;
            this.cdr.markForCheck();
        }
    }
}
