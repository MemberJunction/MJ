/**
 * @fileoverview Parameter and result types for {@link AIDocumentParserRunner}.
 *
 * @module @memberjunction/ai-prompts
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    AIAPIKey,
    AICredentialScope,
    BaseDocumentParser,
    ParsePageMimeType,
    ParsePageOptions,
    ParsePageResult,
} from '@memberjunction/ai';

/** Options for resolving a {@link BaseDocumentParser} candidate through `AIEngine`. */
export interface DocumentParserSelectionOptions {
    /** User on whose behalf `AIEngine` and credentials are resolved. Required on the server. */
    ContextUser: UserInfo;
    /** Optional metadata provider to scope `AIEngine` reads. */
    Provider?: IMetadataProvider;
    /** Optional `MJ: AI Models.ID` to pin a specific model. */
    ModelID?: string;
    /** Optional `MJ: AI Models.Name` (case-insensitive) to pin a specific model. */
    ModelName?: string;
    /** Optional `MJ: AI Vendors.Name` (case-insensitive) to prefer/pin a specific vendor. */
    VendorName?: string;
    /** Optional per-call API keys keyed by driver class. */
    APIKeys?: AIAPIKey[];
    /** Optional credential scope controlling whether platform or environment credentials may be used. */
    CredentialScope?: AICredentialScope;
    /** Optional per-request `MJ: Credentials.ID` override. */
    CredentialID?: string;
}

/** A resolved, ready-to-call document parser driver and its catalog metadata. */
export interface ResolvedDocumentParser {
    /** Instantiated `BaseDocumentParser` driver ready for {@link BaseDocumentParser.ParsePage}. */
    Driver: BaseDocumentParser;
    /** Catalog `MJ: AI Models.ID`. */
    ModelID: string;
    /** Catalog `MJ: AI Models.Name`. */
    ModelName: string;
    /** Catalog `MJ: AI Vendors.ID`, if resolved via a vendor row. */
    VendorID?: string;
    /** Catalog `MJ: AI Vendors.Name`, if available. */
    VendorName?: string;
    /** Registered `BaseDocumentParser` driver class key. */
    DriverClass: string;
    /** Vendor-specific API model identifier (`MJ: AI Model Vendors.APIName` or `MJ: AI Models.APIName`). */
    APIName?: string;
}

/** Input parameters for running single-page parsing through {@link AIDocumentParserRunner}. */
export interface AIDocumentParserRunParams extends DocumentParserSelectionOptions {
    /** Rendered page image bytes (PNG or JPEG). */
    Image: Uint8Array;
    /** MIME type of {@link Image}. */
    MimeType: ParsePageMimeType;
    /** 1-based page number. */
    PageNumber: number;
    /** Optional parsing switches forwarded to `BaseDocumentParser.ParsePage`. */
    Options?: ParsePageOptions;
    /** Optional abort signal cancelling the in-flight request. */
    Signal?: AbortSignal;
    /** Optional per-page timeout in milliseconds. */
    TimeoutMS?: number;
    /**
     * Optional pre-resolved candidate list from {@link AIDocumentParserRunner.ResolveCandidates}.
     * When supplied (e.g. by `DocumentLayoutService` across a multi-page document), per-page calls
     * reuse these instantiated drivers instead of re-running `AIEngine.Config` and credential lookups.
     */
    PreResolvedCandidates?: readonly ResolvedDocumentParser[];
}

/** Result returned by {@link AIDocumentParserRunner.ParsePage}. */
export interface AIDocumentParserRunResult {
    /** True when the page was parsed successfully. */
    Success: boolean;
    /** Parsed page payload when {@link Success} is true. */
    Result?: ParsePageResult;
    /** Error message when {@link Success} is false. */
    ErrorMessage?: string;
    /** Structured failure category so callers can map `NO_PARSER_CONFIGURED` vs `PARSER_ERROR`. */
    ErrorCode?: 'NO_PARSER_CONFIGURED' | 'CANCELLED' | 'PARSER_ERROR';
    /** Catalog model ID that answered (or was attempted). */
    ModelID?: string;
    /** Catalog model name that answered. */
    ModelName?: string;
    /** Catalog vendor name that answered. */
    VendorName?: string;
    /** Registered driver class that answered. */
    DriverClass?: string;
    /** Wall-clock execution time in milliseconds. */
    ExecutionTimeMS: number;
}
