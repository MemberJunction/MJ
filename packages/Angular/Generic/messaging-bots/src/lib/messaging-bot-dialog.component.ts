import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsCheckLoginOperation,
    MessagingBotsGetSetupInfoOperation,
    MessagingBotsSaveOperation,
    ReadPngImageSize,
    TEAMS_COLOR_ICON_SIZE,
    type MessagingBotFieldError,
    type MessagingBotsCheckLoginOutput,
    type MessagingBotsGetSetupInfoOutput,
    type MessagingBotsSaveOutput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import { DownloadBase64File } from './download-base64-file';
import {
    CheckBotForm,
    EditBotForm,
    EndpointPreview,
    ErrorFor,
    NewBotForm,
    ToSaveInput,
    UnplacedErrors,
    type MessagingBotFormValues,
    type TeamsAppScope,
} from './messaging-bot-form';

interface ScopeOption {
    Value: TeamsAppScope;
    Label: string;
}

/**
 * Adds or edits a Teams bot. With `BotID` it edits that bot; with only `AgentID` it adds the agent's
 * bot; with neither it adds the main bot. After a save it shows the endpoint URL and downloads the app package.
 */
@Component({
    selector: 'mj-messaging-bot-dialog',
    standalone: true,
    imports: [FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-dialog [Visible]="Visible" [Title]="Title" [Width]="640" (Close)="Close()">
      @if (Busy && !SetupInfo) {
        <p class="mb-muted">Loading…</p>
      }
      @if (SetupInfo && !SetupInfo.TeamsEnabled) {
        <div class="mb-warning">Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs first.</div>
      }
      @if (SetupInfo && SetupInfo.MissingPublisherFields.length > 0) {
        <div class="mb-warning">The Teams publisher details are not set, so the app package cannot be built yet. Set them in Communication &gt; Chat Apps.</div>
      }
      @if (Message) {
        <div class="mb-error">{{ Message }}</div>
      }
      @for (error of GeneralErrors; track $index) {
        <div class="mb-error">{{ error.Message }}</div>
      }

      <h4>From Azure</h4>
      <label class="mb-field">Name
        <input type="text" name="Name" [(ngModel)]="Values.Name" />
        @if (FieldError('Name'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Microsoft App ID
        <input type="text" name="AppID" [(ngModel)]="Values.AppID" placeholder="00000000-0000-0000-0000-000000000000" />
        @if (FieldError('AppID'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Tenant ID
        <input type="text" name="TenantID" [(ngModel)]="Values.TenantID"
          [placeholder]="Values.BotID ? 'Leave empty to keep the saved tenant' : 'Tenant GUID, or botframework.com'" />
        @if (FieldError('TenantID'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Client secret
        <input type="password" name="ClientSecret" autocomplete="new-password" [(ngModel)]="Values.ClientSecret"
          [placeholder]="Values.BotID ? 'Leave empty to keep the saved secret' : ''" />
        @if (FieldError('ClientSecret'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <div class="mb-row">
        <button mjButton variant="secondary" size="sm" (click)="Check()" [disabled]="Busy">Check</button>
        @if (CheckResult) {
          <span [class.mb-ok]="CheckResult.Success" [class.mb-error-text]="!CheckResult.Success">{{ CheckResult.Message }}</span>
        }
      </div>

      <h4>Endpoint URL</h4>
      <div class="mb-row">
        <code class="mb-endpoint">{{ EndpointURL ?? 'Teams is not set up in this server' }}</code>
        <button mjButton variant="secondary" size="sm" (click)="CopyEndpoint()" [disabled]="!EndpointURL">Copy</button>
      </div>
      <p class="mb-muted">Paste this URL in the messaging endpoint of the Azure Bot.</p>

      <h4>Teams app</h4>
      <label class="mb-field">Short name
        <input type="text" name="ShortName" [(ngModel)]="Values.ShortName" />
        @if (FieldError('AppSettings.ShortName'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Short description
        <input type="text" name="ShortDescription" [(ngModel)]="Values.ShortDescription" />
        @if (FieldError('AppSettings.ShortDescription'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <label class="mb-field">Full description
        <textarea name="FullDescription" rows="4" [(ngModel)]="Values.FullDescription"></textarea>
        @if (FieldError('AppSettings.FullDescription'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </label>
      <div class="mb-field">Color icon (192×192 PNG)
        <div class="mb-row">
          @if (Values.ColorIconPngBase64) {
            <img class="mb-icon" [src]="'data:image/png;base64,' + Values.ColorIconPngBase64" alt="Color icon" />
          } @else {
            <span class="mb-muted">The MemberJunction icon</span>
          }
          <input type="file" accept="image/png" (change)="OnIconSelected($event)" />
        </div>
        @if (FieldError('AppSettings.ColorIconPngBase64'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </div>
      <div class="mb-field">Where people can use the app
        @for (scope of ScopeOptions; track scope.Value) {
          <label class="mb-check">
            <input type="checkbox" [checked]="Values.Scopes.includes(scope.Value)" (change)="ToggleScope(scope.Value, $event)" />
            {{ scope.Label }}
          </label>
        }
        @if (FieldError('AppSettings.Scopes'); as error) { <span class="mb-field-error">{{ error }}</span> }
      </div>

      <h4>Files</h4>
      <div class="mb-field">
        <label class="mb-check">
          <input type="checkbox" name="SendArtifactFiles" [(ngModel)]="Values.SendArtifactFiles" />
          Send export files
        </label>
        <span class="mb-muted">
          Answers that have an artifact get a button for each export file type, for example Excel, CSV or JSON for data,
          in 1:1 chats and channels. The file is made with
          the MemberJunction permissions of the person who selects a button. It goes to that person's 1:1 chat with the
          bot and is saved to their OneDrive. A change applies with no restart.
        </span>
      </div>

      <mj-dialog-actions>
        @if (SaveResult) {
          <button mjButton variant="primary" (click)="DownloadPackage()" [disabled]="Busy || !CanBuildPackage">Download app package</button>
          <button mjButton variant="secondary" (click)="Close()">Close</button>
        } @else {
          <button mjButton variant="primary" (click)="Save()" [disabled]="Busy">{{ Values.BotID ? 'Save' : 'Publish' }}</button>
          <button mjButton variant="secondary" (click)="Close()">Cancel</button>
        }
      </mj-dialog-actions>
    </mj-dialog>
    `,
    styles: [`
      h4 { margin: var(--mj-space-4) 0 var(--mj-space-2); }
      .mb-field { display: flex; flex-direction: column; gap: var(--mj-space-1); margin-bottom: var(--mj-space-3); }
      .mb-field input[type=text], .mb-field input[type=password], .mb-field textarea {
        padding: var(--mj-space-2); border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-sm); background: var(--mj-bg-surface);
      }
      .mb-row { display: flex; align-items: center; gap: var(--mj-space-2); flex-wrap: wrap; }
      .mb-check { display: flex; align-items: center; gap: var(--mj-space-2); }
      .mb-endpoint { padding: var(--mj-space-2); background: var(--mj-bg-surface-sunken); border-radius: var(--mj-radius-sm); word-break: break-all; }
      .mb-icon { width: 48px; height: 48px; border-radius: var(--mj-radius-sm); }
      .mb-muted { color: var(--mj-text-muted); }
      .mb-ok { color: var(--mj-status-success); }
      .mb-error-text, .mb-field-error { color: var(--mj-status-error); }
      .mb-warning, .mb-error { padding: var(--mj-space-2) var(--mj-space-3); border-radius: var(--mj-radius-sm); margin-bottom: var(--mj-space-3); }
      .mb-warning { border: 1px solid var(--mj-status-warning); }
      .mb-error { border: 1px solid var(--mj-status-error); }
    `],
})
export class MessagingBotDialogComponent extends BaseAngularComponent implements OnInit {
    /** Shows the dialog. Each open loads the bot or the agent again. */
    @Input()
    set Visible(value: boolean) {
        const opening = value && !this._visible;
        this._visible = value;
        if (opening && this.initialized) {
            void this.load();
        }
    }
    get Visible(): boolean {
        return this._visible;
    }
    /** Agent of a new agent bot. Empty, with no `BotID`, adds the main bot. */
    @Input() AgentID: string | null = null;
    /** Bot to edit. */
    @Input() BotID: string | null = null;
    @Output() Saved = new EventEmitter<MessagingBotsSaveOutput>();
    @Output() Closed = new EventEmitter<void>();

    public Values: MessagingBotFormValues = NewBotForm(null, null);
    public Errors: MessagingBotFieldError[] = [];
    public SetupInfo: MessagingBotsGetSetupInfoOutput | null = null;
    public AgentName: string | null = null;
    public CheckResult: MessagingBotsCheckLoginOutput | null = null;
    public SaveResult: MessagingBotsSaveOutput | null = null;
    public Busy = false;
    public Message: string | null = null;
    public readonly ScopeOptions: ScopeOption[] = [
        { Value: 'personal', Label: '1:1 chat' },
        { Value: 'team', Label: 'Teams and channels' },
        { Value: 'groupChat', Label: 'Group chats' },
    ];

    private readonly cdr = inject(ChangeDetectorRef);
    private _visible = false;
    private initialized = false;

    public async ngOnInit(): Promise<void> {
        this.initialized = true;
        if (this._visible) {
            await this.load();
        }
    }

    /** The bot cache of this component's provider. */
    private get botEngine(): MessagingBotEngine {
        return MessagingBotEngine.GetProviderInstance(this.ProviderToUse, MessagingBotEngine) as MessagingBotEngine;
    }

    /** The agent cache of this component's provider. */
    private get agentEngine(): AIEngineBase {
        return AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
    }

    public get Title(): string {
        if (this.Values.BotID) {
            return `Edit ${this.Values.Name}`;
        }
        return this.Values.AgentID ? `Publish ${this.AgentName ?? 'the agent'} to Teams` : 'Add the main Teams bot';
    }

    public get EndpointURL(): string | null {
        return this.SaveResult?.EndpointURL ?? EndpointPreview(this.SetupInfo?.EndpointBaseURL ?? null, this.Values, this.botEngine.Bots, this.AgentName);
    }

    public get CanBuildPackage(): boolean {
        return (this.SetupInfo?.MissingPublisherFields.length ?? 1) === 0;
    }

    /** Errors with no input in the dialog, such as `BotID` and `AgentID`. */
    public get GeneralErrors(): MessagingBotFieldError[] {
        return UnplacedErrors(this.Errors);
    }

    public FieldError(field: string): string | null {
        return ErrorFor(this.Errors, field);
    }

    public ToggleScope(scope: TeamsAppScope, event: Event): void {
        const on = (event.target as HTMLInputElement).checked;
        this.Values.Scopes = on ? [...this.Values.Scopes.filter((value) => value !== scope), scope] : this.Values.Scopes.filter((value) => value !== scope);
    }

    public async OnIconSelected(event: Event): Promise<void> {
        const file = (event.target as HTMLInputElement).files?.[0];
        if (!file) {
            return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const size = ReadPngImageSize(bytes);
        if (size?.Width !== TEAMS_COLOR_ICON_SIZE || size.Height !== TEAMS_COLOR_ICON_SIZE) {
            this.Errors = [...this.Errors.filter((error) => error.Field !== 'AppSettings.ColorIconPngBase64'),
                { Field: 'AppSettings.ColorIconPngBase64', Message: `The color icon must be a ${TEAMS_COLOR_ICON_SIZE}×${TEAMS_COLOR_ICON_SIZE} PNG.` }];
        } else {
            this.Values.ColorIconPngBase64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
            this.Errors = this.Errors.filter((error) => error.Field !== 'AppSettings.ColorIconPngBase64');
        }
        this.cdr.markForCheck();
    }

    public async Check(): Promise<void> {
        await this.run(async () => {
            const result = await new MessagingBotsCheckLoginOperation().Execute(
                { BotID: this.Values.BotID, AppID: this.Values.AppID, TenantID: this.Values.TenantID, ClientSecret: this.Values.ClientSecret },
                { provider: this.ProviderToUse },
            );
            this.CheckResult = result.Success && result.Output ? result.Output : { Success: false, Message: result.ErrorMessage ?? 'The check failed.' };
        });
    }

    public async Save(): Promise<void> {
        this.Message = null;
        this.Errors = CheckBotForm(this.Values, this.botEngine.Bots);
        if (this.Errors.length > 0) {
            this.cdr.markForCheck();
            return;
        }
        await this.run(async () => {
            const result = await new MessagingBotsSaveOperation().Execute(ToSaveInput(this.Values), { provider: this.ProviderToUse });
            if (!result.Success || !result.Output) {
                this.Message = result.ErrorMessage ?? 'The save failed.';
            } else if (!result.Output.Success) {
                this.Errors = result.Output.Errors;
                if (this.Errors.length === 0) {
                    this.Message = 'The save failed.';
                }
            } else {
                this.SaveResult = result.Output;
                this.Values.BotID = result.Output.BotID;
                this.Values.ClientSecret = '';
                await this.botEngine.Config(true, undefined, this.ProviderToUse);
                this.Saved.emit(result.Output);
            }
        });
    }

    public async DownloadPackage(): Promise<void> {
        const botID = this.Values.BotID;
        if (!botID) {
            return;
        }
        await this.run(async () => {
            const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: botID }, { provider: this.ProviderToUse });
            if (result.Success && result.Output) {
                DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
            } else {
                this.Message = result.ErrorMessage ?? 'The app package could not be built.';
            }
        });
    }

    public async CopyEndpoint(): Promise<void> {
        if (this.EndpointURL) {
            await navigator.clipboard.writeText(this.EndpointURL);
        }
    }

    public Close(): void {
        this.Values.ClientSecret = '';
        this.Closed.emit();
    }

    private async load(): Promise<void> {
        this.Values = NewBotForm(null, null);
        this.SetupInfo = null;
        this.AgentName = null;
        this.Errors = [];
        this.CheckResult = null;
        this.SaveResult = null;
        this.Message = null;
        await this.run(async () => {
            await this.botEngine.Config(false, undefined, this.ProviderToUse);
            await this.agentEngine.Config(false, undefined, this.ProviderToUse);
            const setup = await new MessagingBotsGetSetupInfoOperation().Execute({}, { provider: this.ProviderToUse });
            this.SetupInfo = setup.Success && setup.Output ? setup.Output : null;
            if (!this.SetupInfo) {
                this.Message = setup.ErrorMessage ?? 'Could not read the Teams setup.';
            }
            const bot = this.BotID ? this.botEngine.Bots.find((candidate) => UUIDsEqual(candidate.ID, this.BotID)) : undefined;
            const agentID = bot?.AgentID ?? this.AgentID;
            const agent = agentID ? this.agentEngine.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID)) : undefined;
            this.AgentName = agent?.Name ?? null;
            this.Values = bot
                ? EditBotForm(bot)
                : NewBotForm(agent ? { ID: agent.ID, Name: agent.Name, Description: agent.Description, LogoURL: agent.LogoURL } : null, this.SetupInfo?.PublisherDetails?.DefaultTenantID);
        });
    }

    /** Runs one action with the busy flag on, and shows a thrown error. */
    private async run(action: () => Promise<void>): Promise<void> {
        this.Busy = true;
        this.cdr.markForCheck();
        try {
            await action();
        } catch (error) {
            this.Message = error instanceof Error ? error.message : String(error);
        } finally {
            this.Busy = false;
            this.cdr.markForCheck();
        }
    }
}
