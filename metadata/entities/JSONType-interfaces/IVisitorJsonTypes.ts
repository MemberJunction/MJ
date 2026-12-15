/**
 * JSON shapes for `MJ: Visitors` (`EnrichmentProfile`, `FirstTouchAttribution`,
 * `LastTouchAttribution`, and `Configuration`) and `MJ: Communication Endpoints` (`AgentMetadataJSON`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** Third-party inferred visitor enrichment profile kept isolated from CRM Principal tables until verified. */
export interface IVisitorEnrichmentProfile {
    /** Enrichment vendor name (for example RB2B, Clearbit, 6sense). */
    Provider: string;
    /** ISO-8601 timestamp when the enrichment match was recorded. */
    MatchedAt: string;
    /** Confidence score between 0 and 1. */
    Confidence?: number;
    /** Inferred email address (never auto-written to CRM Person without verification). */
    Email?: string;
    /** Inferred full name. */
    FullName?: string;
    /** Inferred job title. */
    Title?: string;
    /** Inferred company or organization name. */
    CompanyName?: string;
    /** Inferred company domain. */
    CompanyDomain?: string;
    /** Inferred LinkedIn profile URL. */
    LinkedInURL?: string;
    /** Optional external vendor match/reference ID. */
    RawRef?: string;
}

/** Attribution touch snapshot stored in `Visitor.FirstTouchAttribution` and `Visitor.LastTouchAttribution`. */
export interface IVisitorAttributionSnapshot {
    /** ISO-8601 timestamp when the touch was captured. */
    CapturedAt?: string;
    /** Sanitized landing or interaction URL. */
    PageURL?: string;
    /** Referrer hostname. */
    ReferrerHost?: string;
    /** Campaign code if present. */
    CampaignCode?: string;
    /** utm_source parameter. */
    UTMSource?: string;
    /** utm_medium parameter. */
    UTMMedium?: string;
    /** utm_campaign parameter. */
    UTMCampaign?: string;
    /** utm_term parameter. */
    UTMTerm?: string;
    /** utm_content parameter. */
    UTMContent?: string;
    /** Advertising click identifier (gclid, gbraid, wbraid, fbclid, msclkid, li_fat_id). */
    ClickID?: string;
    /** Captured allowlisted first-party cookies. */
    Cookies?: Record<string, string>;
}

/** `Visitor.Configuration` — consent details, device/locale hints, and extensible visitor metadata. */
export interface IVisitorConfiguration {
    /** Granular consent categories (for example analytics, personalization, enrichment). */
    ConsentCategories?: Record<string, boolean>;
    /** Whether the browser sent Sec-GPC: 1 (Global Privacy Control). */
    GlobalPrivacyControl?: boolean;
    /** Last observed BCP-47 locale preference. */
    Locale?: string;
    /** Last observed IANA timezone. */
    Timezone?: string;
    /** Optional custom visitor traits. */
    Traits?: Record<string, string | number | boolean>;
    /** Extensible visitor metadata. */
    Custom?: Record<string, unknown>;
}
