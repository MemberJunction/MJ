/**
 * @fileoverview Dependency seams for the MJ Pages edge: split-test assignment, BrandKit
 * resolution, and page-view enrichment. Defaults use the real engines; tests and future services
 * (visitor enrichment, CDP sync) plug in their own implementations.
 * @module @memberjunction/server/pages
 */
import type { UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJPageEntity, type MJPageVersionEntity, type ResolvedBrandKit } from '@memberjunction/core-entities';
import type { IBrandKitStyleInput, IBrandWebTokensInput } from '@memberjunction/public-pages-core';
import type { AssignSubjectInput, AssignSubjectResult, SplitTestExecutionOptions } from '@memberjunction/split-tests';
import type { PublicClientIdentity, PublicTrackingContext } from '@memberjunction/global';
import type { PublicHttpRequestLike } from '../publicEdge/PublicClientIdentityResolver.js';
import type { PageConsentDecision } from './pagesConsent.js';
import type { PageEngagementEventInput, PagesDataProvider } from './pagesData.js';

/** Assigns split-test variants (default: `SplitTestEngine.Instance`). */
export interface IPagesSplitTestAssigner {
    Assign(input: AssignSubjectInput, options: SplitTestExecutionOptions): Promise<AssignSubjectResult>;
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
 * Resolves page branding through `BrandKitEngine`: the version's pinned `PinnedBrandKitVersionID`
 * first (so later BrandKit edits never restyle a published page), then the page's BrandKit /
 * Brand, else null (neutral defaults).
 */
export class DefaultPagesBrandResolver implements IPagesBrandResolver {
    public async Resolve(input: PageBrandResolutionInput): Promise<PageBrandResolution | null> {
        const engine = BrandKitEngine.Instance;
        await engine.Config(false, input.ContextUser, input.Provider);
        let resolved: ResolvedBrandKit | null = null;
        if (input.Version.PinnedBrandKitVersionID) {
            resolved = await engine.ResolveBrandKit({ brandKitVersionId: input.Version.PinnedBrandKitVersionID });
        }
        if (!resolved && (input.Page.BrandKitID || input.Page.BrandID)) {
            resolved = await engine.ResolveBrandKit({ brandKitId: input.Page.BrandKitID, brandId: input.Page.BrandID });
        }
        return resolved ? ToPageBrandResolution(resolved) : null;
    }
}

/** Maps an engine-resolved BrandKit onto the renderer's brand input. */
export function ToPageBrandResolution(resolved: ResolvedBrandKit): PageBrandResolution {
    return {
        Style: resolved.Style ? { Palette: resolved.Style.Palette ?? [], Typography: resolved.Style.Typography ?? [] } : null,
        WebTokens: resolved.WebTokens ?? null,
        BrandKitVersionID: resolved.BrandKitVersion?.ID ?? null,
    };
}
