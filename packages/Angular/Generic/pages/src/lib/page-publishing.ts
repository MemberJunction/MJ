/**
 * @fileoverview Fail-closed MJ Pages publishing that runs through any `IMetadataProvider`.
 *
 * Hosts normally publish by running the `Pages: Publish Page` server action. When that action is
 * not installed (its metadata ships separately from the code), {@link PublishPageVersionDirect}
 * performs the same publish with the same guarantees:
 *
 * - the version must be a Draft that belongs to the page, and its spec must validate;
 * - a page with a BrandKit or Brand pins an immutable published BrandKit version — if no snapshot
 *   can be resolved or published, the publish is REJECTED (never published unpinned);
 * - the new version is published and the page pointed at it BEFORE any prior version is
 *   superseded, so a live page never loses its published version mid-publish;
 * - a pending split test staged on the draft (`Configuration.Custom.PendingSplitTestID`) is
 *   promoted to `Page.SplitTestID` and removed from the published version's configuration;
 * - publications of the same page are serialized in-process on a registry SHARED with the server
 *   action (`Symbol.for('@memberjunction/pages/publishLockByPageId')` on `globalThis`), and the page,
 *   the target version and every Published version are re-read inside that lock right before
 *   writing — a publication whose target is no longer the unchanged Draft it validated, whose page
 *   pointer moved, or whose page Brand/BrandKit changed while the pin was resolved is rejected as stale;
 * - writes run inside `RunInEntityTransaction` when the provider supports entity transactions,
 *   and are undone by compensating writes in reverse order when it does not;
 * - the version's exact original `SpecJSON` text is restored by compensation (the normalized spec
 *   is only written as part of the undo-protected version save), including when a save THROWS.
 *
 * ## Write algorithm (identical to the server action's)
 *
 * 1. Publish the target. 2. Point the page at it, then re-read the PERSISTED pointer — not ours means
 * a publisher in another process (no shared lock) repointed it → stale. 3. Supersede the versions
 * that were Published when the target was re-read. 4. Sweep: re-read the pointer (stale if not ours)
 * and every version; re-assert our version Published if a concurrent loser superseded it (we hold the
 * pointer); supersede every other version still Published. 5. Re-check the pointer one final time.
 *
 * Compensation (providers without transactions) is newest-first and never clobbers a concurrent
 * winner; every precondition reads persisted state:
 * - a swept version is restored to Published only when the pointer now references that version;
 * - a superseded prior is restored only when the pointer still references our version (a plain
 *   rollback) or that prior itself, and only while it still holds the `Superseded` we wrote;
 * - the page pointer is restored only while it still references our version (otherwise a no-op),
 *   and is BLOCKED when an earlier undo failed or the version it would point back at is not
 *   persisted `Published` — the page is never pointed at a Superseded version;
 * - our version is demoted only once the pointer no longer references it (otherwise BLOCKED).
 * A blocked rollback returns {@link PUBLISH_RECONCILIATION_REQUIRED_CODE} with `PublishedVersionID`
 * naming the version that was left live.
 *
 * Why two racing publishers P (target t) and Q (target q) converge, assuming P wrote the pointer
 * first: only P writes `t` to the pointer and P only fails once the pointer is no longer `t`, so P's
 * pointer undo is always a no-op after Q's pointer write. Q's pointer stays `q`, Q's checks pass,
 * and Q succeeds; Q's sweep supersedes every other Published version and repairs `q` if P had
 * superseded it, and anything P writes afterwards either restores `q` (pointer = `q`) or demotes `t`
 * (pointer ≠ `t`). So exactly one version ends Published and it is the page pointer; P fails with
 * {@link PUBLISH_STALE_CODE} or succeeded first and was then superseded. Without transactions each
 * precondition is a read followed by a write, so a guard racing an injected save failure can still
 * need manual reconciliation — which is reported, never hidden.
 *
 * @module @memberjunction/ng-pages
 */
import { IMetadataProvider, RunInEntityTransaction, RunView, RunViewResult, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BlockRegistry, IsPageJsonArray, IsPageJsonObject, ParseAndSanitizePageSpec, ParsePageJson, PageJsonValue } from '@memberjunction/public-pages-core';
import { PageArtifactBlockIDs, PageArtifactCapture } from './page-artifact-capture';

/** Key under `MJ: Page Versions.Configuration.Custom` that stages a split test until publish. */
export const PENDING_SPLIT_TEST_CONFIG_KEY = 'PendingSplitTestID';

/** Name of the publish action's non-fatal warnings output parameter. */
export const PUBLISH_WARNINGS_OUTPUT_PARAM = 'Warnings';

/** Name of the publish action's output parameter carrying the split test promoted onto the page. */
export const PUBLISH_PROMOTED_SPLIT_TEST_OUTPUT_PARAM = 'PromotedSplitTestID';

/** Result code (also the message prefix) when a page with a BrandKit/Brand cannot pin a published BrandKit version. */
export const BRANDKIT_PIN_FAILED_CODE = 'BRANDKIT_PIN_FAILED';

/** Result code when the target changed between the first read and the write (another publish won). */
export const PUBLISH_STALE_CODE = 'STALE_PUBLICATION';

/** Message prefix when compensation refused to demote a version the live page still points at. */
export const PARTIAL_ROLLBACK_PREVENTED_PREFIX = 'Partial publish rollback prevented';

/**
 * Result code (both paths) when a publish failed but compensation deliberately kept the newly
 * published version live to keep the page consistent. The version named by
 * {@link PagePublishResult.PublishedVersionID} IS Published on the server and needs reconciliation;
 * hosts must invalidate any cached Draft copy of it rather than treat the failure as "nothing changed".
 * Matches the server action's `ROLLBACK_RECONCILIATION_REQUIRED`.
 */
export const PUBLISH_RECONCILIATION_REQUIRED_CODE = 'ROLLBACK_RECONCILIATION_REQUIRED';

/** Name of the publish action's output parameter that mirrors its `ResultCode` (the GraphQL action client drops the top-level code). */
export const PUBLISH_RESULT_CODE_OUTPUT_PARAM = 'ResultCode';

/** How a publish was carried out. */
export type PagePublishPath = 'action' | 'direct';

/** Outcome of publishing a page version (either path). */
export interface PagePublishResult {
    Success: boolean;
    Message: string;
    /** Non-fatal notes (for example a BrandKit version auto-published so it could be pinned). */
    Warnings: string[];
    PublishedVersionID: string | null;
    PinnedBrandKitVersionID: string | null;
    /** `Page.SplitTestID` promoted from the draft's staged `PendingSplitTestID`, when any. */
    PromotedSplitTestID: string | null;
    /**
     * Machine-readable failure code (for example {@link BRANDKIT_PIN_FAILED_CODE}). When it is
     * {@link PUBLISH_RECONCILIATION_REQUIRED_CODE} the publish failed but `PublishedVersionID` names
     * the version that was left Published.
     */
    ResultCode?: string;
    Path: PagePublishPath;
}

/** Outcome of resolving the immutable BrandKit version a published page pins. */
export interface BrandKitPinResult {
    Success: boolean;
    /** Pinned `MJ: Brand Kit Versions` ID; null only when the page has no BrandKit and no Brand. */
    BrandKitVersionID: string | null;
    Warnings: string[];
    ErrorMessage?: string;
}

/** Strategy that resolves (or publishes) the BrandKit snapshot a page pins. */
export type BrandKitPinResolver = (page: MJPageEntity, provider: IMetadataProvider, user: UserInfo) => Promise<BrandKitPinResult>;

/** Serializes `work` against every other publication of the same page (see {@link WithPagePublishLock}). */
export type PagePublishLock = <T>(pageID: string, work: () => Promise<T>) => Promise<T>;

/** Options for {@link PublishPageVersionDirect}. */
export interface PublishPageVersionOptions {
    /** Overrides {@link ResolveBrandKitPinForPage} (tests, hosts with their own BrandKit policy). */
    BrandKitPinResolver?: BrandKitPinResolver;
    /**
     * Overrides {@link WithPagePublishLock} — the process-wide lock shared with the server action —
     * for hosts that coordinate publications with a distributed lock. Correctness across processes
     * never depends on it: the persistence-boundary checks reject a concurrent loser as stale.
     */
    PublishLock?: PagePublishLock;
    /** Block registry (with any external `MJ: Page Widget Types`) used to validate/sanitize the spec. */
    Registry?: BlockRegistry;
    /** Workspace capture for the exact reviewed draft. Standalone callers capture automatically. */
    ArtifactCapture?: PageArtifactCapture;
}

/** The slice of a `BaseEntity` the publisher saves through. */
interface SavableRecord {
    Save(): Promise<boolean>;
    LatestResult?: { CompleteMessage?: string } | null;
}

/** Page + versions loaded for a publish. */
interface PublishTarget {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    Others: MJPageVersionEntity[];
}

/** State captured at the first read, BEFORE the BrandKit pin is awaited, and re-verified right before writing. */
interface InitialPublishState {
    Pointer: MJPageEntity['CurrentPublishedVersionID'];
    SpecJSON: MJPageVersionEntity['SpecJSON'];
    BrandID: MJPageEntity['BrandID'];
    BrandKitID: MJPageEntity['BrandKitID'];
}

/**
 * What an undo precondition decided: run the undo, skip it as a deliberate no-op (the persisted
 * state shows it is no longer this publication's to make), or block it with a reconciliation reason.
 */
type UndoDecision = { Kind: 'Run' } | { Kind: 'Skip' } | { Kind: 'Block'; Reason: string };

const RUN_UNDO: UndoDecision = { Kind: 'Run' };
const SKIP_UNDO: UndoDecision = { Kind: 'Skip' };

function blockUndo(reason: string): UndoDecision {
    return { Kind: 'Block', Reason: reason };
}

/**
 * Precondition checked before an undo step persists. Receives how many later-recorded undos
 * already failed or were blocked during this rollback.
 */
type UndoPrecondition = (priorFailures: number) => Promise<UndoDecision>;

/** One recorded compensation. */
interface UndoStep {
    Undo: () => Promise<void>;
    Precondition?: UndoPrecondition;
}

/** Thrown inside the write boundary when a concurrent publication won; reported as {@link PUBLISH_STALE_CODE} after rollback. */
class PublishStaleError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'PublishStaleError';
    }
}

/** Whether rollback deliberately kept the target version Published (set by its demotion precondition). */
interface RollbackOutcome {
    TargetLeftPublished: boolean;
}

/** Why a version is superseded (decides when compensation may restore it). */
type SupersedeKind = 'Prior' | 'Sweep';

function fail(message: string, warnings: string[] = [], resultCode?: string): PagePublishResult {
    const result: PagePublishResult = { Success: false, Message: message, Warnings: warnings, PublishedVersionID: null, PinnedBrandKitVersionID: null, PromotedSplitTestID: null, Path: 'direct' };
    if (resultCode) {
        result.ResultCode = resultCode;
    }
    return result;
}

function errorText(err: Error | string): string {
    return err instanceof Error ? err.message : err;
}

/**
 * Records an undo step for every persisted write so a non-transactional provider can be returned
 * to its prior state. With a transactional provider the database rolls back itself; the undo steps
 * then only restore the in-memory entity values.
 */
class CompensatingWriteLog {
    private readonly undoSteps: UndoStep[] = [];

    constructor(private readonly persistUndo: boolean) {}

    /**
     * Applies `apply`, saves, and on success records an undo that runs `restore` (and re-saves).
     * A save that returns false OR throws restores the in-memory snapshot before the error
     * propagates. `precondition` (checked only when undo writes are persisted) can skip or block
     * that undo depending on the persisted state.
     */
    public async SaveWithUndo(record: SavableRecord, entityName: string, apply: () => void, restore: () => void, precondition?: UndoPrecondition): Promise<void> {
        apply();
        let saved: boolean;
        try {
            saved = await record.Save();
        } catch (err) {
            restore();
            throw err;
        }
        if (!saved) {
            restore();
            throw new Error(`Saving ${entityName} failed: ${record.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        this.undoSteps.push({ Undo: () => this.undoWrite(record, entityName, restore), Precondition: precondition });
    }

    /** Restores the snapshot and (when persisting) re-saves; a save that returns false or throws becomes a rollback error. */
    private async undoWrite(record: SavableRecord, entityName: string, restore: () => void): Promise<void> {
        restore();
        if (!this.persistUndo) {
            return;
        }
        let saved: boolean;
        try {
            saved = await record.Save();
        } catch (err) {
            throw new Error(`Rolling back ${entityName} failed: ${errorText(err instanceof Error ? err : String(err))}`);
        }
        if (!saved) {
            throw new Error(`Rolling back ${entityName} failed: ${record.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
    }

    /**
     * Runs the undo steps in reverse order and returns the messages of steps that failed or were
     * blocked (skipped steps are not failures). Earlier writes are prerequisites of later ones
     * (version published → page pointed at it → priors superseded), so each step's precondition
     * sees how many later undos already failed and can refuse to run.
     */
    public async Rollback(): Promise<string[]> {
        const steps = [...this.undoSteps].reverse();
        this.undoSteps.length = 0;
        const errors: string[] = [];
        for (const step of steps) {
            const failure = await this.runStep(step, errors.length);
            if (failure) {
                errors.push(failure);
            }
        }
        return errors;
    }

    /** Runs one undo (after its precondition); returns a failure/blocked message, or null on success or skip. */
    private async runStep(step: UndoStep, priorFailures: number): Promise<string | null> {
        try {
            if (this.persistUndo && step.Precondition) {
                const decision = await step.Precondition(priorFailures);
                if (decision.Kind === 'Skip') {
                    return null;
                }
                if (decision.Kind === 'Block') {
                    return decision.Reason;
                }
            }
            await step.Undo();
            return null;
        } catch (err) {
            return errorText(err instanceof Error ? err : String(err));
        }
    }
}

/** Reads `Configuration.Custom.PendingSplitTestID` from a draft version, when staged. */
export function ReadPendingSplitTestID(version: Pick<MJPageVersionEntity, 'ConfigurationObject'>): string | null {
    const pending = version.ConfigurationObject?.Custom?.[PENDING_SPLIT_TEST_CONFIG_KEY];
    return typeof pending === 'string' && pending.trim().length > 0 ? pending.trim() : null;
}

/**
 * Resolves the immutable BrandKit version a page pins on publish. Pages with no BrandKit and no
 * Brand pin nothing. Otherwise the kit's published version is pinned, or — when the kit has never
 * been published — its current state is published once and pinned. Any failure FAILS CLOSED.
 */
export async function ResolveBrandKitPinForPage(page: MJPageEntity, provider: IMetadataProvider, user: UserInfo): Promise<BrandKitPinResult> {
    if (!page.BrandKitID && !page.BrandID) {
        return { Success: true, BrandKitVersionID: null, Warnings: [] };
    }
    const failPin = (reason: string): BrandKitPinResult => ({
        Success: false,
        BrandKitVersionID: null,
        Warnings: [],
        ErrorMessage: `${BRANDKIT_PIN_FAILED_CODE}: BrandKit snapshot could not be pinned (${reason}); publishing was aborted so the page is never published unpinned.`,
    });
    try {
        const engine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(provider, BrandKitEngine) as BrandKitEngine;
        await engine.Config(false, user, provider);
        const resolved = await engine.ResolveBrandKit({ brandKitId: page.BrandKitID, brandId: page.BrandID });
        if (!resolved) {
            return failPin('the page BrandKit could not be resolved');
        }
        if (resolved.BrandKitVersion?.Status === 'Published') {
            return { Success: true, BrandKitVersionID: resolved.BrandKitVersion.ID, Warnings: [] };
        }
        const published = await engine.PublishBrandKitVersion({
            brandKitId: resolved.BrandKit.ID,
            publishedByUser: user,
            provider,
            changeSummary: `Snapshot pinned by publishing page '${page.Name}'.`,
        });
        if (!published.Success || !published.Version) {
            return failPin(published.ErrorMessage ?? 'BrandKit version publication failed');
        }
        return {
            Success: true,
            BrandKitVersionID: published.Version.ID,
            Warnings: [`BrandKit '${resolved.BrandKit.Name}' had no published version; version ${published.Version.VersionNumber} was published and pinned.`],
        };
    } catch (err) {
        return failPin(errorText(err instanceof Error ? err : String(err)));
    }
}

async function loadPublishTarget(provider: IMetadataProvider, pageID: string, pageVersionID: string): Promise<PublishTarget | string> {
    const [pages, versions]: [RunViewResult<MJPageEntity>, RunViewResult<MJPageVersionEntity>] = await loadPageAndVersions(provider, pageID);
    if (!pages.Success || !versions.Success) {
        return pages.ErrorMessage || versions.ErrorMessage || 'Loading the page failed.';
    }
    const page = (pages.Results ?? []).find((p) => UUIDsEqual(p.ID, pageID));
    if (!page) {
        return `Page '${pageID}' was not found.`;
    }
    const all = versions.Results ?? [];
    const version = all.find((v) => UUIDsEqual(v.ID, pageVersionID));
    if (!version || !UUIDsEqual(version.PageID, page.ID)) {
        return `Page version '${pageVersionID}' does not belong to page '${page.Name}'.`;
    }
    if (version.Status !== 'Draft') {
        return `Version ${version.VersionNumber} is ${version.Status}; only Draft versions can be published.`;
    }
    return { Page: page, Version: version, Others: all.filter((v) => !UUIDsEqual(v.ID, version.ID)) };
}

async function loadPageAndVersions(provider: IMetadataProvider, pageID: string): Promise<[RunViewResult<MJPageEntity>, RunViewResult<MJPageVersionEntity>]> {
    const filterID = EscapeSQLString(pageID);
    const [pages, versions] = await RunView.FromMetadataProvider(provider).RunViews<MJPageEntity | MJPageVersionEntity>(
        [
            { EntityName: 'MJ: Pages', ExtraFilter: `ID='${filterID}'`, ResultType: 'entity_object', BypassCache: true },
            { EntityName: 'MJ: Page Versions', ExtraFilter: `PageID='${filterID}'`, OrderBy: 'VersionNumber DESC', ResultType: 'entity_object', BypassCache: true },
        ],
        provider.CurrentUser,
    );
    return [pages as RunViewResult<MJPageEntity>, versions as RunViewResult<MJPageVersionEntity>];
}

/** Every version of a page as fresh entity objects (no cache), for the post-pointer sweep. */
async function loadVersionsFresh(provider: IMetadataProvider, pageID: string): Promise<MJPageVersionEntity[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<MJPageVersionEntity>(
        { EntityName: 'MJ: Page Versions', ExtraFilter: `PageID='${EscapeSQLString(pageID)}'`, OrderBy: 'VersionNumber DESC', ResultType: 'entity_object', BypassCache: true },
        provider.CurrentUser,
    );
    if (!result.Success) {
        throw new Error(`Re-reading the page versions failed: ${result.ErrorMessage || 'unknown error'}`);
    }
    return result.Results ?? [];
}

/** Persisted slice of `MJ: Pages` the rollback reads to confirm the live pointer. */
interface PersistedPagePointer {
    ID: MJPageEntity['ID'];
    CurrentPublishedVersionID: MJPageEntity['CurrentPublishedVersionID'];
}

/** Persisted slice of `MJ: Page Versions` the rollback reads to confirm a version's status. */
interface PersistedVersionStatus {
    ID: MJPageVersionEntity['ID'];
    Status: MJPageVersionEntity['Status'];
}

/** Reads the page's persisted `CurrentPublishedVersionID` straight from the provider (no cache). */
async function readPersistedPagePointer(provider: IMetadataProvider, pageID: string): Promise<{ Ok: true; PointerID: string | null } | { Ok: false; Error: string }> {
    const result = await RunView.FromMetadataProvider(provider).RunView<PersistedPagePointer>(
        { EntityName: 'MJ: Pages', ExtraFilter: `ID='${EscapeSQLString(pageID)}'`, Fields: ['ID', 'CurrentPublishedVersionID'], ResultType: 'simple', BypassCache: true },
        provider.CurrentUser,
    );
    const row = result.Success ? (result.Results ?? []).find((p) => UUIDsEqual(p.ID, pageID)) : undefined;
    if (!row) {
        return { Ok: false, Error: result.ErrorMessage || `page '${pageID}' could not be re-read` };
    }
    return { Ok: true, PointerID: row.CurrentPublishedVersionID ?? null };
}

/** Reads a version's persisted `Status` straight from the provider (no cache). */
async function readPersistedVersionStatus(provider: IMetadataProvider, versionID: string): Promise<{ Ok: true; Status: MJPageVersionEntity['Status'] } | { Ok: false; Error: string }> {
    const result = await RunView.FromMetadataProvider(provider).RunView<PersistedVersionStatus>(
        { EntityName: 'MJ: Page Versions', ExtraFilter: `ID='${EscapeSQLString(versionID)}'`, Fields: ['ID', 'Status'], ResultType: 'simple', BypassCache: true },
        provider.CurrentUser,
    );
    const row = result.Success ? (result.Results ?? []).find((v) => UUIDsEqual(v.ID, versionID)) : undefined;
    if (!row) {
        return { Ok: false, Error: result.ErrorMessage || `version '${versionID}' could not be re-read` };
    }
    return { Ok: true, Status: row.Status };
}

/**
 * Undo precondition for demoting the newly published version: the persisted page pointer must no
 * longer reference it. If the pointer restore failed (or cannot be confirmed) the version stays
 * Published so the live page never points at a Draft — recorded in `outcome`.
 */
function pointerReleasedPrecondition(provider: IMetadataProvider, page: MJPageEntity, version: MJPageVersionEntity, outcome: RollbackOutcome): UndoPrecondition {
    return async (): Promise<UndoDecision> => {
        const label = `v${version.VersionNumber} (${version.ID})`;
        const pointer = await readPersistedPagePointer(provider, page.ID);
        if (!pointer.Ok) {
            outcome.TargetLeftPublished = true;
            return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer could not be verified (${pointer.Error}); ${label} was left Published — reconcile page '${page.Name}' manually.`);
        }
        if (UUIDsEqual(pointer.PointerID, version.ID)) {
            outcome.TargetLeftPublished = true;
            return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer still references ${label}; it was left Published so page '${page.Name}' keeps a valid live version — reconcile manually.`);
        }
        return RUN_UNDO;
    };
}

/**
 * Undo precondition for restoring the page pointer. A no-op once the persisted pointer no longer
 * references our version (a concurrent publisher owns it). Blocked when a later undo already
 * failed, or when the version it would point back at is not persisted `Published` — the pointer
 * then stays on the new (still Published) version instead of a Superseded one.
 */
function pointerRestorePrecondition(provider: IMetadataProvider, page: MJPageEntity, version: MJPageVersionEntity, priorPointerID: string | null): UndoPrecondition {
    return async (priorFailures: number): Promise<UndoDecision> => {
        const label = `v${version.VersionNumber} (${version.ID})`;
        const pointer = await readPersistedPagePointer(provider, page.ID);
        if (!pointer.Ok) {
            return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer could not be verified (${pointer.Error}), so it was left on ${label} — reconcile page '${page.Name}' manually.`);
        }
        if (!UUIDsEqual(pointer.PointerID, version.ID)) {
            return SKIP_UNDO;
        }
        if (priorFailures > 0) {
            return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: a superseded version could not be restored, so the page pointer still references ${label}; page '${page.Name}' was left on that Published version — reconcile manually.`);
        }
        return priorPointerID ? priorPointerTargetPublished(provider, page, label, priorPointerID) : RUN_UNDO;
    };
}

/** Runs the pointer restore only when the version it points back at is persisted `Published`. */
async function priorPointerTargetPublished(provider: IMetadataProvider, page: MJPageEntity, label: string, priorPointerID: string): Promise<UndoDecision> {
    const prior = await readPersistedVersionStatus(provider, priorPointerID);
    if (prior.Ok && prior.Status === 'Published') {
        return RUN_UNDO;
    }
    const state = prior.Ok ? prior.Status : `unverifiable (${prior.Error})`;
    return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: the page's previous version (${priorPointerID}) is ${state}, not Published, so the page pointer still references ${label}; page '${page.Name}' was left on that Published version — reconcile manually.`);
}

/**
 * Undo precondition for restoring a superseded version to Published: only when the persisted
 * pointer references that version itself, or — for a prior superseded by this publish — still
 * references our version (a plain rollback); and only while it still holds the `Superseded` we
 * wrote. Otherwise a no-op, so a concurrent winner never gains a second Published version.
 */
function supersedeRestorePrecondition(provider: IMetadataProvider, target: PublishTarget, superseded: MJPageVersionEntity, kind: SupersedeKind): UndoPrecondition {
    return async (): Promise<UndoDecision> => {
        const pointer = await readPersistedPagePointer(provider, target.Page.ID);
        if (!pointer.Ok) {
            return blockUndo(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer could not be verified (${pointer.Error}), so superseded v${superseded.VersionNumber} (${superseded.ID}) was not restored — reconcile page '${target.Page.Name}' manually.`);
        }
        const plainRollback = kind === 'Prior' && UUIDsEqual(pointer.PointerID, target.Version.ID);
        if (!plainRollback && !UUIDsEqual(pointer.PointerID, superseded.ID)) {
            return SKIP_UNDO;
        }
        const current = await readPersistedVersionStatus(provider, superseded.ID);
        return current.Ok && current.Status === 'Superseded' ? RUN_UNDO : SKIP_UNDO;
    };
}

/**
 * The version's `Configuration` JSON with `Custom.PendingSplitTestID` removed (an empty `Custom`
 * is dropped; an empty configuration becomes null). Returns the original text when nothing is staged.
 */
export function ConfigurationWithoutPendingSplitTest(version: Pick<MJPageVersionEntity, 'Configuration' | 'ConfigurationObject'>): string | null {
    const config = version.ConfigurationObject;
    const custom = config?.Custom;
    if (!config || !custom || !(PENDING_SPLIT_TEST_CONFIG_KEY in custom)) {
        return version.Configuration;
    }
    const remainingCustom = Object.fromEntries(Object.entries(custom).filter(([key]) => key !== PENDING_SPLIT_TEST_CONFIG_KEY));
    const next: NonNullable<MJPageVersionEntity['ConfigurationObject']> = { ...config };
    if (Object.keys(remainingCustom).length > 0) {
        next.Custom = remainingCustom;
    } else {
        delete next.Custom;
    }
    return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}

/** Values a publish writes onto the target version. */
interface PublishWrite {
    User: UserInfo;
    PinnedBrandKitVersionID: string | null;
    /** The validated, normalized spec (serialized) the published version carries. */
    NormalizedSpecJSON: string;
}

/**
 * Runs the file-overview write algorithm: publish the version, repoint the page, verify the
 * persisted pointer, supersede the priors, sweep concurrent publications, verify the pointer again.
 * Returns the split test promoted onto the page (or null).
 */
async function writePublish(provider: IMetadataProvider, target: PublishTarget, write: PublishWrite, log: CompensatingWriteLog, outcome: RollbackOutcome): Promise<string | null> {
    const pendingSplitTestID = ReadPendingSplitTestID(target.Version);
    await publishTargetVersion(provider, target, write, log, outcome);
    await pointPageAtTarget(provider, target, pendingSplitTestID, log);
    await assertPointerStillOurs(provider, target);
    for (const prior of target.Others.filter((v) => v.Status === 'Published')) {
        await supersedeVersion(provider, target, prior, 'Prior', log);
    }
    await sweepConcurrentPublications(provider, target, log);
    await assertPointerStillOurs(provider, target);
    return pendingSplitTestID;
}

/** Step 1: the draft becomes Published (pin, normalized spec, stamps); undone only once the pointer is released. */
async function publishTargetVersion(provider: IMetadataProvider, target: PublishTarget, write: PublishWrite, log: CompensatingWriteLog, outcome: RollbackOutcome): Promise<void> {
    const { Page: page, Version: version } = target;
    const publishedConfiguration = ConfigurationWithoutPendingSplitTest(version);
    // Snapshot BEFORE mutating — including the exact original SpecJSON text, so compensation
    // restores editorial content byte-for-byte rather than the normalized form.
    const prevVersion = {
        Status: version.Status,
        PublishedAt: version.PublishedAt,
        PublishedByUserID: version.PublishedByUserID,
        PinnedBrandKitVersionID: version.PinnedBrandKitVersionID,
        Configuration: version.Configuration,
        SpecJSON: version.SpecJSON,
    };
    await log.SaveWithUndo(version, 'MJ: Page Versions', () => {
        version.Status = 'Published';
        version.PublishedAt = new Date();
        version.PublishedByUserID = write.User.ID;
        version.PinnedBrandKitVersionID = write.PinnedBrandKitVersionID;
        version.Configuration = publishedConfiguration;
        version.SpecJSON = write.NormalizedSpecJSON;
    }, () => {
        version.Status = prevVersion.Status;
        version.PublishedAt = prevVersion.PublishedAt;
        version.PublishedByUserID = prevVersion.PublishedByUserID;
        version.PinnedBrandKitVersionID = prevVersion.PinnedBrandKitVersionID;
        version.Configuration = prevVersion.Configuration;
        version.SpecJSON = prevVersion.SpecJSON;
    }, pointerReleasedPrecondition(provider, page, version, outcome));
}

/** Step 2: the page points at the new version (and takes the promoted split test). */
async function pointPageAtTarget(provider: IMetadataProvider, target: PublishTarget, pendingSplitTestID: string | null, log: CompensatingWriteLog): Promise<void> {
    const { Page: page, Version: version } = target;
    const prevPage = { Status: page.Status, CurrentPublishedVersionID: page.CurrentPublishedVersionID, SplitTestID: page.SplitTestID };
    await log.SaveWithUndo(page, 'MJ: Pages', () => {
        page.Status = 'Published';
        page.CurrentPublishedVersionID = version.ID;
        if (pendingSplitTestID) {
            page.SplitTestID = pendingSplitTestID;
        }
    }, () => {
        page.Status = prevPage.Status;
        page.CurrentPublishedVersionID = prevPage.CurrentPublishedVersionID;
        page.SplitTestID = prevPage.SplitTestID;
    }, pointerRestorePrecondition(provider, page, version, prevPage.CurrentPublishedVersionID));
}

/** Marks a version Superseded as an undoable write guarded by {@link supersedeRestorePrecondition}. */
async function supersedeVersion(provider: IMetadataProvider, target: PublishTarget, superseded: MJPageVersionEntity, kind: SupersedeKind, log: CompensatingWriteLog): Promise<void> {
    await log.SaveWithUndo(superseded, 'MJ: Page Versions', () => {
        superseded.Status = 'Superseded';
    }, () => {
        superseded.Status = 'Published';
    }, supersedeRestorePrecondition(provider, target, superseded, kind));
}

/**
 * Step 4: re-reads the pointer (stale unless ours) and every version; re-asserts our version when a
 * concurrent loser superseded it; supersedes every other version still Published.
 */
async function sweepConcurrentPublications(provider: IMetadataProvider, target: PublishTarget, log: CompensatingWriteLog): Promise<void> {
    await assertPointerStillOurs(provider, target);
    const versions = await loadVersionsFresh(provider, target.Page.ID);
    await ensureOwnVersionPublished(versions, target);
    for (const other of versions.filter((v) => v.Status === 'Published' && !UUIDsEqual(v.ID, target.Version.ID))) {
        await supersedeVersion(provider, target, other, 'Sweep', log);
    }
}

/**
 * Re-asserts our version as Published (through the fresh entity) when a concurrent loser superseded
 * it while we hold the pointer. Untracked: step 1's undo restores the whole version row if this
 * publication later rolls back.
 */
async function ensureOwnVersionPublished(versions: MJPageVersionEntity[], target: PublishTarget): Promise<void> {
    const own = versions.find((v) => UUIDsEqual(v.ID, target.Version.ID));
    if (!own) {
        throw new PublishStaleError(`${PUBLISH_STALE_CODE}: version ${target.Version.VersionNumber} disappeared while it was being published`);
    }
    if (own.Status === 'Published') {
        return;
    }
    own.Status = 'Published';
    if (!(await own.Save())) {
        throw new Error(`Re-publishing version ${target.Version.VersionNumber} failed: ${own.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

/** Persistence-boundary check: the PERSISTED page must still point at our version, else a concurrent publisher won. */
async function assertPointerStillOurs(provider: IMetadataProvider, target: PublishTarget): Promise<void> {
    const pointer = await readPersistedPagePointer(provider, target.Page.ID);
    if (!pointer.Ok) {
        throw new Error(`Verifying the page pointer failed: ${pointer.Error}`);
    }
    if (!UUIDsEqual(pointer.PointerID, target.Version.ID)) {
        throw new PublishStaleError(
            `${PUBLISH_STALE_CODE}: page '${target.Page.Name}' was repointed by a concurrent publication while version ${target.Version.VersionNumber} was being published; this publication was rolled back`,
        );
    }
}

/**
 * Publishes a Draft page version directly through `provider` (see the file overview for every
 * guarantee). Never throws: failures come back as `{ Success: false }` with every write undone —
 * or, when undoing would leave the live page inconsistent, with
 * {@link PUBLISH_RECONCILIATION_REQUIRED_CODE} and the version that was left Published.
 */
export async function PublishPageVersionDirect(
    provider: IMetadataProvider,
    user: UserInfo,
    pageID: string,
    pageVersionID: string,
    options: PublishPageVersionOptions = {},
): Promise<PagePublishResult> {
    const lock = options.PublishLock ?? WithPagePublishLock;
    try {
        const first = await lock(pageID, () => publishUnderLock(provider, user, pageID, pageVersionID, options));
        if ('Success' in first) return first;
        // A same-process server capture takes the very same page lock. Release it while capturing,
        // then re-read and compare the exact saved draft under lock before making any writes.
        const capture = await PageArtifactCapture.ForDraft(provider, user, pageID, pageVersionID, first.SpecJSON, options.Registry);
        if (!capture) return fail('The draft changed. Review it again.', [], PUBLISH_STALE_CODE);
        return await lock(pageID, async () => {
            const target = await reloadFreshTarget(provider, pageID, pageVersionID, first);
            if ('Stale' in target) return fail(target.Stale, [], PUBLISH_STALE_CODE);
            return pinAndPublish(provider, user, target, options);
        });
    } catch (err) {
        return fail(`Publishing failed: ${errorText(err instanceof Error ? err : String(err))}`);
    }
}

/**
 * Process-wide registry of in-flight page publications, keyed by `NormalizeUUID(pageID)`; each value
 * is the tail promise of that page's queue and resolves when the newest holder releases it.
 *
 * SHARED CONTRACT: the `Symbol.for` key below is the cross-package contract with
 * `@memberjunction/server`'s `RunWithPageLock` (the `Pages: Publish Page` action), which keeps an
 * identical copy of this accessor (packages may not import each other). `Symbol.for` resolves to the
 * same symbol in every module instance, so both publishers — and duplicate bundles of either —
 * queue on ONE map. Keep the key string and the tail-promise semantics identical in both copies.
 */
const PUBLISH_LOCK_REGISTRY_KEY: unique symbol = Symbol.for('@memberjunction/pages/publishLockByPageId');

/** `globalThis` carrying the shared publish-lock registry. */
type PublishLockHost = typeof globalThis & { [PUBLISH_LOCK_REGISTRY_KEY]?: Map<string, Promise<void>> };

/** The shared registry, created on first use. */
function publishLockRegistry(): Map<string, Promise<void>> {
    const host: PublishLockHost = globalThis;
    let registry = host[PUBLISH_LOCK_REGISTRY_KEY];
    if (!registry) {
        registry = new Map<string, Promise<void>>();
        host[PUBLISH_LOCK_REGISTRY_KEY] = registry;
    }
    return registry;
}

/**
 * Runs `work` after every earlier publication of the same page in this process has settled — the
 * server action's included (shared registry) — so two publishes of one page never interleave their
 * reads and writes. The entry is removed the moment the last queued publication settles, so the
 * registry only holds pages with work in flight.
 */
export async function WithPagePublishLock<T>(pageID: string, work: () => Promise<T>): Promise<T> {
    const registry = publishLockRegistry();
    const key = NormalizeUUID(pageID);
    const previous = registry.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => current);
    registry.set(key, tail);
    try {
        await previous;
        return await work();
    } finally {
        release();
        if (registry.get(key) === tail) {
            registry.delete(key);
        }
    }
}

/** The publish itself, run while holding the page's publish lock. */
async function publishUnderLock(provider: IMetadataProvider, user: UserInfo, pageID: string, pageVersionID: string, options: PublishPageVersionOptions): Promise<PagePublishResult | InitialPublishState> {
    const initial = await loadPublishTarget(provider, pageID, pageVersionID);
    if (typeof initial === 'string') {
        return fail(initial);
    }
    const initialSpec = ParseAndSanitizePageSpec(initial.Version.SpecJSON, { Registry: options.Registry });
    if (!initialSpec.Validation.Valid || !initialSpec.Spec) {
        return fail(`Fix ${initialSpec.Validation.Errors.length} validation error(s) before publishing.`);
    }
    if (options.ArtifactCapture) {
        if (!options.ArtifactCapture.Matches(provider, pageID, pageVersionID, user, initial.Version.SpecJSON)) {
            return fail('The reviewed draft changed. Review it again.', [], PUBLISH_STALE_CODE);
        }
    } else if (PageArtifactBlockIDs(initialSpec.Spec).length) {
        return captureInitialState(initial);
    }
    return pinAndPublish(provider, user, initial, options);
}

/** Reached under lock only after validation and any required artifact capture. */
async function pinAndPublish(provider: IMetadataProvider, user: UserInfo, initial: PublishTarget, options: PublishPageVersionOptions): Promise<PagePublishResult> {
    const pageVersionID = initial.Version.ID;
    // Captured now: the pin resolver awaits, and the entities it was read into may be shared/refreshed.
    const captured = captureInitialState(initial);
    const pin = await (options.BrandKitPinResolver ?? ResolveBrandKitPinForPage)(initial.Page, provider, user);
    const pinFailure = brandKitPinFailure(initial.Page.Name, captured, pin);
    if (pinFailure) {
        return pinFailure;
    }
    const target = await reloadFreshTarget(provider, initial.Page.ID, pageVersionID, captured);
    if ('Stale' in target) {
        return fail(target.Stale, pin.Warnings, PUBLISH_STALE_CODE);
    }
    const parsed = ParseAndSanitizePageSpec(target.Version.SpecJSON, { Registry: options.Registry });
    if (!parsed.Validation.Valid || !parsed.Spec) {
        return fail(`Fix ${parsed.Validation.Errors.length} validation error(s) before publishing.`, pin.Warnings);
    }
    return commitPublish(provider, target, pin, { User: user, PinnedBrandKitVersionID: pin.BrandKitVersionID, NormalizedSpecJSON: JSON.stringify(parsed.Spec) });
}

/** The pointer, spec text and branding the publication validated and pinned against. */
function captureInitialState(initial: PublishTarget): InitialPublishState {
    return {
        Pointer: initial.Page.CurrentPublishedVersionID,
        SpecJSON: initial.Version.SpecJSON,
        BrandID: initial.Page.BrandID,
        BrandKitID: initial.Page.BrandKitID,
    };
}

/**
 * Enforces the branded-page invariant BEFORE writing (mirrors the server action): a page with a
 * BrandKit or Brand must pin a non-empty immutable BrandKit version ID, even when the resolver
 * reports success. Judged against the branding captured before the pin was resolved.
 */
function brandKitPinFailure(pageName: string, branding: InitialPublishState, pin: BrandKitPinResult): PagePublishResult | null {
    if (!pin.Success) {
        return fail(pin.ErrorMessage ?? `${BRANDKIT_PIN_FAILED_CODE}: BrandKit snapshot could not be pinned; publishing was aborted.`, pin.Warnings, BRANDKIT_PIN_FAILED_CODE);
    }
    const branded = Boolean(branding.BrandKitID || branding.BrandID);
    if (branded && !pin.BrandKitVersionID?.trim()) {
        return fail(
            `${BRANDKIT_PIN_FAILED_CODE}: Page '${pageName}' has a BrandKit/Brand but no immutable BrandKit version could be pinned; publication was aborted.`,
            pin.Warnings,
            BRANDKIT_PIN_FAILED_CODE,
        );
    }
    return null;
}

/**
 * Re-reads the page, the target version, and every sibling version right before writing (inside
 * the publish lock). Rejects the publication as stale when the target is no longer a Draft, its
 * SpecJSON was edited while the pin was being resolved, the page's live pointer moved since the
 * first read (another publisher got there first), or the page's Brand/BrandKit changed (the pin
 * would no longer match the page's branding).
 */
async function reloadFreshTarget(provider: IMetadataProvider, pageID: string, pageVersionID: string, initial: InitialPublishState): Promise<PublishTarget | { Stale: string }> {
    const fresh = await loadPublishTarget(provider, pageID, pageVersionID);
    if (typeof fresh === 'string') {
        return { Stale: `${PUBLISH_STALE_CODE}: ${fresh} The publication was rejected because the version changed while it was being prepared.` };
    }
    if (fresh.Version.SpecJSON !== initial.SpecJSON) {
        return { Stale: `${PUBLISH_STALE_CODE}: version ${fresh.Version.VersionNumber} was edited while it was being published; publish again to include the latest draft.` };
    }
    if (!UUIDsEqual(fresh.Page.CurrentPublishedVersionID, initial.Pointer)) {
        return { Stale: `${PUBLISH_STALE_CODE}: page '${fresh.Page.Name}' was published by another request while this publication was being prepared; reload and try again.` };
    }
    if (!UUIDsEqual(fresh.Page.BrandID, initial.BrandID) || !UUIDsEqual(fresh.Page.BrandKitID, initial.BrandKitID)) {
        return { Stale: `${PUBLISH_STALE_CODE}: page '${fresh.Page.Name}' changed its Brand/BrandKit while the BrandKit version was being pinned; publish again so the pin matches the page's branding.` };
    }
    return fresh;
}

/** The entity-transaction capability `RunInEntityTransaction` reads (declared on the entity-data side of a provider). */
type EntityTransactionCapability = NonNullable<Parameters<typeof RunInEntityTransaction>[0]>;

/** Reads a provider's entity-transaction capability; providers without it report none. */
function transactionCapability(provider: IMetadataProvider): EntityTransactionCapability {
    return 'SupportsEntityTransactions' in provider ? (provider as IMetadataProvider & EntityTransactionCapability) : {};
}

async function commitPublish(provider: IMetadataProvider, target: PublishTarget, pin: BrandKitPinResult, write: PublishWrite): Promise<PagePublishResult> {
    const capability = transactionCapability(provider);
    const transactional = capability.SupportsEntityTransactions === true && typeof capability.BeginEntityTransaction === 'function';
    const log = new CompensatingWriteLog(!transactional);
    const outcome: RollbackOutcome = { TargetLeftPublished: false };
    let promotedSplitTestID: string | null;
    try {
        promotedSplitTestID = await RunInEntityTransaction(capability, () => writePublish(provider, target, write, log, outcome));
    } catch (err) {
        return failedCommit(target, pin, err instanceof Error ? err : String(err), await log.Rollback(), outcome);
    }
    return {
        Success: true,
        Message: `Published version ${target.Version.VersionNumber} of '${target.Page.Name}'.`,
        Warnings: pin.Warnings,
        PublishedVersionID: target.Version.ID,
        PinnedBrandKitVersionID: pin.BrandKitVersionID,
        PromotedSplitTestID: promotedSplitTestID,
        Path: 'direct',
    };
}

/**
 * The result of a failed write boundary, with a machine-readable code: reconciliation when
 * compensation deliberately left the target Published (it is live — `PublishedVersionID` names it),
 * stale when a concurrent publication won, otherwise none.
 */
function failedCommit(target: PublishTarget, pin: BrandKitPinResult, err: Error | string, rollbackErrors: string[], outcome: RollbackOutcome): PagePublishResult {
    const reason = errorText(err);
    const suffix = rollbackErrors.length > 0 ? ` Rollback incomplete: ${rollbackErrors.join('; ')}` : ' All changes were rolled back.';
    const message = `Publishing failed: ${reason}.${suffix}`;
    const blocked = rollbackErrors.some((e) => e.includes(PARTIAL_ROLLBACK_PREVENTED_PREFIX));
    if (blocked && outcome.TargetLeftPublished) {
        const result = fail(message, pin.Warnings, PUBLISH_RECONCILIATION_REQUIRED_CODE);
        result.PublishedVersionID = target.Version.ID;
        result.PinnedBrandKitVersionID = pin.BrandKitVersionID;
        return result;
    }
    return fail(message, pin.Warnings, err instanceof PublishStaleError ? PUBLISH_STALE_CODE : undefined);
}

function warningsFromValue(value: PageJsonValue | undefined): string[] {
    if (typeof value === 'string') {
        const parsed = ParsePageJson(value);
        if (parsed.Ok && IsPageJsonArray(parsed.Value)) {
            return warningsFromValue(parsed.Value);
        }
        return value.trim() ? [value.trim()] : [];
    }
    if (IsPageJsonArray(value)) {
        return value.filter((w): w is string => typeof w === 'string' && w.trim().length > 0);
    }
    return [];
}

/**
 * Extracts the `Warnings` output parameter from an action result payload. Accepts the GraphQL
 * client's parsed `ResultData` (an array of `{ Name, Value }` params, or `{ Params: [...] }` when a
 * chat receipt applies); the value may be a string array or its JSON serialization.
 */
export function ExtractPublishWarnings(resultData: PageJsonValue | undefined): string[] {
    return warningsFromValue(ExtractActionOutputValue(resultData, PUBLISH_WARNINGS_OUTPUT_PARAM));
}

/** Extracts the `ResultCode` output parameter (mirrored by the publish action on every outcome) from an action result payload. */
export function ExtractPublishResultCode(resultData: PageJsonValue | undefined): string | null {
    const value = ExtractActionOutputValue(resultData, PUBLISH_RESULT_CODE_OUTPUT_PARAM);
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Extracts the `PublishedVersionID` output parameter from an action result payload (present on success and on reconciliation-required failures). */
export function ExtractPublishedVersionID(resultData: PageJsonValue | undefined): string | null {
    const value = ExtractActionOutputValue(resultData, 'PublishedVersionID');
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Extracts the `PromotedSplitTestID` output parameter from an action result payload. */
export function ExtractPromotedSplitTestID(resultData: PageJsonValue | undefined): string | null {
    const value = ExtractActionOutputValue(resultData, PUBLISH_PROMOTED_SPLIT_TEST_OUTPUT_PARAM);
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Reads one output parameter's value (case-insensitive name) from the GraphQL client's parsed
 * `ResultData`: an array of `{ Name, Value }` params, `{ Params: [...] }` when a chat receipt
 * applies, or a numeric-keyed map (`{"0": { Name, Value }, "1": ...}`) produced by `ActionResolver`
 * when serializing output parameter arrays.
 */
export function ExtractActionOutputValue(resultData: PageJsonValue | undefined, paramName: string): PageJsonValue | undefined {
    let entries: PageJsonValue[] | null = null;
    if (IsPageJsonArray(resultData)) {
        entries = resultData;
    } else if (IsPageJsonObject(resultData)) {
        if ('Params' in resultData) {
            return ExtractActionOutputValue(resultData['Params'], paramName);
        }
        entries = Object.values(resultData);
    }
    if (!entries) {
        return undefined;
    }
    const wanted = paramName.toLowerCase();
    const param = entries.find((p) => IsPageJsonObject(p) && typeof p['Name'] === 'string' && p['Name'].trim().toLowerCase() === wanted);
    return IsPageJsonObject(param) ? param['Value'] : undefined;
}
