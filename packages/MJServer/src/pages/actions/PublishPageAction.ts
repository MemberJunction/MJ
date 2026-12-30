/**
 * @fileoverview Core Action `Pages: Publish Page`.
 *
 * ## Publication algorithm (same contract as `@memberjunction/ng-pages`' `PublishPageVersionDirect`)
 *
 * Outside the write boundary: resolve the Draft, validate its spec, capture the page's branding
 * (`BrandID`, `BrandKitID`), and pin a BrandKit version. Inside the write boundary (one entity
 * transaction, or a compensated sequence when the provider has none), with fresh reads only:
 *
 * 1. **Reload** the page and every version. Reject as `STALE_PUBLICATION` when the target is no
 *    longer an unchanged Draft or the page's branding changed while the pin was being resolved.
 * 2. **Publish** the target (pin, sanitized spec, stamps).
 * 3. **Point** the page at it, then re-read the page: a pointer that is not ours means a concurrent
 *    publisher (another process, no shared lock) repointed it → `STALE_PUBLICATION`.
 * 4. **Supersede** the versions that were Published in the step-1 snapshot.
 * 5. **Sweep**: re-list versions and re-read the pointer. A pointer that is not ours → stale. If our
 *    version was superseded by a concurrent loser's sweep, re-assert it Published (we hold the
 *    pointer). Supersede every other version still Published (a concurrent loser).
 * 6. **Re-check** the pointer one final time → stale when it is not ours.
 *
 * Compensation (providers without transactions) runs newest-first and never clobbers a concurrent
 * winner — every guard reads PERSISTED state, never the in-memory entities:
 * - a swept version is restored to Published only when the pointer now references that version;
 * - a snapshot prior is restored only when the pointer still references our version (a plain
 *   rollback) or references that prior itself, and only while it still holds the `Superseded` we wrote;
 * - the page pointer is restored only while it still references our version (otherwise the undo is
 *   a no-op), and is BLOCKED when the version it would point back at is not persisted `Published`;
 * - our version is demoted only once the pointer no longer references it (otherwise BLOCKED).
 * A blocked step makes the action fail with `ROLLBACK_RECONCILIATION_REQUIRED` and keeps the page on
 * our still-Published version.
 *
 * Why two racing publishers P (target t) and Q (target q) converge, assuming P wrote the pointer
 * first: only P writes `t` to the pointer, and P can only fail once the pointer is no longer `t`, so
 * P's pointer undo is always a no-op after Q's pointer write. Q's pointer therefore stays `q`, Q's
 * checks never fail, and Q succeeds. Q's sweep (after its pointer write) supersedes every other
 * Published version and repairs `q` if P superseded it; anything P does afterwards either restores
 * `q` (pointer = `q`) or demotes `t` (pointer ≠ `t`). The end state is exactly one Published version,
 * `q`, equal to the page pointer; P either fails with `STALE_PUBLICATION` or succeeded before Q and
 * was then superseded. Without transactions each guard is a read followed by a write, so a guard
 * racing an injected save failure can still need manual reconciliation — which is reported, never hidden.
 *
 * @module @memberjunction/server/pages
 */
import { SnapshotDigest } from '../../artifactHosting/ArtifactSnapshotSigner.js';
import { ArtifactSnapshotService } from '../../artifactHosting/ArtifactSnapshotService.js';
import { PageEmbeds } from '../../artifactHosting/PageEmbeds.js';
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError, RunView, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJPageEntity, type MJPageVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ParseAndSanitizePageSpec } from '@memberjunction/public-pages-core';
import { PagesDataAccess, type PagesDataProvider } from '../pagesData.js';
import {
    BasePagesAction,
    CompensationBlockedError,
    PagesActionError,
    ROLLBACK_RECONCILIATION_REQUIRED,
    RunCompensatedWrites,
    RunWithPageLock,
    SaveOrThrow,
    type BeforeUndoDecision,
    type CompensatingWriteLog,
} from './BasePagesAction.js';
import { ReadPendingSplitTestID, WithPendingSplitTestID } from './pendingSplitTest.js';

/** `ResultCode` returned when the page's BrandKit cannot be pinned to an immutable version. */
export const BRANDKIT_PIN_FAILED = 'BRANDKIT_PIN_FAILED';

/** `ResultCode` returned when the target draft changed (published, superseded, or edited) after it was resolved. */
export const STALE_PUBLICATION = 'STALE_PUBLICATION';

/**
 * Output parameter that mirrors the action's `ResultCode` on EVERY outcome. The GraphQL action
 * client drops the top-level `ResultCode`, but its `ResultData` carries output params on failure
 * too, so clients read the machine-readable code from here.
 */
export const PUBLISH_RESULT_CODE_OUTPUT = 'ResultCode';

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

/** The page's branding captured BEFORE the BrandKit pin was resolved (the pin is only valid for it). */
interface PageBranding {
    BrandID: MJPageEntity['BrandID'];
    BrandKitID: MJPageEntity['BrandKitID'];
}

/** The persisted state re-read inside the write boundary: the page, the still-Draft target, and every version currently Published. */
interface PublishSnapshot {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    Published: MJPageVersionEntity[];
}

/** Why a version is being superseded (decides when its restore may run during compensation). */
type SupersedeKind = 'Prior' | 'Sweep';

/** Values written onto the published version. */
interface PublishChanges {
    PinnedBrandKitVersionID: string | null;
    SpecJSON: string;
}

/**
 * Publishes a Draft `MJ: Page Versions` row (the named `PageVersionID`, or the newest Draft of
 * `PageID`): validates and re-sanitizes `SpecJSON`, pins `PinnedBrandKitVersionID` through
 * `BrandKitEngine` (so later BrandKit edits never restyle this version — a page with a BrandKit or
 * Brand that cannot be pinned is REJECTED with `BRANDKIT_PIN_FAILED`, never published unpinned),
 * stamps `PublishedAt`/`PublishedByUserID`, points the page at it (`Status = 'Published'`,
 * `CurrentPublishedVersionID`, plus `SplitTestID` promoted from the draft's
 * `Configuration.Custom.PendingSplitTestID`), and only then marks prior Published versions
 * `Superseded` — so the live page always points at a Published version. See the file overview for
 * the full write/compensation algorithm and why concurrent publishers converge.
 *
 * Concurrency: publications of the same page are serialized in-process ({@link RunWithPageLock},
 * whose registry is shared with the direct publisher in `@memberjunction/ng-pages`); across
 * processes, the persistence-boundary checks reject the loser with `STALE_PUBLICATION`.
 *
 * Outputs: `ResultCode` (every outcome), `PageID`, `PublishedVersionID`, `VersionNumber`,
 * `PinnedBrandKitVersionID`, `PublishedAt`, `SupersededVersionIDs`, `SplitTestID`,
 * `PromotedSplitTestID`, `UsedTransaction`, `Warnings` (string[]). On
 * `ROLLBACK_RECONCILIATION_REQUIRED`, `PageID` and `PublishedVersionID` name the version that was
 * left Published.
 */
@RegisterClass(BaseAction, 'Pages: Publish Page')
export class PublishPageAction extends BasePagesAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const result = await this.runPublish(params);
        this.AddOutput(params, PUBLISH_RESULT_CODE_OUTPUT, result.ResultCode);
        return result;
    }

    /**
     * Serializes `work` against other publications of the page. Defaults to the process-wide
     * {@link RunWithPageLock}; hosts with a distributed lock (or tests simulating another process)
     * can override it.
     */
    protected RunUnderPublishLock<T>(pageID: string, work: () => Promise<T>): Promise<T> {
        return RunWithPageLock(pageID, work);
    }

    private async runPublish(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            this.RequireContextUser(params);
            const provider = await this.ResolveProvider(params);
            const data = new PagesDataAccess(provider, params.ContextUser);
            const lockKey = await this.resolveLockPageID(params, data);
            if ('Result' in lockKey) return lockKey.Result;
            return await this.RunUnderPublishLock(lockKey.PageID, () => this.publishUnderLock(params, provider, data));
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
        const expected = this.GetStringParam(params, 'ExpectedSpecDigest');
        if (expected && SnapshotDigest(target.Version.SpecJSON) !== expected) return this.Fail(STALE_PUBLICATION, 'Draft changed before publication.');
        const registry = await data.BuildHydratedBlockRegistry(undefined, { IncludeDeprecated: true });
        const parsed = ParseAndSanitizePageSpec(target.Version.SpecJSON, { Registry: registry });
        if (!parsed.Validation.Valid || !parsed.Spec) return this.SpecValidationFailed(params, parsed.Validation.Errors);
        // Captured BEFORE pinning: the pin is only valid for this branding (re-checked inside the write boundary).
        const branding: PageBranding = { BrandID: target.Page.BrandID, BrandKitID: target.Page.BrandKitID };
        const pin = await this.ResolveBrandKitPin(target.Page, provider, params.ContextUser);
        if ((branding.BrandKitID || branding.BrandID) && !pin.BrandKitVersionID) {
            return this.Fail(BRANDKIT_PIN_FAILED, `Page '${target.Page.Name}' has a BrandKit/Brand but no immutable BrandKit version could be pinned; publication was aborted.`);
        }
        if (PageEmbeds(parsed.Spec).length) {
            await new ArtifactSnapshotService().CapturePageVersionSnapshots(provider, target.Version, parsed.Spec, params.ContextUser);
        }
        const changes: PublishChanges = { PinnedBrandKitVersionID: pin.BrandKitVersionID, SpecJSON: JSON.stringify(parsed.Spec) };
        const outcome = await this.publishReportingReconciliation(params, provider, data, target, branding, changes);
        this.writeOutputs(params, outcome.Snapshot, pin, outcome);
        return this.Succeed(`Published version ${outcome.Snapshot.Version.VersionNumber} of '${outcome.Snapshot.Page.Name}'.`);
    }

    /** {@link publish}, adding `PageID`/`PublishedVersionID` outputs when the rollback left the target Published. */
    private async publishReportingReconciliation(
        params: RunActionParams,
        provider: PagesDataProvider,
        data: PagesDataAccess,
        target: PublishTarget,
        branding: PageBranding,
        changes: PublishChanges,
    ): Promise<PublishOutcome & { Snapshot: PublishSnapshot }> {
        try {
            return await this.publish(provider, data, params.ContextUser, target, branding, changes);
        } catch (error) {
            if (error instanceof PagesActionError && error.Code === ROLLBACK_RECONCILIATION_REQUIRED) {
                this.AddOutput(params, 'PageID', target.Page.ID);
                this.AddOutput(params, 'PublishedVersionID', target.Version.ID);
            }
            throw error;
        }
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

    /** Every version of a page, read fresh from the database (bypassing the server RunView cache), newest first. */
    private async listVersionsFresh(data: PagesDataAccess, pageID: string): Promise<MJPageVersionEntity[]> {
        const result = await new RunView(data.Provider).RunView<MJPageVersionEntity>(
            { EntityName: 'MJ: Page Versions', ExtraFilter: `PageID='${EscapeSQLString(pageID)}'`, OrderBy: 'VersionNumber DESC', ResultType: 'entity_object', BypassCache: true },
            data.ContextUser,
        );
        if (!result.Success) {
            throw new Error(`MJ: Page Versions lookup failed: ${result.ErrorMessage}`);
        }
        return [...result.Results].sort((a, b) => b.VersionNumber - a.VersionNumber);
    }

    /**
     * Re-reads the page, the target version, and every Published version inside the write boundary
     * (transaction, or the compensated sequence under the page lock). Throws `STALE_PUBLICATION`
     * when the target is no longer a Draft, its spec changed after it was validated, or the page's
     * BrandID/BrandKitID changed while the BrandKit pin was being resolved.
     */
    private async reloadForWrite(data: PagesDataAccess, target: PublishTarget, branding: PageBranding): Promise<PublishSnapshot> {
        const page = await data.LoadPage(target.Page.ID);
        if (!page) throw new PagesActionError('NOT_FOUND', `Page '${target.Page.ID}' was not found.`);
        const versions = await this.listVersionsFresh(data, page.ID);
        const version = versions.find((v) => UUIDsEqual(v.ID, target.Version.ID));
        if (!version || version.Status !== 'Draft') {
            throw new PagesActionError(STALE_PUBLICATION, `Version ${target.Version.VersionNumber} is ${version?.Status ?? 'gone'}; another publication changed it first, so this stale publication was rejected.`);
        }
        if (version.SpecJSON !== target.Version.SpecJSON) {
            throw new PagesActionError(STALE_PUBLICATION, `Version ${target.Version.VersionNumber} was edited while it was being published; publish again to include the latest draft.`);
        }
        if (!UUIDsEqual(page.BrandID, branding.BrandID) || !UUIDsEqual(page.BrandKitID, branding.BrandKitID)) {
            throw new PagesActionError(STALE_PUBLICATION, `Page '${page.Name}' changed its Brand/BrandKit while the BrandKit version was being pinned; publish again so the pin matches the page's current branding.`);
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

    /** Runs steps 1–6 of the file-overview algorithm inside one write boundary. */
    private async publish(
        provider: PagesDataProvider,
        data: PagesDataAccess,
        user: UserInfo,
        target: PublishTarget,
        branding: PageBranding,
        changes: PublishChanges,
    ): Promise<PublishOutcome & { Snapshot: PublishSnapshot }> {
        const publishedAt = new Date();
        const result = await RunCompensatedWrites(provider, async (log) => {
            const snapshot = await this.reloadForWrite(data, target, branding);
            const promotedSplitTestID = ReadPendingSplitTestID(snapshot.Version);
            await this.publishVersion(log, data, snapshot, user, publishedAt, changes);
            await this.pointPageAt(log, data, snapshot, promotedSplitTestID);
            await this.assertPointerStillOurs(data, snapshot);
            for (const prior of snapshot.Published) {
                await this.supersede(log, data, snapshot, prior, 'Prior');
            }
            const swept = await this.sweepConcurrentPublications(log, data, snapshot);
            await this.assertPointerStillOurs(data, snapshot);
            return { Snapshot: snapshot, PromotedSplitTestID: promotedSplitTestID, SupersededVersionIDs: [...snapshot.Published.map((v) => v.ID), ...swept] };
        });
        return {
            Snapshot: result.Value.Snapshot,
            PublishedAt: publishedAt,
            SupersededVersionIDs: result.Value.SupersededVersionIDs,
            UsedTransaction: result.UsedTransaction,
            PromotedSplitTestID: result.Value.PromotedSplitTestID,
        };
    }

    private async publishVersion(log: CompensatingWriteLog, data: PagesDataAccess, snapshot: PublishSnapshot, user: UserInfo, publishedAt: Date, changes: PublishChanges): Promise<void> {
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

    private async pointPageAt(log: CompensatingWriteLog, data: PagesDataAccess, snapshot: PublishSnapshot, promotedSplitTestID: string | null): Promise<void> {
        const { Page: page, Version: version } = snapshot;
        const priorPointerID = page.CurrentPublishedVersionID;
        await log.SaveTracked(page, 'MJ: Pages', ['Status', 'CurrentPublishedVersionID', 'SplitTestID'], () => {
            page.Status = 'Published';
            page.CurrentPublishedVersionID = version.ID;
            if (promotedSplitTestID && !UUIDsEqual(page.SplitTestID, promotedSplitTestID)) {
                page.SplitTestID = promotedSplitTestID;
            }
        }, { BeforeUndo: () => this.pointerRestoreGuard(data, snapshot, priorPointerID) });
    }

    /**
     * Compensation guard for the page pointer: a no-op once the PERSISTED pointer no longer
     * references our version (a concurrent publisher owns it now — never clobber the winner), and
     * BLOCKED when the version it would point back at is not persisted `Published` (its own restore
     * failed), so the page is never pointed at a Superseded version. A null prior pointer is fine.
     */
    private async pointerRestoreGuard(data: PagesDataAccess, snapshot: PublishSnapshot, priorPointerID: string | null): Promise<BeforeUndoDecision> {
        const label = `v${snapshot.Version.VersionNumber} (${snapshot.Version.ID})`;
        const persisted = await data.LoadPage(snapshot.Page.ID);
        if (!persisted) {
            throw new CompensationBlockedError(`Partial publish rollback prevented: page '${snapshot.Page.ID}' failed to reload, so its pointer was left on ${label}. Reconcile the page manually.`);
        }
        if (!UUIDsEqual(persisted.CurrentPublishedVersionID, snapshot.Version.ID)) return 'Skip';
        if (!priorPointerID) return 'Run';
        const prior = await data.LoadVersion(priorPointerID);
        if (prior?.Status !== 'Published') {
            throw new CompensationBlockedError(
                `Partial publish rollback prevented: the page's previous version (${priorPointerID}) is ${prior?.Status ?? 'missing'}, not Published, so the page pointer was kept on ${label} and ${label} stays live. Reconcile the page manually.`,
            );
        }
        return 'Run';
    }

    /** Marks `version` Superseded as a tracked write whose restore is guarded by {@link supersedeRestoreGuard}. */
    private async supersede(log: CompensatingWriteLog, data: PagesDataAccess, snapshot: PublishSnapshot, version: MJPageVersionEntity, kind: SupersedeKind): Promise<void> {
        await log.SaveTracked(version, 'MJ: Page Versions', ['Status'], () => {
            version.Status = 'Superseded';
        }, { BeforeUndo: () => this.supersedeRestoreGuard(data, snapshot, version, kind) });
    }

    /**
     * Compensation guard for restoring a superseded version to Published. Runs only when the
     * persisted pointer references that version itself, or — for a snapshot prior — still references
     * our version (a plain rollback); and only while the version still holds the `Superseded` we
     * wrote. Otherwise a no-op, so a concurrent winner never gains a second Published version.
     */
    private async supersedeRestoreGuard(data: PagesDataAccess, snapshot: PublishSnapshot, version: MJPageVersionEntity, kind: SupersedeKind): Promise<BeforeUndoDecision> {
        const persisted = await data.LoadPage(snapshot.Page.ID);
        if (!persisted) {
            throw new CompensationBlockedError(`Partial publish rollback prevented: page '${snapshot.Page.ID}' failed to reload, so superseded v${version.VersionNumber} (${version.ID}) was not restored. Reconcile the page manually.`);
        }
        const pointer = persisted.CurrentPublishedVersionID;
        const plainRollback = kind === 'Prior' && UUIDsEqual(pointer, snapshot.Version.ID);
        if (!plainRollback && !UUIDsEqual(pointer, version.ID)) return 'Skip';
        const current = await data.LoadVersion(version.ID);
        return current?.Status === 'Superseded' ? 'Run' : 'Skip';
    }

    /**
     * Step 5: re-reads the pointer and every version. Stale when the pointer is not ours; repairs
     * our version when a concurrent loser superseded it (we hold the pointer, so it must be
     * Published); supersedes every other version still Published. Returns the swept version IDs.
     */
    private async sweepConcurrentPublications(log: CompensatingWriteLog, data: PagesDataAccess, snapshot: PublishSnapshot): Promise<string[]> {
        await this.assertPointerStillOurs(data, snapshot);
        const versions = await this.listVersionsFresh(data, snapshot.Page.ID);
        await this.ensureOwnVersionPublished(versions, snapshot);
        const others = versions.filter((v) => v.Status === 'Published' && !UUIDsEqual(v.ID, snapshot.Version.ID));
        for (const other of others) {
            await this.supersede(log, data, snapshot, other, 'Sweep');
        }
        return others.map((v) => v.ID);
    }

    /**
     * Re-asserts our version as Published when a concurrent loser superseded it. Untracked: the
     * publish step's own undo restores the whole version row if this publication later rolls back.
     */
    private async ensureOwnVersionPublished(versions: MJPageVersionEntity[], snapshot: PublishSnapshot): Promise<void> {
        const own = versions.find((v) => UUIDsEqual(v.ID, snapshot.Version.ID));
        if (!own) {
            throw new PagesActionError(STALE_PUBLICATION, `Version ${snapshot.Version.VersionNumber} disappeared while it was being published.`);
        }
        if (own.Status !== 'Published') {
            own.Status = 'Published';
            await SaveOrThrow(own, 'MJ: Page Versions');
        }
    }

    /** Persistence-boundary check: the PERSISTED page must still point at our version, else a concurrent publisher won. */
    private async assertPointerStillOurs(data: PagesDataAccess, snapshot: PublishSnapshot): Promise<void> {
        const persisted = await data.LoadPage(snapshot.Page.ID);
        if (!persisted || !UUIDsEqual(persisted.CurrentPublishedVersionID, snapshot.Version.ID)) {
            throw new PagesActionError(
                STALE_PUBLICATION,
                `Page '${snapshot.Page.Name}' was repointed by a concurrent publication while version ${snapshot.Version.VersionNumber} was being published; this publication was rolled back.`,
            );
        }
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
