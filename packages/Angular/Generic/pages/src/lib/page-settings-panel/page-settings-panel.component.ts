import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, Output } from '@angular/core';
import { MJPageEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
    PagePasswordChangeOutcome,
    PagePasswordChangeRequestedEventArgs,
    RecordOpenRequestedEventArgs,
} from '../pages-events';

/** Minimum custom passcode length enforced in UI (matches server validation). */
export const PAGE_SETTINGS_MIN_PASSWORD_LENGTH = 4; // Matches @memberjunction/encryption DEFAULT_MIN_PASSWORD_LENGTH
/** Maximum custom passcode length enforced in UI (matches server validation). */
export const PAGE_SETTINGS_MAX_PASSWORD_LENGTH = 100; // Matches @memberjunction/encryption DEFAULT_MAX_PASSWORD_LENGTH
/** Maximum passcode hint length enforced in UI (matches NVARCHAR(255)). */
export const PAGE_SETTINGS_MAX_HINT_LENGTH = 255; // Matches [__mj].[Page].[PasswordHint] NVARCHAR(255)

/**
 * `<mj-page-settings-panel>` — Page Settings & Per-Page Password Protection panel.
 *
 * Lets authors enable, set, rotate, generate (one-click memorable passcode), hint, or remove
 * passcode protection for the selected `MJ: Pages` record. All mutations emit
 * `PasswordChangeRequested` so the host invokes the `Pages: Set Page Password` server action
 * (never writing `PasswordHash` directly from the client).
 */
@Component({
    standalone: true,
    selector: 'mj-page-settings-panel',
    imports: [MJAlertComponent, MJButtonDirective, MJEmptyStateComponent],
    templateUrl: './page-settings-panel.component.html',
    styleUrls: ['./page-settings-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageSettingsPanelComponent extends BaseAngularComponent {
    private readonly cdr = inject(ChangeDetectorRef);

    private _page: MJPageEntity | null = null;
    private _lastOutcome: PagePasswordChangeOutcome | null = null;

    public readonly MinPasswordLength = PAGE_SETTINGS_MIN_PASSWORD_LENGTH;
    public readonly MaxPasswordLength = PAGE_SETTINGS_MAX_PASSWORD_LENGTH;
    public readonly MaxHintLength = PAGE_SETTINGS_MAX_HINT_LENGTH;

    public RequirePasscode = false;
    public PasscodeInput = '';
    public ShowPasscode = false;
    public HintInput = '';
    public ValidationError: string | null = null;
    public StatusMessage: string | null = null;
    public ErrorMessage: string | null = null;
    public GeneratedPassword: string | null = null;
    public Copied = false;

    @Input()
    set Page(value: MJPageEntity | null) {
        const switchedPage = !UUIDsEqual(value?.ID ?? null, this._page?.ID ?? null);
        this._page = value;
        if (switchedPage) {
            this.resetFormFromPage(value);
        } else if (value) {
            this.RequirePasscode = Boolean(value.IsPasswordProtected);
            this.HintInput = value.PasswordHint ?? '';
        }
        this.cdr.markForCheck();
    }
    get Page(): MJPageEntity | null {
        return this._page;
    }

    @Input() IsBusy = false;

    @Input()
    set LastOutcome(value: PagePasswordChangeOutcome | null) {
        this._lastOutcome = value;
        if (!value || !this._page || !UUIDsEqual(value.PageID, this._page.ID)) {
            return;
        }
        this.ValidationError = null;
        if (value.Success) {
            this.ErrorMessage = null;
            this.StatusMessage = value.Message;
            this.PasscodeInput = '';
            this.ShowPasscode = false;
            this.Copied = false;
            if (value.IsPasswordProtected !== undefined) {
                this.RequirePasscode = value.IsPasswordProtected;
            }
            if (value.PasswordHint !== undefined) {
                this.HintInput = value.PasswordHint ?? '';
            }
            this.GeneratedPassword = value.Action === 'generate' && value.GeneratedPassword ? value.GeneratedPassword : null;
        } else {
            this.StatusMessage = null;
            this.ErrorMessage = value.Message || 'Updating password protection failed.';
            this.GeneratedPassword = null;
        }
        this.cdr.markForCheck();
    }
    get LastOutcome(): PagePasswordChangeOutcome | null {
        return this._lastOutcome;
    }

    @Output() PasswordChangeRequested = new EventEmitter<PagePasswordChangeRequestedEventArgs>();
    @Output() RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();

    public get IsCurrentlyProtected(): boolean {
        return Boolean(this._page?.IsPasswordProtected);
    }

    public get PasswordUpdatedLabel(): string | null {
        const raw = this._page?.PasswordUpdatedAt;
        if (!raw) return null;
        const date = raw instanceof Date ? raw : new Date(raw);
        return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
    }

    public OnToggleRequirePasscode(checked: boolean): void {
        this.RequirePasscode = checked;
        this.ValidationError = null;
        this.ErrorMessage = null;
        if (!checked && !this.IsCurrentlyProtected) {
            this.PasscodeInput = '';
            this.GeneratedPassword = null;
        }
        this.cdr.markForCheck();
    }

    public OnPasscodeInput(value: string): void {
        this.PasscodeInput = value;
        this.ValidationError = null;
        this.cdr.markForCheck();
    }

    public OnHintInput(value: string): void {
        this.HintInput = value;
        this.ValidationError = null;
        this.cdr.markForCheck();
    }

    public ToggleShowPasscode(): void {
        this.ShowPasscode = !this.ShowPasscode;
        this.cdr.markForCheck();
    }

    public SaveCustomPasscode(): void {
        const page = this._page;
        if (!page || this.IsBusy) return;

        const password = this.PasscodeInput;
        if (password.length < PAGE_SETTINGS_MIN_PASSWORD_LENGTH) {
            this.ValidationError = `Passcode must be at least ${PAGE_SETTINGS_MIN_PASSWORD_LENGTH} characters.`;
            this.cdr.markForCheck();
            return;
        }
        if (password.length > PAGE_SETTINGS_MAX_PASSWORD_LENGTH) {
            this.ValidationError = `Passcode must be at most ${PAGE_SETTINGS_MAX_PASSWORD_LENGTH} characters.`;
            this.cdr.markForCheck();
            return;
        }
        const trimmedHint = this.HintInput.trim();
        if (trimmedHint.length > PAGE_SETTINGS_MAX_HINT_LENGTH) {
            this.ValidationError = `Passcode hint must be at most ${PAGE_SETTINGS_MAX_HINT_LENGTH} characters.`;
            this.cdr.markForCheck();
            return;
        }

        this.ValidationError = null;
        this.ErrorMessage = null;
        this.StatusMessage = null;
        this.GeneratedPassword = null;
        this.PasswordChangeRequested.emit(
            new PagePasswordChangeRequestedEventArgs(page.ID, 'set', password, trimmedHint || null),
        );
    }

    public GeneratePasscode(): void {
        const page = this._page;
        if (!page || this.IsBusy) return;

        const trimmedHint = this.HintInput.trim();
        if (trimmedHint.length > PAGE_SETTINGS_MAX_HINT_LENGTH) {
            this.ValidationError = `Passcode hint must be at most ${PAGE_SETTINGS_MAX_HINT_LENGTH} characters.`;
            this.cdr.markForCheck();
            return;
        }

        this.ValidationError = null;
        this.ErrorMessage = null;
        this.StatusMessage = null;
        this.GeneratedPassword = null;
        this.PasswordChangeRequested.emit(
            new PagePasswordChangeRequestedEventArgs(page.ID, 'generate', undefined, trimmedHint || null),
        );
    }

    public RemovePassword(): void {
        const page = this._page;
        if (!page || this.IsBusy) return;

        this.ValidationError = null;
        this.ErrorMessage = null;
        this.StatusMessage = null;
        this.GeneratedPassword = null;
        this.PasswordChangeRequested.emit(new PagePasswordChangeRequestedEventArgs(page.ID, 'clear'));
    }

    public CancelRemoval(): void {
        this.RequirePasscode = this.IsCurrentlyProtected;
        this.ValidationError = null;
        this.cdr.markForCheck();
    }

    public async CopyGeneratedPassword(): Promise<void> {
        if (!this.GeneratedPassword) return;
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(this.GeneratedPassword);
                this.Copied = true;
                this.cdr.markForCheck();
            }
        } catch {
            // Clipboard API unavailable in restricted contexts; user can still select the code manually.
        }
    }

    public DismissGeneratedPassword(): void {
        this.GeneratedPassword = null;
        this.Copied = false;
        this.cdr.markForCheck();
    }

    public OpenPageRecord(): void {
        if (this._page?.ID) {
            this.RecordOpenRequested.emit(new RecordOpenRequestedEventArgs('MJ: Pages', this._page.ID));
        }
    }

    private resetFormFromPage(page: MJPageEntity | null): void {
        this.RequirePasscode = Boolean(page?.IsPasswordProtected);
        this.PasscodeInput = '';
        this.ShowPasscode = false;
        this.HintInput = page?.PasswordHint ?? '';
        this.ValidationError = null;
        this.StatusMessage = null;
        this.ErrorMessage = null;
        this.GeneratedPassword = null;
        this.Copied = false;
    }
}
