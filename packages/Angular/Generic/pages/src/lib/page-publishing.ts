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
 * - publications of the same page are serialized in-process, and the page, the target version and
 *   every Published version are re-read inside that lock right before writing — a publication whose
 *   target is no longer a Draft (or whose page moved underneath it) is rejected as stale;
 * - writes run inside `RunInEntityTransaction` when the provider supports entity transactions,
 *   and are undone by compensating writes in reverse order when it does not. Compensation is
 *   dependency-aware: it halts at the first failed undo, and the new version is only demoted after
 *   the persisted page pointer is confirmed to no longer reference it — otherwise the new version
 *   stays Published and the result carries a reconciliation error;
 * - the version's exact original `SpecJSON` text is restored by compensation (the normalized spec
 *   is only written as part of the undo-protected version save).
 *
 * @module @memberjunction/ng-pages
 */
import { IMetadataProvider, RunInEntityTransaction, RunView, RunViewResult, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { IsPageJsonArray, IsPageJsonObject, ParseAndSanitizePageSpec, ParsePageJson, PageJsonValue } from '@memberjunction/public-pages-core';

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
    /** Machine-readable failure code (for example {@link BRANDKIT_PIN_FAILED_CODE}). */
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

/** Options for {@link PublishPageVersionDirect}. */
export interface PublishPageVersionOptions {
    /** Overrides {@link ResolveBrandKitPinForPage} (tests, hosts with their own BrandKit policy). */
    BrandKitPinResolver?: BrandKitPinResolver;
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

/**
 * Precondition checked before an undo step persists. Receives how many later-recorded undos
 * already failed or were blocked during this rollback. Returns a reason string to BLOCK the undo
 * (the record keeps its newer, still-consistent value), or null to let it run.
 */
type UndoPrecondition = (priorFailures: number) => Promise<string | null>;

/** One recorded compensation. */
interface UndoStep {
    Undo: () => Promise<void>;
    Precondition?: UndoPrecondition;
}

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
     * `precondition` (checked only when undo writes are persisted) can block that undo when a later
     * compensation it depends on did not take effect.
     */
    public async SaveWithUndo(record: SavableRecord, entityName: string, apply: () => void, restore: () => void, precondition?: UndoPrecondition): Promise<void> {
        apply();
        if (!(await record.Save())) {
            restore();
            throw new Error(`Saving ${entityName} failed: ${record.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        const undo = async (): Promise<void> => {
            restore();
            if (this.persistUndo && !(await record.Save())) {
                throw new Error(`Rolling back ${entityName} failed: ${record.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        };
        this.undoSteps.push({ Undo: undo, Precondition: precondition });
    }

    /**
     * Runs the undo steps in reverse order and returns the messages of steps that failed or were
     * blocked. Earlier writes are prerequisites of later ones (version published → page pointed at
     * it → prior superseded), so each step's precondition sees how many later undos already failed
     * and can refuse to run — undoing an earlier write after a dependent undo failed would leave the
     * live page pointing at a version that is no longer Published.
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

    /** Runs one undo (after its precondition); returns a failure/blocked message, or null on success. */
    private async runStep(step: UndoStep, priorFailures: number): Promise<string | null> {
        try {
            if (this.persistUndo && step.Precondition) {
                const blocked = await step.Precondition(priorFailures);
                if (blocked) {
                    return blocked;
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

/** Persisted slice of `MJ: Pages` the rollback reads to confirm the live pointer. */
interface PersistedPagePointer {
    ID: MJPageEntity['ID'];
    CurrentPublishedVersionID: MJPageEntity['CurrentPublishedVersionID'];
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

/**
 * Undo precondition for demoting the newly published version: the persisted page pointer must no
 * longer reference it. If the pointer restore failed (or cannot be confirmed) the version stays
 * Published so the live page never points at a Draft.
 */
function pointerReleasedPrecondition(provider: IMetadataProvider, page: MJPageEntity, version: MJPageVersionEntity): UndoPrecondition {
    return async (): Promise<string | null> => {
        const label = `v${version.VersionNumber} (${version.ID})`;
        const pointer = await readPersistedPagePointer(provider, page.ID);
        if (!pointer.Ok) {
            return `${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer could not be verified (${pointer.Error}); ${label} was left Published — reconcile page '${page.Name}' manually.`;
        }
        if (UUIDsEqual(pointer.PointerID, version.ID)) {
            return `${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer still references ${label}; it was left Published so page '${page.Name}' keeps a valid live version — reconcile manually.`;
        }
        return null;
    };
}

/**
 * Undo precondition for restoring the page pointer: every prior version superseded by this publish
 * must have been restored to Published first. If one could not be, the pointer stays on the new
 * (still Published) version instead of being pointed back at a Superseded one.
 */
function priorsRestoredPrecondition(page: MJPageEntity, version: MJPageVersionEntity): UndoPrecondition {
    return async (priorFailures: number): Promise<string | null> => {
        if (priorFailures === 0) {
            return null;
        }
        return `${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: a superseded version could not be restored, so the page pointer still references v${version.VersionNumber} (${version.ID}); page '${page.Name}' was left on that Published version — reconcile manually.`;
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
 * Publishes the version, repoints the page, then supersedes prior published versions — in that
 * order. Returns the split test promoted onto the page (or null).
 */
async function writePublish(provider: IMetadataProvider, target: PublishTarget, write: PublishWrite, log: CompensatingWriteLog): Promise<string | null> {
    const { Page: page, Version: version } = target;
    const pendingSplitTestID = ReadPendingSplitTestID(version);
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
    }, pointerReleasedPrecondition(provider, page, version));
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
    }, priorsRestoredPrecondition(page, version));
    for (const prior of target.Others.filter((v) => v.Status === 'Published')) {
        await log.SaveWithUndo(prior, 'MJ: Page Versions', () => {
            prior.Status = 'Superseded';
        }, () => {
            prior.Status = 'Published';
        });
    }
    return pendingSplitTestID;
}

/**
 * Publishes a Draft page version directly through `provider` (see the file overview for every
 * guarantee). Never throws: failures come back as `{ Success: false }` with every write undone.
 */
export async function PublishPageVersionDirect(
    provider: IMetadataProvider,
    user: UserInfo,
    pageID: string,
    pageVersionID: string,
    options: PublishPageVersionOptions = {},
): Promise<PagePublishResult> {
    try {
        return await WithPagePublishLock(pageID, () => publishUnderLock(provider, user, pageID, pageVersionID, options));
    } catch (err) {
        return fail(`Publishing failed: ${errorText(err instanceof Error ? err : String(err))}`);
    }
}

/** Tail of the in-flight publication chain per page, keyed by `NormalizeUUID(pageID)`. */
const pagePublishLocks = new Map<string, Promise<void>>();

/**
 * Runs `work` after every earlier publication of the same page (in this process) has settled, so
 * two publishes of one page never interleave their reads and writes. The entry is removed the
 * moment the last queued publication settles, so the map only holds pages with work in flight.
 */
export async function WithPagePublishLock<T>(pageID: string, work: () => Promise<T>): Promise<T> {
    const key = NormalizeUUID(pageID);
    const previous = pagePublishLocks.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => current);
    pagePublishLocks.set(key, tail);
    await previous;
    try {
        return await work();
    } finally {
        release();
        if (pagePublishLocks.get(key) === tail) {
            pagePublishLocks.delete(key);
        }
    }
}

/** The publish itself, run while holding the page's publish lock. */
async function publishUnderLock(provider: IMetadataProvider, user: UserInfo, pageID: string, pageVersionID: string, options: PublishPageVersionOptions): Promise<PagePublishResult> {
    const initial = await loadPublishTarget(provider, pageID, pageVersionID);
    if (typeof initial === 'string') {
        return fail(initial);
    }
    const initialSpec = ParseAndSanitizePageSpec(initial.Version.SpecJSON);
    if (!initialSpec.Validation.Valid || !initialSpec.Spec) {
        return fail(`Fix ${initialSpec.Validation.Errors.length} validation error(s) before publishing.`);
    }
    // Captured now: the pin resolver awaits, and the entity it was read into may be shared/refreshed.
    const initialPointer = initial.Page.CurrentPublishedVersionID;
    const pin = await (options.BrandKitPinResolver ?? ResolveBrandKitPinForPage)(initial.Page, provider, user);
    const pinFailure = brandKitPinFailure(initial.Page, pin);
    if (pinFailure) {
        return pinFailure;
    }
    const target = await reloadFreshTarget(provider, initial.Page.ID, pageVersionID, initialPointer);
    if ('Stale' in target) {
        return fail(target.Stale, pin.Warnings, PUBLISH_STALE_CODE);
    }
    const parsed = ParseAndSanitizePageSpec(target.Version.SpecJSON);
    if (!parsed.Validation.Valid || !parsed.Spec) {
        return fail(`Fix ${parsed.Validation.Errors.length} validation error(s) before publishing.`, pin.Warnings);
    }
    return commitPublish(provider, target, pin, { User: user, PinnedBrandKitVersionID: pin.BrandKitVersionID, NormalizedSpecJSON: JSON.stringify(parsed.Spec) });
}

/**
 * Enforces the branded-page invariant BEFORE writing (mirrors the server action): a page with a
 * BrandKit or Brand must pin a non-empty immutable BrandKit version ID, even when the resolver
 * reports success.
 */
function brandKitPinFailure(page: MJPageEntity, pin: BrandKitPinResult): PagePublishResult | null {
    if (!pin.Success) {
        return fail(pin.ErrorMessage ?? `${BRANDKIT_PIN_FAILED_CODE}: BrandKit snapshot could not be pinned; publishing was aborted.`, pin.Warnings, BRANDKIT_PIN_FAILED_CODE);
    }
    const branded = Boolean(page.BrandKitID || page.BrandID);
    if (branded && !pin.BrandKitVersionID?.trim()) {
        return fail(
            `${BRANDKIT_PIN_FAILED_CODE}: Page '${page.Name}' has a BrandKit/Brand but no immutable BrandKit version could be pinned; publication was aborted.`,
            pin.Warnings,
            BRANDKIT_PIN_FAILED_CODE,
        );
    }
    return null;
}

/**
 * Re-reads the page, the target version, and every sibling version right before writing (inside
 * the publish lock). Rejects the publication as stale when the target is no longer a Draft or the
 * page's live pointer moved since the first read (another publisher got there first).
 */
async function reloadFreshTarget(provider: IMetadataProvider, pageID: string, pageVersionID: string, initialPointer: string | null): Promise<PublishTarget | { Stale: string }> {
    const fresh = await loadPublishTarget(provider, pageID, pageVersionID);
    if (typeof fresh === 'string') {
        return { Stale: `${PUBLISH_STALE_CODE}: ${fresh} The publication was rejected because the version changed while it was being prepared.` };
    }
    if (!UUIDsEqual(fresh.Page.CurrentPublishedVersionID, initialPointer)) {
        return { Stale: `${PUBLISH_STALE_CODE}: page '${fresh.Page.Name}' was published by another request while this publication was being prepared; reload and try again.` };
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
    let promotedSplitTestID: string | null;
    try {
        promotedSplitTestID = await RunInEntityTransaction(capability, () => writePublish(provider, target, write, log));
    } catch (err) {
        const rollbackErrors = await log.Rollback();
        const reason = errorText(err instanceof Error ? err : String(err));
        const suffix = rollbackErrors.length > 0 ? ` Rollback incomplete: ${rollbackErrors.join('; ')}` : ' All changes were rolled back.';
        return fail(`Publishing failed: ${reason}.${suffix}`, pin.Warnings);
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

/** Extracts the `PromotedSplitTestID` output parameter from an action result payload. */
export function ExtractPromotedSplitTestID(resultData: PageJsonValue | undefined): string | null {
    const value = ExtractActionOutputValue(resultData, PUBLISH_PROMOTED_SPLIT_TEST_OUTPUT_PARAM);
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Reads one output parameter's value (case-insensitive name) from the GraphQL client's parsed
 * `ResultData`: an array of `{ Name, Value }` params, or `{ Params: [...] }` when a chat receipt applies.
 */
export function ExtractActionOutputValue(resultData: PageJsonValue | undefined, paramName: string): PageJsonValue | undefined {
    if (IsPageJsonObject(resultData)) {
        return ExtractActionOutputValue(resultData['Params'], paramName);
    }
    if (!IsPageJsonArray(resultData)) {
        return undefined;
    }
    const wanted = paramName.toLowerCase();
    const param = resultData.find((p) => IsPageJsonObject(p) && typeof p['Name'] === 'string' && p['Name'].trim().toLowerCase() === wanted);
    return IsPageJsonObject(param) ? param['Value'] : undefined;
}
