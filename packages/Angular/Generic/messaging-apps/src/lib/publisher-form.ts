import { IsHexColor, IsValidTeamsTenant, type ITeamsPublisherDetails } from '@memberjunction/core-entities';

/** The values of the publisher details dialog. */
export interface PublisherFormValues {
    PublisherName: string;
    WebsiteURL: string;
    PrivacyURL: string;
    TermsURL: string;
    DefaultTenantID: string;
    AccentColor: string;
}

/** An error of one publisher field. */
export interface PublisherFieldError {
    Field: keyof PublisherFormValues;
    Message: string;
}

/** Teams limits developer.name to 32 characters. */
export const PUBLISHER_NAME_MAX_LENGTH = 32;

/** Icon background colors the dialog offers. They are Teams icon colors, not page colors. */
export const ICON_COLOR_CHOICES: readonly { Label: string; Value: string }[] = [
    { Label: 'Blue', Value: '#0076B6' },
    { Label: 'Violet', Value: '#6D28D9' },
    { Label: 'Teal', Value: '#0F766E' },
    { Label: 'Amber', Value: '#B45309' },
    { Label: 'Slate', Value: '#334155' },
];

const URL_FIELDS: readonly ('WebsiteURL' | 'PrivacyURL' | 'TermsURL')[] = ['WebsiteURL', 'PrivacyURL', 'TermsURL'];

/** The form values of saved details. Missing values become empty strings. */
export function PublisherFormFrom(details: ITeamsPublisherDetails | null): PublisherFormValues {
    return {
        PublisherName: details?.PublisherName ?? '',
        WebsiteURL: details?.WebsiteURL ?? '',
        PrivacyURL: details?.PrivacyURL ?? '',
        TermsURL: details?.TermsURL ?? '',
        DefaultTenantID: details?.DefaultTenantID ?? '',
        AccentColor: details?.AccentColor ?? '',
    };
}

function isHttpsURL(value: string): boolean {
    if (!value.startsWith('https://')) {
        return false;
    }
    try {
        new URL(value);
        return true;
    } catch {
        return false;
    }
}

/** The errors of the publisher form. Empty when the values can be saved. */
export function CheckPublisherForm(values: PublisherFormValues): PublisherFieldError[] {
    const errors: PublisherFieldError[] = [];
    const name = values.PublisherName.trim();
    if (!name) {
        errors.push({ Field: 'PublisherName', Message: 'Enter the developer name.' });
    } else if (name.length > PUBLISHER_NAME_MAX_LENGTH) {
        errors.push({ Field: 'PublisherName', Message: `Use at most ${PUBLISHER_NAME_MAX_LENGTH} characters.` });
    }
    for (const field of URL_FIELDS) {
        if (!isHttpsURL(values[field].trim())) {
            errors.push({ Field: field, Message: 'Enter a full URL that starts with https://' });
        }
    }
    const tenant = values.DefaultTenantID.trim();
    if (tenant && !IsValidTeamsTenant(tenant)) {
        errors.push({ Field: 'DefaultTenantID', Message: 'Enter a tenant GUID or botframework.com, or leave it empty.' });
    }
    const color = values.AccentColor.trim();
    if (color && !IsHexColor(color)) {
        errors.push({ Field: 'AccentColor', Message: 'Enter a color as #RRGGBB.' });
    }
    return errors;
}

/** The details to save. Values are trimmed; empty optional values become null. */
export function ToPublisherDetails(values: PublisherFormValues): ITeamsPublisherDetails {
    return {
        PublisherName: values.PublisherName.trim(),
        WebsiteURL: values.WebsiteURL.trim(),
        PrivacyURL: values.PrivacyURL.trim(),
        TermsURL: values.TermsURL.trim(),
        DefaultTenantID: values.DefaultTenantID.trim() || null,
        AccentColor: values.AccentColor.trim() || null,
    };
}

/** What the App listing dialog knows when it writes its footer text. */
export interface PublisherFooterState {
    LoadFailed: boolean;
    SaveFailed: boolean;
    /** The reason of the failed save, when it is known. */
    SaveError: string | null;
    /** How many fields have an error. */
    ErrorCount: number;
    /** How many fields the user changed or left. */
    TouchedCount: number;
}

/** The footer text of the App listing dialog: the load or save failure, or how many fields need a fix. */
export function PublisherFooterText(state: PublisherFooterState): string | null {
    if (state.LoadFailed) {
        return 'The App listing could not be loaded.';
    }
    if (state.SaveFailed) {
        return state.SaveError ? `The save failed: ${state.SaveError}` : 'The save failed.';
    }
    if (state.ErrorCount === 0 || state.TouchedCount === 0) {
        return null;
    }
    return `Fix ${state.ErrorCount} ${state.ErrorCount === 1 ? 'field' : 'fields'} to save`;
}
