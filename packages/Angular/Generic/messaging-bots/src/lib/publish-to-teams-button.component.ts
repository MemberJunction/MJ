import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit, inject } from '@angular/core';
import { LogError } from '@memberjunction/core';
import { MESSAGING_BOTS_ENTITY, MessagingBotEngine, type MessagingBotsPlatform, type MJMessagingBotEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { MessagingBotEditPanelComponent } from './messaging-bot-edit-panel.component';
import { MessagingBotPublishPanelComponent } from './messaging-bot-publish-panel.component';
import { PLATFORM_TEXTS, type PlatformTexts } from './platform-texts';

/**
 * The AI Agent form button of one platform. For an agent with no app on the platform, "Add to Teams" opens
 * the add panel at step 2. For an agent with an app, "In Teams" opens the edit panel.
 * A new app needs create permission; an existing app needs update permission.
 */
@Component({
    selector: 'mj-publish-to-teams-button',
    standalone: true,
    imports: [MJButtonDirective, MessagingBotPublishPanelComponent, MessagingBotEditPanelComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (Bot) {
      @if (CanUpdate) {
        <button mjButton size="lg" (click)="EditVisible = true" [title]="'Edit the ' + Texts.AppNoun + ' of this agent'">
          <i [class]="Texts.Icon + ' mb-in-platform'" aria-hidden="true"></i> {{ Texts.InPlatform }}
        </button>
      }
    } @else if (CanCreate) {
      <button mjButton size="lg" (click)="PublishVisible = true" [title]="'Give this agent its own ' + Texts.AppNoun">
        <i [class]="Texts.Icon" aria-hidden="true"></i> {{ Texts.AddToButton }}
      </button>
    }
    @if (Message) { <span class="mb-error-text" role="alert">{{ Message }}</span> }
    @if (CanCreate) {
      <mj-messaging-bot-publish-panel [Provider]="Provider" [Platform]="Platform" [AgentID]="AgentID" [Visible]="PublishVisible"
        (Published)="Refresh()" (Closed)="PublishVisible = false"></mj-messaging-bot-publish-panel>
    }
    @if (Bot && CanUpdate) {
      <mj-messaging-bot-edit-panel [Provider]="Provider" [Platform]="Platform" [BotID]="Bot.ID" [Visible]="EditVisible"
        (Changed)="Refresh()" (Closed)="EditVisible = false"></mj-messaging-bot-edit-panel>
    }
    `,
    styles: [`
      :host { display: contents; }
      .mb-in-platform { color: var(--mj-status-success-text); }
      .mb-error-text { color: var(--mj-status-error-text); }
    `],
})
export class PublishToTeamsButtonComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /** The platform of the button. */
    @Input() Platform: MessagingBotsPlatform = 'Teams';

    /** The agent of the button. */
    @Input()
    set AgentID(value: string | null) {
        const changed = !UUIDsEqual(value ?? '', this._agentID ?? '');
        this._agentID = value;
        if (changed && this.initialized) {
            void this.refreshState();
        }
    }
    get AgentID(): string | null {
        return this._agentID;
    }

    public Bot: MJMessagingBotEntityExtended | undefined;
    /** True when the user can add an app. */
    public CanCreate = false;
    /** True when the user can change an app. */
    public CanUpdate = false;
    public PublishVisible = false;
    public EditVisible = false;
    public Message: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;
    private _agentID: string | null = null;
    private initialized = false;

    public async ngOnInit(): Promise<void> {
        this.initialized = true;
        await this.refreshState();
    }

    public ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    public get Texts(): PlatformTexts {
        return PLATFORM_TEXTS[this.Platform];
    }

    /** Loads the apps again and finds the agent's app. */
    public async Refresh(): Promise<void> {
        try {
            await this.botEngine.Config(true, undefined, this.ProviderToUse);
            this.Message = null;
        } catch (error) {
            LogError('The apps could not be loaded again.', null, error);
            this.Message = 'The apps could not be loaded again.';
        }
        this.findBot();
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** Reads the permissions and the agent's app. */
    private async refreshState(): Promise<void> {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanCreate = !!this.AgentID && !!permissions?.CanCreate;
        this.CanUpdate = !!this.AgentID && !!permissions?.CanUpdate;
        try {
            if (this.CanCreate || this.CanUpdate) {
                await this.botEngine.Config(false, undefined, provider);
                this.subscription ??= this.botEngine.Bots$.subscribe(() => this.onBotsUpdated());
            }
            this.Message = null;
            this.findBot();
        } catch (error) {
            LogError('The apps could not be loaded.', null, error);
            this.Message = 'The apps could not be loaded.';
        }
        this.cdr.markForCheck();
    }

    /** A good app list update removes the error of an earlier failed load. */
    private onBotsUpdated(): void {
        this.Message = null;
        this.findBot();
    }

    private findBot(): void {
        this.Bot = this.AgentID && (this.CanCreate || this.CanUpdate) ? this.botEngine.BotForAgent(this.AgentID, this.Platform) : undefined;
        this.cdr.markForCheck();
    }
}
