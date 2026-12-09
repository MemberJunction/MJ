import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import type { MessagingBotFieldError, MessagingBotsGetSlackManifestOutput } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJSwitchComponent } from '@memberjunction/ng-ui-components';
import type { AgentIconView } from './agent-icon-view';
import { DownloadAgentIcon, FetchSlackManifest } from './bot-actions';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { MessagingBotAppFieldsComponent } from './messaging-bot-app-fields.component';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import type { MessagingBotFormValues } from './messaging-bot-form';
import { SlackAppTextsValid } from './publish-steps';
import { KeepManifestPath, SlackManifestLoader } from './slack-manifest-loader';

let nextSlackStepID = 0;

/**
 * Step 2 of the Slack add panel: the app texts, the connection kind (Request URL or Socket Mode), and the
 * buttons that make the Slack app from its manifest. The manifest is made when the step shows and after each
 * edit, so **Create in Slack** is a link and **Copy manifest** copies at once. Edits `Values` in place, and keeps
 * the path of the used manifest in `Values.ManifestPath` for the save. Emits `ValuesChange` with the field name after each edit.
 */
@Component({
    selector: 'mj-messaging-bot-slack-app-step',
    standalone: true,
    imports: [FormsModule, MJButtonDirective, MJSwitchComponent, MessagingBotAppFieldsComponent, MessagingBotIconComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <section class="bp-card bp-card-sunken sa-preview" aria-label="Preview">
      @if (IconSrc) {
        <img class="sa-preview-icon" [src]="IconSrc" alt="" />
      } @else {
        <mj-messaging-bot-icon [View]="View" [Size]="56" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
      }
      <div class="bp-grow">
        <div class="sa-eyebrow">How Slack shows it</div>
        <div class="sa-preview-name">{{ Values.ShortName.trim() || Values.Name }}</div>
        <div class="bp-small sa-muted">{{ Values.ShortDescription }}</div>
      </div>
    </section>

    <mj-messaging-bot-app-fields Platform="Slack" [Values]="Values" [Errors]="Errors" [Disabled]="Disabled"
      (ValuesChange)="OnInput($event)"></mj-messaging-bot-app-fields>

    <section class="bp-card bp-switch-row">
      <div class="bp-grow">
        <div class="sa-strong" [id]="Id('files')">Send export files</div>
        <p class="bp-lede bp-small" [id]="Id('files') + '-text'">
          Answers that have an artifact get Excel, CSV or JSON buttons. The file is made with the MJ permissions of the
          person who selects a button.
        </p>
      </div>
      <mj-switch [AriaLabelledBy]="Id('files')" [AriaDescribedBy]="Id('files') + '-text'" [Disabled]="Disabled"
        [(ngModel)]="Values.SendArtifactFiles" (ngModelChange)="OnInput('AppSettings.SendArtifactFiles')"></mj-switch>
    </section>

    <fieldset class="sa-connection">
      <legend class="bp-label">Connection</legend>
      <label class="sa-choice" [class.sa-chosen]="!Values.SocketMode">
        <input type="radio" [name]="Id('connection')" [checked]="!Values.SocketMode" [disabled]="Disabled" (change)="SetSocketMode(false)" />
        <span><span class="sa-strong">Request URL</span><span class="sa-desc">MJAPI needs a public HTTPS address.</span></span>
      </label>
      <label class="sa-choice" [class.sa-chosen]="Values.SocketMode">
        <input type="radio" [name]="Id('connection')" [checked]="Values.SocketMode" [disabled]="Disabled" (change)="SetSocketMode(true)" />
        <span><span class="sa-strong">Socket Mode</span><span class="sa-desc">No public address. Needs an app-level token.</span></span>
      </label>
    </fieldset>

    <section class="bp-card bp-card-sunken">
      <h3 class="bp-h2">In Slack</h3>
      <div class="bp-row">
        <a mjButton variant="primary" [Disabled]="!Manifest || Disabled" [attr.href]="Manifest?.CreateAppURL ?? null"
          target="_blank" rel="noopener" (click)="UseManifest()">
          <i class="fa-brands fa-slack" aria-hidden="true"></i> Create in Slack
        </a>
        <button mjButton variant="secondary" [disabled]="!Manifest || Disabled" (click)="CopyManifest()">Copy manifest</button>
        <button mjButton variant="secondary" [disabled]="Working" (click)="DownloadIcon()">Download icon</button>
      </div>
      @if (ManifestError) {
        <span class="bp-small bp-fail" role="alert">{{ ManifestError }}</span>
      }
      <span class="bp-small" role="status" [class.bp-fail]="StatusIsError">{{ Status || (ManifestError ? '' : ManifestStatus) }}</span>
      <ol class="sa-steps">
        <li>Pick the workspace and select <strong>Create</strong>.</li>
        <li>Select <strong>Install to Workspace</strong>.</li>
        <li>In <strong>Basic Information &gt; Display Information</strong>, upload the icon.</li>
        @if (Values.SocketMode) {
          <li>Make an app-level token with the scope <code>connections:write</code>.</li>
        }
      </ol>
    </section>
    `,
    styles: [
        BOT_PANEL_STYLES,
        `
      :host { display: flex; flex-direction: column; gap: var(--mj-space-4); }
      .sa-strong { display: block; font-weight: var(--mj-font-semibold); }
      .sa-muted { color: var(--mj-text-secondary); }
      .sa-preview { flex-direction: row; align-items: center; gap: var(--mj-space-3-5); }
      .sa-preview-icon { width: 56px; height: 56px; border-radius: var(--mj-radius-lg); flex-shrink: 0; object-fit: contain; }
      .sa-eyebrow {
        font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold); letter-spacing: 0.06em;
        text-transform: uppercase; color: var(--mj-text-muted);
      }
      .sa-preview-name { font-weight: var(--mj-font-bold); font-size: var(--mj-text-base); }
      .sa-connection { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--mj-space-2); }
      .sa-choice {
        display: flex; align-items: center; gap: var(--mj-space-3); padding: var(--mj-space-3) var(--mj-space-3-5);
        border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-lg); cursor: pointer;
      }
      .sa-choice:focus-within { outline: 2px solid var(--mj-border-focus); outline-offset: 2px; }
      .sa-choice input { width: 18px; height: 18px; margin: 0; flex-shrink: 0; accent-color: var(--mj-brand-primary); }
      .sa-chosen { border-color: var(--mj-brand-primary); background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface)); }
      .sa-desc { display: block; font-size: var(--mj-text-sm); color: var(--mj-text-muted); }
      .sa-steps { margin: 0; padding-left: var(--mj-space-5); display: flex; flex-direction: column; gap: var(--mj-space-2); color: var(--mj-text-secondary); }
      .sa-steps strong { color: var(--mj-text-primary); }
    `,
    ],
})
export class MessagingBotSlackAppStepComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /** The form values. The fields edit this object in place. */
    @Input() Values!: MessagingBotFormValues;
    @Input() Errors: readonly MessagingBotFieldError[] = [];
    @Input() View!: AgentIconView;
    /** Image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    /** The image of the app icon, when it is loaded. */
    @Input() IconSrc: string | null = null;
    @Input() Disabled = false;
    /** Emits the name of the edited field. */
    @Output() ValuesChange = new EventEmitter<string>();

    public Working = false;
    public Status = '';
    public StatusIsError = false;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-slack-app-step-${nextSlackStepID++}`;
    private readonly manifests = new SlackManifestLoader(
        (input) => FetchSlackManifest(this.ProviderToUse, input),
        () => this.onManifestAnswer(),
    );

    public ngOnInit(): void {
        this.manifests.Request(this.Values);
    }

    public ngOnDestroy(): void {
        this.manifests.Dispose();
    }

    /** The manifest of the current values, or null until the server makes it. */
    public get Manifest(): MessagingBotsGetSlackManifestOutput | null {
        return this.manifests.Ready(this.Values);
    }

    /** The error of the manifest of the current values. */
    public get ManifestError(): string | null {
        return this.manifests.ErrorFor(this.Values);
    }

    /** Says that the manifest is being made. */
    public get ManifestStatus(): string {
        return this.TextsValid && !this.Manifest ? 'Making the manifest…' : '';
    }

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    public get TextsValid(): boolean {
        return SlackAppTextsValid(this.Values);
    }

    public OnInput(field: string): void {
        this.Status = '';
        this.manifests.RequestSoon(this.Values);
        this.ValuesChange.emit(field);
        this.cdr.markForCheck();
    }

    public SetSocketMode(on: boolean): void {
        this.Values.SocketMode = on;
        this.OnInput('AppSettings.SocketMode');
    }

    /** Keeps the path of the shown manifest for the save. Runs when the user opens or copies the manifest. */
    public UseManifest(): void {
        KeepManifestPath(this.Values, this.Manifest);
    }

    /** Copies the manifest JSON. The write starts in the click handler, so the browser allows it. */
    public CopyManifest(): void {
        const manifest = this.Manifest;
        if (!manifest) {
            return;
        }
        this.UseManifest();
        navigator.clipboard.writeText(manifest.ManifestJSON).then(
            () => this.showStatus('Copied the manifest.', false),
            (error: unknown) => {
                LogError('The manifest could not be copied.', null, error);
                this.showStatus('The manifest could not be copied.', true);
            },
        );
    }

    /** Downloads the 512 px app icon. */
    public async DownloadIcon(): Promise<void> {
        await this.run(async () => {
            const message = await DownloadAgentIcon(this.ProviderToUse, this.Values.AgentID, this.Values.ShortName.trim() || this.Values.Name);
            return message ? { Text: message, IsError: true } : { Text: 'Downloaded the icon.', IsError: false };
        });
    }

    /** Keeps the path of a manifest for the current values when it arrives, so a link opened in a new tab saves too. */
    private onManifestAnswer(): void {
        KeepManifestPath(this.Values, this.Manifest);
        this.cdr.markForCheck();
    }

    private showStatus(text: string, isError: boolean): void {
        this.Status = text;
        this.StatusIsError = isError;
        this.cdr.markForCheck();
    }

    /** Runs one action with the working flag on and shows its result. */
    private async run(action: () => Promise<{ Text: string; IsError: boolean }>): Promise<void> {
        this.Working = true;
        this.Status = '';
        this.cdr.markForCheck();
        try {
            const result = await action();
            this.Status = result.Text;
            this.StatusIsError = result.IsError;
        } catch (error) {
            LogError('The Slack app action failed.', null, error);
            this.Status = 'The action failed.';
            this.StatusIsError = true;
        } finally {
            this.Working = false;
            this.cdr.markForCheck();
        }
    }
}
