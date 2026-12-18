/**
 * ListDeltaEnrollmentWatcher — the bounded keyset cursor over `MJ: List Details`.
 *
 * Regression suite for the review findings:
 * - N1: two campaigns (re-enrollment keys) over the same list/agent/page never share a BatchID, so
 *   the queue never swallows the second one as a `Duplicate`.
 * - M1: a membership processed at T and re-updated at T + 1 ms is a fresh delta.
 * - M2: any number of rows sharing one timestamp is drained page by page with a carried exclusion
 *   list bounded by ONE page; every row is enrolled exactly once.
 *
 * The database double here parses each filter ONCE per read (the shared enrollment world re-parses per
 * row, which is too slow for 10,000-row passes) and models what matters for the cursor:
 * - `__mj_UpdatedAt` in microseconds (finer than a JS Date, like DATETIMEOFFSET(7)), handed back
 *   through a driver that either ROUNDS or TRUNCATES to milliseconds;
 * - per-dialect UUID casing AND ordering: PostgreSQL orders `uuid` lexicographically, while SQL
 *   Server's `uniqueidentifier` order compares the LAST group first — so a watcher that compared IDs in
 *   JavaScript, instead of leaving `ORDER BY ID` / `ID > 'x'` to the database, would skip or repeat rows.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    AdvanceWatermark,
    BuildWatermarkFilter,
    DEFAULT_LIST_DELTA_PAGE_SIZE,
    ListDeltaEnrollmentWatcher,
    MembershipDeliveryID,
    PageBatchID,
    ResolveListDeltaPageSize,
    type ListDeltaWatermark,
    type ListDeltaWatchResult,
} from '../ListDeltaEnrollmentWatcher';
import { TaskGraphQueueRegistry, type TaskGraphWorkQueuePublishRequest, type TaskGraphWorkQueuePublishResult, type TaskGraphWorkQueuePublisher } from '../queue-dispatch';
import { WORKFLOW_ENROLL_TOPIC, type WorkflowEnrollChunkPayload } from '../workflow-enrollment-types';
import { WorkflowEnrollmentService } from '../WorkflowEnrollmentService';
import { AGENT_ID, CONTACT_ENTITY_ID, EnrollmentWorld, LIST_ID, TEST_USER } from './workflow-enrollment-world';

const MICROS_PER_MS = 1_000;
/** Comfortably in the past, so the settle horizon (now − lag) never hides seeded rows. */
const BASE_MS = Date.UTC(2026, 0, 15, 12, 0, 0);
const BASE_MICROS = BASE_MS * MICROS_PER_MS;
/** Review repro for M2: twenty full pages of five hundred rows sharing ONE timestamp. */
const EQUAL_TIMESTAMP_PAGES = 20;
/** Length of `'<uuid>',` in an `IN (…)` list. */
const QUOTED_UUID_LENGTH = 39;
/** Fixed clauses around an exclusion list (list, slice edges, re-update guard, AfterID, horizon). */
const FILTER_CONSTANT_OVERHEAD = 400;

type Dialect = 'sqlserver' | 'postgresql';
type DriverPrecision = 'round' | 'truncate';

interface DetailRow {
    ID: string;
    ListID: string;
    RecordID: string;
    Status: string;
    Micros: number;
}

/** A compiled filter predicate. */
type Predicate = (row: DetailRow) => boolean;

/** `uniqueidentifier` (SQL Server) compares the last group first; `uuid` (PostgreSQL) compares bytes left to right. */
function uuidOrderKey(id: string, dialect: Dialect): string {
    const groups = NormalizeUUID(id).split('-');
    return dialect === 'sqlserver' ? groups.slice().reverse().join('') : groups.join('');
}

function ordinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Tokenizes and compiles the watcher's filter grammar ONCE, into a row predicate. */
function compileFilter(filter: string, dialect: Dialect): Predicate {
    const tokens = Array.from(filter.matchAll(/\s*('(?:[^']|'')*'|>=|<=|<|>|=|\(|\)|,|[A-Za-z_][A-Za-z0-9_]*)/g)).map((m) => m[1]);
    let at = 0;
    const peek = () => tokens[at];
    const take = (expected?: string) => {
        const token = tokens[at++];
        if (expected !== undefined && token?.toUpperCase() !== expected) throw new Error(`Expected ${expected} at token ${at - 1}, got ${token} in: ${filter}`);
        return token;
    };
    const literal = () => {
        const token = take();
        if (!token?.startsWith("'")) throw new Error(`Expected a literal, got ${token}`);
        return token.slice(1, -1).replace(/''/g, "'");
    };
    const comparison = (column: string, op: string, value: string): Predicate => {
        if (column === '__mj_UpdatedAt') {
            const bound = Date.parse(value) * MICROS_PER_MS;
            const cmp = (row: DetailRow) => row.Micros - bound;
            if (op === '>=') return (r) => cmp(r) >= 0;
            if (op === '<=') return (r) => cmp(r) <= 0;
            if (op === '>') return (r) => cmp(r) > 0;
            if (op === '<') return (r) => cmp(r) < 0;
        }
        if (column === 'ID' || column === 'ListID') {
            const key = uuidOrderKey(value, dialect);
            const of = (r: DetailRow) => uuidOrderKey(column === 'ID' ? r.ID : r.ListID, dialect);
            if (op === '=') return (r) => of(r) === key;
            if (op === '>') return (r) => of(r) > key;
            if (op === '<') return (r) => of(r) < key;
        }
        throw new Error(`Fake database cannot evaluate ${column} ${op} '${value}'`);
    };
    const primary = (): Predicate => {
        if (peek() === '(') {
            take('(');
            const inner = orExpr();
            take(')');
            return inner;
        }
        const column = take();
        if (peek()?.toUpperCase() === 'NOT' || peek()?.toUpperCase() === 'IN') {
            const negated = peek()?.toUpperCase() === 'NOT';
            if (negated) take('NOT');
            take('IN');
            take('(');
            const set = new Set<string>([NormalizeUUID(literal())]);
            while (peek() === ',') {
                take(',');
                set.add(NormalizeUUID(literal()));
            }
            take(')');
            if (column !== 'ID') throw new Error(`Fake database only supports IN on ID, got ${column}`);
            return (r) => set.has(NormalizeUUID(r.ID)) !== negated;
        }
        const op = take();
        return comparison(column, op, literal());
    };
    const andExpr = (): Predicate => {
        const parts = [primary()];
        while (peek()?.toUpperCase() === 'AND') {
            take('AND');
            parts.push(primary());
        }
        return (r) => parts.every((p) => p(r));
    };
    function orExpr(): Predicate {
        const parts = [andExpr()];
        while (peek()?.toUpperCase() === 'OR') {
            take('OR');
            parts.push(andExpr());
        }
        return (r) => parts.some((p) => p(r));
    }
    const predicate = tokens.length === 0 ? () => true : orExpr();
    if (at !== tokens.length) throw new Error(`Unparsed tail in: ${filter}`);
    return predicate;
}

/** A fake `MJ: Lists` / `MJ: List Details` database answering the watcher's reads. */
class FakeListDatabase {
    public Rows: DetailRow[] = [];
    public DetailFilters: string[] = [];

    public constructor(
        public readonly Dialect: Dialect,
        public readonly Driver: DriverPrecision,
    ) {}

    public NewID(): string {
        return this.Dialect === 'sqlserver' ? randomUUID().toUpperCase() : randomUUID();
    }

    public Add(micros: number, status = 'Active', recordID = randomUUID()): DetailRow {
        const row: DetailRow = { ID: this.NewID(), ListID: this.Dialect === 'sqlserver' ? LIST_ID : LIST_ID.toLowerCase(), RecordID: recordID, Status: status, Micros: micros };
        this.Rows.push(row);
        return row;
    }

    public Install(): void {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => this.answer<T>(params));
    }

    private answer<T>(params: RunViewParams): RunViewResult<T> {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        let rows: unknown[] = [];
        if (params.EntityName === 'MJ: Lists') {
            rows = UUIDsEqual(filter.match(/^ID='([^']+)'$/)?.[1], LIST_ID) ? [{ ID: LIST_ID, EntityID: CONTACT_ENTITY_ID }] : [];
        } else if (params.EntityName === 'MJ: List Details') {
            this.DetailFilters.push(filter);
            const predicate = compileFilter(filter, this.Dialect);
            const byID = typeof params.OrderBy === 'string' && params.OrderBy.startsWith('ID');
            const key = (r: DetailRow) => uuidOrderKey(r.ID, this.Dialect);
            rows = this.Rows.filter(predicate)
                .sort((a, b) => (byID ? 0 : a.Micros - b.Micros) || ordinal(key(a), key(b)))
                .slice(0, params.MaxRows && params.MaxRows > 0 ? params.MaxRows : undefined)
                .map((r) => ({ ID: r.ID, RecordID: r.RecordID, Status: r.Status, __mj_UpdatedAt: new Date(this.driverMs(r.Micros)) }));
        }
        return { Success: true, Results: rows as T[], RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    }

    private driverMs(micros: number): number {
        return this.Driver === 'round' ? Math.round(micros / MICROS_PER_MS) : Math.floor(micros / MICROS_PER_MS);
    }
}

/** Captures `workflow.enroll` chunks and de-duplicates by `DeduplicationKey`, like the WorkQueue engine. */
class DedupingPublisher implements TaskGraphWorkQueuePublisher {
    public Accepted: WorkflowEnrollChunkPayload[] = [];
    public Outcomes: Array<{ DeduplicationKey: string; Status: string }> = [];
    /** 1-based publish ordinals to reject once (a transient queue outage). */
    public RejectOnce = new Set<number>();
    private seen = new Set<string>();
    private count = 0;

    public async Publish<TPayload>(requests: TaskGraphWorkQueuePublishRequest<TPayload>[]): Promise<TaskGraphWorkQueuePublishResult[]> {
        return requests.map((r) => {
            this.count++;
            const dedupKey = r.DeduplicationKey ?? '';
            if (this.RejectOnce.delete(this.count)) {
                this.Outcomes.push({ DeduplicationKey: dedupKey, Status: 'Rejected' });
                return { WorkItemId: '', Status: 'Rejected', ErrorCode: 'TransportUnavailable', ErrorMessage: 'transient outage', Retryable: false };
            }
            const status = this.seen.has(dedupKey) ? 'Duplicate' : 'Accepted';
            this.Outcomes.push({ DeduplicationKey: dedupKey, Status: status });
            const payload: unknown = r.Payload;
            if (status === 'Accepted') {
                this.seen.add(dedupKey);
                if (r.Topic === WORKFLOW_ENROLL_TOPIC && isChunk(payload)) this.Accepted.push(payload);
            }
            return { WorkItemId: r.IdempotencyKey, Status: status };
        });
    }

    /** Accepted enrollment count per membership event (List Detail row ID). */
    public EventCounts(): Map<string, number> {
        const counts = new Map<string, number>();
        for (const subject of this.Accepted.flatMap((p) => p.Subjects)) {
            const id = NormalizeUUID(subject.EnrollmentEventID ?? '');
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return counts;
    }
}

const isChunk = (value: unknown): value is WorkflowEnrollChunkPayload =>
    !!value && typeof value === 'object' && 'Kind' in value && value.Kind === 'Workflow.EnrollChunk';

const provider = new EnrollmentWorld().Provider;
let publisher: DedupingPublisher;

beforeEach(() => {
    vi.restoreAllMocks();
    WorkflowEnrollmentService.Instance.ResetState();
    publisher = new DedupingPublisher();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
});

afterEach(() => {
    WorkflowEnrollmentService.Instance.ResetState();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
    vi.restoreAllMocks();
});

function run(
    watermark: ListDeltaWatermark | null,
    over: { PageSize?: number; SettleLagMs?: number; ReenrollmentKey?: string; LateCommitLookbackMs?: number } = {},
): Promise<ListDeltaWatchResult> {
    return new ListDeltaEnrollmentWatcher().RunOnce({
        ListID: LIST_ID,
        AgentID: AGENT_ID,
        Watermark: watermark,
        PageSize: 'PageSize' in over ? over.PageSize : DEFAULT_LIST_DELTA_PAGE_SIZE,
        SettleLagMs: over.SettleLagMs ?? 0,
        // The cursor tests isolate the delta keyset; the late-commit sweep has its own block below.
        LateCommitLookbackMs: over.LateCommitLookbackMs ?? 0,
        ReenrollmentKey: over.ReenrollmentKey,
        Provider: provider,
        ContextUser: TEST_USER,
    });
}

/** Every Active seeded row enrolled exactly once, nothing else. */
function expectExactlyOnce(db: FakeListDatabase): void {
    const counts = publisher.EventCounts();
    const active = db.Rows.filter((r) => r.Status === 'Active');
    expect(counts.size).toBe(active.length);
    for (const row of active) expect(counts.get(NormalizeUUID(row.ID))).toBe(1);
}

const MATRIX: Array<[Dialect, DriverPrecision]> = [
    ['sqlserver', 'round'],
    ['sqlserver', 'truncate'],
    ['postgresql', 'round'],
    ['postgresql', 'truncate'],
];

describe('ListDeltaEnrollmentWatcher — N1 — distinct campaigns over the same list never collide', () => {
    it('spring vs summer: distinct BatchIDs and DeduplicationKeys, and BOTH publishes are Accepted', async () => {
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        db.Add(BASE_MICROS);
        db.Add(BASE_MICROS + MICROS_PER_MS);

        const spring = await run(null, { ReenrollmentKey: 'spring' });
        const summer = await run(null, { ReenrollmentKey: 'summer' });
        expect(spring).toMatchObject({ Success: true, QueuedCount: 2 });
        expect(summer).toMatchObject({ Success: true, QueuedCount: 2 });
        expect(spring.Batches[0].BatchID).not.toBe(summer.Batches[0].BatchID);
        expect(publisher.Outcomes.map((o) => o.Status)).toEqual(['Accepted', 'Accepted']);
        expect(publisher.Outcomes[0].DeduplicationKey).not.toBe(publisher.Outcomes[1].DeduplicationKey);
        expect(publisher.Accepted.map((p) => p.BaseReenrollmentKey)).toEqual(['spring', 'summer']);
    });

    it('the same campaign twice reuses its BatchID (the queue absorbs the replay)', async () => {
        const db = new FakeListDatabase('postgresql', 'truncate');
        db.Install();
        db.Add(BASE_MICROS);
        const first = await run(null, { ReenrollmentKey: 'spring' });
        const replay = await run(null, { ReenrollmentKey: ' spring ' });
        expect(replay.Batches[0].BatchID).toBe(first.Batches[0].BatchID);
        expect(publisher.Outcomes.map((o) => o.Status)).toEqual(['Accepted', 'Duplicate']);
    });

    it('PageBatchID normalizes the key exactly as EnrollAudience does (blank → default)', () => {
        const rows = [{ ID: 'A1000000-0000-4000-8000-000000000001', RecordID: 'x', Status: 'Active' as const, __mj_UpdatedAt: new Date(BASE_MS) }];
        const byDefault = PageBatchID(LIST_ID, AGENT_ID, undefined, null, rows);
        expect(PageBatchID(LIST_ID, AGENT_ID, '   ', null, rows)).toBe(byDefault);
        expect(PageBatchID(LIST_ID, AGENT_ID, 'default', null, rows)).toBe(byDefault);
        expect(PageBatchID(LIST_ID, AGENT_ID, 'spring', null, rows)).not.toBe(byDefault);
        expect(PageBatchID(LIST_ID, AGENT_ID, 'spring', null, rows)).not.toBe(PageBatchID(LIST_ID, AGENT_ID, 'summer', null, rows));
        expect(PageBatchID(LIST_ID, AGENT_ID, 'spring', null, rows)).toBe(PageBatchID(LIST_ID.toLowerCase(), AGENT_ID.toLowerCase(), 'spring', null, rows));
    });
});

describe('ListDeltaEnrollmentWatcher — M2 — equal timestamps drain through a bounded keyset', () => {
    for (const [dialect, driver] of MATRIX) {
        it(`${dialect}/${driver}: ${EQUAL_TIMESTAMP_PAGES} pages × ${DEFAULT_LIST_DELTA_PAGE_SIZE} rows sharing ONE timestamp → each enrolled exactly once, filters bounded`, async () => {
            const db = new FakeListDatabase(dialect, driver);
            db.Install();
            const rowCount = EQUAL_TIMESTAMP_PAGES * DEFAULT_LIST_DELTA_PAGE_SIZE;
            for (let i = 0; i < rowCount; i++) db.Add(BASE_MICROS);

            const result = await run(null);
            expect(result.Success).toBe(true);
            expect(result.DeltaCount).toBe(rowCount);
            expect(result.QueuedCount).toBe(rowCount);
            expectExactlyOnce(db);
            expect(publisher.Outcomes.every((o) => o.Status === 'Accepted')).toBe(true);

            const singlePageExclusion = DEFAULT_LIST_DELTA_PAGE_SIZE * QUOTED_UUID_LENGTH;
            const longest = Math.max(...db.DetailFilters.map((f) => f.length));
            expect(longest).toBeLessThan(singlePageExclusion + FILTER_CONSTANT_OVERHEAD);
            // The pass ends Forward past the slice — nothing carried.
            expect(result.Watermark).toMatchObject({ Phase: 'Forward', Boundary: [] });
        });
    }

    it('the longest filter does not grow with the number of equal-timestamp pages', async () => {
        const longestFor = async (pages: number) => {
            vi.restoreAllMocks();
            const db = new FakeListDatabase('sqlserver', 'round');
            db.Install();
            for (let i = 0; i < pages * DEFAULT_LIST_DELTA_PAGE_SIZE; i++) db.Add(BASE_MICROS);
            expect((await run(null)).DeltaCount).toBe(pages * DEFAULT_LIST_DELTA_PAGE_SIZE);
            return Math.max(...db.DetailFilters.map((f) => f.length));
        };
        const twoPages = await longestFor(2);
        const manyPages = await longestFor(EQUAL_TIMESTAMP_PAGES);
        // Only the AfterID literal and timestamp digits may differ — never another page of IDs.
        expect(Math.abs(manyPages - twoPages)).toBeLessThan(QUOTED_UUID_LENGTH * 2);
    });

    for (const [dialect, driver] of MATRIX) {
        it(`${dialect}/${driver}: a pass interrupted mid-slice resumes from its persisted keyset — no skips, no repeats`, async () => {
            const db = new FakeListDatabase(dialect, driver);
            db.Install();
            const pageSize = 50;
            const pages = 9;
            for (let i = 0; i < pageSize * pages; i++) db.Add(BASE_MICROS);
            db.Add(BASE_MICROS + 5 * MICROS_PER_MS); // after the slice
            // Reject the 4th page's publish: the first pass stops inside the slice drain.
            const rejectedPublish = 4;
            publisher.RejectOnce.add(rejectedPublish);

            const interrupted = await run(null, { PageSize: pageSize });
            expect(interrupted.Success).toBe(false);
            expect(interrupted.Watermark).toMatchObject({ Phase: 'Slice' });
            expect(interrupted.Watermark?.Boundary.length).toBeLessThanOrEqual(pageSize);
            expect(interrupted.Watermark?.AfterID).toBeTruthy();

            const resumed = await run(interrupted.Watermark, { PageSize: pageSize });
            expect(resumed.Success).toBe(true);
            expectExactlyOnce(db);
        });
    }

    for (const [dialect, driver] of MATRIX) {
        for (const pageSize of [1, 2, 3, 7]) {
            it(`${dialect}/${driver}/page ${pageSize}: sub-millisecond clusters across many slices are each enrolled exactly once`, async () => {
                const db = new FakeListDatabase(dialect, driver);
                db.Install();
                const rows = 120;
                // Co-prime stride over a 6 ms spread at 0.1 µs resolution: timestamps collide inside
                // milliseconds and straddle millisecond edges, in an order unrelated to the random IDs.
                const stride = 37_481;
                const tenthsPerMicro = 10;
                const spreadTenthsOfMicros = 6 * MICROS_PER_MS * tenthsPerMicro;
                for (let i = 0; i < rows; i++) db.Add(BASE_MICROS + ((i * stride) % spreadTenthsOfMicros) / tenthsPerMicro);
                const result = await run(null, { PageSize: pageSize });
                expect(result.Success).toBe(true);
                expect(result.DeltaCount).toBe(rows);
                expectExactlyOnce(db);
                for (const filter of db.DetailFilters) expect(filter.length).toBeLessThan(pageSize * QUOTED_UUID_LENGTH + FILTER_CONSTANT_OVERHEAD * 2);
            });
        }
    }
});

describe('ListDeltaEnrollmentWatcher — M1 — a re-update at or after its processed millisecond + 1 ms is a fresh delta', () => {
    for (const [dialect, driver] of MATRIX) {
        it(`${dialect}/${driver}: Pending processed at T (zero settle lag) → Active at T + 1 ms is enrolled`, async () => {
            const db = new FakeListDatabase(dialect, driver);
            db.Install();
            const pending = db.Add(BASE_MICROS, 'Pending');
            const first = await run(null);
            expect(first).toMatchObject({ Success: true, DeltaCount: 1, QueuedCount: 0 });

            pending.Status = 'Active';
            pending.Micros = BASE_MICROS + MICROS_PER_MS;
            const second = await run(first.Watermark);
            expect(second).toMatchObject({ Success: true, DeltaCount: 1, QueuedCount: 1 });
            expectExactlyOnce(db);

            const third = await run(second.Watermark);
            expect(third).toMatchObject({ DeltaCount: 0, QueuedCount: 0 });
        });
    }

    it('inside a slice being drained: an excluded row re-updated at At + 1 ms is read again; within the same millisecond it is not (documented limit)', async () => {
        const db = new FakeListDatabase('sqlserver', 'truncate');
        db.Install();
        const approved = db.Add(BASE_MICROS + MICROS_PER_MS, 'Active');
        const sameMs = db.Add(BASE_MICROS + MICROS_PER_MS + 400, 'Active');
        const slice: ListDeltaWatermark = {
            Phase: 'Slice',
            UpdatedAt: new Date(BASE_MS).toISOString(),
            SliceStart: new Date(BASE_MS - 1).toISOString(),
            SliceEnd: new Date(BASE_MS + 2).toISOString(),
            AfterID: null,
            Boundary: [
                { ID: approved.ID, At: new Date(BASE_MS).toISOString() }, // processed at T, now at T + 1 ms
                { ID: sameMs.ID, At: new Date(BASE_MS + 1).toISOString() }, // processed at T + 1 ms, rewritten in the same ms
            ],
        };
        const result = await run(slice);
        expect(result.Success).toBe(true);
        expect(publisher.EventCounts().get(NormalizeUUID(approved.ID))).toBe(1);
        expect(publisher.EventCounts().has(NormalizeUUID(sameMs.ID))).toBe(false);
    });
});

describe('ListDeltaEnrollmentWatcher — Watermark shapes', () => {
    it('accepts a watermark persisted in the ORIGINAL shape { UpdatedAt, Boundary } and continues exactly once', async () => {
        const db = new FakeListDatabase('postgresql', 'round');
        db.Install();
        const processed = db.Add(BASE_MICROS);
        const unprocessed = db.Add(BASE_MICROS + 200);
        const later = db.Add(BASE_MICROS + 5 * MICROS_PER_MS);
        const legacy: ListDeltaWatermark = { UpdatedAt: new Date(BASE_MS).toISOString(), Boundary: [{ ID: processed.ID.toUpperCase(), At: new Date(BASE_MS).toISOString() }] };
        expect(BuildWatermarkFilter(legacy)).toContain('NOT IN');

        const result = await run(legacy);
        expect(result.Success).toBe(true);
        const counts = publisher.EventCounts();
        expect(counts.has(NormalizeUUID(processed.ID))).toBe(false);
        expect(counts.get(NormalizeUUID(unprocessed.ID))).toBe(1);
        expect(counts.get(NormalizeUUID(later.ID))).toBe(1);
        expect(result.Watermark).toMatchObject({ Phase: 'Forward' });
    });

    it('an original-shape boundary row re-updated at At + 1 ms is enrolled (M1 holds for old watermarks)', async () => {
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        const row = db.Add(BASE_MICROS + MICROS_PER_MS, 'Active');
        const legacy: ListDeltaWatermark = { UpdatedAt: new Date(BASE_MS).toISOString(), Boundary: [{ ID: row.ID, At: new Date(BASE_MS).toISOString() }] };
        await run(legacy);
        expect(publisher.EventCounts().get(NormalizeUUID(row.ID))).toBe(1);
    });

    it('rejects malformed watermarks of either shape rather than reading the whole list again', async () => {
        const now = new Date(BASE_MS).toISOString();
        const id = 'A1000000-0000-4000-8000-000000000001';
        const bad: ListDeltaWatermark[] = [
            { UpdatedAt: 'yesterday', Boundary: [] },
            { UpdatedAt: now, Boundary: [{ ID: "x' OR 1=1", At: now }] },
            { UpdatedAt: now, Boundary: [{ ID: id, At: 'nope' }] },
            { UpdatedAt: now, Boundary: [], Phase: 'Forward' },
            { UpdatedAt: now, Boundary: [], Phase: 'Slice', SliceStart: now, SliceEnd: now },
            { UpdatedAt: now, Boundary: [], Phase: 'Slice', SliceStart: 'x', SliceEnd: now },
            { UpdatedAt: now, Boundary: [], Phase: 'Slice', SliceStart: new Date(BASE_MS - 1).toISOString(), SliceEnd: now, AfterID: "1' OR '1'='1" },
        ];
        for (const watermark of bad) expect(() => BuildWatermarkFilter(watermark), JSON.stringify(watermark)).toThrow(/malformed/);
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        db.Add(BASE_MICROS);
        const result = await run({ UpdatedAt: now, Boundary: [], Phase: 'Slice', SliceStart: now, SliceEnd: 'never' });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/malformed/);
        expect(db.DetailFilters).toHaveLength(0);
        expect(AdvanceWatermark(null, [])).toBeNull();
    });
});

describe('ListDeltaEnrollmentWatcher — Settle horizon', () => {
    it('never reads rows newer than now − SettleLagMs, and leaves an unsettled slice for a later pass', async () => {
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        const lagMs = 5_000;
        const settledAgeMs = 60_000; // a minute old — far behind the 5 s horizon
        const settled = db.Add((Date.now() - settledAgeMs) * MICROS_PER_MS);
        db.Add(Date.now() * MICROS_PER_MS);
        const result = await run(null, { SettleLagMs: lagMs });
        expect(result.DeltaCount).toBe(1);
        expect(publisher.EventCounts().get(NormalizeUUID(settled.ID))).toBe(1);

        const freshSlice: ListDeltaWatermark = {
            Phase: 'Slice',
            UpdatedAt: new Date().toISOString(),
            SliceStart: new Date(Date.now() - 1).toISOString(),
            SliceEnd: new Date(Date.now() + 1).toISOString(),
            AfterID: null,
            Boundary: [],
        };
        const waiting = await run(freshSlice, { SettleLagMs: lagMs });
        expect(waiting).toMatchObject({ Success: true, DeltaCount: 0, Watermark: freshSlice });
    });
});

describe('ListDeltaEnrollmentWatcher — R3-2 — page size is a positive integer and empty reads always end the pass', () => {
    it('refuses PageSize 0.5 up front instead of looping on empty pages (review repro)', async () => {
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        const result = await run(null, { PageSize: 0.5 });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/PageSize must be a positive integer/);
        expect(db.DetailFilters).toHaveLength(0);
        expect(result.Watermark).toBeNull();
    });

    it('ResolveListDeltaPageSize defaults absent, accepts positive integers, refuses everything else', () => {
        expect(ResolveListDeltaPageSize(undefined)).toBe(DEFAULT_LIST_DELTA_PAGE_SIZE);
        expect(ResolveListDeltaPageSize(null)).toBe(DEFAULT_LIST_DELTA_PAGE_SIZE);
        expect(ResolveListDeltaPageSize(1)).toBe(1);
        for (const bad of [0, -1, 0.5, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => ResolveListDeltaPageSize(bad), String(bad)).toThrow(/positive integer/);
    });

    it('an empty list ends the pass after ONE read, from a fresh or a persisted cursor, with the sweep on', async () => {
        const db = new FakeListDatabase('postgresql', 'truncate');
        db.Install();
        const fresh = await run(null, { PageSize: 1, LateCommitLookbackMs: 60_000 });
        expect(fresh).toMatchObject({ Success: true, DeltaCount: 0, Watermark: null });
        expect(db.DetailFilters).toHaveLength(1);

        const forward: ListDeltaWatermark = { Phase: 'Forward', UpdatedAt: new Date(BASE_MS).toISOString(), SliceEnd: new Date(BASE_MS + 1).toISOString(), Boundary: [] };
        db.DetailFilters = [];
        const resumed = await run(forward, { PageSize: 1, LateCommitLookbackMs: 60_000 });
        expect(resumed).toMatchObject({ Success: true, DeltaCount: 0, LateCommitRescanCount: 0, Watermark: forward });
        // One sweep read + one forward read.
        expect(db.DetailFilters).toHaveLength(2);
    });

    it('AdvanceWatermark clamps a fractional page size to at least one row', () => {
        const row = { ID: 'A1000000-0000-4000-8000-000000000001', RecordID: 'x', Status: 'Active' as const, __mj_UpdatedAt: new Date(BASE_MS) };
        // With a clamped size of 1 a one-row page is FULL → a slice, not a Forward watermark from a 0-size page.
        expect(AdvanceWatermark(null, [row], { PageSize: 0.5 })).toMatchObject({ Phase: 'Slice' });
    });
});

describe('ListDeltaEnrollmentWatcher — M2 — the late-commit sweep and stable membership delivery identity', () => {
    for (const [dialect, driver] of MATRIX) {
        it(`${dialect}/${driver}: the sweep pages a fixed window by ID, terminates, and re-publishes every row in it exactly once per pass`, async () => {
            const db = new FakeListDatabase(dialect, driver);
            db.Install();
            const swept = 7;
            for (let i = 0; i < swept; i++) db.Add(BASE_MICROS + i * 0.3);
            const forward: ListDeltaWatermark = { Phase: 'Forward', UpdatedAt: new Date(BASE_MS + 10).toISOString(), SliceEnd: new Date(BASE_MS + 10).toISOString(), Boundary: [] };
            const result = await run(forward, { PageSize: 2, LateCommitLookbackMs: 60_000 });
            expect(result).toMatchObject({ Success: true, DeltaCount: 0, LateCommitRescanCount: swept, LateCommitQueuedCount: swept });
            expectExactlyOnce(db);
            expect(result.Watermark).toEqual(forward);
        });
    }

    it('MembershipDeliveryID depends on the membership version and campaign — never on the page around it', () => {
        const row = { ID: 'A1000000-0000-4000-8000-000000000001', __mj_UpdatedAt: new Date(BASE_MS) };
        const id = MembershipDeliveryID(LIST_ID, AGENT_ID, undefined, row);
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(MembershipDeliveryID(LIST_ID.toLowerCase(), AGENT_ID.toLowerCase(), 'default', { ...row, ID: row.ID.toLowerCase() })).toBe(id);
        expect(MembershipDeliveryID(LIST_ID, AGENT_ID, undefined, { ...row, __mj_UpdatedAt: new Date(BASE_MS + 1) })).not.toBe(id);
        expect(MembershipDeliveryID(LIST_ID, AGENT_ID, 'spring', row)).not.toBe(id);
    });

    it('a rescan whose page gained a neighbour keeps each unchanged member\'s DeliveryID (while the BatchID changes)', async () => {
        const db = new FakeListDatabase('sqlserver', 'round');
        db.Install();
        const a = db.Add(BASE_MICROS);
        await run(null);
        db.Add(BASE_MICROS - 5 * MICROS_PER_MS);
        await run(null);
        const [first, rescan] = publisher.Accepted;
        expect(rescan.BatchID).not.toBe(first.BatchID);
        const deliveryOf = (payload: WorkflowEnrollChunkPayload) => payload.Subjects.find((s) => UUIDsEqual(s.EnrollmentEventID, a.ID))?.DeliveryID;
        expect(deliveryOf(rescan)).toBeTruthy();
        expect(deliveryOf(rescan)).toBe(deliveryOf(first));
    });
});
