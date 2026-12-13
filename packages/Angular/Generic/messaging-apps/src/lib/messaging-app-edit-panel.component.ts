import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    DEFAULT_TEAMS_APP_VERSION,
    MessagingAppEngine,
    MessagingAppsGetStatusOperation,
    MessagingAppsSaveOperation,
    TEAMS_PROVIDER_NAME,
    type MJMessagingAppEntityExtended,
    type MessagingAppFieldError,
    type MessagingAppsBuildManifestOutput,
    type MessagingAppsGetStatusOutput,
    type MessagingAppsPlatform,
    type MessagingAppsProviderInfo,
} from '@memberjunction/core-entities';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
    MJAlertComponent,
    MJButtonDirective,
    MJConfirmService,
    MJSwitchComponent,
    MjSlidePanelComponent,
} from '@memberjunction/ng-ui-components';
import { AgentIconViewFor, AppIconText, IconSourceFor, type AgentIconView } from './agent-icon-view';
import { DeleteMessagingApp, DownloadTeamsAppPackage, FetchSlackManifest, SetAppStatus } from './app-actions';
import { TopErrors, UnsavedChangesText } from './app-panel-view';
import { APP_PANEL_STYLES } from './app-panel.styles';
import { ALL_AGENTS_LABEL, EndpointFor, LiveState, ProviderInfoFor, SlackAppPageURL, type AppRowState } from './app-row-view';
import { MessagingAppConnectionComponent } from './messaging-app-connection.component';
import { MessagingAppFieldsComponent } from './messaging-app-fields.component';
import {
    ChangedFieldCount,
    CheckAppForm,
    EditAppForm,
    ToSaveInput,
    type MessagingAppFormValues,
} from './messaging-app-form';
import { MessagingAppIconComponent } from './messaging-app-icon.component';
import { NormalizePlatform, PLATFORM_TEXTS, STATE_LABELS, type PlatformTexts } from './platform-texts';
import { SlackManifestLoader } from './slack-manifest-loader';
import { TeamsPublisherDialogComponent } from './teams-publisher-dialog.component';

let nextPanelID = 0;

/**
 * A slide-in panel that edits one app: its connection, its app texts and the export files switch.
 * For Teams it also has the scopes and downloads the Teams app. It turns the app off or on, and removes it.
 * With `OpenSecret` it opens with the secret field open and focused.
 */
@Component({
    selector: 'mj-messaging-app-edit-panel',
    standalone: true,
    imports: [
        FormsModule,
        SharedGenericModule,
        MjSlidePanelComponent,
        MJButtonDirective,
        MJAlertComponent,
        MJSwitchComponent,
        MessagingAppIconComponent,
        MessagingAppFieldsComponent,
        MessagingAppConnectionComponent,
        TeamsPublisherDialogComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-slide-panel Mode="slide" [Visible]="Visible" [WidthPx]="600" [Title]="App?.Name ?? 'Edit app'"
      [CanClose]="CanClose" (Closed)="Close()">
      <div class="mp">
        @if (App) {
          <div class="mp-head">
            <div class="mp-row ep-identity">
              <mj-messaging-app-icon [View]="HeaderView" [Size]="44" [MJIconSrc]="MJIconSrc"></mj-messaging-app-icon>
              <div class="mp-grow">
                <span class="mp-chip" [class]="'mp-chip-' + Live.State">{{ StateLabel }}</span>
                <div class="mp-muted mp-small ep-meta">Agent: {{ AgentName }}@if (IsTeams) { · app version {{ AppVersion }}}</div>
              </div>
            </div>
            <div class="mp-row ep-actions">
              @if (IsTeams) {
                <button mjButton variant="secondary" size="sm" [disabled]="Busy || PublisherMissing" (click)="Download()">
                  <i class="fa-solid fa-download" aria-hidden="true"></i>{{ Downloading ? 'Building…' : 'Download Teams app' }}
                </button>
              }
              <button mjButton variant="secondary" size="sm" [disabled]="Busy" (click)="ToggleStatus()">{{ ToggleLabel }}</button>
            </div>
          </div>
        }

        <div class="mp-body">
          @if (Loading) {
            <mj-loading Text="Loading the app…" Size="medium" role="status"></mj-loading>
          }
          @if (LoadError; as error) {
            <mj-alert Variant="error" [Message]="error"></mj-alert>
          }
          @if (Status && !Info.Enabled) {
            <mj-alert Variant="warning" [Message]="Texts.NotSetUp"></mj-alert>
          }
          @if (Live.Reason; as reason) {
            <mj-alert Variant="error" Title="The app is not running" [Message]="reason"></mj-alert>
          }
          @if (IsTeams && PublisherMissing && App) {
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

          @if (App && Values && Initial) {
            <mj-messaging-app-connection [Provider]="Provider" [Platform]="Platform" [AppID]="AppID" [Values]="Values" [Errors]="Errors"
              [EndpointURL]="EndpointURL" [OpenSecret]="OpenSecret" [Disabled]="Saving"
              (ValuesChange)="OnInput($event)"></mj-messaging-app-connection>

            <section class="mp-card ep-section">
              <h3 class="mp-h2">{{ Texts.AppNoun }}</h3>
              <div class="mp-row ep-icon-row">
                <mj-messaging-app-icon [View]="HeaderView" [Size]="40" [MJIconSrc]="MJIconSrc"></mj-messaging-app-icon>
                <div class="mp-grow">
                  <div class="mp-label">Icon</div>
                  <div class="mp-muted mp-small">{{ IconText }}</div>
                </div>
              </div>
              <mj-messaging-app-fields [Platform]="Platform" [Values]="Values" [Initial]="Initial" [Errors]="Errors" [Disabled]="Saving"
                (ValuesChange)="OnInput($event)"></mj-messaging-app-fields>
              <mj-alert Variant="warning" Size="sm" Role="" [Message]="Texts.EditNote"></mj-alert>
              @if (!IsTeams) {
                <div class="mp-row">
                  <button mjButton variant="secondary" size="sm" [disabled]="Busy || !SlackManifest" (click)="CopyManifest()">Copy manifest</button>
                  <button mjButton variant="secondary" size="sm" (click)="OpenInSlack()">
                    <i class="fa-brands fa-slack" aria-hidden="true"></i> Open in Slack
                  </button>
                  <span class="mp-small" role="status" [class.mp-fail]="!!SlackManifestError">{{ SlackManifestError ?? SlackStatus }}</span>
                </div>
              }
            </section>

            <section class="mp-card mp-switch-row">
              <div class="mp-grow">
                <h3 class="mp-h2" [id]="Id('files')">
                  Send export files
                  @if (FilesChanged) { <span class="mp-changed-mark">Changed</span> }
                </h3>
                <p class="mp-lede mp-small" [id]="Id('files') + '-text'">
                  Answers that have an artifact get Excel, CSV or JSON buttons, in 1:1 chats and channels. The file goes to the
                  1:1 chat of the person who selects a button. A change applies with no restart.
                </p>
              </div>
              <mj-switch [AriaLabelledBy]="Id('files')" [AriaDescribedBy]="Id('files') + '-text'" [Disabled]="Saving"
                [(ngModel)]="Values.SendArtifactFiles" (ngModelChange)="OnInput('Configuration.SendArtifactFiles')"></mj-switch>
            </section>

            <section class="mp-card mp-card-danger ep-delete">
              <div class="ep-delete-text">
                <h3 class="mp-h2">{{ Texts.RemoveAction }}</h3>
                <p class="mp-lede mp-small">{{ Texts.RemoveText }}</p>
              </div>
              <button mjButton variant="danger" size="sm" [disabled]="Busy" (click)="Delete()">{{ Deleting ? 'Removing…' : Texts.RemoveAction + '…' }}</button>
            </section>
          }
        </div>

        <div class="mp-foot">
          <button mjButton variant="primary" [disabled]="!CanSave" (click)="Save()">{{ Saving ? 'Saving…' : 'Save changes' }}</button>
          <button mjButton variant="secondary" [disabled]="Saving" (click)="Close()">Cancel</button>
          <span class="mp-foot-text" [class.mp-unsaved]="!!UnsavedText" role="status">{{ UnsavedText ?? SavedText }}</span>
        </div>
      </div>
    </mj-slide-panel>

    @if (IsTeams) {
      <mj-teams-publisher-dialog [Provider]="Provider" [Visible]="PublisherDialogVisible"
        (Saved)="OnPublisherSaved()" (Closed)="PublisherDialogVisible = false"></mj-teams-publisher-dialog>
    }
    `,
    styles: [
        APP_PANEL_STYLES,
        `
      .ep-meta { margin-top: var(--mj-space-1); }
      .ep-identity { flex-wrap: nowrap; }
      .ep-actions { margin-top: var(--mj-space-3-5); gap: var(--mj-space-2); }
      .ep-actions i { margin-right: var(--mj-space-2); }
      .ep-section { gap: var(--mj-space-2); }
      .ep-icon-row { flex-wrap: nowrap; }
      .ep-delete { flex-direction: row; flex-wrap: wrap; align-items: center; }
      .ep-delete-text { flex: 1 1 300px; min-width: 0; }
    `,
    ],
})
export class MessagingAppEditPanelComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private _platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME;

    /** The platform of the app. */
    @Input()
    set Platform(value: MessagingAppsPlatform) {
        this._platform = NormalizePlatform(value);
    }
    get Platform(): MessagingAppsPlatform {
        return this._platform;
    }

    /** Shows the panel. Each open loads the app again. */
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
    set AppID(value: string | null) {
        const changed = !UUIDsEqual(value ?? '', this._appID ?? '');
        this._appID = value;
        if (changed && this._visible) {
            this.scheduleLoad();
        }
    }
    get AppID(): string | null {
        return this._appID;
    }
    /** The status of all messaging providers. When null, the panel loads it. */
    @Input()
    set StatusInfo(value: MessagingAppsGetStatusOutput | null) {
        this._statusInfo = value;
        if (value) {
            this.Status = value;
        }
    }
    get StatusInfo(): MessagingAppsGetStatusOutput | null {
        return this._statusInfo;
    }
    /** Opens the panel with the secret field open and focused, to fix the login. */
    @Input() OpenSecret = false;
    /** Optional image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    /** Emits after the app is saved, turned off or on, downloaded or removed. */
    @Output() Changed = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();

    public App: MJMessagingAppEntityExtended | null = null;
    public Initial: MessagingAppFormValues | null = null;
    public Values: MessagingAppFormValues | null = null;
    public Errors: MessagingAppFieldError[] = [];
    public Status: MessagingAppsGetStatusOutput | null = null;

    /** The status entry of the platform. */
    public get Info(): MessagingAppsProviderInfo {
        return ProviderInfoFor(this.Status, this.Platform);
    }

    public get Texts(): PlatformTexts {
        return PLATFORM_TEXTS[this.Platform];
    }

    public get IsTeams(): boolean {
        return this.Platform === TEAMS_PROVIDER_NAME;
    }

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
    private readonly idPrefix = `mj-app-edit-${nextPanelID++}`;
    private _visible = false;
    private _appID: string | null = null;
    private _statusInfo: MessagingAppsGetStatusOutput | null = null;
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
    public get SlackManifest(): MessagingAppsBuildManifestOutput | null {
        return !this.IsTeams && this.Values ? this.manifests.Ready(this.Values) : null;
    }

    /** The error of the Slack manifest of the current values. */
    public get SlackManifestError(): string | null {
        return !this.IsTeams && this.Values ? this.manifests.ErrorFor(this.Values) : null;
    }

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    /** True while an action on the app runs. */
    public get Busy(): boolean {
        return this.Saving || this.Downloading || this.Toggling || this.Deleting || this.Loading;
    }

    public get ChangedCount(): number {
        return this.Initial && this.Values ? ChangedFieldCount(this.Initial, this.Values) : 0;
    }

    public get CanSave(): boolean {
        return !!this.App && !this.Busy && this.ChangedCount > 0;
    }

    public get UnsavedText(): string | null {
        return UnsavedChangesText(this.ChangedCount);
    }

    public get TopErrorList(): MessagingAppFieldError[] {
        return TopErrors(this.Errors);
    }

    public get PublisherMissing(): boolean {
        return (this.Status?.MissingPublisherFields.length ?? 0) > 0;
    }

    public get AppVersion(): string {
        return this.App?.ConfigurationObject?.AppVersion?.trim() || DEFAULT_TEAMS_APP_VERSION;
    }

    public get Live(): { State: AppRowState; Reason: string | null } {
        return this.App ? LiveState(this.App, this.Info.States) : { State: 'Active', Reason: null };
    }

    public get StateLabel(): string {
        return STATE_LABELS[this.Live.State];
    }

    public get ToggleLabel(): string {
        return this.App?.Status === 'Disabled' ? 'Turn on' : 'Turn off';
    }

    private get assignedAgentIDs(): string[] {
        if (!this.App || this.App.RoutingMode !== 'Assigned Agents') {
            return [];
        }
        return this.appEngine.AgentsForApp(this.App.ID).map((row) => row.AgentID);
    }

    public get AgentName(): string {
        const agentIDs = this.assignedAgentIDs;
        if (!this.App || this.App.RoutingMode === 'All Agents' || agentIDs.length === 0) {
            return ALL_AGENTS_LABEL;
        }
        const agentsByID = IndexByUUID(this.agentEngine.Agents);
        return agentIDs
            .map((id) => agentsByID.Get(id)?.Name ?? id)
            .join(', ');
    }

    public get HeaderView(): AgentIconView {
        const primaryAgentID = this.assignedAgentIDs[0] ?? null;
        const agent = primaryAgentID ? this.agentEngine.Agents.find((item) => UUIDsEqual(item.ID, primaryAgentID)) : undefined;
        return AgentIconViewFor(agent ?? null, this.Status?.PublisherDetails?.AccentColor);
    }

    public get EndpointURL(): string | null {
        if (!this.App || (!this.IsTeams && this.App.ConfigurationObject?.SocketMode === true)) {
            return null;
        }
        return EndpointFor(this.Info.EndpointBaseURL, this.App.WebhookPath, this.Platform);
    }

    public get IconText(): string {
        return AppIconText(this.Platform, IconSourceFor(this.HeaderView), this.App?.RoutingMode === 'All Agents');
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

    /** Checks the form, saves it, then loads the app again. */
    public async Save(): Promise<void> {
        const values = this.Values;
        if (!values || !this.CanSave) {
            return;
        }
        this.ActionMessage = null;
        this.Errors = CheckAppForm(values, this.appEngine.Apps, this.providerID, this.Platform);
        if (this.Errors.length > 0) {
            this.cdr.markForCheck();
            return;
        }
        this.Saving = true;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingAppsSaveOperation().Execute(ToSaveInput(values, this.Platform), { provider: this.ProviderToUse });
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
        const appID = this.AppID;
        if (!appID || this.Busy) {
            return;
        }
        await this.runAction('Downloading', async () => {
            const message = await DownloadTeamsAppPackage(this.ProviderToUse, appID);
            if (message) {
                return message;
            }
            await this.reloadApp();
            this.Changed.emit();
            return null;
        });
    }

    /** Copies the Slack manifest of the current values. The write starts in the click handler, so the browser allows it. */
    public CopyManifest(): void {
        const manifest = this.SlackManifest;
        if (!manifest?.ManifestJSON || this.Busy) {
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
        if (this.App) {
            window.open(SlackAppPageURL(this.App.ExternalAppID), '_blank', 'noopener');
        }
    }

    /** Turns the app off or on, then loads the app states again. */
    public async ToggleStatus(): Promise<void> {
        const app = this.App;
        if (!app || this.Busy) {
            return;
        }
        const status = app.Status === 'Disabled' ? 'Active' : 'Disabled';
        await this.runAction('Toggling', async () => {
            const message = await SetAppStatus(this.ProviderToUse, app.ID, status);
            if (message) {
                return message;
            }
            await this.reloadApp();
            await this.refreshStatus();
            this.Changed.emit();
            return null;
        });
    }

    /** Asks, then removes the app via standard entity delete and closes the panel. */
    public async Delete(): Promise<void> {
        const app = this.App;
        if (!app || this.Busy) {
            return;
        }
        if (!(await this.askDelete(app.Name))) {
            return;
        }
        let deleted = false;
        await this.runAction('Deleting', async () => {
            const message = await DeleteMessagingApp(this.ProviderToUse, app.ID);
            deleted = message === null;
            return message;
        });
        if (deleted) {
            await this.reloadApps();
            this.Changed.emit();
            this.Close();
        }
    }

    /** Loads the status again after the App listing is saved. */
    public async OnPublisherSaved(): Promise<void> {
        await this.refreshStatus();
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

    /** The messaging app cache of this component's provider. */
    private get appEngine(): MessagingAppEngine {
        return MessagingAppEngine.GetProviderInstance(this.ProviderToUse, MessagingAppEngine) as MessagingAppEngine;
    }

    /** The agent cache of this component's provider. */
    private get agentEngine(): AIEngineBase {
        return AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    }

    private get providerID(): string {
        return this.App?.CommunicationProviderID || this.Info.ProviderID || this.appEngine.ResolveProviderID(this.Platform) || '';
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
        this.App = null;
        this.Initial = null;
        this.Values = null;
        this.Errors = [];
        this.SavedText = '';
        this.SlackStatus = '';
        this.ActionMessage = null;
        this.LoadError = null;
    }

    /** Loads the app, the agents and the status. A newer load wins. */
    private async load(): Promise<void> {
        const load = ++this.loadCounter;
        this.resetState();
        this.Loading = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            await this.appEngine.Config(false, undefined, provider);
            await this.agentEngine.Config(false, undefined, provider);
            const status = this._statusInfo ?? (await this.fetchStatus());
            if (load !== this.loadCounter) {
                return;
            }
            this.Status = status;
            this.applyApp(this.findApp());
            if (!this.App) {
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
            }
            this.cdr.markForCheck();
        }
    }

    private findApp(): MJMessagingAppEntityExtended | null {
        const appID = this.AppID;
        return appID ? (this.appEngine.Apps.find((app) => UUIDsEqual(app.ID, appID)) ?? null) : null;
    }

    /** Shows the app and makes the form values from it. */
    private applyApp(app: MJMessagingAppEntityExtended | null): void {
        this.App = app;
        if (app) {
            const agentIDs = app.RoutingMode === 'Assigned Agents' ? this.appEngine.AgentsForApp(app.ID).map((row) => row.AgentID) : [];
            this.Initial = EditAppForm({
                ID: app.ID,
                RoutingMode: app.RoutingMode,
                AgentIDs: agentIDs,
                Name: app.Name,
                ExternalAppID: app.ExternalAppID,
                ConfigurationObject: app.ConfigurationObject,
            });
            this.Values = structuredClone(this.Initial);
            if (!this.IsTeams) {
                this.manifests.Request(this.Values);
            }
        } else {
            this.Initial = null;
            this.Values = null;
        }
    }

    private async fetchStatus(): Promise<MessagingAppsGetStatusOutput> {
        const result = await new MessagingAppsGetStatusOperation().Execute({}, { provider: this.ProviderToUse });
        if (!result.Success || !result.Output) {
            throw new Error(result.ErrorMessage ?? 'Could not read the setup.');
        }
        return result.Output;
    }

    /** Loads the status again, for new app states. A failure keeps the old status. */
    private async refreshStatus(): Promise<void> {
        try {
            this.Status = await this.fetchStatus();
        } catch (error) {
            LogError('The setup could not be loaded again.', null, error);
        }
    }

    /** Loads the apps again and shows the new copy of this app. The form values stay. */
    private async reloadApp(): Promise<void> {
        if (!(await this.reloadApps())) {
            return;
        }
        const app = this.findApp();
        if (app) {
            this.App = app;
        }
    }

    /**
     * Loads the apps again. A failure is logged and does not fail the action that came before it.
     * @returns true when the apps loaded.
     */
    private async reloadApps(): Promise<boolean> {
        try {
            await this.appEngine.Config(true, undefined, this.ProviderToUse);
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

    /** After a save: emits `Changed`, loads the app again and makes the saved values the start values. */
    private async afterSave(): Promise<void> {
        this.Changed.emit();
        this.Errors = [];
        if (await this.reloadApps()) {
            const app = this.findApp();
            this.applyApp(app);
            if (!app) {
                this.LoadError = 'This app no longer exists.';
                return;
            }
        } else {
            this.keepSavedValues();
        }
        await this.refreshStatus();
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

    /** Runs one app action with its busy flag on. The action returns an error message or null. */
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
