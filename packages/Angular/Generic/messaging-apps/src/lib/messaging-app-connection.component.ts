import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import {
    MessagingAppsVerifyCredentialsOperation,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppFieldError,
    type MessagingAppsPlatform,
    type MessagingAppsVerifyCredentialsInput,
    type MessagingAppsVerifyCredentialsOutput,
} from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { APP_PANEL_STYLES } from './app-panel.styles';
import { ExternalAppIDChangeFields, FixLoginField, type ConnectionField, type ReplaceableField } from './connection-fields';
import { ErrorFor, type MessagingAppFormValues } from './messaging-app-form';
import { NormalizePlatform } from './platform-texts';

/** A saved connection value that the user can replace. */
interface SavedField {
    Field: ReplaceableField;
    Label: string;
    Saved: string;
    Placeholder: string;
    Secret: boolean;
}

/** The replaceable fields of each platform. The Slack app-level token shows only with Socket Mode. */
const SAVED_FIELDS: Record<MessagingAppsPlatform, readonly SavedField[]> = {
    [TEAMS_PROVIDER_NAME]: [
        { Field: 'TenantID', Label: 'Tenant ID', Saved: 'Saved', Placeholder: 'Tenant GUID, or botframework.com', Secret: false },
        { Field: 'ClientSecret', Label: 'Client secret', Saved: 'Saved · encrypted', Placeholder: '', Secret: true },
    ],
    [SLACK_PROVIDER_NAME]: [
        { Field: 'SigningSecret', Label: 'Signing Secret', Saved: 'Saved', Placeholder: '', Secret: true },
        { Field: 'BotToken', Label: 'Bot User OAuth Token', Saved: 'Saved', Placeholder: 'xoxb-…', Secret: true },
        { Field: 'AppToken', Label: 'App-level token', Saved: 'Saved', Placeholder: 'xapp-…', Secret: true },
    ],
};

/** No field is open. */
const ALL_CLOSED: Record<ConnectionField, boolean> = {
    ExternalAppID: false, TenantID: false, ClientSecret: false, SigningSecret: false, BotToken: false, AppToken: false,
};

let nextConnectionID = 0;

/**
 * The connection of a saved app and a login check. Teams: messaging endpoint, App ID, tenant and client secret.
 * Slack: request URL, App ID, signing secret, bot token and, with Socket Mode, the app-level token.
 * The saved values show as "Saved" until the user opens a field. A field with an error is always open.
 * With `OpenSecret` the first secret field starts open and focused.
 */
@Component({
    selector: 'mj-messaging-app-connection',
    standalone: true,
    imports: [FormsModule, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <section class="mp-card cn-section">
      <h3 class="mp-h2">Connection</h3>
      <div class="cn-kv">
        <span class="cn-k">{{ EndpointLabel }}</span>
        <code class="mp-code">{{ EndpointURL ?? NoEndpointText }}</code>
        <button mjButton variant="icon" size="sm" [attr.aria-label]="'Copy the ' + EndpointLabel" [disabled]="!EndpointURL" (click)="CopyEndpoint()">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
        </button>
        <span class="mp-sr" role="status">{{ CopyStatus }}</span>
      </div>

      @if (IsOpen('ExternalAppID')) {
        <div class="cn-kv cn-kv-field">
          <div class="mp-field mp-grow">
            <label class="mp-label" [for]="Id('ExternalAppID')">{{ AppIDLabel }}</label>
            <input #externalAppIDInput class="mj-input mp-input mp-mono" type="text" autocomplete="off" spellcheck="false" [id]="Id('ExternalAppID')"
              [(ngModel)]="Values.ExternalAppID" (ngModelChange)="OnConnectionInput('ExternalAppID')" [disabled]="Disabled"
              [attr.aria-invalid]="FieldError('ExternalAppID') ? true : null" [attr.aria-describedby]="FieldError('ExternalAppID') ? Id('ExternalAppID') + '-error' : null" />
            @if (FieldError('ExternalAppID'); as error) { <span class="mp-error" [id]="Id('ExternalAppID') + '-error'">{{ error }}</span> }
          </div>
        </div>
      } @else {
        <div class="cn-kv">
          <span class="cn-k">{{ AppIDLabel }}</span>
          <code class="mp-code">{{ Values.ExternalAppID }}</code>
          <button mjButton variant="secondary" size="sm" (click)="ChangeExternalAppID()">Change</button>
        </div>
      }

      @for (item of SavedFields; track item.Field) {
        @if (IsOpen(item.Field)) {
          <div class="cn-kv cn-kv-field">
            <div class="mp-field mp-grow">
              <label class="mp-label" [for]="Id(item.Field)">{{ item.Label }}</label>
              <div class="mp-row cn-field-row">
                <input class="mj-input mp-input mp-grow" [class.mp-mono]="!item.Secret" [type]="item.Secret ? 'password' : 'text'"
                  autocomplete="off" spellcheck="false" [id]="Id(item.Field)" [placeholder]="item.Placeholder"
                  [(ngModel)]="Values[item.Field]" (ngModelChange)="OnConnectionInput(item.Field)" [disabled]="Disabled"
                  [attr.aria-invalid]="FieldError(item.Field) ? true : null" [attr.aria-describedby]="SavedFieldDescribedBy(item.Field)" />
                <button mjButton variant="flat" size="sm" [disabled]="Disabled" (click)="KeepSaved(item.Field)">Keep saved</button>
              </div>
              <span class="mp-hint" [id]="Id(item.Field) + '-hint'">Leave it empty to keep the saved value.</span>
              @if (FieldError(item.Field); as error) { <span class="mp-error" [id]="Id(item.Field) + '-error'">{{ error }}</span> }
            </div>
          </div>
        } @else {
          <div class="cn-kv">
            <span class="cn-k">{{ item.Label }}</span>
            <span class="mp-grow cn-saved">{{ item.Saved }}</span>
            <button mjButton variant="secondary" size="sm" (click)="OpenField(item.Field)">Replace</button>
          </div>
        }
      }

      <div class="cn-kv">
        <button mjButton variant="secondary" size="sm" [disabled]="Checking || Disabled" (click)="CheckLogin()">
          {{ Checking ? 'Checking…' : 'Check login' }}
        </button>
        <span role="status">
          @if (CheckResult; as check) {
            @if (check.Success) {
              <span class="mp-ok"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>Login works</span>
            } @else {
              <span class="mp-fail"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>{{ check.Message }}</span>
            }
          }
        </span>
      </div>
    </section>
    `,
    styles: [
        APP_PANEL_STYLES,
        `
      :host { display: block; }
      .cn-section { gap: var(--mj-space-2); }
      .cn-kv {
        display: flex; align-items: center; gap: var(--mj-space-3); min-height: 44px; padding: var(--mj-space-1-5) 0;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .cn-kv-field { padding: var(--mj-space-2-5) 0; }
      .cn-k { width: 140px; flex-shrink: 0; color: var(--mj-text-muted); font-size: var(--mj-text-sm); }
      .cn-saved { color: var(--mj-text-secondary); }
      .cn-field-row { flex-wrap: nowrap; }
    `,
    ],
})
export class MessagingAppConnectionComponent extends BaseAngularComponent implements OnInit {
    private _platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME;

    @Input()
    set Platform(value: MessagingAppsPlatform) {
        this._platform = NormalizePlatform(value);
    }
    get Platform(): MessagingAppsPlatform {
        return this._platform;
    }

    /** The saved MessagingApp ID. */
    @Input() AppID: string | null = null;
    /** The form values. The fields edit this object in place. A new object closes the open fields. */
    @Input()
    set Values(value: MessagingAppFormValues) {
        this._values = value;
        this.Open = { ...ALL_CLOSED };
        this.CheckResult = null;
    }
    get Values(): MessagingAppFormValues {
        return this._values;
    }
    @Input() Errors: readonly MessagingAppFieldError[] = [];
    /** Null when the platform is off in the server, or for a Slack app with Socket Mode. */
    @Input() EndpointURL: string | null = null;
    /** Starts with the first secret field open and focused. */
    @Input() OpenSecret = false;
    @Input() Disabled = false;
    /** Emits the name of the edited field. */
    @Output() ValuesChange = new EventEmitter<ConnectionField>();

    @ViewChild('externalAppIDInput') private externalAppIDInput?: ElementRef<HTMLInputElement>;

    public Open: Record<ConnectionField, boolean> = { ...ALL_CLOSED };
    public Checking = false;
    public CheckResult: MessagingAppsVerifyCredentialsOutput | null = null;
    public CopyStatus = '';

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-app-connection-${nextConnectionID++}`;
    private _values!: MessagingAppFormValues;
    private checkCounter = 0;

    public ngOnInit(): void {
        if (this.OpenSecret) {
            this.OpenField(FixLoginField(this.Platform));
        }
    }

    public get IsSlack(): boolean {
        return this.Platform === SLACK_PROVIDER_NAME;
    }

    /** The saved connection values that show "Saved" until the user replaces them. */
    public get SavedFields(): readonly SavedField[] {
        return SAVED_FIELDS[this.Platform].filter((item) => item.Field !== 'AppToken' || this.Values.SocketMode);
    }

    public get AppIDLabel(): string {
        return this.IsSlack ? 'App ID' : 'Microsoft App ID';
    }

    public get EndpointLabel(): string {
        return this.IsSlack ? 'Request URL' : 'Messaging endpoint';
    }

    public get NoEndpointText(): string {
        if (this.IsSlack) {
            return this.Values.SocketMode ? 'None: the app uses Socket Mode' : 'Slack is not set up in this server';
        }
        return 'Teams is not set up in this server';
    }

    public Id(name: string): string {
        return `${this.idPrefix}-${name}`;
    }

    public FieldError(field: ConnectionField): string | null {
        return ErrorFor(this.Errors, field);
    }

    public IsOpen(field: ConnectionField): boolean {
        return this.Open[field] || !!this.FieldError(field);
    }

    /** The aria-describedby value of a tenant or secret field: its hint, then its error. */
    public SavedFieldDescribedBy(field: ConnectionField): string {
        const hint = `${this.Id(field)}-hint`;
        return this.FieldError(field) ? `${hint} ${this.Id(field)}-error` : hint;
    }

    public OnConnectionInput(field: ConnectionField): void {
        this.CheckResult = null;
        this.ValuesChange.emit(field);
        this.cdr.markForCheck();
    }

    /** Opens the External App ID field and the secret fields together: a new app needs its own secrets. */
    public ChangeExternalAppID(): void {
        const open = { ...this.Open, ExternalAppID: true };
        for (const field of ExternalAppIDChangeFields(this.Platform, this.Values.SocketMode)) {
            open[field] = true;
        }
        this.Open = open;
        this.focusSoon(() => this.externalAppIDInput?.nativeElement);
    }

    public OpenField(field: ReplaceableField): void {
        this.Open = { ...this.Open, [field]: true };
        this.focusSoon(() => document.getElementById(this.Id(field)));
    }

    /** Closes a replaceable field and clears the typed value, so the saved value stays. */
    public KeepSaved(field: ReplaceableField): void {
        this.Values[field] = '';
        this.Open = { ...this.Open, [field]: false };
        this.OnConnectionInput(field);
    }

    /** Checks the login with the saved values and any typed values. */
    public async CheckLogin(): Promise<void> {
        const appID = this.AppID;
        if (!appID) {
            return;
        }
        const check = ++this.checkCounter;
        this.Checking = true;
        this.CheckResult = null;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingAppsVerifyCredentialsOperation().Execute(this.checkInput(appID), { provider: this.ProviderToUse });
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
            this.CopyStatus = `Copied the ${this.EndpointLabel}.`;
        } catch (error) {
            LogError('The endpoint could not be copied.', null, error);
            this.CopyStatus = `The ${this.EndpointLabel} could not be copied.`;
        }
        this.cdr.markForCheck();
    }

    /** The login check input: the saved values and any typed values. */
    private checkInput(appID: string): MessagingAppsVerifyCredentialsInput {
        const values = this.Values;
        const externalAppID = values.ExternalAppID.trim() || null;
        if (this.IsSlack) {
            return {
                ProviderName: SLACK_PROVIDER_NAME,
                AppID: appID,
                ExternalAppID: externalAppID,
                BotToken: values.BotToken.trim() || null,
            };
        }
        return {
            ProviderName: TEAMS_PROVIDER_NAME,
            AppID: appID,
            ExternalAppID: externalAppID,
            TenantID: values.TenantID.trim() || null,
            ClientSecret: values.ClientSecret || null,
        };
    }

    /** Focuses a field after the view shows it. */
    private focusSoon(target: () => HTMLElement | null | undefined): void {
        this.cdr.markForCheck();
        setTimeout(() => {
            this.cdr.detectChanges();
            target()?.focus({ preventScroll: true });
        });
    }
}
