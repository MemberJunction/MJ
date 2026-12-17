/**
 * @fileoverview Auto-enrolls new members of an `MJ: Lists` list into a Flow agent journey.
 *
 * **Delta, not full sync.** The watcher reads only `MJ: List Details` rows CHANGED since its
 * watermark and hands the `Active` ones to {@link WorkflowEnrollmentService.EnrollAudience} with
 * `EnrollmentSource = 'List'` and `SourceListID`. The watermark it returns is the caller's to persist
 * (a scheduled job's state, a `Configuration` bag), so the watcher itself holds no durable state and
 * any host can run the next pass.
 *
 * **The cursor follows `__mj_UpdatedAt`, not `__mj_CreatedAt`.** A membership created `Pending` and
 * approved later becomes `Active` by an UPDATE; a creation-time cursor had already consumed the row
 * and never saw the activation. Every status change moves `__mj_UpdatedAt`, so the activation is a
 * fresh delta.
 *
 * **The cursor is a bounded keyset.** `__mj_UpdatedAt` is `DATETIMEOFFSET(7)` (100 ns) while a
 * JavaScript `Date` carries milliseconds (drivers truncate or round the rest), so the watcher can
 * never name a row's exact timestamp in a filter. It alternates two phases instead:
 * - **Forward** — `__mj_UpdatedAt >= SliceEnd` (nothing below `SliceEnd` is unread), ordered
 *   `__mj_UpdatedAt, ID`. After a FULL forward page whose newest row reads as `t` ms, the rows that
 *   might share that row's true timestamp lie in the **slice** `[max(t − 1 ms, previous SliceEnd),
 *   min(t + 1 ms, read limit))`. The page's rows inside the slice (at most one page) become the
 *   slice's exclusion list. After a SHORT forward page every settled row was read, so the cursor
 *   simply moves forward to the slice end.
 * - **Slice drain** — `SliceStart <= __mj_UpdatedAt < SliceEnd AND ID > AfterID`, ordered by `ID`
 *   alone, minus the exclusion list. Each full page advances `AfterID`; the first short page ends the
 *   slice and the cursor resumes Forward at `SliceEnd`. Any number of rows sharing one millisecond is
 *   therefore drained page by page while the carried exclusion list never exceeds ONE page.
 *   `AfterID` is compared ONLY by the database (`ID > '…'` and `ORDER BY ID` on the same column), so
 *   SQL Server's `uniqueidentifier` ordering and PostgreSQL's `uuid` ordering are each self-consistent;
 *   the watcher never orders IDs itself.
 *
 * **Re-updates are fresh deltas.** An excluded row stays excluded only while
 * `__mj_UpdatedAt < At + 1 ms`, where `At` is the millisecond it was processed at — so a re-update
 * (a `Pending` membership approved) at or after `At + 1 ms` is always read again, in the slice drain
 * or by the next Forward read. **Residual limit:** a second write to the SAME row before `At + 1 ms`
 * (inside the millisecond the driver reported for its processed version) is indistinguishable at
 * millisecond precision and is not seen as a new delta.
 *
 * **Settle semantics and the late-commit lookback.** A row's `__mj_UpdatedAt` is assigned when its
 * statement runs, but the row becomes visible only when its transaction commits. Two mechanisms cover
 * that gap:
 * - Every read is limited to rows stamped at or before the millisecond `now − SettleLagMs` (default
 *   {@link DEFAULT_LIST_DELTA_SETTLE_LAG_MS}), and a slice is never drained before that horizon has
 *   passed its end — so a transaction committing within the lag lands AHEAD of the watermark.
 * - Every pass that resumes from a watermark first runs a **late-commit sweep**: it re-reads the rows
 *   stamped in the bounded window `[cursor lower edge − LateCommitLookbackMs, cursor lower edge)`
 *   (default {@link DEFAULT_LIST_DELTA_LATE_COMMIT_LOOKBACK_MS}), paged by `ID` alone over that fixed
 *   window so it always terminates, and re-publishes its Active members. A row the delta pass already
 *   handled is absorbed by the worker (see "No duplicate enrollments" below); a row that committed
 *   late, behind the watermark, is enrolled.
 *
 * Guarantee: with passes every `I` ms, a membership whose transaction commits at most
 * `SettleLagMs + LateCommitLookbackMs − I` after its row was stamped is always enrolled. Size the
 * lookback above the longest membership-write transaction plus the pass interval and clock skew. A
 * commit later than that is only recovered by a pass from `Watermark: null`, which is likewise
 * idempotent. The sweep's cost is bounded by the membership churn inside the lookback window; an
 * unchanged window re-publishes a byte-identical page, which the queue absorbs as a `Duplicate`.
 *
 * **No duplicate enrollments, and no lost ones.** A member can be read again — a replayed page (an old
 * watermark, a crashed pass that never saved its new watermark), the late-commit sweep, a full rescan
 * from `Watermark: null` — and each re-read is absorbed under every re-enrollment policy:
 * - Every subject carries `EnrollmentEventID` = its `MJ: List Details` row ID, a stable identity of the
 *   membership event, which maps the member onto the SAME `Multiple` run key (and `Once` uses the base
 *   key itself), so the re-read is a `DuplicateKey`.
 * - Every subject carries `DeliveryID` = a hash of the campaign plus the membership row's ID and
 *   `__mj_UpdatedAt` — a stable identity of the membership VERSION that does not depend on which other
 *   rows share its page. Under `Cooldown` a re-read after the window expired derives a new window key,
 *   but its unchanged `DeliveryID` makes it a `DuplicateDelivery`; a re-activated (re-updated) membership
 *   has a new `DeliveryID` and is evaluated against the cooldown normally.
 * - The page's `BatchID` is derived from the page's content AND the campaign (list, agent, normalized
 *   re-enrollment key), so a byte-identical replay is de-duplicated at the queue while two campaigns
 *   over the same list never collide.
 * - The watermark advances past a page only when EVERY chunk of it was accepted by the queue; a
 *   rejected publish stops the pass with the watermark before that page, so the next pass retries it.
 *
 * **Watermark compatibility.** A watermark persisted in the original shape `{ UpdatedAt, Boundary }`
 * (no `Phase`) is still accepted: it is read as a slice `[UpdatedAt − 1 ms, UpdatedAt + 1 ms)` whose
 * exclusion list is that `Boundary`, which selects exactly the rows the original filter selected.
 *
 * @module @memberjunction/task-graph
 */
import { createHash } from 'node:crypto';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJListDetailEntity, MJListEntity } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, UUIDMap } from '@memberjunction/global';
import { RequireUUID } from './workflow-enrollment-store';
import { DEFAULT_REENROLLMENT_BASE_KEY, type EnrollAudienceResult, type WorkflowEnrollmentConfiguration } from './workflow-enrollment-types';
import { WorkflowEnrollmentService } from './WorkflowEnrollmentService';

/**
 * Rows read per keyset page when the caller supplies no `PageSize`. Matches the default enrollment
 * chunk so one page normally becomes one `workflow.enroll` message. It also bounds the slice
 * exclusion list, which never holds more than one page of rows.
 */
export const DEFAULT_LIST_DELTA_PAGE_SIZE = 500;

/**
 * How far behind "now" the watcher stops reading, in ms. A row is read only once its
 * `__mj_UpdatedAt` is at least this old, so a membership-write transaction that commits within this
 * lag of stamping its row still lands AHEAD of the watermark. A transaction that commits LATER than
 * this after its row was stamped can land behind the watermark and is not seen by delta passes — set
 * the lag above your longest membership-write transaction plus app/database clock skew, and run an
 * occasional pass from `Watermark: null` as the idempotent backstop. Pass `SettleLagMs: 0` only where
 * nothing else writes concurrently (tests).
 */
export const DEFAULT_LIST_DELTA_SETTLE_LAG_MS = 5_000;

/**
 * How far below the cursor's lower edge the late-commit sweep re-reads, in ms (see the module doc).
 * One minute covers membership-write transactions and pass intervals of tens of seconds while keeping
 * the re-read bounded by a minute of membership churn. Pass `LateCommitLookbackMs: 0` to disable the
 * sweep (only where every membership write commits inside `SettleLagMs`).
 */
export const DEFAULT_LIST_DELTA_LATE_COMMIT_LOOKBACK_MS = 60_000;

/**
 * Tolerance between a row's stored `__mj_UpdatedAt` and the millisecond `Date` a driver hands back
 * (drivers truncate or round the sub-millisecond digits). One millisecond covers either.
 */
const UPDATED_AT_TOLERANCE_MS = 1;

/** Digits of a SHA-256 hex digest consumed by `hashToUUID` (128 bits — one UUID). */
const BATCH_ID_HEX_LENGTH = 32;

/** Cursor phase of a {@link ListDeltaWatermark}. */
export type ListDeltaCursorPhase = 'Forward' | 'Slice';

/** One processed row inside the slice being drained. */
export interface ListDeltaBoundaryEntry {
    ID: string;
    /** ISO timestamp (millisecond precision) of the row's `__mj_UpdatedAt` when it was processed. */
    At: string;
}

/**
 * Where the previous pass stopped. `null` / absent means "from the beginning of the list".
 *
 * - `Phase: 'Forward'` — every row below `SliceEnd` is processed; the next read is
 *   `__mj_UpdatedAt >= SliceEnd`. `Boundary` is empty.
 * - `Phase: 'Slice'` — rows in `[SliceStart, SliceEnd)` are being drained in `ID` order: rows with
 *   `ID > AfterID` (all of them when `AfterID` is null) not in `Boundary` remain; then Forward from
 *   `SliceEnd`. `Boundary` holds at most one page of rows.
 * - No `Phase` — the original shape `{ UpdatedAt, Boundary }`, read as a `Slice` of
 *   `[UpdatedAt − 1 ms, UpdatedAt + 1 ms)` with no `AfterID`.
 */
export interface ListDeltaWatermark {
    /** ISO timestamp (millisecond precision) of the newest processed row's `__mj_UpdatedAt`. */
    UpdatedAt: string;
    /** Processed rows excluded from the slice drain while each is still the version processed. */
    Boundary: ListDeltaBoundaryEntry[];
    /** Cursor phase. Absent on a watermark persisted in the original shape. */
    Phase?: ListDeltaCursorPhase;
    /** `Slice` phase: inclusive lower edge (ISO) of the slice. */
    SliceStart?: string;
    /** `Slice` phase: exclusive upper edge (ISO). `Forward` phase: inclusive lower bound of the next read. */
    SliceEnd?: string;
    /** `Slice` phase: ID of the last row drained, in the database's own `ID` order (normalized). */
    AfterID?: string | null;
}

/** One watcher pass. */
export interface ListDeltaWatchRequest {
    ListID: string;
    /** Flow agent the list's new members are enrolled into. */
    AgentID: string;
    Watermark?: ListDeltaWatermark | null;
    Configuration?: WorkflowEnrollmentConfiguration | null;
    /** Base re-enrollment key (the campaign). Part of every page's `BatchID`, so campaigns never collide. */
    ReenrollmentKey?: string;
    /** Rows per keyset page — a positive integer. Defaults to {@link DEFAULT_LIST_DELTA_PAGE_SIZE}. */
    PageSize?: number;
    /** Read horizon lag behind now, in ms. Defaults to {@link DEFAULT_LIST_DELTA_SETTLE_LAG_MS}. */
    SettleLagMs?: number;
    /**
     * Width of the late-commit sweep below the cursor, in ms (non-negative; `0` disables it). Defaults
     * to {@link DEFAULT_LIST_DELTA_LATE_COMMIT_LOOKBACK_MS}.
     */
    LateCommitLookbackMs?: number;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

/** Result of one watcher pass. */
export interface ListDeltaWatchResult {
    /** `false` when a read failed or any chunk was rejected — the watermark then stops before that page. */
    Success: boolean;
    /** Membership rows read past the watermark (all statuses) on pages that were fully enqueued. */
    DeltaCount: number;
    /** Distinct Active members actually enqueued (rejected chunks never count). */
    QueuedCount: number;
    /**
     * Membership rows re-read by the late-commit sweep (all statuses). Not part of `DeltaCount`: most are
     * rows an earlier pass already handled, re-published so the worker absorbs them.
     */
    LateCommitRescanCount: number;
    /** Active members the late-commit sweep enqueued (already-enrolled ones are skipped by the worker). */
    LateCommitQueuedCount: number;
    /** One entry per page handed to `EnrollAudience` (including a rejected one). */
    Batches: Array<Pick<EnrollAudienceResult, 'BatchID' | 'QueuedCount' | 'ChunkCount' | 'RejectedCount'>>;
    /** Watermark to persist for the next pass — never beyond a page that was not fully enqueued. */
    Watermark: ListDeltaWatermark | null;
    ErrorMessage?: string;
}

/** The membership fields the watcher reads. */
export type ListDetailDeltaRow = Pick<MJListDetailEntity, 'ID' | 'RecordID' | 'Status' | '__mj_UpdatedAt'>;

/** Options of {@link AdvanceWatermark}. */
export interface AdvanceWatermarkOptions {
    /** Page size the page was read with — a page shorter than this ends its phase. */
    PageSize?: number;
    /** Exclusive millisecond read limit of the pass; a slice never extends past it. */
    ReadLimitMs?: number;
}

/** A parsed, validated cursor. Times are epoch milliseconds. */
type DeltaCursor =
    | { Phase: 'Forward'; UpdatedAtMs: number; FromMs: number | null }
    | { Phase: 'Slice'; UpdatedAtMs: number; StartMs: number; EndMs: number; Exclude: ListDeltaBoundaryEntry[]; AfterID: string | null };

/** Detects list-membership deltas and auto-enrolls them. */
export class ListDeltaEnrollmentWatcher {
    /** Runs one pass: read every settled page past the watermark, enroll each page, advance the watermark. */
    public async RunOnce(request: ListDeltaWatchRequest): Promise<ListDeltaWatchResult> {
        const result: ListDeltaWatchResult = {
            Success: true, DeltaCount: 0, QueuedCount: 0, LateCommitRescanCount: 0, LateCommitQueuedCount: 0, Batches: [], Watermark: request.Watermark ?? null,
        };
        try {
            RequireUUID(request.ListID, 'ListID');
            RequireUUID(request.AgentID, 'AgentID');
            const pageSize = ResolveListDeltaPageSize(request.PageSize);
            const lookbackMs = resolveLookbackMs(request.LateCommitLookbackMs);
            const startCursor = ParseWatermark(result.Watermark);
            const subjectEntityID = await this.resolveListEntityID(request);
            // Exclusive limit: every row stamped in or before the horizon millisecond is settled.
            const readLimitMs = Date.now() - Math.max(0, request.SettleLagMs ?? DEFAULT_LIST_DELTA_SETTLE_LAG_MS) + UPDATED_AT_TOLERANCE_MS;
            // A slice whose end the horizon has not passed yet may still gain rows below `AfterID`; wait.
            if (startCursor?.Phase === 'Slice' && startCursor.EndMs > readLimitMs) return result;

            const sweepError = await this.sweepLateCommits(request, subjectEntityID, startCursor, lookbackMs, readLimitMs, pageSize, result);
            if (sweepError !== null) return { ...result, Success: false, ErrorMessage: sweepError };

            for (;;) {
                const cursor = ParseWatermark(result.Watermark);
                const page = await this.readPage(request, cursor, readLimitMs, pageSize);
                if (page.length > 0) {
                    const enrolled = await this.enrollPage(request, subjectEntityID, page, result.Watermark, pageSize);
                    result.Batches.push({ BatchID: enrolled.BatchID, QueuedCount: enrolled.QueuedCount, ChunkCount: enrolled.ChunkCount, RejectedCount: enrolled.RejectedCount });
                    if (!enrolled.Success) {
                        // Nothing past the previous watermark is acknowledged: the whole page is retried
                        // next pass, and members that DID enqueue are absorbed by their stable event IDs.
                        return { ...result, Success: false, ErrorMessage: enrolled.ErrorMessage ?? 'Enrollment publish failed.' };
                    }
                    result.DeltaCount += page.length;
                    result.QueuedCount += enrolled.QueuedCount;
                }
                const previous = result.Watermark;
                result.Watermark = AdvanceWatermark(previous, page, { PageSize: pageSize, ReadLimitMs: readLimitMs });
                // A short Forward page read everything settled; a short Slice page only ends the slice.
                if ((cursor === null || cursor.Phase === 'Forward') && page.length < pageSize) break;
                // Progress guard: an empty read that did not move the cursor can never move it — stop
                // rather than re-read the same nothing forever (an empty Slice page DOES move it: the
                // slice ends and the cursor turns Forward, so the loop continues past it).
                if (page.length === 0 && JSON.stringify(result.Watermark) === JSON.stringify(previous)) break;
            }
            return result;
        } catch (e) {
            return { ...result, Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    /**
     * The late-commit sweep (see the module doc): re-reads `[lower edge − lookback, lower edge)` of the
     * starting cursor, paged by `ID` over that FIXED window, and re-publishes each page's Active members.
     * Skipped on a first pass (no watermark — the delta pass reads everything) and when disabled.
     * Returns `null` on success, else the publish error (the pass then stops without advancing).
     */
    private async sweepLateCommits(
        request: ListDeltaWatchRequest,
        subjectEntityID: string,
        startCursor: DeltaCursor | null,
        lookbackMs: number,
        readLimitMs: number,
        pageSize: number,
        result: ListDeltaWatchResult,
    ): Promise<string | null> {
        if (!startCursor || lookbackMs <= 0) return null;
        const edgeMs = startCursor.Phase === 'Forward' ? startCursor.FromMs : startCursor.StartMs;
        if (edgeMs === null) return null;
        const windowEndMs = Math.min(edgeMs, readLimitMs);
        const windowStartMs = windowEndMs - lookbackMs;
        let afterID: string | null = null;
        for (;;) {
            const page = await this.readSweepPage(request, windowStartMs, windowEndMs, afterID, pageSize);
            if (page.length > 0) {
                const enrolled = await this.enrollPage(request, subjectEntityID, page, null, pageSize);
                result.Batches.push({ BatchID: enrolled.BatchID, QueuedCount: enrolled.QueuedCount, ChunkCount: enrolled.ChunkCount, RejectedCount: enrolled.RejectedCount });
                if (!enrolled.Success) return enrolled.ErrorMessage ?? 'Late-commit sweep publish failed.';
                result.LateCommitRescanCount += page.length;
                result.LateCommitQueuedCount += enrolled.QueuedCount;
            }
            if (page.length === 0 || page.length < pageSize) return null;
            afterID = NormalizeUUID(page[page.length - 1].ID);
        }
    }

    private async readSweepPage(request: ListDeltaWatchRequest, startMs: number, endMs: number, afterID: string | null, pageSize: number): Promise<ListDetailDeltaRow[]> {
        const keyset = afterID ? ` AND ID > '${afterID}'` : '';
        const result = await RunView.FromMetadataProvider(request.Provider).RunView<ListDetailDeltaRow>(
            {
                EntityName: 'MJ: List Details',
                ExtraFilter: `ListID='${request.ListID}' AND __mj_UpdatedAt >= '${iso(startMs)}' AND __mj_UpdatedAt < '${iso(endMs)}'${keyset}`,
                // Keyset by ID alone over a fixed window — the database's own ID order, as in the slice drain.
                OrderBy: 'ID ASC',
                Fields: ['ID', 'RecordID', 'Status', '__mj_UpdatedAt'],
                MaxRows: pageSize,
                ResultType: 'simple',
                BypassCache: true,
            },
            request.ContextUser,
        );
        if (!result.Success) throw new Error(`Re-reading list ${request.ListID} membership for late commits failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    /** The list's `EntityID` — every member record belongs to it, so it is the enrollment's subject entity. */
    private async resolveListEntityID(request: ListDeltaWatchRequest): Promise<string> {
        const result = await RunView.FromMetadataProvider(request.Provider).RunView<Pick<MJListEntity, 'ID' | 'EntityID'>>(
            { EntityName: 'MJ: Lists', ExtraFilter: `ID='${request.ListID}'`, Fields: ['ID', 'EntityID'], ResultType: 'simple' },
            request.ContextUser,
        );
        const list = result.Results?.[0];
        if (!result.Success || !list) throw new Error(`List ${request.ListID} was not found${result.ErrorMessage ? `: ${result.ErrorMessage}` : '.'}`);
        return list.EntityID;
    }

    private async readPage(request: ListDeltaWatchRequest, cursor: DeltaCursor | null, readLimitMs: number, pageSize: number): Promise<ListDetailDeltaRow[]> {
        const sliceDrain = cursor?.Phase === 'Slice';
        // The read limit is redundant inside a slice (a slice never extends past it) but kept explicit.
        const horizon = ` AND __mj_UpdatedAt < '${new Date(readLimitMs).toISOString()}'`;
        const result = await RunView.FromMetadataProvider(request.Provider).RunView<ListDetailDeltaRow>(
            {
                EntityName: 'MJ: List Details',
                ExtraFilter: `ListID='${request.ListID}'${buildCursorFilter(cursor)}${horizon}`,
                // The slice drain's `ID > AfterID` keyset must follow the database's own ID order.
                OrderBy: sliceDrain ? 'ID ASC' : '__mj_UpdatedAt ASC, ID ASC',
                Fields: ['ID', 'RecordID', 'Status', '__mj_UpdatedAt'],
                MaxRows: pageSize,
                ResultType: 'simple',
                BypassCache: true,
            },
            request.ContextUser,
        );
        if (!result.Success) throw new Error(`Reading list ${request.ListID} membership failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    private async enrollPage(
        request: ListDeltaWatchRequest,
        subjectEntityID: string,
        page: ListDetailDeltaRow[],
        watermark: ListDeltaWatermark | null,
        pageSize: number,
    ): Promise<EnrollAudienceResult> {
        const active = page.filter((row) => row.Status === 'Active');
        return WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: request.AgentID,
            SubjectEntityID: subjectEntityID,
            Subjects: active.map((row) => ({
                RecordID: row.RecordID,
                EnrollmentEventID: row.ID,
                DeliveryID: MembershipDeliveryID(request.ListID, request.AgentID, request.ReenrollmentKey, row),
                EventAt: new Date(updatedMs(row)).toISOString(),
            })),
            EnrollmentSource: 'List',
            SourceListID: request.ListID,
            Configuration: request.Configuration ?? null,
            ReenrollmentKey: request.ReenrollmentKey,
            ChunkSize: pageSize,
            BatchID: PageBatchID(request.ListID, request.AgentID, request.ReenrollmentKey, watermark, page),
            ContextUser: request.ContextUser,
            Provider: request.Provider,
        });
    }
}

/**
 * A UUID-shaped batch ID derived from the page's CONTENT and its CAMPAIGN — list, agent, normalized
 * re-enrollment base key (blank → {@link DEFAULT_REENROLLMENT_BASE_KEY}, exactly as `EnrollAudience`
 * normalizes it), starting watermark, and every row's ID and update time. A byte-identical replay of
 * the same campaign reuses it, so the queue de-duplicates the re-publish; a different campaign over
 * the same page (`spring` vs `summer`), or a page whose content changed, gets a fresh batch.
 * Exported for tests.
 */
export function PageBatchID(
    listID: string,
    agentID: string,
    reenrollmentKey: string | null | undefined,
    watermark: ListDeltaWatermark | null,
    page: ReadonlyArray<ListDetailDeltaRow>,
): string {
    const identity = [
        NormalizeUUID(listID),
        NormalizeUUID(agentID),
        // JSON-quoted so a key containing the separator cannot alias another identity.
        JSON.stringify(reenrollmentKey?.trim() || DEFAULT_REENROLLMENT_BASE_KEY),
        watermark ? JSON.stringify(watermark) : '',
        ...page.map((row) => `${NormalizeUUID(row.ID)}@${updatedMs(row)}`),
    ].join('|');
    return hashToUUID(identity);
}

/**
 * The stable DELIVERY identity of one membership VERSION for one campaign — list, agent, normalized
 * re-enrollment base key, the `MJ: List Details` row ID and its `__mj_UpdatedAt` (ms). It does not
 * depend on the page around the row, so a rescan or late-commit sweep whose page composition differs
 * still presents an unchanged member with the identity it was first enrolled under (a
 * `DuplicateDelivery` even under `Cooldown`), while a re-updated membership gets a fresh one.
 * Exported for tests.
 */
export function MembershipDeliveryID(
    listID: string,
    agentID: string,
    reenrollmentKey: string | null | undefined,
    row: Pick<ListDetailDeltaRow, 'ID' | '__mj_UpdatedAt'>,
): string {
    const identity = [
        'membership',
        NormalizeUUID(listID),
        NormalizeUUID(agentID),
        JSON.stringify(reenrollmentKey?.trim() || DEFAULT_REENROLLMENT_BASE_KEY),
        `${NormalizeUUID(row.ID)}@${updatedMs(row)}`,
    ].join('|');
    return hashToUUID(identity);
}

/**
 * Validates a caller-supplied page size: absent → {@link DEFAULT_LIST_DELTA_PAGE_SIZE}; anything else
 * must be a positive integer. A fractional or non-positive size is REFUSED rather than floored — a
 * size that floors to zero would read empty pages that never end the pass. Exported for tests.
 */
export function ResolveListDeltaPageSize(pageSize: number | null | undefined): number {
    if (pageSize === undefined || pageSize === null) return DEFAULT_LIST_DELTA_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new Error(`PageSize must be a positive integer (got ${String(pageSize)}).`);
    return pageSize;
}

function resolveLookbackMs(lookbackMs: number | null | undefined): number {
    if (lookbackMs === undefined || lookbackMs === null) return DEFAULT_LIST_DELTA_LATE_COMMIT_LOOKBACK_MS;
    if (!Number.isFinite(lookbackMs) || lookbackMs < 0) throw new Error(`LateCommitLookbackMs must be a non-negative number (got ${String(lookbackMs)}).`);
    return lookbackMs;
}

/** A UUID-shaped digest of `identity` (the first 128 bits of its SHA-256). */
function hashToUUID(identity: string): string {
    const hex = createHash('sha256').update(identity).digest('hex').slice(0, BATCH_ID_HEX_LENGTH);
    // Version-4/variant-1 bits set so the value passes every UUID validator (UUID field offsets).
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Validates a persisted watermark (either shape) into a cursor; `null` for none. Throws on a malformed
 * watermark rather than silently re-reading the whole list.
 */
function ParseWatermark(watermark: ListDeltaWatermark | null | undefined): DeltaCursor | null {
    if (!watermark) return null;
    const malformed = () =>
        new Error('ListDeltaWatermark is malformed — expected an ISO UpdatedAt, Boundary entries of { ID: UUID, At: ISO }, and (when Phase is set) ISO slice edges and a UUID AfterID.');
    const updatedAtMs = Date.parse(watermark.UpdatedAt);
    if (
        !Number.isFinite(updatedAtMs) ||
        !Array.isArray(watermark.Boundary) ||
        !watermark.Boundary.every((entry) => IsValidUUID(entry?.ID) && Number.isFinite(Date.parse(entry?.At)))
    ) {
        throw malformed();
    }
    const exclude = watermark.Boundary.map((entry) => ({ ID: NormalizeUUID(entry.ID), At: new Date(Date.parse(entry.At)).toISOString() }));
    if (watermark.Phase === undefined) {
        // Original shape: the tolerance window around UpdatedAt, minus the processed rows inside it.
        return { Phase: 'Slice', UpdatedAtMs: updatedAtMs, StartMs: updatedAtMs - UPDATED_AT_TOLERANCE_MS, EndMs: updatedAtMs + UPDATED_AT_TOLERANCE_MS, Exclude: exclude, AfterID: null };
    }
    const endMs = Date.parse(watermark.SliceEnd ?? '');
    if (!Number.isFinite(endMs)) throw malformed();
    if (watermark.Phase === 'Forward') return { Phase: 'Forward', UpdatedAtMs: updatedAtMs, FromMs: endMs };
    if (watermark.Phase !== 'Slice') throw malformed();
    const startMs = Date.parse(watermark.SliceStart ?? '');
    const afterID = watermark.AfterID ?? null;
    if (!Number.isFinite(startMs) || startMs >= endMs || (afterID !== null && !IsValidUUID(afterID))) throw malformed();
    return { Phase: 'Slice', UpdatedAtMs: updatedAtMs, StartMs: startMs, EndMs: endMs, Exclude: exclude, AfterID: afterID === null ? null : NormalizeUUID(afterID) };
}

/** The predicate (` AND …`, or `''` for the whole list) selecting the rows the cursor has not processed. */
function buildCursorFilter(cursor: DeltaCursor | null): string {
    if (!cursor) return '';
    if (cursor.Phase === 'Forward') return cursor.FromMs === null ? '' : ` AND __mj_UpdatedAt >= '${iso(cursor.FromMs)}'`;
    let filter = ` AND __mj_UpdatedAt >= '${iso(cursor.StartMs)}' AND __mj_UpdatedAt < '${iso(cursor.EndMs)}'`;
    // One clause per processed millisecond: a row stays excluded only while it is still the version
    // processed — a re-update at or after At + 1 ms (a Pending membership approved) is a fresh delta.
    const byAt = new Map<string, string[]>();
    for (const entry of cursor.Exclude) {
        const ids = byAt.get(entry.At) ?? [];
        ids.push(entry.ID);
        byAt.set(entry.At, ids);
    }
    for (const [at, ids] of byAt) {
        const reupdatedFrom = iso(Date.parse(at) + UPDATED_AT_TOLERANCE_MS);
        filter += ` AND (ID NOT IN (${ids.map((id) => `'${id}'`).join(',')}) OR __mj_UpdatedAt >= '${reupdatedFrom}')`;
    }
    if (cursor.AfterID) filter += ` AND ID > '${cursor.AfterID}'`;
    return filter;
}

/**
 * The predicate (` AND …`, or `''` for the whole list) selecting the rows not yet processed past
 * `watermark`, excluding the pass's read horizon. Throws on a malformed watermark. Exported for tests.
 */
export function BuildWatermarkFilter(watermark: ListDeltaWatermark | null | undefined): string {
    return buildCursorFilter(ParseWatermark(watermark));
}

/**
 * The watermark after processing `page`, which was read from `previous` (see the module doc):
 * - Forward, short page → Forward from the end of the newest row's slice.
 * - Forward, full page → Slice `[max(t − 1 ms, previous end), min(t + 1 ms, read limit))` around the
 *   newest row `t`, excluding the page's rows inside it (at most one page).
 * - Slice, full page → same slice, `AfterID` = the page's last ID (database order).
 * - Slice, short page → Forward from the slice end.
 * An empty Forward page leaves the watermark unchanged. Exported for tests.
 */
export function AdvanceWatermark(
    previous: ListDeltaWatermark | null,
    page: ReadonlyArray<ListDetailDeltaRow>,
    options: AdvanceWatermarkOptions = {},
): ListDeltaWatermark | null {
    const cursor = ParseWatermark(previous);
    // A pure helper, so it clamps instead of throwing: never below one row, never fractional.
    const pageSize = options.PageSize && options.PageSize > 0 ? Math.max(1, Math.floor(options.PageSize)) : DEFAULT_LIST_DELTA_PAGE_SIZE;
    const readLimitMs = options.ReadLimitMs ?? Number.POSITIVE_INFINITY;
    const full = page.length >= pageSize;

    if (cursor?.Phase === 'Slice') {
        const updatedAtMs = Math.max(cursor.UpdatedAtMs, ...page.map(updatedMs));
        if (!full) return forwardWatermark(updatedAtMs, cursor.EndMs);
        return {
            Phase: 'Slice',
            UpdatedAt: iso(updatedAtMs),
            Boundary: cursor.Exclude.map((entry) => ({ ...entry })),
            SliceStart: iso(cursor.StartMs),
            SliceEnd: iso(cursor.EndMs),
            AfterID: NormalizeUUID(page[page.length - 1].ID),
        };
    }

    if (page.length === 0) return previous;
    const newestMs = updatedMs(page[page.length - 1]);
    // Every row the driver reports at `newestMs` truly lies in [newestMs − 1 ms, newestMs + 1 ms).
    const endMs = Math.min(newestMs + UPDATED_AT_TOLERANCE_MS, readLimitMs);
    if (!full) return forwardWatermark(newestMs, endMs);
    const startMs = Math.max(newestMs - UPDATED_AT_TOLERANCE_MS, cursor?.FromMs ?? Number.NEGATIVE_INFINITY);
    const exclude = new UUIDMap<string>();
    for (const row of page) {
        const ms = updatedMs(row);
        // A row whose true timestamp may be >= startMs reads as >= startMs (startMs is a whole ms).
        if (ms >= startMs) exclude.Set(NormalizeUUID(row.ID), iso(ms));
    }
    return {
        Phase: 'Slice',
        UpdatedAt: iso(newestMs),
        Boundary: Array.from(exclude).map(([ID, At]) => ({ ID, At })),
        SliceStart: iso(startMs),
        SliceEnd: iso(endMs),
        AfterID: null,
    };
}

function forwardWatermark(updatedAtMs: number, fromMs: number): ListDeltaWatermark {
    return { Phase: 'Forward', UpdatedAt: iso(updatedAtMs), Boundary: [], SliceEnd: iso(fromMs) };
}

function iso(ms: number): string {
    return new Date(ms).toISOString();
}

function updatedMs(row: Pick<ListDetailDeltaRow, '__mj_UpdatedAt'>): number {
    const value = row.__mj_UpdatedAt;
    return value instanceof Date ? value.getTime() : Date.parse(String(value));
}
