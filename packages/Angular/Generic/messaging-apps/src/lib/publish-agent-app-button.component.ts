import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit, inject } from '@angular/core';
import { LogError } from '@memberjunction/core';
import {
    MESSAGING_APPS_ENTITY,
    MessagingAppEngine,
    TEAMS_PROVIDER_NAME,
    type MJMessagingAppEntityExtended,
    type MessagingAppsPlatform,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { MessagingAppEditPanelComponent } from './messaging-app-edit-panel.component';
import { MessagingAppPublishPanelComponent } from './messaging-app-publish-panel.component';
import { NormalizePlatform, PLATFORM_TEXTS, type PlatformTexts } from './platform-texts';

/**
 * The AI Agent form button of one platform. For an agent with no app on the platform, "Add to Teams" opens
 * the add panel at step 2. For an agent with an app, "In Teams" opens the edit panel.
 * A new app needs create permission; an existing app needs update permission.
 */
@Component({
    selector: 'mj-publish-agent-app-button',
    standalone: true,
    imports: [MJButtonDirective, MessagingAppPublishPanelComponent, MessagingAppEditPanelComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (App) {
      @if (CanUpdate) {
        <button mjButton size="lg" (click)="EditVisible = true" [title]="'Edit the ' + Texts.AppNoun + ' of this agent'">
          <i [class]="Texts.Icon + ' ma-in-platform'" aria-hidden="true"></i> {{ Texts.InPlatform }}
        </button>
      }
    } @else if (CanCreate) {
      <button mjButton size="lg" (click)="AddPanelVisible = true" [title]="'Give this agent its own ' + Texts.AppNoun">
        <i [class]="Texts.Icon" aria-hidden="true"></i> {{ Texts.AddToButton }}
      </button>
    }
    @if (Message) { <span class="ma-error-text" role="alert">{{ Message }}</span> }
    @if (CanCreate) {
      <mj-messaging-app-publish-panel [Provider]="Provider" [Platform]="Platform" [AgentID]="AgentID" [Visible]="AddPanelVisible"
        (Published)="Refresh()" (Closed)="AddPanelVisible = false"></mj-messaging-app-publish-panel>
    }
    @if (App && CanUpdate) {
      <mj-messaging-app-edit-panel [Provider]="Provider" [Platform]="Platform" [AppID]="App.ID" [Visible]="EditVisible"
        (Changed)="Refresh()" (Closed)="EditVisible = false"></mj-messaging-app-edit-panel>
    }
    `,
    styles: [`
      :host { display: contents; }
      .ma-in-platform { color: var(--mj-status-success-text); }
      .ma-error-text { color: var(--mj-status-error-text); }
    `],
})
export class PublishAgentAppButtonComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private _platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME;

    /** The platform of the button. */
    @Input()
    set Platform(value: MessagingAppsPlatform) {
        this._platform = NormalizePlatform(value);
    }
    get Platform(): MessagingAppsPlatform {
        return this._platform;
    }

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

    public App: MJMessagingAppEntityExtended | undefined;
    /** True when the user can add an app. */
    public CanCreate = false;
    /** True when the user can change an app. */
    public CanUpdate = false;
    public AddPanelVisible = false;
    public EditVisible = false;
    public Message: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly subscriptions: Subscription[] = [];
    private _agentID: string | null = null;
    private initialized = false;

    public async ngOnInit(): Promise<void> {
        this.initialized = true;
        await this.refreshState();
    }

    public ngOnDestroy(): void {
        this.subscriptions.forEach((subscription) => subscription.unsubscribe());
    }

    public get Texts(): PlatformTexts {
        return PLATFORM_TEXTS[this.Platform];
    }

    /** Loads the apps again and finds the agent's app. */
    public async Refresh(): Promise<void> {
        try {
            await this.appEngine.Config(true, undefined, this.ProviderToUse);
            this.Message = null;
        } catch (error) {
            LogError('The apps could not be loaded again.', null, error);
            this.Message = 'The apps could not be loaded again.';
        }
        this.findApp();
    }

    /** The messaging app cache of this component's provider. */
    private get appEngine(): MessagingAppEngine {
        return MessagingAppEngine.GetProviderInstance(this.ProviderToUse, MessagingAppEngine) as MessagingAppEngine;
    }

    /** Reads the permissions and the agent's app. */
    private async refreshState(): Promise<void> {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_APPS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanCreate = !!this.AgentID && !!permissions?.CanCreate;
        this.CanUpdate = !!this.AgentID && !!permissions?.CanUpdate;
        try {
            if (this.CanCreate || this.CanUpdate) {
                await this.appEngine.Config(false, undefined, provider);
                if (this.subscriptions.length === 0) {
                    this.subscriptions.push(
                        this.appEngine.Apps$.subscribe(() => this.onAppsUpdated()),
                        this.appEngine.AppAgents$.subscribe(() => this.onAppsUpdated()),
                    );
                }
            }
            this.Message = null;
            this.findApp();
        } catch (error) {
            LogError('The apps could not be loaded.', null, error);
            this.Message = 'The apps could not be loaded.';
        }
        this.cdr.markForCheck();
    }

    /** A good app list update removes the error of an earlier failed load. */
    private onAppsUpdated(): void {
        this.Message = null;
        this.findApp();
    }

    private findApp(): void {
        this.App = this.AgentID && (this.CanCreate || this.CanUpdate) ? this.appEngine.AppForAgent(this.AgentID, this.Platform) : undefined;
        this.cdr.markForCheck();
    }
}
