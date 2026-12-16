/**
 * @fileoverview Core Action `Pages: Publish Page`.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError, RunInEntityTransaction, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJPageEntity, type MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ParseAndSanitizePageSpec } from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction, SaveOrThrow } from './BasePagesAction.js';

/** Result of pinning the page's BrandKit. */
export interface BrandKitPinResult {
    /** Immutable `MJ: Brand Kit Versions` ID pinned to the published version, or null when the page has no BrandKit. */
    BrandKitVersionID: string | null;
    /** Non-fatal notes (for example a BrandKit version auto-published to make the pin possible). */
    Warnings: string[];
}

/** What a publish changed. */
interface PublishOutcome {
    PublishedAt: Date;
    SupersededVersionIDs: string[];
    UsedTransaction: boolean;
}

/**
 * Publishes a Draft `MJ: Page Versions` row (the named `PageVersionID`, or the newest Draft of
 * `PageID`): validates and re-sanitizes `SpecJSON`, pins `PinnedBrandKitVersionID` through
 * `BrandKitEngine` (so later BrandKit edits never restyle this version), marks prior Published
 * versions `Superseded`, stamps `PublishedAt`/`PublishedByUserID`, and points the page at it
 * (`Status = 'Published'`, `CurrentPublishedVersionID`) — atomically via `RunInEntityTransaction`
 * when the provider supports entity transactions.
 *
 * Outputs: `PageID`, `PublishedVersionID`, `VersionNumber`, `PinnedBrandKitVersionID`,
 * `PublishedAt`, `SupersededVersionIDs`, `Warnings`.
 */
@RegisterClass(BaseAction, 'Pages: Publish Page')
export class PublishPageAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const provider = await this.ResolveProvider(params);
            const data = new PagesDataAccess(provider, params.ContextUser);
            const target = await this.resolveTarget(params, data);
            if ('Result' in target) return target.Result;
            const parsed = ParseAndSanitizePageSpec(target.Version.SpecJSON);
            if (!parsed.Validation.Valid || !parsed.Spec) return this.SpecValidationFailed(params, parsed.Validation.Errors);
            target.Version.SpecJSON = JSON.stringify(parsed.Spec);
            const pin = await this.ResolveBrandKitPin(target.Page, provider, params.ContextUser);
            const outcome = await this.publish(provider, params.ContextUser, target, pin.BrandKitVersionID);
            this.writeOutputs(params, target, pin, outcome);
            return this.Succeed(`Published version ${target.Version.VersionNumber} of '${target.Page.Name}'.`);
        } catch (error) {
            return this.HandleError('Pages: Publish Page', error instanceof Error ? error : String(error));
        }
    }

    private async resolveTarget(params: RunActionParams, data: PagesDataAccess): Promise<{ Page: MJPageEntity; Version: MJPageVersionEntity; Others: MJPageVersionEntity[] } | { Result: ActionResultSimple }> {
        const versionID = this.GetStringParam(params, 'PageVersionID');
        const pageIDParam = this.GetStringParam(params, 'PageID');
        if (!versionID && !pageIDParam) return { Result: this.MissingParameter('PageVersionID or PageID') };
        const named = versionID ? await data.LoadVersion(versionID) : null;
        if (versionID && !named) return { Result: this.Fail('NOT_FOUND', `Page version '${versionID}' was not found.`) };
        const pageID = named?.PageID ?? pageIDParam!;
        if (named && pageIDParam && !UUIDsEqual(named.PageID, pageIDParam)) return { Result: this.InvalidParameter('PageVersionID does not belong to PageID.') };
        const page = await data.LoadPage(pageID);
        if (!page) return { Result: this.Fail('NOT_FOUND', `Page '${pageID}' was not found.`) };
        const versions = await data.ListVersions(page.ID);
        const version = named ? versions.find((v) => UUIDsEqual(v.ID, named.ID)) ?? named : versions.find((v) => v.Status === 'Draft');
        if (!version) return { Result: this.Fail('NO_DRAFT', `Page '${page.Name}' has no Draft version to publish.`) };
        if (version.Status !== 'Draft') return { Result: this.Fail('VERSION_NOT_DRAFT', `Version ${version.VersionNumber} is ${version.Status}; only Draft versions can be published.`) };
        return { Page: page, Version: version, Others: versions.filter((v) => !UUIDsEqual(v.ID, version.ID)) };
    }

    /**
     * Resolves the immutable BrandKit version to pin. Follows the page's BrandKit (or its Brand's
     * default kit); when that kit has never been published, publishes its current state once so the
     * page can pin an immutable snapshot. Protected so hosts and tests can supply another strategy.
     */
    protected async ResolveBrandKitPin(page: MJPageEntity, provider: PagesDataProvider, user: UserInfo): Promise<BrandKitPinResult> {
        if (!page.BrandKitID && !page.BrandID) {
            return { BrandKitVersionID: null, Warnings: [] };
        }
        const engine = BrandKitEngine.Instance;
        await engine.Config(false, user, provider);
        const resolved = await engine.ResolveBrandKit({ brandKitId: page.BrandKitID, brandId: page.BrandID });
        if (!resolved) {
            return { BrandKitVersionID: null, Warnings: ['The page BrandKit could not be resolved; publishing with default tokens.'] };
        }
        if (resolved.BrandKitVersion?.Status === 'Published') {
            return { BrandKitVersionID: resolved.BrandKitVersion.ID, Warnings: [] };
        }
        const published = await engine.PublishBrandKitVersion({ brandKitId: resolved.BrandKit.ID, publishedByUser: user, provider, changeSummary: `Snapshot pinned by publishing page '${page.Name}'.` });
        if (!published.Success || !published.Version) {
            LogError(`[Pages: Publish Page] BrandKit snapshot failed: ${published.ErrorMessage ?? 'unknown error'}`);
            return { BrandKitVersionID: null, Warnings: [`BrandKit snapshot failed (${published.ErrorMessage ?? 'unknown error'}); publishing unpinned.`] };
        }
        return { BrandKitVersionID: published.Version.ID, Warnings: [`BrandKit '${resolved.BrandKit.Name}' had no published version; version ${published.Version.VersionNumber} was published and pinned.`] };
    }

    private async publish(
        provider: PagesDataProvider,
        user: UserInfo,
        target: { Page: MJPageEntity; Version: MJPageVersionEntity; Others: MJPageVersionEntity[] },
        pinnedBrandKitVersionID: string | null,
    ): Promise<PublishOutcome> {
        const publishedAt = new Date();
        const superseded = target.Others.filter((v) => v.Status === 'Published');
        await RunInEntityTransaction(provider, async () => {
            for (const prior of superseded) {
                prior.Status = 'Superseded';
                await SaveOrThrow(prior, 'MJ: Page Versions');
            }
            target.Version.Status = 'Published';
            target.Version.PublishedAt = publishedAt;
            target.Version.PublishedByUserID = user.ID;
            target.Version.PinnedBrandKitVersionID = pinnedBrandKitVersionID;
            await SaveOrThrow(target.Version, 'MJ: Page Versions');
            target.Page.Status = 'Published';
            target.Page.CurrentPublishedVersionID = target.Version.ID;
            await SaveOrThrow(target.Page, 'MJ: Pages');
        });
        return { PublishedAt: publishedAt, SupersededVersionIDs: superseded.map((v) => v.ID), UsedTransaction: provider.SupportsEntityTransactions === true };
    }

    private writeOutputs(params: RunActionParams, target: { Page: MJPageEntity; Version: MJPageVersionEntity }, pin: BrandKitPinResult, outcome: PublishOutcome): void {
        this.AddOutput(params, 'PageID', target.Page.ID);
        this.AddOutput(params, 'PublishedVersionID', target.Version.ID);
        this.AddOutput(params, 'VersionNumber', target.Version.VersionNumber);
        this.AddOutput(params, 'PinnedBrandKitVersionID', pin.BrandKitVersionID);
        this.AddOutput(params, 'PublishedAt', outcome.PublishedAt.toISOString());
        this.AddOutput(params, 'SupersededVersionIDs', outcome.SupersededVersionIDs);
        this.AddOutput(params, 'UsedTransaction', outcome.UsedTransaction);
        this.AddOutput(params, 'Warnings', pin.Warnings);
    }
}
