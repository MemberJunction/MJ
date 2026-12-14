import { randomUUID } from 'node:crypto';

import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  UserInfo,
} from '@memberjunction/core';

type RowRecord = Record<string, unknown>;

export interface InMemorySplitTestProviderOptions {
  /** Additional custom entities (e.g. CRM People or Accounts) for audience partitioning tests. */
  CustomEntities?: Array<{
    ID: string;
    Name: string;
    PrimaryKeys?: string[];
    Fields?: string[];
    Rows?: RowRecord[];
  }>;
  /** Optional hook to simulate a RunView SQL filter that fails to filter IsMachineEvent. */
  IgnoreMachineEventSqlFilter?: boolean;
}

export interface InMemorySplitTestProvider extends IMetadataProvider, IRunViewProvider {
  Tables: Map<string, RowRecord[]>;
  GetTableRows(entityName: string): RowRecord[];
  InsertRow(entityName: string, row: RowRecord): RowRecord;
}

export const TEST_ENTITY_IDS = {
  SplitTests: '10000000-0000-0000-0000-000000000001',
  SplitTestVariants: '10000000-0000-0000-0000-000000000002',
  SplitTestGoals: '10000000-0000-0000-0000-000000000003',
  SplitTestAssignments: '10000000-0000-0000-0000-000000000004',
  SplitTestSnapshots: '10000000-0000-0000-0000-000000000005',
  SplitTestGroups: '10000000-0000-0000-0000-000000000006',
  EngagementEvents: '10000000-0000-0000-0000-000000000007',
  Lists: '10000000-0000-0000-0000-000000000008',
  ListDetails: '10000000-0000-0000-0000-000000000009',
  UserViews: '10000000-0000-0000-0000-000000000010',
  CommunicationActivities: '10000000-0000-0000-0000-000000000011',
  Contacts: '10000000-0000-0000-0000-000000000012',
  CommunicationLogs: '10000000-0000-0000-0000-000000000013',
} as const;

export function CreateTestContextUser(id: string = '99999999-0000-0000-0000-000000000001'): UserInfo {
  return new UserInfo(null, {
    ID: id,
    Name: 'Growth Engineer',
    Email: 'growth@meridian.test',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [{ UserID: id, RoleID: 'role-owner', Role: 'Administrator' }],
  });
}

function makeEntityInfo(
  id: string,
  name: string,
  primaryKeys: string[] = ['ID'],
  extraFields: string[] = [],
): EntityInfo {
  const allFields = [...new Set([...primaryKeys, ...extraFields])];
  return new EntityInfo({
    ID: id,
    Name: name,
    DisplayName: name,
    Status: 'Active',
    EntityFields: allFields.map((fieldName, idx) => ({
      ID: `${id}-f-${idx}`,
      EntityID: id,
      Name: fieldName,
      IsPrimaryKey: primaryKeys.includes(fieldName),
      IsNameField: fieldName === 'Name',
      Type: fieldName.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
      ReadOnly: false,
      AllowUpdateAPI: true,
    })),
    EntityPermissions: [],
  });
}

function splitTopLevel(clause: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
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

function stripOuterParens(expr: string): string {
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

function normalizeSqlIdentifier(raw: string): string {
  return raw.trim().replace(/^\[|\]$/g, '').replace(/^"|"$/g, '');
}

function parseSqlLiteral(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed === '1') return 1;
  if (trimmed === '0') return 0;
  if (trimmed.toLowerCase() === 'true') return true;
  if (trimmed.toLowerCase() === 'false') return false;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : trimmed;
}

function valuesEqualLoose(actual: unknown, expected: string | number | boolean): boolean {
  if (actual === null || actual === undefined) return false;
  if (typeof actual === 'boolean') {
    if (expected === 1 || expected === true || expected === '1' || expected === 'true') return actual === true;
    if (expected === 0 || expected === false || expected === '0' || expected === 'false') return actual === false;
  }
  if (typeof actual === 'number' && typeof expected === 'number') {
    return actual === expected;
  }
  return String(actual).toLowerCase() === String(expected).toLowerCase();
}

function evaluateSqlFilter(
  row: RowRecord,
  filter: string | undefined,
  ignoreMachineEventFilter: boolean,
): boolean {
  if (!filter || filter.trim().length === 0) return true;
  const cleaned = stripOuterParens(filter);

  const orParts = splitTopLevel(cleaned, 'OR');
  if (orParts.length > 1) {
    return orParts.some((part) => evaluateSqlFilter(row, part, ignoreMachineEventFilter));
  }

  const andParts = splitTopLevel(cleaned, 'AND');
  if (andParts.length > 1) {
    return andParts.every((part) => evaluateSqlFilter(row, part, ignoreMachineEventFilter));
  }

  const inMatch = cleaned.match(/^(\[?[A-Za-z0-9_]+\]?)\s+IN\s*\((.+)\)$/i);
  if (inMatch) {
    const field = normalizeSqlIdentifier(inMatch[1]);
    const rawItems = inMatch[2].split(',').map((s) => parseSqlLiteral(s));
    return rawItems.some((item) => valuesEqualLoose(row[field], item));
  }

  const eqMatch = cleaned.match(/^(\[?[A-Za-z0-9_]+\]?)\s*=\s*(.+)$/);
  if (eqMatch) {
    const field = normalizeSqlIdentifier(eqMatch[1]);
    if (ignoreMachineEventFilter && field.toLowerCase() === 'ismachineevent') {
      return true;
    }
    const expected = parseSqlLiteral(eqMatch[2]);
    return valuesEqualLoose(row[field], expected);
  }

  return true;
}

function createEntityProxy(
  entityName: string,
  tables: Map<string, RowRecord[]>,
  initialRow: RowRecord,
): BaseEntity {
  const state: RowRecord = { ...initialRow };
  const recordObj: RowRecord = {
    LatestResult: { CompleteMessage: '' },
    NewRecord(): void {
      if (!state['ID']) {
        state['ID'] = randomUUID();
      }
    },
    Get(fieldName: string): unknown {
      return state[fieldName];
    },
    Set(fieldName: string, value: unknown): void {
      state[fieldName] = value;
    },
    GetAll(): RowRecord {
      return { ...state };
    },
    async Load(idOrKey: string | CompositeKey): Promise<boolean> {
      const targetId = typeof idOrKey === 'string'
        ? idOrKey
        : String(idOrKey.KeyValuePairs[0]?.Value ?? '');
      const rows = tables.get(entityName) ?? [];
      const found = rows.find((r) => String(r['ID'] ?? '').toLowerCase() === targetId.toLowerCase());
      if (!found) return false;
      Object.assign(state, found);
      return true;
    },
    async Save(): Promise<boolean> {
      const rows = tables.get(entityName) ?? [];
      tables.set(entityName, rows);
      if (!state['ID']) {
        state['ID'] = randomUUID();
      }
      const idx = rows.findIndex(
        (r) => String(r['ID'] ?? '').toLowerCase() === String(state['ID']).toLowerCase(),
      );
      if (idx >= 0) {
        rows[idx] = { ...state };
      } else {
        rows.push({ ...state });
      }
      return true;
    },
    async Delete(): Promise<boolean> {
      const rows = tables.get(entityName) ?? [];
      const idx = rows.findIndex(
        (r) => String(r['ID'] ?? '').toLowerCase() === String(state['ID']).toLowerCase(),
      );
      if (idx >= 0) {
        rows.splice(idx, 1);
      }
      return true;
    },
  };

  const proxy = new Proxy(recordObj, {
    get(target, prop): unknown {
      if (typeof prop === 'string' && prop in target) {
        return target[prop];
      }
      if (typeof prop === 'string' && prop.endsWith('Object')) {
        const baseProp = prop.slice(0, -6);
        const raw = state[baseProp];
        return typeof raw === 'string' ? JSON.parse(raw) : (raw ?? null);
      }
      if (typeof prop === 'string') {
        return state[prop];
      }
      return undefined;
    },
    set(target, prop, value): boolean {
      if (typeof prop === 'string' && prop in target) {
        target[prop] = value;
        return true;
      }
      if (typeof prop === 'string') {
        state[prop] = value;
      }
      return true;
    },
  });

  // Returning proxy typed through BaseEntity interface for unit testing without real DB connection
  return proxy as BaseEntity;
}

/**
 * Creates a self-contained in-memory `IMetadataProvider` + `IRunViewProvider`
 * supporting all Split Tests, Lists, Engagement Events, and custom audience entities.
 */
export function CreateInMemorySplitTestProvider(
  options: InMemorySplitTestProviderOptions = {},
): InMemorySplitTestProvider {
  const entities: EntityInfo[] = [
    makeEntityInfo(TEST_ENTITY_IDS.SplitTests, 'MJ: Split Tests'),
    makeEntityInfo(TEST_ENTITY_IDS.SplitTestVariants, 'MJ: Split Test Variants'),
    makeEntityInfo(TEST_ENTITY_IDS.SplitTestGoals, 'MJ: Split Test Goals'),
    makeEntityInfo(TEST_ENTITY_IDS.SplitTestAssignments, 'MJ: Split Test Assignments'),
    makeEntityInfo(TEST_ENTITY_IDS.SplitTestSnapshots, 'MJ: Split Test Snapshots'),
    makeEntityInfo(TEST_ENTITY_IDS.SplitTestGroups, 'MJ: Split Test Groups'),
    makeEntityInfo(TEST_ENTITY_IDS.EngagementEvents, 'MJ: Engagement Events'),
    makeEntityInfo(TEST_ENTITY_IDS.Lists, 'MJ: Lists'),
    makeEntityInfo(TEST_ENTITY_IDS.ListDetails, 'MJ: List Details'),
    makeEntityInfo(TEST_ENTITY_IDS.UserViews, 'MJ: User Views'),
    makeEntityInfo(TEST_ENTITY_IDS.CommunicationActivities, 'MJ: Communication Activities'),
    makeEntityInfo(TEST_ENTITY_IDS.CommunicationLogs, 'MJ: Communication Logs'),
    makeEntityInfo(TEST_ENTITY_IDS.Contacts, 'Contacts', ['ID'], ['Name', 'Region', 'Tier', 'Email']),
  ];

  const tables = new Map<string, RowRecord[]>();
  for (const entity of entities) {
    tables.set(entity.Name, []);
  }

  for (const custom of options.CustomEntities ?? []) {
    entities.push(makeEntityInfo(custom.ID, custom.Name, custom.PrimaryKeys ?? ['ID'], custom.Fields ?? []));
    tables.set(
      custom.Name,
      (custom.Rows ?? []).map((r) => ({ ...r })),
    );
  }

  const runViewSingle = async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
    const entityName = params.EntityName ?? '';
    const rows = tables.get(entityName) ?? [];
    let matched = rows.filter((row) =>
      evaluateSqlFilter(row, params.ExtraFilter, options.IgnoreMachineEventSqlFilter === true),
    );

    if (params.OrderBy) {
      const [rawField, rawDir] = params.OrderBy.trim().split(/\s+/);
      const field = normalizeSqlIdentifier(rawField);
      const desc = rawDir?.toUpperCase() === 'DESC';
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

    const totalRowCount = matched.length;
    if (params.ResultType === 'count_only') {
      return {
        Success: true,
        Results: [] as T[],
        UserViewObject: null,
        RowCount: 0,
        TotalRowCount: totalRowCount,
        ExecutionTime: 1,
        ErrorMessage: '',
      };
    }

    if (params.MaxRows && params.MaxRows > 0) {
      matched = matched.slice(0, params.MaxRows);
    }

    const results = params.ResultType === 'entity_object'
      ? matched.map((row) => createEntityProxy(entityName, tables, row) as T)
      : matched.map((row) => ({ ...row }) as T);

    return {
      Success: true,
      Results: results,
      UserViewObject: null,
      RowCount: results.length,
      TotalRowCount: totalRowCount,
      ExecutionTime: 1,
      ErrorMessage: '',
    };
  };

  const provider = {
    Tables: tables,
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
    CurrentUser: CreateTestContextUser(),
    GetTableRows(entityName: string): RowRecord[] {
      return tables.get(entityName) ?? [];
    },
    InsertRow(entityName: string, row: RowRecord): RowRecord {
      const rows = tables.get(entityName) ?? [];
      tables.set(entityName, rows);
      const withId = { ID: randomUUID(), ...row };
      rows.push(withId);
      return withId;
    },
    EntityByName(name: string): EntityInfo | undefined {
      const lower = name.trim().toLowerCase();
      return entities.find((e) => e.Name.toLowerCase() === lower);
    },
    EntityByID(id: string): EntityInfo | undefined {
      return entities.find((e) => e.ID.toLowerCase() === id.toLowerCase());
    },
    async GetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
      return createEntityProxy(entityName, tables, {}) as T;
    },
    async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
      return runViewSingle<T>(params);
    },
    async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
      const results: RunViewResult<T>[] = [];
      for (const p of paramsList) {
        results.push(await runViewSingle<T>(p));
      }
      return results;
    },
  };

  return provider as InMemorySplitTestProvider;
}
