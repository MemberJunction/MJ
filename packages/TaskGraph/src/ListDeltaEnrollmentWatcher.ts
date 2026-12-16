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
 * **Settle semantics (late commits).** A row's `__mj_UpdatedAt` is assigned when its statement runs,
 * but the row becomes visible only when its transaction commits. Every read is limited to rows
 * stamped at or before the millisecond `now − SettleLagMs` (default
 * {@link DEFAULT_LIST_DELTA_SETTLE_LAG_MS}), and a slice is never drained before that horizon has
 * passed its end. A transaction that commits MORE than `SettleLagMs` after its row's `__mj_UpdatedAt`
 * was assigned can land behind the watermark and is NOT seen by delta passes. Operators must set the
 * lag above their longest membership-write transaction (plus app/database clock skew). A periodic
 * pass from `Watermark: null` is a safe backstop: it re-reads the whole list, and every member is
 * idempotent through its `EnrollmentEventID` under every re-enrollment policy.
 *
 * **No duplicate enrollments, and no lost ones.**
 * - Every subject carries `EnrollmentEventID` = its `MJ: List Details` row ID, a stable identity of the
 *   membership event: replaying a page (an old watermark, a crashed pass that never saved its new
 *   watermark) maps every member onto the SAME run key, so even `Multiple` absorbs it as a duplicate.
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
 * Tolerance between a row's stored `__mj_UpdatedAt` and the millisecond `Date` a driver hands back
 * (drivers truncate or round the sub-millisecond digits). One millisecond covers either.
 */
const UPDATED_AT_TOLERANCE_MS = 1;

/** Digits of a SHA-256 hex digest consumed by {@link PageBatchID} (128 bits — one UUID). */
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
    /** Rows per keyset page. Defaults to {@link DEFAULT_LIST_DELTA_PAGE_SIZE}. */
    PageSize?: number;
    /** Read horizon lag behind now, in ms. Defaults to {@link DEFAULT_LIST_DELTA_SETTLE_LAG_MS}. */
    SettleLagMs?: number;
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
        const result: ListDeltaWatchResult = { Success: true, DeltaCount: 0, QueuedCount: 0, Batches: [], Watermark: request.Watermark ?? null };
        try {
            RequireUUID(request.ListID, 'ListID');
            RequireUUID(request.AgentID, 'AgentID');
            const startCursor = ParseWatermark(result.Watermark);
            const subjectEntityID = await this.resolveListEntityID(request);
            const pageSize = this.pageSize(request);
            // Exclusive limit: every row stamped in or before the horizon millisecond is settled.
            const readLimitMs = Date.now() - Math.max(0, request.SettleLagMs ?? DEFAULT_LIST_DELTA_SETTLE_LAG_MS) + UPDATED_AT_TOLERANCE_MS;
            // A slice whose end the horizon has not passed yet may still gain rows below `AfterID`; wait.
            if (startCursor?.Phase === 'Slice' && startCursor.EndMs > readLimitMs) return result;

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
                result.Watermark = AdvanceWatermark(result.Watermark, page, { PageSize: pageSize, ReadLimitMs: readLimitMs });
                // A short Forward page read everything settled; a short Slice page only ends the slice.
                if ((cursor === null || cursor.Phase === 'Forward') && page.length < pageSize) break;
            }
            return result;
        } catch (e) {
            return { ...result, Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    private pageSize(request: ListDeltaWatchRequest): number {
        return request.PageSize && request.PageSize > 0 ? Math.floor(request.PageSize) : DEFAULT_LIST_DELTA_PAGE_SIZE;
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
            Subjects: active.map((row) => ({ RecordID: row.RecordID, EnrollmentEventID: row.ID })),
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
    const pageSize = options.PageSize && options.PageSize > 0 ? Math.floor(options.PageSize) : DEFAULT_LIST_DELTA_PAGE_SIZE;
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

function updatedMs(row: ListDetailDeltaRow): number {
    const value = row.__mj_UpdatedAt;
    return value instanceof Date ? value.getTime() : Date.parse(String(value));
}
