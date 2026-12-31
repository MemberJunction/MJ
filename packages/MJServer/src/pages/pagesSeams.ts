/**
 * @fileoverview Dependency seams for the MJ Pages edge: split-test assignment, BrandKit
 * resolution, and page-view enrichment. Defaults use the real engines; tests and future services
 * (visitor enrichment, CDP sync) plug in their own implementations.
 * @module @memberjunction/server/pages
 */
import { LogError, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJPageEntity, type MJPageVersionEntity, type ResolvedBrandKit } from '@memberjunction/core-entities';
import type { IBrandKitStyleInput, IBrandWebTokensInput } from '@memberjunction/public-pages-core';
import type { AssignSubjectInput, AssignSubjectResult, RecordExposureInput, RecordExposureResult, SplitTestExecutionOptions } from '@memberjunction/split-tests';
import type { PublicClientIdentity, PublicTrackingContext } from '@memberjunction/global';
import type { PublicHttpRequestLike } from '../publicEdge/PublicClientIdentityResolver.js';
import type { PageConsentDecision } from './pagesConsent.js';
import type { PageEngagementEventInput, PagesDataProvider } from './pagesData.js';

/** Assigns split-test variants (default: `SplitTestEngine.Instance`). */
export interface IPagesSplitTestAssigner {
    Assign(input: AssignSubjectInput, options: SplitTestExecutionOptions): Promise<AssignSubjectResult>;
    RecordExposure?(input: RecordExposureInput, options: SplitTestExecutionOptions): Promise<RecordExposureResult>;
}

/** Input to {@link IPagesBrandResolver.Resolve}. */
export interface PageBrandResolutionInput {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    Provider: PagesDataProvider;
    ContextUser: UserInfo;
}

/** BrandKit tokens resolved for a page render. */
export interface PageBrandResolution {
    Style: IBrandKitStyleInput | null;
    WebTokens: IBrandWebTokensInput | null;
    /** The immutable `MJ: Brand Kit Versions` ID the tokens came from, when known. */
    BrandKitVersionID: string | null;
    /** Optional brand display name (from `MJ: Brands` or `MJ: Brand Kits`) for lock screens and chrome. */
    BrandName?: string | null;
}

/** Resolves BrandKit tokens for a page (default: {@link DefaultPagesBrandResolver}). */
export interface IPagesBrandResolver {
    Resolve(input: PageBrandResolutionInput): Promise<PageBrandResolution | null>;
}

/** Context handed to page-view enrichers. */
export interface PageViewEnrichmentContext {
    Page: MJPageEntity;
    Request: PublicHttpRequestLike;
    Consent: PageConsentDecision;
    ClientIdentity: PublicClientIdentity | null;
    TrackingContext: PublicTrackingContext | null;
}

/**
 * Adds data to a page-view event before it is saved (for example a visitor service attaching
 * a resolved `VisitorID`). Enrichers must respect `Consent.AnalyticsAllowed`.
 */
export interface IPageViewEnricher {
    EnrichPageView(event: PageEngagementEventInput, context: PageViewEnrichmentContext): Promise<void> | void;
}

/**
 * Resolves page branding through `BrandKitEngine`.
 *
 * - A version with a `PinnedBrandKitVersionID` renders ONLY from that immutable snapshot. If the
 *   snapshot cannot be resolved the page renders with neutral default tokens (and the failure is
 *   logged) — it never silently follows the live, mutable kit.
 * - Legacy versions published before pinning existed (no pin) follow the page's BrandKit / Brand.
 * - Pages with neither resolve to null (neutral defaults).
 */
export class DefaultPagesBrandResolver implements IPagesBrandResolver {
    public async Resolve(input: PageBrandResolutionInput): Promise<PageBrandResolution | null> {
        const pinned = input.Version.PinnedBrandKitVersionID;
        if (!pinned && !input.Page.BrandKitID && !input.Page.BrandID) {
            return null;
        }
        const engine = BrandKitEngine.Instance;
        await engine.Config(false, input.ContextUser, input.Provider);
        if (pinned) {
            const snapshot = await engine.ResolveBrandKit({ brandKitVersionId: pinned });
            if (!snapshot) {
                LogError(`[Pages] Pinned BrandKit version ${pinned} for page version ${input.Version.ID} could not be resolved; rendering neutral tokens.`);
            }
            return snapshot ? ToPageBrandResolution(snapshot) : null;
        }
        const live: ResolvedBrandKit | null = await engine.ResolveBrandKit({ brandKitId: input.Page.BrandKitID, brandId: input.Page.BrandID });
        return live ? ToPageBrandResolution(live) : null;
    }
}

/** Maps an engine-resolved BrandKit onto the renderer's brand input. */
export function ToPageBrandResolution(resolved: ResolvedBrandKit): PageBrandResolution {
    return {
        Style: resolved.Style ? { Palette: resolved.Style.Palette ?? [], Typography: resolved.Style.Typography ?? [] } : null,
        WebTokens: resolved.WebTokens ?? null,
        BrandKitVersionID: resolved.BrandKitVersion?.ID ?? null,
        BrandName: resolved.Brand?.Name ?? resolved.BrandKit?.Name ?? null,
    };
}
