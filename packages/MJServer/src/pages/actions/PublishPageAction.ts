/**
 * @fileoverview Core Action `Pages: Publish Page`.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJPageEntity, type MJPageVersionEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ParseAndSanitizePageSpec } from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import { BasePagesAction, CompensationBlockedError, PagesActionError, RunCompensatedWrites, RunWithPageLock, type CompensatingWriteLog } from './BasePagesAction.js';
import { ReadPendingSplitTestID, WithPendingSplitTestID } from './pendingSplitTest.js';

/** `ResultCode` returned when the page's BrandKit cannot be pinned to an immutable version. */
export const BRANDKIT_PIN_FAILED = 'BRANDKIT_PIN_FAILED';

/** `ResultCode` returned when the target draft changed (published, superseded, or edited) after it was resolved. */
export const STALE_PUBLICATION = 'STALE_PUBLICATION';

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
    /** The split test promoted from the draft's `PendingSplitTestID`, when any. */
    PromotedSplitTestID: string | null;
}

/** The page and the draft to publish (reloaded again inside the write boundary before any save). */
interface PublishTarget {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
}

/** The persisted state re-read inside the write boundary: the page, the still-Draft target, and every version currently Published. */
interface PublishSnapshot {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    Published: MJPageVersionEntity[];
}

/**
 * Publishes a Draft `MJ: Page Versions` row (the named `PageVersionID`, or the newest Draft of
 * `PageID`): validates and re-sanitizes `SpecJSON`, pins `PinnedBrandKitVersionID` through
 * `BrandKitEngine` (so later BrandKit edits never restyle this version — a page with a BrandKit or
 * Brand that cannot be pinned is REJECTED with `BRANDKIT_PIN_FAILED`, never published unpinned),
 * stamps `PublishedAt`/`PublishedByUserID`, points the page at it (`Status = 'Published'`,
 * `CurrentPublishedVersionID`, plus `SplitTestID` promoted from the draft's
 * `Configuration.Custom.PendingSplitTestID`), and only then marks prior Published versions
 * `Superseded` — so the live page always points at a Published version.
 *
 * Atomicity: inside `RunInEntityTransaction` when the provider supports entity transactions;
 * otherwise every successful write is compensated (version back to Draft, page pointer/status/split
 * test restored, superseded versions back to Published) when a later write fails. Compensation is
 * dependency-aware: the new version is only demoted back to Draft after the persisted page is
 * confirmed to no longer point at it — when the pointer restore failed, the version stays Published
 * and the action fails with `ROLLBACK_RECONCILIATION_REQUIRED` instead of leaving the live page
 * pointing at a Draft.
 *
 * Concurrency: publications of the same page are serialized in-process ({@link RunWithPageLock}),
 * and inside the write boundary the page, the target, and every Published version are reloaded; a
 * target that is no longer an unchanged Draft is rejected with `STALE_PUBLICATION`, so concurrent
 * publishes never leave two Published versions.
 *
 * Outputs: `PageID`, `PublishedVersionID`, `VersionNumber`, `PinnedBrandKitVersionID`,
 * `PublishedAt`, `SupersededVersionIDs`, `SplitTestID`, `PromotedSplitTestID`, `UsedTransaction`, `Warnings` (string[]).
 */
@RegisterClass(BaseAction, 'Pages: Publish Page')
export class PublishPageAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const provider = await this.ResolveProvider(params);
            const data = new PagesDataAccess(provider, params.ContextUser);
            const lockKey = await this.resolveLockPageID(params, data);
            if ('Result' in lockKey) return lockKey.Result;
            return await RunWithPageLock(lockKey.PageID, () => this.publishUnderLock(params, provider, data));
        } catch (error) {
            return this.HandleError('Pages: Publish Page', error instanceof Error ? error : String(error));
        }
    }

    /** The page whose publications must be serialized: the named version's page, else the `PageID` parameter. */
    private async resolveLockPageID(params: RunActionParams, data: PagesDataAccess): Promise<{ PageID: string } | { Result: ActionResultSimple }> {
        const versionID = this.GetStringParam(params, 'PageVersionID');
        const pageIDParam = this.GetStringParam(params, 'PageID');
        if (versionID) {
            const named = await data.LoadVersion(versionID);
            return named ? { PageID: named.PageID } : { Result: this.Fail('NOT_FOUND', `Page version '${versionID}' was not found.`) };
        }
        return pageIDParam ? { PageID: pageIDParam } : { Result: this.MissingParameter('PageVersionID or PageID') };
    }

    /** Resolve, validate, pin, and publish — runs while holding the page's publish lock. */
    private async publishUnderLock(params: RunActionParams, provider: PagesDataProvider, data: PagesDataAccess): Promise<ActionResultSimple> {
        const target = await this.resolveTarget(params, data);
        if ('Result' in target) return target.Result;
        const parsed = ParseAndSanitizePageSpec(target.Version.SpecJSON);
        if (!parsed.Validation.Valid || !parsed.Spec) return this.SpecValidationFailed(params, parsed.Validation.Errors);
        const pin = await this.ResolveBrandKitPin(target.Page, provider, params.ContextUser);
        if ((target.Page.BrandKitID || target.Page.BrandID) && !pin.BrandKitVersionID) {
            return this.Fail(BRANDKIT_PIN_FAILED, `Page '${target.Page.Name}' has a BrandKit/Brand but no immutable BrandKit version could be pinned; publication was aborted.`);
        }
        const outcome = await this.publish(provider, data, params.ContextUser, target, { PinnedBrandKitVersionID: pin.BrandKitVersionID, SpecJSON: JSON.stringify(parsed.Spec) });
        this.writeOutputs(params, outcome.Snapshot, pin, outcome);
        return this.Succeed(`Published version ${outcome.Snapshot.Version.VersionNumber} of '${outcome.Snapshot.Page.Name}'.`);
    }

    private async resolveTarget(params: RunActionParams, data: PagesDataAccess): Promise<PublishTarget | { Result: ActionResultSimple }> {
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
        return { Page: page, Version: version };
    }

    /**
     * Re-reads the page, the target version, and every Published version inside the write boundary
     * (transaction, or the compensated sequence under the page lock). Throws `STALE_PUBLICATION`
     * when the target is no longer a Draft or its spec changed after it was validated.
     */
    private async reloadForWrite(data: PagesDataAccess, target: PublishTarget): Promise<PublishSnapshot> {
        const page = await data.LoadPage(target.Page.ID);
        if (!page) throw new PagesActionError('NOT_FOUND', `Page '${target.Page.ID}' was not found.`);
        const versions = await data.ListVersions(page.ID);
        const version = versions.find((v) => UUIDsEqual(v.ID, target.Version.ID));
        if (!version || version.Status !== 'Draft') {
            throw new PagesActionError(STALE_PUBLICATION, `Version ${target.Version.VersionNumber} is ${version?.Status ?? 'gone'}; another publication changed it first, so this stale publication was rejected.`);
        }
        if (version.SpecJSON !== target.Version.SpecJSON) {
            throw new PagesActionError(STALE_PUBLICATION, `Version ${target.Version.VersionNumber} was edited while it was being published; publish again to include the latest draft.`);
        }
        const published = versions.filter((v) => v.Status === 'Published' && !UUIDsEqual(v.ID, version.ID));
        return { Page: page, Version: version, Published: published };
    }

    /**
     * Resolves the immutable BrandKit version to pin. Follows the page's BrandKit (or its Brand's
     * default kit); when that kit has never been published, publishes its current state once so the
     * page can pin an immutable snapshot. Fails closed: a page with a `BrandKitID`/`BrandID` whose kit
     * cannot be resolved or snapshotted throws `BRANDKIT_PIN_FAILED` (a null pin is returned only
     * when the page has neither). Protected so hosts and tests can supply another strategy.
     */
    protected async ResolveBrandKitPin(page: MJPageEntity, provider: PagesDataProvider, user: UserInfo): Promise<BrandKitPinResult> {
        if (!page.BrandKitID && !page.BrandID) {
            return { BrandKitVersionID: null, Warnings: [] };
        }
        const engine = BrandKitEngine.Instance;
        await engine.Config(false, user, provider);
        const resolved = await engine.ResolveBrandKit({ brandKitId: page.BrandKitID, brandId: page.BrandID });
        if (!resolved) {
            throw new PagesActionError(BRANDKIT_PIN_FAILED, `The BrandKit for page '${page.Name}' could not be resolved; publication was aborted so the page never renders with unpinned styling.`);
        }
        if (resolved.BrandKitVersion?.Status === 'Published') {
            return { BrandKitVersionID: resolved.BrandKitVersion.ID, Warnings: [] };
        }
        const published = await engine.PublishBrandKitVersion({ brandKitId: resolved.BrandKit.ID, publishedByUser: user, provider, changeSummary: `Snapshot pinned by publishing page '${page.Name}'.` });
        if (!published.Success || !published.Version) {
            const reason = published.ErrorMessage ?? 'unknown error';
            LogError(`[Pages: Publish Page] BrandKit snapshot failed: ${reason}`);
            throw new PagesActionError(BRANDKIT_PIN_FAILED, `BrandKit '${resolved.BrandKit.Name}' could not be snapshotted (${reason}); publication was aborted.`);
        }
        return { BrandKitVersionID: published.Version.ID, Warnings: [`BrandKit '${resolved.BrandKit.Name}' had no published version; version ${published.Version.VersionNumber} was published and pinned.`] };
    }

    /**
     * Publish order (each step compensated when the provider has no transactions):
     * 1. the draft becomes Published (pin, sanitized spec, stamps);
     * 2. the page points at it (`Status`, `CurrentPublishedVersionID`, promoted `SplitTestID`);
     * 3. prior Published versions become Superseded.
     * A failure at step 2 leaves the prior version live; a failure at step 3 restores steps 1–2 —
     * but step 1 is only undone once the persisted page no longer points at the new version.
     */
    private async publish(
        provider: PagesDataProvider,
        data: PagesDataAccess,
        user: UserInfo,
        target: PublishTarget,
        changes: { PinnedBrandKitVersionID: string | null; SpecJSON: string },
    ): Promise<PublishOutcome & { Snapshot: PublishSnapshot }> {
        const publishedAt = new Date();
        const result = await RunCompensatedWrites(provider, async (log) => {
            const snapshot = await this.reloadForWrite(data, target);
            const promotedSplitTestID = ReadPendingSplitTestID(snapshot.Version);
            await this.publishVersion(log, data, snapshot, user, publishedAt, changes);
            await this.pointPageAt(log, snapshot.Page, snapshot.Version, promotedSplitTestID);
            for (const prior of snapshot.Published) {
                await log.SaveTracked(prior, 'MJ: Page Versions', ['Status'], () => {
                    prior.Status = 'Superseded';
                });
            }
            return { Snapshot: snapshot, PromotedSplitTestID: promotedSplitTestID };
        });
        return {
            Snapshot: result.Value.Snapshot,
            PublishedAt: publishedAt,
            SupersededVersionIDs: result.Value.Snapshot.Published.map((v) => v.ID),
            UsedTransaction: result.UsedTransaction,
            PromotedSplitTestID: result.Value.PromotedSplitTestID,
        };
    }

    private async publishVersion(log: CompensatingWriteLog, data: PagesDataAccess, snapshot: PublishSnapshot, user: UserInfo, publishedAt: Date, changes: { PinnedBrandKitVersionID: string | null; SpecJSON: string }): Promise<void> {
        const version = snapshot.Version;
        const hadPending = ReadPendingSplitTestID(version) !== null;
        const guard = (): Promise<void> => this.assertPageNoLongerPointsAt(data, snapshot.Page.ID, version);
        await log.SaveTracked(version, 'MJ: Page Versions', ['Status', 'PublishedAt', 'PublishedByUserID', 'PinnedBrandKitVersionID', 'SpecJSON', 'Configuration'], () => {
            version.Status = 'Published';
            if (hadPending) {
                // The staged split test is consumed by this publish (promoted onto the page).
                version.Configuration = WithPendingSplitTestID(version.ConfigurationObject, null);
            }
            version.PublishedAt = publishedAt;
            version.PublishedByUserID = user.ID;
            version.PinnedBrandKitVersionID = changes.PinnedBrandKitVersionID;
            version.SpecJSON = changes.SpecJSON;
        }, { BeforeUndo: guard });
    }

    /**
     * Compensation dependency check: a newly Published version may only be demoted back to Draft
     * once the PERSISTED page no longer references it. Reloads `MJ: Pages` (never trusts the
     * in-memory entity, whose failed restore left stale values) and blocks the demotion otherwise.
     */
    private async assertPageNoLongerPointsAt(data: PagesDataAccess, pageID: string, version: MJPageVersionEntity): Promise<void> {
        const persisted = await data.LoadPage(pageID);
        const label = `v${version.VersionNumber} (${version.ID})`;
        if (!persisted) {
            throw new CompensationBlockedError(`Partial publish rollback prevented: page pointer still references ${label} as far as can be verified (page '${pageID}' failed to reload), so ${label} was kept Published. Reconcile the page manually.`);
        }
        if (UUIDsEqual(persisted.CurrentPublishedVersionID, version.ID)) {
            throw new CompensationBlockedError(`Partial publish rollback prevented: page pointer still references ${label}, so it was kept Published (not reverted to Draft) and the live page keeps serving it. Reconcile the page manually.`);
        }
    }

    private async pointPageAt(log: CompensatingWriteLog, page: MJPageEntity, version: MJPageVersionEntity, promotedSplitTestID: string | null): Promise<void> {
        await log.SaveTracked(page, 'MJ: Pages', ['Status', 'CurrentPublishedVersionID', 'SplitTestID'], () => {
            page.Status = 'Published';
            page.CurrentPublishedVersionID = version.ID;
            if (promotedSplitTestID && !UUIDsEqual(page.SplitTestID, promotedSplitTestID)) {
                page.SplitTestID = promotedSplitTestID;
            }
        });
    }

    private writeOutputs(params: RunActionParams, target: PublishSnapshot, pin: BrandKitPinResult, outcome: PublishOutcome): void {
        this.AddOutput(params, 'PageID', target.Page.ID);
        this.AddOutput(params, 'PublishedVersionID', target.Version.ID);
        this.AddOutput(params, 'VersionNumber', target.Version.VersionNumber);
        this.AddOutput(params, 'PinnedBrandKitVersionID', pin.BrandKitVersionID);
        this.AddOutput(params, 'PublishedAt', outcome.PublishedAt.toISOString());
        this.AddOutput(params, 'SupersededVersionIDs', outcome.SupersededVersionIDs);
        this.AddOutput(params, 'SplitTestID', target.Page.SplitTestID);
        this.AddOutput(params, 'PromotedSplitTestID', outcome.PromotedSplitTestID);
        this.AddOutput(params, 'UsedTransaction', outcome.UsedTransaction);
        this.AddOutput(params, 'Warnings', [...pin.Warnings]);
    }
}
