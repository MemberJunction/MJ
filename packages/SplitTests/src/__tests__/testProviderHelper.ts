import { randomUUID } from 'node:crypto';

import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  type EntitySaveOptions,
  type EntityTransactionScope,
  type IMetadataProvider,
  type IRunViewProvider,
  type PlatformSQL,
  type PostCommitTask,
  type PostCommitToken,
  ProviderBase,
  ProviderType,
  type RunViewParams,
  type RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import type { SplitTestJsonValue } from '@memberjunction/split-tests-client';

type RowCellValue = SplitTestJsonValue | Date | object | undefined;
type RowRecord = Record<string, RowCellValue>;

interface MockEntityProxyTarget {
  LatestResult: { CompleteMessage: string };
  NewRecord(): void;
  Get(fieldName: string): RowCellValue;
  Set(fieldName: string, value: RowCellValue): void;
  GetAll(): RowRecord;
  Load(idOrKey: string | CompositeKey): Promise<boolean>;
  Save(options?: EntitySaveOptions): Promise<boolean>;
  Delete(): Promise<boolean>;
}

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
  /** When true, enforces unique (SplitTestID, SubjectKey) on MJ: Split Test Assignments saves. */
  EnforceUniqueAssignments?: boolean;
  /** When true, emulates SQL Server case-insensitive collation on SubjectKey uniqueness and equality filters. */
  CaseInsensitiveSubjectKeyUniqueness?: boolean;
  /** Optional async hook invoked right before persisting a row (useful for deterministic race tests). */
  BeforeSaveHook?: (entityName: string, state: RowRecord) => Promise<void> | void;
  /** Optional async hook invoked right before deleting a row (useful for deterministic race tests). */
  BeforeDeleteHook?: (entityName: string, state: RowRecord) => Promise<void> | void;
  /** Optional entity names whose RunView calls should fail with Success: false. */
  FailRunViewOnEntities?: string[];
  /** Optional entity names whose Save calls should fail with false. */
  FailSaveOnEntities?: string[];
  /** Optional entity names whose Delete calls should fail with false. */
  FailDeleteOnEntities?: string[];
  /** When true, omits 'MJ: Users' from metadata (for testing missing-entity fail-loud behavior). */
  OmitUsersEntity?: boolean;
  /** When true, omits 'MJ: Visitors' from metadata (for testing fail-closed visitor eligibility). */
  OmitVisitorsEntity?: boolean;
  /** When true, omits 'MJ: Jurisdictions' from metadata (for testing fail-closed jurisdiction checks). */
  OmitJurisdictionsEntity?: boolean;
  /** When true, disables automatic test-fixture seeding of consenting visitor rows on assignment creation. */
  StrictVisitors?: boolean;
  /**
   * When set (> 0), emulates MJ's entity-level `UserViewMaxRows` cap (default 1000 in SQL/PG)
   * whenever `RunViewParams.IgnoreMaxRows !== true` and `ResultType !== 'count_only'`.
   */
  UserViewMaxRows?: number;
  /** Optional per-entity `UserViewMaxRows` overrides (`0` disables the cap for that entity). */
  UserViewMaxRowsByEntity?: Record<string, number>;
}

export interface InMemorySplitTestProvider extends Omit<IMetadataProvider, 'CurrentUser'>, Omit<IRunViewProvider, 'Config'> {
  ProviderType: ProviderType;
  PlatformKey?: string;
  CurrentUser: UserInfo;
  Tables: Map<string, RowRecord[]>;
  SupportsEntityTransactions: boolean;
  readonly TransactionDepth: number;
  RecordedRunViews: RunViewParams[];
  RecordedRunViewBatches: RunViewParams[][];
  BeginEntityTransaction(): Promise<EntityTransactionScope>;
  CapturePostCommitToken(): PostCommitToken | undefined;
  RunAfterCommit(task: PostCommitTask, description?: string, token?: PostCommitToken): void;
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
  Users: '10000000-0000-0000-0000-000000000014',
  Visitors: '10000000-0000-0000-0000-000000000015',
  Jurisdictions: '10000000-0000-0000-0000-000000000016',
} as const;

export function CreateTestContextUser(id: string = '99999999-0000-0000-0000-000000000001'): UserInfo {
  return new UserInfo(undefined, {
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
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidString(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function valuesEqualLoose(actual: RowCellValue, expected: string | number | boolean): boolean {
  if (actual === null || actual === undefined) return false;
  if (typeof actual === 'boolean') {
    if (expected === 1 || expected === true || expected === '1' || expected === 'true') return actual === true;
    if (expected === 0 || expected === false || expected === '0' || expected === 'false') return actual === false;
  }
  if (typeof actual === 'number' && typeof expected === 'number') {
    return actual === expected;
  }
  const actualStr = String(actual);
  const expectedStr = String(expected);
  if (isUuidString(actualStr) && isUuidString(expectedStr)) {
    return actualStr.toLowerCase() === expectedStr.toLowerCase();
  }
  return actualStr === expectedStr;
}

function toComparableNumberOrDate(value: RowCellValue): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && value.trim() !== '') return asNum;
    const asDate = Date.parse(value);
    if (Number.isFinite(asDate)) return asDate;
  }
  return null;
}

function evaluateSqlFilter(
  row: RowRecord,
  filter: string | undefined,
  ignoreMachineEventFilter: boolean,
  caseInsensitiveSubjectKey: boolean = false,
): boolean {
  if (!filter || filter.trim().length === 0) return true;
  const cleaned = stripOuterParens(filter);

  const orParts = splitTopLevel(cleaned, 'OR');
  if (orParts.length > 1) {
    return orParts.some((part) => evaluateSqlFilter(row, part, ignoreMachineEventFilter, caseInsensitiveSubjectKey));
  }

  const andParts = splitTopLevel(cleaned, 'AND');
  if (andParts.length > 1) {
    return andParts.every((part) => evaluateSqlFilter(row, part, ignoreMachineEventFilter, caseInsensitiveSubjectKey));
  }

  const inMatch = cleaned.match(/^(\[?[A-Za-z0-9_]+\]?)\s+IN\s*\((.+)\)$/i);
  if (inMatch) {
    const field = normalizeSqlIdentifier(inMatch[1]);
    const rawItems = inMatch[2].split(',').map((s) => parseSqlLiteral(s));
    return rawItems.some((item) => valuesEqualLoose(row[field], item));
  }

  const cmpMatch = cleaned.match(/^(\[?[A-Za-z0-9_]+\]?)\s*(>=|<=|>|<)\s*(.+)$/);
  if (cmpMatch) {
    const field = normalizeSqlIdentifier(cmpMatch[1]);
    const op = cmpMatch[2];
    const expected = parseSqlLiteral(cmpMatch[3]);
    const actualVal = toComparableNumberOrDate(row[field]);
    const expectedVal = toComparableNumberOrDate(expected);
    if (actualVal === null || expectedVal === null) return false;
    if (op === '>') return actualVal > expectedVal;
    if (op === '>=') return actualVal >= expectedVal;
    if (op === '<') return actualVal < expectedVal;
    return actualVal <= expectedVal;
  }

  const eqMatch = cleaned.match(/^(\[?[A-Za-z0-9_]+\]?)\s*=\s*(.+)$/);
  if (eqMatch) {
    const field = normalizeSqlIdentifier(eqMatch[1]);
    if (ignoreMachineEventFilter && field.toLowerCase() === 'ismachineevent') {
      return true;
    }
    const expected = parseSqlLiteral(eqMatch[2]);
    if (caseInsensitiveSubjectKey && field.toLowerCase() === 'subjectkey') {
      return String(row[field] ?? '').toLowerCase() === String(expected).toLowerCase();
    }
    return valuesEqualLoose(row[field], expected);
  }

  return true;
}

function isNonNullValue(value: RowCellValue): boolean {
  return value !== null && value !== undefined;
}

function validateDatabaseCheckConstraints(entityName: string, state: RowRecord): string | null {
  if (entityName === 'MJ: Split Tests') {
    const hasOwnerEntity = isNonNullValue(state['OwnerEntityID']);
    const hasOwnerRecord = isNonNullValue(state['OwnerRecordID']);
    if (hasOwnerEntity !== hasOwnerRecord) {
      return 'CHECK constraint violation: CK_SplitTest_OwnerPair';
    }
    const minSample = state['MinSampleSizePerVariant'];
    if (minSample !== undefined && (!Number.isInteger(minSample) || Number(minSample) <= 0)) {
      return 'CHECK constraint violation: CK_SplitTest_MinSampleSizePerVariant';
    }
    const attrHours = state['AttributionWindowHours'];
    if (attrHours !== undefined && (!Number.isInteger(attrHours) || Number(attrHours) <= 0)) {
      return 'CHECK constraint violation: CK_SplitTest_AttributionWindowHours';
    }
    const holdoutCount = state['HoldoutCount'];
    if (isNonNullValue(holdoutCount) && (!Number.isInteger(holdoutCount) || Number(holdoutCount) < 0)) {
      return 'CHECK constraint violation: CK_SplitTest_HoldoutCount';
    }
  }
  if (entityName === 'MJ: Split Test Variants') {
    const fixedCount = state['FixedCount'];
    if (isNonNullValue(fixedCount) && (!Number.isInteger(fixedCount) || Number(fixedCount) < 0)) {
      return 'CHECK constraint violation: CK_SplitTestVariant_FixedCount';
    }
  }
  if (entityName === 'MJ: Split Test Assignments') {
    const hasEntity = isNonNullValue(state['EntityID']);
    const hasRecord = isNonNullValue(state['RecordID']);
    const hasVisitor = isNonNullValue(state['VisitorID']);
    if (hasEntity !== hasRecord) {
      return 'CHECK constraint violation: CK_SplitTestAssignment_EntityRecordPair';
    }
    if (!hasVisitor && !hasEntity) {
      return 'CHECK constraint violation: CK_SplitTestAssignment_HasSubject';
    }
  }
  if (entityName === 'MJ: Engagement Events') {
    const hasPrincipalEntity = isNonNullValue(state['PrincipalEntityID']);
    const hasPrincipalRecord = isNonNullValue(state['PrincipalRecordID']);
    if (hasPrincipalEntity !== hasPrincipalRecord) {
      return 'CHECK constraint violation: CK_EngagementEvent_PrincipalPair';
    }
  }
  if (entityName === 'MJ: Split Test Snapshots') {
    for (const col of ['AssignedCount', 'ExposedCount', 'ConversionsCount'] as const) {
      const val = state[col];
      if (val !== undefined && (!Number.isInteger(val) || Number(val) < 0)) {
        return `INT constraint violation: MJ: Split Test Snapshots.${col} must be a non-negative integer`;
      }
    }
  }
  return null;
}

function createEntityProxy(
  entityName: string,
  tables: Map<string, RowRecord[]>,
  initialRow: RowRecord,
  options: InMemorySplitTestProviderOptions,
): BaseEntity {
  const state: RowRecord = { ...initialRow };
  let latestResult: { CompleteMessage: string } = { CompleteMessage: '' };

  const recordObj: MockEntityProxyTarget = {
    get LatestResult(): { CompleteMessage: string } {
      return latestResult;
    },
    set LatestResult(value: { CompleteMessage: string }) {
      latestResult = value;
    },
    NewRecord(): void {
      for (const key of Object.keys(state)) {
        delete state[key];
      }
      state['ID'] = randomUUID();
    },
    Get(fieldName: string): RowCellValue {
      return state[fieldName];
    },
    Set(fieldName: string, value: RowCellValue): void {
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
      if (options.BeforeSaveHook) {
        await options.BeforeSaveHook(entityName, state);
      }
      if (options.FailSaveOnEntities?.includes(entityName)) {
        recordObj.LatestResult = { CompleteMessage: `Simulated save failure on ${entityName}` };
        return false;
      }
      const constraintViolation = validateDatabaseCheckConstraints(entityName, state);
      if (constraintViolation) {
        recordObj.LatestResult = { CompleteMessage: constraintViolation };
        return false;
      }
      const rows = tables.get(entityName) ?? [];
      tables.set(entityName, rows);
      if (!state['ID']) {
        state['ID'] = randomUUID();
      }
      const idx = rows.findIndex(
        (r) => String(r['ID'] ?? '').toLowerCase() === String(state['ID']).toLowerCase(),
      );
      if (
        options.EnforceUniqueAssignments &&
        entityName === 'MJ: Split Test Assignments'
      ) {
        const incomingSubjectKey = String(state['SubjectKey'] ?? '');
        const conflict = rows.find(
          (r, rowIdx) => {
            if (rowIdx === idx) return false;
            if (String(r['SplitTestID'] ?? '').toLowerCase() !== String(state['SplitTestID'] ?? '').toLowerCase()) {
              return false;
            }
            const existingKey = String(r['SubjectKey'] ?? '');
            return options.CaseInsensitiveSubjectKeyUniqueness
              ? existingKey.toLowerCase() === incomingSubjectKey.toLowerCase()
              : existingKey === incomingSubjectKey;
          },
        );
        if (conflict) {
          recordObj.LatestResult = {
            CompleteMessage: `Unique key violation on (SplitTestID, SubjectKey) for '${String(state['SubjectKey'] ?? '')}'`,
          };
          return false;
        }
      }
      if (idx >= 0) {
        rows[idx] = { ...state };
      } else {
        rows.push({ ...state });
      }
      const hasCustomVisitors = (options.CustomEntities ?? []).some(
        (c) => c.Name.trim().toLowerCase() === 'mj: visitors',
      );
      if (
        !options.OmitVisitorsEntity &&
        !hasCustomVisitors &&
        !options.StrictVisitors &&
        entityName === 'MJ: Split Test Assignments'
      ) {
        const vid = state['VisitorID'];
        if (typeof vid === 'string' && vid.trim().length > 0) {
          const visitorRows = tables.get('MJ: Visitors') ?? [];
          tables.set('MJ: Visitors', visitorRows);
          if (!visitorRows.some((v) => String(v['ID'] ?? '').toLowerCase() === vid.trim().toLowerCase())) {
            visitorRows.push({
              ID: vid,
              IsErased: false,
              TrackingConsentState: 'Granted',
              MergedIntoVisitorID: null,
              JurisdictionID: null,
              Configuration: null,
            });
          }
        }
      }
      return true;
    },
    async Delete(): Promise<boolean> {
      if (options.BeforeDeleteHook) {
        await options.BeforeDeleteHook(entityName, state);
      }
      if (options.FailDeleteOnEntities?.includes(entityName)) {
        recordObj.LatestResult = { CompleteMessage: `Simulated delete failure on ${entityName}` };
        return false;
      }
      const rows = tables.get(entityName) ?? [];
      const idx = rows.findIndex(
        (r) => String(r['ID'] ?? '').toLowerCase() === String(state['ID']).toLowerCase(),
      );
      if (idx < 0) {
        recordObj.LatestResult = {
          CompleteMessage: `Record '${String(state['ID'] ?? '')}' not found in ${entityName}`,
        };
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

  const baseTarget = Object.create(BaseEntity.prototype) as BaseEntity;
  Object.defineProperties(baseTarget, Object.getOwnPropertyDescriptors(recordObj));
  const proxy = new Proxy(baseTarget, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(target, prop)) {
        return Reflect.get(target, prop);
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
    set(target, prop, value: RowCellValue): boolean {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(target, prop)) {
        Reflect.set(target, prop, value);
        return true;
      }
      if (typeof prop === 'string') {
        state[prop] = value;
      }
      return true;
    },
  });

  return proxy;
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
  if (!options.OmitUsersEntity) {
    entities.push(makeEntityInfo(TEST_ENTITY_IDS.Users, 'MJ: Users', ['ID'], ['Name', 'Email', 'Type']));
  }
  const hasCustomVisitors = (options.CustomEntities ?? []).some(
    (c) => c.Name.trim().toLowerCase() === 'mj: visitors',
  );
  const hasCustomJurisdictions = (options.CustomEntities ?? []).some(
    (c) => c.Name.trim().toLowerCase() === 'mj: jurisdictions',
  );
  if (!options.OmitVisitorsEntity && !hasCustomVisitors) {
    entities.push(
      makeEntityInfo(TEST_ENTITY_IDS.Visitors, 'MJ: Visitors', ['ID'], [
        'IsErased',
        'TrackingConsentState',
        'MergedIntoVisitorID',
        'JurisdictionID',
        'Configuration',
      ]),
    );
  }
  if (!options.OmitJurisdictionsEntity && !hasCustomJurisdictions) {
    entities.push(makeEntityInfo(TEST_ENTITY_IDS.Jurisdictions, 'MJ: Jurisdictions', ['ID'], ['Code', 'Name']));
  }
  const autoSeedVisitors = !options.OmitVisitorsEntity && !hasCustomVisitors && !options.StrictVisitors;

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

  const recordedRunViews: RunViewParams[] = [];
  const recordedRunViewBatches: RunViewParams[][] = [];
  let txDepth = 0;

  const cloneTablesSnapshot = (): Map<string, RowRecord[]> => {
    const snap = new Map<string, RowRecord[]>();
    for (const [key, list] of tables.entries()) {
      snap.set(
        key,
        list.map((r) => ({ ...r })),
      );
    }
    return snap;
  };

  const restoreTablesSnapshot = (snap: Map<string, RowRecord[]>): void => {
    tables.clear();
    for (const [key, list] of snap.entries()) {
      tables.set(
        key,
        list.map((r) => ({ ...r })),
      );
    }
  };

  const toSqlString = (val: string | PlatformSQL | undefined): string | undefined =>
    typeof val === 'string' ? val : val?.default;

  const runViewSingle = async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
    recordedRunViews.push({ ...params });
    const entityName = params.EntityName ?? '';
    if (options.FailRunViewOnEntities?.includes(entityName)) {
      return {
        Success: false,
        Results: [] as T[],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: `Simulated RunView failure on ${entityName}`,
      };
    }
    const rows = tables.get(entityName) ?? [];
    let matched = rows.filter((row) =>
      evaluateSqlFilter(
        row,
        toSqlString(params.ExtraFilter),
        options.IgnoreMachineEventSqlFilter === true,
        options.CaseInsensitiveSubjectKeyUniqueness === true,
      ),
    );

    const orderByStr = toSqlString(params.OrderBy);
    if (orderByStr) {
      const [rawField, rawDir] = orderByStr.trim().split(/\s+/);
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
        RowCount: 0,
        TotalRowCount: totalRowCount,
        ExecutionTime: 1,
        ErrorMessage: '',
      };
    }

    const explicitMaxRows = params.MaxRows && params.MaxRows > 0 ? params.MaxRows : undefined;
    const entityCap =
      options.UserViewMaxRowsByEntity && entityName in options.UserViewMaxRowsByEntity
        ? options.UserViewMaxRowsByEntity[entityName]
        : options.UserViewMaxRows;
    const userViewCap =
      params.IgnoreMaxRows !== true && entityCap && entityCap > 0
        ? entityCap
        : undefined;
    const effectiveLimit =
      explicitMaxRows !== undefined && userViewCap !== undefined
        ? Math.min(explicitMaxRows, userViewCap)
        : (explicitMaxRows ?? userViewCap);
    if (effectiveLimit !== undefined) {
      matched = matched.slice(0, effectiveLimit);
    }

    const results = params.ResultType === 'entity_object'
      ? matched.map((row) => createEntityProxy(entityName, tables, row, options) as T)
      : matched.map((row) => ({ ...row }) as T);

    return {
      Success: true,
      Results: results,
      RowCount: results.length,
      TotalRowCount: totalRowCount,
      ExecutionTime: 1,
      ErrorMessage: '',
    };
  };

  const pendingPostCommit: Array<{ Depth: number; Task: PostCommitTask }> = [];

  const provider = {
    ProviderType: ProviderType.Database,
    PlatformKey: undefined as string | undefined,
    Tables: tables,
    SupportsEntityTransactions: true,
    get TransactionDepth(): number {
      return txDepth;
    },
    RecordedRunViews: recordedRunViews,
    RecordedRunViewBatches: recordedRunViewBatches,
    CapturePostCommitToken(): PostCommitToken {
      return {
        Epoch: txDepth > 0 ? 1 : null,
        FrameIds: txDepth > 0 ? [txDepth] : [],
      };
    },
    RunAfterCommit(task: PostCommitTask, _description?: string, _token?: PostCommitToken): void {
      if (txDepth > 0) {
        pendingPostCommit.push({ Depth: txDepth, Task: task });
      } else {
        void Promise.resolve(task());
      }
    },
    async BeginEntityTransaction(): Promise<EntityTransactionScope> {
      const isNested = txDepth > 0;
      txDepth += 1;
      const frameDepth = txDepth;
      const snapshot = cloneTablesSnapshot();
      let settled = false;
      return {
        IsNested: isNested,
        async Commit(): Promise<void> {
          if (settled) return;
          settled = true;
          txDepth = Math.max(0, txDepth - 1);
          if (txDepth === 0) {
            const tasks = pendingPostCommit.splice(0, pendingPostCommit.length);
            for (const item of tasks) {
              await item.Task();
            }
          }
        },
        async Rollback(): Promise<void> {
          if (settled) return;
          settled = true;
          txDepth = Math.max(0, txDepth - 1);
          // Discard post-commit tasks registered at or inside this rolled-back transaction frame.
          for (let i = pendingPostCommit.length - 1; i >= 0; i--) {
            if (pendingPostCommit[i].Depth >= frameDepth) {
              pendingPostCommit.splice(i, 1);
            }
          }
          restoreTablesSnapshot(snapshot);
        },
      };
    },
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
      const withId: RowRecord = { ID: randomUUID(), ...row };
      rows.push(withId);
      if (autoSeedVisitors && entityName === 'MJ: Split Test Assignments') {
        const vid = withId['VisitorID'];
        if (typeof vid === 'string' && vid.trim().length > 0) {
          const visitorRows = tables.get('MJ: Visitors') ?? [];
          tables.set('MJ: Visitors', visitorRows);
          if (!visitorRows.some((v) => String(v['ID'] ?? '').toLowerCase() === vid.trim().toLowerCase())) {
            visitorRows.push({
              ID: vid,
              IsErased: false,
              TrackingConsentState: 'Granted',
              MergedIntoVisitorID: null,
              JurisdictionID: null,
              Configuration: null,
            });
          }
        }
      }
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
      return createEntityProxy(entityName, tables, {}, options) as T;
    },
    async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
      return runViewSingle<T>(params);
    },
    async RunViews<T>(paramsList: RunViewParams[]): Promise<RunViewResult<T>[]> {
      recordedRunViewBatches.push(paramsList.map((p) => ({ ...p })));
      const results: RunViewResult<T>[] = [];
      for (const p of paramsList) {
        results.push(await runViewSingle<T>(p));
      }
      return results;
    },
  };

  const instance = Object.create(ProviderBase.prototype) as InMemorySplitTestProvider;
  Object.defineProperties(instance, Object.getOwnPropertyDescriptors(provider));
  return instance;
}
