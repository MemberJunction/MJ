import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MessagingBotEngine,
    MessagingBotsDeleteOperation,
    MessagingBotsGetIconOperation,
    MessagingBotsGetSetupInfoOperation,
    MessagingBotsSaveOperation,
    type MJMessagingBotEntityExtended,
    type MessagingBotFieldError,
    type MessagingBotsGetIconOutput,
    type MessagingBotsGetSetupInfoOutput,
    type MessagingBotsGetSlackManifestOutput,
    type MessagingBotsPlatform,
    type MessagingBotsPlatformInfo,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJConfirmService,
    MJSwitchComponent,
    MjSlidePanelComponent,
} from '@memberjunction/ng-ui-components';
import { AgentIconViewFor, AppIconText, type AgentIconView } from './agent-icon-view';
import { DownloadAgentIcon, DownloadBotPackage, FetchSlackManifest, SetBotStatus } from './bot-actions';
import { TopErrors, UnsavedChangesText } from './bot-panel-view';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { MessagingBotConnectionComponent } from './messaging-bot-connection.component';
import { EndpointFor, LiveState, MAIN_BOT_AGENT_LABEL, PlatformInfoFor, SlackAppPageURL, type BotRowState } from './bot-row-view';
import { MessagingBotAppFieldsComponent } from './messaging-bot-app-fields.component';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import { PLATFORM_TEXTS, STATE_LABELS, type PlatformTexts } from './platform-texts';
import { TeamsPublisherDialogComponent } from './teams-publisher-dialog.component';
import { SlackManifestLoader } from './slack-manifest-loader';
import {
    ChangedFieldCount,
    CheckBotForm,
    DeleteResultMessage,
    EditBotForm,
    ToSaveInput,
    type MessagingBotFormValues,
} from './messaging-bot-form';

let nextPanelID = 0;

/**
 * A slide-in panel that edits one app: its connection, its app texts and the export files switch.
 * For Teams it also has the scopes and downloads the Teams app. It turns the app off or on, and removes it.
 * With `OpenSecret` it opens with the secret field open and focused.
 */
@Component({
    selector: 'mj-messaging-bot-edit-panel',
    standalone: true,
    imports: [
        FormsModule,
        SharedGenericModule,
        MjSlidePanelComponent,
        MJButtonDirective,
        MJAlertComponent,
        MJSwitchComponent,
        MessagingBotIconComponent,
        MessagingBotAppFieldsComponent,
        MessagingBotConnectionComponent,
        TeamsPublisherDialogComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-slide-panel Mode="slide" [Visible]="Visible" [WidthPx]="600" [Title]="Bot?.Name ?? 'Edit app'"
      [CanClose]="CanClose" (Closed)="Close()">
      <div class="bp">
        @if (Bot; as bot) {
          <div class="bp-head">
            <div class="bp-row ep-identity">
              <mj-messaging-bot-icon [View]="HeaderView" [Size]="44" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
              <div class="bp-grow">
                <span class="bp-chip" [class]="'bp-chip-' + Live.State">{{ StateLabel }}</span>
                <div class="bp-muted bp-small ep-meta">Agent: {{ AgentName }}@if (IsTeams) { · app version {{ bot.AppVersion }}}</div>
              </div>
            </div>
            <div class="bp-row ep-actions">
              @if (IsTeams) {
                <button mjButton variant="secondary" size="sm" [disabled]="Busy || PublisherMissing" (click)="Download()">
                  <i class="fa-solid fa-download" aria-hidden="true"></i>{{ Downloading ? 'Building…' : 'Download Teams app' }}
                </button>
              }
              <button mjButton variant="secondary" size="sm" [disabled]="Busy" (click)="ToggleStatus()">{{ ToggleLabel }}</button>
            </div>
          </div>
        }

        <div class="bp-body">
          @if (Loading) {
            <mj-loading Text="Loading the app…" Size="medium" role="status"></mj-loading>
          }
          @if (LoadError; as error) {
            <mj-alert Variant="error" [Message]="error"></mj-alert>
          }
          @if (Setup && !Info.Enabled) {
            <mj-alert Variant="warning" [Message]="Texts.NotSetUp"></mj-alert>
          }
          @if (Live.Reason; as reason) {
            <mj-alert Variant="error" Title="The app is not running" [Message]="reason"></mj-alert>
          }
          @if (IsTeams && PublisherMissing && Bot) {
            <mj-alert Variant="warning" Message="The App listing is not complete, so the Teams app cannot be built yet.">
              <button mjButton variant="secondary" size="sm" actions (click)="PublisherDialogVisible = true">Complete the App listing</button>
            </mj-alert>
          }
          @if (ActionMessage; as message) {
            <mj-alert Variant="error" [Message]="message"></mj-alert>
          }
          @for (error of TopErrorList; track $index) {
            <mj-alert Variant="error" [Message]="error.Message"></mj-alert>
          }

          @if (Bot && Values && Initial) {
            <mj-messaging-bot-connection [Provider]="Provider" [Platform]="Platform" [BotID]="BotID" [Values]="Values" [Errors]="Errors"
              [EndpointURL]="EndpointURL" [OpenSecret]="OpenSecret" [Disabled]="Saving"
              (ValuesChange)="OnInput($event)"></mj-messaging-bot-connection>

            <section class="bp-card ep-section">
              <h3 class="bp-h2">{{ Texts.AppNoun }}</h3>
              <div class="bp-row ep-icon-row">
                @if (IconSrc) {
                  <img class="ep-icon" [src]="IconSrc" alt="App icon" />
                } @else {
                  <mj-messaging-bot-icon [View]="HeaderView" [Size]="40" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
                }
                <div class="bp-grow">
                  <div class="bp-label">Icon</div>
                  <div class="bp-muted bp-small">{{ IconText }}</div>
                </div>
                @if (!IsTeams) {
                  <button mjButton variant="secondary" size="sm" [disabled]="Busy" (click)="DownloadIcon()">Download icon</button>
                }
              </div>
              <mj-messaging-bot-app-fields [Platform]="Platform" [Values]="Values" [Initial]="Initial" [Errors]="Errors" [Disabled]="Saving"
                (ValuesChange)="OnInput($event)"></mj-messaging-bot-app-fields>
              <mj-alert Variant="warning" Size="sm" Role="" [Message]="Texts.EditNote"></mj-alert>
              @if (!IsTeams) {
                <div class="bp-row">
                  <button mjButton variant="secondary" size="sm" [disabled]="Busy || !SlackManifest" (click)="CopyManifest()">Copy manifest</button>
                  <button mjButton variant="secondary" size="sm" (click)="OpenInSlack()">
                    <i class="fa-brands fa-slack" aria-hidden="true"></i> Open in Slack
                  </button>
                  <span class="bp-small" role="status" [class.bp-fail]="!!SlackManifestError">{{ SlackManifestError ?? SlackStatus }}</span>
                </div>
              }
            </section>

            <section class="bp-card bp-switch-row">
              <div class="bp-grow">
                <h3 class="bp-h2" [id]="Id('files')">
                  Send export files
                  @if (FilesChanged) { <span class="bp-changed-mark">Changed</span> }
                </h3>
                <p class="bp-lede bp-small" [id]="Id('files') + '-text'">
                  Answers that have an artifact get Excel, CSV or JSON buttons, in 1:1 chats and channels. The file goes to the
                  1:1 chat of the person who selects a button. A change applies with no restart.
                </p>
              </div>
              <mj-switch [AriaLabelledBy]="Id('files')" [AriaDescribedBy]="Id('files') + '-text'" [Disabled]="Saving"
                [(ngModel)]="Values.SendArtifactFiles" (ngModelChange)="OnInput('AppSettings.SendArtifactFiles')"></mj-switch>
            </section>

            <section class="bp-card bp-card-danger ep-delete">
              <div class="ep-delete-text">
                <h3 class="bp-h2">{{ Texts.RemoveAction }}</h3>
                <p class="bp-lede bp-small">{{ Texts.RemoveText }}</p>
              </div>
              <button mjButton variant="danger" size="sm" [disabled]="Busy" (click)="Delete()">{{ Deleting ? 'Removing…' : Texts.RemoveAction + '…' }}</button>
            </section>
          }
        </div>

        <div class="bp-foot">
          <button mjButton variant="primary" [disabled]="!CanSave" (click)="Save()">{{ Saving ? 'Saving…' : 'Save changes' }}</button>
          <button mjButton variant="secondary" [disabled]="Saving" (click)="Close()">Cancel</button>
          <span class="bp-foot-text" [class.bp-unsaved]="!!UnsavedText" role="status">{{ UnsavedText ?? SavedText }}</span>
        </div>
      </div>
    </mj-slide-panel>

    @if (IsTeams) {
      <mj-teams-publisher-dialog [Provider]="Provider" [Visible]="PublisherDialogVisible"
        (Saved)="OnPublisherSaved()" (Closed)="PublisherDialogVisible = false"></mj-teams-publisher-dialog>
    }
    `,
    styles: [
        BOT_PANEL_STYLES,
        `
      .ep-meta { margin-top: var(--mj-space-1); }
      .ep-identity { flex-wrap: nowrap; }
      .ep-actions { margin-top: var(--mj-space-3-5); gap: var(--mj-space-2); }
      .ep-actions i { margin-right: var(--mj-space-2); }
      .ep-section { gap: var(--mj-space-2); }
      .ep-icon-row { flex-wrap: nowrap; }
      .ep-icon { width: 40px; height: 40px; border-radius: var(--mj-radius-md); flex-shrink: 0; object-fit: contain; }
      .ep-delete { flex-direction: row; flex-wrap: wrap; align-items: center; }
      .ep-delete-text { flex: 1 1 300px; min-width: 0; }
    `,
    ],
})
export class MessagingBotEditPanelComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /** The platform of the app. */
    @Input() Platform: MessagingBotsPlatform = 'Teams';
    /** Shows the panel. Each open loads the bot again. */
    @Input()
    set Visible(value: boolean) {
        const opening = value && !this._visible;
        this._visible = value;
        if (opening) {
            this.scheduleLoad();
        }
    }
    get Visible(): boolean {
        return this._visible;
    }
    /** The app to edit. */
    @Input()
    set BotID(value: string | null) {
        const changed = !UUIDsEqual(value ?? '', this._botID ?? '');
        this._botID = value;
        if (changed && this._visible) {
            this.scheduleLoad();
        }
    }
    get BotID(): string | null {
        return this._botID;
    }
    /** The setup of all platforms. When null, the panel loads it. */
    @Input()
    set SetupInfo(value: MessagingBotsGetSetupInfoOutput | null) {
        this._setupInfo = value;
        if (value) {
            this.Setup = value;
        }
    }
    get SetupInfo(): MessagingBotsGetSetupInfoOutput | null {
        return this._setupInfo;
    }
    /** Opens the panel with the client secret field open and focused, to fix the login. */
    @Input() OpenSecret = false;
    /** Image of the MJ icon, for the main bot. */
    @Input() MJIconSrc: string | null = null;
    /** Emits after the app is saved, turned off or on, downloaded or removed. */
    @Output() Changed = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();

    public Bot: MJMessagingBotEntityExtended | null = null;
    public Initial: MessagingBotFormValues | null = null;
    public Values: MessagingBotFormValues | null = null;
    public Errors: MessagingBotFieldError[] = [];
    public Setup: MessagingBotsGetSetupInfoOutput | null = null;

    /** The setup entry of the platform. */
    public get Info(): MessagingBotsPlatformInfo {
        return PlatformInfoFor(this.Setup, this.Platform);
    }

    public get Texts(): PlatformTexts {
        return PLATFORM_TEXTS[this.Platform];
    }

    public get IsTeams(): boolean {
        return this.Platform === 'Teams';
    }
    public Icon: MessagingBotsGetIconOutput | null = null;
    public IconFailed = false;
    public Loading = false;
    public LoadError: string | null = null;
    public Saving = false;
    public SavedText = '';
    public Downloading = false;
    public Toggling = false;
    public Deleting = false;
    public ActionMessage: string | null = null;
    /** The result of the last Slack button. */
    public SlackStatus = '';
    public PublisherDialogVisible = false;
    /** The slide panel asks this before it closes. It refuses while a save runs, the delete question is open or the publisher dialog is open. */
    public readonly CanClose = (): boolean => !this.Saving && !this.confirming && !this.PublisherDialogVisible;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly confirm = inject(MJConfirmService);
    private readonly idPrefix = `mj-bot-edit-${nextPanelID++}`;
    private _visible = false;
    private _botID: string | null = null;
    private _setupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    private initialized = false;
    private loadQueued = false;
    private loadCounter = 0;
    private confirming = false;
    private readonly manifests = new SlackManifestLoader(
        (input) => FetchSlackManifest(this.ProviderToUse, input),
        () => this.cdr.markForCheck(),
    );

    public ngOnInit(): void {
        this.initialized = true;
        if (this._visible) {
            this.scheduleLoad();
        }
    }

    public ngOnDestroy(): void {
        this.manifests.Dispose();
    }

    /** The Slack manifest of the current values, or null until the server makes it. */
    public get SlackManifest(): MessagingBotsGetSlackManifestOutput | null {
        return !this.IsTeams && this.Values ? this.manifests.Ready(this.Values) : null;
    }

    /** The error of the Slack manifest of the current values. */
    public get SlackManifestError(): string | null {
        return !this.IsTeams && this.Values ? this.manifests.ErrorFor(this.Values) : null;
    }

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    /** True while an action on the bot runs. */
    public get Busy(): boolean {
        return this.Saving || this.Downloading || this.Toggling || this.Deleting || this.Loading;
    }

    public get ChangedCount(): number {
        return this.Initial && this.Values ? ChangedFieldCount(this.Initial, this.Values) : 0;
    }

    public get CanSave(): boolean {
        return !!this.Bot && !this.Busy && this.ChangedCount > 0;
    }

    public get UnsavedText(): string | null {
        return UnsavedChangesText(this.ChangedCount);
    }

    public get TopErrorList(): MessagingBotFieldError[] {
        return TopErrors(this.Errors);
    }

    public get PublisherMissing(): boolean {
        return (this.Setup?.MissingPublisherFields.length ?? 0) > 0;
    }

    public get Live(): { State: BotRowState; Reason: string | null } {
        return this.Bot ? LiveState(this.Bot, this.Info.States) : { State: 'Active', Reason: null };
    }

    public get StateLabel(): string {
        return STATE_LABELS[this.Live.State];
    }

    public get ToggleLabel(): string {
        return this.Bot?.Status === 'Disabled' ? 'Turn on' : 'Turn off';
    }

    public get AgentName(): string {
        const agentID = this.Bot?.AgentID;
        if (!agentID) {
            return MAIN_BOT_AGENT_LABEL;
        }
        return this.agentEngine.Agents.find((agent) => UUIDsEqual(agent.ID, agentID))?.Name ?? agentID;
    }

    public get HeaderView(): AgentIconView {
        const agentID = this.Bot?.AgentID;
        const agent = agentID ? this.agentEngine.Agents.find((item) => UUIDsEqual(item.ID, agentID)) : undefined;
        return AgentIconViewFor(agent ?? null, this.Setup?.PublisherDetails?.AccentColor);
    }

    public get EndpointURL(): string | null {
        if (!this.Bot || (!this.IsTeams && this.Bot.AppSettingsObject?.SocketMode === true)) {
            return null;
        }
        return EndpointFor(this.Info.EndpointBaseURL, this.Bot.Path, this.Platform);
    }

    public get IconSrc(): string | null {
        return this.Icon ? `data:image/png;base64,${this.Icon.PngBase64}` : null;
    }

    public get IconText(): string {
        if (this.IconFailed) {
            return 'The app icon could not be loaded.';
        }
        return AppIconText(this.Platform, this.Icon?.Source ?? null, !this.Bot?.AgentID);
    }

    public get FilesChanged(): boolean {
        return !!this.Initial && !!this.Values && this.Initial.SendArtifactFiles !== this.Values.SendArtifactFiles;
    }

    /** Clears the error of the edited field. A Slack app gets the manifest of the new values. */
    public OnInput(field: string): void {
        this.Errors = this.Errors.filter((error) => error.Field !== field);
        this.SavedText = '';
        this.SlackStatus = '';
        if (!this.IsTeams && this.Values) {
            this.manifests.RequestSoon(this.Values);
        }
        this.cdr.markForCheck();
    }

    /** Checks the form, saves it, then loads the bot again. */
    public async Save(): Promise<void> {
        const values = this.Values;
        if (!values || !this.CanSave) {
            return;
        }
        this.ActionMessage = null;
        this.Errors = CheckBotForm(values, this.botEngine.Bots, this.Platform);
        if (this.Errors.length > 0) {
            this.cdr.markForCheck();
            return;
        }
        this.Saving = true;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingBotsSaveOperation().Execute(ToSaveInput(values, this.Platform), { provider: this.ProviderToUse });
            if (!result.Success || !result.Output) {
                this.ActionMessage = result.ErrorMessage ?? 'The save failed.';
            } else if (!result.Output.Success) {
                this.Errors = result.Output.Errors;
                this.ActionMessage = this.Errors.length === 0 ? 'The save failed.' : null;
            } else {
                await this.afterSave();
            }
        } catch (error) {
            LogError('The app could not be saved.', null, error);
            this.ActionMessage = 'The save failed.';
        } finally {
            this.Saving = false;
            this.cdr.markForCheck();
        }
    }

    public async Download(): Promise<void> {
        const botID = this.BotID;
        if (!botID || this.Busy) {
            return;
        }
        await this.runAction('Downloading', async () => {
            const message = await DownloadBotPackage(this.ProviderToUse, botID);
            if (message) {
                return message;
            }
            await this.reloadBot();
            this.Changed.emit();
            return null;
        });
    }

    /** Downloads the 512 px icon of the app's agent. */
    public async DownloadIcon(): Promise<void> {
        const bot = this.Bot;
        if (!bot || this.Busy) {
            return;
        }
        await this.runAction('Downloading', () => DownloadAgentIcon(this.ProviderToUse, bot.AgentID, bot.Name));
    }

    /** Copies the Slack manifest of the current values. The write starts in the click handler, so the browser allows it. */
    public CopyManifest(): void {
        const manifest = this.SlackManifest;
        if (!manifest || this.Busy) {
            return;
        }
        navigator.clipboard.writeText(manifest.ManifestJSON).then(
            () => this.showSlackStatus('Copied the manifest.'),
            (error: unknown) => {
                LogError('The manifest could not be copied.', null, error);
                this.showSlackStatus('The manifest could not be copied.');
            },
        );
    }

    /** Opens the page of the app in Slack in a new tab. */
    public OpenInSlack(): void {
        if (this.Bot) {
            window.open(SlackAppPageURL(this.Bot.AppID), '_blank', 'noopener');
        }
    }

    /** Turns the app off or on, then loads the app states again. */
    public async ToggleStatus(): Promise<void> {
        const bot = this.Bot;
        if (!bot || this.Busy) {
            return;
        }
        const status = bot.Status === 'Disabled' ? 'Active' : 'Disabled';
        await this.runAction('Toggling', async () => {
            const message = await SetBotStatus(this.ProviderToUse, bot.ID, status);
            if (message) {
                return message;
            }
            await this.reloadBot();
            await this.refreshSetupInfo();
            this.Changed.emit();
            return null;
        });
    }

    /** Asks, then removes the app and closes the panel. */
    public async Delete(): Promise<void> {
        const bot = this.Bot;
        if (!bot || this.Busy) {
            return;
        }
        if (!(await this.askDelete(bot.Name))) {
            return;
        }
        let deleted = false;
        await this.runAction('Deleting', async () => {
            const result = await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
            const message = DeleteResultMessage(result);
            deleted = message === null;
            return message;
        });
        if (deleted) {
            this.Changed.emit();
            this.Close();
        }
    }

    /** Loads the setup again after the App listing is saved. */
    public async OnPublisherSaved(): Promise<void> {
        await this.refreshSetupInfo();
        this.cdr.markForCheck();
    }

    public Close(): void {
        if (this.Values) {
            this.Values = { ...this.Values, ClientSecret: '', SigningSecret: '', BotToken: '', AppToken: '' };
        }
        this._visible = false;
        this.Closed.emit();
        this.cdr.markForCheck();
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** The agent cache of this component's provider. */
    private get agentEngine(): AIEngineBase {
        return AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    }

    /** Loads once after the current input changes, so all inputs are set first. */
    private scheduleLoad(): void {
        if (!this.initialized || this.loadQueued) {
            return;
        }
        this.loadQueued = true;
        queueMicrotask(() => {
            this.loadQueued = false;
            void this.load();
        });
    }

    private resetState(): void {
        this.Bot = null;
        this.Initial = null;
        this.Values = null;
        this.Errors = [];
        this.Icon = null;
        this.IconFailed = false;
        this.SavedText = '';
        this.SlackStatus = '';
        this.ActionMessage = null;
        this.LoadError = null;
    }

    /** Loads the bot, the agents and the setup. A newer load wins. */
    private async load(): Promise<void> {
        const load = ++this.loadCounter;
        this.resetState();
        this.Loading = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            await this.botEngine.Config(false, undefined, provider);
            await this.agentEngine.Config(false, undefined, provider);
            const setup = this._setupInfo ?? (await this.fetchSetupInfo());
            if (load !== this.loadCounter) {
                return;
            }
            this.Setup = setup;
            this.applyBot(this.findBot());
            if (!this.Bot) {
                this.LoadError = 'The app was not found. Another user may have deleted it.';
            }
        } catch (error) {
            LogError('The app could not be loaded.', null, error);
            if (load === this.loadCounter) {
                this.LoadError = error instanceof Error ? error.message : 'The app could not be loaded.';
            }
        } finally {
            if (load === this.loadCounter) {
                this.Loading = false;
                this.afterLoad(load);
            }
            this.cdr.markForCheck();
        }
    }

    /** Loads the package icon of the bot. */
    private afterLoad(load: number): void {
        if (this.Bot) {
            void this.loadIcon(load, this.Bot.AgentID);
        }
    }

    private findBot(): MJMessagingBotEntityExtended | null {
        const botID = this.BotID;
        return botID ? (this.botEngine.Bots.find((bot) => UUIDsEqual(bot.ID, botID)) ?? null) : null;
    }

    /** Shows the bot and makes the form values from it. */
    private applyBot(bot: MJMessagingBotEntityExtended | null): void {
        this.Bot = bot;
        this.Initial = bot ? EditBotForm(bot) : null;
        this.Values = this.Initial ? structuredClone(this.Initial) : null;
        if (!this.IsTeams && this.Values) {
            this.manifests.Request(this.Values);
        }
    }

    private async fetchSetupInfo(): Promise<MessagingBotsGetSetupInfoOutput> {
        const result = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
        if (!result.Success || !result.Output) {
            throw new Error(result.ErrorMessage ?? 'Could not read the setup.');
        }
        return result.Output;
    }

    /** Loads the setup again, for new bot states. A failure keeps the old setup. */
    private async refreshSetupInfo(): Promise<void> {
        try {
            this.Setup = await this.fetchSetupInfo();
        } catch (error) {
            LogError('The setup could not be loaded again.', null, error);
        }
    }

    /** Loads the bots again and shows the new copy of this bot. The form values stay. */
    private async reloadBot(): Promise<void> {
        if (!(await this.reloadBots())) {
            return;
        }
        const bot = this.findBot();
        if (bot) {
            this.Bot = bot;
        }
    }

    /**
     * Loads the bots again. A failure is logged and does not fail the action that came before it.
     * @returns true when the bots loaded.
     */
    private async reloadBots(): Promise<boolean> {
        try {
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
            return true;
        } catch (error) {
            LogError('The apps could not be loaded again.', null, error);
            return false;
        }
    }

    /** Asks the user to confirm the delete. A failed question counts as no. */
    private async askDelete(name: string): Promise<boolean> {
        this.confirming = true;
        try {
            return await this.confirm.ConfirmDelete({
                title: `${this.Texts.RemoveAction}: ${name}?`,
                message: this.Texts.RemoveText,
                detail: 'You cannot undo this.',
            });
        } catch (error) {
            LogError('The delete question could not be shown.', null, error);
            return false;
        } finally {
            this.confirming = false;
        }
    }

    private async loadIcon(load: number, agentID: string | null): Promise<void> {
        try {
            const result = await new MessagingBotsGetIconOperation().Execute({ AgentID: agentID }, { provider: this.ProviderToUse });
            if (load !== this.loadCounter) {
                return;
            }
            this.Icon = result.Success && result.Output ? result.Output : null;
            this.IconFailed = !this.Icon;
        } catch (error) {
            LogError('The app icon could not be loaded.', null, error);
            if (load === this.loadCounter) {
                this.IconFailed = true;
            }
        }
        this.cdr.markForCheck();
    }

    /** After a save: emits `Changed`, loads the bot again and makes the saved values the start values. */
    private async afterSave(): Promise<void> {
        this.Changed.emit();
        this.Errors = [];
        if (await this.reloadBots()) {
            const bot = this.findBot();
            this.applyBot(bot);
            if (!bot) {
                this.LoadError = 'This app no longer exists.';
                return;
            }
        } else {
            this.keepSavedValues();
        }
        await this.refreshSetupInfo();
        this.SavedText = 'Saved.';
    }

    /** Makes the current values the start values, with the typed tenant and secret cleared. */
    private keepSavedValues(): void {
        if (!this.Values) {
            return;
        }
        this.Values = { ...structuredClone(this.Values), TenantID: '', ClientSecret: '', SigningSecret: '', BotToken: '', AppToken: '' };
        this.Initial = structuredClone(this.Values);
    }

    private showSlackStatus(text: string): void {
        this.SlackStatus = text;
        this.cdr.markForCheck();
    }

    /** Runs one bot action with its busy flag on. The action returns an error message or null. */
    private async runAction(flag: 'Downloading' | 'Toggling' | 'Deleting', action: () => Promise<string | null>): Promise<void> {
        this[flag] = true;
        this.ActionMessage = null;
        this.cdr.markForCheck();
        try {
            this.ActionMessage = await action();
        } catch (error) {
            LogError('The app action failed.', null, error);
            this.ActionMessage = 'The action failed.';
        } finally {
            this[flag] = false;
            this.cdr.markForCheck();
        }
    }

}
