/**
 * In-memory world for workflow-enrollment tests: a fake provider whose `GetEntityObject` returns an
 * enrollment double that enforces `UQ_WorkflowEnrollment_Dedup` exactly as the database does, and a
 * `RunView` that answers the filters the enrollment modules build. No database, no network.
 *
 * **Two dialect personalities.** `'sqlserver'` compares text case-insensitively (CI collation) and
 * hands back upper-case UUIDs; `'postgresql'` compares TEXT columns (`SubjectRecordID`, `RecordID`,
 * keys) case-sensitively, exactly like PostgreSQL — only `uuid`-typed columns compare
 * case-insensitively. A test that passes on both cannot be hiding a dialect difference.
 *
 * **Real interleaving.** Every read and save yields to the event loop first, so `Promise.all` over two
 * workers genuinely interleaves their check-then-insert sequences — the race the per-subject lock
 * exists to close is reproducible here.
 *
 * Type boundary: the services take `IMetadataProvider` / `MJWorkflowEnrollmentEntity`, both far wider
 * than what these doubles implement. The doubles implement narrowed test interfaces
 * ({@link EnrollmentProviderDouble}, {@link FakeEnrollment}); {@link AsMetadataProvider} and
 * {@link AsEnrollmentEntity} are the ONLY places the double is presented as the wide type.
 */
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import {
    EntityUserPermissionInfo,
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { WorkflowEnrollmentConfiguration, WorkflowEnrollmentStatus } from '../workflow-enrollment-types';

export const AGENT_ID = 'A0000000-0000-4000-8000-000000000001';
export const OTHER_AGENT_ID = 'A0000000-0000-4000-8000-000000000002';
export const CONTACT_ENTITY_ID = 'E0000000-0000-4000-8000-000000000001';
export const PAGE_ENTITY_ID = 'E0000000-0000-4000-8000-000000000002';
export const LIST_ID = 'B0000000-0000-4000-8000-000000000001';

/** Builds a typed test user (no cast). */
export function MakeTestUser(over: { ID?: string; Email?: string; IsActive?: boolean } = {}): UserInfo {
    return new UserInfo(null, {
        ID: over.ID ?? randomUUID().toUpperCase(),
        Name: 'Workflow Tester',
        Email: over.Email ?? 'tester@example.org',
        Type: 'Owner',
        IsActive: over.IsActive ?? true,
        UserRoles: [],
    });
}

export const TEST_USER = MakeTestUser({ ID: 'C0000000-0000-4000-8000-000000000001' });

export type WorldDialect = 'sqlserver' | 'postgresql';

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
    UpdatedAtMicros: number;
}

export interface VisitorRow {
    ID: string;
    TrackingConsentState: 'Denied' | 'Granted' | 'Unknown';
    IsErased?: boolean;
    Configuration?: string | null;
}

/** Columns typed `uuid` / `UNIQUEIDENTIFIER` — compared case-insensitively on BOTH dialects. */
const UUID_COLUMNS: ReadonlySet<string> = new Set([
    'ID', 'AgentID', 'RootTaskID', 'SubjectEntityID', 'SourceListID', 'CurrentTaskID', 'CurrentStepID', 'ParentID', 'ListID', 'EntityID',
]);

/** Reads one column of a row (rows are plain records; this is the typed accessor the evaluator uses). */
function columnOf(row: object, column: string): unknown {
    for (const [key, value] of Object.entries(row)) {
        if (key === column) return value;
    }
    return undefined;
}

function parseInList(list: string): string[] {
    return Array.from(list.matchAll(/'((?:[^']|'')*)'/g)).map((m) => m[1].replace(/''/g, "'"));
}

function project(row: object, fields: string[] | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!fields) {
        for (const [key, value] of Object.entries(row)) out[key] = value;
        return out;
    }
    for (const f of fields) out[f] = columnOf(row, f);
    return out;
}

/** Narrowed interface of the enrollment double the services drive. */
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
        if (!this.Configuration) return null;
        const parsed: WorkflowEnrollmentConfiguration = JSON.parse(this.Configuration);
        return parsed;
    }

    public get Dirty(): boolean {
        return this.serialize() !== this.snapshot;
    }

    public NewRecord(): void {
        this.ID = this.world.NewID();
    }

    public Hydrate(row: EnrollmentRow): this {
        this.ID = row.ID;
        this.AgentID = row.AgentID;
        this.RootTaskID = row.RootTaskID;
        this.SubjectEntityID = row.SubjectEntityID;
        this.SubjectRecordID = row.SubjectRecordID;
        this.EnrollmentSource = row.EnrollmentSource;
        this.SourceListID = row.SourceListID;
        this.Status = row.Status;
        this.CurrentTaskID = row.CurrentTaskID;
        this.CurrentStepID = row.CurrentStepID;
        this.CurrentStepName = row.CurrentStepName;
        this.ReenrollmentKey = row.ReenrollmentKey;
        this.Configuration = row.Configuration;
        this.EnrolledAt = row.EnrolledAt;
        this.CompletedAt = row.CompletedAt;
        this.ExitReason = row.ExitReason;
        this.snapshot = this.serialize();
        return this;
    }

    public ToRow(): EnrollmentRow {
        return {
            ID: this.ID,
            AgentID: this.AgentID,
            RootTaskID: this.RootTaskID,
            SubjectEntityID: this.SubjectEntityID,
            SubjectRecordID: this.SubjectRecordID,
            EnrollmentSource: this.EnrollmentSource,
            SourceListID: this.SourceListID,
            Status: this.Status,
            CurrentTaskID: this.CurrentTaskID,
            CurrentStepID: this.CurrentStepID,
            CurrentStepName: this.CurrentStepName,
            ReenrollmentKey: this.ReenrollmentKey,
            Configuration: this.Configuration,
            EnrolledAt: this.EnrolledAt,
            CompletedAt: this.CompletedAt,
            ExitReason: this.ExitReason,
        };
    }

    public async Save(): Promise<boolean> {
        await this.world.Yield();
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

/** The narrowed provider surface the enrollment modules use. */
export interface EnrollmentProviderDouble {
    GetEntityObject(entityName: string): Promise<FakeEnrollment>;
    EntityByName(name: string): EnrollmentEntityDouble | undefined;
}

/** The narrowed entity-metadata surface (permissions, row filters, field security, view location). */
export interface EnrollmentEntityDouble {
    SchemaName: string;
    BaseView: string;
    GetUserPermisions(user: UserInfo): EntityUserPermissionInfo;
    GetEffectiveRowFilterWhereClause(user: UserInfo, type: number, prefix: string): string;
    GetDeniedReadFields(user: UserInfo): Set<string>;
}

/** The single boundary where the provider double is presented as an `IMetadataProvider`. */
export function AsMetadataProvider(double: EnrollmentProviderDouble): IMetadataProvider {
    return double as unknown as IMetadataProvider;
}

/** The single boundary where an enrollment double is presented as the generated entity class. */
export function AsEnrollmentEntity(double: FakeEnrollment): MJWorkflowEnrollmentEntity {
    return double as unknown as MJWorkflowEnrollmentEntity;
}

/** Permission profile of the world's single entity-metadata double. */
export interface WorldPermissions {
    CanRead: boolean;
    CanCreate: boolean;
    /** Lower-cased field names the caller may not read. */
    DeniedReadFields: string[];
    /** The effective row filter clause (role RLS + API-key filters) the caller is bound by. */
    EffectiveRowFilter: string;
}

/** The whole in-memory world. */
export class EnrollmentWorld {
    public Enrollments: EnrollmentRow[] = [];
    public Tasks: TaskRow[] = [];
    /** Agent steps — the identity fields always, compiler fields (StepType, StartingStep, …) when a test compiles. */
    public Steps: Array<{ ID: string; Name: string; AgentID: string; [compilerField: string]: unknown }> = [];
    public Agents: Array<{ ID: string; Name: string; Isolation: string | null; Status: string; Type: string | null }> = [];
    public Lists: Array<{ ID: string; EntityID: string }> = [];
    public ListDetails: ListDetailRow[] = [];
    public Visitors: VisitorRow[] = [];
    public RunViewCalls: RunViewParams[] = [];
    /** Entity names whose next read FAILS (Success: false) — consumed one per read. */
    public FailReads: string[] = [];
    /** Hook to inject a concurrent insert right before an enrollment insert lands. */
    public BeforeInsert: ((row: EnrollmentRow) => void) | null = null;
    /** Hook returning an error message to fail an enrollment save (insert or update). */
    public FailSave: ((row: EnrollmentRow, isInsert: boolean) => string | null) | null = null;
    public Permissions: WorldPermissions = { CanRead: true, CanCreate: true, DeniedReadFields: [], EffectiveRowFilter: '' };

    public readonly Double: EnrollmentProviderDouble;
    public readonly Provider: IMetadataProvider;

    public constructor(public readonly Dialect: WorldDialect = 'sqlserver') {
        this.Double = {
            GetEntityObject: async () => new FakeEnrollment(this),
            EntityByName: () => this.entityDouble(),
        };
        this.Provider = AsMetadataProvider(this.Double);
    }

    /** A new ID in the dialect's casing. */
    public NewID(): string {
        return this.Dialect === 'sqlserver' ? randomUUID().toUpperCase() : randomUUID();
    }

    /** Yields to the event loop so concurrent callers genuinely interleave. */
    public Yield(): Promise<void> {
        return new Promise((resolve) => setImmediate(resolve));
    }

    /** Equality the way the dialect compares a column: uuid columns case-insensitively, text per collation. */
    public ColumnEquals(column: string, a: unknown, b: string): boolean {
        if (a === null || a === undefined) return false;
        const text = a instanceof Date ? a.toISOString() : String(a);
        if (UUID_COLUMNS.has(column) && IsValidUUID(text) && IsValidUUID(b)) return UUIDsEqual(text, b);
        return this.Dialect === 'sqlserver' ? text.toLowerCase() === b.toLowerCase() : text === b;
    }

    /** Routes every `RunView` / `RunViews` call to this world. */
    public InstallRunView(): void {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => this.answer<T>(params));
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async <T>(all: RunViewParams[]) => Promise.all(all.map((p) => this.answer<T>(p))));
    }

    /** Inserts or updates a row; returns an error message when the unique key is violated. */
    public Upsert(row: EnrollmentRow): string | null {
        const existingIndex = this.Enrollments.findIndex((r) => UUIDsEqual(r.ID, row.ID));
        const injected = this.FailSave?.(row, existingIndex < 0);
        if (injected) return injected;
        if (existingIndex < 0) this.BeforeInsert?.(row);
        const clash = this.Enrollments.find(
            (r) =>
                !UUIDsEqual(r.ID, row.ID) &&
                UUIDsEqual(r.AgentID, row.AgentID) &&
                UUIDsEqual(r.SubjectEntityID, row.SubjectEntityID) &&
                this.ColumnEquals('SubjectRecordID', r.SubjectRecordID, row.SubjectRecordID) &&
                this.ColumnEquals('ReenrollmentKey', r.ReenrollmentKey, row.ReenrollmentKey),
        );
        if (clash) {
            return this.Dialect === 'sqlserver'
                ? "Violation of UNIQUE KEY constraint 'UQ_WorkflowEnrollment_Dedup'. Cannot insert duplicate key in object '__mj.WorkflowEnrollment'."
                : 'duplicate key value violates unique constraint "UQ_WorkflowEnrollment_Dedup"';
        }
        if (existingIndex >= 0) this.Enrollments[existingIndex] = { ...row };
        else this.Enrollments.push({ ...row });
        return null;
    }

    /** Seeds an enrollment row directly. */
    public SeedEnrollment(over: Partial<EnrollmentRow>): EnrollmentRow {
        const row: EnrollmentRow = {
            ID: this.NewID(),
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

    /** A seeded row as the entity double the services receive. */
    public LoadEnrollment(row: EnrollmentRow): MJWorkflowEnrollmentEntity {
        return AsEnrollmentEntity(new FakeEnrollment(this).Hydrate({ ...row }));
    }

    private entityDouble(): EnrollmentEntityDouble {
        const permissions = this.Permissions;
        return {
            SchemaName: '__mj',
            BaseView: 'vwWorkflowEnrollments',
            GetUserPermisions: () => {
                const info = new EntityUserPermissionInfo();
                info.CanRead = permissions.CanRead;
                info.CanCreate = permissions.CanCreate;
                return info;
            },
            GetEffectiveRowFilterWhereClause: (_user, _type, prefix) =>
                permissions.EffectiveRowFilter ? `${prefix ? `${prefix} ` : ''}${permissions.EffectiveRowFilter}` : '',
            GetDeniedReadFields: () => new Set(permissions.DeniedReadFields),
        };
    }

    private async answer<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        await this.Yield();
        this.RunViewCalls.push(params);
        const failIndex = this.FailReads.indexOf(params.EntityName ?? '');
        if (failIndex >= 0) {
            this.FailReads.splice(failIndex, 1);
            return this.result<T>([], false, `Injected read failure on ${params.EntityName}`);
        }
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        switch (params.EntityName) {
            case 'MJ: Workflow Enrollments':
                return this.result<T>(this.answerEnrollments(params, filter));
            case 'MJ: Tasks':
                return this.result<T>(this.answerTasks(filter).map((t) => project(t, params.Fields)));
            case 'MJ: AI Agent Steps':
                return this.result<T>(this.Steps.filter((s) => this.matches(s, filter)).map((s) => project(s, params.Fields)));
            case 'MJ: AI Agents':
                return this.result<T>(this.Agents.filter((a) => this.matches(a, filter)).map((a) => project(a, params.Fields)));
            case 'MJ: Lists':
                return this.result<T>(this.Lists.filter((l) => this.matches(l, filter)).map((l) => project(l, params.Fields)));
            case 'MJ: Visitors':
                return this.result<T>(this.Visitors.filter((v) => this.matches(v, filter)).map((v) => project(v, params.Fields)));
            case 'MJ: List Details':
                return this.result<T>(this.answerListDetails(params, filter));
            default:
                return this.result<T>([]);
        }
    }

    private result<T>(rows: unknown[], success = true, errorMessage = ''): RunViewResult<T> {
        return {
            Success: success,
            Results: rows as T[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 0,
            ErrorMessage: errorMessage,
            UserViewRunID: '',
        };
    }

    private answerEnrollments(params: RunViewParams, filter: string): unknown[] {
        let rows = this.Enrollments.filter((r) => this.matches(r, filter));
        if (typeof params.OrderBy === 'string' && params.OrderBy.startsWith('ID')) rows = rows.slice().sort((a, b) => NormalizeUUID(a.ID).localeCompare(NormalizeUUID(b.ID)));
        if (params.MaxRows && params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
        if (params.ResultType === 'entity_object') return rows.map((r) => new FakeEnrollment(this).Hydrate({ ...r }));
        return rows.map((r) => project(r, params.Fields));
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
        return this.Tasks.filter((t) => this.matches(t, filter));
    }

    /** List details: AND-chain incl. `__mj_UpdatedAt >= / <=`, ordered, paged, ms-rounded like a driver. */
    private answerListDetails(params: RunViewParams, filter: string): unknown[] {
        const asRow = (d: ListDetailRow) => ({ ID: d.ID, ListID: d.ListID, RecordID: d.RecordID, Status: d.Status, __mj_UpdatedAt: d.UpdatedAtMicros });
        const rows = this.ListDetails.filter((d) => this.matches(asRow(d), filter))
            .sort((a, b) => a.UpdatedAtMicros - b.UpdatedAtMicros || a.ID.localeCompare(b.ID))
            .slice(0, params.MaxRows && params.MaxRows > 0 ? params.MaxRows : undefined);
        return rows.map((d) => ({ ID: d.ID, RecordID: d.RecordID, Status: d.Status, __mj_UpdatedAt: new Date(Math.round(d.UpdatedAtMicros / 1000)) }));
    }

    /**
     * Evaluates the filter dialect the enrollment modules emit: top-level `OR` / `AND` (respecting
     * parentheses and quotes), `F='v'`, `F IN (...)`, `F NOT IN (...)`, `F > 'v'`, and — for the
     * microsecond `__mj_UpdatedAt` column — `>=` / `<=` / `>` against an ISO literal.
     */
    private matches(row: object, filter: string): boolean {
        const text = stripOuterParens(filter.trim());
        if (!text) return true;
        const ors = splitTopLevel(text, 'OR');
        if (ors.length > 1) return ors.some((part) => this.matches(row, part));
        const ands = splitTopLevel(text, 'AND');
        if (ands.length > 1) return ands.every((part) => this.matches(row, part));
        return this.matchesClause(row, text);
    }

    private matchesClause(row: object, clause: string): boolean {
        const eq = clause.match(/^([A-Za-z_]+)\s*=\s*'((?:[^']|'')*)'$/);
        if (eq) return this.ColumnEquals(eq[1], columnOf(row, eq[1]), eq[2].replace(/''/g, "'"));
        const notIn = clause.match(/^([A-Za-z_]+)\s+NOT\s+IN\s+\((.*)\)$/i);
        if (notIn) return !parseInList(notIn[2]).some((v) => this.ColumnEquals(notIn[1], columnOf(row, notIn[1]), v));
        const inMatch = clause.match(/^([A-Za-z_]+)\s+IN\s+\((.*)\)$/i);
        if (inMatch) return parseInList(inMatch[2]).some((v) => this.ColumnEquals(inMatch[1], columnOf(row, inMatch[1]), v));
        const range = clause.match(/^(__mj_UpdatedAt)\s*(>=|<=|>)\s*'([^']+)'$/);
        if (range) {
            const micros = Number(columnOf(row, range[1]));
            const bound = Date.parse(range[3]) * 1000;
            return range[2] === '>=' ? micros >= bound : range[2] === '<=' ? micros <= bound : micros > bound;
        }
        const greater = clause.match(/^([A-Za-z_]+)\s*>\s*'([^']+)'$/);
        if (greater) return String(columnOf(row, greater[1])).toLowerCase() > greater[2].toLowerCase();
        throw new Error(`Test world cannot evaluate clause: ${clause}`);
    }
}

/** Removes parentheses that wrap the WHOLE expression. */
function stripOuterParens(text: string): string {
    let current = text;
    while (current.startsWith('(') && current.endsWith(')') && closingParenOf(current, 0) === current.length - 1) {
        current = current.slice(1, -1).trim();
    }
    return current;
}

function closingParenOf(text: string, open: number): number {
    let depth = 0;
    let quoted = false;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'") quoted = !quoted;
        if (quoted) continue;
        if (ch === '(') depth++;
        if (ch === ')' && --depth === 0) return i;
    }
    return -1;
}

/** Splits on a keyword only at parenthesis depth 0 and outside quotes. */
function splitTopLevel(text: string, keyword: 'AND' | 'OR'): string[] {
    const parts: string[] = [];
    const separator = new RegExp(`^\\s+${keyword}\\s+`, 'i');
    let depth = 0;
    let quoted = false;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'") quoted = !quoted;
        if (quoted) continue;
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (depth !== 0) continue;
        const m = text.slice(i).match(separator);
        if (m) {
            parts.push(text.slice(start, i));
            i += m[0].length - 1;
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts.map((p) => p.trim()).filter(Boolean);
}
