import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MessagingBotEngine,
    MessagingBotsGetIconOperation,
    MessagingBotsGetSetupInfoOperation,
    MessagingBotsSaveOperation,
    type MessagingBotFieldError,
    type MessagingBotsGetSetupInfoOutput,
    type MessagingBotsPlatform,
    type MessagingBotsPlatformInfo,
    type MessagingBotsSaveOutput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJAlertComponent, MJButtonDirective, MJSwitchComponent, MjSlidePanelComponent } from '@memberjunction/ng-ui-components';
import { AgentIconViewFor, type AgentIconView } from './agent-icon-view';
import { FirstSentence, StepState, TopErrors, type StepStateName } from './bot-panel-view';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { LiveState, PlatformInfoFor, type BotRowState } from './bot-row-view';
import { MessagingBotAgentPickerComponent, type AgentChoice } from './messaging-bot-agent-picker.component';
import { MessagingBotAppFieldsComponent } from './messaging-bot-app-fields.component';
import { MessagingBotConnectStepComponent } from './messaging-bot-connect-step.component';
import { MessagingBotInstallStepComponent } from './messaging-bot-install-step.component';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import { MessagingBotSlackAppStepComponent } from './messaging-bot-slack-app-step.component';
import { FetchSlackManifest } from './bot-actions';
import { CheckBotForm, EndpointPreview, FreeBotName, NewBotForm, SlackManifestInput, ToSaveInput, type MessagingBotFormValues } from './messaging-bot-form';
import { CanContinue, FirstPublishStep, StepForField, type PublishChoice, type PublishStep } from './publish-steps';
import { ALL_AGENTS_CHOICE_NAME, PLATFORM_TEXTS, type PlatformTexts } from './platform-texts';
import { TeamsPublisherDialogComponent } from './teams-publisher-dialog.component';

const STEPS: readonly PublishStep[] = [1, 2, 3, 4];

/** What a step of the add panel shows. */
type StepViewName = 'Agent' | 'Connect' | 'TeamsApp' | 'SlackApp' | 'Install';

/** The view of each step on each platform. */
const STEP_VIEWS: Record<MessagingBotsPlatform, readonly StepViewName[]> = {
    Teams: ['Agent', 'Connect', 'TeamsApp', 'Install'],
    Slack: ['Agent', 'SlackApp', 'Connect', 'Install'],
};

let nextPanelID = 0;

/**
 * The add panel: a slide-in panel with 4 steps that adds an agent, or the All agents app, to a platform.
 * Teams: choose the agent, connect the Azure Bot, set the Teams app, then install the app.
 * Slack: choose the agent, make the Slack app from its manifest, connect it, then done.
 * With `AgentID` it starts at step 2.
 */
@Component({
    selector: 'mj-messaging-bot-publish-panel',
    standalone: true,
    imports: [
        FormsModule,
        SharedGenericModule,
        MjSlidePanelComponent,
        MJButtonDirective,
        MJAlertComponent,
        MJSwitchComponent,
        MessagingBotIconComponent,
        MessagingBotAgentPickerComponent,
        MessagingBotAppFieldsComponent,
        MessagingBotConnectStepComponent,
        MessagingBotInstallStepComponent,
        MessagingBotSlackAppStepComponent,
        TeamsPublisherDialogComponent,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-slide-panel Mode="slide" [Visible]="Visible" [WidthPx]="600" [Title]="Texts.AddAgent"
      [CanClose]="CanClose" (Closed)="Close()">
      <div class="bp">
        <div class="bp-head">
          <ol class="pp-steps" aria-label="Steps">
            @for (item of StepLabels; track item.Step) {
              <li class="pp-step" [class.pp-done]="StateOf(item.Step) === 'Done'" [class.pp-current]="StateOf(item.Step) === 'Current'"
                [attr.aria-current]="StateOf(item.Step) === 'Current' ? 'step' : null">
                <span class="pp-bar" aria-hidden="true"></span>
                <span class="pp-step-label">{{ item.Step }} {{ item.Label }}@if (StateOf(item.Step) === 'Done') {<span class="bp-sr"> (done)</span>}</span>
              </li>
            }
          </ol>
        </div>

        <div class="bp-body">
          @if (Loading) {
            <mj-loading Text="Loading the agents…" Size="medium" role="status"></mj-loading>
          }
          @if (LoadError; as error) {
            <mj-alert Variant="error" [Message]="error"></mj-alert>
          }
          @if (Notice; as notice) {
            <mj-alert Variant="warning" [Message]="notice"></mj-alert>
          }
          @if (Setup && !Info.Enabled) {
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
                <mj-messaging-bot-agent-picker [Platform]="Platform" [Choices]="AgentChoices" [Choice]="Choice" [MJIconSrc]="MJIconSrc"
                  (ChoiceChange)="OnChoice($event)"></mj-messaging-bot-agent-picker>
              }
              @case ('Connect') {
                @if (Values) {
                  <mj-messaging-bot-connect-step [Provider]="Provider" [Platform]="Platform" [Values]="Values" [Errors]="Errors" [Name]="ChosenName"
                    [View]="ChosenView" [MJIconSrc]="MJIconSrc" [EndpointURL]="EndpointURL" [TenantHint]="TenantHint"
                    (ChangeAgent)="GoToStep(1)" (ValuesChange)="OnInput($event)"></mj-messaging-bot-connect-step>
                }
              }
              @case ('SlackApp') {
                @if (Values) {
                  <mj-messaging-bot-slack-app-step [Provider]="Provider" [Values]="Values" [Errors]="Errors" [View]="ChosenView"
                    [MJIconSrc]="MJIconSrc" [IconSrc]="PreviewIconSrc" [Disabled]="Saving"
                    (ValuesChange)="OnInput($event)"></mj-messaging-bot-slack-app-step>
                }
              }
              @case ('TeamsApp') {
                @if (Values) {
                  <section class="bp-card bp-card-sunken pp-preview" aria-label="Preview">
                    @if (PreviewIconSrc) {
                      <img class="pp-preview-icon" [src]="PreviewIconSrc" alt="" />
                    } @else {
                      <mj-messaging-bot-icon [View]="ChosenView" [Size]="56" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
                    }
                    <div class="bp-grow">
                      <div class="pp-eyebrow">How Teams shows it</div>
                      <div class="pp-preview-name">{{ Values.ShortName.trim() || Values.Name }}</div>
                      <div class="bp-small pp-preview-desc">{{ PreviewDescription }}</div>
                    </div>
                  </section>

                  @if (PublisherMissing) {
                    <mj-alert Variant="warning" Message="The App listing is not complete, so the Teams app cannot be built yet.">
                      <button mjButton variant="secondary" size="sm" actions (click)="PublisherDialogVisible = true">Complete the App listing</button>
                    </mj-alert>
                  }

                  <mj-messaging-bot-app-fields [Values]="Values" [Errors]="Errors" [Disabled]="Saving"
                    (ValuesChange)="OnInput($event)"></mj-messaging-bot-app-fields>

                  <section class="bp-card bp-switch-row">
                    <div class="bp-grow">
                      <div class="pp-strong" [id]="Id('files')">Send export files</div>
                      <p class="bp-lede bp-small" [id]="Id('files') + '-text'">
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
                  <mj-messaging-bot-install-step [Provider]="Provider" [Platform]="Platform" [AppID]="Values?.AppID ?? ''" [Name]="ChosenName" [BotID]="SaveResult.BotID"
                    [EndpointURL]="SaveResult.EndpointURL" [State]="Live.State" [Reason]="Live.Reason" [PublisherMissing]="PublisherMissing"
                    (OpenPublisher)="PublisherDialogVisible = true"></mj-messaging-bot-install-step>
                }
              }
            }
          }
        </div>

        <div class="bp-foot">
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
              <button mjButton variant="secondary" (click)="PublishAnother()">Add another agent</button>
            }
          }
          <span class="bp-foot-text">Step {{ Step }} of 4</span>
        </div>
      </div>
    </mj-slide-panel>

    <mj-teams-publisher-dialog [Provider]="Provider" [Visible]="PublisherDialogVisible"
      (Saved)="OnPublisherSaved()" (Closed)="PublisherDialogVisible = false"></mj-teams-publisher-dialog>
    `,
    styles: [
        BOT_PANEL_STYLES,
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
      .pp-preview-icon { width: 56px; height: 56px; border-radius: var(--mj-radius-lg); flex-shrink: 0; object-fit: contain; }
      .pp-eyebrow {
        font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); letter-spacing: 0.06em;
        text-transform: uppercase; color: var(--mj-text-muted);
      }
      .pp-preview-name { font-weight: var(--mj-font-bold); font-size: var(--mj-text-base); }
      .pp-preview-desc { color: var(--mj-text-secondary); }

    `,
    ],
})
export class MessagingBotPublishPanelComponent extends BaseAngularComponent implements OnInit {
    /** The platform of the new app. */
    @Input() Platform: MessagingBotsPlatform = 'Teams';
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
    /** Image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    /** Emits the ID of the saved app. */
    @Output() Published = new EventEmitter<string>();
    @Output() Closed = new EventEmitter<void>();

    public Step: PublishStep = 1;
    public Choice: PublishChoice | null = null;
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
    public SaveResult: MessagingBotsSaveOutput | null = null;
    public PreviewIconSrc: string | null = null;
    public PublisherDialogVisible = false;
    /** The slide panel asks this before it closes. It refuses while a save runs or the publisher dialog is open. */
    public readonly CanClose = (): boolean => !this.Saving && !this.PublisherDialogVisible;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-bot-publish-${nextPanelID++}`;
    private _visible = false;
    private _agentID: string | null = null;
    private _setupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    private initialized = false;
    private loadQueued = false;
    private loadCounter = 0;
    private iconCounter = 0;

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
    public get TopErrorList(): MessagingBotFieldError[] {
        return TopErrors(this.Errors);
    }

    public get PublisherMissing(): boolean {
        return (this.Setup?.MissingPublisherFields.length ?? 0) > 0;
    }

    /** The chosen agent's choice, or the All agents choice. */
    private get chosen(): AgentChoice | undefined {
        const choice = this.Choice;
        if (!choice) {
            return undefined;
        }
        return choice.Kind === 'Main'
            ? this.AgentChoices.find((item) => item.ID === null)
            : this.AgentChoices.find((item) => item.ID !== null && UUIDsEqual(item.ID, choice.AgentID));
    }

    public get ChosenName(): string {
        return this.chosen?.Name ?? this.Values?.Name ?? '';
    }

    public get ChosenView(): AgentIconView {
        return this.chosen?.View ?? AgentIconViewFor(null, this.Setup?.PublisherDetails?.AccentColor);
    }

    public get EndpointURL(): string | null {
        if (!this.Values) {
            return null;
        }
        const agentName = this.Choice?.Kind === 'Agent' ? this.ChosenName : null;
        return EndpointPreview(this.Info.EndpointBaseURL, this.Values, this.botEngine.Bots, agentName, this.Platform);
    }

    public get TenantHint(): string {
        const fromPublisher = !!this.Setup?.PublisherDetails?.DefaultTenantID;
        return fromPublisher
            ? 'From the App listing. For a multi-tenant Azure Bot, enter botframework.com.'
            : 'The tenant GUID of the Azure Bot. For a multi-tenant Azure Bot, enter botframework.com.';
    }

    public get PreviewDescription(): string {
        const publisher = this.Setup?.PublisherDetails?.PublisherName?.trim();
        const description = this.Values?.ShortDescription.trim() ?? '';
        return [publisher, description].filter((part) => !!part).join(' · ');
    }

    /** The live state of the saved app. */
    public get Live(): { State: BotRowState; Reason: string | null } {
        const botID = this.SaveResult?.BotID;
        const bot = botID ? this.botEngine.Bots.find((item) => UUIDsEqual(item.ID, botID)) : undefined;
        const input = bot ?? { Path: this.SaveResult?.Path ?? null, Status: 'Active' as const };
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
        if (this.StepView === 'TeamsApp' || this.StepView === 'SlackApp') {
            void this.loadPreviewIcon();
        }
        this.cdr.markForCheck();
    }

    /** Clears the error of the edited field. */
    public OnInput(field: string): void {
        this.Errors = this.Errors.filter((error) => error.Field !== field);
        this.cdr.markForCheck();
    }

    /** Checks the form, saves the bot and starts it, then goes to step 4. */
    public async SaveAndStart(): Promise<void> {
        const values = this.Values;
        if (!values || this.Saving) {
            return;
        }
        this.SaveMessage = null;
        this.Errors = CheckBotForm(values, this.botEngine.Bots, this.Platform);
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
            const result = await new MessagingBotsSaveOperation().Execute(ToSaveInput(values, this.Platform), { provider: this.ProviderToUse });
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
    public PublishAnother(): void {
        this.resetSteps();
        this.Step = 1;
        this.buildAgentChoices();
        this.cdr.markForCheck();
    }

    public async OnPublisherSaved(): Promise<void> {
        await this.refreshSetupInfo();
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
     * A new Slack agent app needs the path of its manifest. When the user did not get the manifest, this gets it now.
     * @returns false when the manifest could not be made; the message shows at the top.
     */
    private async ensureManifestPath(values: MessagingBotFormValues): Promise<boolean> {
        if (this.Platform !== 'Slack' || values.BotID || !values.AgentID || values.ManifestPath) {
            return true;
        }
        const result = await FetchSlackManifest(this.ProviderToUse, SlackManifestInput(values));
        if (!result.Output) {
            this.SaveMessage = result.Error;
            return false;
        }
        values.ManifestPath = result.Output.Path;
        return true;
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

    private resetSteps(): void {
        this.Choice = null;
        this.Values = null;
        this.Errors = [];
        this.SaveMessage = null;
        this.SaveResult = null;
        this.PreviewIconSrc = null;
        this.Notice = null;
        this.iconCounter++;
    }

    /** Loads the bots, the agents and the setup, then starts at the first step. A newer load wins. */
    private async load(): Promise<void> {
        const load = ++this.loadCounter;
        this.resetSteps();
        this.Step = FirstPublishStep(this.AgentID);
        this.Loading = true;
        this.LoadError = null;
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

    private async fetchSetupInfo(): Promise<MessagingBotsGetSetupInfoOutput> {
        const result = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
        if (!result.Success || !result.Output) {
            throw new Error(result.ErrorMessage ?? 'Could not read the setup.');
        }
        return result.Output;
    }

    /** Loads the setup again, for new bot states and publisher details. A failure keeps the old setup. */
    private async refreshSetupInfo(): Promise<void> {
        try {
            this.Setup = await this.fetchSetupInfo();
        } catch (error) {
            LogError('The setup could not be loaded again.', null, error);
        }
        this.cdr.markForCheck();
    }

    /** Builds the agent list: the All agents app when there is none, then active agents that the user can run. */
    private buildAgentChoices(): void {
        const accent = this.Setup?.PublisherDetails?.AccentColor;
        const agents = this.agentEngine.Agents
            .filter((agent) => agent.Status === 'Active' && !!agent.Name && AIAgentPermissionHelper.IsDirectlyDiscoverable(agent))
            .map((agent) => ({
                ID: agent.ID,
                Name: agent.Name ?? '',
                Description: FirstSentence(agent.Description),
                View: AgentIconViewFor(agent, accent),
                Taken: !!this.botEngine.BotForAgent(agent.ID, this.Platform),
            }))
            .sort((a, b) => a.Name.localeCompare(b.Name));
        const main: AgentChoice[] = this.botEngine.MainBot(this.Platform)
            ? []
            : [{ ID: null, Name: ALL_AGENTS_CHOICE_NAME, Description: this.Texts.AllAgentsChoiceText, View: AgentIconViewFor(null, accent), Taken: false }];
        this.AgentChoices = [...main, ...agents];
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
        const tenant = this.Setup?.PublisherDetails?.DefaultTenantID;
        this.Errors = [];
        this.PreviewIconSrc = null;
        this.iconCounter++;
        const agent = choice.Kind === 'Agent' ? this.agentEngine.Agents.find((item) => UUIDsEqual(item.ID, choice.AgentID)) : undefined;
        if (choice.Kind === 'Agent' && !agent) {
            this.Values = null;
            return;
        }
        const values = NewBotForm(agent ? { ID: agent.ID, Name: agent.Name, Description: agent.Description } : null, tenant, this.Platform);
        values.Name = FreeBotName(values.Name, this.takenBotNames());
        this.Values = values;
    }

    /** The names of the current apps of the platform. */
    private takenBotNames(): string[] {
        return this.botEngine.Bots.filter((bot) => bot.Platform === this.Platform).map((bot) => bot.Name);
    }

    private sameChoice(choice: PublishChoice, values: MessagingBotFormValues): boolean {
        return choice.Kind === 'Main' ? !values.AgentID : !!values.AgentID && UUIDsEqual(values.AgentID, choice.AgentID);
    }

    /** Loads the app icon of the chosen agent. The All agents app uses the MJ icon. */
    private async loadPreviewIcon(): Promise<void> {
        const choice = this.Choice;
        if (!choice || choice.Kind === 'Main' || this.PreviewIconSrc) {
            return;
        }
        const agentID = choice.AgentID;
        const request = ++this.iconCounter;
        try {
            const result = await new MessagingBotsGetIconOperation().Execute({ AgentID: agentID }, { provider: this.ProviderToUse });
            if (request === this.iconCounter && this.isChosenAgent(agentID) && result.Success && result.Output) {
                this.PreviewIconSrc = `data:image/png;base64,${result.Output.PngBase64}`;
            }
        } catch (error) {
            LogError('The agent icon could not be loaded.', null, error);
        }
        this.cdr.markForCheck();
    }

    /** True when the agent is the current choice. */
    private isChosenAgent(agentID: string): boolean {
        const choice = this.Choice;
        return choice?.Kind === 'Agent' && UUIDsEqual(choice.AgentID, agentID);
    }

    /** Puts the server's errors at their fields and goes to the step of the first one. */
    private applySaveErrors(errors: MessagingBotFieldError[]): void {
        this.Errors = errors;
        if (errors.length === 0) {
            this.SaveMessage = 'The save failed.';
            return;
        }
        this.GoToStep(StepForField(this.Platform, errors[0].Field));
    }

    private async onSaved(output: MessagingBotsSaveOutput): Promise<void> {
        this.SaveResult = output;
        this.Errors = [];
        this.clearSecrets();
        if (this.Values) {
            this.Values.BotID = output.BotID;
        }
        if (output.BotID) {
            this.Published.emit(output.BotID);
        }
        try {
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
        } catch (error) {
            LogError('The apps could not be loaded again.', null, error);
        }
        await this.refreshSetupInfo();
        this.GoToStep(4);
    }
}
