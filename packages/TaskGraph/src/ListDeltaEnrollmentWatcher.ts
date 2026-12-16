/**
 * @fileoverview Auto-enrolls new members of an `MJ: Lists` list into a Flow agent journey.
 *
 * **Delta, not full sync.** The watcher reads only `MJ: List Details` rows added since its
 * watermark and hands them to {@link WorkflowEnrollmentService.EnrollAudience} with
 * `EnrollmentSource = 'List'` and `SourceListID`. The watermark it returns is the caller's to
 * persist (a scheduled job's state, a `Configuration` bag), so the watcher itself holds no durable
 * state and any host can run the next pass.
 *
 * **The watermark is precision-safe.** `__mj_CreatedAt` is `DATETIMEOFFSET(7)` (100 ns) while a
 * JavaScript `Date` carries milliseconds, so a plain `CreatedAt > last` keyset would either skip
 * rows inside the last millisecond or re-read them forever. The watermark is instead a window —
 * `CreatedAt >= newest − 1 ms` — plus the IDs already processed inside that window
 * (`BoundaryIDs`), which the next read excludes. Every read therefore returns only unprocessed
 * rows, so a pass always terminates and never skips a member.
 *
 * **No duplicate enrollments.** Three layers, each sufficient on its own for its failure mode:
 * the watermark never re-reads a row; a list repeating a record (the same record added twice) is
 * collapsed in the request; and a re-run from an older watermark (a crashed pass that never saved
 * its new watermark) is absorbed by the enrollment worker's re-enrollment policy and the table's
 * unique constraint.
 *
 * Only rows whose `Status` is `'Active'` enroll — a `'Pending'` or `'Rejected'` membership is not a
 * member yet.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJListDetailEntity, MJListEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet } from '@memberjunction/global';
import { RequireUUID } from './workflow-enrollment-store';
import type { EnrollAudienceResult, WorkflowEnrollmentConfiguration } from './workflow-enrollment-types';
import { WorkflowEnrollmentService } from './WorkflowEnrollmentService';

/**
 * Rows read per keyset page when the caller supplies no `PageSize`. Matches the default enrollment
 * chunk so one page becomes one `workflow.enroll` message.
 */
export const DEFAULT_LIST_DELTA_PAGE_SIZE = 500;

/**
 * Tolerance between a row's stored `__mj_CreatedAt` and the millisecond `Date` a driver hands back
 * (drivers truncate or round the sub-millisecond digits). One millisecond covers either.
 */
const CREATED_AT_TOLERANCE_MS = 1;

/** Where the previous pass stopped. `null` / absent means "from the beginning of the list". */
export interface ListDeltaWatermark {
    /** ISO timestamp (millisecond precision) of the newest processed row's `__mj_CreatedAt`. */
    CreatedAt: string;
    /** IDs of processed rows whose `__mj_CreatedAt` lies inside the tolerance window of `CreatedAt`. */
    BoundaryIDs: string[];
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
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

/** Result of one watcher pass. */
export interface ListDeltaWatchResult {
    Success: boolean;
    /** Membership rows read past the watermark (all statuses). */
    DeltaCount: number;
    /** Distinct Active members handed to `EnrollAudience`. */
    QueuedCount: number;
    /** One entry per page enrolled. */
    Batches: Array<Pick<EnrollAudienceResult, 'BatchID' | 'QueuedCount' | 'ChunkCount'>>;
    /** Watermark to persist for the next pass (unchanged when nothing new was read). */
    Watermark: ListDeltaWatermark | null;
    ErrorMessage?: string;
}

/** The membership fields the watcher reads. */
export type ListDetailDeltaRow = Pick<MJListDetailEntity, 'ID' | 'RecordID' | 'Status' | '__mj_CreatedAt'>;

/** Detects list-membership deltas and auto-enrolls them. */
export class ListDeltaEnrollmentWatcher {
    /** Runs one pass: read every page past the watermark, enroll each page, advance the watermark. */
    public async RunOnce(request: ListDeltaWatchRequest): Promise<ListDeltaWatchResult> {
        const result: ListDeltaWatchResult = { Success: true, DeltaCount: 0, QueuedCount: 0, Batches: [], Watermark: request.Watermark ?? null };
        try {
            RequireUUID(request.ListID, 'ListID');
            RequireUUID(request.AgentID, 'AgentID');
            const subjectEntityID = await this.resolveListEntityID(request);
            let page = await this.readPage(request, result.Watermark);
            while (page.length > 0) {
                const enrolled = await this.enrollPage(request, subjectEntityID, page);
                if (!enrolled.Success) return { ...result, Success: false, ErrorMessage: enrolled.ErrorMessage };
                result.DeltaCount += page.length;
                result.QueuedCount += enrolled.QueuedCount;
                result.Batches.push({ BatchID: enrolled.BatchID, QueuedCount: enrolled.QueuedCount, ChunkCount: enrolled.ChunkCount });
                result.Watermark = AdvanceWatermark(result.Watermark, page);
                if (page.length < this.pageSize(request)) break;
                page = await this.readPage(request, result.Watermark);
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

    private async readPage(request: ListDeltaWatchRequest, watermark: ListDeltaWatermark | null): Promise<ListDetailDeltaRow[]> {
        const result = await RunView.FromMetadataProvider(request.Provider).RunView<ListDetailDeltaRow>(
            {
                EntityName: 'MJ: List Details',
                ExtraFilter: `ListID='${request.ListID}'${BuildWatermarkFilter(watermark)}`,
                OrderBy: '__mj_CreatedAt ASC, ID ASC',
                Fields: ['ID', 'RecordID', 'Status', '__mj_CreatedAt'],
                MaxRows: this.pageSize(request),
                ResultType: 'simple',
                BypassCache: true,
            },
            request.ContextUser,
        );
        if (!result.Success) throw new Error(`Reading list ${request.ListID} membership failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    private async enrollPage(request: ListDeltaWatchRequest, subjectEntityID: string, page: ListDetailDeltaRow[]): Promise<EnrollAudienceResult> {
        const active = page.filter((row) => row.Status === 'Active');
        return WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: request.AgentID,
            SubjectEntityID: subjectEntityID,
            Subjects: active.map((row) => ({ RecordID: row.RecordID })),
            EnrollmentSource: 'List',
            SourceListID: request.ListID,
            Configuration: request.Configuration ?? null,
            ReenrollmentKey: request.ReenrollmentKey,
            ChunkSize: this.pageSize(request),
            ContextUser: request.ContextUser,
            Provider: request.Provider,
        });
    }
}

/** The predicate selecting rows not yet processed past `watermark`. Exported for tests. */
export function BuildWatermarkFilter(watermark: ListDeltaWatermark | null | undefined): string {
    if (!watermark) return '';
    const at = Date.parse(watermark.CreatedAt);
    if (!Number.isFinite(at) || !Array.isArray(watermark.BoundaryIDs) || !watermark.BoundaryIDs.every((id) => IsValidUUID(id))) {
        throw new Error('ListDeltaWatermark is malformed — expected an ISO CreatedAt and UUID BoundaryIDs.');
    }
    const windowStart = new Date(at - CREATED_AT_TOLERANCE_MS).toISOString();
    const exclusion = watermark.BoundaryIDs.length > 0 ? ` AND ID NOT IN (${watermark.BoundaryIDs.map((id) => `'${id}'`).join(',')})` : '';
    return ` AND __mj_CreatedAt >= '${windowStart}'${exclusion}`;
}

/**
 * The watermark after processing `page` (rows in ascending `__mj_CreatedAt` order). Boundary IDs are
 * every processed row inside the new tolerance window — from this page, and from the previous
 * watermark when its window still overlaps. Exported for tests.
 */
export function AdvanceWatermark(previous: ListDeltaWatermark | null, page: ReadonlyArray<ListDetailDeltaRow>): ListDeltaWatermark | null {
    if (page.length === 0) return previous;
    const newestMs = createdMs(page[page.length - 1]);
    const windowStartMs = newestMs - CREATED_AT_TOLERANCE_MS;
    const boundary = new UUIDSet();
    if (previous && Date.parse(previous.CreatedAt) >= windowStartMs) {
        for (const id of previous.BoundaryIDs) boundary.Add(id);
    }
    for (const row of page) {
        if (createdMs(row) >= windowStartMs) boundary.Add(row.ID);
    }
    return { CreatedAt: new Date(newestMs).toISOString(), BoundaryIDs: Array.from(boundary) };
}

function createdMs(row: ListDetailDeltaRow): number {
    const value = row.__mj_CreatedAt;
    return value instanceof Date ? value.getTime() : Date.parse(String(value));
}
