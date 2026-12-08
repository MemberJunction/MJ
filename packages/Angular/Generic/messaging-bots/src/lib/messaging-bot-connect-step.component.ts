import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import {
    IsSlackAppID,
    MessagingBotsCheckLoginOperation,
    SLACK_BOT_TOKEN_PREFIX,
    type MessagingBotFieldError,
    type MessagingBotsCheckLoginInput,
    type MessagingBotsCheckLoginOutput,
    type MessagingBotsPlatform,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { AgentIconView } from './agent-icon-view';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { MessagingBotIconComponent } from './messaging-bot-icon.component';
import { ErrorFor, type MessagingBotFormValues } from './messaging-bot-form';
import { TeamsLoginValid } from './publish-steps';

/** The login fields of the connect step. */
type LoginField = 'AppID' | 'TenantID' | 'ClientSecret' | 'SigningSecret' | 'BotToken' | 'AppToken';

/** A Slack login field with its label and where Slack shows it. */
interface SlackLoginFieldView {
    Field: 'AppID' | 'SigningSecret' | 'BotToken' | 'AppToken';
    Label: string;
    Hint: string;
    Secret: boolean;
}

/** The Slack login fields. The app-level token shows only with Socket Mode. */
const SLACK_LOGIN_FIELDS: readonly SlackLoginFieldView[] = [
    { Field: 'AppID', Label: 'App ID', Hint: 'In Basic Information > App Credentials.', Secret: false },
    { Field: 'SigningSecret', Label: 'Signing Secret', Hint: 'In Basic Information > App Credentials.', Secret: true },
    { Field: 'BotToken', Label: 'Bot User OAuth Token', Hint: 'In OAuth & Permissions. It starts with xoxb-.', Secret: true },
    { Field: 'AppToken', Label: 'App-level token', Hint: 'In Basic Information > App-Level Tokens. It starts with xapp-.', Secret: true },
];

const AZURE_BOT_CREATE_URL = 'https://portal.azure.com/#create/Microsoft.AzureBot';

let nextConnectStepID = 0;

/**
 * The connect step of the add panel. Teams (step 2): the Azure steps with the messaging endpoint, the App ID,
 * tenant and client secret fields. Slack (step 3): the App ID, signing secret, bot token and, with Socket Mode,
 * the app-level token. Both have a login check. Edits `Values` in place and emits `ValuesChange` with the field name after each edit.
 */
@Component({
    selector: 'mj-messaging-bot-connect-step',
    standalone: true,
    imports: [FormsModule, NgTemplateOutlet, MJButtonDirective, MessagingBotIconComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <div class="bp-row cs-chosen-row">
      <mj-messaging-bot-icon [View]="View" [Size]="36" [MJIconSrc]="MJIconSrc"></mj-messaging-bot-icon>
      <div class="bp-grow">
        <div class="cs-strong">{{ Name }}</div>
        <div class="bp-muted bp-small">{{ Platform === 'Slack' ? 'Connect it to its Slack app' : 'Connect it to its own Azure Bot' }}</div>
      </div>
      <button mjButton variant="flat" size="sm" (click)="ChangeAgent.emit()">Change</button>
    </div>

    @if (Platform === 'Slack') {
    <section class="cs-login">
      <h3 class="bp-h2">Paste the login from Slack</h3>
      @for (item of SlackFields; track item.Field) {
        <div class="bp-field">
          <label class="bp-label" [for]="Id(item.Field)">{{ item.Label }}</label>
          <input class="mj-input bp-input" [class.bp-mono]="!item.Secret" [type]="item.Secret ? 'password' : 'text'" autocomplete="off" spellcheck="false"
            [id]="Id(item.Field)" [(ngModel)]="Values[item.Field]" (ngModelChange)="OnLoginInput(item.Field)"
            [attr.aria-invalid]="LoginError(item.Field) ? true : null" [attr.aria-describedby]="DescribedBy(item.Field)" />
          <span class="bp-hint" [id]="Id(item.Field) + '-hint'">{{ item.Hint }}</span>
          @if (LoginError(item.Field); as error) { <span class="bp-error" [id]="Id(item.Field) + '-error'">{{ error }}</span> }
        </div>
      }
      <span class="bp-hint">Saved as an encrypted credential. MJ never shows the secrets again.</span>
      <ng-container *ngTemplateOutlet="check"></ng-container>
    </section>
    } @else {
    <section class="bp-card bp-card-sunken">
      <div class="bp-row">
        <h3 class="bp-h2 bp-grow">In Azure</h3>
        <a class="bp-small cs-link" [href]="AzureBotURL" target="_blank" rel="noopener">
          Open the Azure portal <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i><span class="bp-sr"> (opens in a new tab)</span>
        </a>
      </div>
      <ol class="cs-azure">
        <li>Create an Azure Bot. Use <strong>Single Tenant</strong>.</li>
        <li>Set its messaging endpoint to this URL:
          <div class="bp-copy cs-endpoint">
            <code>{{ EndpointURL ?? 'Teams is not set up in this server' }}</code>
            <button mjButton variant="icon" size="sm" aria-label="Copy the messaging endpoint" [disabled]="!EndpointURL" (click)="CopyEndpoint()">
              <i class="fa-regular fa-copy" aria-hidden="true"></i>
            </button>
          </div>
          <span class="bp-sr" role="status">{{ CopyStatus }}</span>
        </li>
        <li>Turn on the Teams channel.</li>
        <li>Make a client secret for the app registration of the Azure Bot.</li>
      </ol>
    </section>

    <section class="cs-login">
      <h3 class="bp-h2">Paste the login</h3>
      <div class="bp-field">
        <label class="bp-label" [for]="Id('AppID')">Microsoft App ID</label>
        <input class="mj-input bp-input bp-mono" type="text" autocomplete="off" spellcheck="false" [id]="Id('AppID')"
          [(ngModel)]="Values.AppID" (ngModelChange)="OnLoginInput('AppID')"
          [attr.aria-invalid]="LoginError('AppID') ? true : null" [attr.aria-describedby]="LoginError('AppID') ? Id('AppID') + '-error' : null" />
        @if (LoginError('AppID'); as error) { <span class="bp-error" [id]="Id('AppID') + '-error'">{{ error }}</span> }
      </div>
      <div class="bp-field">
        <label class="bp-label" [for]="Id('TenantID')">Tenant ID</label>
        <input class="mj-input bp-input bp-mono" type="text" autocomplete="off" spellcheck="false" [id]="Id('TenantID')"
          [(ngModel)]="Values.TenantID" (ngModelChange)="OnLoginInput('TenantID')"
          [attr.aria-invalid]="LoginError('TenantID') ? true : null" [attr.aria-describedby]="DescribedBy('TenantID')" />
        <span class="bp-hint" [id]="Id('TenantID') + '-hint'">{{ TenantHint }}</span>
        @if (LoginError('TenantID'); as error) { <span class="bp-error" [id]="Id('TenantID') + '-error'">{{ error }}</span> }
      </div>
      <div class="bp-field">
        <label class="bp-label" [for]="Id('ClientSecret')">Client secret</label>
        <input class="mj-input bp-input" type="password" autocomplete="off" [id]="Id('ClientSecret')"
          [(ngModel)]="Values.ClientSecret" (ngModelChange)="OnLoginInput('ClientSecret')"
          [attr.aria-invalid]="LoginError('ClientSecret') ? true : null" [attr.aria-describedby]="DescribedBy('ClientSecret')" />
        <span class="bp-hint" [id]="Id('ClientSecret') + '-hint'">Saved as an encrypted credential. MJ never shows it again.</span>
        @if (LoginError('ClientSecret'); as error) { <span class="bp-error" [id]="Id('ClientSecret') + '-error'">{{ error }}</span> }
      </div>
      <ng-container *ngTemplateOutlet="check"></ng-container>
    </section>
    }

    <ng-template #check>
      <div class="bp-row">
        <button mjButton variant="secondary" [disabled]="!LoginFilled || Checking" (click)="CheckLogin()">
          {{ Checking ? 'Checking…' : 'Check login' }}
        </button>
        <span role="status">
          @if (CheckResult; as check) {
            @if (check.Success) {
              <span class="bp-ok"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>{{ CheckOKText }}</span>
            } @else {
              <span class="bp-fail"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>{{ check.Message }}</span>
            }
          }
        </span>
      </div>
    </ng-template>
    `,
    styles: [
        BOT_PANEL_STYLES,
        `
      :host { display: flex; flex-direction: column; gap: var(--mj-space-4); }
      .cs-strong { font-weight: var(--mj-font-semibold); }
      .cs-link { color: var(--mj-text-link); font-weight: var(--mj-font-semibold); }
      .cs-azure { margin: 0; padding-left: var(--mj-space-5); display: flex; flex-direction: column; gap: var(--mj-space-2); color: var(--mj-text-secondary); }
      .cs-azure strong { color: var(--mj-text-primary); }
      .cs-endpoint { margin-top: var(--mj-space-1-5); }
      .cs-login { display: flex; flex-direction: column; gap: var(--mj-space-3); }
    `,
    ],
})
export class MessagingBotConnectStepComponent extends BaseAngularComponent {
    @Input() Platform: MessagingBotsPlatform = 'Teams';
    /** The form values. The fields edit this object in place. */
    @Input()
    set Values(value: MessagingBotFormValues) {
        this._values = value;
        this.CheckResult = null;
    }
    get Values(): MessagingBotFormValues {
        return this._values;
    }
    @Input() Errors: readonly MessagingBotFieldError[] = [];
    /** The name of the agent or the All agents app. */
    @Input() Name = '';
    @Input() View!: AgentIconView;
    /** Image of the MJ icon, for the All agents app. */
    @Input() MJIconSrc: string | null = null;
    /** The messaging endpoint the app will get. Null when Teams is off in the server. */
    @Input() EndpointURL: string | null = null;
    @Input() TenantHint = '';
    /** Asks the parent to go back to the agent choice. */
    @Output() ChangeAgent = new EventEmitter<void>();
    /** Emits the name of the edited field. */
    @Output() ValuesChange = new EventEmitter<LoginField>();

    public readonly AzureBotURL = AZURE_BOT_CREATE_URL;
    public Checking = false;
    public CheckResult: MessagingBotsCheckLoginOutput | null = null;
    public CopyStatus = '';

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-bot-connect-${nextConnectStepID++}`;
    private _values!: MessagingBotFormValues;
    private checkCounter = 0;

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    /** The Slack login fields to show. */
    public get SlackFields(): readonly SlackLoginFieldView[] {
        return SLACK_LOGIN_FIELDS.filter((item) => item.Field !== 'AppToken' || this.Values.SocketMode);
    }

    public get CheckOKText(): string {
        return this.Platform === 'Slack' ? 'Login works. Slack accepted the token for this app.' : 'Login works. Azure accepted the app ID and secret.';
    }

    /** True when the fields that the login check uses are typed. */
    public get LoginFilled(): boolean {
        if (this.Platform === 'Slack') {
            return IsSlackAppID(this.Values.AppID) && this.Values.BotToken.trim().startsWith(SLACK_BOT_TOKEN_PREFIX);
        }
        return TeamsLoginValid(this.Values);
    }

    public LoginError(field: LoginField): string | null {
        return ErrorFor(this.Errors, field);
    }

    /** The aria-describedby value of a login field: its error, then its hint. */
    public DescribedBy(field: LoginField): string {
        const hint = `${this.Id(field)}-hint`;
        return this.LoginError(field) ? `${this.Id(field)}-error ${hint}` : hint;
    }

    public OnLoginInput(field: LoginField): void {
        this.CheckResult = null;
        this.ValuesChange.emit(field);
        this.cdr.markForCheck();
    }

    /** The login check input. Teams: App ID, tenant and secret. Slack: App ID and bot token. */
    private checkInput(): MessagingBotsCheckLoginInput {
        const values = this.Values;
        if (this.Platform === 'Slack') {
            return { Platform: 'Slack', AppID: values.AppID.trim(), BotToken: values.BotToken.trim() };
        }
        return { Platform: 'Teams', AppID: values.AppID.trim(), TenantID: values.TenantID.trim(), ClientSecret: values.ClientSecret };
    }

    /** Asks Microsoft or Slack whether the typed login works. */
    public async CheckLogin(): Promise<void> {
        if (!this.LoginFilled) {
            return;
        }
        const check = ++this.checkCounter;
        this.Checking = true;
        this.CheckResult = null;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingBotsCheckLoginOperation().Execute(this.checkInput(), { provider: this.ProviderToUse });
            if (check === this.checkCounter) {
                this.CheckResult = result.Success && result.Output ? result.Output : { Success: false, Message: result.ErrorMessage ?? 'The check failed.' };
            }
        } catch (error) {
            LogError('The login check failed.', null, error);
            if (check === this.checkCounter) {
                this.CheckResult = { Success: false, Message: 'The check failed.' };
            }
        } finally {
            if (check === this.checkCounter) {
                this.Checking = false;
            }
            this.cdr.markForCheck();
        }
    }

    public async CopyEndpoint(): Promise<void> {
        const url = this.EndpointURL;
        if (!url) {
            return;
        }
        try {
            await navigator.clipboard.writeText(url);
            this.CopyStatus = 'Copied the messaging endpoint.';
        } catch (error) {
            LogError('The messaging endpoint could not be copied.', null, error);
            this.CopyStatus = 'The messaging endpoint could not be copied.';
        }
        this.cdr.markForCheck();
    }
}
