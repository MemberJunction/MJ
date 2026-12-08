import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SLACK_APP_TEXT_LIMITS, TEAMS_APP_TEXT_LIMITS, type MessagingBotFieldError, type MessagingBotsPlatform } from '@memberjunction/core-entities';
import { BOT_PANEL_STYLES } from './bot-panel.styles';
import { AppTextFieldError, AppTextLength, ErrorFor, type AppTextField, type MessagingBotFormValues, type TeamsAppScope } from './messaging-bot-form';

/** One text field of the form. */
interface AppTextFieldView {
    Name: AppTextField;
    Label: string;
    Limit: number;
    /** A rule that the count does not show. */
    Hint: string | null;
}

/** The text fields of each platform. */
const TEXT_FIELDS: Record<MessagingBotsPlatform, readonly AppTextFieldView[]> = {
    Teams: [
        { Name: 'ShortName', Label: 'Short name', Limit: TEAMS_APP_TEXT_LIMITS.ShortName, Hint: null },
        { Name: 'ShortDescription', Label: 'Short description', Limit: TEAMS_APP_TEXT_LIMITS.ShortDescription, Hint: null },
        { Name: 'FullDescription', Label: 'Full description', Limit: TEAMS_APP_TEXT_LIMITS.FullDescription, Hint: null },
    ],
    Slack: [
        { Name: 'ShortName', Label: 'App name', Limit: SLACK_APP_TEXT_LIMITS.AppName, Hint: null },
        { Name: 'ShortDescription', Label: 'Short description', Limit: SLACK_APP_TEXT_LIMITS.ShortDescription, Hint: null },
        {
            Name: 'FullDescription',
            Label: 'Long description',
            Limit: SLACK_APP_TEXT_LIMITS.LongDescriptionMax,
            Hint: `Leave it empty, or enter ${SLACK_APP_TEXT_LIMITS.LongDescriptionMin} to ${SLACK_APP_TEXT_LIMITS.LongDescriptionMax} characters.`,
        },
    ],
};

interface ScopeOption {
    Value: TeamsAppScope;
    Label: string;
}

let nextFieldsID = 0;

/**
 * The app texts of an app. Teams: short name, short description, full description and where people can
 * use the app. Slack: app name, short description and long description. Edits `Values` in place and emits `ValuesChange` with the error field name after each edit.
 */
@Component({
    selector: 'mj-messaging-bot-app-fields',
    standalone: true,
    imports: [FormsModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @for (field of TextFields; track field.Name) {
      <div class="bp-field">
        <span class="bp-label-row">
          <label class="bp-label" [for]="Id(field.Name)">{{ field.Label }}</label>
          <span class="bp-counts">
            @if (IsChanged(field.Name)) { <span class="bp-changed-mark">Changed</span> }
            <span class="bp-hint" [id]="Id(field.Name) + '-count'">{{ Count(field.Name) }} / {{ field.Limit }}</span>
          </span>
        </span>
        @if (field.Name === 'FullDescription') {
          <textarea class="mj-textarea bp-input" rows="3" [id]="Id(field.Name)" [name]="field.Name"
            [(ngModel)]="Values[field.Name]" (ngModelChange)="ValuesChange.emit('AppSettings.' + field.Name)" [disabled]="Disabled"
            [class.bp-changed]="IsChanged(field.Name)"
            [attr.aria-invalid]="FieldError(field.Name) ? true : null"
            [attr.aria-describedby]="DescribedBy(field.Name)"></textarea>
        } @else {
          <input class="mj-input bp-input" type="text" [id]="Id(field.Name)" [name]="field.Name"
            [(ngModel)]="Values[field.Name]" (ngModelChange)="ValuesChange.emit('AppSettings.' + field.Name)" [disabled]="Disabled"
            [class.bp-changed]="IsChanged(field.Name)"
            [attr.aria-invalid]="FieldError(field.Name) ? true : null"
            [attr.aria-describedby]="DescribedBy(field.Name)" />
        }
        @if (field.Hint) { <span class="bp-hint">{{ field.Hint }}</span> }
        @if (FieldError(field.Name); as error) { <span class="bp-error" [id]="Id(field.Name) + '-error'">{{ error }}</span> }
      </div>
    }

    @if (Platform === 'Teams') {
    <fieldset class="af-scopes" [attr.aria-describedby]="ScopesError ? Id('Scopes') + '-error' : null">
      <legend class="bp-label af-legend">
        Where people can use it
        @if (ScopesChanged) { <span class="bp-changed-mark">Changed</span> }
      </legend>
      <div class="af-scope-row">
        @for (scope of ScopeOptions; track scope.Value) {
          <label class="af-scope" [class.af-scope-on]="HasScope(scope.Value)">
            <input type="checkbox" [checked]="HasScope(scope.Value)" [disabled]="Disabled" (change)="ToggleScope(scope.Value)" />
            {{ scope.Label }}
          </label>
        }
      </div>
      @if (ScopesError; as error) { <span class="bp-error" [id]="Id('Scopes') + '-error'">{{ error }}</span> }
    </fieldset>
    }
    `,
    styles: [
        BOT_PANEL_STYLES,
        `
      :host { display: flex; flex-direction: column; gap: var(--mj-space-3-5); }
      .af-scopes { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--mj-space-1-5); }
      .af-legend { padding: 0; display: inline-flex; align-items: center; gap: var(--mj-space-2); }
      .af-scope-row { display: flex; flex-wrap: wrap; gap: var(--mj-space-2); }
      .af-scope {
        display: inline-flex; align-items: center; gap: var(--mj-space-2); min-height: 44px; padding: 0 var(--mj-space-3-5);
        border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md); cursor: pointer;
      }
      .af-scope-on {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      }
      .af-scope input { width: 18px; height: 18px; margin: 0; accent-color: var(--mj-brand-primary); }
      .af-scope:focus-within { outline: 2px solid var(--mj-border-focus); outline-offset: 2px; }
    `,
    ],
})
export class MessagingBotAppFieldsComponent {
    @Input() Platform: MessagingBotsPlatform = 'Teams';
    /** The form values. The fields edit this object in place. */
    @Input() Values!: MessagingBotFormValues;
    /** The saved values. When set, each changed field shows a "Changed" mark. */
    @Input() Initial: MessagingBotFormValues | null = null;
    @Input() Errors: readonly MessagingBotFieldError[] = [];
    @Input() Disabled = false;
    /** Emits the error field name of the edited field, for example `AppSettings.ShortName`. */
    @Output() ValuesChange = new EventEmitter<string>();

    public get TextFields(): readonly AppTextFieldView[] {
        return TEXT_FIELDS[this.Platform];
    }
    public readonly ScopeOptions: readonly ScopeOption[] = [
        { Value: 'personal', Label: '1:1 chats' },
        { Value: 'team', Label: 'Team channels' },
    ];

    private readonly idPrefix = `mj-bot-app-fields-${nextFieldsID++}`;

    public Id(field: AppTextField | 'Scopes'): string {
        return `${this.idPrefix}-${field}`;
    }

    /** The form error of the field. A Slack app also needs a short description. */
    public FieldError(field: AppTextField): string | null {
        return AppTextFieldError(this.Platform, field, this.Values, this.Errors);
    }

    /** The character count of the field, as the rules count it. */
    public Count(field: AppTextField): number {
        return AppTextLength(this.Values[field]);
    }

    public get ScopesError(): string | null {
        return ErrorFor(this.Errors, 'AppSettings.Scopes');
    }

    /** The aria-describedby value of a text field: its count, then its error. */
    public DescribedBy(field: AppTextField): string {
        const count = `${this.Id(field)}-count`;
        return this.FieldError(field) ? `${count} ${this.Id(field)}-error` : count;
    }

    public IsChanged(field: AppTextField): boolean {
        return !!this.Initial && this.Initial[field].trim() !== this.Values[field].trim();
    }

    public get ScopesChanged(): boolean {
        if (!this.Initial) {
            return false;
        }
        const initial = new Set(this.Initial.Scopes);
        const current = new Set(this.Values.Scopes);
        return initial.size !== current.size || [...initial].some((scope) => !current.has(scope));
    }

    public HasScope(scope: TeamsAppScope): boolean {
        return this.Values.Scopes.includes(scope);
    }

    /** Adds or removes a scope. Other saved scopes stay. */
    public ToggleScope(scope: TeamsAppScope): void {
        const others = this.Values.Scopes.filter((value) => value !== scope);
        this.Values.Scopes = this.HasScope(scope) ? others : [...others, scope];
        this.ValuesChange.emit('AppSettings.Scopes');
    }
}
