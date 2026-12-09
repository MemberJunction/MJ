/** Name of the global Application Setting that holds the Teams publisher details. */
export const TEAMS_PUBLISHER_DETAILS_SETTING = 'Teams.PublisherDetails';

/** Publisher details that every Teams app package of this MJ instance uses. */
export interface ITeamsPublisherDetails {
    /** Organization that publishes the apps, at most 32 characters. */
    PublisherName: string;
    WebsiteURL: string;
    PrivacyURL: string;
    TermsURL: string;
    /** Tenant ID that the publish dialog fills in for a new bot. */
    DefaultTenantID?: string | null;
    /** Icon background color, `#RRGGBB`. */
    AccentColor?: string | null;
}

/** The publisher fields that a Teams app package needs. */
export type RequiredPublisherField = 'PublisherName' | 'WebsiteURL' | 'PrivacyURL' | 'TermsURL';

const REQUIRED_PUBLISHER_FIELDS: readonly RequiredPublisherField[] = ['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL'];

/** Reads the setting value. Returns null when it is empty, not JSON or not an object. */
export function ParseTeamsPublisherDetails(value: string | null | undefined): ITeamsPublisherDetails | null {
    if (!value) {
        return null;
    }
    try {
        const parsed: object | null = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ITeamsPublisherDetails) : null;
    } catch {
        return null;
    }
}

/** The required publisher fields that are empty. */
export function MissingPublisherFields(details: Partial<ITeamsPublisherDetails> | null): RequiredPublisherField[] {
    return REQUIRED_PUBLISHER_FIELDS.filter((field) => !details?.[field]?.trim());
}
