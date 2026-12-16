/**
 * Unit harness for workflow-enrollment-slice6.check.mjs: drives the SAME check against an in-memory
 * world on both dialect personalities (SQL Server upper-case UUIDs + case-insensitive keys,
 * PostgreSQL lower-case UUIDs), so the check's own logic is proven before it ever meets a database.
 *
 *   node --test packages/IntegrationTests/checks/workflow-enrollment-slice6.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { UserInfo } from '../../MJCore/dist/index.js';
import { runWorkflowEnrollmentSlice6DbCheck } from './workflow-enrollment-slice6.check.mjs';

const ENTITY_IDS = {
    'MJ: Users': 'E6000000-0000-4000-8000-000000000001',
    'MJ: Workflow Enrollments': 'E6000000-0000-4000-8000-000000000002',
};
const FLOW_TYPE_ID = 'E6000000-0000-4000-8000-0000000000F1';

const isUUID = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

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
    return {
        eq(a, b) {
            const x = norm(a);
            if (x === null) return false;
            if (isUUID(x) && isUUID(b)) return x.toLowerCase() === b.toLowerCase();
            return caseInsensitive ? x.toLowerCase() === b.toLowerCase() : x === b;
        },
        gte(a, b) {
            const x = a instanceof Date ? a.getTime() : Date.parse(String(a));
            return x >= Date.parse(b);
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
    if (m) return !unquoteList(m[2]).some((v) => cmp.eq(row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s+IN\s+\((.*)\)$/i);
    if (m) return unquoteList(m[2]).some((v) => cmp.eq(row[m[1]], v));
    m = text.match(/^\[?(\w+)\]?\s*>=\s*'([^']*)'$/);
    if (m) return cmp.gte(row[m[1]], m[2]);
    m = text.match(/^\[?(\w+)\]?\s*=\s*'((?:[^']|'')*)'$/);
    if (m) return cmp.eq(row[m[1]], m[2].replace(/''/g, "'"));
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
            !cmp.eq(r.ID, state.ID) && cmp.eq(r.AgentID, state.AgentID) && cmp.eq(r.SubjectEntityID, state.SubjectEntityID) &&
            r.SubjectRecordID.toLowerCase() === state.SubjectRecordID.toLowerCase() && r.ReenrollmentKey.toLowerCase() === state.ReenrollmentKey.toLowerCase());
        return clash ? "Violation of UNIQUE KEY constraint 'UQ_WorkflowEnrollment_Dedup'." : null;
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
            const found = table(this.__entity).find((r) => cmp.eq(r.ID, id));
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
            const idx = rows.findIndex((r) => cmp.eq(r.ID, state.ID));
            if (idx >= 0) rows[idx] = { ...rows[idx], ...state };
            else rows.push({ __mj_CreatedAt: new Date(), ...state });
            this.__snapshot = JSON.stringify(this);
            return true;
        }
        async Delete() {
            const rows = table(this.__entity);
            const idx = rows.findIndex((r) => cmp.eq(r.ID, this.ID));
            if (idx >= 0) rows.splice(idx, 1);
            return true;
        }
    }

    const project = (row, fields) => (fields ? Object.fromEntries(fields.map((f) => [f, row[f] ?? null])) : { ...row });
    const runView = async (params) => {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        let rows = table(params.EntityName).filter((r) => evaluate(r, filter, cmp));
        if (params.OrderBy?.startsWith('__mj_CreatedAt')) {
            rows = rows.slice().sort((a, b) => a.__mj_CreatedAt - b.__mj_CreatedAt || String(a.ID).localeCompare(String(b.ID)));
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
                GetUserPermisions: () => ({ CanRead: true }),
                GetUserRowLevelSecurityWhereClause: () => '',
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
            for (const step of table('MJ: AI Agent Steps').filter((s) => cmp.eq(s.AgentID, Enrollment.AgentID))) {
                table('MJ: Tasks').push({ ID: newId(), ParentID: rootID, Name: `${step.Name} (task)`, Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: step.ID }), StartedAt: null });
            }
            return { Success: true, RootTaskID: rootID };
        },
    };
    /** Test canceller: cancels every non-terminal child, as TaskGraphService.Cancel does. */
    const graphCanceller = {
        async CancelEnrollmentGraph(rootTaskID) {
            for (const t of table('MJ: Tasks')) {
                if (cmp.eq(t.ParentID, rootTaskID) && (t.Status === 'Pending' || t.Status === 'In Progress')) t.Status = 'Cancelled';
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
