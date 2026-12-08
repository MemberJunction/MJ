import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnInit, Output, ViewChild, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { MessagingBotsCheckLoginOperation, type MessagingBotFieldError, type MessagingBotsCheckLoginOutput } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { ErrorFor, type MessagingBotFormValues } from './messaging-bot-form';

/** A connection field of a saved bot. */
type ConnectionField = 'AppID' | 'TenantID' | 'ClientSecret';

/** A saved connection value that the user can replace. */
interface SavedField {
    Field: 'TenantID' | 'ClientSecret';
    Label: string;
    Saved: string;
    Placeholder: string;
}

let nextConnectionID = 0;

/**
 * The connection of a saved app: its messaging endpoint, App ID, tenant and client secret, and a login check.
 * The App ID, tenant and secret show as saved until the user opens a field. A field with an error is always open.
 * With `OpenSecret` the secret field starts open and focused.
 */
@Component({
    selector: 'mj-messaging-bot-connection',
    standalone: true,
    imports: [FormsModule, MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <section class="bp-card cn-section">
      <h3 class="bp-h2">Connection</h3>
      <div class="cn-kv">
        <span class="cn-k">Messaging endpoint</span>
        <code class="bp-code">{{ EndpointURL ?? 'Teams is not set up in this server' }}</code>
        <button mjButton variant="icon" size="sm" aria-label="Copy the messaging endpoint" [disabled]="!EndpointURL" (click)="CopyEndpoint()">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
        </button>
        <span class="bp-sr" role="status">{{ CopyStatus }}</span>
      </div>

      @if (IsOpen('AppID')) {
        <div class="cn-kv cn-kv-field">
          <div class="bp-field bp-grow">
            <label class="bp-label" [for]="Id('AppID')">Microsoft App ID</label>
            <input #appIDInput class="mj-input bp-input bp-mono" type="text" autocomplete="off" spellcheck="false" [id]="Id('AppID')"
              [(ngModel)]="Values.AppID" (ngModelChange)="OnConnectionInput('AppID')" [disabled]="Disabled"
              [attr.aria-invalid]="FieldError('AppID') ? true : null" [attr.aria-describedby]="FieldError('AppID') ? Id('AppID') + '-error' : null" />
            @if (FieldError('AppID'); as error) { <span class="bp-error" [id]="Id('AppID') + '-error'">{{ error }}</span> }
          </div>
        </div>
      } @else {
        <div class="cn-kv">
          <span class="cn-k">Microsoft App ID</span>
          <code class="bp-code">{{ Values.AppID }}</code>
          <button mjButton variant="secondary" size="sm" (click)="ChangeAppID()">Change</button>
        </div>
      }

      @for (item of SavedFields; track item.Field) {
        @if (IsOpen(item.Field)) {
          <div class="cn-kv cn-kv-field">
            <div class="bp-field bp-grow">
              <label class="bp-label" [for]="Id(item.Field)">{{ item.Label }}</label>
              <div class="bp-row cn-field-row">
                @if (item.Field === 'ClientSecret') {
                  <input #secretInput class="mj-input bp-input bp-grow" type="password" autocomplete="off" [id]="Id(item.Field)"
                    [(ngModel)]="Values.ClientSecret" (ngModelChange)="OnConnectionInput('ClientSecret')" [disabled]="Disabled"
                    [attr.aria-invalid]="FieldError(item.Field) ? true : null" [attr.aria-describedby]="SavedFieldDescribedBy(item.Field)" />
                } @else {
                  <input #tenantInput class="mj-input bp-input bp-mono bp-grow" type="text" autocomplete="off" spellcheck="false" [id]="Id(item.Field)"
                    [placeholder]="item.Placeholder" [(ngModel)]="Values.TenantID" (ngModelChange)="OnConnectionInput('TenantID')" [disabled]="Disabled"
                    [attr.aria-invalid]="FieldError(item.Field) ? true : null" [attr.aria-describedby]="SavedFieldDescribedBy(item.Field)" />
                }
                <button mjButton variant="flat" size="sm" [disabled]="Disabled" (click)="KeepSaved(item.Field)">Keep saved</button>
              </div>
              <span class="bp-hint" [id]="Id(item.Field) + '-hint'">Leave it empty to keep the saved value.</span>
              @if (FieldError(item.Field); as error) { <span class="bp-error" [id]="Id(item.Field) + '-error'">{{ error }}</span> }
            </div>
          </div>
        } @else {
          <div class="cn-kv">
            <span class="cn-k">{{ item.Label }}</span>
            <span class="bp-grow cn-saved">{{ item.Saved }}</span>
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
              <span class="bp-ok"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>Login works</span>
            } @else {
              <span class="bp-fail"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>{{ check.Message }}</span>
            }
          }
        </span>
      </div>
    </section>
    `,
    styles: [
        BOT_PANEL_STYLES,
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
export class MessagingBotConnectionComponent extends BaseAngularComponent implements OnInit {
    /** The saved app. */
    @Input() BotID: string | null = null;
    /** The form values. The fields edit this object in place. A new object closes the open fields. */
    @Input()
    set Values(value: MessagingBotFormValues) {
        this._values = value;
        this.Open = { AppID: false, TenantID: false, ClientSecret: false };
        this.CheckResult = null;
    }
    get Values(): MessagingBotFormValues {
        return this._values;
    }
    @Input() Errors: readonly MessagingBotFieldError[] = [];
    /** Null when Teams is off in the server. */
    @Input() EndpointURL: string | null = null;
    /** Starts with the secret field open and focused. */
    @Input() OpenSecret = false;
    @Input() Disabled = false;
    /** Emits the name of the edited field. */
    @Output() ValuesChange = new EventEmitter<ConnectionField>();

    @ViewChild('appIDInput') private appIDInput?: ElementRef<HTMLInputElement>;
    @ViewChild('tenantInput') private tenantInput?: ElementRef<HTMLInputElement>;
    @ViewChild('secretInput') private secretInput?: ElementRef<HTMLInputElement>;

    /** The saved connection values that show "Saved" until the user replaces them. */
    public readonly SavedFields: readonly SavedField[] = [
        { Field: 'TenantID', Label: 'Tenant ID', Saved: 'Saved', Placeholder: 'Tenant GUID, or botframework.com' },
        { Field: 'ClientSecret', Label: 'Client secret', Saved: 'Saved · encrypted', Placeholder: '' },
    ];
    public Open: Record<ConnectionField, boolean> = { AppID: false, TenantID: false, ClientSecret: false };
    public Checking = false;
    public CheckResult: MessagingBotsCheckLoginOutput | null = null;
    public CopyStatus = '';

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-bot-connection-${nextConnectionID++}`;
    private _values!: MessagingBotFormValues;
    private checkCounter = 0;

    public ngOnInit(): void {
        if (this.OpenSecret) {
            this.OpenField('ClientSecret');
        }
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

    /** Opens the App ID field and the secret field together: a new app needs its own secret. */
    public ChangeAppID(): void {
        this.Open = { ...this.Open, AppID: true, ClientSecret: true };
        this.focusSoon(() => this.appIDInput);
    }

    public OpenField(field: ConnectionField): void {
        this.Open = { ...this.Open, [field]: true };
        this.focusSoon(() => (field === 'TenantID' ? this.tenantInput : this.secretInput));
    }

    /** Closes a tenant or secret field and clears the typed value, so the saved value stays. */
    public KeepSaved(field: ConnectionField): void {
        if (field === 'TenantID') {
            this.Values.TenantID = '';
        } else if (field === 'ClientSecret') {
            this.Values.ClientSecret = '';
        }
        this.Open = { ...this.Open, [field]: false };
        this.OnConnectionInput(field);
    }

    /** Checks the login with the saved values and any typed values. */
    public async CheckLogin(): Promise<void> {
        const botID = this.BotID;
        if (!botID) {
            return;
        }
        const values = this.Values;
        const check = ++this.checkCounter;
        this.Checking = true;
        this.CheckResult = null;
        this.cdr.markForCheck();
        try {
            const result = await new MessagingBotsCheckLoginOperation().Execute(
                { BotID: botID, AppID: values.AppID.trim() || null, TenantID: values.TenantID.trim() || null, ClientSecret: values.ClientSecret || null },
                { provider: this.ProviderToUse },
            );
            if (check === this.checkCounter) {
                this.CheckResult = result.Success && result.Output ? result.Output : { Success: false, Message: result.ErrorMessage ?? 'The check failed.' };
            }
        } catch (error) {
            LogError('The Teams login check failed.', null, error);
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

    /** Focuses a field after the view shows it. */
    private focusSoon(target: () => ElementRef<HTMLInputElement> | undefined): void {
        this.cdr.markForCheck();
        setTimeout(() => {
            this.cdr.detectChanges();
            target()?.nativeElement.focus({ preventScroll: true });
        });
    }
}
