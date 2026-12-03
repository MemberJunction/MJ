import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, inject } from '@angular/core';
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
 * a bot it shows "In Teams" and downloads the app package. Hidden when the user cannot create bots.
 */
@Component({
    selector: 'mj-publish-to-teams-button',
    standalone: true,
    imports: [MJButtonDirective, MessagingBotDialogComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @if (CanPublish) {
      @if (Bot) {
        <span class="mb-in-teams"><i class="fa-brands fa-microsoft"></i> In Teams</span>
        <button mjButton size="lg" (click)="DownloadPackage()" [disabled]="Busy" title="Download the Teams app package">
          <i class="fa-solid fa-download"></i> Download app package
        </button>
      } @else {
        <button mjButton size="lg" (click)="DialogVisible = true" title="Publish this agent as its own Teams app">
          <i class="fa-brands fa-microsoft"></i> Publish to Teams
        </button>
      }
      @if (Message) { <span class="mb-error-text">{{ Message }}</span> }
      <mj-messaging-bot-dialog [Visible]="DialogVisible" [AgentID]="AgentID" [Provider]="Provider"
        (Saved)="Refresh()" (Closed)="DialogVisible = false"></mj-messaging-bot-dialog>
    }
    `,
    styles: [`
      :host { display: contents; }
      .mb-in-teams { display: inline-flex; align-items: center; gap: var(--mj-space-1); color: var(--mj-status-success); }
      .mb-error-text { color: var(--mj-status-error); }
    `],
})
export class PublishToTeamsButtonComponent extends BaseAngularComponent implements OnChanges, OnDestroy {
    @Input() AgentID: string | null = null;

    public Bot: MJMessagingBotEntityExtended | undefined;
    public CanPublish = false;
    public DialogVisible = false;
    public Busy = false;
    public Message: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);
    private subscription: Subscription | null = null;

    public async ngOnChanges(): Promise<void> {
        const provider = this.ProviderToUse;
        const permissions = provider.EntityByName(MESSAGING_BOTS_ENTITY)?.GetUserPermisions(provider.CurrentUser);
        this.CanPublish = !!this.AgentID && !!permissions && (permissions.CanCreate || permissions.CanUpdate);
        if (this.CanPublish) {
            await MessagingBotEngine.Instance.Config(false, undefined, provider);
            this.subscription ??= MessagingBotEngine.Instance.Bots$.subscribe(() => this.findBot());
            this.findBot();
        }
        this.cdr.markForCheck();
    }

    public ngOnDestroy(): void {
        this.subscription?.unsubscribe();
    }

    public async Refresh(): Promise<void> {
        await MessagingBotEngine.Instance.Config(true, undefined, this.ProviderToUse);
        this.findBot();
    }

    public async DownloadPackage(): Promise<void> {
        if (!this.Bot) {
            return;
        }
        this.Busy = true;
        this.Message = null;
        this.cdr.markForCheck();
        const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: this.Bot.ID }, { provider: this.ProviderToUse });
        if (result.Success && result.Output) {
            DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
        } else {
            this.Message = result.ErrorMessage ?? 'The app package could not be built.';
        }
        this.Busy = false;
        this.cdr.markForCheck();
    }

    private findBot(): void {
        this.Bot = this.AgentID ? MessagingBotEngine.Instance.BotForAgent(this.AgentID, 'Teams') : undefined;
        this.cdr.markForCheck();
    }
}
