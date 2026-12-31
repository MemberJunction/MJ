/**
 * In-memory, metadata-enforcing world provider for the Marketing Core cross-pillar check's `node --test`
 * suite. It models the constraints a database provider applies so the check cannot pass by doing
 * something production would refuse:
 *
 *   - undeclared entities and undeclared fields are rejected;
 *   - `AllowCreateAPI: false` makes `Save()` of a new record throw `CREATE not allowed for entity …`
 *     (the database provider's own message), so engagement rows can only arrive through `ExecuteSQL`;
 *   - NOT NULL columns and declared foreign keys are enforced on save, insert and delete;
 *   - a create whose primary key already exists is refused (never an overwrite), and an update of a
 *     missing row fails;
 *   - the whole filter is parsed before any row is evaluated, so unsupported syntax fails the view (and is
 *     recorded) even on an empty table or in a branch that short-circuit evaluation would never reach.
 *
 * Failure injection hooks (`FailReadFor`, `FailReadWhen`, `FailLoadFor`, `FailDeleteFor`, `ThrowDeleteFor`,
 * `ThrowAfterSaveFor`, `BeforeDelete`, `AfterView`) let the suite prove cleanup reports failures instead of
 * hiding them. `ViewLog` records every view's parameters.
 */
import { randomUUID } from 'node:crypto';

import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import { marketingCoreWorldSeedTables } from '../world/marketing-core-world.mjs';
import {
  MARKETING_CORE_ENTITY_NAMES,
  buildMarketingCoreContextUser,
  buildMarketingCoreWorldEntityInfos,
} from './marketing-core-slice8.check.mjs';

// ---------------------------------------------------------------------------------------------
// Filter grammar: <cond> [AND|OR <cond>]*, parentheses, `col = lit`, `col <> lit`, `col [NOT] IN (...)`,
// `col IS [NOT] NULL`. Anything else is unsupported and throws.
// ---------------------------------------------------------------------------------------------

export class UnsupportedFilterError extends Error {}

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
  if (t.length > 0 && Number.isFinite(n)) return n;
  throw new UnsupportedFilterError(`Unsupported literal: ${t}`);
}

/** Splits an `IN (...)` list on commas outside quotes. */
function splitInList(raw) {
  const items = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "'") inQuotes = !inQuotes;
    else if (raw[i] === ',' && !inQuotes) {
      items.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  items.push(raw.slice(start));
  return items.map(parseLiteral);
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

/** Equality the way SQL Server compares these columns: booleans as bits, identifiers case-insensitively. */
function valuesEqual(actual, expected) {
  if (typeof actual === 'boolean') {
    if (expected === 1 || expected === '1' || expected === 'true') return actual === true;
    if (expected === 0 || expected === '0' || expected === 'false') return actual === false;
  }
  if (typeof actual === 'number' && typeof expected === 'number') return actual === expected;
  return String(actual ?? '').toLowerCase() === String(expected).toLowerCase();
}

function requireField(fields, raw) {
  const name = normalizeId(raw);
  if (!fields.has(name)) throw new UnsupportedFilterError(`Unknown field '${name}' in filter`);
  return name;
}

/**
 * Parses a filter into a row predicate. Every branch is parsed up front, so unsupported syntax throws
 * `UnsupportedFilterError` before any row is evaluated.
 */
export function compileFilter(filter, fields) {
  if (!filter || filter.trim().length === 0) return () => true;
  const trimmed = stripOuterParens(filter);
  const orParts = splitTopLevel(trimmed, 'OR');
  if (orParts.length > 1) {
    const branches = orParts.map((p) => compileFilter(p, fields));
    return (row) => branches.some((b) => b(row));
  }
  const andParts = splitTopLevel(trimmed, 'AND');
  if (andParts.length > 1) {
    const branches = andParts.map((p) => compileFilter(p, fields));
    return (row) => branches.every((b) => b(row));
  }
  return compileCondition(trimmed, fields);
}

function compileCondition(trimmed, fields) {
  const isNull = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s+IS\s+(NOT\s+)?NULL$/i);
  if (isNull) {
    const field = requireField(fields, isNull[1]);
    const negate = Boolean(isNull[2]);
    return (row) => (row[field] != null) === negate;
  }
  const inMatch = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s+(NOT\s+)?IN\s*\((.*)\)$/i);
  if (inMatch) {
    const field = requireField(fields, inMatch[1]);
    const values = splitInList(inMatch[3]);
    const negate = Boolean(inMatch[2]);
    return (row) => values.some((v) => valuesEqual(row[field], v)) !== negate;
  }
  const cmp = trimmed.match(/^(\[?[A-Za-z0-9_]+\]?)\s*(<>|!=|=)\s*('(?:[^']|'')*'|-?\d+(?:\.\d+)?)$/);
  if (cmp) {
    const field = requireField(fields, cmp[1]);
    const literal = parseLiteral(cmp[3]);
    const equals = cmp[2] === '=';
    return (row) => valuesEqual(row[field], literal) === equals;
  }
  throw new UnsupportedFilterError(`Unsupported filter syntax: ${trimmed}`);
}

// ---------------------------------------------------------------------------------------------
// Constraint model
// ---------------------------------------------------------------------------------------------

function seedTables(entityInfos) {
  const tables = new Map();
  for (const info of entityInfos) tables.set(info.Name, []);
  const seeds = marketingCoreWorldSeedTables();
  for (const [key, rows] of Object.entries(seeds)) {
    tables.set(MARKETING_CORE_ENTITY_NAMES[key], rows.map((r) => ({ ...r })));
  }
  return tables;
}

/**
 * Builds an `IMetadataProvider`-shaped in-memory provider over the synthetic world.
 * @param options - `{ ExtraSeeds?: Record<entityName, row[]> }` adds pre-existing (foreign) rows.
 */
export function createMarketingCoreWorldProvider(options = {}) {
  const entities = buildMarketingCoreWorldEntityInfos();
  const tables = seedTables(entities);
  for (const [entityName, rows] of Object.entries(options.ExtraSeeds ?? {})) {
    tables.get(entityName).push(...rows.map((r) => ({ ...r })));
  }
  const byName = new Map(entities.map((e) => [e.Name.toLowerCase(), e]));
  const fieldSets = new Map(entities.map((e) => [e.Name, new Set(e.Fields.map((f) => f.Name))]));
  const rejected = [];
  const viewLog = [];

  const entityInfoFor = (name) => {
    const info = byName.get(String(name ?? '').trim().toLowerCase());
    if (!info) throw new Error(`Entity ${name} not found in metadata`);
    return info;
  };
  const rowsOf = (name) => tables.get(entityInfoFor(name).Name);

  /** NOT NULL and foreign-key checks for a row about to be written. */
  const validateRow = (info, row) => {
    const problems = [];
    for (const field of info.Fields) {
      const value = row[field.Name];
      if (!field.AllowsNull && (value === null || value === undefined || value === '')) {
        problems.push(`${field.Name} is required`);
      }
      if (field.RelatedEntity && value != null && value !== '') {
        const target = rowsOf(field.RelatedEntity);
        if (!target.some((r) => UUIDsEqual(r.ID, value))) {
          problems.push(`${field.Name} references missing ${field.RelatedEntity} ${value}`);
        }
      }
    }
    for (const key of Object.keys(row)) {
      if (!fieldSets.get(info.Name).has(key)) problems.push(`undeclared field ${key}`);
    }
    return problems;
  };

  /** Rows elsewhere that reference `id` through a declared foreign key (blocks the delete). */
  const referencingRows = (info, id) => {
    const refs = [];
    for (const other of entities) {
      for (const field of other.Fields) {
        if (field.RelatedEntity !== info.Name) continue;
        const count = tables.get(other.Name).filter((r) => r[field.Name] != null && UUIDsEqual(r[field.Name], id)).length;
        if (count > 0) refs.push(`${other.Name}.${field.Name} (${count})`);
      }
    }
    return refs;
  };

  const insertRow = (info, row) => {
    const problems = validateRow(info, row);
    if (problems.length > 0) throw new Error(`Insert into ${info.Name} rejected: ${problems.join('; ')}`);
    const rows = tables.get(info.Name);
    if (rows.some((r) => UUIDsEqual(r.ID, row.ID))) throw new Error(`Violation of PRIMARY KEY on ${info.Name}: ${row.ID}`);
    rows.push({ ...row });
  };

  const makeEntity = (entityName, initial) => {
    const info = entityInfoFor(entityName);
    const fields = fieldSets.get(info.Name);
    const state = { ...initial };
    let isSaved = initial.ID != null;
    const entity = {
      TransactionGroup: null,
      LatestResult: { CompleteMessage: '' },
      get EntityInfo() {
        return info;
      },
      get IsSaved() {
        return isSaved;
      },
      NewRecord() {
        for (const key of Object.keys(state)) delete state[key];
        state.ID = randomUUID();
        isSaved = false;
      },
      GetAll() {
        return { ...state };
      },
      async Load(id) {
        if (provider.FailLoadFor === info.Name) {
          entity.LatestResult = { CompleteMessage: `Simulated read failure loading ${info.Name} ${id}` };
          return false;
        }
        const found = tables.get(info.Name).find((r) => UUIDsEqual(r.ID, id));
        if (!found) return false;
        for (const key of Object.keys(state)) delete state[key];
        Object.assign(state, found);
        isSaved = true;
        return true;
      },
      Validate() {
        const problems = validateRow(info, state);
        return { Success: problems.length === 0, Errors: problems.map((Message) => ({ Message })) };
      },
      async Save() {
        if (!isSaved && !info.AllowCreateAPI) throw new Error(`CREATE not allowed for entity ${info.Name}`);
        const rows = tables.get(info.Name);
        const idx = rows.findIndex((r) => UUIDsEqual(r.ID, state.ID));
        const problems = validateRow(info, state);
        if (!isSaved && idx >= 0) problems.push(`Violation of PRIMARY KEY constraint: ${state.ID} already exists`);
        if (isSaved && idx < 0) problems.push(`record ${state.ID} not found for update`);
        if (problems.length > 0) {
          entity.LatestResult = { CompleteMessage: `Save ${info.Name} rejected: ${problems.join('; ')}` };
          return false;
        }
        if (idx >= 0) rows[idx] = { ...state };
        else rows.push({ ...state });
        isSaved = true;
        if (provider.ThrowAfterSaveFor === info.Name) throw new Error(`Simulated connection loss after committing ${info.Name}`);
        return true;
      },
      async Delete() {
        provider.BeforeDelete?.(info.Name);
        if (provider.ThrowDeleteFor === info.Name) throw new Error(`Simulated connection loss deleting ${info.Name}`);
        if (provider.FailDeleteFor === info.Name) {
          entity.LatestResult = { CompleteMessage: `Simulated delete failure on ${info.Name}` };
          return false;
        }
        const rows = tables.get(info.Name);
        const idx = rows.findIndex((r) => UUIDsEqual(r.ID, state.ID));
        if (idx < 0) {
          entity.LatestResult = { CompleteMessage: `Record not found in ${info.Name}` };
          return false;
        }
        const refs = referencingRows(info, state.ID);
        if (refs.length > 0) {
          entity.LatestResult = { CompleteMessage: `DELETE on ${info.Name} conflicts with REFERENCE constraint: ${refs.join(', ')}` };
          return false;
        }
        rows.splice(idx, 1);
        for (const key of Object.keys(state)) delete state[key];
        isSaved = false;
        return true;
      },
    };
    return new Proxy(entity, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop.endsWith('Object') && fields.has(prop.slice(0, -6))) {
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
        if (typeof prop !== 'string' || !fields.has(prop)) {
          throw new Error(`Field '${String(prop)}' is not declared on entity ${info.Name}`);
        }
        state[prop] = value;
        return true;
      },
    });
  };

  const failView = (params, message) => {
    rejected.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter ?? '', Message: message });
    return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: message };
  };

  /** `batch` is true for views that arrive through `RunViews` (how `BaseEngine` loads its caches). */
  const runViewSingle = async (params, batch = false) => {
    viewLog.push({ ...params, Batch: batch });
    const result = await evaluateView(params, batch);
    provider.AfterView?.(params, result);
    return result;
  };

  const evaluateView = async (params, batch) => {
    let info;
    try {
      info = entityInfoFor(params.EntityName);
    } catch (err) {
      return failView(params, err.message);
    }
    if (provider.FailReadFor === info.Name || provider.FailReadWhen?.(params, batch) === true) {
      return failView(params, `Simulated read failure on ${info.Name}`);
    }
    const fields = fieldSets.get(info.Name);
    let predicate;
    try {
      predicate = compileFilter(params.ExtraFilter, fields);
      for (const f of params.Fields ?? []) requireField(fields, f);
    } catch (err) {
      if (err instanceof UnsupportedFilterError) return failView(params, err.message);
      throw err;
    }
    let matched = tables.get(info.Name).filter(predicate);
    if (params.OrderBy) matched = orderRows(matched, params.OrderBy);
    const total = matched.length;
    if (params.ResultType === 'count_only') {
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: total, ExecutionTime: 1, ErrorMessage: '' };
    }
    if (params.MaxRows > 0) matched = matched.slice(0, params.MaxRows);
    const out =
      params.ResultType === 'entity_object' ? matched.map((r) => makeEntity(info.Name, r)) : matched.map((r) => projectRow(r, params.Fields));
    return { Success: true, Results: out, RowCount: out.length, TotalRowCount: total, ExecutionTime: 1, ErrorMessage: '' };
  };

  /** Parameterized `INSERT INTO [schema].[table] ([col], ...) VALUES (@p0, ...)` — the only SQL supported. */
  const executeSQL = async (sql, params = []) => {
    if (/sp_getapplock|pg_advisory_xact_lock/i.test(sql)) {
      return [{ LockResult: 0 }];
    }
    const m = sql.match(/^INSERT INTO \[([A-Za-z0-9_]+)\]\.\[([A-Za-z0-9_]+)\] \(([^)]*)\) VALUES \(([^)]*)\)$/);
    if (!m) throw new Error(`Unsupported SQL for the in-memory provider: ${sql}`);
    const info = entities.find((e) => e.SchemaName === m[1] && e.BaseTable === m[2]);
    if (!info) throw new Error(`Invalid object name '${m[1]}.${m[2]}'`);
    const columns = m[3].split(',').map((c) => normalizeId(c));
    const placeholders = m[4].split(',').map((p) => p.trim());
    if (columns.length !== placeholders.length || columns.length !== params.length) {
      throw new Error('INSERT column, placeholder and parameter counts differ');
    }
    const row = {};
    placeholders.forEach((p, idx) => {
      if (p !== `@p${idx}`) throw new Error(`Unexpected placeholder ${p}`);
      row[columns[idx]] = params[idx];
    });
    insertRow(info, row);
    return [];
  };

  const provider = {
    /** Marks the synthetic fixture: the check may use its validated synthetic engagement INSERT here only. */
    MarketingCoreFixture: true,
    FailDeleteFor: null,
    ThrowDeleteFor: null,
    FailReadFor: null,
    /** Optional `(viewParams, isBatch) => boolean`; `true` fails that view. */
    FailReadWhen: null,
    /** Entity name whose `Load()` returns false with a read-failure diagnostic. */
    FailLoadFor: null,
    /** Entity name whose create/update commits and then throws (a lost connection after commit). */
    ThrowAfterSaveFor: null,
    /** Optional `(entityName) => void` invoked before every delete (lets a test fail reads once cleanup starts). */
    BeforeDelete: null,
    /** Optional `(viewParams, result) => void` invoked after every view (lets a test write concurrently). */
    AfterView: null,
    /** Parameters of every view, in order. */
    ViewLog: viewLog,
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
    /** Views refused because of an unknown entity, unknown field or unsupported filter syntax. */
    RejectedQueries: rejected,
    GetTableRows(entityName) {
      return tables.get(entityInfoFor(entityName).Name);
    },
    CountRows() {
      const counts = {};
      for (const [name, rows] of tables) counts[name] = rows.length;
      return counts;
    },
    SnapshotTables() {
      const snap = {};
      for (const [name, rows] of tables) snap[name] = rows.map((r) => ({ ...r }));
      return snap;
    },
    EntityByName(name) {
      return byName.get(String(name ?? '').trim().toLowerCase());
    },
    EntityByID(id) {
      return entities.find((e) => UUIDsEqual(e.ID, id));
    },
    async GetEntityObject(entityName) {
      return makeEntity(entityName, {});
    },
    async RunView(params) {
      return runViewSingle(params);
    },
    async RunViews(paramsList) {
      const out = [];
      for (const p of paramsList) out.push(await runViewSingle(p, true));
      return out;
    },
    async RunQuery(params) {
      return { Success: true, QueryID: '', QueryName: params?.QueryName ?? '', Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    },
    QuoteSchemaAndView(schemaName, objectName) {
      return `[${schemaName}].[${objectName}]`;
    },
    QuoteIdentifier(name) {
      return `[${name}]`;
    },
    BuildParameterPlaceholder(index) {
      return `@p${index}`;
    },
    ExecuteSQL: executeSQL,
  };
  return provider;
}

function orderRows(rows, orderBy) {
  const keys = orderBy.split(',').map((part) => {
    const [fieldRaw, dirRaw] = part.trim().split(/\s+/);
    return { field: normalizeId(fieldRaw), desc: dirRaw?.toUpperCase() === 'DESC' };
  });
  return [...rows].sort((a, b) => {
    for (const { field, desc } of keys) {
      const c = String(a[field] ?? '').localeCompare(String(b[field] ?? ''), undefined, { numeric: true });
      if (c !== 0) return desc ? -c : c;
    }
    return 0;
  });
}

function projectRow(row, fields) {
  if (!fields || fields.length === 0) return { ...row };
  const out = {};
  for (const f of fields) out[f] = row[f] ?? null;
  return out;
}
