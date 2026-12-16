import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  MARKETING_CORE_DEMO_DOMAIN,
  MARKETING_CORE_WORLD,
  countSeededMarketingCoreWorldRecords,
} from '../world/marketing-core-world.mjs';
import {
  BuildSummitCommsAudience,
  MARKETING_CORE_ENTITY_NAMES,
  MARKETING_CORE_STAGES,
  buildMarketingCoreContextUser,
  buildMarketingCoreWorldEntityInfos,
  runMarketingCoreSlice8Check,
} from './marketing-core-slice8.check.mjs';

const SOURCE_FILES = [
  new URL('../world/marketing-core-world.mjs', import.meta.url),
  new URL('./marketing-core-slice8.check.mjs', import.meta.url),
  new URL('./marketing-core-slice8.test.mjs', import.meta.url),
];

/**
 * Tenant and vendor names that must never appear in synthetic fixtures. Patterns are written with
 * character classes so this file does not itself contain the literal strings it guards against.
 */
const DISALLOWED_TENANT_PATTERNS = [/b[l]ue\s*-?c[y]press/i, /c[i]matri/i, /s[o]und\s*-?post/i, /\ba[m]ith\b/i];

/** Shapes that indicate real credentials or personal data rather than synthetic placeholders. */
const SECRET_OR_PII_PATTERNS = [
  /\bsk-[A-Za-z0-9]{16,}/, // provider API keys
  /\bAKIA[0-9A-Z]{16}\b/, // cloud access keys
  /\b\d{3}-\d{2}-\d{4}\b/, // national ID numbers
  /\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/, // phone numbers
];

// ---------------------------------------------------------------------------------------------
// In-memory world provider
// ---------------------------------------------------------------------------------------------

function splitTopLevel(clause, keyword) {
  const parts = [];
  let depth = 0;
  let inQuotes = false;
  let start = 0;
  const upper = clause.toUpperCase();
  const token = ` ${keyword} `;
  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i];
    if (ch === "'") {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && upper.startsWith(token, i)) {
      parts.push(clause.slice(start, i).trim());
      i += token.length - 1;
      start = i + 1;
    }
  }
  const tail = clause.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

const normalizeId = (raw) => raw.trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '');

function parseLiteral(raw) {
  const t = raw.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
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

function valuesEqual(actual, expected) {
  if (typeof actual === 'boolean') {
    if (expected === 1 || expected === '1' || expected === 'true') return actual === true;
    if (expected === 0 || expected === '0' || expected === 'false') return actual === false;
  }
  return String(actual ?? '').toLowerCase() === String(expected).toLowerCase();
}

function evalFilter(row, filter) {
  if (!filter || filter.trim().length === 0) return true;
  const trimmed = stripOuterParens(filter);
  const orParts = splitTopLevel(trimmed, 'OR');
  if (orParts.length > 1) return orParts.some((p) => evalFilter(row, p));
  const andParts = splitTopLevel(trimmed, 'AND');
  if (andParts.length > 1) return andParts.every((p) => evalFilter(row, p));

  const isNull = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s+IS\s+(NOT\s+)?NULL$/i);
  if (isNull) {
    const present = row[normalizeId(isNull[1])] != null;
    return isNull[2] ? present : !present;
  }
  const inMatch = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s+(NOT\s+)?IN\s*\((.*)\)$/i);
  if (inMatch) {
    const actual = row[normalizeId(inMatch[1])];
    const hit = inMatch[3].split(',').map(parseLiteral).some((v) => valuesEqual(actual, v));
    return inMatch[2] ? !hit : hit;
  }
  const cmp = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s*(<>|!=|=)\s*(.+)$/);
  if (cmp) {
    const eq = valuesEqual(row[normalizeId(cmp[1])], parseLiteral(cmp[3]));
    return cmp[2] === '=' ? eq : !eq;
  }
  return true;
}

function seedTables() {
  const w = MARKETING_CORE_WORLD;
  const tables = new Map();
  for (const e of buildMarketingCoreWorldEntityInfos()) tables.set(e.Name, []);
  const N = MARKETING_CORE_ENTITY_NAMES;
  tables.set(N.Users, w.users.map((r) => ({ ...r })));
  tables.set(N.People, w.people.map((r) => ({ ...r })));
  tables.set(N.Brands, [{ ...w.brand }]);
  tables.set(N.BrandKits, [{ ...w.brandKit }]);
  tables.set(N.BrandKitAssets, w.brandKitAssets.map((r) => ({ ...r })));
  tables.set(N.SplitTestGroups, [{ ...w.splitTestGroup }]);
  tables.set(N.Lists, [{ ...w.sourceList }]);
  tables.set(
    N.ListDetails,
    w.people.map((person, idx) => ({
      ID: `a8800000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      ListID: w.sourceList.ID,
      RecordID: person.ID,
      Status: 'Active',
      Sequence: idx,
    })),
  );
  return tables;
}

/**
 * Builds an `IMetadataProvider`-shaped in-memory provider over the synthetic world.
 * Setting `provider.FailDeleteFor` to an entity name makes its deletes fail, to prove cleanup
 * reports failures instead of hiding them.
 */
function createMarketingCoreWorldProvider() {
  const entities = buildMarketingCoreWorldEntityInfos();
  const tables = seedTables();
  const sameId = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

  const makeProxy = (entityName, row) => {
    const state = { ...row };
    const entity = {
      TransactionGroup: null,
      LatestResult: { CompleteMessage: '' },
      NewRecord() {
        for (const key of Object.keys(state)) delete state[key];
        state.ID = randomUUID();
      },
      GetAll() {
        return { ...state };
      },
      async Load(id) {
        const found = (tables.get(entityName) ?? []).find((r) => sameId(r.ID, id));
        if (!found) return false;
        Object.assign(state, found);
        return true;
      },
      async Save() {
        const rows = tables.get(entityName) ?? [];
        tables.set(entityName, rows);
        if (!state.ID) state.ID = randomUUID();
        const idx = rows.findIndex((r) => sameId(r.ID, state.ID));
        if (idx >= 0) rows[idx] = { ...state };
        else rows.push({ ...state });
        return true;
      },
      async Delete() {
        if (provider.FailDeleteFor === entityName) {
          entity.LatestResult = { CompleteMessage: `Simulated delete failure on ${entityName}` };
          return false;
        }
        const rows = tables.get(entityName) ?? [];
        const idx = rows.findIndex((r) => sameId(r.ID, state.ID));
        if (idx < 0) {
          entity.LatestResult = { CompleteMessage: `Record not found in ${entityName}` };
          return false;
        }
        rows.splice(idx, 1);
        for (const key of Object.keys(state)) delete state[key];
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
        if (prop in target) target[prop] = value;
        else state[prop] = value;
        return true;
      },
    });
  };

  const runViewSingle = async (params) => {
    let matched = (tables.get(params.EntityName) ?? []).filter((r) => evalFilter(r, params.ExtraFilter));
    if (params.OrderBy) {
      const [fieldRaw, dirRaw] = params.OrderBy.split(',')[0].trim().split(/\s+/);
      const field = normalizeId(fieldRaw);
      const desc = dirRaw?.toUpperCase() === 'DESC';
      matched = [...matched].sort((a, b) => {
        const c = String(a[field] ?? '').localeCompare(String(b[field] ?? ''), undefined, { numeric: true });
        return desc ? -c : c;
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

  const provider = {
    FailDeleteFor: null,
    Entities: entities,
    PlatformKey: 'sqlserver',
    ProviderType: 'Database',
    InstanceConnectionString: `marketing-core-slice8-memory-${randomUUID()}`,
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
    CurrentUser: buildMarketingCoreContextUser(),
    GetTableRows(entityName) {
      return tables.get(entityName) ?? [];
    },
    CountRows() {
      const counts = {};
      for (const [name, rows] of tables) counts[name] = rows.length;
      return counts;
    },
    EntityByName(name) {
      const lower = name?.trim().toLowerCase();
      return entities.find((e) => e.Name.toLowerCase() === lower);
    },
    EntityByID(id) {
      return entities.find((e) => sameId(e.ID, id));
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
    async RunQuery(params) {
      return {
        Success: true,
        QueryID: '',
        QueryName: params?.QueryName ?? '',
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
        ErrorMessage: '',
      };
    },
  };
  return provider;
}

function assertWorldRestored(provider, seededCounts) {
  assert.deepEqual(provider.CountRows(), seededCounts, 'every created record must be removed');
  const kit = provider.GetTableRows(MARKETING_CORE_ENTITY_NAMES.BrandKits)[0];
  assert.equal(kit.CurrentPublishedVersionID ?? null, null, 'brand kit published pointer must be restored');
}

// ---------------------------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------------------------

describe('Marketing Core cross-pillar world fixture', () => {
  it('contains zero disallowed tenant names, secrets, or personal data', () => {
    for (const file of SOURCE_FILES) {
      const text = readFileSync(fileURLToPath(file), 'utf8');
      for (const pattern of DISALLOWED_TENANT_PATTERNS) {
        assert.equal(pattern.test(text), false, `${file.pathname} matches disallowed pattern ${pattern}`);
      }
      for (const pattern of SECRET_OR_PII_PATTERNS) {
        assert.equal(pattern.test(text), false, `${file.pathname} matches secret/PII pattern ${pattern}`);
      }
    }
  });

  it('uses only reserved .example addresses and URLs', () => {
    const addresses = [...MARKETING_CORE_WORLD.users, ...MARKETING_CORE_WORLD.people].map((p) => p.Email);
    assert.ok(addresses.length > 0);
    for (const email of addresses) {
      assert.ok(email.endsWith(`@${MARKETING_CORE_DEMO_DOMAIN}`), `${email} must use the reserved demo domain`);
    }
    for (const file of SOURCE_FILES) {
      const text = readFileSync(fileURLToPath(file), 'utf8');
      for (const match of text.matchAll(/https?:\/\/([A-Za-z0-9.${}_-]+)/g)) {
        const host = match[1];
        assert.ok(host.endsWith('.example') || host.includes('MARKETING_CORE_DEMO_DOMAIN'), `non-reserved host ${host}`);
      }
    }
  });

  it('seeds a balanced synthetic world with a consent-opted-out tail', () => {
    assert.equal(countSeededMarketingCoreWorldRecords(), 30);
    const optedOut = MARKETING_CORE_WORLD.people.filter((p) => p.MarketingConsent !== 'Opted In');
    assert.equal(optedOut.length, 2);
    assert.equal(MARKETING_CORE_WORLD.people[0].Name, 'Elena Vance');
  });
});

describe('BuildSummitCommsAudience', () => {
  it('subtracts holdout members and non-consented principals', () => {
    const [p1, p2, p3] = MARKETING_CORE_WORLD.people;
    const optedOut = MARKETING_CORE_WORLD.people[19];
    const audience = BuildSummitCommsAudience(
      MARKETING_CORE_WORLD.people,
      [p1.ID.toUpperCase(), p2.ID, optedOut.ID],
      [p2.ID],
    );
    assert.deepEqual(
      audience.map((p) => p.ID),
      [p1.ID],
    );
    assert.ok(!audience.some((p) => p.ID === p3.ID));
  });
});

/**
 * One provider for every scenario. Like a real server, the process-wide `BrandKitEngine` binds to the
 * first provider it loads from, so each scenario runs against the same world — which also proves that
 * cleanup fully restores it: a later run only passes if the earlier one left nothing behind.
 */
const sharedProvider = createMarketingCoreWorldProvider();
const seededCounts = sharedProvider.CountRows();

describe('Marketing Core cross-pillar integration check', () => {
  it('passes Brand -> BrandKit -> SplitTest -> Engagement -> Comms -> Workflow and cleans up', async () => {
    const report = await runMarketingCoreSlice8Check(sharedProvider);
    assert.equal(report.passed, true);
    assert.deepEqual(report.stages, [...MARKETING_CORE_STAGES]);
    assert.equal(report.assertionsPassed, 11);
    assert.deepEqual(report.cleanup.failures, []);
    assert.ok(report.cleanup.deleted > 0);
    assert.equal(report.summary.HoldoutCount, 2);
    assert.equal(report.summary.ConversionsA, 2);
    assert.equal(report.summary.ConversionsB, 4);
    assert.equal(report.summary.ExcludedMachineEventCount, 3);
    assert.equal(report.summary.Workflow, 'Northstar Onboarding');
    assertWorldRestored(sharedProvider, seededCounts);
  });

  it('is deterministic across repeated runs on the restored world', async () => {
    const first = await runMarketingCoreSlice8Check(sharedProvider);
    const second = await runMarketingCoreSlice8Check(sharedProvider);
    assert.deepEqual(second.summary, first.summary);
    assert.deepEqual(second.assertions, first.assertions);
    assertWorldRestored(sharedProvider, seededCounts);
  });

  for (const stage of MARKETING_CORE_STAGES) {
    it(`cleans up every created record when stage '${stage}' fails`, async () => {
      await assert.rejects(
        () => runMarketingCoreSlice8Check(sharedProvider, { InjectFailureAt: stage }),
        (err) => {
          assert.match(err.message, new RegExp(`Injected failure at stage '${stage}'`));
          assert.deepEqual(err.MarketingCoreCleanup.failures, []);
          return true;
        },
      );
      assertWorldRestored(sharedProvider, seededCounts);
    });
  }

  it('reports cleanup failures instead of hiding them', async () => {
    sharedProvider.FailDeleteFor = MARKETING_CORE_ENTITY_NAMES.EngagementEvents;
    try {
      const report = await runMarketingCoreSlice8Check(sharedProvider);
      assert.equal(report.passed, false);
      assert.ok(report.cleanup.failures.some((f) => f.includes('MJ: Engagement Events')));
    } finally {
      sharedProvider.FailDeleteFor = null;
    }
  });
});
