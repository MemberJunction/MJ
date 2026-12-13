import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LogError } from '@memberjunction/core';
import { DEFAULT_ICON_ACCENT, IsHexColor, MessagingAppEngine } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import type { AgentIconView } from './agent-icon-view';
import { MessagingAppIconComponent } from './messaging-app-icon.component';
import {
    CheckPublisherForm,
    ICON_COLOR_CHOICES,
    PUBLISHER_NAME_MAX_LENGTH,
    PublisherFooterText,
    PublisherFormFrom,
    ToPublisherDetails,
    type PublisherFieldError,
    type PublisherFormValues,
} from './publisher-form';

let nextDialogID = 0;

/** Edits the App listing: the Teams publisher details that every Teams app of this MJ instance uses. */
@Component({
    selector: 'mj-teams-publisher-dialog',
    standalone: true,
    imports: [FormsModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective, MessagingAppIconComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <mj-dialog [Visible]="Visible" Title="App listing" [Width]="600" (Close)="Close()">
      <div class="pd-body">
        <p class="pd-intro">Every Teams app of this MJ instance uses these values. Teams shows them on each app's About page.</p>

        <div class="pd-field">
          <span class="pd-label-row">
            <label [for]="Id('PublisherName')">Developer name</label>
            <span class="pd-hint" [id]="Id('PublisherName') + '-count'">{{ Values.PublisherName.length }} / {{ NameMaxLength }}</span>
          </span>
          <input class="mj-input pd-input" type="text" name="PublisherName" [id]="Id('PublisherName')"
            [(ngModel)]="Values.PublisherName" (ngModelChange)="OnInput('PublisherName')" [disabled]="FieldsDisabled" (blur)="Touch('PublisherName')"
            [attr.aria-invalid]="ShowError('PublisherName') ? true : null"
            [attr.aria-describedby]="DescribedBy('PublisherName', Id('PublisherName') + '-count')" />
          @if (ShowError('PublisherName'); as error) { <span class="pd-error" [id]="ErrorId('PublisherName')">{{ error }}</span> }
        </div>

        <div class="pd-grid">
          <div class="pd-field">
            <label [for]="Id('WebsiteURL')">Website URL</label>
            <input class="mj-input pd-input" type="url" name="WebsiteURL" [id]="Id('WebsiteURL')"
              [(ngModel)]="Values.WebsiteURL" (ngModelChange)="OnInput('WebsiteURL')" [disabled]="FieldsDisabled" (blur)="Touch('WebsiteURL')"
              [attr.aria-invalid]="ShowError('WebsiteURL') ? true : null" [attr.aria-describedby]="DescribedBy('WebsiteURL')" />
            @if (ShowError('WebsiteURL'); as error) { <span class="pd-error" [id]="ErrorId('WebsiteURL')">{{ error }}</span> }
          </div>
          <div class="pd-field">
            <label [for]="Id('PrivacyURL')">Privacy URL</label>
            <input class="mj-input pd-input" type="url" name="PrivacyURL" [id]="Id('PrivacyURL')"
              [(ngModel)]="Values.PrivacyURL" (ngModelChange)="OnInput('PrivacyURL')" [disabled]="FieldsDisabled" (blur)="Touch('PrivacyURL')"
              [attr.aria-invalid]="ShowError('PrivacyURL') ? true : null" [attr.aria-describedby]="DescribedBy('PrivacyURL')" />
            @if (ShowError('PrivacyURL'); as error) { <span class="pd-error" [id]="ErrorId('PrivacyURL')">{{ error }}</span> }
          </div>
          <div class="pd-field">
            <label [for]="Id('TermsURL')">Terms of use URL</label>
            <input class="mj-input pd-input" type="url" name="TermsURL" [id]="Id('TermsURL')"
              [(ngModel)]="Values.TermsURL" (ngModelChange)="OnInput('TermsURL')" [disabled]="FieldsDisabled" (blur)="Touch('TermsURL')"
              [attr.aria-invalid]="ShowError('TermsURL') ? true : null" [attr.aria-describedby]="DescribedBy('TermsURL')" />
            @if (ShowError('TermsURL'); as error) { <span class="pd-error" [id]="ErrorId('TermsURL')">{{ error }}</span> }
          </div>
          <div class="pd-field">
            <label [for]="Id('DefaultTenantID')">Default tenant ID</label>
            <input class="mj-input pd-input pd-mono" type="text" name="DefaultTenantID" [id]="Id('DefaultTenantID')"
              [(ngModel)]="Values.DefaultTenantID" (ngModelChange)="OnInput('DefaultTenantID')" [disabled]="FieldsDisabled" (blur)="Touch('DefaultTenantID')"
              [attr.aria-invalid]="ShowError('DefaultTenantID') ? true : null"
              [attr.aria-describedby]="DescribedBy('DefaultTenantID', Id('DefaultTenantID') + '-hint')" />
            @if (ShowError('DefaultTenantID'); as error) { <span class="pd-error" [id]="ErrorId('DefaultTenantID')">{{ error }}</span> }
            <span class="pd-hint" [id]="Id('DefaultTenantID') + '-hint'">New Teams apps start with this tenant.</span>
          </div>
        </div>

        <fieldset class="pd-colors">
          <legend>Icon background color</legend>
          <div class="pd-color-row">
            @for (choice of ColorChoices; track choice.Value) {
              <button type="button" class="pd-swatch" [style.background]="choice.Value"
                [attr.aria-label]="choice.Label + ' ' + choice.Value" [attr.aria-pressed]="IsChosenColor(choice.Value)"
                [disabled]="FieldsDisabled" (click)="ChooseColor(choice.Value)"></button>
            }
            <input class="mj-input pd-input pd-mono pd-hex" type="text" name="AccentColor" placeholder="#RRGGBB"
              aria-label="Hex color" [(ngModel)]="Values.AccentColor" (ngModelChange)="OnInput('AccentColor')" [disabled]="FieldsDisabled" (blur)="Touch('AccentColor')"
              [attr.aria-invalid]="ShowError('AccentColor') ? true : null" [attr.aria-describedby]="DescribedBy('AccentColor')" />
            <span class="pd-preview">
              <mj-messaging-app-icon [View]="PreviewView" [Size]="40"></mj-messaging-app-icon>
              Icon preview
            </span>
          </div>
          @if (ShowError('AccentColor'); as error) { <span class="pd-error" [id]="ErrorId('AccentColor')">{{ error }}</span> }
        </fieldset>
      </div>

      <mj-dialog-actions>
        <button mjButton variant="primary" (click)="Save()" [disabled]="Saving || FieldsDisabled || Errors.length > 0">Save</button>
        <button mjButton variant="secondary" (click)="Close()">Cancel</button>
        @if (FooterText; as text) { <span class="pd-footer-text" role="status">{{ text }}</span> }
      </mj-dialog-actions>
    </mj-dialog>
    `,
    styles: [`
      .pd-body { display: flex; flex-direction: column; gap: var(--mj-space-3-5); }
      .pd-intro { margin: 0; color: var(--mj-text-muted); }
      .pd-field { display: flex; flex-direction: column; gap: var(--mj-space-1-5); min-width: 0; }
      .pd-field label, .pd-colors legend { font-weight: var(--mj-font-medium); color: var(--mj-text-primary); }
      .pd-label-row { display: flex; justify-content: space-between; align-items: baseline; }
      .pd-input { min-height: 44px; }
      .pd-mono { font-family: var(--mj-font-family-mono); }
      .pd-hint { font-size: var(--mj-text-xs); color: var(--mj-text-muted); }
      .pd-error { font-size: var(--mj-text-xs); color: var(--mj-status-error-text); }
      .pd-input[aria-invalid="true"] { border-color: var(--mj-status-error); }
      .pd-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--mj-space-3-5); }
      @media (max-width: 560px) { .pd-grid { grid-template-columns: minmax(0, 1fr); } }
      .pd-colors { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--mj-space-1-5); }
      .pd-colors legend { padding: 0; }
      .pd-color-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--mj-space-2-5); margin-top: var(--mj-space-1-5); }
      .pd-swatch {
        width: 32px; height: 32px; padding: 0; cursor: pointer;
        border: 2px solid transparent; border-radius: var(--mj-radius-md); outline-offset: 2px;
      }
      .pd-swatch:disabled { cursor: not-allowed; opacity: 0.5; }
      .pd-swatch[aria-pressed="true"] { border-color: var(--mj-text-primary); }
      .pd-swatch:focus-visible { outline: 2px solid var(--mj-border-focus); }
      .pd-hex { width: 110px; }
      .pd-preview {
        display: inline-flex; align-items: center; gap: var(--mj-space-2); margin-left: auto;
        font-size: var(--mj-text-xs); color: var(--mj-text-muted);
      }
      .pd-footer-text { margin-left: auto; font-size: var(--mj-text-sm); color: var(--mj-status-error-text); }
    `],
})
export class TeamsPublisherDialogComponent extends BaseAngularComponent implements OnInit {
    /** Shows the dialog. Each open loads the saved details again. */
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
    @Output() Saved = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();

    public Values: PublisherFormValues = PublisherFormFrom(null);
    public Errors: PublisherFieldError[] = [];
    public Saving = false;
    public SaveFailed = false;
    /** The reason of the last failed save, when it is known. */
    public SaveError: string | null = null;
    public Loading = false;
    public LoadFailed = false;
    public readonly ColorChoices = ICON_COLOR_CHOICES;
    public readonly NameMaxLength = PUBLISHER_NAME_MAX_LENGTH;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly idPrefix = `mj-teams-publisher-${nextDialogID++}`;
    private readonly touched = new Set<keyof PublisherFormValues>();
    private _visible = false;
    private initialized = false;

    public async ngOnInit(): Promise<void> {
        this.initialized = true;
        if (this._visible) {
            await this.load();
        }
    }

    /** The icon preview: a robot on the chosen color. */
    public get PreviewView(): AgentIconView {
        const color = this.Values.AccentColor.trim();
        return { Kind: 'FontAwesome', IconClass: 'fa-solid fa-robot', Background: IsHexColor(color) ? color : DEFAULT_ICON_ACCENT };
    }

    /** True while the details load, or after the load failed. */
    public get FieldsDisabled(): boolean {
        return this.Loading || this.LoadFailed;
    }

    /** The footer text: the load or save failure, or how many fields need a fix. */
    public get FooterText(): string | null {
        return PublisherFooterText({
            LoadFailed: this.LoadFailed,
            SaveFailed: this.SaveFailed,
            SaveError: this.SaveError,
            ErrorCount: this.Errors.length,
            TouchedCount: this.touched.size,
        });
    }

    public Id(field: keyof PublisherFormValues): string {
        return `${this.idPrefix}-${field}`;
    }

    public ErrorId(field: keyof PublisherFormValues): string {
        return `${this.Id(field)}-error`;
    }

    public FieldError(field: keyof PublisherFormValues): string | null {
        return this.Errors.find((error) => error.Field === field)?.Message ?? null;
    }

    /** The error of a field the user has touched, else null. */
    public ShowError(field: keyof PublisherFormValues): string | null {
        return this.touched.has(field) ? this.FieldError(field) : null;
    }

    /** Marks a field as touched, so its error shows. */
    public Touch(field: keyof PublisherFormValues): void {
        this.touched.add(field);
        this.cdr.markForCheck();
    }

    /** The aria-describedby value of a field: its error, then any other ids. */
    public DescribedBy(field: keyof PublisherFormValues, ...otherIDs: string[]): string | null {
        const ids = this.ShowError(field) ? [this.ErrorId(field), ...otherIDs] : otherIDs;
        return ids.length > 0 ? ids.join(' ') : null;
    }

    public IsChosenColor(value: string): boolean {
        return this.Values.AccentColor.trim().toUpperCase() === value.toUpperCase();
    }

    public ChooseColor(value: string): void {
        this.Values.AccentColor = value;
        this.OnInput('AccentColor');
    }

    /** Checks the form again after an edit. */
    public OnInput(field?: keyof PublisherFormValues): void {
        if (field) {
            this.touched.add(field);
        }
        this.Errors = CheckPublisherForm(this.Values);
        this.SaveFailed = false;
        this.SaveError = null;
        this.cdr.markForCheck();
    }

    public async Save(): Promise<void> {
        if (this.FieldsDisabled) {
            return;
        }
        this.OnInput();
        if (this.Errors.length > 0) {
            return;
        }
        this.Saving = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            const result = await this.appEngine.SaveTeamsPublisherDetails(ToPublisherDetails(this.Values), provider.CurrentUser);
            if (result.Success) {
                this.Saved.emit();
                this.Close();
            } else {
                this.SaveFailed = true;
                this.SaveError = result.ErrorMessage;
            }
        } catch (error) {
            LogError('The Teams publisher details could not be saved.', null, error);
            this.SaveFailed = true;
            this.SaveError = error instanceof Error ? error.message : null;
        } finally {
            this.Saving = false;
            this.cdr.markForCheck();
        }
    }

    public Close(): void {
        this._visible = false;
        this.Closed.emit();
        this.cdr.markForCheck();
    }

    /** The messaging app cache of this component's provider. */
    private get appEngine(): MessagingAppEngine {
        return MessagingAppEngine.GetProviderInstance(this.ProviderToUse, MessagingAppEngine) as MessagingAppEngine;
    }

    /** Loads the saved details. On a failure the form stays empty and disabled. */
    private async load(): Promise<void> {
        this.touched.clear();
        this.SaveFailed = false;
        this.SaveError = null;
        this.LoadFailed = false;
        this.Loading = true;
        this.Values = PublisherFormFrom(null);
        this.Errors = [];
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            await this.appEngine.Config(false, undefined, provider);
            this.Values = PublisherFormFrom(this.appEngine.TeamsPublisherDetails);
            this.Errors = CheckPublisherForm(this.Values);
        } catch (error) {
            LogError('The Teams publisher details could not be loaded.', null, error);
            this.LoadFailed = true;
        } finally {
            this.Loading = false;
            this.cdr.markForCheck();
        }
    }
}
