import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { LogError } from '@memberjunction/core';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME, type MessagingAppsPlatform } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective } from '@memberjunction/ng-ui-components';
import { DownloadTeamsAppPackage } from './app-actions';
import { EndpointPath, SavedAppHeading } from './app-panel-view';
import { APP_PANEL_STYLES } from './app-panel.styles';
import { SlackAppPageURL, type AppRowState } from './app-row-view';
import { NormalizePlatform, STATE_LABELS } from './platform-texts';

/**
 * Step 4 of the add panel: the state of the new app. Teams: the Teams app download and how to add the app to Teams.
 * Slack: a link to the app in Slack.
 */
@Component({
    selector: 'mj-messaging-app-install-step',
    standalone: true,
    imports: [MJButtonDirective, MJAlertComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <div class="is-head">
      <span class="is-icon" [class.is-icon-bad]="State === 'Failed'" aria-hidden="true">
        <i class="fa-solid" [class.fa-check]="State !== 'Failed'" [class.fa-triangle-exclamation]="State === 'Failed'"></i>
      </span>
      <h3 class="is-title">{{ Heading }}</h3>
      <p class="mp-muted is-text">{{ Lede }}</p>
      <div class="mp-row is-center">
        <span class="mp-chip" [class]="'mp-chip-' + State">{{ StateLabel }}</span>
        @if (Path; as path) { <code class="mp-code is-path">{{ path }}</code> }
      </div>
    </div>
    @if (Reason; as reason) {
      <mj-alert Variant="error" [Message]="reason"></mj-alert>
    }

    @if (IsSlack) {
      <div class="mp-row is-center">
        <button mjButton variant="primary" [disabled]="!ExternalAppID" (click)="OpenInSlack()">
          <i class="fa-brands fa-slack" aria-hidden="true"></i> Open in Slack
        </button>
      </div>
    } @else {
    <section class="mp-card mp-card-sunken is-package">
      <span class="is-package-icon" aria-hidden="true"><i class="fa-solid fa-download"></i></span>
      <div class="mp-grow">
        <div class="is-strong">Teams app</div>
        <div class="mp-muted mp-small">A zip file to upload to Teams</div>
      </div>
      <button mjButton variant="primary" [disabled]="Downloading || PublisherMissing || !AppID" (click)="Download()">
        {{ Downloading ? 'Building…' : 'Download Teams app' }}
      </button>
    </section>
    @if (DownloadMessage; as message) {
      <mj-alert Variant="error" [Message]="message"></mj-alert>
    }
    @if (PublisherMissing) {
      <mj-alert Variant="warning" Message="Complete the App listing to build the Teams app.">
        <button mjButton variant="secondary" size="sm" actions (click)="OpenPublisher.emit()">Complete the App listing</button>
      </mj-alert>
    }

    <section>
      <h3 class="mp-h2">Add it to Teams</h3>
      <ol class="is-steps">
        <li><span class="is-num" aria-hidden="true">1</span><span>In Teams, open <strong>Apps › Manage your apps › Upload an app</strong>.</span></li>
        <li><span class="is-num" aria-hidden="true">2</span><span>Select <strong>Upload a custom app</strong> and choose the zip file. To give it to everyone, select <strong>Submit an app to your org</strong>. A Teams admin then approves it.</span></li>
        <li><span class="is-num" aria-hidden="true">3</span><span>Open the app and say hi.</span></li>
      </ol>
    </section>

    <mj-alert Variant="info" Size="sm" Role=""
      Message="If you change the name, the descriptions or the icon later, download the Teams app again and upload the new version to Teams."></mj-alert>
    }
    `,
    styles: [
        APP_PANEL_STYLES,
        `
      :host { display: flex; flex-direction: column; gap: var(--mj-space-5); }
      .is-head { display: flex; flex-direction: column; align-items: center; text-align: center; gap: var(--mj-space-2); }
      .is-icon {
        width: 56px; height: 56px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
        font-size: var(--mj-text-2xl); background: var(--mj-status-success-bg); color: var(--mj-status-success-text);
      }
      .is-icon-bad { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
      .is-title { margin: var(--mj-space-1) 0 0; font-size: var(--mj-text-xl); font-weight: var(--mj-font-bold); }
      .is-text { margin: 0; max-width: 440px; }
      .is-center { justify-content: center; }
      .is-path { flex: 0 1 auto; color: var(--mj-text-secondary); }
      .is-strong { font-weight: var(--mj-font-semibold); }
      .is-package { flex-direction: row; align-items: center; gap: var(--mj-space-3-5); }
      .is-package-icon {
        width: 44px; height: 44px; flex-shrink: 0; border-radius: var(--mj-radius-md); display: flex; align-items: center; justify-content: center;
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface)); color: var(--mj-brand-primary);
      }
      .is-steps { margin: var(--mj-space-2-5) 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--mj-space-3); color: var(--mj-text-secondary); }
      .is-steps li { display: flex; gap: var(--mj-space-3); }
      .is-steps strong { color: var(--mj-text-primary); }
      .is-num {
        width: 24px; height: 24px; flex-shrink: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center;
        background: var(--mj-bg-surface-sunken); color: var(--mj-text-primary); font-size: var(--mj-text-xs); font-weight: var(--mj-font-bold);
      }
    `,
    ],
})
export class MessagingAppInstallStepComponent extends BaseAngularComponent {
    private _platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME;

    @Input()
    set Platform(value: MessagingAppsPlatform) {
        this._platform = NormalizePlatform(value);
    }
    get Platform(): MessagingAppsPlatform {
        return this._platform;
    }

    /** The External App ID of a Slack app, for the link to the app in Slack. */
    @Input() ExternalAppID = '';
    /** The name of the added agent or the All agents app. */
    @Input() Name = '';
    /** The saved MessagingApp ID. */
    @Input() AppID: string | null = null;
    @Input() EndpointURL: string | null = null;
    @Input() State: AppRowState = 'Active';
    /** Why the app is not running. */
    @Input() Reason: string | null = null;
    /** True when the App listing is not complete, so the Teams app cannot be built. */
    @Input() PublisherMissing = false;
    /** Asks the parent to open the App listing. */
    @Output() OpenPublisher = new EventEmitter<void>();

    public Downloading = false;
    public DownloadMessage: string | null = null;

    private readonly cdr = inject(ChangeDetectorRef);

    public get IsSlack(): boolean {
        return this.Platform === SLACK_PROVIDER_NAME;
    }

    public get Heading(): string {
        return SavedAppHeading(this.Name, this.State);
    }

    public get Lede(): string {
        if (this.IsSlack) {
            return this.State === 'Running' ? 'MJAPI started the app with no restart. People can chat with it in Slack.' : 'People can chat with it in Slack when it runs.';
        }
        return this.State === 'Running' ? 'MJAPI started the app with no restart. Now add it to Teams.' : 'Now add it to Teams.';
    }

    /** Opens the page of the app in Slack in a new tab. */
    public OpenInSlack(): void {
        if (this.ExternalAppID) {
            window.open(SlackAppPageURL(this.ExternalAppID), '_blank', 'noopener');
        }
    }

    public get StateLabel(): string {
        return STATE_LABELS[this.State];
    }

    public get Path(): string | null {
        return EndpointPath(this.EndpointURL);
    }

    /** Builds the Teams app and downloads it. */
    public async Download(): Promise<void> {
        const appID = this.AppID;
        if (!appID || this.Downloading) {
            return;
        }
        this.Downloading = true;
        this.DownloadMessage = null;
        this.cdr.markForCheck();
        try {
            this.DownloadMessage = await DownloadTeamsAppPackage(this.ProviderToUse, appID);
        } catch (error) {
            LogError('The Teams app package could not be built.', null, error);
            this.DownloadMessage = 'The Teams app could not be built.';
        } finally {
            this.Downloading = false;
            this.cdr.markForCheck();
        }
    }
}
