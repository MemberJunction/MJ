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
 * **The cursor is bounded and commit-safe.**
 * - Precision: `__mj_UpdatedAt` is `DATETIMEOFFSET(7)` (100 ns) while a JavaScript `Date` carries
 *   milliseconds, so the watermark is a window — `UpdatedAt >= newest − 1 ms` — plus the
 *   `(ID, At)` of rows already processed INSIDE that window, which the next read excludes. Entries
 *   older than the window are dropped on every advance, so the boundary set never grows beyond the
 *   rows of one millisecond.
 * - Late commits: a row's timestamp is assigned when its statement runs, but it becomes visible only
 *   when its transaction commits. The watcher never reads past `now − SettleLagMs` (default
 *   {@link DEFAULT_LIST_DELTA_SETTLE_LAG_MS}), so a transaction shorter than the lag can never commit
 *   a row BEHIND an already-advanced watermark.
 *
 * **No duplicate enrollments, and no lost ones.**
 * - Every subject carries `EnrollmentEventID` = its `MJ: List Details` row ID, a stable identity of the
 *   membership event: replaying a page (an old watermark, a crashed pass that never saved its new
 *   watermark) maps every member onto the SAME run key, so even `Multiple` absorbs it as a duplicate.
 * - The page's `BatchID` is derived from the page's content, so a byte-identical replay is also
 *   de-duplicated at the queue.
 * - The watermark advances past a page only when EVERY chunk of it was accepted by the queue; a
 *   rejected publish stops the pass with the watermark before that page, so the next pass retries it.
 *
 * @module @memberjunction/task-graph
 */
import { createHash } from 'node:crypto';
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJListDetailEntity, MJListEntity } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, UUIDMap } from '@memberjunction/global';
import { RequireUUID } from './workflow-enrollment-store';
import type { EnrollAudienceResult, WorkflowEnrollmentConfiguration } from './workflow-enrollment-types';
import { WorkflowEnrollmentService } from './WorkflowEnrollmentService';

/**
 * Rows read per keyset page when the caller supplies no `PageSize`. Matches the default enrollment
 * chunk so one page normally becomes one `workflow.enroll` message.
 */
export const DEFAULT_LIST_DELTA_PAGE_SIZE = 500;

/**
 * How far behind "now" the watcher stops reading. Longer than any ordinary list-membership save
 * transaction (and than realistic app/database clock skew), so a row committed late still lands
 * ahead of the watermark. Pass `SettleLagMs: 0` only where nothing else writes concurrently (tests).
 */
export const DEFAULT_LIST_DELTA_SETTLE_LAG_MS = 5_000;

/**
 * Tolerance between a row's stored `__mj_UpdatedAt` and the millisecond `Date` a driver hands back
 * (drivers truncate or round the sub-millisecond digits). One millisecond covers either.
 */
const UPDATED_AT_TOLERANCE_MS = 1;

/** One processed row inside the watermark's tolerance window. */
export interface ListDeltaBoundaryEntry {
    ID: string;
    /** ISO timestamp (millisecond precision) of the row's `__mj_UpdatedAt` when it was processed. */
    At: string;
}

/** Where the previous pass stopped. `null` / absent means "from the beginning of the list". */
export interface ListDeltaWatermark {
    /** ISO timestamp (millisecond precision) of the newest processed row's `__mj_UpdatedAt`. */
    UpdatedAt: string;
    /** Processed rows whose `__mj_UpdatedAt` lies inside the tolerance window of `UpdatedAt`. */
    Boundary: ListDeltaBoundaryEntry[];
}

/** One watcher pass. */
export interface ListDeltaWatchRequest {
    ListID: string;
    /** Flow agent the list's new members are enrolled into. */
    AgentID: string;
    Watermark?: ListDeltaWatermark | null;
    Configuration?: WorkflowEnrollmentConfiguration | null;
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

/** Detects list-membership deltas and auto-enrolls them. */
export class ListDeltaEnrollmentWatcher {
    /** Runs one pass: read every settled page past the watermark, enroll each page, advance the watermark. */
    public async RunOnce(request: ListDeltaWatchRequest): Promise<ListDeltaWatchResult> {
        const result: ListDeltaWatchResult = { Success: true, DeltaCount: 0, QueuedCount: 0, Batches: [], Watermark: request.Watermark ?? null };
        try {
            RequireUUID(request.ListID, 'ListID');
            RequireUUID(request.AgentID, 'AgentID');
            const subjectEntityID = await this.resolveListEntityID(request);
            const horizon = new Date(Date.now() - Math.max(0, request.SettleLagMs ?? DEFAULT_LIST_DELTA_SETTLE_LAG_MS)).toISOString();
            let page = await this.readPage(request, result.Watermark, horizon);
            while (page.length > 0) {
                const enrolled = await this.enrollPage(request, subjectEntityID, page, result.Watermark);
                result.Batches.push({ BatchID: enrolled.BatchID, QueuedCount: enrolled.QueuedCount, ChunkCount: enrolled.ChunkCount, RejectedCount: enrolled.RejectedCount });
                if (!enrolled.Success) {
                    // Nothing past the previous watermark is acknowledged: the whole page is retried
                    // next pass, and members that DID enqueue are absorbed by their stable event IDs.
                    return { ...result, Success: false, ErrorMessage: enrolled.ErrorMessage ?? 'Enrollment publish failed.' };
                }
                result.DeltaCount += page.length;
                result.QueuedCount += enrolled.QueuedCount;
                result.Watermark = AdvanceWatermark(result.Watermark, page);
                if (page.length < this.pageSize(request)) break;
                page = await this.readPage(request, result.Watermark, horizon);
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

    private async readPage(request: ListDeltaWatchRequest, watermark: ListDeltaWatermark | null, horizon: string): Promise<ListDetailDeltaRow[]> {
        const result = await RunView.FromMetadataProvider(request.Provider).RunView<ListDetailDeltaRow>(
            {
                EntityName: 'MJ: List Details',
                ExtraFilter: `ListID='${request.ListID}'${BuildWatermarkFilter(watermark)} AND __mj_UpdatedAt <= '${horizon}'`,
                OrderBy: '__mj_UpdatedAt ASC, ID ASC',
                Fields: ['ID', 'RecordID', 'Status', '__mj_UpdatedAt'],
                MaxRows: this.pageSize(request),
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
            ChunkSize: this.pageSize(request),
            BatchID: PageBatchID(request.ListID, request.AgentID, watermark, page),
            ContextUser: request.ContextUser,
            Provider: request.Provider,
        });
    }
}

/**
 * A UUID-shaped batch ID derived from the page's CONTENT (list, agent, starting watermark, and every
 * row's ID and update time), so a byte-identical replay reuses it and the queue de-duplicates the
 * re-publish, while a page whose content changed gets a fresh batch. Exported for tests.
 */
export function PageBatchID(listID: string, agentID: string, watermark: ListDeltaWatermark | null, page: ReadonlyArray<ListDetailDeltaRow>): string {
    const identity = [
        NormalizeUUID(listID),
        NormalizeUUID(agentID),
        watermark ? JSON.stringify(watermark) : '',
        ...page.map((row) => `${NormalizeUUID(row.ID)}@${updatedMs(row)}`),
    ].join('|');
    const hex = createHash('sha256').update(identity).digest('hex');
    // Version-4/variant-1 bits set so the value passes every UUID validator.
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The predicate selecting rows not yet processed past `watermark`. Exported for tests. */
export function BuildWatermarkFilter(watermark: ListDeltaWatermark | null | undefined): string {
    if (!watermark) return '';
    const at = Date.parse(watermark.UpdatedAt);
    if (
        !Number.isFinite(at) ||
        !Array.isArray(watermark.Boundary) ||
        !watermark.Boundary.every((entry) => IsValidUUID(entry?.ID) && Number.isFinite(Date.parse(entry?.At)))
    ) {
        throw new Error('ListDeltaWatermark is malformed — expected an ISO UpdatedAt and Boundary entries of { ID: UUID, At: ISO }.');
    }
    const windowStart = new Date(at - UPDATED_AT_TOLERANCE_MS).toISOString();
    // A boundary row is excluded only while it is still the version that was processed: once it is
    // updated again (a Pending membership approved), its timestamp moves past the window and it is
    // a fresh delta — excluding it by ID alone would hide the activation forever.
    const windowEnd = new Date(at + UPDATED_AT_TOLERANCE_MS).toISOString();
    const exclusion = watermark.Boundary.length > 0
        ? ` AND (ID NOT IN (${watermark.Boundary.map((entry) => `'${entry.ID}'`).join(',')}) OR __mj_UpdatedAt > '${windowEnd}')`
        : '';
    return ` AND __mj_UpdatedAt >= '${windowStart}'${exclusion}`;
}

/**
 * The watermark after processing `page` (rows in ascending `__mj_UpdatedAt` order). The boundary
 * keeps exactly the processed rows inside the NEW tolerance window — from this page and from the
 * previous boundary — and drops everything older, so it stays bounded. Exported for tests.
 */
export function AdvanceWatermark(previous: ListDeltaWatermark | null, page: ReadonlyArray<ListDetailDeltaRow>): ListDeltaWatermark | null {
    if (page.length === 0) return previous;
    const newestMs = updatedMs(page[page.length - 1]);
    const windowStartMs = newestMs - UPDATED_AT_TOLERANCE_MS;
    const boundary = new UUIDMap<string>();
    for (const entry of previous?.Boundary ?? []) {
        if (Date.parse(entry.At) >= windowStartMs) boundary.Set(entry.ID, entry.At);
    }
    for (const row of page) {
        const ms = updatedMs(row);
        if (ms >= windowStartMs) boundary.Set(row.ID, new Date(ms).toISOString());
    }
    return {
        UpdatedAt: new Date(newestMs).toISOString(),
        Boundary: Array.from(boundary).map(([ID, At]) => ({ ID, At })),
    };
}

function updatedMs(row: ListDetailDeltaRow): number {
    const value = row.__mj_UpdatedAt;
    return value instanceof Date ? value.getTime() : Date.parse(String(value));
}
