/**
 * Unit harness for workflow-enrollment-slice6.check.mjs: drives the SAME check against an in-memory
 * world on both dialect personalities, so the check's own logic is proven before it ever meets a
 * database:
 *   - SQL Server: upper-case UUIDs, every text comparison case-insensitive (CI collation).
 *   - PostgreSQL: lower-case UUIDs; ONLY uuid-typed columns compare case-insensitively — text columns
 *     (`SubjectRecordID`, `RecordID`, keys, names) compare EXACTLY, as PostgreSQL does. A UUID-shaped
 *     value stored in a text column is case-sensitive here too, so a missing canonicalization fails.
 *
 * Saves of `MJ: Engagement Events` raise the same `BaseEntity` save event a real entity raises, so the
 * check's production post-save goal-exit listener is exercised end to end.
 *
 *   node --test packages/IntegrationTests/checks/workflow-enrollment-slice6.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BaseEntity, BaseEntityEvent, EntityUserPermissionInfo, UserInfo } from '../../MJCore/dist/index.js';
import { MJEngagementEventEntity } from '../../MJCoreEntities/dist/index.js';
import { MJEventType, MJGlobal } from '../../MJGlobal/dist/index.js';
import { runWorkflowEnrollmentSlice6DbCheck } from './workflow-enrollment-slice6.check.mjs';

const ENTITY_IDS = {
    'MJ: Users': 'E6000000-0000-4000-8000-000000000001',
    'MJ: Workflow Enrollments': 'E6000000-0000-4000-8000-000000000002',
};
const FLOW_TYPE_ID = 'E6000000-0000-4000-8000-0000000000F1';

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
        compare(column, a, op, b) {
            if (column.startsWith('__mj_')) {
                const x = ms(a);
                const y = Date.parse(b);
                return op === '>=' ? x >= y : op === '<=' ? x <= y : x > y;
            }
            const x = String(a ?? '').toLowerCase();
            return op === '>' ? x > b.toLowerCase() : op === '>=' ? x >= b.toLowerCase() : x <= b.toLowerCase();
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
    let m = text.match(/^\[?(\w+)\]?\s+NOT\s+IN\s+\((.*)\)$/i);
    if (m) return !unquoteList(m[2]).some((v) => cmp.eq(m[1], row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s+IN\s+\((.*)\)$/i);
    if (m) return unquoteList(m[2]).some((v) => cmp.eq(m[1], row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s+IS\s+NULL$/i);
    if (m) return row[m[1]] === null || row[m[1]] === undefined;
    m = text.match(/^\[?(\w+)\]?\s*(>=|<=|>)\s*'([^']*)'$/);
    if (m) return cmp.compare(m[1], row[m[1]], m[2], m[3]);
    m = text.match(/^\[?(\w+)\]?\s*=\s*'((?:[^']|'')*)'$/);
    if (m) return cmp.eq(m[1], row[m[1]], m[2].replace(/''/g, "'"));
    throw new Error(`In-memory world cannot evaluate: ${text}`);
}

/** In-memory provider standing in for SQL Server / PostgreSQL. */
function createWorld({ platformKey }) {
    const upperIds = platformKey === 'sqlserver';
    const cmp = makeComparer(platformKey === 'sqlserver');
    const newId = () => (upperIds ? randomUUID().toUpperCase() : randomUUID());
    const tables = new Map();
    const table = (name) => {
        if (!tables.has(name)) tables.set(name, []);
        return tables.get(name);
    };
    table('MJ: AI Agent Types').push({ ID: FLOW_TYPE_ID, Name: 'Flow' });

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

    const project = (row, fields) => (fields ? Object.fromEntries(fields.map((f) => [f, row[f] ?? null])) : { ...row });
    const runView = async (params) => {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        let rows = table(params.EntityName).filter((r) => evaluate(r, filter, cmp));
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

    const provider = {
        PlatformKey: platformKey,
        CurrentUser: null,
        Tables: tables,
        EntityByName(name) {
            return {
                ID: ENTITY_IDS[name] ?? newId(),
                Name: name,
                SchemaName: '__mj',
                BaseView: 'vwWorkflowEnrollments',
                // A user with no roles is a restricted reader (exactly what a real role-less user is).
                GetUserPermisions: (user) => {
                    const info = new EntityUserPermissionInfo();
                    const privileged = user?.Type?.trim().toLowerCase() === 'owner' || (user?.UserRoles?.length ?? 0) > 0;
                    info.CanRead = privileged;
                    info.CanCreate = privileged;
                    info.CanUpdate = privileged;
                    info.CanDelete = privileged;
                    return info;
                },
                GetDeniedReadFields: () => new Set(),
                GetEffectiveRowFilterWhereClause: () => '',
            };
        },
        async GetEntityObject(entityName) {
            return new Record(entityName);
        },
        RunView: runView,
        async RunViews(all) {
            return Promise.all(all.map(runView));
        },
    };

    /** Test graph starter: writes a root task plus one task per agent step, keyed by stepId. */
    const graphStarter = {
        async StartEnrollmentGraph({ Enrollment }) {
            const rootID = newId();
            table('MJ: Tasks').push({ ID: rootID, ParentID: null, Name: 'Journey', Status: 'In Progress', ClaimedBy: null, Configuration: null, StartedAt: new Date() });
            for (const step of table('MJ: AI Agent Steps').filter((s) => cmp.eq('AgentID', s.AgentID, Enrollment.AgentID))) {
                table('MJ: Tasks').push({ ID: newId(), ParentID: rootID, Name: `${step.Name} (task)`, Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: step.ID }), StartedAt: null });
            }
            return { Success: true, RootTaskID: rootID };
        },
    };
    /** Test canceller: cancels every non-terminal child, as TaskGraphService.Cancel does. */
    const graphCanceller = {
        async CancelEnrollmentGraph(rootTaskID) {
            for (const t of table('MJ: Tasks')) {
                if (cmp.eq('ParentID', t.ParentID, rootTaskID) && (t.Status === 'Pending' || t.Status === 'In Progress')) t.Status = 'Cancelled';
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

describe('workflow-enrollment-slice6 check (in-memory, both dialect personalities)', () => {
    for (const platformKey of ['sqlserver', 'postgresql']) {
        it(`passes every Slice 6 assertion and cleans up after itself on ${platformKey}`, async () => {
            const world = createWorld({ platformKey });
            const report = await runWorkflowEnrollmentSlice6DbCheck(world.provider, {
                User: ownerUser(),
                GraphStarter: world.graphStarter,
                GraphCanceller: world.graphCanceller,
            });
            assert.equal(report.passed, true);
            assert.equal(report.platform, platformKey);
            assert.deepEqual(report.assertions, [
                'chunked-workflow-enroll-dispatch-and-once-dedup',
                'list-delta-auto-enroll-without-duplicates',
                'live-step-sync-waiting-on-compiled-flow-step',
                'goal-exit-sets-exited-goal-and-cancels-waits',
                'funnel-counts-view-fallback',
            ]);
            for (const name of ['MJ: Workflow Enrollments', 'MJ: AI Agents', 'MJ: AI Agent Steps', 'MJ: Lists', 'MJ: List Details', 'MJ: Engagement Events', 'MJ: Tasks']) {
                assert.equal(world.table(name).length, 0, `${name} must be cleaned up`);
            }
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

    it('fails loudly (and still cleans up) when the goal exit cannot cancel the journey graph', async () => {
        const world = createWorld({ platformKey: 'sqlserver' });
        const brokenCanceller = { async CancelEnrollmentGraph() { return { Success: false, ErrorMessage: 'cancel refused' }; } };
        await assert.rejects(
            runWorkflowEnrollmentSlice6DbCheck(world.provider, { User: ownerUser(), GraphStarter: world.graphStarter, GraphCanceller: brokenCanceller }),
            /cancel refused|Failures/,
        );
        assert.equal(world.table('MJ: Workflow Enrollments').length, 0);
    });
});
