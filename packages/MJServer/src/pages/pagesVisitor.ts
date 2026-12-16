/**
 * @fileoverview Visitor resolution seam for MJ Pages.
 *
 * `IPagesVisitorResolver` is the single plug point for visitor identity on public pages. The
 * default {@link DefaultPagesVisitorResolver} keeps a random first-party key in an HttpOnly cookie
 * and stores only its SHA-256 hash on an anonymous `MJ: Visitors` row (so split-test assignments
 * and engagement events satisfy their `VisitorID` foreign keys). A richer visitor service
 * (enrichment, identity stitching, jurisdiction lookup) replaces it by passing its own resolver to
 * `CreatePagesEdgeRouter({ VisitorResolver })` — the router never needs to change.
 * @module @memberjunction/server/pages
 */
import { createHash, randomBytes } from 'node:crypto';
import { LogError, RunView, type UserInfo } from '@memberjunction/core';
import type { MJVisitorEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import type { PagesDataProvider } from './pagesData.js';

/** Cookie holding the raw first-party visitor key. */
export const PAGES_VISITOR_COOKIE = 'mj_vk';
/** Entropy of a minted visitor key. */
export const VISITOR_KEY_BYTES = 32; // 256-bit opaque key; only its SHA-256 hash is persisted

/** Input to {@link IPagesVisitorResolver.ResolveVisitor}. */
export interface PageVisitorResolutionInput {
    Provider: PagesDataProvider;
    ContextUser: UserInfo;
    /** Raw visitor key from the cookie, if any. */
    ExistingVisitorKey: string | null;
    /** Whether a new key may be minted (functional cookies allowed). */
    MayMintKey: boolean;
    /** Whether analytics consent was granted (stored on new visitors). */
    AnalyticsAllowed: boolean;
}

/** Result of visitor resolution. */
export interface PageVisitorResolution {
    /** `MJ: Visitors` ID, or null when no visitor could be resolved/created. */
    VisitorID: string | null;
    /** Raw key to (re)issue in the visitor cookie, or null to leave cookies untouched. */
    VisitorKeyToSet: string | null;
}

/** Plug point for visitor identity (default: {@link DefaultPagesVisitorResolver}). */
export interface IPagesVisitorResolver {
    ResolveVisitor(input: PageVisitorResolutionInput): Promise<PageVisitorResolution>;
}

/** SHA-256 hex hash of a visitor key (the only form ever stored). */
export function HashVisitorKey(key: string): string {
    return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** True for keys this resolver minted (base64url, 43 chars for 32 bytes). */
export function IsWellFormedVisitorKey(key: string | null | undefined): key is string {
    return typeof key === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(key);
}

/** Default anonymous visitor resolver backed by `MJ: Visitors`. */
export class DefaultPagesVisitorResolver implements IPagesVisitorResolver {
    public async ResolveVisitor(input: PageVisitorResolutionInput): Promise<PageVisitorResolution> {
        const existingKey = IsWellFormedVisitorKey(input.ExistingVisitorKey) ? input.ExistingVisitorKey : null;
        if (!existingKey && !input.MayMintKey) {
            return { VisitorID: null, VisitorKeyToSet: null };
        }
        const key = existingKey ?? randomBytes(VISITOR_KEY_BYTES).toString('base64url');
        try {
            const visitorID = await this.findOrCreate(HashVisitorKey(key), input);
            return { VisitorID: visitorID, VisitorKeyToSet: existingKey ? null : key };
        } catch (error) {
            LogError(`[Pages] Visitor resolution failed: ${error instanceof Error ? error.message : String(error)}`);
            return { VisitorID: null, VisitorKeyToSet: null };
        }
    }

    private async findOrCreate(keyHash: string, input: PageVisitorResolutionInput): Promise<string | null> {
        const rv = new RunView(input.Provider);
        const found = await rv.RunView<{ ID: string; MergedIntoVisitorID: string | null }>(
            {
                EntityName: 'MJ: Visitors',
                ExtraFilter: `VisitorKeyHash='${EscapeSQLString(keyHash)}'`,
                Fields: ['ID', 'MergedIntoVisitorID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            input.ContextUser,
        );
        if (found.Success && found.Results.length > 0) {
            return found.Results[0].MergedIntoVisitorID ?? found.Results[0].ID;
        }
        const visitor = await input.Provider.GetEntityObject<MJVisitorEntity>('MJ: Visitors', input.ContextUser);
        visitor.NewRecord();
        visitor.VisitorKeyHash = keyHash;
        visitor.IdentityConfidence = 'Anonymous';
        visitor.TrackingConsentState = input.AnalyticsAllowed ? 'Granted' : 'Unknown';
        visitor.FirstSeenAt = new Date();
        visitor.LastSeenAt = new Date();
        if (!(await visitor.Save())) {
            LogError(`[Pages] Could not create visitor: ${visitor.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return null;
        }
        return visitor.ID;
    }
}
