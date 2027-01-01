import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { UserInfo } from '../../MJCore/dist/index.js';
import {
  SPLIT_TESTS_WORLD,
  countSeededSplitTestsWorldRecords,
} from '../world/split-tests-world.mjs';
import {
  buildSplitTestsWorldEntityInfos,
  runSplitTestsSlice4Check,
} from './split-tests-slice4.check.mjs';

function splitTopLevel(clause, keyword) {
  const parts = [];
  let depth = 0;
  let inQuotes = false;
  let start = 0;
  const upper = clause.toUpperCase();
  const token = ` ${keyword} `;
  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i];
    if (ch === "'" && clause[i + 1] !== "'") {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (depth === 0 && upper.startsWith(token, i)) {
        parts.push(clause.slice(start, i).trim());
        i += token.length - 1;
        start = i + 1;
      }
    }
  }
  const tail = clause.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function normalizeId(raw) {
  return raw.trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '');
}

function parseLit(raw) {
  const t = raw.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t === '1') return 1;
  if (t === '0') return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

function stripOuterParens(expr) {
  let trimmed = expr.trim();
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length - 1; i++) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function evalFilter(row, filter) {
  if (!filter || filter.trim().length === 0) return true;
  const trimmed = stripOuterParens(filter);
  const orParts = splitTopLevel(trimmed, 'OR');
  if (orParts.length > 1) return orParts.some((p) => evalFilter(row, p));
  const andParts = splitTopLevel(trimmed, 'AND');
  if (andParts.length > 1) return andParts.every((p) => evalFilter(row, p));

  const inMatch = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s+IN\s*\((.+)\)$/i);
  if (inMatch) {
    const field = normalizeId(inMatch[1]);
    const vals = inMatch[2].split(',').map((s) => parseLit(s));
    return vals.some((v) => String(row[field] ?? '').toLowerCase() === String(v).toLowerCase());
  }

  const eqMatch = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s*=\s*(.+)$/);
  if (eqMatch) {
    const field = normalizeId(eqMatch[1]);
    const expected = parseLit(eqMatch[2]);
    const actual = row[field];
    if (typeof actual === 'boolean') {
      if (expected === 1 || expected === '1' || expected === 'true') return actual === true;
      if (expected === 0 || expected === '0' || expected === 'false') return actual === false;
    }
    return String(actual ?? '').toLowerCase() === String(expected).toLowerCase();
  }
  return true;
}

function createSplitTestsWorldProvider() {
  const entities = buildSplitTestsWorldEntityInfos();
  const tables = new Map();
  for (const e of entities) {
    tables.set(e.Name, []);
  }

  tables.set('Organizations', SPLIT_TESTS_WORLD.organizations.map((r) => ({ ...r })));
  tables.set('People', SPLIT_TESTS_WORLD.people.map((r) => ({ ...r })));
  tables.set('MJ: Split Test Groups', [{ ...SPLIT_TESTS_WORLD.splitTestGroup }]);
  tables.set('MJ: Lists', [{ ...SPLIT_TESTS_WORLD.sourceList }]);
  tables.set(
    'MJ: List Details',
    SPLIT_TESTS_WORLD.people.map((person, idx) => ({
      ID: randomUUID(),
      ListID: SPLIT_TESTS_WORLD.sourceList.ID,
      RecordID: person.ID,
      Status: 'Active',
      Sequence: idx,
    })),
  );

  const makeProxy = (entityName, row) => {
    const state = { ...row };
    const entity = {
      LatestResult: { CompleteMessage: '' },
      NewRecord() {
        for (const key of Object.keys(state)) {
          delete state[key];
        }
        state.ID = randomUUID();
      },
      Get(field) {
        return state[field];
      },
      Set(field, val) {
        state[field] = val;
      },
      GetAll() {
        return { ...state };
      },
      async Load(id) {
        const rows = tables.get(entityName) ?? [];
        const found = rows.find((r) => String(r.ID ?? '').toLowerCase() === String(id).toLowerCase());
        if (!found) return false;
        Object.assign(state, found);
        return true;
      },
      async Save() {
        if (entityName === 'MJ: Split Test Assignments') {
          const hasEntity = state.EntityID !== null && state.EntityID !== undefined;
          const hasRecord = state.RecordID !== null && state.RecordID !== undefined;
          const hasVisitor = state.VisitorID !== null && state.VisitorID !== undefined;
          if (hasEntity !== hasRecord) {
            entity.LatestResult = { CompleteMessage: 'CHECK constraint violation: CK_SplitTestAssignment_EntityRecordPair' };
            return false;
          }
          if (!hasVisitor && !hasEntity) {
            entity.LatestResult = { CompleteMessage: 'CHECK constraint violation: CK_SplitTestAssignment_HasSubject' };
            return false;
          }
        }
        if (entityName === 'MJ: Engagement Events') {
          const hasPrincipalEntity = state.PrincipalEntityID !== null && state.PrincipalEntityID !== undefined;
          const hasPrincipalRecord = state.PrincipalRecordID !== null && state.PrincipalRecordID !== undefined;
          if (hasPrincipalEntity !== hasPrincipalRecord) {
            entity.LatestResult = { CompleteMessage: 'CHECK constraint violation: CK_EngagementEvent_PrincipalPair' };
            return false;
          }
        }
        const rows = tables.get(entityName) ?? [];
        tables.set(entityName, rows);
        if (!state.ID) state.ID = randomUUID();
        const idx = rows.findIndex((r) => String(r.ID ?? '').toLowerCase() === String(state.ID).toLowerCase());
        if (idx >= 0) rows[idx] = { ...state };
        else rows.push({ ...state });
        return true;
      },
      async Delete() {
        const rows = tables.get(entityName) ?? [];
        const idx = rows.findIndex((r) => String(r.ID ?? '').toLowerCase() === String(state.ID).toLowerCase());
        if (idx < 0) {
          entity.LatestResult = { CompleteMessage: `Record '${String(state.ID ?? '')}' not found in ${entityName}` };
          return false;
        }
        rows.splice(idx, 1);
        // Mirror BaseEntity._innerDelete() calling NewRecord(): clear all field state after a successful delete.
        for (const key of Object.keys(state)) {
          delete state[key];
        }
        return true;
      },
    };
    return new Proxy(entity, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop.endsWith('Object')) {
          const raw = state[prop.slice(0, -6)];
          return typeof raw === 'string' ? JSON.parse(raw) : (raw ?? null);
        }
        return state[prop];
      },
      set(target, prop, value) {
        if (prop in target) {
          target[prop] = value;
          return true;
        }
        state[prop] = value;
        return true;
      },
    });
  };

  const runViewSingle = async (params) => {
    const rows = tables.get(params.EntityName) ?? [];
    let matched = rows.filter((r) => evalFilter(r, params.ExtraFilter));
    if (params.OrderBy) {
      const [fieldRaw, dirRaw] = params.OrderBy.trim().split(/\s+/);
      const field = normalizeId(fieldRaw);
      const desc = dirRaw?.toUpperCase() === 'DESC';
      matched = [...matched].sort((a, b) => {
        const av = a[field];
        const bv = b[field];
        if (av instanceof Date && bv instanceof Date) {
          return desc ? bv.getTime() - av.getTime() : av.getTime() - bv.getTime();
        }
        const cmp = String(av ?? '').localeCompare(String(bv ?? ''));
        return desc ? -cmp : cmp;
      });
    }
    const total = matched.length;
    if (params.ResultType === 'count_only') {
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: total, ExecutionTime: 1, ErrorMessage: '' };
    }
    if (params.MaxRows > 0) matched = matched.slice(0, params.MaxRows);
    const out =
      params.ResultType === 'entity_object'
        ? matched.map((r) => makeProxy(params.EntityName, r))
        : matched.map((r) => ({ ...r }));
    return { Success: true, Results: out, RowCount: out.length, TotalRowCount: total, ExecutionTime: 1, ErrorMessage: '' };
  };

  return {
    Entities: entities,
    Applications: [],
    Roles: [],
    Authorizations: [],
    AuthorizationRoles: [],
    RowLevelSecurityFilters: [],
    AuditLogTypes: [],
    Queries: [],
    QueryFields: [],
    QueryCategories: [],
    QueryPermissions: [],
    QueryEntities: [],
    QueryParameters: [],
    QueryDependencies: [],
    SQLDialects: [],
    QuerySQLs: [],
    Libraries: [],
    CurrentUser: new UserInfo(null, {
      ID: SPLIT_TESTS_WORLD.users[0].ID,
      Name: SPLIT_TESTS_WORLD.users[0].Name,
      Email: SPLIT_TESTS_WORLD.users[0].Email,
      Type: 'Owner',
      IsActive: true,
    }),
    GetTableRows(entityName) {
      return tables.get(entityName) ?? [];
    },
    InsertRow(entityName, row) {
      const rows = tables.get(entityName) ?? [];
      tables.set(entityName, rows);
      const withId = { ID: randomUUID(), ...row };
      rows.push(withId);
      return withId;
    },
    EntityByName(name) {
      const lower = name?.trim().toLowerCase();
      return entities.find((e) => e.Name.toLowerCase() === lower);
    },
    EntityByID(id) {
      return entities.find((e) => e.ID.toLowerCase() === String(id).toLowerCase());
    },
    async GetEntityObject(entityName) {
      return makeProxy(entityName, {});
    },
    async RunView(params) {
      return runViewSingle(params);
    },
    async RunViews(paramsList) {
      const out = [];
      for (const p of paramsList) out.push(await runViewSingle(p));
      return out;
    },
    ProviderType: "Database",
    QuoteSchemaAndView(schemaName, objectName) { return `[${schemaName}].[${objectName}]`; },
    QuoteIdentifier(name) { return `[${name}]`; },
    BuildParameterPlaceholder(index) { return `@p${index}`; },
    SupportsEntityTransactions: true,
    async BeginEntityTransaction() {
      const snap = new Map();
      for (const [k, rows] of tables.entries()) {
        snap.set(k, rows.map((r) => ({ ...r })));
      }
      return {
        IsNested: false,
        async Commit() {},
        async Rollback() {
          tables.clear();
          for (const [k, rows] of snap.entries()) {
            tables.set(k, rows);
          }
        },
      };
    },
    async ExecuteSQL(sql) {
      if (/sp_getapplock|pg_advisory_xact_lock/i.test(sql)) {
        return [{ LockResult: 0 }];
      }
      return [];
    },
  };
}

describe('Split Tests Cross-Stack Integration Suite', () => {
  it('runs the full lifecycle: stratified list partition -> sticky assignment -> carryover -> visitor promotion -> machine-event exclusion -> snapshot/guardrail kill -> Core Actions', async () => {
    assert.ok(countSeededSplitTestsWorldRecords() >= 35);
    const provider = createSplitTestsWorldProvider();
    const report = await runSplitTestsSlice4Check(provider);
    assert.equal(report.passed, true);
    assert.equal(report.assertionsPassed, 8);
  });
});
