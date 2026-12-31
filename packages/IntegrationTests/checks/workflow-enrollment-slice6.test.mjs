/**
 * Unit harness for workflow-enrollment-slice6.check.mjs: drives the SAME check against an in-memory
 * world on both dialect personalities, so the check's own logic is proven before it ever meets a
 * database:
 *   - SQL Server: upper-case UUIDs, every text comparison (`=`, `IN`, `LIKE`) case-insensitive (CI
 *     collation).
 *   - PostgreSQL: lower-case UUIDs; ONLY uuid-typed columns compare case-insensitively — text columns
 *     (`SubjectRecordID` is NVARCHAR/text, as are `RecordID`, keys, names, `ExitReason`) compare
 *     EXACTLY, `LIKE` included, as PostgreSQL does. The ONLY case folding is an explicit
 *     `LOWER(col)` predicate. A UUID-shaped value stored in a text column is case-sensitive here too,
 *     so a missing canonicalization (or a missing `LOWER`) fails.
 *
 * Saves of `MJ: Engagement Events` raise the same `BaseEntity` save event a real entity raises, so the
 * check's production post-save goal-exit listener is exercised end to end. The dispatcher's guarded
 * park write (`spTaskGraphMarkWaiting`, reached through the real `TaskClaimStore`) is the one
 * procedure the world executes, with the procedure's own guard. Effective row filters (API-key
 * bindings) are applied to every read the way a real provider applies them.
 *
 *   node --test packages/IntegrationTests/checks/workflow-enrollment-slice6.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BaseEntity, BaseEntityEvent, EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import { MJEngagementEventEntity } from '../../MJCoreEntities/dist/index.js';
import { MJEventType, MJGlobal } from '../../MJGlobal/dist/index.js';
import { TaskGraphDispatcher } from '../../TaskGraph/dist/index.js';
import { WorkQueueTaskGraphPublisherAdapter } from '../../MJServer/dist/services/TaskGraphWorkQueueService.js';
import { runWorkflowEnrollmentSlice6DbCheck } from './workflow-enrollment-slice6.check.mjs';

/** Replaces `proto[name]` for the duration of `fn` (a deliberately BROKEN production piece), then restores it. */
async function withBroken(proto, name, replacement, fn) {
    const original = proto[name];
    proto[name] = replacement;
    try {
        return await fn();
    } finally {
        proto[name] = original;
    }
}

const ENTITY_IDS = {
    'MJ: Users': 'E6000000-0000-4000-8000-000000000001',
    'MJ: Workflow Enrollments': 'E6000000-0000-4000-8000-000000000002',
};
const FLOW_TYPE_ID = 'E6000000-0000-4000-8000-0000000000F1';
/** The `AI Workflow` task type a submitted graph's root carries — the dispatcher reaches only workflow steps. */
const WORKFLOW_TASK_TYPE_ID = 'E6000000-0000-4000-8000-0000000000F2';

/**
 * The row-level security filter the world's metadata carries by default: enrollments already placed
 * on a step. Bound to a user through an API-key binding, it partially restricts the journey's rows.
 */
const STEP_PLACED_RLS_FILTER = { ID: 'E6000000-0000-4000-8000-0000000000A1', Name: 'Slice6 placed on a step', FilterText: 'CurrentStepName IS NOT NULL' };

/** Step types `spTaskGraphMarkWaiting` parks — the procedure's own guard. */
const PARKABLE_STEP_TYPES = new Set(['External', 'Wait', 'Human']);

/** The assertions a full, unskipped run reports, in order. */
const FULL_RUN_ASSERTIONS = [
    'chunked-workflow-enroll-dispatch-and-once-dedup',
    'legacy-mixed-case-subject-dedups-once',
    'list-delta-auto-enroll-without-duplicates',
    'live-step-sync-dispatcher-parks-and-emits-task-waiting',
    'goal-exit-sets-exited-goal-and-cancels-waits',
    'goal-exit-cancel-recovered-by-reconcile',
    'funnel-counts-view-fallback',
    'funnel-row-filter-governance',
    'funnel-field-security-step-name-buckets',
    'production-publisher-adapter-envelopes-enroll',
];

/** Every entity the check seeds into; all must be empty after a run. */
const SEEDED_ENTITIES = ['MJ: Workflow Enrollments', 'MJ: AI Agents', 'MJ: AI Agent Steps', 'MJ: Lists', 'MJ: List Details', 'MJ: Engagement Events', 'MJ: Tasks'];

const isUUID = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Columns typed `uuid` / `UNIQUEIDENTIFIER` — the only ones PostgreSQL compares case-insensitively. */
const UUID_COLUMNS = new Set([
    'ID', 'AgentID', 'RootTaskID', 'SubjectEntityID', 'SourceListID', 'CurrentTaskID', 'CurrentStepID', 'ParentID', 'ListID',
    'EntityID', 'TypeID', 'UserID', 'OriginStepID', 'DestinationStepID', 'PrincipalEntityID', 'TaskID', 'DependsOnTaskID',
]);

/** Splits `text` on `sep` (a keyword) only at parenthesis depth 0 and outside quotes. */
function splitTopLevel(text, sep) {
    const parts = [];
    let depth = 0;
    let quoted = false;
    let start = 0;
    const re = new RegExp(`^\\s+${sep}\\s+`, 'i');
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'") quoted = !quoted;
        if (quoted) continue;
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (depth === 0) {
            const m = text.slice(i).match(re);
            if (m) {
                parts.push(text.slice(start, i));
                i += m[0].length - 1;
                start = i + 1;
            }
        }
    }
    parts.push(text.slice(start));
    return parts.map((p) => p.trim()).filter(Boolean);
}

const unquoteList = (list) => Array.from(list.matchAll(/'((?:[^']|'')*)'/g)).map((m) => m[1].replace(/''/g, "'"));

function makeComparer(caseInsensitive) {
    const norm = (v) => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : String(v));
    const ms = (v) => (v instanceof Date ? v.getTime() : Date.parse(String(v)));
    return {
        /** Column-aware equality: uuid columns case-insensitively; text per the dialect's collation. */
        eq(column, a, b) {
            const x = norm(a);
            if (x === null) return false;
            if (UUID_COLUMNS.has(column) && isUUID(x) && isUUID(b)) return x.toLowerCase() === b.toLowerCase();
            return caseInsensitive ? x.toLowerCase() === b.toLowerCase() : x === b;
        },
        /** `LOWER(col) = 'v'`: the column folded explicitly, then compared under the dialect's collation. */
        eqLower(a, b) {
            const x = norm(a);
            if (x === null) return false;
            const folded = x.toLowerCase();
            return caseInsensitive ? folded === b.toLowerCase() : folded === b;
        },
        /** `col LIKE 'pattern'` (`%` any run, `_` one character) under the dialect's collation. */
        like(a, pattern) {
            const x = norm(a);
            if (x === null) return false;
            const body = Array.from(pattern, (ch) => (ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))).join('');
            return new RegExp(`^${body}$`, caseInsensitive ? 'is' : 's').test(x);
        },
        compare(column, a, op, b) {
            if (column.startsWith('__mj_')) {
                const x = ms(a);
                const y = Date.parse(b);
                return op === '>=' ? x >= y : op === '<=' ? x <= y : op === '<' ? x < y : x > y;
            }
            const x = String(a ?? '').toLowerCase();
            return op === '>' ? x > b.toLowerCase() : op === '>=' ? x >= b.toLowerCase() : op === '<' ? x < b.toLowerCase() : x <= b.toLowerCase();
        },
    };
}

/** Evaluates the filter dialect the check and the enrollment modules emit. */
function evaluate(row, filter, cmp) {
    const text = filter.trim();
    if (!text) return true;
    const ors = splitTopLevel(text, 'OR');
    if (ors.length > 1) return ors.some((part) => evaluate(row, part, cmp));
    const ands = splitTopLevel(text, 'AND');
    if (ands.length > 1) return ands.every((part) => evaluate(row, part, cmp));
    if (text.startsWith('(') && text.endsWith(')')) return evaluate(row, text.slice(1, -1), cmp);
    let m = text.match(/^1\s*=\s*([01])$/);
    if (m) return m[1] === '1';
    m = text.match(/^LOWER\(\[?(\w+)\]?\)\s+IN\s+\((.*)\)$/i);
    if (m) return unquoteList(m[2]).some((v) => cmp.eqLower(row[m[1]], v));
    m = text.match(/^LOWER\(\[?(\w+)\]?\)\s*=\s*'((?:[^']|'')*)'$/i);
    if (m) return cmp.eqLower(row[m[1]], m[2].replace(/''/g, "'"));
    m = text.match(/^\[?(\w+)\]?\s+NOT\s+IN\s+\((.*)\)$/i);
    if (m) return !unquoteList(m[2]).some((v) => cmp.eq(m[1], row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s+IN\s+\((.*)\)$/i);
    if (m) return unquoteList(m[2]).some((v) => cmp.eq(m[1], row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s+IS\s+NULL$/i);
    if (m) return row[m[1]] === null || row[m[1]] === undefined;
    m = text.match(/^\[?(\w+)\]?\s+IS\s+NOT\s+NULL$/i);
    if (m) return row[m[1]] !== null && row[m[1]] !== undefined;
    m = text.match(/^\[?(\w+)\]?\s+(NOT\s+)?LIKE\s+'((?:[^']|'')*)'$/i);
    if (m) return cmp.like(row[m[1]], m[3].replace(/''/g, "'")) !== Boolean(m[2]);
    m = text.match(/^\[?(\w+)\]?\s*(>=|<=|>|<)\s*'([^']*)'$/);
    if (m) return cmp.compare(m[1], row[m[1]], m[2], m[3]);
    m = text.match(/^\[?(\w+)\]?\s*=\s*'((?:[^']|'')*)'$/);
    if (m) return cmp.eq(m[1], row[m[1]], m[2].replace(/''/g, "'"));
    throw new Error(`In-memory world cannot evaluate: ${text}`);
}

/**
 * In-memory provider standing in for SQL Server / PostgreSQL.
 *
 * - `rowFilters`: the row-level security filters in its metadata (API-key bindings resolve to them).
 * - `refusePark`: the park procedure refuses every task (as a lost race / non-Pending row would),
 *   proving the check depends on the DURABLE park and not on the frame alone.
 */
function createWorld({ platformKey, rowFilters = [STEP_PLACED_RLS_FILTER], refusePark = false }) {
    const upperIds = platformKey === 'sqlserver';
    const cmp = makeComparer(platformKey === 'sqlserver');
    const newId = () => (upperIds ? randomUUID().toUpperCase() : randomUUID());
    const tables = new Map();
    const table = (name) => {
        if (!tables.has(name)) tables.set(name, []);
        return tables.get(name);
    };
    table('MJ: AI Agent Types').push({ ID: FLOW_TYPE_ID, Name: 'Flow' });
    table('MJ: Task Types').push({ ID: WORKFLOW_TASK_TYPE_ID, Name: 'AI Workflow', __mj_CreatedAt: new Date(0) });

    const uniqueViolation = (name, state) => {
        if (name !== 'MJ: Workflow Enrollments') return null;
        const clash = table(name).find((r) =>
            !cmp.eq('ID', r.ID, state.ID) && cmp.eq('AgentID', r.AgentID, state.AgentID) && cmp.eq('SubjectEntityID', r.SubjectEntityID, state.SubjectEntityID) &&
            cmp.eq('SubjectRecordID', r.SubjectRecordID, state.SubjectRecordID) && cmp.eq('ReenrollmentKey', r.ReenrollmentKey, state.ReenrollmentKey));
        if (!clash) return null;
        return platformKey === 'sqlserver'
            ? "Violation of UNIQUE KEY constraint 'UQ_WorkflowEnrollment_Dedup'."
            : 'duplicate key value violates unique constraint "UQ_WorkflowEnrollment_Dedup"';
    };

    /** Raises the BaseEntity save event a real entity raises, for the post-save goal-exit listener. */
    const raiseEngagementCreated = (state) => {
        const engagement = Object.create(MJEngagementEventEntity.prototype);
        for (const field of ['ID', 'EventType', 'PrincipalEntityID', 'PrincipalRecordID', 'SourceEntityID', 'SourceRecordID', 'VisitorID', 'IsMachineEvent']) {
            Object.defineProperty(engagement, field, { value: state[field] ?? null, enumerable: true });
        }
        // Every BaseEngine subscriber keys the event by its entity name, as it does for a real entity.
        Object.defineProperty(engagement, 'EntityInfo', { value: { Name: 'MJ: Engagement Events' } });
        const event = new BaseEntityEvent();
        event.type = 'save';
        event.saveSubType = 'create';
        event.baseEntity = engagement;
        event.provider = null;
        MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: event, component: engagement });
    };

    class Record {
        constructor(entityName, row = {}) {
            Object.defineProperty(this, '__entity', { value: entityName });
            Object.defineProperty(this, '__snapshot', { value: '', writable: true });
            Object.defineProperty(this, 'LatestResult', { value: null, writable: true });
            Object.assign(this, row);
            this.__snapshot = JSON.stringify(this);
        }
        get ConfigurationObject() {
            return this.Configuration ? JSON.parse(this.Configuration) : null;
        }
        get Dirty() {
            return JSON.stringify(this) !== this.__snapshot;
        }
        NewRecord() {
            this.ID = newId();
        }
        async Load(id) {
            const found = table(this.__entity).find((r) => cmp.eq('ID', r.ID, id));
            if (!found) return false;
            Object.assign(this, found);
            this.__snapshot = JSON.stringify(this);
            return true;
        }
        async Save() {
            const rows = table(this.__entity);
            const state = { ...this };
            const violation = uniqueViolation(this.__entity, state);
            if (violation) {
                this.LatestResult = { CompleteMessage: violation };
                return false;
            }
            const idx = rows.findIndex((r) => cmp.eq('ID', r.ID, state.ID));
            const now = new Date();
            if (idx >= 0) rows[idx] = { ...rows[idx], ...state, __mj_UpdatedAt: now };
            else rows.push({ __mj_CreatedAt: now, ...state, __mj_UpdatedAt: now });
            this.__snapshot = JSON.stringify(this);
            if (idx < 0 && this.__entity === 'MJ: Engagement Events') raiseEngagementCreated(state);
            return true;
        }
        async Delete() {
            const rows = table(this.__entity);
            const idx = rows.findIndex((r) => cmp.eq('ID', r.ID, this.ID));
            if (idx >= 0) rows.splice(idx, 1);
            return true;
        }
    }

    /** One stable entity double per name (a real provider's metadata objects are stable too). */
    const entities = new Map();
    const entityByName = (name) => {
        if (entities.has(name)) return entities.get(name);
        const info = {
            ID: ENTITY_IDS[name] ?? newId(),
            Name: name,
            SchemaName: '__mj',
            BaseView: 'vwWorkflowEnrollments',
            // A user with no roles is a restricted reader (exactly what a real role-less user is).
            GetUserPermisions: (user) => {
                const perms = new EntityUserPermissionInfo();
                const privileged = user?.Type?.trim().toLowerCase() === 'owner' || (user?.UserRoles?.length ?? 0) > 0;
                perms.CanRead = privileged;
                perms.CanCreate = privileged;
                perms.CanUpdate = privileged;
                perms.CanDelete = privileged;
                return perms;
            },
            GetDeniedReadFields: () => new Set(),
            GetEffectiveDeniedReadFields: () => new Set(),
            // The API-key layer of EntityInfo.GetEffectiveRowFilterWhereClause: every binding for this
            // entity + permission AND-composed; a binding whose filter is not in metadata matches nothing.
            GetEffectiveRowFilterWhereClause: (user, type = 'Read') => (user?.APIKeyRowFilters ?? [])
                .filter((b) => cmp.eq('EntityID', b.EntityID, info.ID) && b.PermissionType === type)
                .map((b) => {
                    const filter = rowFilters.find((f) => cmp.eq('ID', f.ID, b.FilterID));
                    return filter ? `(${filter.FilterText})` : '(1=0)';
                })
                .join(' AND '),
        };
        entities.set(name, info);
        return info;
    };

    const project = (row, fields) => (fields ? Object.fromEntries(fields.map((f) => [f, row[f] ?? null])) : { ...row });
    /** A provider read: the caller's filter AND the caller's effective row filter, as every real read applies it. */
    const runView = async (params, user) => {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        const rowFilter = entityByName(params.EntityName).GetEffectiveRowFilterWhereClause(user, 'Read', '');
        let rows = table(params.EntityName).filter((r) => evaluate(r, filter, cmp) && evaluate(r, rowFilter, cmp));
        const orderBy = typeof params.OrderBy === 'string' ? params.OrderBy : '';
        if (orderBy.startsWith('__mj_UpdatedAt')) {
            rows = rows.slice().sort((a, b) => a.__mj_UpdatedAt - b.__mj_UpdatedAt || String(a.ID).toLowerCase().localeCompare(String(b.ID).toLowerCase()));
        } else if (orderBy.startsWith('ID')) {
            rows = rows.slice().sort((a, b) => String(a.ID).toLowerCase().localeCompare(String(b.ID).toLowerCase()));
        }
        if (params.MaxRows > 0) rows = rows.slice(0, params.MaxRows);
        const results = params.ResultType === 'entity_object'
            ? rows.map((r) => new Record(params.EntityName, { ...r }))
            : rows.map((r) => project(r, params.Fields));
        return { Success: true, Results: results, ErrorMessage: '' };
    };

    /** `spTaskGraphMarkWaiting`, with the procedure's guard: Pending, unclaimed, a parkable step type. */
    const markWaiting = ([taskID, marker, dueAt, correlationKey, payloadAtStart, inputTainted]) => {
        const row = table('MJ: Tasks').find((t) => cmp.eq('ID', t.ID, taskID));
        if (refusePark || !row || row.Status !== 'Pending' || row.ClaimedBy != null || !PARKABLE_STEP_TYPES.has(row.StepType)) return [{ AffectedRows: 0 }];
        const config = row.Configuration ? JSON.parse(row.Configuration) : {};
        let start;
        try {
            start = payloadAtStart ? JSON.parse(payloadAtStart) : undefined;
        } catch {
            start = undefined;
        }
        config.runtime = { ...(config.runtime ?? {}), ...(start !== undefined ? { payloadAtStart: start } : {}), isInputTainted: inputTainted ?? true };
        Object.assign(row, {
            ClaimedBy: marker,
            StartedAt: row.StartedAt ?? new Date(),
            DueAt: dueAt ?? row.DueAt ?? null,
            CorrelationKey: correlationKey ?? row.CorrelationKey ?? null,
            Configuration: JSON.stringify(config),
            __mj_UpdatedAt: new Date(),
        });
        return [{ AffectedRows: 1 }];
    };

    const quote = (name) => (platformKey === 'sqlserver' ? `[${name}]` : `"${name}"`);
    const provider = {
        PlatformKey: platformKey,
        CurrentUser: null,
        MJCoreSchemaName: '__mj',
        Tables: tables,
        RowLevelSecurityFilters: rowFilters,
        EntityByName: entityByName,
        QuoteIdentifier: quote,
        QuoteSchemaAndView: (schema, view) => `${quote(schema)}.${quote(view)}`,
        BuildParameterPlaceholder: (i) => (platformKey === 'sqlserver' ? `@p${i}` : `$${i + 1}`),
        Dialect: {
            ProcedureCallSyntax: (schema, proc, placeholders) => (platformKey === 'sqlserver'
                ? `EXEC ${quote(schema)}.${quote(proc)} ${placeholders.join(', ')}`
                : `SELECT * FROM ${quote(schema)}.${quote(proc)}(${placeholders.join(', ')})`),
        },
        /** The only statement the world runs: the dispatcher's guarded park. Anything else fails loudly. */
        async ExecuteSQL(sql, params = []) {
            if (/\bspTaskGraphMarkWaiting\b/.test(sql)) return markWaiting(params);
            throw new Error(`In-memory world cannot execute: ${sql}`);
        },
        async GetEntityObject(entityName) {
            return new Record(entityName);
        },
        RunView: runView,
        async RunViews(all, user) {
            return Promise.all(all.map((params) => runView(params, user)));
        },
    };

    /**
     * Test graph starter: a root task plus one task per agent step, shaped like the Flow compiler's
     * rows — the step's `StepType`, and `Configuration` carrying `stepId` plus the node config
     * (`wait` / `external`) the dispatcher reads when it reaches the step.
     */
    const nodeConfig = (step) => {
        const authored = step.Configuration ? JSON.parse(step.Configuration) : {};
        if (step.StepType === 'Wait') return { wait: { durationSeconds: authored.durationSeconds } };
        if (step.StepType === 'External') return { external: { domain: authored.domain } };
        return {};
    };
    const graphStarter = {
        async StartEnrollmentGraph({ Enrollment }) {
            const rootID = newId();
            table('MJ: Tasks').push({ ID: rootID, ParentID: null, TypeID: WORKFLOW_TASK_TYPE_ID, Name: 'Journey', Status: 'In Progress', StepType: null, ClaimedBy: null, Configuration: null, StartedAt: new Date(), CompletedAt: null, DueAt: null, CorrelationKey: null });
            for (const step of table('MJ: AI Agent Steps').filter((s) => cmp.eq('AgentID', s.AgentID, Enrollment.AgentID))) {
                table('MJ: Tasks').push({
                    ID: newId(), ParentID: rootID, Name: `${step.Name} (task)`, Status: 'Pending', StepType: step.StepType, ClaimedBy: null,
                    Configuration: JSON.stringify({ stepId: step.ID, ...nodeConfig(step) }), StartedAt: null, CompletedAt: null, DueAt: null, CorrelationKey: null,
                });
            }
            return { Success: true, RootTaskID: rootID };
        },
    };
    /** Test canceller: cancels every non-terminal child and the root, as TaskGraphService.Cancel does. */
    const graphCanceller = {
        async CancelEnrollmentGraph(rootTaskID) {
            for (const t of table('MJ: Tasks')) {
                const inGraph = cmp.eq('ParentID', t.ParentID, rootTaskID) || cmp.eq('ID', t.ID, rootTaskID);
                if (inGraph && (t.Status === 'Pending' || t.Status === 'In Progress')) {
                    t.Status = 'Cancelled';
                    t.CompletedAt = new Date();
                }
            }
            return { Success: true };
        },
    };
    return { provider, graphStarter, graphCanceller, table };
}

function ownerUser() {
    return new UserInfo(null, {
        ID: randomUUID(),
        Name: 'Slice6 Owner',
        Email: 'slice6-owner@example.org',
        Type: 'Owner',
        IsActive: true,
        UserRoles: [],
    });
}

function runAgainst(world, overrides = {}) {
    return runWorkflowEnrollmentSlice6DbCheck(world.provider, {
        User: ownerUser(),
        GraphStarter: world.graphStarter,
        GraphCanceller: world.graphCanceller,
        ...overrides,
    });
}

function assertCleanedUp(world) {
    for (const name of SEEDED_ENTITIES) {
        assert.equal(world.table(name).length, 0, `${name} must be cleaned up`);
    }
}

describe('workflow-enrollment-slice6 check (in-memory, both dialect personalities)', () => {
    for (const platformKey of ['sqlserver', 'postgresql']) {
        it(`passes every Slice 6 assertion and cleans up after itself on ${platformKey}`, async () => {
            const world = createWorld({ platformKey });
            const report = await runAgainst(world);
            assert.equal(report.passed, true);
            assert.equal(report.platform, platformKey);
            assert.deepEqual(report.assertions, FULL_RUN_ASSERTIONS);
            assert.deepEqual(report.skipped, []);
            assertCleanedUp(world);
        });
    }

    it('keeps the PostgreSQL personality strict: only uuid-typed columns compare case-insensitively', () => {
        const upper = 'D3000000-0000-4000-8000-0000000000AB';
        const pg = makeComparer(false);
        const mssql = makeComparer(true);
        assert.equal(pg.eq('AgentID', upper, upper.toLowerCase()), true);
        assert.equal(pg.eq('SubjectRecordID', upper, upper.toLowerCase()), false, 'a UUID-shaped TEXT key is case-sensitive on PostgreSQL');
        assert.equal(pg.eq('RecordID', 'acct-ABC', 'acct-abc'), false);
        assert.equal(mssql.eq('SubjectRecordID', upper, upper.toLowerCase()), true);
    });

    it('folds case ONLY through LOWER(col), and implements IS NOT NULL, LIKE and 1=0 per dialect', () => {
        const legacy = { SubjectRecordID: 'AaAaAAAA-0000-4000-8000-00000000BEEF', ExitReason: 'Converted (graph cancellation pending)', CurrentStepName: null };
        const canonical = legacy.SubjectRecordID.toLowerCase();
        const pg = makeComparer(false);
        const mssql = makeComparer(true);

        // The exact predicate misses a legacy spelling on PostgreSQL; LOWER() finds it on both.
        assert.equal(evaluate(legacy, `SubjectRecordID = '${canonical}'`, pg), false);
        assert.equal(evaluate(legacy, `SubjectRecordID = '${canonical}'`, mssql), true);
        for (const cmp of [pg, mssql]) {
            assert.equal(evaluate(legacy, `LOWER(SubjectRecordID) = '${canonical}'`, cmp), true);
            assert.equal(evaluate(legacy, `LOWER(SubjectRecordID) IN ('${randomUUID()}','${canonical}')`, cmp), true);
            assert.equal(evaluate(legacy, `(LOWER(SubjectRecordID) IN ('${randomUUID()}') OR SubjectRecordID IN ('acct-1','${legacy.SubjectRecordID}'))`, cmp), true);
            assert.equal(evaluate(legacy, '1=0', cmp), false);
            assert.equal(evaluate(legacy, 'ExitReason IS NOT NULL', cmp), true);
            assert.equal(evaluate(legacy, 'CurrentStepName IS NOT NULL', cmp), false);
            assert.equal(evaluate(legacy, "ExitReason LIKE '% (graph cancellation pending)'", cmp), true);
            assert.equal(evaluate(legacy, "ExitReason LIKE 'Converted%'", cmp), true);
            assert.equal(evaluate(legacy, "ExitReason LIKE '%cancellation%'", cmp), true);
            assert.equal(evaluate(legacy, "ExitReason LIKE 'pending%'", cmp), false);
        }
        // LOWER() folds the column, not the literal: an upper-case literal never matches on PostgreSQL.
        assert.equal(evaluate(legacy, `LOWER(SubjectRecordID) = '${legacy.SubjectRecordID}'`, pg), false);
        // LIKE is case-sensitive on PostgreSQL, case-insensitive under SQL Server's CI collation.
        assert.equal(evaluate(legacy, "ExitReason LIKE '% (GRAPH CANCELLATION PENDING)'", pg), false);
        assert.equal(evaluate(legacy, "ExitReason LIKE '% (GRAPH CANCELLATION PENDING)'", mssql), true);
        assert.throws(() => evaluate(legacy, 'SubjectRecordID ILIKE \'x\'', pg), /cannot evaluate/);
    });

    it('fails loudly (and still cleans up) when the goal exit cannot cancel the journey graph', async () => {
        const world = createWorld({ platformKey: 'sqlserver' });
        const brokenCanceller = { async CancelEnrollmentGraph() { return { Success: false, ErrorMessage: 'cancel refused' }; } };
        await assert.rejects(runAgainst(world, { GraphCanceller: brokenCanceller }), /cancel refused|Failures/);
        assert.equal(world.table('MJ: Workflow Enrollments').length, 0);
    });

    it('fails (and still cleans up) when the dispatcher park write does not land — a frame alone proves nothing', async () => {
        const world = createWorld({ platformKey: 'postgresql', refusePark: true });
        await assert.rejects(runAgainst(world), /reachWaitingStep must durably park task .* exactly one TaskWaiting frame \(got 0\)/);
        assertCleanedUp(world);
    });

    it('M9: FAILS when the production publisher adapter is broken (it is exercised, not substituted)', async () => {
        const world = createWorld({ platformKey: 'postgresql' });
        await withBroken(WorkQueueTaskGraphPublisherAdapter.prototype, 'Publish', async () => {
            throw new Error('adapter broken on purpose');
        }, async () => {
            await assert.rejects(runAgainst(world), /EnrollAudience through the production adapter/);
        });
        assertCleanedUp(world);
    });

    it('M9: FAILS when the dispatcher parks but never emits its TaskWaiting frame (the frame is not fabricated)', async () => {
        const world = createWorld({ platformKey: 'sqlserver' });
        await withBroken(TaskGraphDispatcher.prototype, 'emit', () => undefined, async () => {
            await assert.rejects(runAgainst(world), /exactly one TaskWaiting frame \(got 0\)/);
        });
        assertCleanedUp(world);
    });

    it('M9: FAILS when the dispatcher\'s reachWaitingStep itself is broken', async () => {
        const world = createWorld({ platformKey: 'postgresql' });
        await withBroken(TaskGraphDispatcher.prototype, 'reachWaitingStep', async () => {
            throw new Error('reachWaitingStep broken on purpose');
        }, async () => {
            await assert.rejects(runAgainst(world), /reachWaitingStep broken on purpose/);
        });
        assertCleanedUp(world);
    });

    it('reports the row-filter governance assertion as SKIPPED, never silently passed, when no filter qualifies', async () => {
        const world = createWorld({ platformKey: 'postgresql', rowFilters: [] });
        const report = await runAgainst(world);
        assert.equal(report.assertions.includes('funnel-row-filter-governance'), false);
        assert.deepEqual(report.skipped.map((s) => s.Assertion), ['funnel-row-filter-governance']);
        assert.match(report.skipped[0].Reason, /no MJ: Row Level Security Filters/);
        assertCleanedUp(world);
    });
});
