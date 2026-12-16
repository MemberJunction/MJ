/**
 * In-memory world for workflow-enrollment tests: a fake provider whose `GetEntityObject` returns an
 * enrollment double that enforces `UQ_WorkflowEnrollment_Dedup` exactly as the database does
 * (SQL Server CI collation for keys, UUID-insensitive IDs), and a `RunView` that answers the
 * filters the enrollment modules build. No database, no network.
 */
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { WorkflowEnrollmentConfiguration, WorkflowEnrollmentStatus } from '../workflow-enrollment-types';

export const AGENT_ID = 'A0000000-0000-4000-8000-000000000001';
export const OTHER_AGENT_ID = 'A0000000-0000-4000-8000-000000000002';
export const CONTACT_ENTITY_ID = 'E0000000-0000-4000-8000-000000000001';
export const PAGE_ENTITY_ID = 'E0000000-0000-4000-8000-000000000002';
export const LIST_ID = 'B0000000-0000-4000-8000-000000000001';

export const TEST_USER = { ID: 'C0000000-0000-4000-8000-000000000001', Email: 'tester@example.org', Type: 'Owner' } as unknown as UserInfo;

export interface EnrollmentRow {
    ID: string;
    AgentID: string;
    RootTaskID: string | null;
    SubjectEntityID: string;
    SubjectRecordID: string;
    EnrollmentSource: MJWorkflowEnrollmentEntity['EnrollmentSource'];
    SourceListID: string | null;
    Status: WorkflowEnrollmentStatus;
    CurrentTaskID: string | null;
    CurrentStepID: string | null;
    CurrentStepName: string | null;
    ReenrollmentKey: string;
    Configuration: string | null;
    EnrolledAt: Date;
    CompletedAt: Date | null;
    ExitReason: string | null;
}

export interface TaskRow {
    ID: string;
    ParentID: string | null;
    Name: string;
    Status: string;
    ClaimedBy: string | null;
    Configuration: string | null;
    StartedAt: Date | null;
}

export interface ListDetailRow {
    ID: string;
    ListID: string;
    RecordID: string;
    Status: string;
    /** Microseconds since epoch — finer than a JS Date, like DATETIMEOFFSET(7). */
    CreatedAtMicros: number;
}

const ENROLLMENT_FIELDS: Array<keyof EnrollmentRow> = [
    'ID', 'AgentID', 'RootTaskID', 'SubjectEntityID', 'SubjectRecordID', 'EnrollmentSource', 'SourceListID', 'Status',
    'CurrentTaskID', 'CurrentStepID', 'CurrentStepName', 'ReenrollmentKey', 'Configuration', 'EnrolledAt', 'CompletedAt', 'ExitReason',
];

/** Value equality the way the database compares: UUIDs case-insensitively, text case-insensitively (CI collation). */
function dbEquals(a: unknown, b: string): boolean {
    if (a === null || a === undefined) return false;
    const text = a instanceof Date ? a.toISOString() : String(a);
    if (IsValidUUID(text) && IsValidUUID(b)) return UUIDsEqual(text, b);
    return text.toLowerCase() === b.toLowerCase();
}

function parseInList(list: string): string[] {
    return Array.from(list.matchAll(/'((?:[^']|'')*)'/g)).map((m) => m[1].replace(/''/g, "'"));
}

/** Evaluates an AND-chain of `F='v'` and `F IN (...)` predicates. */
function matchesAndChain(row: Record<string, unknown>, filter: string): boolean {
    for (const clause of filter.split(/\s+AND\s+/i)) {
        const eq = clause.match(/^\s*\(?\s*([A-Za-z_]+)\s*=\s*'((?:[^']|'')*)'\s*\)?\s*$/);
        if (eq) {
            if (!dbEquals(row[eq[1]], eq[2].replace(/''/g, "'"))) return false;
            continue;
        }
        const inMatch = clause.match(/^\s*([A-Za-z_]+)\s+IN\s+\((.*)\)\s*$/i);
        if (inMatch) {
            const values = parseInList(inMatch[2]);
            if (!values.some((v) => dbEquals(row[inMatch[1]], v))) return false;
            continue;
        }
        throw new Error(`Test world cannot evaluate clause: ${clause}`);
    }
    return true;
}

function project<T extends Record<string, unknown>>(row: T, fields: string[] | undefined): Record<string, unknown> {
    if (!fields) return { ...row };
    const out: Record<string, unknown> = {};
    for (const f of fields) out[f] = row[f];
    return out;
}

/** Enrollment double: the fields the services touch, `Dirty`, and a `Save` that enforces the unique key. */
export class FakeEnrollment {
    public LatestResult: { CompleteMessage: string } | null = null;
    private snapshot = '';
    public ID = '';
    public AgentID = '';
    public RootTaskID: string | null = null;
    public SubjectEntityID = '';
    public SubjectRecordID = '';
    public EnrollmentSource: EnrollmentRow['EnrollmentSource'] = 'Manual';
    public SourceListID: string | null = null;
    public Status: WorkflowEnrollmentStatus = 'Active';
    public CurrentTaskID: string | null = null;
    public CurrentStepID: string | null = null;
    public CurrentStepName: string | null = null;
    public ReenrollmentKey = '';
    public Configuration: string | null = null;
    public EnrolledAt: Date = new Date();
    public CompletedAt: Date | null = null;
    public ExitReason: string | null = null;

    public constructor(private readonly world: EnrollmentWorld) {}

    public get ConfigurationObject(): WorkflowEnrollmentConfiguration | null {
        return this.Configuration ? (JSON.parse(this.Configuration) as WorkflowEnrollmentConfiguration) : null;
    }

    public get Dirty(): boolean {
        return this.serialize() !== this.snapshot;
    }

    public NewRecord(): void {
        this.ID = randomUUID().toUpperCase();
    }

    public Hydrate(row: EnrollmentRow): this {
        Object.assign(this, row);
        this.snapshot = this.serialize();
        return this;
    }

    public ToRow(): EnrollmentRow {
        const row = {} as Record<string, unknown>;
        for (const f of ENROLLMENT_FIELDS) row[f] = this[f];
        return row as unknown as EnrollmentRow;
    }

    public async Save(): Promise<boolean> {
        const message = this.world.Upsert(this.ToRow());
        if (message) {
            this.LatestResult = { CompleteMessage: message };
            return false;
        }
        this.snapshot = this.serialize();
        return true;
    }

    private serialize(): string {
        return JSON.stringify(this.ToRow());
    }
}

/** The whole in-memory world. */
export class EnrollmentWorld {
    public Enrollments: EnrollmentRow[] = [];
    public Tasks: TaskRow[] = [];
    public Steps: Array<{ ID: string; Name: string; AgentID: string }> = [];
    public Lists: Array<{ ID: string; EntityID: string }> = [];
    public ListDetails: ListDetailRow[] = [];
    public Visitors: Array<{ ID: string; TrackingConsentState: string }> = [];
    public RunViewCalls: RunViewParams[] = [];
    /** Hook to inject a concurrent insert right before an enrollment insert lands. */
    public BeforeInsert: ((row: EnrollmentRow) => void) | null = null;

    public readonly Provider: IMetadataProvider;

    public constructor() {
        this.Provider = {
            GetEntityObject: async () => new FakeEnrollment(this),
            EntityByName: () => ({
                SchemaName: '__mj',
                BaseView: 'vwWorkflowEnrollments',
                GetUserPermisions: () => ({ CanRead: true }),
                GetUserRowLevelSecurityWhereClause: () => '',
            }),
        } as unknown as IMetadataProvider;
    }

    /** Routes every `RunView.FromMetadataProvider(...)` to this world. */
    public InstallRunView(): void {
        const runView = async (params: RunViewParams) => this.answer(params);
        const runViews = async (all: RunViewParams[]) => Promise.all(all.map((p) => this.answer(p)));
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView, RunViews: runViews } as unknown as RunView);
    }

    /** Inserts or updates a row; returns an error message when the unique key is violated. */
    public Upsert(row: EnrollmentRow): string | null {
        const existingIndex = this.Enrollments.findIndex((r) => UUIDsEqual(r.ID, row.ID));
        if (existingIndex < 0) this.BeforeInsert?.(row);
        const clash = this.Enrollments.find(
            (r) =>
                !UUIDsEqual(r.ID, row.ID) &&
                UUIDsEqual(r.AgentID, row.AgentID) &&
                UUIDsEqual(r.SubjectEntityID, row.SubjectEntityID) &&
                r.SubjectRecordID.toLowerCase() === row.SubjectRecordID.toLowerCase() &&
                r.ReenrollmentKey.toLowerCase() === row.ReenrollmentKey.toLowerCase(),
        );
        if (clash) {
            return "Violation of UNIQUE KEY constraint 'UQ_WorkflowEnrollment_Dedup'. Cannot insert duplicate key in object '__mj.WorkflowEnrollment'.";
        }
        if (existingIndex >= 0) this.Enrollments[existingIndex] = { ...row };
        else this.Enrollments.push({ ...row });
        return null;
    }

    /** Seeds an enrollment row directly. */
    public SeedEnrollment(over: Partial<EnrollmentRow>): EnrollmentRow {
        const row: EnrollmentRow = {
            ID: randomUUID().toUpperCase(),
            AgentID: AGENT_ID,
            RootTaskID: null,
            SubjectEntityID: CONTACT_ENTITY_ID,
            SubjectRecordID: randomUUID(),
            EnrollmentSource: 'API',
            SourceListID: null,
            Status: 'Active',
            CurrentTaskID: null,
            CurrentStepID: null,
            CurrentStepName: null,
            ReenrollmentKey: 'default',
            Configuration: null,
            EnrolledAt: new Date(),
            CompletedAt: null,
            ExitReason: null,
            ...over,
        };
        this.Enrollments.push(row);
        return row;
    }

    public EnrollmentByID(id: string): EnrollmentRow | undefined {
        return this.Enrollments.find((r) => UUIDsEqual(r.ID, id));
    }

    private async answer(params: RunViewParams): Promise<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> {
        this.RunViewCalls.push(params);
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        switch (params.EntityName) {
            case 'MJ: Workflow Enrollments':
                return this.answerEnrollments(params, filter);
            case 'MJ: Tasks':
                return { Success: true, Results: this.answerTasks(filter).map((t) => project({ ...t }, params.Fields)) };
            case 'MJ: AI Agent Steps':
                return { Success: true, Results: this.Steps.filter((s) => matchesAndChain(s, filter)).map((s) => project(s, params.Fields)) };
            case 'MJ: Lists':
                return { Success: true, Results: this.Lists.filter((l) => matchesAndChain(l, filter)).map((l) => project(l, params.Fields)) };
            case 'MJ: Visitors':
                return { Success: true, Results: this.Visitors.filter((v) => matchesAndChain(v, filter)).map((v) => project(v, params.Fields)) };
            case 'MJ: List Details':
                return { Success: true, Results: this.answerListDetails(params, filter) };
            default:
                return { Success: true, Results: [] };
        }
    }

    private answerEnrollments(params: RunViewParams, filter: string): { Success: boolean; Results: unknown[] } {
        const rows = this.Enrollments.filter((r) => matchesAndChain(r as unknown as Record<string, unknown>, filter));
        if (params.ResultType === 'entity_object') {
            return { Success: true, Results: rows.map((r) => new FakeEnrollment(this).Hydrate({ ...r })) };
        }
        return { Success: true, Results: rows.map((r) => project(r as unknown as Record<string, unknown>, params.Fields)) };
    }

    /** `ID='x'`, or the graph-rows shape `ID='x' OR (ParentID='x' AND Status IN (...))`. */
    private answerTasks(filter: string): TaskRow[] {
        const graph = filter.match(/^ID='([^']+)' OR \(ParentID='([^']+)' AND Status IN \((.*)\)\)$/);
        if (graph) {
            const statuses = parseInList(graph[3]);
            return this.Tasks.filter(
                (t) => UUIDsEqual(t.ID, graph[1]) || (UUIDsEqual(t.ParentID, graph[2]) && statuses.includes(t.Status)),
            );
        }
        return this.Tasks.filter((t) => matchesAndChain(t as unknown as Record<string, unknown>, filter));
    }

    /** `ListID='x'[ AND __mj_CreatedAt >= 'iso'][ AND ID NOT IN (...)]`, ordered, paged, ms-rounded like a driver. */
    private answerListDetails(params: RunViewParams, filter: string): unknown[] {
        const listID = filter.match(/ListID='([^']+)'/)?.[1] ?? '';
        const since = filter.match(/__mj_CreatedAt >= '([^']+)'/)?.[1];
        const excluded = parseInList(filter.match(/ID NOT IN \(([^)]*)\)/)?.[1] ?? '');
        const sinceMicros = since ? Date.parse(since) * 1000 : Number.NEGATIVE_INFINITY;
        const rows = this.ListDetails.filter(
            (d) => UUIDsEqual(d.ListID, listID) && d.CreatedAtMicros >= sinceMicros && !excluded.some((id) => UUIDsEqual(id, d.ID)),
        )
            .sort((a, b) => a.CreatedAtMicros - b.CreatedAtMicros || a.ID.localeCompare(b.ID))
            .slice(0, params.MaxRows && params.MaxRows > 0 ? params.MaxRows : undefined);
        return rows.map((d) => ({ ID: d.ID, RecordID: d.RecordID, Status: d.Status, __mj_CreatedAt: new Date(Math.round(d.CreatedAtMicros / 1000)) }));
    }
}
