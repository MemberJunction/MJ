import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Metadata, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { VISITORS_ENGAGEMENT_WORLD } from '../world/visitors-engagement-world.mjs';
import {
    buildVisitorWorldEntityInfos,
    runVisitorEngagementLifecycleCheck,
    runVisitorEngagementLifecycleDbCheck,
} from './visitors-engagement-lifecycle.check.mjs';

function evaluateClause(row, clause) {
    const trimmed = clause.trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
        const inner = trimmed.slice(1, -1).trim();
        const orBranches = [];
        let depth = 0;
        let start = 0;
        const upper = inner.toUpperCase();
        for (let i = 0; i < inner.length; i++) {
            if (inner[i] === '(') depth++;
            else if (inner[i] === ')') depth = Math.max(0, depth - 1);
            else if (depth === 0 && upper.slice(i, i + 4) === ' OR ') {
                orBranches.push(inner.slice(start, i));
                i += 3;
                start = i + 1;
            }
        }
        orBranches.push(inner.slice(start));
        if (orBranches.length > 1) {
            return orBranches.some((branch) => evaluateFilter(row, branch));
        }
        return evaluateFilter(row, inner);
    }
    const isNullMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IS\s+NULL$/i);
    if (isNullMatch) return row[isNullMatch[1]] == null;

    const inMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i);
    if (inMatch) {
        const values = inMatch[2]
            .split(',')
            .map((v) => v.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
        return values.includes(String(row[inMatch[1]] ?? '').toLowerCase());
    }

    const neqMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*!=\s*'((?:''|[^'])*)'$/i);
    if (neqMatch) {
        return String(row[neqMatch[1]] ?? '').toLowerCase() !== neqMatch[2].replace(/''/g, "'").toLowerCase();
    }

    const eqStr = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*'((?:''|[^'])*)'$/i);
    if (eqStr) {
        return String(row[eqStr[1]] ?? '').toLowerCase() === eqStr[2].replace(/''/g, "'").toLowerCase();
    }

    const eqNum = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i);
    if (eqNum) {
        const raw = row[eqNum[1]];
        const actual = typeof raw === 'boolean' ? (raw ? 1 : 0) : Number(raw ?? 0);
        return actual === Number(eqNum[2]);
    }
    return true;
}

function evaluateFilter(row, filter) {
    if (!filter || !filter.trim()) return true;
    const parts = [];
    let depth = 0;
    let start = 0;
    const upper = filter.toUpperCase();
    for (let i = 0; i < filter.length; i++) {
        if (filter[i] === '(') depth++;
        else if (filter[i] === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && upper.slice(i, i + 5) === ' AND ') {
            parts.push(filter.slice(start, i));
            i += 4;
            start = i + 1;
        }
    }
    parts.push(filter.slice(start));
    return parts.every((p) => evaluateClause(row, p));
}

function createVisitorWorldProvider(platformKey = 'sqlserver') {
    const entities = buildVisitorWorldEntityInfos();
    const formatUuid = (id) => (platformKey === 'sqlserver' ? id.toUpperCase() : id.toLowerCase());
    const tables = {
        'MJ: Users': VISITORS_ENGAGEMENT_WORLD.users.map((u) => ({ ...u, ID: formatUuid(u.ID) })),
        'MJ: Jurisdictions': VISITORS_ENGAGEMENT_WORLD.jurisdictions.map((j) => ({ ...j, ID: formatUuid(j.ID) })),
        'MJ: Public Endpoints': VISITORS_ENGAGEMENT_WORLD.publicEndpoints.map((e) => ({ ...e, ID: formatUuid(e.ID) })),
        'MJ: Conversations': VISITORS_ENGAGEMENT_WORLD.widgetConversations.map((c) => ({ ...c, ID: formatUuid(c.ID) })),
        'MJ: AI Agent Notes': VISITORS_ENGAGEMENT_WORLD.widgetNotes.map((n) => ({ ...n, ID: formatUuid(n.ID) })),
        'MJ: Visitors': [],
        'MJ: Engagement Events': [],
    };

    const makeEntityProxy = (entityName, row) => {
        const state = { ...row };
        const entity = {
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                state.ID = formatUuid(randomUUID());
            },
            async Load(id) {
                const found = (tables[entityName] ?? []).find(
                    (r) => String(r.ID).toLowerCase() === String(id).toLowerCase(),
                );
                if (!found) return false;
                for (const key of Object.keys(state)) delete state[key];
                Object.assign(state, found);
                return true;
            },
            async Save() {
                const rows = tables[entityName] ?? [];
                if (!state.ID) state.ID = formatUuid(randomUUID());
                if (entityName === 'MJ: Visitors' && typeof state.VisitorKeyHash === 'string') {
                    const dup = rows.find(
                        (r) =>
                            String(r.ID).toLowerCase() !== String(state.ID).toLowerCase() &&
                            String(r.VisitorKeyHash ?? '').toLowerCase() === state.VisitorKeyHash.toLowerCase(),
                    );
                    if (dup) {
                        entity.LatestResult = { CompleteMessage: 'UQ_Visitor_VisitorKeyHash violation' };
                        return false;
                    }
                }
                const idx = rows.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) rows[idx] = { ...state };
                else rows.push({ ...state });
                tables[entityName] = rows;
                return true;
            },
            async Delete() {
                const rows = tables[entityName] ?? [];
                const idx = rows.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) rows.splice(idx, 1);
                return true;
            },
        };
        return new Proxy(entity, {
            get(target, prop) {
                if (prop in target) return target[prop];
                if (typeof prop === 'string' && prop.endsWith('Object')) {
                    const base = prop.slice(0, -6);
                    const raw = state[base];
                    return typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : raw ?? null;
                }
                return state[prop] ?? null;
            },
            set(target, prop, value) {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                if (typeof prop === 'string' && prop.endsWith('Object')) {
                    state[prop.slice(0, -6)] = value == null ? null : JSON.stringify(value);
                    return true;
                }
                state[prop] = value;
                return true;
            },
        });
    };

    return {
        Entities: entities,
        PlatformKey: platformKey,
        ProviderType: 'Database',
        SupportsEntityTransactions: true,
        CurrentUser: new UserInfo(null, {
            ID: formatUuid(VISITORS_ENGAGEMENT_WORLD.users[0].ID),
            Name: VISITORS_ENGAGEMENT_WORLD.users[0].Name,
            Email: VISITORS_ENGAGEMENT_WORLD.users[0].Email,
            Type: 'Owner',
            IsActive: true,
        }),
        EntityByName(name) {
            const norm = name.trim().toLowerCase();
            return entities.find((e) => e.Name.toLowerCase() === norm);
        },
        async BeginEntityTransaction() {
            return { IsNested: false, async Commit() {}, async Rollback() {} };
        },
        async GetEntityObject(entityName) {
            return makeEntityProxy(entityName, { ID: '' });
        },
        async RunView(params) {
            const rows = (tables[params.EntityName] ?? []).filter((r) => evaluateFilter(r, params.ExtraFilter));
            const sliced = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? sliced.map((r) => makeEntityProxy(params.EntityName, r))
                    : sliced.map((r) => ({ ...r }));
            return {
                Success: true,
                Results: results,
                RowCount: results.length,
                TotalRowCount: results.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        },
        async RunViews(paramsList) {
            return Promise.all(paramsList.map((p) => this.RunView(p)));
        },
    };
}

describe('Visitors & Engagement Events Cross-Stack Integration', () => {
    it('verifies anonymous visit -> enrichment isolation -> merge -> retroactive attribution -> bot filtering -> GDPR ForgetVisitor (SQL Server UUID casing)', async () => {
        const provider = createVisitorWorldProvider('sqlserver');
        const result = await runVisitorEngagementLifecycleCheck(provider);
        assert.equal(result.passed, true);
        assert.equal(result.platform, 'sqlserver');
        assert.equal(result.assertionsPassed, 13);
    });

    it('verifies identical end-to-end visitor & engagement lifecycle under PostgreSQL lowercase UUID casing', async () => {
        const provider = createVisitorWorldProvider('postgresql');
        const result = await runVisitorEngagementLifecycleCheck(provider);
        assert.equal(result.passed, true);
        assert.equal(result.platform, 'postgresql');
        assert.equal(result.assertionsPassed, 13);
    });

    it('verifies runVisitorEngagementLifecycleDbCheck(provider) end-to-end under SQL Server UUID casing', async () => {
        const provider = createVisitorWorldProvider('sqlserver');
        const prevProvider = Metadata.Provider;
        try {
            const result = await runVisitorEngagementLifecycleDbCheck(provider);
            assert.equal(result.passed, true);
            assert.equal(result.platform, 'sqlserver');
            assert.ok(result.assertionsPassed >= 11);
        } finally {
            if (prevProvider) {
                SetProvider(prevProvider);
            }
        }
    });

    it('verifies runVisitorEngagementLifecycleDbCheck(provider) end-to-end under PostgreSQL UUID casing', async () => {
        const provider = createVisitorWorldProvider('postgresql');
        const prevProvider = Metadata.Provider;
        try {
            const result = await runVisitorEngagementLifecycleDbCheck(provider);
            assert.equal(result.passed, true);
            assert.equal(result.platform, 'postgresql');
            assert.ok(result.assertionsPassed >= 11);
        } finally {
            if (prevProvider) {
                SetProvider(prevProvider);
            }
        }
    });
});
