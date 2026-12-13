import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MessagingAppEngine,
    MessagingAppsGetStatusOperation,
    MessagingAppsSaveOperation,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppFieldError,
    type MessagingAppsGetStatusOutput,
    type MessagingAppsPlatform,
    type MessagingAppsProviderInfo,
    type MessagingAppsSaveOutput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJAlertComponent, MJButtonDirective, MJSwitchComponent, MjSlidePanelComponent } from '@memberjunction/ng-ui-components';
import { AgentIconViewFor, type AgentIconView } from './agent-icon-view';
import { FetchSlackManifest } from './app-actions';
import { FirstSentence, StepState, TopErrors, type StepStateName } from './app-panel-view';
import { APP_PANEL_STYLES } from './app-panel.styles';
import { LiveState, ProviderInfoFor, type AppRowState } from './app-row-view';
import { MessagingAppAgentPickerComponent, type AgentChoice } from './messaging-app-agent-picker.component';
import { MessagingAppConnectStepComponent } from './messaging-app-connect-step.component';
import { MessagingAppFieldsComponent } from './messaging-app-fields.component';
import {
    CheckAppForm,
    EndpointPreview,
    FreeAppName,
    NewAppForm,
    SlackManifestInput,
    ToSaveInput,
    type MessagingAppFormValues,
} from './messaging-app-form';
import { MessagingAppIconComponent } from './messaging-app-icon.component';
import { MessagingAppInstallStepComponent } from './messaging-app-install-step.component';
import { MessagingAppSlackAppStepComponent } from './messaging-app-slack-app-step.component';
import { ALL_AGENTS_CHOICE_NAME, NormalizePlatform, PLATFORM_TEXTS, type PlatformTexts } from './platform-texts';
import { CanContinue, FirstPublishStep, StepForField, type PublishChoice, type PublishStep } from './publish-steps';
import { TeamsPublisherDialogComponent } from './teams-publisher-dialog.component';

const STEPS: readonly PublishStep[] = [1, 2, 3, 4];

/** What a step of the add panel shows. */
type StepViewName = 'Agent' | 'Connect' | 'TeamsApp' | 'SlackApp' | 'Install';

/** The view of each step on each platform. */
const STEP_VIEWS: Record<MessagingAppsPlatform, readonly StepViewName[]> = {
    [TEAMS_PROVIDER_NAME]: ['Agent', 'Connect', 'TeamsApp', 'Install'],
    [SLACK_PROVIDER_NAME]: ['Agent', 'SlackApp', 'Connect', 'Install'],
};

let nextPanelID = 0;

/**
 * The add panel: a slide-in panel with 4 steps that adds an agent, or the All agents app, to a platform.
 * Teams: choose the agent, connect the Azure Bot, set the Teams app, then install the app.
 * Slack: choose the agent, make the Slack app from its manifest, connect it, then done.
 * With `AgentID` it starts at step 2.
 */
@Component({
    selector: 'mj-messaging-app-publish-panel',
    standalone: true,
    imports: [
        FormsModule,
        SharedGenericModule,
        MjSlidePanelComponent,
        MJButtonDirective,
        MJAlertComponent,
        MJSwitchComponent,
        MessagingAppIconComponent,
        MessagingAppAgentPickerComponent,
        MessagingAppFieldsComponent,
        MessagingAppConnectStepComponent,
        MessagingAppInstallStepComponent,
        MessagingAppSlackAppStepComponent,
        TeamsPublisherDialogComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-slide-panel Mode="slide" [Visible]="Visible" [WidthPx]="600" [Title]="Texts.AddAgent"
      [CanClose]="CanClose" (Closed)="Close()">
      <div class="mp">
        <div class="mp-head">
          <ol class="pp-steps" aria-label="Steps">
            @for (item of StepLabels; track item.Step) {
              <li class="pp-step" [class.pp-done]="StateOf(item.Step) === 'Done'" [class.pp-current]="StateOf(item.Step) === 'Current'"
                [attr.aria-current]="StateOf(item.Step) === 'Current' ? 'step' : null">
                <span class="pp-bar" aria-hidden="true"></span>
                <span class="pp-step-label">{{ item.Step }} {{ item.Label }}@if (StateOf(item.Step) === 'Done') {<span class="mp-sr"> (done)</span>}</span>
              </li>
            }
          </ol>
        </div>

        <div class="mp-body">
          @if (Loading) {
            <mj-loading Text="Loading the agents…" Size="medium" role="status"></mj-loading>
          }
          @if (LoadError; as error) {
            <mj-alert Variant="error" [Message]="error"></mj-alert>
          }
          @if (Notice; as notice) {
            <mj-alert Variant="warning" [Message]="notice"></mj-alert>
          }
          @if (Status && !Info.Enabled) {
            <mj-alert Variant="warning" [Message]="Texts.NotSetUp"></mj-alert>
          }
          @if (SaveMessage; as message) {
            <mj-alert Variant="error" [Message]="message"></mj-alert>
          }
          @for (error of TopErrorList; track $index) {
            <mj-alert Variant="error" [Message]="error.Message"></mj-alert>
          }

          @if (!Loading && !LoadError) {
            @switch (StepView) {
              @case ('Agent') {
                <mj-messaging-app-agent-picker [Platform]="Platform" [Choices]="AgentChoices" [Choice]="Choice" [MJIconSrc]="MJIconSrc"
                  (ChoiceChange)="OnChoice($event)"></mj-messaging-app-agent-picker>
              }
              @case ('Connect') {
                @if (Values) {
                  <mj-messaging-app-connect-step [Provider]="Provider" [Platform]="Platform" [Values]="Values" [Errors]="Errors" [Name]="ChosenName"
                    [View]="ChosenView" [MJIconSrc]="MJIconSrc" [EndpointURL]="EndpointURL" [TenantHint]="TenantHint"
                    (ChangeAgent)="GoToStep(1)" (ValuesChange)="OnInput($event)"></mj-messaging-app-connect-step>
                }
              }
              @case ('SlackApp') {
                @if (Values) {
                  <mj-messaging-app-slack-app-step [Provider]="Provider" [Values]="Values" [Errors]="Errors" [View]="ChosenView"
                    [MJIconSrc]="MJIconSrc" [Disabled]="Saving"
                    (ValuesChange)="OnInput($event)"></mj-messaging-app-slack-app-step>
                }
              }
              @case ('TeamsApp') {
                @if (Values) {
                  <section class="mp-card mp-card-sunken pp-preview" aria-label="Preview">
                    <mj-messaging-app-icon [View]="ChosenView" [Size]="56" [MJIconSrc]="MJIconSrc"></mj-messaging-app-icon>
                    <div class="mp-grow">
                      <div class="pp-eyebrow">How Teams shows it</div>
                      <div class="pp-preview-name">{{ Values.ShortName.trim() || Values.Name }}</div>
                      <div class="mp-small pp-preview-desc">{{ PreviewDescription }}</div>
                    </div>
                  </section>

                  @if (PublisherMissing) {
                    <mj-alert Variant="warning" Message="The App listing is not complete, so the Teams app cannot be built yet.">
                      <button mjButton variant="secondary" size="sm" actions (click)="PublisherDialogVisible = true">Complete the App listing</button>
                    </mj-alert>
                  }

                  <mj-messaging-app-fields [Platform]="Platform" [Values]="Values" [Errors]="Errors" [Disabled]="Saving"
                    (ValuesChange)="OnInput($event)"></mj-messaging-app-fields>

                  <section class="mp-card mp-switch-row">
                    <div class="mp-grow">
                      <div class="pp-strong" [id]="Id('files')">Send export files</div>
                      <p class="mp-lede mp-small" [id]="Id('files') + '-text'">
                        Answers that have an artifact get Excel, CSV or JSON buttons. The file is made with the MJ permissions of the
                        person who selects a button, and goes to their 1:1 chat with the app.
                      </p>
                    </div>
                    <mj-switch [AriaLabelledBy]="Id('files')" [AriaDescribedBy]="Id('files') + '-text'" [Disabled]="Saving"
                      [(ngModel)]="Values.SendArtifactFiles"></mj-switch>
                  </section>
                }
              }
              @case ('Install') {
                @if (SaveResult) {
                  <mj-messaging-app-install-step [Provider]="Provider" [Platform]="Platform" [ExternalAppID]="Values?.ExternalAppID ?? ''" [Name]="ChosenName" [AppID]="SaveResult.AppID"
                    [EndpointURL]="SaveResult.EndpointURL" [State]="Live.State" [Reason]="Live.Reason" [PublisherMissing]="PublisherMissing"
                    (OpenPublisher)="PublisherDialogVisible = true"></mj-messaging-app-install-step>
                }
              }
            }
          }
        </div>

        <div class="mp-foot">
          @switch (Step) {
            @case (1) {
              <button mjButton variant="primary" [disabled]="!CanGoOn" (click)="Continue()">Continue</button>
              <button mjButton variant="secondary" (click)="Close()">Cancel</button>
            }
            @case (2) {
              <button mjButton variant="primary" [disabled]="!CanGoOn" (click)="Continue()">Continue</button>
              <button mjButton variant="secondary" (click)="Back()">Back</button>
            }
            @case (3) {
              <button mjButton variant="primary" [disabled]="!CanGoOn || Saving" (click)="SaveAndStart()">
                {{ Saving ? 'Saving…' : 'Save and start' }}
              </button>
              <button mjButton variant="secondary" [disabled]="Saving" (click)="Back()">Back</button>
            }
            @case (4) {
              <button mjButton variant="primary" (click)="Close()">Done</button>
              <button mjButton variant="secondary" (click)="AddAnother()">Add another agent</button>
            }
          }
          <span class="mp-foot-text">Step {{ Step }} of 4</span>
        </div>
      </div>
    </mj-slide-panel>

    <mj-teams-publisher-dialog [Provider]="Provider" [Visible]="PublisherDialogVisible"
      (Saved)="OnPublisherSaved()" (Closed)="PublisherDialogVisible = false"></mj-teams-publisher-dialog>
    `,
    styles: [
        APP_PANEL_STYLES,
        `
      .pp-steps {
        display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--mj-space-2);
        list-style: none; margin: 0; padding: 0; font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold);
      }
      .pp-bar { display: block; height: 4px; border-radius: 2px; background: var(--mj-border-default); }
      .pp-step-label { display: block; margin-top: var(--mj-space-2); color: var(--mj-text-muted); }
      .pp-done .pp-bar { background: var(--mj-status-success); }
      .pp-current .pp-bar { background: var(--mj-brand-primary); }
      .pp-current .pp-step-label, .pp-done .pp-step-label { color: var(--mj-text-primary); }

      .pp-strong { font-weight: var(--mj-font-semibold); }
      .pp-preview { flex-direction: row; align-items: center; gap: var(--mj-space-3-5); }
      .pp-eyebrow {
        font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); letter-spacing: 0.06em;
        text-transform: uppercase; color: var(--mj-text-muted);
      }
      .pp-preview-name { font-weight: var(--mj-font-bold); font-size: var(--mj-text-base); }
      .pp-preview-desc { color: var(--mj-text-secondary); }
    `,
    ],
})
export class MessagingAppPublishPanelComponent extends BaseAngularComponent implements OnInit {
    private _platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME;

    /** The platform of the new app. */
    @Input()
    set Platform(value: MessagingAppsPlatform) {
        this._platform = NormalizePlatform(value);
    }
    get Platform(): MessagingAppsPlatform {
        return this._platform;
    }

    /** Shows the panel. Each open starts the steps again. */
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
    /** The agent to add. With an agent, the panel starts at step 2. */
    @Input()
    set AgentID(value: string | null) {
        const changed = !UUIDsEqual(value ?? '', this._agentID ?? '');
        this._agentID = value;
        if (changed && this._visible) {
            this.scheduleLoad();
        }
    }
    get AgentID(): string | null {
        return this._agentID;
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
    /** Optional image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    /** Emits the ID of the saved app. */
    @Output() Published = new EventEmitter<string>();
    @Output() Closed = new EventEmitter<void>();

    public Step: PublishStep = 1;
    public Choice: PublishChoice | null = null;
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

    /** The steps with their labels. */
    public get StepLabels(): { Step: PublishStep; Label: string }[] {
        return STEPS.map((step) => ({ Step: step, Label: this.Texts.StepLabels[step - 1] }));
    }

    public AgentChoices: AgentChoice[] = [];
    public Loading = false;
    public LoadError: string | null = null;
    /** A warning that does not stop the steps, such as a given agent that was not found. */
    public Notice: string | null = null;
    public Saving = false;
    public SaveMessage: string | null = null;
    public SaveResult: MessagingAppsSaveOutput | null = null;
    public PublisherDialogVisible = false;
    /** The slide panel asks this before it closes. It refuses while a save runs or the publisher dialog is open. */
    public readonly CanClose = (): boolean => !this.Saving && !this.PublisherDialogVisible;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-app-add-${nextPanelID++}`;
    private _visible = false;
    private _agentID: string | null = null;
    private _statusInfo: MessagingAppsGetStatusOutput | null = null;
    private initialized = false;
    private loadQueued = false;
    private loadCounter = 0;

    public ngOnInit(): void {
        this.initialized = true;
        if (this._visible) {
            this.scheduleLoad();
        }
    }

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    public StateOf(step: PublishStep): StepStateName {
        return StepState(step, this.Step);
    }

    public get StepView(): StepViewName {
        return STEP_VIEWS[this.Platform][this.Step - 1];
    }

    public get CanGoOn(): boolean {
        return !this.Loading && !this.LoadError && CanContinue(this.Platform, this.Step, this.Values, this.Choice);
    }

    /** The errors shown at the top of the panel. */
    public get TopErrorList(): MessagingAppFieldError[] {
        return TopErrors(this.Errors);
    }

    public get PublisherMissing(): boolean {
        return (this.Status?.MissingPublisherFields.length ?? 0) > 0;
    }

    /** The chosen agent's choice, or the All agents choice. */
    private get chosen(): AgentChoice | undefined {
        const choice = this.Choice;
        if (!choice) {
            return undefined;
        }
        return choice.Kind === 'AllAgents'
            ? this.AgentChoices.find((item) => item.ID === null)
            : this.AgentChoices.find((item) => item.ID !== null && UUIDsEqual(item.ID, choice.AgentID));
    }

    public get ChosenName(): string {
        return this.chosen?.Name ?? this.Values?.Name ?? '';
    }

    public get ChosenView(): AgentIconView {
        return this.chosen?.View ?? AgentIconViewFor(null, this.Status?.PublisherDetails?.AccentColor);
    }

    public get EndpointURL(): string | null {
        if (!this.Values) {
            return null;
        }
        const agentName = this.Choice?.Kind === 'Agent' ? this.ChosenName : null;
        return EndpointPreview(this.Info.EndpointBaseURL, this.Values, this.appEngine.Apps, this.providerID, agentName, this.Platform);
    }

    public get TenantHint(): string {
        const fromPublisher = !!this.Status?.PublisherDetails?.DefaultTenantID;
        return fromPublisher
            ? 'From the App listing. For a multi-tenant Azure Bot, enter botframework.com.'
            : 'The tenant GUID of the Azure Bot. For a multi-tenant Azure Bot, enter botframework.com.';
    }

    public get PreviewDescription(): string {
        const publisher = this.Status?.PublisherDetails?.PublisherName?.trim();
        const description = this.Values?.ShortDescription.trim() ?? '';
        return [publisher, description].filter((part) => !!part).join(' · ');
    }

    /** The live state of the saved app. */
    public get Live(): { State: AppRowState; Reason: string | null } {
        const appID = this.SaveResult?.AppID;
        const app = appID ? this.appEngine.Apps.find((item) => UUIDsEqual(item.ID, appID)) : undefined;
        const input = app ?? {
            ID: appID ?? '',
            WebhookPath: this.SaveResult?.WebhookPath ?? null,
            Status: 'Active' as const,
        };
        return LiveState(input, this.Info.States);
    }

    public OnChoice(choice: PublishChoice): void {
        this.Choice = choice;
        this.Notice = null;
        this.cdr.markForCheck();
    }

    /** Goes on to the next step. Step 1 makes the form values for the choice. */
    public Continue(): void {
        if (!this.CanGoOn) {
            return;
        }
        if (this.Step === 1) {
            this.applyChoice();
            this.GoToStep(2);
        } else if (this.Step === 2) {
            this.GoToStep(3);
        }
    }

    public Back(): void {
        if (this.Step === 2 || this.Step === 3) {
            this.GoToStep(this.Step === 3 ? 2 : 1);
        }
    }

    public GoToStep(step: PublishStep): void {
        this.Step = step;
        this.cdr.markForCheck();
    }

    /** Clears the error of the edited field. */
    public OnInput(field: string): void {
        this.Errors = this.Errors.filter((error) => error.Field !== field);
        this.cdr.markForCheck();
    }

    /** Checks the form, saves the app and starts it, then goes to step 4. */
    public async SaveAndStart(): Promise<void> {
        const values = this.Values;
        if (!values || this.Saving) {
            return;
        }
        this.SaveMessage = null;
        this.Errors = CheckAppForm(values, this.appEngine.Apps, this.providerID, this.Platform);
        if (this.Errors.length > 0) {
            this.GoToStep(StepForField(this.Platform, this.Errors[0].Field));
            return;
        }
        this.Saving = true;
        this.cdr.markForCheck();
        try {
            if (!(await this.ensureManifestPath(values))) {
                return;
            }
            const result = await new MessagingAppsSaveOperation().Execute(ToSaveInput(values, this.Platform), { provider: this.ProviderToUse });
            if (!result.Success || !result.Output) {
                this.SaveMessage = result.ErrorMessage ?? 'The save failed.';
            } else if (!result.Output.Success) {
                this.applySaveErrors(result.Output.Errors);
            } else {
                await this.onSaved(result.Output);
            }
        } catch (error) {
            LogError('The app could not be saved.', null, error);
            this.SaveMessage = 'The save failed.';
        } finally {
            this.Saving = false;
            this.cdr.markForCheck();
        }
    }

    /** Starts again at step 1 with no choice and no values. */
    public AddAnother(): void {
        this.resetSteps();
        this.Step = 1;
        this.buildAgentChoices();
        this.cdr.markForCheck();
    }

    public async OnPublisherSaved(): Promise<void> {
        await this.refreshStatus();
    }

    public Close(): void {
        this.clearSecrets();
        this._visible = false;
        this.Closed.emit();
        this.cdr.markForCheck();
    }

    /** Clears the typed secrets and tokens. */
    private clearSecrets(): void {
        if (this.Values) {
            this.Values.ClientSecret = '';
            this.Values.SigningSecret = '';
            this.Values.BotToken = '';
            this.Values.AppToken = '';
        }
    }

    /**
     * A new Slack assigned-agents app needs the webhook path of its manifest. When the user did not get the manifest, this gets it now.
     * @returns false when the manifest could not be made; the message shows at the top.
     */
    private async ensureManifestPath(values: MessagingAppFormValues): Promise<boolean> {
        if (this.Platform !== SLACK_PROVIDER_NAME || values.AppID || values.RoutingMode !== 'Assigned Agents' || values.ManifestWebhookPath) {
            return true;
        }
        const result = await FetchSlackManifest(this.ProviderToUse, SlackManifestInput(values));
        if (!result.Output) {
            this.SaveMessage = result.Error;
            return false;
        }
        values.ManifestWebhookPath = result.Output.WebhookPath ?? null;
        return true;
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
        return this.Info.ProviderID || this.appEngine.ResolveProviderID(this.Platform) || '';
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

    private resetSteps(): void {
        this.Choice = null;
        this.Values = null;
        this.Errors = [];
        this.SaveMessage = null;
        this.SaveResult = null;
        this.Notice = null;
    }

    /** Loads the apps, the agents and the status, then starts at the first step. A newer load wins. */
    private async load(): Promise<void> {
        const load = ++this.loadCounter;
        this.resetSteps();
        this.Step = FirstPublishStep(this.AgentID);
        this.Loading = true;
        this.LoadError = null;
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
            this.buildAgentChoices();
            this.chooseGivenAgent();
        } catch (error) {
            LogError('The add panel could not be loaded.', null, error);
            if (load === this.loadCounter) {
                this.LoadError = error instanceof Error ? error.message : 'The add panel could not be loaded.';
            }
        } finally {
            if (load === this.loadCounter) {
                this.Loading = false;
            }
            this.cdr.markForCheck();
        }
    }

    private async fetchStatus(): Promise<MessagingAppsGetStatusOutput> {
        const result = await new MessagingAppsGetStatusOperation().Execute({}, { provider: this.ProviderToUse });
        if (!result.Success || !result.Output) {
            throw new Error(result.ErrorMessage ?? 'Could not read the setup.');
        }
        return result.Output;
    }

    /** Loads the status again, for new app states and publisher details. A failure keeps the old status. */
    private async refreshStatus(): Promise<void> {
        try {
            this.Status = await this.fetchStatus();
        } catch (error) {
            LogError('The setup could not be loaded again.', null, error);
        }
        this.cdr.markForCheck();
    }

    /** Builds the agent list: the All agents app when there is none, then active agents that the user can run. */
    private buildAgentChoices(): void {
        const accent = this.Status?.PublisherDetails?.AccentColor;
        const agents = this.agentEngine.Agents
            .filter((agent) => agent.Status === 'Active' && !!agent.Name && AIAgentPermissionHelper.IsDirectlyDiscoverable(agent))
            .map((agent) => ({
                ID: agent.ID,
                Name: agent.Name ?? '',
                Description: FirstSentence(agent.Description),
                View: AgentIconViewFor(agent, accent),
                Taken: !!this.appEngine.AppForAgent(agent.ID, this.Platform),
            }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
        const hasAllAgents = this.appEngine.AppsForProvider(this.Platform).some((app) => app.RoutingMode === 'All Agents');
        const allAgents: AgentChoice[] = hasAllAgents
            ? []
            : [{ ID: null, Name: ALL_AGENTS_CHOICE_NAME, Description: this.Texts.AllAgentsChoiceText, View: AgentIconViewFor(null, accent), Taken: false }];
        this.AgentChoices = [...allAgents, ...agents];
    }

    /** With `AgentID` set, chooses that agent and makes its form values. */
    private chooseGivenAgent(): void {
        const agentID = this.AgentID;
        if (!agentID) {
            return;
        }
        this.Choice = { Kind: 'Agent', AgentID: agentID };
        this.applyChoice();
        if (!this.Values) {
            this.Choice = null;
            this.Step = 1;
            this.Notice = 'The agent was not found. Choose an agent.';
        }
    }

    /** Makes the form values for the choice. The same choice keeps the typed values. */
    private applyChoice(): void {
        const choice = this.Choice;
        if (!choice || (this.Values && this.sameChoice(choice, this.Values))) {
            return;
        }
        const tenant = this.Status?.PublisherDetails?.DefaultTenantID;
        this.Errors = [];
        const agent = choice.Kind === 'Agent' ? this.agentEngine.Agents.find((item) => UUIDsEqual(item.ID, choice.AgentID)) : undefined;
        if (choice.Kind === 'Agent' && !agent) {
            this.Values = null;
            return;
        }
        const values = NewAppForm(agent ? { ID: agent.ID, Name: agent.Name, Description: agent.Description } : null, tenant, this.Platform);
        values.Name = FreeAppName(values.Name, this.takenAppNames());
        this.Values = values;
    }

    /** The names of the current apps of the platform. */
    private takenAppNames(): string[] {
        return this.appEngine.AppsForProvider(this.Platform).map((app) => app.Name);
    }

    private sameChoice(choice: PublishChoice, values: MessagingAppFormValues): boolean {
        if (choice.Kind === 'AllAgents') {
            return values.RoutingMode === 'All Agents';
        }
        return values.RoutingMode === 'Assigned Agents' && values.AgentIDs.length === 1 && UUIDsEqual(values.AgentIDs[0], choice.AgentID);
    }

    /** Puts the server's errors at their fields and goes to the step of the first one. */
    private applySaveErrors(errors: MessagingAppFieldError[]): void {
        this.Errors = errors;
        if (errors.length === 0) {
            this.SaveMessage = 'The save failed.';
            return;
        }
        this.GoToStep(StepForField(this.Platform, errors[0].Field));
    }

    private async onSaved(output: MessagingAppsSaveOutput): Promise<void> {
        this.SaveResult = output;
        this.Errors = [];
        this.clearSecrets();
        if (this.Values) {
            this.Values.AppID = output.AppID;
        }
        if (output.AppID) {
            this.Published.emit(output.AppID);
        }
        try {
            await this.appEngine.Config(true, undefined, this.ProviderToUse);
        } catch (error) {
            LogError('The apps could not be loaded again.', null, error);
        }
        await this.refreshStatus();
        this.GoToStep(4);
    }
}
