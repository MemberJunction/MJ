import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit, inject } from '@angular/core';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { Subscription } from 'rxjs';
import { DownloadBase64File } from './download-base64-file';
import { MessagingBotDialogComponent } from './messaging-bot-dialog.component';

/**
 * The agent form button. Opens the publish dialog for an agent with no Teams bot. For an agent with
 * a bot it shows "In Teams" and downloads the app package. A new bot needs create permission; an existing
 * bot needs update permission.
 */
@Component({
    selector: 'mj-publish-to-teams-button',
    standalone: true,
    imports: [MJButtonDirective, MessagingBotDialogComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (Bot) {
      @if (CanUpdate) {
        <span class="mb-in-teams"><i class="fa-brands fa-microsoft"></i> In Teams</span>
        <button mjButton size="lg" (click)="DownloadPackage()" [disabled]="Busy" title="Download the Teams app package">
          <i class="fa-solid fa-download"></i> Download app package
        </button>
      }
    } @else if (CanCreate) {
      <button mjButton size="lg" (click)="DialogVisible = true" title="Publish this agent as its own Teams app">
        <i class="fa-brands fa-microsoft"></i> Publish to Teams
      </button>
    }
    @if (Message) { <span class="mb-error-text">{{ Message }}</span> }
    @if (CanCreate || CanUpdate) {
      <mj-messaging-bot-dialog [Provider]="Provider" [AgentID]="AgentID" [Visible]="DialogVisible"
        (Saved)="Refresh()" (Closed)="DialogVisible = false"></mj-messaging-bot-dialog>
    }
    `,
    styles: [`
      :host { display: contents; }
      .mb-in-teams { display: inline-flex; align-items: center; gap: var(--mj-space-1); color: var(--mj-status-success); }
      .mb-error-text { color: var(--mj-status-error); }
    `],
})
export class PublishToTeamsButtonComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /** The agent of the button. */
    @Input()
    set AgentID(value: string | null) {
        const changed = value !== this._agentID;
        this._agentID = value;
        if (changed && this.initialized) {
            void this.refreshState();
        }
    }
    get AgentID(): string | null {
        return this._agentID;
    }

    public Bot: MJMessagingBotEntityExtended | undefined;
    /** True when the user can add a bot. */
    public CanCreate = false;
    /** True when the user can change a bot and build its app package. */
    public CanUpdate = false;
    public DialogVisible = false;
    public Busy = false;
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

    public async Refresh(): Promise<void> {
        await this.botEngine.Config(true, undefined, this.ProviderToUse);
        this.findBot();
    }

    public async DownloadPackage(): Promise<void> {
        const bot = this.Bot;
        if (!bot) {
            return;
        }
        this.Busy = true;
        this.Message = null;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: bot.ID }, { provider: this.ProviderToUse });
            if (result.Success && result.Output) {
                DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
            } else {
                this.Message = result.ErrorMessage ?? 'The app package could not be built.';
            }
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        } finally {
            this.Busy = false;
            this.cdr.markForCheck();
        }
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** Reads the permissions and the agent's bot. */
    private async refreshState(): Promise<void> {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanCreate = !!this.AgentID && !!permissions?.CanCreate;
        this.CanUpdate = !!this.AgentID && !!permissions?.CanUpdate;
        try {
            if (this.CanCreate || this.CanUpdate) {
                await this.botEngine.Config(false, undefined, provider);
                this.subscription ??= this.botEngine.Bots$.subscribe(() => this.findBot());
            }
            this.findBot();
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        }
        this.cdr.markForCheck();
    }

    private findBot(): void {
        this.Bot = this.AgentID && (this.CanCreate || this.CanUpdate) ? this.botEngine.BotForAgent(this.AgentID, 'Teams') : undefined;
        this.cdr.markForCheck();
    }
}
