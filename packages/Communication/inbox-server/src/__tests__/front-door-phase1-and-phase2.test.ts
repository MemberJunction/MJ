import { MJInboxMessageEntityServer } from '../entities/MJInboxMessageEntityServer.server';
import { DrainFailedInboxRevocationTasks } from '../engine/inbox-service';
import { MJInboxThreadEntityServer } from '../entities/MJInboxThreadEntityServer.server';
import { BaseEmbeddings } from '@memberjunction/ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentUploadIngestor } from '@memberjunction/content-pipeline';
import {
  BaseEntity,
  CompositeKey,
  type EntityFieldInfo,
  EntityInfo,
  type IMetadataProvider,
  UserInfo,
} from '@memberjunction/core';
import {
  BaseResponse,
  VectorDBBase,
  type BaseRequestParams,
  type CreateIndexParams,
  type IndexList,
  type ListVectorIDsParams,
  type ListVectorIDsResult,
  type QueryOptions,
  type UpdateOptions,
  type VectorRecord,
} from '@memberjunction/ai-vectordb';
import { GraphEngine, type MJInboxEntityLinkEntity, type MJInboxMessageEntity, type MJInboxThreadEntity } from '@memberjunction/core-entities';
import { SearchEngine } from '@memberjunction/search-engine';
import { MJEventType, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseInboxAgentExtension,
  CanonicalInboxAttachmentId,
  FormatInboxMessageVectorID,
  InboxSemanticVectorService,
  ReplaceAttachmentVectorIds,
  type InboxFrontDoorContext,
  BuildDeterministicFrontDoorContext,
  BuildDraftGroundingFromFrontDoorContext,
  BuildInboxVectorRoutingMetadata,
  BuildMandatoryInboxVectorPreFilter,
  BuildSafeInboxViewOrderBy,
  CompareThreadsBySafeOrderBy,
  CompileInboxSmartFilterPrompt,
  CompileSafeInboxViewWhereClause,
  CreateInboxAttachmentContentPipelineConfig,
  CreatePrincipalContext,
  DEFAULT_INBOX_PII_REDACTION_MODE_ID,
  DeleteInboxUserView,
  DetectCrossSystemDiscrepancies,
  DeterministicT0Resolver,
  DiscoverEmailTargetsFromMetadata,
  ExtractInboxUserViewWhereClause,
  ExtractSenderCandidatesFromMetadata,
  GetInboxSemanticVectorService,
  INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY,
  INBOX_HMAC_SECRET_ENV,
  INBOX_SPACE_GRANT_REVOKED_EVENT_CODE,
  INBOX_VECTOR_ROUTING_METADATA_KEYS,
  InboxAIService,
  InboxService,
  LoadConfirmedSenderResolutions,
  LoadInboxServer,
  ParseSafeInboxSortClauses,
  PrepareInboxMessageTextForEmbedding,
  ResolveInboxRedactionPolicy,
  SaveInboxUserView,
  SegmentInboxAttachmentText,
  SENDER_CONFIRMATION_MARKER_JSON,
  StripQuotedEmailContent,
  WaitForPendingInboxRevocationTasks,
  type InboxHookEvent,
  type InboxPrincipalContext,
  type InboxSlotContext,
  type InboxSlotContribution,
  type InboxUISlotName,
  type PrincipalScopedInboxTools,
} from '../index.js';

LoadInboxServer();

const TEST_SECRET = 'front-door-phase1-phase2-unit-test-hmac';
const USER_ALICE_ID = '31000000-0000-4000-8000-00000000a001';
const USER_BOB_ID = '31000000-0000-4000-8000-00000000b002';
const ACCOUNT_ALICE_ID = '51000000-0000-4000-8000-00000000a001';
const ACCOUNT_BOB_ID = '51000000-0000-4000-8000-00000000b002';
const CHANNEL_OUTLOOK_ID = '41000000-0000-4000-8000-000000000001';

// Arbitrary non-bizapps entities — zero coupling to bizapps-common or People!
const ENTITY_USERS_ID = '61000000-0000-4000-8000-000000000001';
const ENTITY_MEMBER_CONTACTS_ID = '61000000-0000-4000-8000-000000000010';
const ENTITY_LMS_RECORDS_ID = '61000000-0000-4000-8000-000000000011';
const ENTITY_AMS_PROFILES_ID = '61000000-0000-4000-8000-000000000012';
const ENTITY_LEGAL_CASES_ID = '61000000-0000-4000-8000-000000000013';
const ENTITY_INBOX_THREADS_ID = '61000000-0000-4000-8000-000000000020';
const ENTITY_INBOX_MESSAGES_ID = '61000000-0000-4000-8000-000000000021';
const ENTITY_INBOX_LINKS_ID = '61000000-0000-4000-8000-000000000022';
const ENTITY_GRAPHS_ID = '61000000-0000-4000-8000-000000000023';
const ENTITY_GRAPH_EDGES_ID = '61000000-0000-4000-8000-000000000024';
const ENTITY_USER_VIEWS_ID = '61000000-0000-4000-8000-000000000025';
const ENTITY_USER_SETTINGS_ID = '61000000-0000-4000-8000-000000000026';
const ENTITY_PII_REDACTION_MODES_ID = '61000000-0000-4000-8000-000000000027';

const RECORD_ELENA_CONTACT_ID = '71000000-0000-4000-8000-000000000001';
const RECORD_ELENA_USER_ID = '71000000-0000-4000-8000-000000000002';
const RECORD_MAYA_ONE_ID = '71000000-0000-4000-8000-000000000101';
const RECORD_MAYA_TWO_ID = '71000000-0000-4000-8000-000000000102';
const RECORD_LMS_MAYA_ID = '71000000-0000-4000-8000-000000000201';
const RECORD_AMS_MAYA_ID = '71000000-0000-4000-8000-000000000202';
const RECORD_LEGAL_CASE_ID = '71000000-0000-4000-8000-000000000301';

const THREAD_ONE_ID = '81000000-0000-4000-8000-000000000001';
const MSG_ONE_ID = '82000000-0000-4000-8000-000000000001';
const PERSONAL_GRAPH_ALICE_ID = '91000000-0000-4000-8000-000000000001';
const PERSONAL_EDGE_LEGAL_ID = '92000000-0000-4000-8000-000000000001';
const STD_VIEW_INBOX_ID = '93000000-0000-4000-8000-000000000001';
const STD_VIEW_NEEDS_REPLY_ID = '93000000-0000-4000-8000-000000000002';

interface TestRow extends Record<string, unknown> {
  ID: string;
}

function makeUser(id: string = USER_ALICE_ID, name: string = 'Alice Admin', email: string = 'alice@acme.org'): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: email,
    Type: 'Owner',
    IsActive: true,
    IsOwner: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

function makeField(
  name: string,
  opts: Partial<{
    IsPrimaryKey: boolean;
    IsNameField: boolean;
    ExtendedType: string | null;
    DefaultInView: boolean;
    IncludeInUserSearchAPI: boolean;
    MaxLength: number;
  }> = {},
): EntityFieldInfo {
  return {
    Name: name,
    IsPrimaryKey: opts.IsPrimaryKey ?? false,
    IsNameField: opts.IsNameField ?? false,
    ExtendedType: opts.ExtendedType ?? null,
    DefaultInView: opts.DefaultInView ?? false,
    IncludeInUserSearchAPI: opts.IncludeInUserSearchAPI ?? false,
    MaxLength: opts.MaxLength ?? 500,
    NeedsQuotes: true,
  } as unknown as EntityFieldInfo;
}

function makeEntityInfo(
  id: string,
  name: string,
  fields: EntityFieldInfo[],
  opts: { CanRead?: boolean; IncludeInAPI?: boolean } = {},
): EntityInfo {
  const pkFields = fields.filter((f) => f.IsPrimaryKey);
  const nameField = fields.find((f) => f.IsNameField) ?? fields[1] ?? fields[0];
  const resolvedPks = pkFields.length > 0 ? pkFields : [fields[0]!];
  return {
    ID: id,
    Name: name,
    IncludeInAPI: opts.IncludeInAPI ?? true,
    Fields: fields,
    FirstPrimaryKey: resolvedPks[0]!,
    PrimaryKeys: resolvedPks,
    NameField: nameField,
    FieldLevelSecurityApplies: false,
    get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
    GetUserPermisions: () => ({ CanRead: opts.CanRead ?? true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    CheckPermissions: () => opts.CanRead ?? true,
    get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
    GetDeniedReadFields: () => new Set<string>(),
  } as unknown as EntityInfo;
}

/**
 * In-memory `VectorDBBase` supporting native `$and`/`$or`/`$eq`/`$in` metadata pre-filtering
 * BEFORE cosine similarity `topK` truncation (matching pgvector/Pinecone pre-filter semantics).
 */
class PreFilteringMemoryVectorDB extends VectorDBBase {
  public readonly Records = new Map<string, VectorRecord>();
  public readonly RecordedFilters: Array<object | undefined> = [];

  constructor() {
    super('unit-test-memory-vector-db');
  }

  public override ListIndexes(): IndexList {
    return { indexes: [] };
  }
  public override GetIndex(_params: BaseRequestParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public override CreateIndex(_params: CreateIndexParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public override DeleteIndex(_params: BaseRequestParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public override EditIndex(_params: BaseRequestParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public override CreateRecord(record: VectorRecord): BaseResponse {
    this.Records.set(record.id, record);
    return { success: true, message: '', data: null };
  }
  public override CreateRecords(records: VectorRecord[]): BaseResponse {
    for (const r of records) {
      this.Records.set(r.id, r);
    }
    return { success: true, message: '', data: null };
  }
  public override CreateOrUpdateRecords(records: VectorRecord[]): BaseResponse {
    return this.CreateRecords(records);
  }
  public override GetRecord(param: BaseRequestParams): BaseResponse {
    return { success: true, message: '', data: this.Records.get(param.id) ?? null };
  }
  public override GetRecords(params: BaseRequestParams): BaseResponse {
    return { success: true, message: '', data: this.Records.get(params.id) ?? null };
  }
  public override UpdateRecord(record: UpdateOptions): BaseResponse {
    const existing = this.Records.get(record.id);
    if (existing) {
      this.Records.set(record.id, {
        ...existing,
        values: record.values ?? existing.values,
        metadata: record.metadata ?? existing.metadata,
      });
    }
    return { success: true, message: '', data: null };
  }
  public override UpdateRecords(records: UpdateOptions | UpdateOptions[]): BaseResponse {
    const list = Array.isArray(records) ? records : [records];
    for (const r of list) this.UpdateRecord(r);
    return { success: true, message: '', data: null };
  }
  public override DeleteRecord(record: VectorRecord): BaseResponse {
    this.Records.delete(record.id);
    return { success: true, message: '', data: null };
  }
  public override DeleteRecords(records: VectorRecord[]): BaseResponse {
    for (const r of records) {
      this.Records.delete(r.id);
    }
    return { success: true, message: '', data: null };
  }
  public override DeleteAllRecords(): BaseResponse {
    this.Records.clear();
    return { success: true, message: '', data: null };
  }
  public override async ListVectorIDs(_params: ListVectorIDsParams): Promise<ListVectorIDsResult> {
    return { ids: [...this.Records.keys()], hasMore: false };
  }

  public override QueryIndex(params: QueryOptions): BaseResponse {
    this.RecordedFilters.push(params.filter);
    const filterObj = params.filter as Record<string, unknown> | undefined;
    const candidates: Array<{ id: string; score: number; metadata?: Record<string, unknown> }> = [];
    for (const rec of this.Records.values()) {
      const meta = (rec.metadata ?? {}) as Record<string, unknown>;
      if (filterObj && !evaluateVectorFilter(meta, filterObj)) {
        continue;
      }
      const score = cosineSimilarity(params.vector ?? [], rec.values);
      candidates.push({ id: rec.id, score, metadata: meta });
    }
    candidates.sort((a, b) => b.score - a.score);
    const topK = Math.max(1, params.topK ?? 10);
    return {
      success: true,
      message: '',
      data: { matches: candidates.slice(0, topK) },
    };
  }
}

function evaluateVectorFilter(meta: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  if ('$and' in filter && Array.isArray(filter['$and'])) {
    return (filter['$and'] as Array<Record<string, unknown>>).every((sub) => evaluateVectorFilter(meta, sub));
  }
  if ('$or' in filter && Array.isArray(filter['$or'])) {
    return (filter['$or'] as Array<Record<string, unknown>>).some((sub) => evaluateVectorFilter(meta, sub));
  }
  for (const [field, cond] of Object.entries(filter)) {
    const val = meta[field];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      const condObj = cond as Record<string, unknown>;
      if ('$eq' in condObj) {
        if (String(val ?? '').toLowerCase() !== String(condObj['$eq'] ?? '').toLowerCase()) return false;
      } else if ('$in' in condObj && Array.isArray(condObj['$in'])) {
        const set = new Set((condObj['$in'] as unknown[]).map((v) => String(v ?? '').toLowerCase()));
        if (!set.has(String(val ?? '').toLowerCase())) return false;
      } else {
        return false;
      }
    } else if (String(val ?? '').toLowerCase() !== String(cond ?? '').toLowerCase()) {
      return false;
    }
  }
  return true;
}

function cosineSimilarity(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function buildMockProvider(options: {
  Entities: EntityInfo[];
  Tables: Map<string, TestRow[]>;
  RevokedRecordKeys?: Set<string>;
  ExecutedQueries?: Array<{ EntityName: string; ExtraFilter: string; OrderBy?: string }>;
}): IMetadataProvider {
  const { Entities, Tables, RevokedRecordKeys = new Set<string>(), ExecutedQueries = [] } = options;
  if (!Tables.has('MJ: Inbox Channel Types') && Tables.has('MJ: Inbox Accounts')) {
    const seenCt = new Set<string>();
    const defaults: TestRow[] = [];
    for (const acct of Tables.get('MJ: Inbox Accounts') ?? []) {
      const ctId = typeof acct['ChannelTypeID'] === 'string' ? acct['ChannelTypeID'] : '';
      if (ctId && !seenCt.has(ctId.toLowerCase())) {
        seenCt.add(ctId.toLowerCase());
        defaults.push({
          ID: ctId,
          Name: 'OutlookGraph',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'First Party',
          IsActive: true,
          CapabilitiesJSON: '{}',
        });
      }
    }
    if (defaults.length > 0) {
      Tables.set('MJ: Inbox Channel Types', defaults);
    }
  }
  let nextSeq = 1;

  const wrapEntity = (entityName: string, row: TestRow, isSaved: boolean): Record<string, unknown> => {
    const entityInfo = Entities.find((e) => e.Name === entityName);
    const wrapped: Record<string, unknown> = {
      ...row,
      IsSaved: isSaved,
      EntityInfo: entityInfo,
      PrimaryKey: CompositeKey.FromID(row.ID),
      LatestResult: { Success: true, CompleteMessage: '' },
      async LoadFromData(data: Record<string, unknown>): Promise<boolean> {
        for (const [k, v] of Object.entries(data)) {
          this[k] = v;
        }
        return true;
      },
      GetAll(): Record<string, unknown> {
        const plain: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(this)) {
          if (typeof v !== 'function' && k !== 'EntityInfo' && k !== 'PrimaryKey' && k !== 'LatestResult' && k !== 'IsSaved') {
            plain[k] = v;
          }
        }
        return plain;
      },
      async Save(): Promise<boolean> {
        const list = Tables.get(entityName) ?? [];
        if (!Tables.has(entityName)) Tables.set(entityName, list);
        const snap = this.GetAll() as TestRow;
        if (!snap.ID) {
          snap.ID = `99000000-0000-4000-8000-${String(nextSeq++).padStart(12, '0')}`;
          this.ID = snap.ID;
        }
        const idx = list.findIndex((r) => UUIDsEqual(r.ID, snap.ID));
        if (idx >= 0) list[idx] = snap;
        else list.push(snap);
        this.IsSaved = true;
        return true;
      },
      async Delete(): Promise<boolean> {
        const list = Tables.get(entityName) ?? [];
        const idx = list.findIndex((r) => UUIDsEqual(r.ID, String(this.ID)));
        if (idx >= 0) {
          list.splice(idx, 1);
          return true;
        }
        return false;
      },
    };
    return wrapped;
  };

  const evaluateFilter = (entityName: string, rows: TestRow[], extraFilter: string): TestRow[] => {
    const visible = rows.filter((r) => !RevokedRecordKeys.has(`${entityName.toLowerCase()}|${String(r.ID).toLowerCase()}`));
    const f = (extraFilter ?? '').trim();
    if (!f) return visible;

    const lowerInMatches = [...f.matchAll(/LOWER\((\w+)\)\s+IN\s*\(([^)]+)\)/gi)];
    if (lowerInMatches.length > 0) {
      return visible.filter((row) =>
        lowerInMatches.some((m) => {
          const col = m[1]!;
          const vals = new Set(
            m[2]!
              .split(',')
              .map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase()),
          );
          return vals.has(String(row[col] ?? '').trim().toLowerCase());
        }),
      );
    }

    return visible.filter((row) => evaluateSqlPredicate(row, f));
  };

  const provider = {
    Entities,
    EntityByName(name: string): EntityInfo | undefined {
      return Entities.find((e) => e.Name.toLowerCase() === name.toLowerCase());
    },
    async GetEntityObject<T>(entityName: string): Promise<T> {
      const id = `98000000-0000-4000-8000-${String(nextSeq++).padStart(12, '0')}`;
      return wrapEntity(entityName, { ID: id }, false) as unknown as T;
    },
    async RunView<T>(params: { EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number; ResultType?: string }) {
      ExecutedQueries.push({
        EntityName: params.EntityName,
        ExtraFilter: params.ExtraFilter ?? '',
        OrderBy: params.OrderBy,
      });
      const rows = Tables.get(params.EntityName) ?? [];
      let matched = evaluateFilter(params.EntityName, rows, params.ExtraFilter ?? '');
      if (params.MaxRows && params.MaxRows > 0) {
        matched = matched.slice(0, params.MaxRows);
      }
      const results =
        params.ResultType === 'entity_object'
          ? matched.map((r) => wrapEntity(params.EntityName, r, true))
          : matched.map((r) => ({ ...r }));
      return {
        Success: true,
        Results: results as unknown as T[],
        RowCount: results.length,
        TotalRowCount: results.length,
      };
    },
  };
  return provider as unknown as IMetadataProvider;
}

function evaluateSqlPredicate(row: TestRow, rawExpr: string): boolean {
  let expr = rawExpr.trim();
  while (expr.startsWith('(') && expr.endsWith(')') && isOuterBalanced(expr)) {
    expr = expr.slice(1, -1).trim();
  }
  const orParts = splitTopLevelKeyword(expr, 'OR');
  if (orParts.length > 1) {
    return orParts.some((p) => evaluateSqlPredicate(row, p));
  }
  const andParts = splitTopLevelKeyword(expr, 'AND');
  if (andParts.length > 1) {
    return andParts.every((p) => evaluateSqlPredicate(row, p));
  }

  const isNullMatch = /^(\w+)\s+IS\s+NULL$/i.exec(expr);
  if (isNullMatch) {
    const val = row[isNullMatch[1]!];
    return val === null || val === undefined || val === '';
  }
  const isNotNullMatch = /^(\w+)\s+IS\s+NOT\s+NULL$/i.exec(expr);
  if (isNotNullMatch) {
    const val = row[isNotNullMatch[1]!];
    return val !== null && val !== undefined && val !== '';
  }
  const notInMatch = /^(\w+)\s+NOT\s+IN\s*\(([^)]+)\)$/i.exec(expr);
  if (notInMatch) {
    const vals = parseSqlList(notInMatch[2]!);
    return !vals.has(String(row[notInMatch[1]!] ?? '').toLowerCase());
  }
  const inMatch = /^(\w+)\s+IN\s*\(([^)]+)\)$/i.exec(expr);
  if (inMatch) {
    const vals = parseSqlList(inMatch[2]!);
    return vals.has(String(row[inMatch[1]!] ?? '').toLowerCase());
  }
  const likeMatch = /^(\w+)\s+LIKE\s+'([^']*)'(?:\s+ESCAPE\s+'[^']*')?$/i.exec(expr);
  if (likeMatch) {
    const needle = likeMatch[2]!.replace(/^%|%$/g, '').replace(/\\([%_[\]\\])/g, '$1').toLowerCase();
    return String(row[likeMatch[1]!] ?? '').toLowerCase().includes(needle);
  }
  const neqMatch = /^(\w+)\s*<>\s*(.+)$/.exec(expr);
  if (neqMatch) {
    return !sqlScalarEquals(row[neqMatch[1]!], neqMatch[2]!);
  }
  const eqMatch = /^(\w+)\s*=\s*(.+)$/.exec(expr);
  if (eqMatch) {
    return sqlScalarEquals(row[eqMatch[1]!], eqMatch[2]!);
  }
  const lteMatch = /^(\w+)\s*<=\s*(.+)$/.exec(expr);
  if (lteMatch) {
    const v = row[lteMatch[1]!];
    return v !== null && v !== undefined && String(v) <= stripQuotes(lteMatch[2]!);
  }
  const gtMatch = /^(\w+)\s*>\s*(.+)$/.exec(expr);
  if (gtMatch) {
    const v = row[gtMatch[1]!];
    return v !== null && v !== undefined && String(v) > stripQuotes(gtMatch[2]!);
  }
  return true;
}

function isOuterBalanced(s: string): boolean {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth === 0 && i < s.length - 1) return false;
    }
  }
  return depth === 0;
}

function splitTopLevelKeyword(expr: string, kw: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  const upper = expr.toUpperCase();
  const token = ` ${kw} `;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === "'") inQuote = !inQuote;
    else if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (depth === 0 && upper.slice(i, i + token.length) === token) {
        parts.push(expr.slice(start, i).trim());
        start = i + token.length;
        i += token.length - 1;
      }
    }
  }
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}

function parseSqlList(raw: string): Set<string> {
  return new Set(
    raw
      .split(',')
      .map((s) => stripQuotes(s).toLowerCase()),
  );
}

function stripQuotes(raw: string): string {
  return raw.trim().replace(/^'|'$/g, '').replace(/''/g, "'");
}

function sqlScalarEquals(actual: unknown, rawExpected: string): boolean {
  const expected = stripQuotes(rawExpected);
  if (typeof actual === 'boolean') {
    return (actual ? '1' : '0') === expected || String(actual) === expected.toLowerCase();
  }
  return String(actual ?? '').toLowerCase() === expected.toLowerCase();
}

const receivedRevocationEvents: InboxHookEvent[] = [];

@RegisterClass(BaseInboxAgentExtension, 'TestRevocationObserverExtension')
class TestRevocationObserverExtension extends BaseInboxAgentExtension {
  public readonly DriverClass = 'TestRevocationObserverExtension';
  public readonly UISlots: ReadonlyArray<InboxUISlotName> = [];
  public readonly SubscribedEvents = ['SpaceGrantRevoked'] as const;

  public async GetSlotContribution(
    _principal: InboxPrincipalContext,
    _slot: InboxUISlotName,
    _context: InboxSlotContext,
  ): Promise<InboxSlotContribution | null> {
    return null;
  }

  public async OnInboxEvent(
    _principal: InboxPrincipalContext,
    event: InboxHookEvent,
    _tools: PrincipalScopedInboxTools,
  ): Promise<void> {
    receivedRevocationEvents.push(event);
  }
}

void TestRevocationObserverExtension;

function createBaseEntities(): EntityInfo[] {
  return [
    makeEntityInfo(ENTITY_USERS_ID, 'MJ: Users', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true, DefaultInView: true }),
      makeField('Email', { ExtendedType: 'Email', DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_MEMBER_CONTACTS_ID, 'Acme: Member Contacts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('FullName', { IsNameField: true, DefaultInView: true }),
      makeField('PrimaryEmail', { ExtendedType: 'Email', DefaultInView: true }),
      makeField('Title', { DefaultInView: true }),
      makeField('AccountName', { DefaultInView: true }),
      makeField('RenewalDate', { DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_LMS_RECORDS_ID, 'LMS: Member Records', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('LearnerName', { IsNameField: true, DefaultInView: true }),
      makeField('Credits', { DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_AMS_PROFILES_ID, 'AMS: Member Profiles', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('MemberName', { IsNameField: true, DefaultInView: true }),
      makeField('Credits', { DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_LEGAL_CASES_ID, 'Legal: Case Notes', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('CaseTitle', { IsNameField: true, DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
      makeField('Owner', { DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_INBOX_THREADS_ID, 'MJ: Inbox Threads', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Subject', { IsNameField: true, DefaultInView: true }),
      makeField('Snippet', { DefaultInView: true }),
    ]),
    makeEntityInfo(ENTITY_INBOX_MESSAGES_ID, 'MJ: Inbox Messages', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Subject', { IsNameField: true }),
      makeField('BodyPlainText'),
      makeField('SenderAddress', { ExtendedType: 'Email' }),
      makeField('SenderName'),
    ]),
    makeEntityInfo(ENTITY_INBOX_LINKS_ID, 'MJ: Inbox Entity Links', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('TargetDisplayName', { IsNameField: true }),
      makeField('TextQuoteAnchorJSON'),
    ]),
    makeEntityInfo(ENTITY_GRAPHS_ID, 'MJ: Graphs', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true }),
    ]),
    makeEntityInfo(ENTITY_GRAPH_EDGES_ID, 'MJ: Graph Edges', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('RelationshipType', { IsNameField: true }),
    ]),
    makeEntityInfo(ENTITY_USER_VIEWS_ID, 'MJ: User Views', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true }),
    ]),
    makeEntityInfo(ENTITY_USER_SETTINGS_ID, 'MJ: User Settings', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Setting', { IsNameField: true }),
    ]),
    makeEntityInfo(ENTITY_PII_REDACTION_MODES_ID, 'MJ: Redaction Modes', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true }),
    ]),
  ];
}

afterEach(() => {
  GetInboxSemanticVectorService().Reset();
  receivedRevocationEvents.length = 0;
  delete process.env[INBOX_HMAC_SECRET_ENV];
});

describe('Phase 1 — Metadata-Driven ExtendedType=Email Front Door (Zero bizapps-common Coupling)', () => {
  it('One-Line Email Test: resolves sender strictly from From via dynamic ExtendedType=Email, prefers rich domain entity over MJ: Users, and builds 1-line fact strip', async () => {
    const entities = createBaseEntities();
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: Users',
        [{ ID: RECORD_ELENA_USER_ID, Name: 'Elena Rostova', Email: 'elena@northstar.org' }],
      ],
      [
        'Acme: Member Contacts',
        [
          {
            ID: RECORD_ELENA_CONTACT_ID,
            FullName: 'Elena Rostova',
            PrimaryEmail: 'elena@northstar.org',
            Title: 'VP Engineering',
            AccountName: 'Northstar Systems',
            RenewalDate: '2027-01-15',
            Status: 'Active',
          },
        ],
      ],
    ]);
    const executedQueries: Array<{ EntityName: string; ExtraFilter: string }> = [];
    const provider = buildMockProvider({ Entities: entities, Tables: tables, ExecutedQueries: executedQueries });
    const user = makeUser();
    const principal = CreatePrincipalContext(user);

    // Confirm metadata discovery automatically finds Acme: Member Contacts & MJ: Users without any hardcoded bizapps-common entity names.
    const discovered = DiscoverEmailTargetsFromMetadata(provider, principal);
    expect(discovered.map((t) => t.EntityName)).toContain('Acme: Member Contacts');
    expect(discovered.map((t) => t.EntityName)).not.toContain('MJ: Inbox Messages');

    const resolver = new DeterministicT0Resolver();
    const outcome = await resolver.ResolveCandidatesWithDisambiguation(
      provider,
      principal,
      'Are we still on?', // Classic One-Line Email Test: zero mention of Elena in body!
      TEST_SECRET,
      [{ Address: 'elena@northstar.org', Name: 'Elena Rostova' }],
      [], // Zero manual MJ: Inbox Entity Resolvers targets required!
      new Map(),
      { SenderAddress: 'elena@northstar.org', SenderName: 'Elena Rostova' },
    );

    expect(outcome.SenderAmbiguous).toBe(false);
    expect(outcome.SenderCandidates).toHaveLength(0);
    // Exact-email coalescing prefers rich domain entity over raw MJ: Users!
    expect(outcome.Links).toHaveLength(1);
    expect(outcome.Links[0]!.TargetEntityID).toBe(ENTITY_MEMBER_CONTACTS_ID);
    expect(outcome.Links[0]!.TargetRecordID).toBe(RECORD_ELENA_CONTACT_ID);
    // Indexed batched LOWER(PrimaryEmail) IN (...) query — zero full-table scans!
    const contactQuery = executedQueries.find((q) => q.EntityName === 'Acme: Member Contacts');
    expect(contactQuery?.ExtraFilter).toMatch(/LOWER\(PrimaryEmail\)\s+IN\s*\(/i);

    // Verify 1-line deterministic sender fact strip ($0, zero LLM).
    const thread = { ID: THREAD_ONE_ID, Subject: 'Thursday sync', IsExternalAudience: true } as MJInboxThreadEntity;
    const msg = {
      ID: MSG_ONE_ID,
      Direction: 'Inbound',
      IsDraft: false,
      SenderAddress: 'elena@northstar.org',
      SenderName: 'Elena Rostova',
      BodyPlainText: 'Are we still on?',
      MetadataJSON: null,
    } as MJInboxMessageEntity;
    const link = {
      ID: '88000000-0000-4000-8000-000000000001',
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      TargetEntityID: ENTITY_MEMBER_CONTACTS_ID,
      TargetRecordID: RECORD_ELENA_CONTACT_ID,
      TargetDisplayName: 'Elena Rostova',
      State: 'Active',
    } as MJInboxEntityLinkEntity;

    const frontDoor = await BuildDeterministicFrontDoorContext(provider, user, thread, [msg], [link], resolver);
    expect(frontDoor.SenderDisambiguation).toBeNull();
    expect(frontDoor.SenderFactStrip).not.toBeNull();
    expect(frontDoor.SenderFactStrip!.DisplayName).toBe('Elena Rostova');
    expect(frontDoor.SenderFactStrip!.SummaryLine).toContain('VP Engineering');
    expect(frontDoor.SenderFactStrip!.SummaryLine).toContain('Northstar Systems');
  });

  it('Two-Maya Ambiguity Test: flags >1 distinct matching records as candidate set (0 active links), persists State=Confirmed on pick, and remembers non-shared choice', async () => {
    const entities = createBaseEntities();
    const tables = new Map<string, TestRow[]>([
      [
        'Acme: Member Contacts',
        [
          {
            ID: RECORD_MAYA_ONE_ID,
            FullName: 'Maya Chen',
            PrimaryEmail: 'maya@shared-committee.org',
            Title: 'Board Chair',
            AccountName: 'Pacific Foundation',
          },
          {
            ID: RECORD_MAYA_TWO_ID,
            FullName: 'Maya Chen',
            PrimaryEmail: 'maya@shared-committee.org',
            Title: 'Sponsor Lead',
            AccountName: 'Cascade Ventures',
          },
        ],
      ],
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            AccountScope: 'Personal',
            AddressOrHandle: 'alice@acme.org',
            IsActive: true,
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [
          {
            ID: THREAD_ONE_ID,
            OwnerUserID: USER_ALICE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            Subject: 'Agenda review',
            DeletionState: 'Active',
            Status: 'Open',
            IsExternalAudience: true,
            LastMessageAt: new Date().toISOString(),
          },
        ],
      ],
      [
        'MJ: Inbox Messages',
        [
          {
            ID: MSG_ONE_ID,
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Inbound',
            IsDraft: false,
            SenderAddress: 'maya@shared-committee.org',
            SenderName: 'Maya Chen',
            BodyPlainText: 'Can you share the latest deck?',
            MetadataJSON: null,
          },
        ],
      ],
      ['MJ: Inbox Entity Links', []],
      ['MJ: User Settings', []],
      ['MJ: Tagged Items', []],
      ['MJ: Inbox Governance Policies', []],
    ]);

    const provider = buildMockProvider({ Entities: entities, Tables: tables });
    const user = makeUser();
    const principal = CreatePrincipalContext(user);
    const resolver = new DeterministicT0Resolver();

    // 1. First email triggers Two-Maya ambiguity — zero active sender links emitted!
    const outcome = await resolver.ResolveCandidatesWithDisambiguation(
      provider,
      principal,
      'Can you share the latest deck?',
      TEST_SECRET,
      [{ Address: 'maya@shared-committee.org', Name: 'Maya Chen' }],
      [],
      new Map(),
      { SenderAddress: 'maya@shared-committee.org', SenderName: 'Maya Chen' },
    );
    expect(outcome.SenderAmbiguous).toBe(true);
    expect(outcome.Links).toHaveLength(0);
    expect(outcome.SenderCandidates).toHaveLength(2);

    // Persist zero-migration candidate set in message MetadataJSON
    tables.get('MJ: Inbox Messages')![0]!['MetadataJSON'] = JSON.stringify({
      senderCandidates: outcome.SenderCandidates,
    });
    expect(ExtractSenderCandidatesFromMetadata(String(tables.get('MJ: Inbox Messages')![0]!['MetadataJSON']))).toHaveLength(2);

    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const beforePick = await svc.GetThread(provider, user, THREAD_ONE_ID);
    expect(beforePick.FrontDoorContext?.SenderFactStrip).toBeNull();
    expect(beforePick.FrontDoorContext?.SenderDisambiguation?.Prompt).toBe('Which Maya Chen?');
    expect(beforePick.FrontDoorContext?.SenderDisambiguation?.Candidates).toHaveLength(2);

    // 2. User confirms Maya #1 (Board Chair)
    const confirmRes = await svc.ConfirmSenderDisambiguation(provider, user, {
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      EntityID: ENTITY_MEMBER_CONTACTS_ID,
      RecordID: RECORD_MAYA_ONE_ID,
    });
    expect(confirmRes.Success).toBe(true);
    expect(confirmRes.FrontDoorContext?.SenderDisambiguation).toBeNull();
    expect(confirmRes.FrontDoorContext?.SenderFactStrip?.RecordID).toBe(RECORD_MAYA_ONE_ID);
    expect(confirmRes.FrontDoorContext?.SenderFactStrip?.VerificationState).toBe('Confirmed');
    expect(confirmRes.FrontDoorContext?.SenderFactStrip?.SummaryLine).toContain('Board Chair');

    // Persisted link has State = 'Confirmed'
    const savedLinks = tables.get('MJ: Inbox Entity Links') ?? [];
    expect(savedLinks.some((l) => l['TargetRecordID'] === RECORD_MAYA_ONE_ID && l['State'] === 'Confirmed')).toBe(true);

    // 3. Remembered sender resolution saved in MJ: User Settings so next email answers automatically!
    const rememberedMap = await LoadConfirmedSenderResolutions(provider, user);
    const remembered = rememberedMap.get('maya@shared-committee.org');
    expect(remembered?.RecordID).toBe(RECORD_MAYA_ONE_ID);
    expect(tables.get('MJ: User Settings')?.some((s) => s['Setting'] === INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY)).toBe(true);

    const secondOutcome = await resolver.ResolveCandidatesWithDisambiguation(
      provider,
      principal,
      'Thanks for sending!',
      TEST_SECRET,
      [{ Address: 'maya@shared-committee.org', Name: 'Maya Chen' }],
      [],
      new Map(),
      { SenderAddress: 'maya@shared-committee.org', SenderName: 'Maya Chen' },
      { RememberedSenderConfirmation: remembered ?? null },
    );
    expect(secondOutcome.SenderAmbiguous).toBe(false);
    expect(secondOutcome.Links).toHaveLength(1);
    expect(secondOutcome.Links[0]!.TargetRecordID).toBe(RECORD_MAYA_ONE_ID);
    expect(secondOutcome.Links[0]!.PreferredState).toBe('Confirmed');
  });

  it('surfaces explicit cross-system discrepancy badges when LMS and AMS disagree on live-verified facts', async () => {
    const entities = createBaseEntities();
    const tables = new Map<string, TestRow[]>([
      [
        'LMS: Member Records',
        [{ ID: RECORD_LMS_MAYA_ID, LearnerName: 'Maya Chen', Credits: 8, Status: 'At Risk' }],
      ],
      [
        'AMS: Member Profiles',
        [{ ID: RECORD_AMS_MAYA_ID, MemberName: 'Maya Chen', Credits: 12, Status: 'Good Standing' }],
      ],
    ]);
    const provider = buildMockProvider({ Entities: entities, Tables: tables });
    const user = makeUser();
    const thread = { ID: THREAD_ONE_ID, Subject: 'CE Credit renewal', IsExternalAudience: true } as MJInboxThreadEntity;
    const msg = {
      ID: MSG_ONE_ID,
      Direction: 'Inbound',
      IsDraft: false,
      SenderAddress: 'maya@example.org',
      SenderName: 'Maya Chen',
      MetadataJSON: null,
    } as MJInboxMessageEntity;
    const links = [
      {
        ID: '88000000-0000-4000-8000-000000000011',
        ThreadID: THREAD_ONE_ID,
        TargetEntityID: ENTITY_LMS_RECORDS_ID,
        TargetRecordID: RECORD_LMS_MAYA_ID,
        TargetDisplayName: 'Maya Chen',
        State: 'Confirmed',
      },
      {
        ID: '88000000-0000-4000-8000-000000000012',
        ThreadID: THREAD_ONE_ID,
        TargetEntityID: ENTITY_AMS_PROFILES_ID,
        TargetRecordID: RECORD_AMS_MAYA_ID,
        TargetDisplayName: 'Maya Chen',
        State: 'Confirmed',
      },
    ] as MJInboxEntityLinkEntity[];

    const frontDoor = await BuildDeterministicFrontDoorContext(provider, user, thread, [msg], links);
    expect(frontDoor.Discrepancies.length).toBeGreaterThanOrEqual(2);
    const keys = frontDoor.Discrepancies.map((d) => d.FieldKey);
    expect(keys).toContain('credit_completion');
    expect(keys).toContain('status');
    const creditConflict = frontDoor.Discrepancies.find((d) => d.FieldKey === 'credit_completion')!;
    expect(creditConflict.Sources.map((s) => `${s.EntityName}:${s.Value}`)).toEqual(
      expect.arrayContaining(['LMS: Member Records:8', 'AMS: Member Profiles:12']),
    );
  });
});

describe('Phase 1 — MJ: User Views Backed Inbox Views', () => {
  it('lists standard + custom MJ: User Views, evaluates custom filter + sort via ListThreads, and protects standard views from deletion', async () => {
    const entities = createBaseEntities();
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: User Views',
        [
          {
            ID: STD_VIEW_INBOX_ID,
            Name: 'Inbox',
            Description: 'Active threads',
            EntityID: ENTITY_INBOX_THREADS_ID,
            UserID: USER_ALICE_ID,
            IsShared: true,
            IsDefault: true,
            WhereClause: "DeletionState = 'Active' AND Status = 'Open'",
            SortState: JSON.stringify([{ field: 'LastMessageAt', direction: 'desc' }]),
            CustomFilterState: false,
            SmartFilterEnabled: false,
            DisplayState: JSON.stringify({
              defaultMode: 'inbox-native',
              inboxStandardView: true,
              inboxStandardViewKey: 'inbox',
              hasSentOnly: false,
            }),
          },
          {
            ID: STD_VIEW_NEEDS_REPLY_ID,
            Name: 'Needs Reply',
            Description: 'Awaiting response',
            EntityID: ENTITY_INBOX_THREADS_ID,
            UserID: USER_ALICE_ID,
            IsShared: true,
            IsDefault: false,
            WhereClause: "DeletionState = 'Active' AND NeedsReply = 1",
            SortState: JSON.stringify([{ field: 'LastMessageAt', direction: 'desc' }]),
            CustomFilterState: false,
            SmartFilterEnabled: false,
            DisplayState: JSON.stringify({
              defaultMode: 'inbox-native',
              inboxStandardView: true,
              inboxStandardViewKey: 'needsReply',
              hasSentOnly: false,
            }),
          },
        ],
      ],
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            AccountScope: 'Personal',
            AddressOrHandle: 'alice@acme.org',
            IsActive: true,
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [
          {
            ID: '81000000-0000-4000-8000-000000000101',
            OwnerUserID: USER_ALICE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            Subject: 'Urgent board renewal',
            Status: 'Open',
            TriagePriority: 'Urgent',
            NeedsReply: true,
            DeletionState: 'Active',
            LastMessageAt: '2026-12-27T12:00:00Z',
          },
          {
            ID: '81000000-0000-4000-8000-000000000102',
            OwnerUserID: USER_ALICE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            Subject: 'Low priority newsletter',
            Status: 'Open',
            TriagePriority: 'Low',
            NeedsReply: false,
            DeletionState: 'Active',
            LastMessageAt: '2026-12-27T13:00:00Z',
          },
        ],
      ],
      ['MJ: Inbox Messages', []],
      ['MJ: Inbox Entity Links', []],
      ['MJ: Tagged Items', []],
    ]);

    const provider = buildMockProvider({ Entities: entities, Tables: tables });
    const user = makeUser();
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    const savedCustom = await SaveInboxUserView(provider, user, {
      Name: 'Urgent Action Needed',
      Description: 'Urgent threads requiring a reply',
      FilterSpec: {
        Logic: 'and',
        Filters: [
          { Field: 'TriagePriority', Operator: 'eq', Value: 'Urgent' },
          { Field: 'NeedsReply', Operator: 'eq', Value: true },
        ],
      },
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'Urgent threads that need reply',
      SortItems: [{ Field: 'Subject', Direction: 'asc' }],
    });
    expect(savedCustom.Success).toBe(true);
    expect(savedCustom.View?.IsCustom).toBe(true);
    expect(savedCustom.View?.SmartFilterEnabled).toBe(true);

    const allViews = await svc.ListInboxUserViews(provider, user);
    expect(allViews.map((v) => v.Name)).toEqual(['Inbox', 'Needs Reply', 'Urgent Action Needed']);

    const listRes = await svc.ListThreads(provider, user, { UserViewID: savedCustom.View!.ID });
    expect(listRes.Threads).toHaveLength(1);
    expect(listRes.Threads[0]!.Subject).toBe('Urgent board renewal');

    // Standard view cannot be deleted
    const delStd = await DeleteInboxUserView(provider, user, STD_VIEW_INBOX_ID);
    expect(delStd.Success).toBe(false);

    // Custom view can be deleted by owner
    const delCustom = await DeleteInboxUserView(provider, user, savedCustom.View!.ID);
    expect(delCustom.Success).toBe(true);
  });
});

describe('Phase 2 — Pre-Filtered Semantic Search, Zero-Prose Metadata, Non-Off PII Policy & Self-Contained Deletion', () => {
  it('prevents recall starvation via mandatory native pre-filter, stores zero prose in metadata, rejects Off PII mode, and deletes vectors cleanly', async () => {
    const entities = createBaseEntities();
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: Redaction Modes',
        [
          { ID: DEFAULT_INBOX_PII_REDACTION_MODE_ID, Name: 'Redact', Status: 'Active' },
          { ID: '11111111-1111-4111-8111-111111111111', Name: 'Off', Status: 'Active' },
        ],
      ],
      [
        'MJ: Inbox Channel Types',
        [{ ID: '40000000-0000-4000-8000-000000000101', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
      ],
      [
        'MJ: Inbox Accounts',
        [
          { ID: ACCOUNT_ALICE_ID, ChannelTypeID: '40000000-0000-4000-8000-000000000101', OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', IsActive: true },
          { ID: ACCOUNT_BOB_ID, ChannelTypeID: '40000000-0000-4000-8000-000000000101', OwnerUserID: USER_BOB_ID, AccountScope: 'Personal', IsActive: true },
        ],
      ],
    ]);
    const provider = buildMockProvider({ Entities: entities, Tables: tables });
    const alice = makeUser(USER_ALICE_ID);
    const bob = makeUser(USER_BOB_ID, 'Bob Other', 'bob@acme.org');

    // 1. Explicit non-'Off' PII policy enforcement (fails closed on 'Off')
    await expect(
      ResolveInboxRedactionPolicy(provider, alice, '11111111-1111-4111-8111-111111111111'),
    ).rejects.toThrow(/cannot be 'Off'/i);
    await expect(
      CreateInboxAttachmentContentPipelineConfig(provider, alice, {
        AccountID: ACCOUNT_ALICE_ID,
        ThreadID: THREAD_ONE_ID,
        MessageID: MSG_ONE_ID,
        ExplicitRedactionModeID: '11111111-1111-4111-8111-111111111111',
      }),
    ).rejects.toThrow(/cannot be 'Off'/i);

    const pipelineCfg = await CreateInboxAttachmentContentPipelineConfig(provider, alice, {
      AccountID: ACCOUNT_ALICE_ID,
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
    });
    expect(pipelineCfg.RedactionModeID).toBe(DEFAULT_INBOX_PII_REDACTION_MODE_ID);
    expect(pipelineCfg.RedactionModeName).toBe('Redact');

    // 2. Quote stripping + PII scrubbing before embedding
    const rawBody = [
      'Please review SSN 123-45-6789 and call 555-867-5309 for the Q4 audit.',
      '',
      'On Mon, Dec 26, 2026 at 10:00 AM Maya wrote:',
      '> Secret quoted chain that must not pollute embeddings',
      '> More quoted lines',
    ].join('\n');
    const stripped = StripQuotedEmailContent(rawBody);
    expect(stripped).toContain('Q4 audit');
    expect(stripped).not.toContain('Secret quoted chain');

    const redactionPolicy = await ResolveInboxRedactionPolicy(provider, alice);
    const prepared = await PrepareInboxMessageTextForEmbedding('Q4 Audit Follow-up', rawBody, redactionPolicy);
    expect(prepared.ScrubbedText).not.toContain('123-45-6789');
    expect(prepared.ScrubbedText).not.toContain('555-867-5309');
    expect(prepared.ScrubbedText).not.toContain('Secret quoted chain');
    expect(prepared.RedactionCount).toBeGreaterThanOrEqual(2);

    // 3. Zero-prose routing metadata & native pre-filter recall-starvation immunity
    const vectorDb = new PreFilteringMemoryVectorDB();
    const semanticSvc = GetInboxSemanticVectorService();
    // Embedder maps Bob's messages to [1, 0] (identical to query!) and Alice's message to [0.7, 0.7]
    semanticSvc.Configure({
      VectorDB: vectorDb,
      Embedder: async (text) => (text.includes('BOB_CLOSER') ? [1, 0] : text.includes('QUERY_AUDIT') ? [1, 0] : [0.7, 0.7]),
    });

    // Insert 100 vectors owned by Bob that are closer (cosine 1.0) to query than Alice's (cosine 0.707)
    for (let i = 0; i < 100; i++) {
      await semanticSvc.IndexMessage(
        provider,
        bob,
        {
          ID: `b0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          ThreadID: `b1000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
          AccountID: ACCOUNT_BOB_ID,
          OwnerUserID: USER_BOB_ID,
          Subject: `BOB_CLOSER secret ${i}`,
          BodyPlainText: `BOB_CLOSER confidential text ${i}`,
          ReceivedAt: new Date(),
          SentAt: null,
        },
        { CachePolicy: 'EncryptedBodyCache' },
      );
    }
    // Insert 1 vector owned by Alice
    await semanticSvc.IndexMessage(
      provider,
      alice,
      {
        ID: MSG_ONE_ID,
        ThreadID: THREAD_ONE_ID,
        AccountID: ACCOUNT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        Subject: 'Q4 Audit Follow-up',
        BodyPlainText: 'ALICE_AUDIT_RECORD details',
        ReceivedAt: new Date(),
        SentAt: null,
      },
      { CachePolicy: 'EncryptedBodyCache' },
    );

    // Verify ZERO subject/body/sender prose leaked into ANY stored vector metadata
    for (const rec of vectorDb.Records.values()) {
      const keys = Object.keys((rec.metadata ?? {}) as Record<string, unknown>);
      for (const k of keys) {
        expect(INBOX_VECTOR_ROUTING_METADATA_KEYS.has(k)).toBe(true);
      }
      expect(JSON.stringify(rec.metadata)).not.toContain('confidential');
      expect(JSON.stringify(rec.metadata)).not.toContain('Q4 Audit');
    }

    // Verify BuildInboxVectorRoutingMetadata emits strictly the 6 allowlisted keys
    const sampleMeta = BuildInboxVectorRoutingMetadata({
      ID: MSG_ONE_ID,
      ThreadID: THREAD_ONE_ID,
      AccountID: ACCOUNT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ReceivedAt: new Date(),
      SentAt: null,
    });
    expect(Object.keys(sampleMeta).sort()).toEqual([...INBOX_VECTOR_ROUTING_METADATA_KEYS].sort());

    // Search as Alice with topK=5 — MUST return Alice's record despite 100 closer Bob records!
    const hits = await semanticSvc.SearchPreFiltered(alice, 'QUERY_AUDIT', {
      PersonalAccountIDs: [ACCOUNT_ALICE_ID],
      AuthorizedSharedAccountIDs: [],
      TopK: 5,
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.RecordID).toBe(MSG_ONE_ID);
    expect(hits[0]!.ThreadID).toBe(THREAD_ONE_ID);
    expect(vectorDb.RecordedFilters.at(-1)).toEqual(
      BuildMandatoryInboxVectorPreFilter({
        CallerUserID: USER_ALICE_ID,
        PersonalAccountIDs: [ACCOUNT_ALICE_ID],
        AuthorizedSharedAccountIDs: [],
      }),
    );

    // 4. Self-contained vector deletion hook deletes vector immediately + invalidates caches
    const searchInvalidateSpy = vi.spyOn(SearchEngine.Instance, 'InvalidateCacheForUser');
    const graphInvalidateSpy = vi.spyOn(GraphEngine.Instance, 'InvalidateUserGraphCaches');
    const deleted = await semanticSvc.DeleteMessageVector(MSG_ONE_ID, USER_ALICE_ID);
    expect(deleted.Deleted).toBe(true);
    expect(deleted.Success).toBe(true);
    expect(searchInvalidateSpy).toHaveBeenCalledWith(USER_ALICE_ID);
    expect(graphInvalidateSpy).toHaveBeenCalledWith(USER_ALICE_ID);

    const hitsAfterDelete = await semanticSvc.SearchPreFiltered(alice, 'QUERY_AUDIT', {
      PersonalAccountIDs: [ACCOUNT_ALICE_ID],
      AuthorizedSharedAccountIDs: [],
      TopK: 5,
    });
    expect(hitsAfterDelete).toHaveLength(0);
    searchInvalidateSpy.mockRestore();
    graphInvalidateSpy.mockRestore();
  });
});

describe('Phase 2 — Page 8 Permission-Revocation Killer Integration Test', () => {
  it('revoking access to a supporting source + SpaceGrantRevoked omits the withdrawn fact from Search, Context Strip, Personal Graph, and Fresh DraftReply', async () => {
    const entities = createBaseEntities();
    const revokedRecordKeys = new Set<string>();
    const tables = new Map<string, TestRow[]>([
      [
        'Acme: Member Contacts',
        [
          {
            ID: RECORD_ELENA_CONTACT_ID,
            FullName: 'Elena Rostova',
            PrimaryEmail: 'elena@northstar.org',
            Title: 'VP Engineering',
            AccountName: 'Northstar Systems',
          },
        ],
      ],
      [
        'Legal: Case Notes',
        [
          {
            ID: RECORD_LEGAL_CASE_ID,
            CaseTitle: 'Settlement Cap $450k — Confidential Memo',
            Status: 'Privileged',
            Owner: 'General Counsel',
          },
        ],
      ],
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            AccountScope: 'Personal',
            AddressOrHandle: 'alice@acme.org',
            IsActive: true,
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [
          {
            ID: THREAD_ONE_ID,
            OwnerUserID: USER_ALICE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            Subject: 'Contract renewal question',
            Snippet: 'Are we still on?',
            DeletionState: 'Active',
            Status: 'Open',
            IsExternalAudience: true,
            LastMessageAt: '2026-12-27T12:00:00Z',
          },
        ],
      ],
      [
        'MJ: Inbox Messages',
        [
          {
            ID: MSG_ONE_ID,
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Inbound',
            IsDraft: false,
            SenderAddress: 'elena@northstar.org',
            SenderName: 'Elena Rostova',
            Subject: 'Contract renewal question',
            BodyPlainText: 'Are we still on for the renewal terms?',
            MetadataJSON: null,
          },
        ],
      ],
      [
        'MJ: Inbox Entity Links',
        [
          {
            ID: '88000000-0000-4000-8000-000000000901',
            ThreadID: THREAD_ONE_ID,
            MessageID: MSG_ONE_ID,
            ResolvedForUserID: USER_ALICE_ID,
            TargetEntityID: ENTITY_MEMBER_CONTACTS_ID,
            TargetRecordID: RECORD_ELENA_CONTACT_ID,
            TargetDisplayName: 'Elena Rostova',
            LinkKind: 'Private Link',
            State: 'Confirmed',
          },
          {
            ID: '88000000-0000-4000-8000-000000000902',
            ThreadID: THREAD_ONE_ID,
            MessageID: MSG_ONE_ID,
            ResolvedForUserID: USER_ALICE_ID,
            TargetEntityID: ENTITY_LEGAL_CASES_ID,
            TargetRecordID: RECORD_LEGAL_CASE_ID,
            TargetDisplayName: 'Settlement Cap $450k — Confidential Memo',
            LinkKind: 'Private Link',
            State: 'Confirmed',
          },
        ],
      ],
      [
        'MJ: Graphs',
        [
          {
            ID: PERSONAL_GRAPH_ALICE_ID,
            Name: 'Alice Personal Graph',
            ScopeEntityID: ENTITY_USERS_ID,
            ScopeRecordID: USER_ALICE_ID,
            LoadMode: 'OnDemand',
          },
        ],
      ],
      [
        'MJ: Graph Edges',
        [
          {
            ID: PERSONAL_EDGE_LEGAL_ID,
            GraphID: PERSONAL_GRAPH_ALICE_ID,
            SourceEntityID: ENTITY_INBOX_THREADS_ID,
            SourceRecordID: THREAD_ONE_ID,
            TargetEntityID: ENTITY_LEGAL_CASES_ID,
            TargetRecordID: RECORD_LEGAL_CASE_ID,
            RelationshipType: 'References',
            Origin: 'Inferred',
          },
        ],
      ],
      [
        'MJ: Inbox Agent Extensions',
        [
          {
            ID: '95000000-0000-4000-8000-000000000001',
            DriverClass: 'TestRevocationObserverExtension',
            IsEnabled: true,
            Priority: 10,
          },
        ],
      ],
      ['MJ: Inbox Governance Policies', [{ ID: '96000000-0000-4000-8000-000000000001', ScopeLevel: 'Organization', AllowAgentDrafting: true }]],
      ['MJ: AI Prompts', [{ ID: '97000000-0000-4000-8000-000000000001', Name: 'Inbox: Draft Reply' }]],
      ['MJ: Redaction Modes', [{ ID: DEFAULT_INBOX_PII_REDACTION_MODE_ID, Name: 'Redact', Status: 'Active' }]],
      ['MJ: Tagged Items', []],
      ['MJ: Inbox Channel Types', [{ ID: CHANNEL_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}' }]],
    ]);

    const provider = buildMockProvider({
      Entities: entities,
      Tables: tables,
      RevokedRecordKeys: revokedRecordKeys,
    });
    const alice = makeUser(USER_ALICE_ID);

    // Configure semantic vector DB + capture prompt payloads on DraftReply
    const vectorDb = new PreFilteringMemoryVectorDB();
    const semanticSvc = GetInboxSemanticVectorService();
    semanticSvc.Configure({
      VectorDB: vectorDb,
      Embedder: async () => [1, 0],
    });
    await semanticSvc.IndexMessage(
      provider,
      alice,
      {
        ID: MSG_ONE_ID,
        ThreadID: THREAD_ONE_ID,
        AccountID: ACCOUNT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        Subject: 'Contract renewal question',
        BodyPlainText: 'Settlement cap discussion',
        ReceivedAt: new Date(),
        SentAt: null,
      },
      { CachePolicy: 'EncryptedBodyCache' },
    );

    const capturedPromptData: Array<Record<string, unknown>> = [];
    const svc = new InboxService({
      HmacSecret: TEST_SECRET,
      AIService: new InboxAIService(() => ({
        async ExecutePrompt<T>(params: { data?: Record<string, unknown> }) {
          capturedPromptData.push({ ...(params.data ?? {}) });
          return {
            success: true,
            result: {
              subject: 'Re: Contract renewal question',
              bodyPlainText: `Draft grounded on: ${String(params.data?.['verifiedFacts'] ?? '')}`,
              cautions: [],
            } as unknown as T,
          };
        },
      })),
    });

    // STEP 1 (BEFORE REVOCATION): Verify sender + supporting Legal: Case Notes are visible in Front Door, Search & DraftReply
    const beforeSearch = await svc.Search(provider, alice, { Query: 'Settlement' });
    expect(beforeSearch.Threads.some((t) => t.ID === THREAD_ONE_ID)).toBe(true);
    const beforeThread = await svc.GetThread(provider, alice, THREAD_ONE_ID);
    expect(beforeThread.FrontDoorContext?.SenderFactStrip?.DisplayName).toBe('Elena Rostova');
    expect(beforeThread.FrontDoorContext?.VerifiedRecords.some((r) => r.RecordID === RECORD_LEGAL_CASE_ID)).toBe(true);
    const beforeGrounding = BuildDraftGroundingFromFrontDoorContext(beforeThread.FrontDoorContext);
    expect(beforeGrounding.VerifiedFacts.join('\n')).toContain('Settlement Cap $450k');

    const beforeDraft = await svc.DraftReply(provider, alice, { ThreadID: THREAD_ONE_ID });
    expect(beforeDraft.Success).toBe(true);
    const beforeAllPromptText = JSON.stringify(capturedPromptData[0] ?? {});
    expect(beforeAllPromptText).toContain('Settlement Cap $450k');
    expect(String(capturedPromptData[0]?.['internalOnlyDoNotDisclose'] ?? '')).toContain('Settlement Cap $450k');

    // STEP 2 (REVOKE ACCESS): Revoke Alice's RLS access to Legal: Case Notes + fire SpaceGrantRevoked
    revokedRecordKeys.add(`legal: case notes|${RECORD_LEGAL_CASE_ID.toLowerCase()}`);
    const revocationResult = await svc.HandleSpaceGrantRevoked(provider, alice, {
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      SourceEntityID: ENTITY_LEGAL_CASES_ID,
      SourceRecordID: RECORD_LEGAL_CASE_ID,
      Reason: 'Legal hold access revoked',
    });

    expect(revocationResult.Success).toBe(true);
    expect(revocationResult.CachesInvalidated).toBe(true);
    expect(revocationResult.VectorsDeleted).toBe(true);
    expect(revocationResult.RetractedPersonalGraphEdges).toBe(1);
    expect(revocationResult.ExtensionsNotified).toBe(1);
    expect(receivedRevocationEvents).toHaveLength(1);
    expect(receivedRevocationEvents[0]!.EventName).toBe('SpaceGrantRevoked');
    // Personal Graph inferred edge referencing the revoked Legal case has been deleted!
    expect(tables.get('MJ: Graph Edges')).toHaveLength(0);

    // STEP 3 (AFTER REVOCATION): Reopen thread — ALL surfaces MUST omit the withdrawn fact!
    // 3a. Context Strip & Verified Linked Records
    const afterThread = await svc.GetThread(provider, alice, THREAD_ONE_ID);
    expect(afterThread.FrontDoorContext?.SenderFactStrip?.DisplayName).toBe('Elena Rostova');
    expect(afterThread.FrontDoorContext?.VerifiedRecords.some((r) => r.RecordID === RECORD_LEGAL_CASE_ID)).toBe(false);
    expect(JSON.stringify(afterThread.FrontDoorContext)).not.toContain('450k');
    expect(JSON.stringify(afterThread.FrontDoorContext)).not.toContain('Privileged');

    // 3b. Semantic vector search AND real InboxService.Search both omit withdrawn content
    const vectorHitsAfter = await semanticSvc.SearchPreFiltered(alice, 'Settlement cap', {
      PersonalAccountIDs: [ACCOUNT_ALICE_ID],
      AuthorizedSharedAccountIDs: [],
      TopK: 5,
    });
    expect(vectorHitsAfter).toHaveLength(0);
    const afterSearch = await svc.Search(provider, alice, { Query: 'Settlement' });
    expect(afterSearch.Threads).toHaveLength(0);

    // 3c. Fresh DraftReply prompt payload COMPLETELY omits the withdrawn fact!
    const afterDraft = await svc.DraftReply(provider, alice, { ThreadID: THREAD_ONE_ID });
    expect(afterDraft.Success).toBe(true);
    const afterPromptFacts = String(capturedPromptData[1]?.['verifiedFacts'] ?? '');
    expect(afterPromptFacts).toContain('Elena Rostova');
    expect(afterPromptFacts).not.toContain('450k');
    expect(afterPromptFacts).not.toContain('Privileged');
    expect(afterDraft.BodyPlainText).not.toContain('450k');

    // Verify MJGlobal ClassFactory kept TestRevocationObserverExtension wired
    expect(MJGlobal.Instance.ClassFactory).toBeDefined();
  });
});

describe('Round 2 Adversarial Regressions — Sender, Views, Semantic, Revocation, Grounding', () => {
  afterEach(() => {
    GetInboxSemanticVectorService().Reset();
  });

  it('R2-H1 & R2-M3 & R2-H12: rejects contradictory-email Maya Chen across sender+participant matching, rejects unrelated confirmed concepts as sender, avoids false discrepancies across distinct people, and keeps CRM InternalNotes/RiskLevel internal-only', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@acme.org');
    const tables = new Map<string, TestRow[]>([
      [
        'Acme: Member Contacts',
        [
          {
            ID: '20000000-0000-4000-8000-00000000c111',
            FullName: 'Maya Chen',
            PrimaryEmail: 'maya.other@beta.org',
            AccountName: 'Beta Corp',
            Title: 'Director',
          },
        ],
      ],
      [
        'Legal: Case Notes',
        [
          {
            ID: RECORD_LEGAL_CASE_ID,
            CaseTitle: 'Confidential Settlement Memo',
            Status: 'Privileged',
            Owner: 'General Counsel',
          },
        ],
      ],
    ]);
    const provider = buildMockProvider({ Entities: createBaseEntities(), Tables: tables, CurrentUser: alice });
    const t0 = new DeterministicT0Resolver();

    // R2-H1: Even with Maya Chen in participants & From, contradictory email MUST produce 0 active links!
    const outcome = await t0.ResolveCandidatesWithDisambiguation(
      provider,
      CreatePrincipalContext(alice),
      'Hi Maya Chen, checking in on Q4.',
      TEST_SECRET,
      [{ Address: 'maya@northstar.org', Name: 'Maya Chen' }],
      [],
      new Map(),
      { SenderAddress: 'maya@northstar.org', SenderName: 'Maya Chen' },
    );
    expect(outcome.Links).toHaveLength(0);

    // R2-H1: Unrelated confirmed graph/case record on message must NOT be selected as verified sender strip
    const unrelatedConceptLink = {
      ID: '90000000-0000-4000-8000-00000000c222',
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      ResolvedForUserID: USER_ALICE_ID,
      TargetEntityID: ENTITY_LEGAL_CASES_ID,
      TargetRecordID: RECORD_LEGAL_CASE_ID,
      TargetDisplayName: 'Confidential Settlement Memo',
      LinkKind: 'Private Link',
      State: 'Confirmed',
      Confidence: 1.0,
      PreflightWarningsJSON: null,
      TextQuoteAnchorJSON: null,
    } as unknown as MJInboxEntityLinkEntity;
    const fd = await BuildDeterministicFrontDoorContext(
      provider,
      alice,
      { ID: THREAD_ONE_ID, Subject: 'Hello' } as unknown as MJInboxThreadEntity,
      [{
        ID: MSG_ONE_ID,
        ThreadID: THREAD_ONE_ID,
        Direction: 'Inbound',
        IsDraft: false,
        SenderAddress: 'unknown-person@example.com',
        SenderName: 'Unknown Person',
        MetadataJSON: null,
      } as unknown as MJInboxMessageEntity],
      [unrelatedConceptLink],
      t0,
    );
    expect(fd.SenderFactStrip).toBeNull();

    // R2-M3: Two different Maya Chens with contradictory emails must NOT trigger a cross-system discrepancy
    const discrepancies = DetectCrossSystemDiscrepancies([
      {
        EntityID: ENTITY_MEMBER_CONTACTS_ID,
        EntityName: 'Acme: Member Contacts',
        RecordID: 'maya-1',
        DisplayName: 'Maya Chen',
        Fields: { FullName: 'Maya Chen', PrimaryEmail: 'maya@northstar.org', Status: 'Active' },
      },
      {
        EntityID: ENTITY_AMS_PROFILES_ID,
        EntityName: 'AMS: Member Profiles',
        RecordID: 'maya-2',
        DisplayName: 'Maya Chen',
        Fields: { MemberName: 'Maya Chen', PrimaryEmail: 'maya.other@beta.org', Status: 'Lapsed' },
      },
    ]);
    expect(discrepancies).toHaveLength(0);

    // R2-H12: External grounding defaults unclassified CRM fields (InternalNotes, RiskLevel) to InternalOnlyDoNotDisclose
    const grounding = BuildDraftGroundingFromFrontDoorContext(
      {
        ThreadID: THREAD_ONE_ID,
        SenderFactStrip: {
          EntityID: ENTITY_MEMBER_CONTACTS_ID,
          EntityName: 'Acme: Member Contacts',
          RecordID: '20000000-0000-4000-8000-00000000c111',
          DisplayName: 'Maya Chen',
          SenderAddress: 'maya.other@beta.org',
          VerificationState: 'Confirmed',
          Facts: [
            { Label: 'Company', Value: 'Beta Corp' },
            { Label: 'InternalNotes', Value: 'Highly confidential credit hold note' },
            { Label: 'RiskLevel', Value: 'Critical' },
          ],
          SummaryLine: 'Maya Chen · Company: Beta Corp',
        },
        SenderDisambiguation: null,
        Discrepancies: [],
        VerifiedRecords: [
          {
            EntityID: ENTITY_MEMBER_CONTACTS_ID,
            EntityName: 'Acme: Member Contacts',
            RecordID: '20000000-0000-4000-8000-00000000c111',
            DisplayName: 'Maya Chen',
            Fields: {
              CompanyName: 'Beta Corp',
              InternalNotes: 'Highly confidential credit hold note',
              RiskLevel: 'Critical',
            },
          },
        ],
        EvaluatedAt: new Date().toISOString(),
      },
      true,
    );
    expect(grounding.PermittedExternalWording.join('\n')).not.toContain('credit hold');
    expect(grounding.PermittedExternalWording.join('\n')).not.toContain('Critical');
    expect(grounding.InternalOnlyDoNotDisclose.join('\n')).toContain('credit hold');
    expect(grounding.InternalOnlyDoNotDisclose.join('\n')).toContain('Critical');
  });

  it('R2-H2: ConfirmSenderDisambiguation rejects stale/contradictory candidates and preserves unrelated confirmed links + other-message confirmations', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@acme.org');
    const MSG_TWO_ID = '82000000-0000-4000-8000-000000000002';
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            AccountScope: 'Personal',
            AddressOrHandle: 'alice@acme.org',
            IsActive: true,
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [
          {
            ID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Subject: 'Checking in',
            Status: 'Open',
            DeletionState: 'Active',
            LastMessageAt: new Date().toISOString(),
          },
        ],
      ],
      [
        'Acme: Member Contacts',
        [
          { ID: '20000000-0000-4000-8000-00000000d001', FullName: 'Maya Chen', PrimaryEmail: 'maya@shared.org', AccountName: 'Alpha' },
          { ID: '20000000-0000-4000-8000-00000000d002', FullName: 'Maya Chen', PrimaryEmail: 'maya@shared.org', AccountName: 'Beta' },
          { ID: '20000000-0000-4000-8000-00000000d003', FullName: 'Maya Chen', PrimaryEmail: 'stale@different.org', AccountName: 'Stale' },
        ],
      ],
      [
        'Legal: Case Notes',
        [{ ID: RECORD_LEGAL_CASE_ID, CaseTitle: 'Unrelated Case', Status: 'Open', Owner: 'GC' }],
      ],
      [
        'MJ: Inbox Messages',
        [
          {
            ID: MSG_ONE_ID,
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Inbound',
            IsDraft: false,
            SenderAddress: 'maya@shared.org',
            SenderName: 'Maya Chen',
            Subject: 'Checking in',
            BodyPlainText: 'Hello!',
            OutboxState: 'None',
            MetadataJSON: JSON.stringify({
              senderCandidates: [
                { EntityID: ENTITY_MEMBER_CONTACTS_ID, RecordID: '20000000-0000-4000-8000-00000000d001' },
                { EntityID: ENTITY_MEMBER_CONTACTS_ID, RecordID: '20000000-0000-4000-8000-00000000d003' },
              ],
            }),
          },
          {
            ID: MSG_TWO_ID,
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Inbound',
            IsDraft: false,
            SenderAddress: 'maya@shared.org',
            SenderName: 'Maya Chen',
            Subject: 'Re: Checking in',
            BodyPlainText: 'Second message',
            OutboxState: 'None',
            MetadataJSON: null,
          },
        ],
      ],
      [
        'MJ: Inbox Entity Links',
        [
          {
            ID: '91000000-0000-4000-8000-000000000001',
            ThreadID: THREAD_ONE_ID,
            MessageID: MSG_ONE_ID,
            ResolvedForUserID: USER_ALICE_ID,
            TargetEntityID: ENTITY_LEGAL_CASES_ID,
            TargetRecordID: RECORD_LEGAL_CASE_ID,
            LinkKind: 'Private Link',
            State: 'Confirmed',
            Confidence: 1.0,
            TextQuoteAnchorJSON: null,
            PreflightWarningsJSON: null,
          },
          {
            ID: '91000000-0000-4000-8000-000000000002',
            ThreadID: THREAD_ONE_ID,
            MessageID: MSG_TWO_ID,
            ResolvedForUserID: USER_ALICE_ID,
            TargetEntityID: ENTITY_MEMBER_CONTACTS_ID,
            TargetRecordID: '20000000-0000-4000-8000-00000000d002',
            LinkKind: 'Private Link',
            State: 'Confirmed',
            Confidence: 1.0,
            TextQuoteAnchorJSON: null,
            PreflightWarningsJSON: SENDER_CONFIRMATION_MARKER_JSON,
          },
        ],
      ],
    ]);

    const provider = buildMockProvider({ Entities: createBaseEntities(), Tables: tables, CurrentUser: alice });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    // Stale contradictory-email candidate MUST be rejected even though it was in persisted senderCandidates!
    const staleRes = await svc.ConfirmSenderDisambiguation(provider, alice, {
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      EntityID: ENTITY_MEMBER_CONTACTS_ID,
      RecordID: '20000000-0000-4000-8000-00000000d003',
    });
    expect(staleRes.Success).toBe(false);
    expect(staleRes.ErrorCode).toBe('INVALID_SENDER_CANDIDATE');

    // Valid live candidate succeeds AND preserves BOTH the unrelated case link on MSG_ONE_ID AND the confirmed link on MSG_TWO_ID!
    const validRes = await svc.ConfirmSenderDisambiguation(provider, alice, {
      ThreadID: THREAD_ONE_ID,
      MessageID: MSG_ONE_ID,
      EntityID: ENTITY_MEMBER_CONTACTS_ID,
      RecordID: '20000000-0000-4000-8000-00000000d001',
    });
    expect(validRes.Success).toBe(true);
    const linksAfter = tables.get('MJ: Inbox Entity Links')!;
    const unrelatedAfter = linksAfter.find((l) => l['ID'] === '91000000-0000-4000-8000-000000000001');
    const otherMsgAfter = linksAfter.find((l) => l['ID'] === '91000000-0000-4000-8000-000000000002');
    expect(unrelatedAfter?.['State']).toBe('Confirmed');
    expect(otherMsgAfter?.['State']).toBe('Confirmed');
  });

  it('R2-M4, R2-M5, R2-M6, R2-M7: validates typed filter operators, escapes LIKE wildcards, compiles Smart Filters fail-closed, and matches SQL/JS null-last ordering', () => {
    // R2-M7: Status > Open must fail validation (enum only supports eq/neq)
    const badOp = CompileSafeInboxViewWhereClause(
      { Logic: 'and', Filters: [{ Field: 'Status', Operator: 'gt', Value: 'Open' }] },
    );
    expect(badOp.Valid).toBe(false);
    expect(badOp.WhereClause).toBe('1 = 0');

    // R2-M7: contains '100%' escapes literal % with ESCAPE '\'
    const likeRes = CompileSafeInboxViewWhereClause(
      { Logic: 'and', Filters: [{ Field: 'Subject', Operator: 'contains', Value: '100% discount' }] },
    );
    expect(likeRes.Valid).toBe(true);
    expect(likeRes.WhereClause).toContain('100\\%');
    expect(likeRes.WhereClause).toContain("ESCAPE '\\'");

    // R2-M5: Malformed FilterState compiles fail-closed to '1 = 0' (never broadens to all threads!)
    const failClosed = ExtractInboxUserViewWhereClause(
      { FilterState: '{not-valid-json', SmartFilterEnabled: false, SmartFilterPrompt: null } as unknown as Parameters<typeof ExtractInboxUserViewWhereClause>[0],
    );
    expect(failClosed).toBe('1 = 0');

    // R2-M6: Deterministic Smart Filter compiles known terms & rejects uncompilable prompt fail-closed
    const goodSmart = CompileInboxSmartFilterPrompt('urgent external threads that need reply and are unread');
    expect(goodSmart.Valid).toBe(true);
    expect(goodSmart.WhereClause).toContain("TriagePriority = 'Urgent'");
    expect(goodSmart.WhereClause).toContain('IsExternalAudience = 1');
    expect(goodSmart.WhereClause).toContain('NeedsReply = 1');
    expect(goodSmart.WhereClause).toContain('IsRead = 0');

    const badSmart = CompileInboxSmartFilterPrompt('show threads with good vibes only');
    expect(badSmart.Valid).toBe(false);
    expect(badSmart.WhereClause).toBe('1 = 0');

    // R2-M4: Explicit SQL NULLS LAST + case-insensitive LOWER + ID ASC matches JS comparator!
    const orderBy = BuildSafeInboxViewOrderBy(JSON.stringify([{ field: 'Subject', direction: 'asc' }]));
    expect(orderBy).toContain('CASE WHEN Subject IS NULL THEN 1 ELSE 0 END ASC');
    expect(orderBy).toContain('LOWER(Subject) ASC');
    expect(orderBy).toContain('LOWER(CAST(ID AS VARCHAR(64))) ASC');

    const clauses = ParseSafeInboxSortClauses(orderBy);
    const items = [
      { ID: 'b', Subject: null } as unknown as MJInboxThreadEntity,
      { ID: 'c', Subject: 'zebra' } as unknown as MJInboxThreadEntity,
      { ID: 'a', Subject: 'Alpha' } as unknown as MJInboxThreadEntity,
    ];
    items.sort((x, y) => CompareThreadsBySafeOrderBy(x, y, clauses));
    expect(items.map((x) => x.ID)).toEqual(['a', 'c', 'b']);
  });

  it('R2-H5, R2-H7, R2-M10: splits 9,500-char attachments into multiple segments, deletes all segments from a fresh worker via persisted IDs, fails closed when unconfigured, and rejects missing Hash policy on DB provider', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@acme.org');
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: Redaction Modes',
        [
          { ID: DEFAULT_INBOX_PII_REDACTION_MODE_ID, Name: 'Redact', Status: 'Active' },
        ],
      ],
      [
        'MJ: Inbox Channel Types',
        [{ ID: '40000000-0000-4000-8000-000000000102', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
      ],
      [
        'MJ: Inbox Accounts',
        [{ ID: ACCOUNT_ALICE_ID, ChannelTypeID: '40000000-0000-4000-8000-000000000102', OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', IsActive: true }],
      ],
    ]);
    const provider = buildMockProvider({ Entities: createBaseEntities(), Tables: tables, CurrentUser: alice });
    const semanticSvc = GetInboxSemanticVectorService();

    // R2-M10: Explicit 'Hash' policy when missing from metadata MUST fail closed (never reuse Redact UUID!)
    await expect(
      ResolveInboxRedactionPolicy(provider, alice, 'Hash', 'StructuredPII'),
    ).rejects.toThrow();

    // R2-H5: 9,500-char attachment splits into multiple segments with distinct vector IDs
    const longAttachmentText = Array.from(
      { length: 20 },
      (_, i) => `Section ${i + 1}: ` + 'Meridian renewal schedule clause details. '.repeat(12),
    ).join('\n\n');
    expect(longAttachmentText.length).toBeGreaterThan(9500);
    const segments = await SegmentInboxAttachmentText(longAttachmentText, 'contract.pdf');
    expect(segments.length).toBeGreaterThanOrEqual(4);

    const vectorDb = new PreFilteringMemoryVectorDB();
    semanticSvc.Configure({ VectorDB: vectorDb, Embedder: async (txt) => [txt.length / 1000, 1, 0, 0] });
    // R2-H5: Without an authorized ContentSource bound to active non-Off RedactionModeID, IndexAttachment MUST fail closed!
    await expect(
      semanticSvc.IndexAttachment(provider, alice, {
        AttachmentID: 'att-no-source',
        MessageID: MSG_ONE_ID,
        ThreadID: THREAD_ONE_ID,
        AccountID: ACCOUNT_ALICE_ID,
        OwnerUserID: USER_ALICE_ID,
        FileName: 'contract.pdf',
        ExtractedText: longAttachmentText,
        CachePolicy: 'EncryptedBodyCache',
      }),
    ).rejects.toThrow(/ContentSource/i);

    const csEnt = makeEntityInfo('88888888-8888-4888-8888-888888888801', 'MJ: Content Sources', [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Name' }, { Name: 'RedactionModeID' }, { Name: 'RedactionMode' }] as unknown as EntityFieldInfo[]);
    const ciEnt = makeEntityInfo('88888888-8888-4888-8888-888888888802', 'MJ: Content Items', [{ Name: 'ID', IsPrimaryKey: true }] as unknown as EntityFieldInfo[]);
    const attTables = new Map(tables);
    attTables.set('MJ: Content Sources', [
      { ID: 'cs-inbox-att-1', Name: 'Inbox Attachments', RedactionModeID: 'rm-redact', RedactionMode: 'Redact' },
    ]);
    attTables.set('MJ: Content Sources', [{ ID: 'cs-inbox-att-1', Name: 'Inbox Attachments', RedactionModeID: DEFAULT_INBOX_PII_REDACTION_MODE_ID, RedactionMode: 'Redact' }]);
    const attProvider = buildMockProvider({ Entities: [...createBaseEntities(), csEnt, ciEnt], Tables: attTables, CurrentUser: alice });
    const ingestSpy = vi
      .spyOn(ContentUploadIngestor.prototype, 'IngestText')
      .mockResolvedValue({ ContentItemID: 'ci-att-long-1' } as unknown as Awaited<ReturnType<ContentUploadIngestor['IngestText']>>);
    semanticSvc.Configure({
      VectorDB: vectorDb,
      Embedder: async (txt) => [txt.length / 1000, 1, 0, 0],
      ContentSourceID: 'cs-inbox-att-1',
    });
    const attIdx = await semanticSvc.IndexAttachment(attProvider, alice, {
      AttachmentID: 'att-long-1',
      MessageID: MSG_ONE_ID,
      ThreadID: THREAD_ONE_ID,
      AccountID: ACCOUNT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      FileName: 'contract.pdf',
      ExtractedText: longAttachmentText,
      CachePolicy: 'EncryptedBodyCache',
    });
    expect(attIdx.Indexed).toBe(true);
    expect(attIdx.ContentItemID).toBe('ci-att-long-1');
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    ingestSpy.mockRestore();
    expect(attIdx.SegmentCount).toBeGreaterThanOrEqual(4);
    expect(attIdx.VectorIDs.length).toBe(attIdx.SegmentCount);
    for (const vid of attIdx.VectorIDs) {
      expect(vectorDb.Records.get(vid)?.metadata?.['EntityName']).toBe('MJ: Inbox Message Attachments');
    }

    // R2-H7: Simulate fresh worker restart (empty in-memory tracking!) -> unconfigured fails closed
    semanticSvc.Reset();
    const unconfDel = await semanticSvc.DeleteMessageVector(MSG_ONE_ID, USER_ALICE_ID, attIdx.VectorIDs);
    expect(unconfDel.Success).toBe(false);

    // Fresh configured worker deletes EVERY multi-segment attachment vector using durable persisted VectorIDs!
    semanticSvc.Configure({ VectorDB: vectorDb, Embedder: async (txt) => [txt.length / 1000, 1, 0, 0] });
    const freshDel = await semanticSvc.DeleteMessageVector(MSG_ONE_ID, USER_ALICE_ID, attIdx.VectorIDs);
    expect(freshDel.Success).toBe(true);
    expect(freshDel.Deleted).toBe(true);
    for (const vid of attIdx.VectorIDs) {
      expect(vectorDb.Records.has(vid)).toBe(false);
    }
  });

  it('R2-H9 & R2-M12: structured provenance retraction preserves unrelated edges with matching substrings, and DraftReply excludes Queued/Failed outbox messages', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@acme.org');
    const tables = new Map<string, TestRow[]>([
      [
        'MJ: Inbox Channel Types',
        [{ ID: CHANNEL_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
      ],
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            AccountScope: 'Personal',
            AddressOrHandle: 'alice@acme.org',
            IsActive: true,
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [
          {
            ID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Subject: 'Draft History Check',
            Status: 'Open',
            DeletionState: 'Active',
            LastMessageAt: new Date().toISOString(),
          },
        ],
      ],
      [
        'MJ: Inbox Messages',
        [
          {
            ID: MSG_ONE_ID,
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            AuthoredBy: 'External Sender',
            SenderAddress: 'elena@northstar.org',
            SenderName: 'Elena',
            BodyPlainText: 'Inbound question only.',
          },
          {
            ID: '82000000-0000-4000-8000-000000000099',
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Queued',
            AuthoredBy: 'User',
            SenderAddress: 'alice@acme.org',
            SenderName: 'Alice',
            BodyPlainText: 'UNSENT_QUEUED_SECRET_TEXT',
          },
          {
            ID: '82000000-0000-4000-8000-000000000100',
            ThreadID: THREAD_ONE_ID,
            AccountID: ACCOUNT_ALICE_ID,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Failed',
            AuthoredBy: 'User',
            SenderAddress: 'alice@acme.org',
            SenderName: 'Alice',
            BodyPlainText: 'FAILED_OUTBOX_SECRET_TEXT',
          },
        ],
      ],
      [
        'MJ: Graphs',
        [
          {
            ID: PERSONAL_GRAPH_ALICE_ID,
            ScopeEntityID: ENTITY_USERS_ID,
            ScopeRecordID: USER_ALICE_ID,
            Name: 'Alice Personal Graph',
          },
        ],
      ],
      [
        'MJ: Graph Edges',
        [
          {
            ID: '62000000-0000-4000-8000-000000000001',
            GraphID: PERSONAL_GRAPH_ALICE_ID,
            Origin: 'Inferred',
            SourceEntityID: ENTITY_USERS_ID,
            SourceRecordID: USER_ALICE_ID,
            TargetEntityID: ENTITY_MEMBER_CONTACTS_ID,
            TargetRecordID: 'other-target',
            Attributes: JSON.stringify({ provenance: { sourceEntityId: ENTITY_LEGAL_CASES_ID, sourceRecordId: '42' } }),
          },
          {
            ID: '62000000-0000-4000-8000-000000000002',
            GraphID: PERSONAL_GRAPH_ALICE_ID,
            Origin: 'Inferred',
            SourceEntityID: ENTITY_USERS_ID,
            SourceRecordID: USER_ALICE_ID,
            TargetEntityID: ENTITY_MEMBER_CONTACTS_ID,
            TargetRecordID: 'unrelated-target',
            Attributes: JSON.stringify({ notes: 'Meeting room 42 booked for Friday' }),
          },
        ],
      ],
      [
        'MJ: AI Prompts',
        [
          { ID: '95000000-0000-4000-8000-000000000001', Name: 'Inbox: Draft Reply', Status: 'Active' },
        ],
      ],
      [
        'MJ: Inbox Governance Policies',
        [
          {
            ID: '96000000-0000-4000-8000-000000000001',
            Scope: 'Org Default',
            OwnerUserID: null,
            PolicyJSON: JSON.stringify({ EnableAIDrafts: true, DraftPromptName: 'Inbox: Draft Reply' }),
            IsActive: true,
          },
        ],
      ],
    ]);

    const provider = buildMockProvider({ Entities: createBaseEntities(), Tables: tables, CurrentUser: alice });
    const captured: Array<Record<string, unknown>> = [];
    const svc = new InboxService({
      HmacSecret: TEST_SECRET,
      AIService: new InboxAIService(() => ({
        async ExecutePrompt<T>(params: { data?: Record<string, unknown> }) {
          captured.push({ ...(params.data ?? {}) });
          return { success: true, result: { subject: 'Re:', bodyPlainText: 'OK', cautions: [] } as unknown as T };
        },
      })),
    });

    // R2-M12: DraftReply history must omit Queued & Failed outbox messages
    const draftRes = await svc.DraftReply(provider, alice, { ThreadID: THREAD_ONE_ID });
    expect(draftRes.Success).toBe(true);
    const historySent = String(captured[0]?.['threadHistory'] ?? '');
    expect(historySent).toContain('Inbound question only.');
    expect(historySent).not.toContain('UNSENT_QUEUED_SECRET_TEXT');
    expect(historySent).not.toContain('FAILED_OUTBOX_SECRET_TEXT');

    // R2-H9: Retracting record '42' removes ONLY the exact structured provenance edge and preserves room 42!
    const revokeRes = await svc.HandleSpaceGrantRevoked(provider, alice, {
      SourceEntityID: ENTITY_LEGAL_CASES_ID,
      SourceRecordID: '42',
      AllowGlobalVectorDelete: false,
      Reason: 'Revoked case 42',
    });
    expect(revokeRes.RetractedPersonalGraphEdges).toBe(1);
    const remainingEdges = tables.get('MJ: Graph Edges')!;
    expect(remainingEdges).toHaveLength(1);
    expect(remainingEdges[0]!['ID']).toBe('62000000-0000-4000-8000-000000000002');
    expect(INBOX_SPACE_GRANT_REVOKED_EVENT_CODE).toBe('MJ:Inbox:SpaceGrantRevoked');
    await WaitForPendingInboxRevocationTasks();
  });
});


describe('Round 3 Adversarial Regressions — R3-C1, R3-H1, R2-H1, R2-H6, R2-H9, R2-H12, R2-M1..M10', () => {
  it('R3-C1: prevents cross-user draft metadata tampering from deleting another user\'s vectors or ContentItems', async () => {
    const deletedVectorIds: string[] = [];
    const fakeVectorDb = {
      CreateRecords: vi.fn().mockResolvedValue({ success: true }),
      DeleteRecords: vi.fn().mockImplementation(async (records: Array<{ id: string }>) => {
        for (const r of records) deletedVectorIds.push(r.id);
        return { success: true };
      }),
      QueryIndex: vi.fn().mockResolvedValue({ success: true, data: { matches: [] } }),
    };
    const svc = GetInboxSemanticVectorService();
    svc.Reset();
    svc.Configure({
      VectorDB: fakeVectorDb as unknown as import('@memberjunction/ai-vectordb').VectorDBBase,
      Embedder: async () => [1, 0, 0],
    });

    // Attempt to pass Bob's vector IDs into Alice's message delete — MUST be strictly ignored (R3-C1).
    const aliceMsgId = '81000000-0000-4000-8000-00000000aa01';
    const bobMsgId = '81000000-0000-4000-8000-00000000bb02';
    const res = await svc.DeleteMessageVector(
      aliceMsgId,
      USER_ALICE_ID,
      [
        `inbox-msg:${bobMsgId}`,
        `inbox-att:${bobMsgId}:secret-doc:seg:0`,
        `inbox-att:${aliceMsgId}:own-doc:seg:0`,
      ],
    );
    expect(res.Success).toBe(true);
    expect(deletedVectorIds).toContain(`inbox-msg:${aliceMsgId}`);
    expect(deletedVectorIds).toContain(`inbox-att:${aliceMsgId}:own-doc:seg:0`);
    expect(deletedVectorIds).not.toContain(`inbox-msg:${bobMsgId}`);
    expect(deletedVectorIds).not.toContain(`inbox-att:${bobMsgId}:secret-doc:seg:0`);

    // Verify MJInboxMessageEntityServer refuses client draft updates carrying indexedVectorIds / indexedContentItemIds / draftSourceManifest
    const msgEntInfo = new EntityInfo({
      ID: ENTITY_INBOX_MESSAGES_ID,
      Name: 'MJ: Inbox Messages',
      BaseTable: 'InboxMessage',
      BaseView: 'vwInboxMessages',
      Fields: [
        { ID: 'f1', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowsNull: false },
        { ID: 'f2', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'ThreadID', Type: 'uniqueidentifier', Sequence: 2, AllowsNull: false },
        { ID: 'f3', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'AccountID', Type: 'uniqueidentifier', Sequence: 3, AllowsNull: false },
        { ID: 'f4', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'OwnerUserID', Type: 'uniqueidentifier', Sequence: 4, AllowsNull: false },
        { ID: 'f5', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'ProviderMessageID', Type: 'nvarchar', Sequence: 5, AllowsNull: false },
        { ID: 'f6', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'Direction', Type: 'nvarchar', Sequence: 6, AllowsNull: false },
        { ID: 'f7', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'IsDraft', Type: 'bit', Sequence: 7, AllowsNull: false },
        { ID: 'f8', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'OutboxState', Type: 'nvarchar', Sequence: 8, AllowsNull: false },
        { ID: 'f9', EntityID: ENTITY_INBOX_MESSAGES_ID, Name: 'MetadataJSON', Type: 'nvarchar', Sequence: 9, AllowsNull: true, AllowUpdateAPI: true },
      ],
    });
    const alice = { ...makeUser(USER_ALICE_ID, 'Alice', 'alice@acme.org'), Type: 'User', IsOwner: false } as unknown as UserInfo;
    const draft = new MJInboxMessageEntityServer(msgEntInfo);
    draft.ContextCurrentUser = alice;
    await draft.LoadFromData({
      ID: aliceMsgId,
      ThreadID: THREAD_ONE_ID,
      AccountID: ACCOUNT_ALICE_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'draft-r3c1',
      Direction: 'Outbound',
      IsDraft: true,
      OutboxState: 'None',
      MetadataJSON: JSON.stringify({ note: 'ok' }),
    });
    draft.MetadataJSON = JSON.stringify({
      note: 'ok',
      indexedVectorIds: [`inbox-msg:${bobMsgId}`],
    });
    const validation = draft.Validate();
    expect(validation.Success).toBe(false);
    expect(validation.Errors.map((e) => e.Message).join(' ')).toMatch(/server-controlled/i);
    svc.Reset();
  });

  it('R2-M1, R2-M2, R2-M3, R2-H12: handles opaque EntityID+RecordID candidates, preserves singleton ambiguity after RLS, blocks email-less bridging, and isolates unrelated contacts/phones externally', async () => {
    // R2-M1: Migrated metadata with EntityID + RecordID ONLY (no EntityName) still parses cleanly!
    const migratedMeta = JSON.stringify({
      senderCandidates: [
        { EntityID: ENTITY_MEMBER_CONTACTS_ID, RecordID: 'c-1', MatchedBy: 'DisplayName' },
        { EntityID: ENTITY_MEMBER_CONTACTS_ID, RecordID: 'c-2', MatchedBy: 'DisplayName' },
      ],
    });
    const parsedCands = ExtractSenderCandidatesFromMetadata(migratedMeta);
    expect(parsedCands).toHaveLength(2);
    expect(parsedCands[0]!.EntityID).toBe(ENTITY_MEMBER_CONTACTS_ID);
    expect(parsedCands[0]!.RecordID).toBe('c-1');

    // R2-M3: An email-less same-name record MUST NOT bridge two conflicting email records into one discrepancy!
    const discrepancies = DetectCrossSystemDiscrepancies([
      {
        EntityID: ENTITY_MEMBER_CONTACTS_ID,
        EntityName: 'CRM: Contacts',
        RecordID: 'maya-1',
        DisplayName: 'Maya Chen',
        State: 'Active',
        Fields: { Email: 'maya.alpha@acme.org', Status: 'Active' },
      },
      {
        EntityID: ENTITY_AMS_PROFILES_ID,
        EntityName: 'Association: Members',
        RecordID: 'maya-no-email',
        DisplayName: 'Maya Chen',
        State: 'Active',
        Fields: { Status: 'Lapsed' },
      },
      {
        EntityID: ENTITY_USERS_ID,
        EntityName: 'MJ: Users',
        RecordID: 'maya-2',
        DisplayName: 'Maya Chen',
        State: 'Active',
        Fields: { Email: 'maya.beta@other.org', Status: 'Pending' },
      },
    ]);
    for (const d of discrepancies) {
      const ids = d.Sources.map((s) => s.RecordID);
      expect(ids.includes('maya-1') && ids.includes('maya-2')).toBe(false);
    }

    // R2-H12: External grounding excludes Phone AND excludes unrelated third-party contacts!
    const grounding = BuildDraftGroundingFromFrontDoorContext(
      {
        SenderFactStrip: {
          EntityID: ENTITY_MEMBER_CONTACTS_ID,
          EntityName: 'CRM: Contacts',
          RecordID: 'c-sender',
          DisplayName: 'Maya Chen',
          SenderAddress: 'maya@client.org',
          VerificationState: 'Confirmed',
          Facts: [
            { Label: 'Title', Value: 'VP Ops' },
            { Label: 'Phone', Value: '555-0199' },
          ],
          SummaryLine: 'Maya Chen · VP Ops',
        },
        SenderDisambiguation: null,
        Discrepancies: [],
        VerifiedRecords: [
          {
            EntityID: ENTITY_MEMBER_CONTACTS_ID,
            EntityName: 'CRM: Contacts',
            RecordID: 'c-sender',
            DisplayName: 'Maya Chen',
            State: 'Confirmed',
            Fields: { Email: 'maya@client.org', Title: 'VP Ops', Phone: '555-0199' },
          },
          {
            EntityID: ENTITY_MEMBER_CONTACTS_ID,
            EntityName: 'CRM: Contacts',
            RecordID: 'c-third-party',
            DisplayName: 'Unrelated Bob',
            State: 'Active',
            Fields: { Email: 'bob@other-client.org', Title: 'CFO', Phone: '555-9999' },
          },
        ],
      },
      true,
      ['maya@client.org'],
    );
    const extText = grounding.PermittedExternalWording.join(' ');
    expect(extText).not.toContain('555-0199');
    expect(extText).not.toContain('555-9999');
    expect(extText).not.toContain('Unrelated Bob');
    expect(grounding.InternalOnlyDoNotDisclose.join(' ')).toContain('Unrelated Bob');
  });

  it('R2-M6 & R2-M10: compiles Smart Filter negation/quoted conjunctions strictly and rejects missing Status or unsupported RedactionMode', async () => {
    const notUrgent = CompileInboxSmartFilterPrompt('not urgent');
    expect(notUrgent.Valid).toBe(true);
    expect(notUrgent.WhereClause).toContain("TriagePriority <> 'Urgent'");

    const quotedOr = CompileInboxSmartFilterPrompt('urgent and subject contains "cats or dogs"');
    expect(quotedOr.Valid).toBe(true);
    expect(quotedOr.Spec?.Logic).toBe('and');
    expect(quotedOr.WhereClause).toContain('cats or dogs');

    const unsupported = CompileInboxSmartFilterPrompt('urgent threads from bob');
    expect(unsupported.Valid).toBe(false);
    expect(unsupported.WhereClause).toBe('1 = 0');

    // R2-M10: Missing Status and unknown mode name MUST fail closed!
    const alice = makeUser(USER_ALICE_ID, 'Alice', 'alice@acme.org');
    const entModes = makeEntityInfo('30000000-0000-4000-8000-000000000099', 'MJ: Redaction Modes', [
      { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
      { Name: 'Name', Type: 'nvarchar' },
      { Name: 'Status', Type: 'nvarchar' },
    ]);
    const provider = buildMockProvider({
      Entities: [entModes],
      Tables: new Map([
        [
          'MJ: Redaction Modes',
          [
            { ID: '30000000-0000-4000-8000-000000000101', Name: 'Redact', Status: null },
            { ID: '30000000-0000-4000-8000-000000000102', Name: 'CustomMysteryMode', Status: 'Active' },
          ],
        ],
      ]),
    });
    await expect(ResolveInboxRedactionPolicy(provider, alice, '30000000-0000-4000-8000-000000000101')).rejects.toThrow(/Active/i);
    await expect(ResolveInboxRedactionPolicy(provider, alice, 'CustomMysteryMode')).rejects.toThrow(/Unsupported/i);
  });

  it('R2-H9 & R3-H1: rejects cross-namespace provenance false matches, partially prunes multi-source edges, and hides foreign unsent drafts on shared threads', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice', 'alice@acme.org');
    const bob = makeUser(USER_BOB_ID, 'Bob', 'bob@acme.org');
    const entities = [
      makeEntityInfo(ENTITY_USERS_ID, 'MJ: Users', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'Name', Type: 'nvarchar' },
      ]),
      makeEntityInfo(ENTITY_GRAPHS_ID, 'MJ: Graphs', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'Name', Type: 'nvarchar' },
        { Name: 'ScopeEntityID', Type: 'uniqueidentifier' },
        { Name: 'ScopeRecordID', Type: 'nvarchar' },
      ]),
      makeEntityInfo(ENTITY_GRAPH_EDGES_ID, 'MJ: Graph Edges', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'GraphID', Type: 'uniqueidentifier' },
        { Name: 'Origin', Type: 'nvarchar' },
        { Name: 'SourceEntityID', Type: 'uniqueidentifier' },
        { Name: 'SourceRecordID', Type: 'nvarchar' },
        { Name: 'TargetEntityID', Type: 'uniqueidentifier' },
        { Name: 'TargetRecordID', Type: 'nvarchar' },
        { Name: 'Attributes', Type: 'nvarchar' },
      ]),
      makeEntityInfo('61000000-0000-4000-8000-000000000028', 'MJ: Inbox Accounts', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'OwnerUserID', Type: 'uniqueidentifier' },
        { Name: 'AccountScope', Type: 'nvarchar' },
        { Name: 'IsActive', Type: 'bit' },
        { Name: 'SyncPolicyJSON', Type: 'nvarchar' },
      ]),
      makeEntityInfo(ENTITY_INBOX_THREADS_ID, 'MJ: Inbox Threads', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'AccountID', Type: 'uniqueidentifier' },
        { Name: 'OwnerUserID', Type: 'uniqueidentifier' },
        { Name: 'Subject', Type: 'nvarchar' },
        { Name: 'DeletionState', Type: 'nvarchar' },
      ]),
      makeEntityInfo(ENTITY_INBOX_MESSAGES_ID, 'MJ: Inbox Messages', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'ThreadID', Type: 'uniqueidentifier' },
        { Name: 'AccountID', Type: 'uniqueidentifier' },
        { Name: 'OwnerUserID', Type: 'uniqueidentifier' },
        { Name: 'Direction', Type: 'nvarchar' },
        { Name: 'IsDraft', Type: 'bit' },
        { Name: 'BodyPlainText', Type: 'nvarchar' },
        { Name: 'MetadataJSON', Type: 'nvarchar' },
      ]),
      makeEntityInfo(ENTITY_INBOX_LINKS_ID, 'MJ: Inbox Entity Links', [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
        { Name: 'ThreadID', Type: 'uniqueidentifier' },
        { Name: 'TargetEntityID', Type: 'uniqueidentifier' },
        { Name: 'TargetRecordID', Type: 'nvarchar' },
      ]),
    ];

    const sharedAcctId = '11000000-0000-4000-8000-000000009999';
    const personalGraphId = '61000000-0000-4000-8000-000000009999';
    const tables = new Map<string, TestRow[]>([
      ['MJ: Graphs', [{ ID: personalGraphId, Name: 'Alice Personal', ScopeEntityID: ENTITY_USERS_ID, ScopeRecordID: USER_ALICE_ID }]],
      [
        'MJ: Graph Edges',
        [
          {
            ID: '62000000-0000-4000-8000-000000009901',
            GraphID: personalGraphId,
            Origin: 'Inferred',
            SourceEntityID: ENTITY_MEMBER_CONTACTS_ID,
            SourceRecordID: 'c-1',
            TargetEntityID: '61000000-0000-4000-8000-000000000028',
            TargetRecordID: 'a-1',
            // Cross-namespace mismatch: entityId is LegalCases, sourceRecordId is 42, while recordId is 999! MUST NOT match!
            Attributes: JSON.stringify({ entityId: ENTITY_LEGAL_CASES_ID, recordId: '999', sourceEntityId: ENTITY_MEMBER_CONTACTS_ID, sourceRecordId: '42' }),
          },
          {
            ID: '62000000-0000-4000-8000-000000009902',
            GraphID: personalGraphId,
            Origin: 'Inferred',
            SourceEntityID: ENTITY_MEMBER_CONTACTS_ID,
            SourceRecordID: 'c-1',
            TargetEntityID: '61000000-0000-4000-8000-000000000028',
            TargetRecordID: 'a-2',
            // Multi-source edge: revoking case 42 MUST prune ONLY case 42 and keep surviving source 77!
            Attributes: JSON.stringify({
              sources: [
                { sourceEntityId: ENTITY_LEGAL_CASES_ID, sourceRecordId: '42' },
                { sourceEntityId: ENTITY_LEGAL_CASES_ID, sourceRecordId: '77' },
              ],
            }),
          },
        ],
      ],
      [
        'MJ: Inbox Channel Types',
        [{ ID: CHANNEL_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
      ],
      [
        'MJ: Inbox Accounts',
        [
          {
            ID: sharedAcctId,
            ChannelTypeID: CHANNEL_OUTLOOK_ID,
            OwnerUserID: USER_BOB_ID,
            AccountScope: 'Org Shared',
            IsActive: true,
            SyncPolicyJSON: JSON.stringify({ authorizedUserIds: [USER_ALICE_ID, USER_BOB_ID] }),
          },
        ],
      ],
      [
        'MJ: Inbox Threads',
        [{ ID: THREAD_ONE_ID, AccountID: sharedAcctId, OwnerUserID: USER_BOB_ID, Subject: 'Shared Deal', DeletionState: 'Active' }],
      ],
      [
        'MJ: Inbox Messages',
        [
          { ID: MSG_ONE_ID, ThreadID: THREAD_ONE_ID, AccountID: sharedAcctId, OwnerUserID: USER_BOB_ID, Direction: 'Inbound', IsDraft: false, BodyPlainText: 'Shared inbound', MetadataJSON: null },
          { ID: '81000000-0000-4000-8000-000000009998', ThreadID: THREAD_ONE_ID, AccountID: sharedAcctId, OwnerUserID: USER_BOB_ID, Direction: 'Outbound', IsDraft: true, BodyPlainText: 'BOB_PRIVATE_UNSENT_DRAFT', MetadataJSON: null },
          {
            ID: '81000000-0000-4000-8000-000000009999',
            ThreadID: THREAD_ONE_ID,
            AccountID: sharedAcctId,
            OwnerUserID: USER_ALICE_ID,
            Direction: 'Outbound',
            IsDraft: true,
            BodyPlainText: 'ALICE_STALE_DRAFT_BASED_ON_REVOKED_SOURCE',
            MetadataJSON: JSON.stringify({ draftSourceManifest: [{ EntityID: ENTITY_LEGAL_CASES_ID, RecordID: 'revoked-42' }] }),
          },
        ],
      ],
      ['MJ: Inbox Entity Links', []],
    ]);

    const provider = buildMockProvider({ Entities: entities, Tables: tables });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    // R2-H9: Cross-namespace edge untouched; multi-source edge updated (NOT deleted) with surviving source 77!
    const revokeRes = await svc.HandleSpaceGrantRevoked(provider, alice, {
      SourceEntityID: ENTITY_LEGAL_CASES_ID,
      SourceRecordID: '42',
      AllowGlobalVectorDelete: false,
    });
    expect(revokeRes.RetractedPersonalGraphEdges).toBe(1);
    const edgesAfter = tables.get('MJ: Graph Edges')!;
    expect(edgesAfter).toHaveLength(2);
    const updatedMulti = edgesAfter.find((e) => e['ID'] === '62000000-0000-4000-8000-000000009902');
    expect(String(updatedMulti?.['Attributes'])).not.toContain('"42"');
    expect(String(updatedMulti?.['Attributes'])).toContain('"77"');

    // R3-H1: Alice reading shared thread MUST NOT see Bob's unsent draft, AND Alice's own stale draft (referencing revoked source) MUST be scrubbed!
    const threadRes = await svc.GetThread(provider, alice, THREAD_ONE_ID);
    expect(threadRes).not.toBeNull();
    const bodies = threadRes!.Messages.map((m) => m.BodyPlainText ?? '');
    expect(bodies.join(' ')).toContain('Shared inbound');
    expect(bodies.join(' ')).not.toContain('BOB_PRIVATE_UNSENT_DRAFT');
    expect(bodies.join(' ')).not.toContain('ALICE_STALE_DRAFT_BASED_ON_REVOKED_SOURCE');
    expect(bob.ID).toBe(USER_BOB_ID);
  });
});

describe('Round 4 Adversarial Regressions — R3-C1 outbox isolation, R2-H6/H9/H12, R2-M3/M4/M5/M6', () => {
  it('R3-C1 & R2-H7: principal-scoped retry outbox never crosses users and restored assets supersede stale queued deletes', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice', 'alice@acme.org');
    const bob = makeUser(USER_BOB_ID, 'Bob', 'bob@acme.org');
    const settingsEnt = makeEntityInfo('99999999-9999-4999-8999-999999999901', 'MJ: User Settings', [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }, { Name: 'Setting' }, { Name: 'Value' }] as unknown as EntityFieldInfo[]);
    const msgEnt = makeEntityInfo(ENTITY_INBOX_MESSAGES_ID, 'MJ: Inbox Messages', [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'OwnerUserID' }, { Name: 'MetadataJSON' }] as unknown as EntityFieldInfo[]);
    const usersEnt = makeEntityInfo('99999999-9999-4999-8999-999999999902', 'MJ: Users', [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'Name' }, { Name: 'Email' }, { Name: 'Type' }, { Name: 'IsActive' }] as unknown as EntityFieldInfo[]);
    const tables = new Map<string, TestRow[]>([
      ['MJ: User Settings', []],
      ['MJ: Inbox Messages', []],
      ['MJ: Users', [{ ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e', Name: 'System', Email: 'system@mj.local', Type: 'Owner', IsActive: true }]],
      [
        'MJ: Inbox Channel Types',
        [{ ID: '40000000-0000-4000-8000-000000000103', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }],
      ],
      [
        'MJ: Inbox Accounts',
        [
          { ID: ACCOUNT_ALICE_ID, ChannelTypeID: '40000000-0000-4000-8000-000000000103', OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', IsActive: true },
          { ID: ACCOUNT_BOB_ID, ChannelTypeID: '40000000-0000-4000-8000-000000000103', OwnerUserID: USER_BOB_ID, AccountScope: 'Personal', IsActive: true },
        ],
      ],
    ]);
    const providerA = buildMockProvider({ Entities: [settingsEnt, msgEnt, usersEnt], Tables: tables, CurrentUser: alice });
    const providerB = buildMockProvider({ Entities: [settingsEnt, msgEnt, usersEnt], Tables: tables, CurrentUser: bob });

    const vectorDb = new PreFilteringMemoryVectorDB();
    const svc = new InboxSemanticVectorService();
    svc.Configure({ VectorDB: vectorDb, Embedder: async () => [1, 0, 0, 0] });

    const msgAId = 'aaaa1111-1111-4111-8111-111111111111';
    const msgBId = 'bbbb2222-2222-4222-8222-222222222222';
    const msgB2Id = 'bbbb3333-3333-4333-8333-333333333333';
    const idxA1 = await svc.IndexMessage(providerA, alice, { ID: msgAId, ThreadID: THREAD_ONE_ID, AccountID: ACCOUNT_ALICE_ID, OwnerUserID: USER_ALICE_ID, Subject: 'A', BodyPlainText: 'Alice text' }, { CachePolicy: 'EncryptedBodyCache' });
    const idxB1 = await svc.IndexMessage(providerB, bob, { ID: msgBId, ThreadID: '81000000-0000-4000-8000-000000000002', AccountID: ACCOUNT_BOB_ID, OwnerUserID: USER_BOB_ID, Subject: 'B', BodyPlainText: 'Bob text' }, { CachePolicy: 'EncryptedBodyCache' });
    await svc.IndexMessage(providerB, bob, { ID: msgB2Id, ThreadID: '81000000-0000-4000-8000-000000000002', AccountID: ACCOUNT_BOB_ID, OwnerUserID: USER_BOB_ID, Subject: 'B2', BodyPlainText: 'Bob text 2' }, { CachePolicy: 'EncryptedBodyCache' });

    const vidA = idxA1.VectorID!;
    const vidB = idxB1.VectorID!;

    // 1. Both Alice's and Bob's deletes fail transiently -> each queued strictly under own principal!
    const origDel = vectorDb.DeleteRecords.bind(vectorDb);
    vi.spyOn(vectorDb, 'DeleteRecords').mockResolvedValue({ success: false, message: 'transient outage' });
    expect((await svc.DeleteMessageVector(msgAId, USER_ALICE_ID, [], { Provider: providerA, User: alice, DeletionKind: 'HardDelete' })).Success).toBe(false);
    expect((await svc.DeleteMessageVector(msgBId, USER_BOB_ID, [], { Provider: providerB, User: bob, DeletionKind: 'HardDelete' })).Success).toBe(false);
    expect(svc.GetPendingVectorDeleteIds(USER_ALICE_ID)).toContain(vidA);
    expect(svc.GetPendingVectorDeleteIds(USER_ALICE_ID)).not.toContain(vidB);
    expect(svc.GetPendingVectorDeleteIds(USER_BOB_ID)).toContain(vidB);
    expect(svc.GetPendingVectorDeleteIds(USER_BOB_ID)).not.toContain(vidA);

    // 2. Vector DB recovers; Alice drains -> ONLY Alice's vector deleted, Bob's vector untouched!
    vi.restoreAllMocks();
    const drainA = await svc.DrainPendingVectorDeletes(providerA, alice);
    expect(drainA.DrainedCount).toBeGreaterThanOrEqual(1);
    expect(vectorDb.Records.has(vidA)).toBe(false);
    expect(vectorDb.Records.has(vidB)).toBe(true);

    // 3. Alice restores/reindexes her message -> restored vector gets brand-new versioned physical ID (R3-C1)!
    const idxA2 = await svc.IndexMessage(providerA, alice, { ID: msgAId, ThreadID: THREAD_ONE_ID, AccountID: ACCOUNT_ALICE_ID, OwnerUserID: USER_ALICE_ID, Subject: 'A restored', BodyPlainText: 'Alice restored' }, { CachePolicy: 'EncryptedBodyCache' });
    const vidA2 = idxA2.VectorID!;
    expect(vidA2).not.toBe(vidA);
    expect(vectorDb.Records.has(vidA2)).toBe(true);

    // 4. Bob performs an unrelated successful delete on a FRESH service instance -> Bob's queued delete drains, Alice's restored vector SURVIVES!
    const freshSvc = new InboxSemanticVectorService();
    freshSvc.Configure({ VectorDB: vectorDb, Embedder: async () => [1, 0, 0, 0] });
    const delB2 = await freshSvc.DeleteMessageVector(msgB2Id, USER_BOB_ID, [], { Provider: providerB, User: bob });
    expect(delB2.Success).toBe(true);
    expect(vectorDb.Records.has(vidB)).toBe(false);
    expect(vectorDb.Records.has(vidA2)).toBe(true);
    void origDel;
  });

  it('R2-H6, R2-H12, R2-M3, R2-M4, R2-M5, R2-M6: canonical attachment ID, non-recipient external isolation, status dimensions, effective snooze sort, and strict Smart Filter grammar', () => {
    // R2-H6: Canonical attachment ID handles ID, id, AttachmentID, attachmentId, and zero-based att-0 consistently
    expect(CanonicalInboxAttachmentId({ ID: 'ATT-UPPER' }, 0)).toBe('att-upper');
    expect(CanonicalInboxAttachmentId({}, 0)).toBe('att-0');

    // R2-H12: External recipient mismatch OR multi-recipient external audience MUST keep Maya's facts strictly internal-only!
    const frontDoor: InboxFrontDoorContext = {
      ThreadID: THREAD_ONE_ID,
      PrimaryMessageID: MSG_ONE_ID,
      SenderFactStrip: {
        EntityID: ENTITY_MEMBER_CONTACTS_ID,
        EntityName: 'CRM: Contacts',
        RecordID: 'maya-1',
        DisplayName: 'Maya Chen',
        SenderAddress: 'maya@example.org',
        VerificationState: 'Confirmed',
        Facts: [{ Label: 'Status', Value: 'Lapsed' }],
        SummaryLine: 'Maya Chen · Status: Lapsed',
      },
      VerifiedRecords: [
        {
          EntityID: ENTITY_MEMBER_CONTACTS_ID,
          EntityName: 'CRM: Contacts',
          RecordID: 'maya-1',
          DisplayName: 'Maya Chen',
          State: 'Confirmed',
          Fields: { Email: 'maya@example.org', Status: 'Lapsed' },
        },
      ],
      Discrepancies: [],
      SenderDisambiguation: null,
      ComputedAtIso: new Date().toISOString(),
    };
    const unrelatedRecipientGrounding = BuildDraftGroundingFromFrontDoorContext(frontDoor, true, ['stranger@other.org']);
    expect(unrelatedRecipientGrounding.PermittedExternalWording.join(' ')).not.toContain('Maya');
    expect(unrelatedRecipientGrounding.PermittedExternalWording.join(' ')).not.toContain('Lapsed');
    const multiRecipientGrounding = BuildDraftGroundingFromFrontDoorContext(frontDoor, true, ['maya@example.org', 'thirdparty@other.org']);
    expect(multiRecipientGrounding.PermittedExternalWording.join(' ')).not.toContain('Lapsed');

    // R2-M3: MembershipStatus='Active' vs EnrollmentStatus='Completed' MUST NOT trigger a false conflict!
    const noFalseConflict = DetectCrossSystemDiscrepancies([
      {
        EntityID: ENTITY_AMS_PROFILES_ID,
        EntityName: 'AMS: Memberships',
        RecordID: 'm-1',
        DisplayName: 'Maya Chen',
        State: 'Active',
        Fields: { Email: 'maya@example.org', MembershipStatus: 'Active' },
      },
      {
        EntityID: ENTITY_LMS_RECORDS_ID,
        EntityName: 'LMS: Enrollments',
        RecordID: 'e-1',
        DisplayName: 'Maya Chen',
        State: 'Active',
        Fields: { Email: 'maya@example.org', EnrollmentStatus: 'Completed' },
      },
    ]);
    expect(noFalseConflict).toHaveLength(0);

    // R2-M4: ParseSafeInboxSortClauses reconstructs Status ASC from BuildSafeInboxViewOrderBy's effective-snooze CASE expression
    const statusOrderBy = BuildSafeInboxViewOrderBy(JSON.stringify([{ field: 'Status', direction: 'asc' }]));
    const parsedClauses = ParseSafeInboxSortClauses(statusOrderBy);
    expect(parsedClauses[0]).toEqual({ Field: 'Status', Direction: 'ASC' });

    // R2-M5 & R2-M6: Missing FilterSpec fails closed; dangling "urgent or" fails closed; "urgent unread or starred" keeps (AND) OR precedence!
    expect(CompileSafeInboxViewWhereClause(null).Valid).toBe(false);
    expect(CompileInboxSmartFilterPrompt('urgent or').Valid).toBe(false);
    expect(CompileInboxSmartFilterPrompt('and starred').Valid).toBe(false);
    const prec = CompileInboxSmartFilterPrompt('urgent unread or starred');
    expect(prec.Valid).toBe(true);
    expect(prec.WhereClause).toContain("((TriagePriority = 'Urgent' AND IsRead = 0) OR IsStarred = 1)");
  });
});

describe('Round 5 Adversarial Regression Suite (R3-C1, R3-H1, R2-H1, R2-H2, R2-H6, R2-H7, R2-H8, R2-H9, R2-H12, R2-M5, R5-M2, R5-M3)', () => {
  it('R3-C1 & R2-H7: defers destructive retry when validation fails, drains soft-deleted threads on a fresh worker, isolates per-message ContentItemIDs, and records ContentItemID before fallible embedding', async () => {
    const alice = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000011', Name: 'Alice', Email: 'alice@test.io', Type: 'User', IsActive: true });
    const msg1Id = '20000000-0000-4000-8000-000000000001';
    const msg2Id = '20000000-0000-4000-8000-000000000002';
    const thrId = '30000000-0000-4000-8000-000000000001';
    const acctId = '40000000-0000-4000-8000-000000000001';

        let failMsgValidation = true;
    let failContentOwnershipLookup = false;
    let threadDeletionState = 'SoftDeleted';
    const deletedVectorIds: string[] = [];
    let failVectorDelete = true;

    const fakeVecDb = {
      CreateRecords: vi.fn(async () => ({ success: true, message: '' })),
      DeleteRecords: vi.fn(async (recs: Array<{ id: string } | string>) => {
        if (failVectorDelete) return { success: false, message: 'vector outage' };
        deletedVectorIds.push(...recs.map((r) => (typeof r === 'string' ? r : r.id)));
        return { success: true, message: '' };
      }),
      QueryIndex: vi.fn(async () => ({ success: true, data: { matches: [] } })),
    } as unknown as import('@memberjunction/ai-vectordb').VectorDBBase;

    const settingsRows = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>();
    let setRowSeq = 0;
    const makeMockProv = () => {
      const entities = [
        new EntityInfo({ ID: 'e-msg', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages', Status: 'Active', IncludeInAPI: true }),
        new EntityInfo({ ID: 'e-thr', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true }),
        new EntityInfo({ ID: 'e-set', Name: 'MJ: User Settings', BaseTable: 'UserSetting', BaseView: 'vwUserSettings', Status: 'Active', IncludeInAPI: true }),
        new EntityInfo({ ID: 'e-ci', Name: 'MJ: Content Items', BaseTable: 'ContentItem', BaseView: 'vwContentItems', Status: 'Active', IncludeInAPI: true }),
        new EntityInfo({ ID: 'e-erd', Name: 'MJ: Entity Record Documents', BaseTable: 'EntityRecordDocument', BaseView: 'vwEntityRecordDocuments', Status: 'Active', IncludeInAPI: true }),
      ];
      return {
        Entities: entities,
        EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
        RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
          if (p.EntityName === 'MJ: User Settings') {
            const ef = p.ExtraFilter ?? '';
            const eqMatch = /Setting\s*=\s*'([^']+)'/i.exec(ef);
            if (eqMatch && !ef.includes('LIKE')) {
              return { Success: true, Results: Array.from(settingsRows.values()).filter((r) => r.Setting === eqMatch[1]!) };
            }
            return { Success: true, Results: Array.from(settingsRows.values()) };
          }
          if (p.EntityName === 'MJ: Inbox Messages') {
            if (failMsgValidation) return { Success: false, ErrorMessage: 'db unavailable', Results: [] };
            return {
              Success: true,
              Results: [
                { ID: msg1Id, ThreadID: thrId, AccountID: acctId, OwnerUserID: alice.ID, MetadataJSON: JSON.stringify({ indexedVectorIds: [`inbox-msg:${msg1Id}`] }) },
                { ID: msg2Id, ThreadID: thrId, AccountID: acctId, OwnerUserID: alice.ID, MetadataJSON: JSON.stringify({ indexedVectorIds: [`inbox-msg:${msg2Id}`] }) },
              ],
            };
          }
          if (p.EntityName === 'MJ: Inbox Threads') {
            return {
              Success: true,
              Results: [{ ID: thrId, DeletionState: threadDeletionState, AccountID: acctId, OwnerUserID: alice.ID }],
            };
          }
          if (p.EntityName === 'MJ: Content Items' || p.EntityName === 'MJ: Entity Record Documents') {
            if (failContentOwnershipLookup) {
              return { Success: false, ErrorMessage: 'content ownership lookup unavailable', Results: [] };
            }
            return { Success: true, Results: [] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => {
          const obj: { ID: string; UserID: string; Setting: string; Value: string; Load: (id: string) => Promise<boolean>; Save: () => Promise<boolean>; Delete: () => Promise<boolean>; LatestResult: { CompleteMessage: string } } = {
            ID: '',
            UserID: alice.ID,
            Setting: '',
            Value: '',
            Load: async (id: string) => {
              const found = settingsRows.get(id);
              if (!found) return false;
              obj.ID = found.ID; obj.UserID = found.UserID; obj.Setting = found.Setting; obj.Value = found.Value;
              return true;
            },
            Save: async () => {
              if (!obj.ID) obj.ID = `set-${++setRowSeq}`;
              settingsRows.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
              return true;
            },
            Delete: async () => { settingsRows.delete(obj.ID); return true; },
            LatestResult: { CompleteMessage: '' },
          };
          return obj;
        }),
      } as unknown as IMetadataProvider;
    };

    const provider = makeMockProv();
    const worker1 = new InboxSemanticVectorService();
    worker1.Configure({ VectorDB: fakeVecDb, Embedder: async () => [1, 0, 0] });

    // Soft-delete during vector & content-ownership outage queues 2 independent Inbox/PVD/* + 2 independent Inbox/PCID/* rows!
    failContentOwnershipLookup = true;
    const delRes = await worker1.DeleteThreadVectors(thrId, [msg1Id, msg2Id], alice.ID, [], {
      Provider: provider,
      User: alice,
      AccountID: acctId,
      ContentItemIDsByMessage: { [msg1Id]: ['ci-msg-1'], [msg2Id]: ['ci-msg-2'] },
    });
    expect(delRes.Success).toBe(false);
    expect(settingsRows.size).toBe(4);

    // 1) R3-C1: Failed validation query MUST DEFER ALL destructive vector deletes (0 deleted, 4 remaining)!
    failVectorDelete = false;
    failMsgValidation = true;
    const deferred = await worker1.DrainPendingVectorDeletes(provider, alice);
    expect(deferred.DrainedCount).toBe(0);
    expect(deferred.RemainingCount).toBe(4);
    expect(deletedVectorIds).toHaveLength(0);

    // 1b) R2-H7: Failed MJ: Content Items ownership lookup MUST RETAIN independent Inbox/PCID/* cleanup rows even as vectors drain!
    failMsgValidation = false;
    threadDeletionState = 'SoftDeleted';
    failContentOwnershipLookup = true;
    const deferredOwnership = await worker1.DrainPendingVectorDeletes(provider, alice);
    expect(deferredOwnership.DrainedCount).toBe(2);
    expect(deferredOwnership.RemainingCount).toBe(2);

    // 2) R2-H7: Independent FRESH worker instance recovers soft-deleted thread once ownership verification succeeds!
    failContentOwnershipLookup = false;
    const freshWorker = new InboxSemanticVectorService();
    freshWorker.Configure({ VectorDB: fakeVecDb, Embedder: async () => [1, 0, 0] });
    const recovered = await freshWorker.DrainPendingVectorDeletes(provider, alice);
    expect(recovered.DrainedCount).toBe(2);
    expect(recovered.RemainingCount).toBe(0);
    expect(recovered.SupersededCount).toBe(0);
    expect(deletedVectorIds).toContain(`inbox-msg:${msg1Id}`);
    expect(deletedVectorIds).toContain(`inbox-msg:${msg2Id}`);

    // 3) R2-H6: ReplaceAttachmentVectorIds removes obsolete segment :1 when shorter attachment has only :0
    const existing = new Set([`inbox-msg:${msg1Id}`, `inbox-att:${msg1Id}:att-1:0`, `inbox-att:${msg1Id}:att-1:1`]);
    const replaced = ReplaceAttachmentVectorIds(existing, msg1Id, 'att-1', [`inbox-att:${msg1Id}:att-1:0`]);
    expect(Array.from(replaced.Next)).toEqual([`inbox-msg:${msg1Id}`, `inbox-att:${msg1Id}:att-1:0`]);
    expect(replaced.Superseded).toEqual([`inbox-att:${msg1Id}:att-1:1`]);
  });

  it('R2-H1, R2-H12, R2-M5, R5-M2, R5-M3: enforces current-message-only confirmation, empty-recipient omission, legacy view preservation, negated LIKE, and backward-compatible Smart Filters', async () => {
    // R2-H12: Empty recipient list MUST NOT substitute original sender into PermittedExternalWording!
    const ctxWithSender: InboxFrontDoorContext = {
      ThreadID: 'thr-r5',
      SenderFactStrip: {
        EntityID: 'ent-c',
        EntityName: 'CRM: Contacts',
        RecordID: 'rec-elena',
        DisplayName: 'Elena Vance',
        SenderAddress: 'elena@northstar.org',
        VerificationState: 'Confirmed',
        Facts: [{ Label: 'Status', Value: 'Active' }],
        SummaryLine: 'Elena Vance · Status: Active',
      },
      SenderDisambiguation: null,
      Discrepancies: [],
      VerifiedRecords: [
        {
          EntityID: 'ent-c',
          EntityName: 'CRM: Contacts',
          RecordID: 'rec-elena',
          DisplayName: 'Elena Vance',
          State: 'Confirmed',
          Fields: { Email: 'elena@northstar.org', Status: 'Active' },
        },
      ],
      EvaluatedAt: new Date().toISOString(),
    };
    const emptyRecipGrounding = BuildDraftGroundingFromFrontDoorContext(ctxWithSender, true, []);
    expect(emptyRecipGrounding.PermittedExternalWording).toEqual([]);

    // R5-M2: Negated substring filter compiles to NOT (Subject LIKE '%Budget%' ESCAPE '\'), NEVER Subject <> 'Budget', and omits lossy Spec!
    const negSub = CompileInboxSmartFilterPrompt('not subject contains "Budget"');
    expect(negSub.Valid).toBe(true);
    expect(negSub.WhereClause).toContain("NOT (LOWER(Subject) LIKE LOWER('%Budget%') ESCAPE '\\')");
    expect(negSub.WhereClause).not.toContain("Subject <> 'Budget'");
    expect(negSub.Spec).toBeUndefined();

    const negParen = CompileInboxSmartFilterPrompt('not (urgent or starred)');
    expect(negParen.Valid).toBe(true);
    expect(negParen.WhereClause).toContain("NOT ((TriagePriority = 'Urgent' OR IsStarred = 1))");
    expect(negParen.Spec).toBeUndefined();

    // R5-M3: Previously valid saved Smart Filters remain valid!
    const noReply1 = CompileInboxSmartFilterPrompt('no reply needed');
    expect(noReply1.Valid).toBe(true);
    expect(noReply1.WhereClause).toContain('NeedsReply = 0');

    const noReply2 = CompileInboxSmartFilterPrompt('does not need reply');
    expect(noReply2.Valid).toBe(true);
    expect(noReply2.WhereClause).toContain('NeedsReply = 0');

    const commaAnd = CompileInboxSmartFilterPrompt('unread, and starred');
    expect(commaAnd.Valid).toBe(true);
    expect(commaAnd.WhereClause).toContain('IsRead = 0');
    expect(commaAnd.WhereClause).toContain('IsStarred = 1');

    // R2-M5: Editing a legacy view with unstructured WhereClause MUST be rejected without ReplaceUnstructuredFilter: true!
    const alice = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000011', Name: 'Alice', Email: 'alice@test.io', Type: 'User', IsActive: true });
    const legacyView = {
      ID: 'view-legacy-1',
      Name: 'Legacy Starred',
      Description: null,
      EntityID: 'ent-threads',
      UserID: alice.ID,
      IsShared: false,
      IsDefault: false,
      FilterState: null,
      WhereClause: 'IsStarred = 1',
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      SortState: null,
      DisplayState: null,
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const uvEntities = [
      new EntityInfo({ ID: 'ent-threads', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'ent-views', Name: 'MJ: User Views', BaseTable: 'UserView', BaseView: 'vwUserViews', Status: 'Active', IncludeInAPI: true }),
    ];
    const uvProv = {
      Entities: uvEntities,
      EntityByName: (n: string) => uvEntities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async () => ({ Success: true, Results: [legacyView] })),
    } as unknown as IMetadataProvider;

    const blockedEdit = await SaveInboxUserView(uvProv, alice, {
      ID: legacyView.ID,
      Name: 'Legacy Starred',
      FilterSpec: { Logic: 'and', Filters: [] },
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'urgent',
    });
    expect(blockedEdit.Success).toBe(false);
    expect(legacyView.WhereClause).toBe('IsStarred = 1');

    const explicitReplace = await SaveInboxUserView(uvProv, alice, {
      ID: legacyView.ID,
      Name: 'Legacy Starred',
      FilterSpec: { Logic: 'and', Filters: [] },
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'urgent',
      ReplaceUnstructuredFilter: true,
    });
    expect(explicitReplace.Success).toBe(true);
    expect(legacyView.WhereClause).toContain("TriagePriority = 'Urgent'");
  });

  it('R2-H1, R2-H2, R2-H9, R3-H1: historical confirmation never upgrades current Active link, thrown dismiss triggers rollback, sibling provenance tuples survive, and ID-only FLS/failed list lookup fail closed', async () => {
    const alice = new UserInfo(undefined, { ID: '10000000-0000-4000-8000-000000000011', Name: 'Alice', Email: 'alice@test.io', Type: 'User', IsActive: true, UserRoles: [{ RoleID: 'role-u', Role: 'UI' }] });
    const entContacts = new EntityInfo({
      ID: 'ent-contacts',
      Name: 'CRM: Contacts',
      BaseTable: 'Contact',
      BaseView: 'vwContacts',
      Status: 'Active',
      IncludeInAPI: true,
      Fields: [
        { ID: 'f-id', EntityID: 'ent-contacts', Name: 'ID', Sequence: 1, IsPrimaryKey: true, IsNameField: false, Type: 'uniqueidentifier' },
        { ID: 'f-name', EntityID: 'ent-contacts', Name: 'Name', Sequence: 2, IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar' },
        { ID: 'f-email', EntityID: 'ent-contacts', Name: 'Email', Sequence: 3, IsPrimaryKey: false, IsNameField: false, ExtendedType: 'Email', Type: 'nvarchar' },
      ],
      Permissions: [{ RoleID: 'role-u', Role: 'UI', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
    });
    Object.defineProperty(entContacts, 'FieldLevelSecurityApplies', { get: () => true });
    vi.spyOn(entContacts, 'GetDeniedReadFields').mockReturnValue(new Set(['secretnotes']));
    const entMsg = new EntityInfo({ ID: 'ent-msg', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages', Status: 'Active', IncludeInAPI: true });
    const entThr = new EntityInfo({ ID: 'ent-thr', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true });
    const entGraph = new EntityInfo({ ID: 'ent-g', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs', Status: 'Active', IncludeInAPI: true });
    const entEdge = new EntityInfo({ ID: 'ent-ge', Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges', Status: 'Active', IncludeInAPI: true });
    const entUsers = new EntityInfo({ ID: 'ent-u', Name: 'MJ: Users', BaseTable: 'User', BaseView: 'vwUsers', Status: 'Active', IncludeInAPI: true });
    const entities = [entContacts, entMsg, entThr, entGraph, entEdge, entUsers];

    // 1) R2-H1: Historical Confirmed link on older msg-old MUST NOT upgrade current msg-new Active link to Confirmed!
    const fdProv = {
      Entities: entities,
      EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      EntityByID: (id: string) => entities.find((e) => e.ID === id),
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [{ ID: 'rec-maya', Name: 'Maya Chen', Email: 'maya@acme.org' }],
      })),
    } as unknown as IMetadataProvider;
    const threadObj = { ID: 'thr-h1', OwnerUserID: alice.ID } as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity;
    const msgs = [
      { ID: 'msg-old', Direction: 'Inbound', SenderAddress: 'maya@acme.org', SenderName: 'Maya Chen', ReceivedAt: new Date('2026-12-01T10:00:00Z'), MetadataJSON: null },
      { ID: 'msg-new', Direction: 'Inbound', SenderAddress: 'maya@acme.org', SenderName: 'Maya Chen', ReceivedAt: new Date('2026-12-02T10:00:00Z'), MetadataJSON: null },
    ] as unknown as import('@memberjunction/core-entities').MJInboxMessageEntity[];
    const links = [
      {
        ID: 'lnk-old-confirmed',
        ThreadID: 'thr-h1',
        MessageID: 'msg-old',
        ResolvedForUserID: alice.ID,
        TargetEntityID: 'ent-contacts',
        TargetEntity: 'CRM: Contacts',
        TargetRecordID: 'rec-maya',
        TargetDisplayName: 'Maya Chen',
        State: 'Confirmed',
        PreflightWarningsJSON: JSON.stringify({ senderConfirmation: true }),
      },
      {
        ID: 'lnk-new-active',
        ThreadID: 'thr-h1',
        MessageID: 'msg-new',
        ResolvedForUserID: alice.ID,
        TargetEntityID: 'ent-contacts',
        TargetEntity: 'CRM: Contacts',
        TargetRecordID: 'rec-maya',
        TargetDisplayName: 'Maya Chen',
        State: 'Active',
        PreflightWarningsJSON: null,
      },
    ] as unknown as import('@memberjunction/core-entities').MJInboxEntityLinkEntity[];
    const fdCtx = await BuildDeterministicFrontDoorContext(fdProv, alice, threadObj, msgs, links);
    expect(fdCtx.SenderFactStrip?.VerificationState).toBe('Matched');

    // 2) R3-H1: Legacy ID-only SourceManifest fails closed when entity has active FLS denying any field!
    const svc = new InboxService({ HmacSecret: 'test-r5-secret' });
    const isRevoked = await (svc as unknown as {
      isSourceManifestRevokedOrStale: (p: IMetadataProvider, u: UserInfo, m: unknown) => Promise<boolean>;
    }).isSourceManifestRevokedOrStale(fdProv, alice, [{ EntityID: 'ent-contacts', RecordID: 'rec-maya' }]);
    expect(isRevoked).toBe(true);

    // 3) R3-H1: Failed list-provenance lookup scrubs TriageSummary fail-closed!
    const failListProv = {
      Entities: entities,
      EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'query timeout', Results: [] })),
    } as unknown as IMetadataProvider;
    const tWithSummary = { ID: 'thr-list-fail', AccountID: 'acct-1', TriageSummary: 'CONFIDENTIAL_SUMMARY' } as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity;
    const suppressed = await (svc as unknown as {
      scrubRevokedThreadTriageSummaries: (
        p: IMetadataProvider,
        u: UserInfo,
        t: unknown[],
        s: Set<string>,
      ) => Promise<{ Has: (id: string) => boolean }>;
    }).scrubRevokedThreadTriageSummaries(failListProv, alice, [tWithSummary], { Has: () => false } as unknown as Set<string>);
    expect(suppressed.Has('thr-list-fail')).toBe(true);
    expect(tWithSummary.TriageSummary).toBe('CONFIDENTIAL_SUMMARY');

    // 4) R2-H9: Sibling independent provenance tuples inside ONE object -> revoking A updates edge keeping B intact!
    const savedAttrs: string[] = [];
    const deletedEdges: string[] = [];
    const edgeObj = {
      ID: 'edge-multi-tuple',
      GraphID: 'pg-alice',
      Attributes: JSON.stringify({
        sourceEntityId: 'ent-contacts',
        sourceRecordId: 'rec-revoked-a',
        entityId: 'ent-contacts',
        recordId: 'rec-surviving-b',
      }),
      Save: vi.fn(async function (this: { Attributes: string }) {
        savedAttrs.push(this.Attributes);
        return true;
      }),
      Delete: vi.fn(async function (this: { ID: string }) {
        deletedEdges.push(this.ID);
        return true;
      }),
      LatestResult: { CompleteMessage: '' },
    };
    const revProv = {
      Entities: entities,
      EntityByName: (n: string) => entities.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Graphs') {
          return { Success: true, Results: [{ ID: 'pg-alice', ScopeEntityID: 'ent-u', ScopeRecordID: alice.ID }] };
        }
        if (p.EntityName === 'MJ: Graph Edges') {
          return { Success: true, Results: [edgeObj] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    await svc.HandleSpaceGrantRevoked(revProv, alice, {
      SourceEntityID: 'ent-contacts',
      SourceRecordID: 'rec-revoked-a',
      Reason: 'Tuple A withdrawn',
    });
    expect(deletedEdges).toHaveLength(0);
    expect(savedAttrs).toHaveLength(1);
    const updatedObj = JSON.parse(savedAttrs[0]!) as Record<string, unknown>;
    expect(updatedObj['sourceEntityId']).toBeUndefined();
    expect(updatedObj['sourceRecordId']).toBeUndefined();
    expect(updatedObj['entityId']).toBe('ent-contacts');
    expect(updatedObj['recordId']).toBe('rec-surviving-b');
  });

  it('Round 6 adversarial regressions: R3-C1, R6-H1, R2-H6, R2-H7, R3-H1, R2-H1, R2-H2, R2-H8, R2-H12, R2-M5', async () => {
    const alice = new UserInfo(undefined, { ID: '11111111-1111-4111-8111-111111111166', Name: 'Alice R6', Email: 'alice@acme.com', Type: 'User', IsActive: true });

    // 1) R6-H1: Overlapping colon-bearing attachment IDs (`doc:notes` vs `doc`) in BOTH indexing orders!
    const m1 = '66666666-6666-4666-8666-666666666601';
    const docNotesSeg0 = `inbox-att:${m1}:doc:notes:seg:0`;
    const docSeg0 = `inbox-att:${m1}:doc:seg:0`;
    const docSeg1 = `inbox-att:${m1}:doc:seg:1`;
    const order1 = ReplaceAttachmentVectorIds(new Set([docNotesSeg0, docSeg0, docSeg1]), m1, 'doc', [docSeg0]);
    expect(Array.from(order1.Next).sort()).toEqual([docNotesSeg0, docSeg0].sort());
    expect(order1.Superseded).toEqual([docSeg1]);
    const order2 = ReplaceAttachmentVectorIds(new Set([docSeg0, docNotesSeg0]), m1, 'doc:notes', [docNotesSeg0]);
    expect(Array.from(order2.Next).sort()).toEqual([docNotesSeg0, docSeg0].sort());
    expect(order2.Superseded).toEqual([]);

    // 2) R3-C1 & R2-H7: Attachment generation supersedes stale Worker A delete, empty parent-thread lookup defers, AND competing workers do not clobber each other's outbox!
    const r6Settings = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>();
    let r6Seq = 0;
    const deletedIds: string[] = [];
    let failDeletes = true;
    let emptyThreads = false;
    let liveMsgGen = 1;
    const thrId = '66666666-6666-4666-8666-666666666602';
    const msgA = '66666666-6666-4666-8666-666666666603';
    const msgB = '66666666-6666-4666-8666-666666666604';
    const acctId = '66666666-6666-4666-8666-666666666605';
    const attVecId = `inbox-att:${msgA}:doc:seg:0`;

    const vecDb = {
      CreateRecords: vi.fn(async () => ({ success: true, message: '' })),
      DeleteRecords: vi.fn(async (recs: Array<{ id: string } | string>) => {
        if (failDeletes) return { success: false, message: 'outage' };
        deletedIds.push(...recs.map((r) => (typeof r === 'string' ? r : r.id)));
        return { success: true, message: '' };
      }),
      QueryIndex: vi.fn(async () => ({ success: true, data: { matches: [] } })),
    } as unknown as import('@memberjunction/ai-vectordb').VectorDBBase;

    const ents = [
      new EntityInfo({ ID: 'e-m', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-t', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-s', Name: 'MJ: User Settings', BaseTable: 'UserSetting', BaseView: 'vwUserSettings', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-c', Name: 'MJ: Content Items', BaseTable: 'ContentItem', BaseView: 'vwContentItems', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-e', Name: 'MJ: Entity Record Documents', BaseTable: 'EntityRecordDocument', BaseView: 'vwEntityRecordDocuments', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-rm', Name: 'MJ: Redaction Modes', BaseTable: 'RedactionMode', BaseView: 'vwRedactionModes', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-cs', Name: 'MJ: Content Sources', BaseTable: 'ContentSource', BaseView: 'vwContentSources', Status: 'Active', IncludeInAPI: true }),
    ];
    const prov = {
      Entities: ents,
      EntityByName: (n: string) => ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Content Sources') {
          return { Success: true, Results: [{ ID: 'cs-r6-1', Name: 'Inbox Attachments', RedactionModeID: '66666666-6666-4666-8666-666666666699', RedactionMode: 'Hash' }] };
        }
        if (p.EntityName === 'MJ: Redaction Modes') {
          return { Success: true, Results: [{ ID: '66666666-6666-4666-8666-666666666699', Name: 'Hash', Status: 'Active' }] };
        }
        if (p.EntityName === 'MJ: User Settings') {
          const ef = (p as { ExtraFilter?: string }).ExtraFilter ?? '';
          const eqMatch = /Setting\s*=\s*'([^']+)'/i.exec(ef);
          if (eqMatch && !ef.includes('LIKE')) {
            return { Success: true, Results: Array.from(r6Settings.values()).filter((r) => r.Setting === eqMatch[1]!) };
          }
          return { Success: true, Results: Array.from(r6Settings.values()) };
        }
        if (p.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: msgA,
                ThreadID: thrId,
                AccountID: acctId,
                OwnerUserID: alice.ID,
                MetadataJSON: JSON.stringify({
                  indexedVectorIds: [attVecId],
                  indexGenerationByVectorId: { [attVecId]: liveMsgGen },
                }),
              },
              {
                ID: msgB,
                ThreadID: thrId,
                AccountID: acctId,
                OwnerUserID: alice.ID,
                MetadataJSON: JSON.stringify({ indexedVectorIds: [`inbox-msg:${msgB}`] }),
              },
            ],
          };
        }
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: acctId, ChannelTypeID: '40000000-0000-4000-8000-000000000106', OwnerUserID: alice.ID, AccountScope: 'Personal', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '40000000-0000-4000-8000-000000000106', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Threads') {
          if (emptyThreads) return { Success: true, Results: [] };
          return { Success: true, Results: [{ ID: thrId, DeletionState: 'Active', AccountID: acctId, OwnerUserID: alice.ID }] };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const obj: { ID: string; UserID: string; Setting: string; Value: string; Load: (id: string) => Promise<boolean>; Save: () => Promise<boolean>; Delete: () => Promise<boolean>; LatestResult: { CompleteMessage: string } } = {
          ID: '', UserID: alice.ID, Setting: '', Value: '',
          Load: async (id: string) => {
            const found = r6Settings.get(id);
            if (!found) return false;
            obj.ID = found.ID; obj.UserID = found.UserID; obj.Setting = found.Setting; obj.Value = found.Value;
            return true;
          },
          Save: async () => {
            if (!obj.ID) obj.ID = `s-${++r6Seq}`;
            r6Settings.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
            return true;
          },
          Delete: async () => { r6Settings.delete(obj.ID); return true; },
          LatestResult: { CompleteMessage: '' },
        };
        return obj;
      }),
    } as unknown as IMetadataProvider;

    const workerA = new InboxSemanticVectorService();
    workerA.Configure({ VectorDB: vecDb, Embedder: async () => [1, 0, 0] });
    const workerB = new InboxSemanticVectorService();
    workerB.Configure({ VectorDB: vecDb, Embedder: async () => [1, 0, 0] });

    await workerA.DeleteThreadVectors(thrId, [msgA], alice.ID, [attVecId], { Provider: prov, User: alice, AccountID: acctId });
    await workerB.DeleteThreadVectors(thrId, [msgB], alice.ID, [], { Provider: prov, User: alice, AccountID: acctId });

    const r6IngestSpy = vi
      .spyOn(ContentUploadIngestor.prototype, 'IngestText')
      .mockResolvedValue({ ContentItemID: 'ci-r6-att-1' } as unknown as Awaited<ReturnType<ContentUploadIngestor['IngestText']>>);
    let attIndexRes: Awaited<ReturnType<InboxSemanticVectorService['IndexAttachment']>>;
    try {
      attIndexRes = await workerA.IndexAttachment(prov, alice, {
        MessageID: msgA,
        ThreadID: thrId,
        AccountID: acctId,
        OwnerUserID: alice.ID,
        AttachmentID: 'doc',
        FileName: 'doc.txt',
        MimeType: 'text/plain',
        ExtractedText: 'Restored attachment content for R3-C1 verification',
        ContentSourceID: 'cs-r6-1',
        RedactionModeID: '66666666-6666-4666-8666-666666666699',
        CachePolicy: 'EncryptedBodyCache',
      });
    } finally {
      r6IngestSpy.mockRestore();
    }
    expect(attIndexRes.Indexed).toBe(true);
    expect(attIndexRes.Generation).toBeGreaterThan(1);
    liveMsgGen = attIndexRes.Generation!;

    // R2-H7: Reindexing msgA on workerA MUST NOT clobber workerB's independent Inbox/PVD/* row for msgB!
    const persistedAfterReindex = Array.from(r6Settings.values()).map((r) => JSON.parse(r.Value) as { VectorID: string });
    expect(persistedAfterReindex.some((e) => e.VectorID === `inbox-msg:${msgB}`)).toBe(true);

    // R3-C1: Empty parent-thread lookup MUST defer msgB instead of deleting it, while superseding attVecId!
    failDeletes = false;
    emptyThreads = true;
    const drainWithEmptyThread = await workerB.DrainPendingVectorDeletes(prov, alice);
    expect(deletedIds).not.toContain(attVecId);
    expect(deletedIds).not.toContain(`inbox-msg:${msgB}`);
    expect(drainWithEmptyThread.RemainingCount).toBeGreaterThanOrEqual(1);

    // 3) R2-H1: Equal-evidence current Active matches A and B + older historical Confirmed link for B MUST preserve ambiguity (null)!
    const entContacts = makeEntityInfo('66666666-6666-4666-8666-666666666610', 'CRM: Contacts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true, DefaultInView: true }),
      makeField('Email', { ExtendedType: 'Email', DefaultInView: true }),
    ]);
    const r2h1Prov = {
      Entities: [entContacts],
      EntityByID: (id: string) => (id === entContacts.ID ? entContacts : undefined),
      EntityByName: (n: string) => (n === 'CRM: Contacts' ? entContacts : undefined),
      RunView: vi.fn(async (p: { ExtraFilter?: string }) => {
        if (p.ExtraFilter?.includes('rec-a')) {
          return { Success: true, Results: [{ ID: 'rec-a', Name: 'Maya A', Email: 'maya@dual.io' }] };
        }
        if (p.ExtraFilter?.includes('rec-b')) {
          return { Success: true, Results: [{ ID: 'rec-b', Name: 'Maya B', Email: 'maya@dual.io' }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const fdTie = await BuildDeterministicFrontDoorContext(
      r2h1Prov,
      alice,
      { ID: thrId, AccountID: acctId } as unknown as import('@memberjunction/core-entities').MJInboxThreadEntity,
      [
        { ID: 'm-old', Direction: 'Inbound', SenderAddress: 'maya@dual.io', SenderName: 'Maya', ReceivedAt: new Date('2026-12-01T10:00:00Z'), MetadataJSON: null } as unknown as MJInboxMessageEntity,
        { ID: 'm-cur', Direction: 'Inbound', SenderAddress: 'maya@dual.io', SenderName: 'Maya', ReceivedAt: new Date('2026-12-02T10:00:00Z'), MetadataJSON: null } as unknown as MJInboxMessageEntity,
      ],
      [
        { ID: 'l-hist', MessageID: 'm-old', TargetEntityID: entContacts.ID, TargetEntity: 'CRM: Contacts', TargetRecordID: 'rec-b', State: 'Confirmed', Confidence: 1.0, PreflightWarningsJSON: JSON.stringify({ senderConfirmation: true }) } as unknown as MJInboxEntityLinkEntity,
        { ID: 'l-cur-a', MessageID: 'm-cur', TargetEntityID: entContacts.ID, TargetEntity: 'CRM: Contacts', TargetRecordID: 'rec-a', State: 'Active', Confidence: 0.9, PreflightWarningsJSON: null } as unknown as MJInboxEntityLinkEntity,
        { ID: 'l-cur-b', MessageID: 'm-cur', TargetEntityID: entContacts.ID, TargetEntity: 'CRM: Contacts', TargetRecordID: 'rec-b', State: 'Active', Confidence: 0.9, PreflightWarningsJSON: null } as unknown as MJInboxEntityLinkEntity,
      ],
    );
    expect(fdTie.SenderFactStrip).toBeNull();

    // 4) R2-H2: Concurrent ConfirmSenderDisambiguation calls serialize per (user, thread) and non-tx replacement rejects BEFORE any mutation!
    const svc = new InboxService({ HmacSecret: 'r6-test-hmac-secret' });
    const linkStore: Array<Record<string, unknown>> = [];
    const r2h2Ents = [
      entContacts,
      makeEntityInfo('e-thr-h2', 'MJ: Inbox Threads', [makeField('ID', { IsPrimaryKey: true }), makeField('AccountID'), makeField('OwnerUserID'), makeField('DeletionState')]),
      makeEntityInfo('e-msg-h2', 'MJ: Inbox Messages', [makeField('ID', { IsPrimaryKey: true }), makeField('ThreadID'), makeField('SenderAddress')]),
      makeEntityInfo('e-lnk-h2', 'MJ: Inbox Entity Links', [makeField('ID', { IsPrimaryKey: true }), makeField('ThreadID'), makeField('TargetDisplayName')]),
      makeEntityInfo('e-acc-h2', 'MJ: Inbox Accounts', [makeField('ID', { IsPrimaryKey: true }), makeField('OwnerUserID'), makeField('AccountScope')]),
      makeEntityInfo('e-res-h2', 'MJ: Inbox Entity Resolvers', [makeField('ID', { IsPrimaryKey: true })]),
    ];
    let linkSeq = 0;
    const r2h2Prov = {
      Entities: r2h2Ents,
      EntityByID: (id: string) => r2h2Ents.find((e) => e.ID === id),
      EntityByName: (n: string) => r2h2Ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
        if (p.EntityName === 'MJ: Inbox Threads') {
          return { Success: true, Results: [{ ID: thrId, AccountID: acctId, OwnerUserID: alice.ID, DeletionState: 'Active' }] };
        }
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: acctId, ChannelTypeID: '30000000-0000-4000-8000-000000000001', AccountScope: 'Personal', OwnerUserID: alice.ID }] };
        }
        if (p.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '30000000-0000-4000-8000-000000000001', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Messages') {
          return { Success: true, TotalRowCount: 1, Results: [{ ID: msgA, ThreadID: thrId, AccountID: acctId, OwnerUserID: alice.ID, Direction: 'Inbound', SenderAddress: 'maya@dual.io', SenderName: 'Maya', ReceivedAt: new Date(), MetadataJSON: null, Save: async () => true, LatestResult: { CompleteMessage: '' } }] };
        }
        if (p.EntityName === 'MJ: Inbox Entity Links') {
          return { Success: true, Results: linkStore.map((row) => ({ ...row, GetAll: () => ({ ...row }), Save: async () => true })) };
        }
        if (p.EntityName === 'CRM: Contacts') {
          if (p.ExtraFilter?.includes('rec-a')) return { Success: true, Results: [{ ID: 'rec-a', Name: 'Maya A', Email: 'maya@dual.io' }] };
          if (p.ExtraFilter?.includes('rec-b')) return { Success: true, Results: [{ ID: 'rec-b', Name: 'Maya B', Email: 'maya@dual.io' }] };
          return {
            Success: true,
            Results: [
              { ID: 'rec-a', Name: 'Maya A', Email: 'maya@dual.io' },
              { ID: 'rec-b', Name: 'Maya B', Email: 'maya@dual.io' },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const obj: Record<string, unknown> = {
          ID: `lnk-gen-${++linkSeq}`,
          LatestResult: { CompleteMessage: '' },
          LoadFromData: async (d: Record<string, unknown>) => {
            Object.assign(obj, d);
            return true;
          },
          GetAll: () => ({ ...obj }),
          Save: async () => {
            await new Promise((r) => setTimeout(r, 10));
            linkStore.push({ ...obj });
            return true;
          },
        };
        return obj;
      }),
    } as unknown as IMetadataProvider;
    const [conf1, conf2] = await Promise.all([
      svc.ConfirmSenderDisambiguation(r2h2Prov, alice, { ThreadID: thrId, MessageID: msgA, EntityID: entContacts.ID, RecordID: 'rec-a' }),
      svc.ConfirmSenderDisambiguation(r2h2Prov, alice, { ThreadID: thrId, MessageID: msgA, EntityID: entContacts.ID, RecordID: 'rec-b' }),
    ]);
    expect(Number(conf1.Success) + Number(conf2.Success)).toBe(1);
    expect(linkStore.filter((l) => l['State'] === 'Confirmed')).toHaveLength(1);

    // 5) R2-H12: Unresolved audience with isExternalAudience = false MUST emit empty PermittedExternalWording!
    const unresolvedGrounding = BuildDraftGroundingFromFrontDoorContext(
      {
        ThreadID: thrId,
        SenderFactStrip: {
          EntityID: entContacts.ID,
          EntityName: 'CRM: Contacts',
          RecordID: 'rec-a',
          DisplayName: 'Maya A',
          SenderAddress: 'maya@dual.io',
          SummaryLine: 'Maya A · Status: Active',
          Facts: [{ Label: 'Status', Value: 'Active' }],
          VerificationState: 'Confirmed',
        },
        SenderDisambiguation: null,
        Discrepancies: [],
        VerifiedRecords: [
          {
            EntityID: entContacts.ID,
            EntityName: 'CRM: Contacts',
            RecordID: 'rec-a',
            DisplayName: 'Maya A',
            State: 'Confirmed',
            Fields: { Name: 'Maya A', Email: 'maya@dual.io', Status: 'Active' },
          },
        ],
        EvaluatedAt: new Date().toISOString(),
      },
      false,
      [],
      false,
    );
    expect(unresolvedGrounding.PermittedExternalWording).toEqual([]);
    expect(unresolvedGrounding.VerifiedFacts).toEqual([]);

    // 6) R3-H1: Failed lookup in buildVerifiedSourceManifestEntries omits ID-only entry; missing SourceHash fails closed!
    const failProv = {
      Entities: [entContacts],
      EntityByID: () => entContacts,
      RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'lookup down', Results: [] })),
    } as unknown as IMetadataProvider;
    const svcPriv = svc as unknown as {
      buildVerifiedSourceManifestEntries: (p: IMetadataProvider, u: UserInfo, refs: Array<{ EntityID: string; RecordID: string }>) => Promise<unknown[]>;
      isSourceManifestRevokedOrStale: (p: IMetadataProvider, u: UserInfo, m: unknown) => Promise<boolean>;
    };
    const emptyOnFail = await svcPriv.buildVerifiedSourceManifestEntries(failProv, alice, [
      { EntityID: entContacts.ID, RecordID: 'rec-a' },
    ]);
    expect(emptyOnFail).toEqual([]);
    const staleWithoutHash = await svcPriv.isSourceManifestRevokedOrStale(r2h1Prov, alice, [
      { EntityID: entContacts.ID, RecordID: 'rec-a', Fields: ['Name'] },
    ]);
    expect(staleWithoutHash).toBe(true);

    // 7) R2-M5 & contraction polish: SmartFilter-enabled legacy view with independent IsStarred = 1 blocks save without opt-in; "doesn't need reply" compiles!
    const contraction = CompileInboxSmartFilterPrompt("doesn't need reply");
    expect(contraction.Valid).toBe(true);
    expect(contraction.WhereClause).toContain('NeedsReply = 0');

    const uvEnt = new EntityInfo({ ID: 'e-uv', Name: 'MJ: User Views', BaseTable: 'UserView', BaseView: 'vwUserViews', Status: 'Active', IncludeInAPI: true });
    const thrEnt = new EntityInfo({ ID: 'e-thr2', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true });
    const legacySmartView = {
      ID: '66666666-6666-4666-8666-666666666620',
      Name: 'Starred Urgent',
      Description: null,
      EntityID: thrEnt.ID,
      UserID: alice.ID,
      IsShared: false,
      IsDefault: false,
      FilterState: null,
      WhereClause: 'IsStarred = 1',
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'urgent',
      SmartFilterWhereClause: "TriagePriority = 'Urgent'",
      SortState: '[]',
      DisplayState: JSON.stringify({ inboxCustomView: true }),
      Save: vi.fn(async () => true),
    };
    const uvProv = {
      Entities: [uvEnt, thrEnt],
      EntityByName: (n: string) => (n === 'MJ: User Views' ? uvEnt : n === 'MJ: Inbox Threads' ? thrEnt : undefined),
      RunView: vi.fn(async () => ({ Success: true, Results: [legacySmartView] })),
    } as unknown as IMetadataProvider;
    const blockedSmartLegacy = await SaveInboxUserView(uvProv, alice, {
      ID: legacySmartView.ID,
      Name: 'Starred Urgent Renamed',
      FilterSpec: { Logic: 'and', Filters: [] },
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'urgent',
    });
    expect(blockedSmartLegacy.Success).toBe(false);
    expect(blockedSmartLegacy.ErrorMessage).toContain('ReplaceUnstructuredFilter');
    expect(legacySmartView.Save).not.toHaveBeenCalled();

    // 8) R2-H8: Role-only HandleSpaceGrantRevoked reconciles accountId provenance — deletes account-only edge AND prunes withdrawn accountId while retaining independently valid source tuple!
    const withdrawnAcctId = '66666666-6666-4666-8666-666666666630';
    let edgeOnlyAcctDeleted = false;
    let edgeMixedUpdatedAttrs: string | null = null;
    const edgeOnlyAcct = {
      ID: '66666666-6666-4666-8666-666666666631',
      GraphID: '66666666-6666-4666-8666-666666666632',
      TargetEntityID: entContacts.ID,
      TargetRecordID: 'rec-a',
      Attributes: JSON.stringify({ accountId: withdrawnAcctId }),
      Delete: vi.fn(async () => {
        edgeOnlyAcctDeleted = true;
        return true;
      }),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const edgeMixed = {
      ID: '66666666-6666-4666-8666-666666666633',
      GraphID: '66666666-6666-4666-8666-666666666632',
      TargetEntityID: entContacts.ID,
      TargetRecordID: 'rec-a',
      Attributes: JSON.stringify({ accountId: withdrawnAcctId, sourceEntityId: entContacts.ID, sourceRecordId: 'rec-a' }),
      Delete: vi.fn(async () => true),
      Save: vi.fn(async function (this: { Attributes: string }) {
        edgeMixedUpdatedAttrs = this.Attributes;
        return true;
      }),
      LatestResult: { CompleteMessage: '' },
    };
    const r2h8Ents = [
      entContacts,
      makeEntityInfo('e-g', 'MJ: Graphs', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-ge', 'MJ: Graph Edges', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-u', 'MJ: Users', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-ia', 'MJ: Inbox Accounts', [makeField('ID', { IsPrimaryKey: true })]),
    ];
    const r2h8Prov = {
      Entities: r2h8Ents,
      EntityByID: (id: string) => r2h8Ents.find((e) => e.ID === id),
      EntityByName: (n: string) => r2h8Ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Graphs') return { Success: true, Results: [{ ID: edgeOnlyAcct.GraphID }] };
        if (p.EntityName === 'MJ: Graph Edges') return { Success: true, Results: [edgeOnlyAcct, edgeMixed] };
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return {
            Success: true,
            Results: [{ ID: withdrawnAcctId, AccountScope: 'Org Shared', OwnerUserID: 'other-owner', IsActive: true, SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: ['role-revoked'] }) }],
          };
        }
        if (p.EntityName === 'CRM: Contacts') {
          return { Success: true, Results: [{ ID: 'rec-a', Name: 'Maya A', Email: 'maya@dual.io' }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const roleRevRes = await svc.HandleSpaceGrantRevoked(r2h8Prov, alice, { RevokedRoleID: 'role-revoked', ReconcileLiveAccess: true, Reason: 'Role removed from shared mailbox' });
    expect(roleRevRes.Success).toBe(true);
    expect(roleRevRes.RetractedPersonalGraphEdges).toBe(2);
    expect(edgeOnlyAcctDeleted).toBe(true);
    expect(edgeMixedUpdatedAttrs).not.toBeNull();
    expect(edgeMixedUpdatedAttrs!).not.toContain(withdrawnAcctId);
    expect(edgeMixedUpdatedAttrs!).toContain('rec-a');
  });

  it('Round 7 adversarial regressions: R3-C1, R6-H1, R2-H6, R2-H7, R3-H1, R2-H2, R2-H8, R7-H1, R7-H2, R7-H3, R2-M5', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice', 'alice@example.com');

    // 1) R6-H1: Legacy unmarked ID `inbox-att:m:doc:7` MUST NOT be treated as legacy segment 7 of `doc` when `doc:7` is a known live attachment!
    const r6m = '77770000-0000-4000-8000-000000000001';
    const doc7Base = `inbox-att:${r6m}:doc:7`;
    const docSeg0 = `inbox-att:${r6m}:doc:seg:0`;
    const repDoc = ReplaceAttachmentVectorIds(
      new Set([doc7Base, docSeg0]),
      r6m,
      'doc',
      [`inbox-att:${r6m}:doc:v:newver:seg:0`],
      ['doc', 'doc:7'],
    );
    expect(repDoc.Superseded).toEqual([docSeg0]);
    expect(repDoc.Superseded).not.toContain(doc7Base);
    expect(repDoc.Next.has(doc7Base)).toBe(true);
    expect(repDoc.Next.has(`inbox-att:${r6m}:doc:v:newver:seg:0`)).toBe(true);

    // 2) R3-C1 & R2-H7: concurrent atomic per-entry rows, fail-closed read, independent Inbox/PCID/*, same-ms equality, missing-row deferral
    const r7Settings = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>();
    let r7Seq = 0;
    let failOutboxRead = false;
    let returnEmptyMessages = false;
    let equalGen = 0;
    const r7Thr = '77770000-0000-4000-8000-000000000010';
    const r7Msg1 = '77770000-0000-4000-8000-000000000011';
    const r7Msg2 = '77770000-0000-4000-8000-000000000012';
    const r7Acct = '77770000-0000-4000-8000-000000000013';
    const r7Deleted: string[] = [];
    let failR7VecDel = true;
    const r7VecStore = new Map<string, { id: string }>();
    const r7VecDb = {
      CreateRecords: vi.fn(async (recs: Array<{ id: string }>) => {
        for (const r of recs) r7VecStore.set(r.id, r);
        return { success: true, message: '' };
      }),
      DeleteRecords: vi.fn(async (recs: Array<{ id: string }>) => {
        if (failR7VecDel) return { success: false, message: 'outage' };
        for (const r of recs) {
          r7Deleted.push(r.id);
          r7VecStore.delete(r.id);
        }
        return { success: true, message: '' };
      }),
      QueryIndex: vi.fn(async () => ({ success: true, data: { matches: [] } })),
    } as unknown as import('@memberjunction/ai-vectordb').VectorDBBase;
    const r7Ents = [
      new EntityInfo({ ID: 'e-m7', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-t7', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-s7', Name: 'MJ: User Settings', BaseTable: 'UserSetting', BaseView: 'vwUserSettings', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-ci7', Name: 'MJ: Content Items', BaseTable: 'ContentItem', BaseView: 'vwContentItems', Status: 'Active', IncludeInAPI: true }),
      new EntityInfo({ ID: 'e-erd7', Name: 'MJ: Entity Record Documents', BaseTable: 'EntityRecordDocument', BaseView: 'vwEntityRecordDocuments', Status: 'Active', IncludeInAPI: true }),
    ];
    const r7Msg1ActiveVid = `inbox-msg:${r7Msg1}`;
    const r7Prov = {
      Entities: r7Ents,
      EntityByName: (n: string) => r7Ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => {
        if (p.EntityName === 'MJ: User Settings') {
          if (failOutboxRead) return { Success: false, ErrorMessage: 'settings read outage', Results: [] };
          const ef = p.ExtraFilter ?? '';
          const eqMatch = /Setting\s*=\s*'([^']+)'/i.exec(ef);
          if (eqMatch && !ef.includes('LIKE')) {
            return { Success: true, Results: Array.from(r7Settings.values()).filter((r) => r.Setting === eqMatch[1]!) };
          }
          return { Success: true, Results: Array.from(r7Settings.values()) };
        }
        if (p.EntityName === 'MJ: Inbox Messages') {
          if (returnEmptyMessages) return { Success: true, Results: [] };
          return {
            Success: true,
            Results: [
              {
                ID: r7Msg1,
                ThreadID: r7Thr,
                AccountID: r7Acct,
                OwnerUserID: alice.ID,
                MetadataJSON: JSON.stringify({
                  indexedVectorIds: [r7Msg1ActiveVid],
                  indexGenerationByVectorId: { [r7Msg1ActiveVid]: equalGen },
                }),
              },
              {
                ID: r7Msg2,
                ThreadID: r7Thr,
                AccountID: r7Acct,
                OwnerUserID: alice.ID,
                MetadataJSON: JSON.stringify({ indexedVectorIds: [`inbox-msg:${r7Msg2}`] }),
              },
            ],
          };
        }
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: r7Acct, ChannelTypeID: '40000000-0000-4000-8000-000000000107', OwnerUserID: alice.ID, AccountScope: 'Personal', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '40000000-0000-4000-8000-000000000107', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Threads') {
          return { Success: true, Results: [{ ID: r7Thr, DeletionState: 'Active', AccountID: r7Acct, OwnerUserID: alice.ID }] };
        }
        if (p.EntityName === 'MJ: Content Items' || p.EntityName === 'MJ: Entity Record Documents') {
          return { Success: false, ErrorMessage: 'ci outage', Results: [] };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const obj: { ID: string; UserID: string; Setting: string; Value: string; Load: (id: string) => Promise<boolean>; Save: () => Promise<boolean>; Delete: () => Promise<boolean>; LatestResult: { CompleteMessage: string } } = {
          ID: '', UserID: alice.ID, Setting: '', Value: '',
          Load: async (id: string) => {
            const f = r7Settings.get(id);
            if (!f) return false;
            obj.ID = f.ID; obj.UserID = f.UserID; obj.Setting = f.Setting; obj.Value = f.Value;
            return true;
          },
          Save: async () => {
            if (!obj.ID) obj.ID = `s7-${++r7Seq}`;
            r7Settings.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
            return true;
          },
          Delete: async () => { r7Settings.delete(obj.ID); return true; },
          LatestResult: { CompleteMessage: '' },
        };
        return obj;
      }),
    } as unknown as IMetadataProvider;

    const w1 = new InboxSemanticVectorService();
    const w2 = new InboxSemanticVectorService();
    w1.Configure({ VectorDB: r7VecDb, Embedder: async () => [1, 0, 0] });
    w2.Configure({ VectorDB: r7VecDb, Embedder: async () => [1, 0, 0] });

    await Promise.all([
      w1.DeleteMessageVector(r7Msg1, alice.ID, [], { Provider: r7Prov, User: alice, AccountID: r7Acct, ContentItemIDs: ['ci-r7-att-1'] }),
      w2.DeleteMessageVector(r7Msg2, alice.ID, [], { Provider: r7Prov, User: alice, AccountID: r7Acct }),
    ]);
    const pvdRows = Array.from(r7Settings.values()).filter((r) => r.Setting.startsWith('Inbox/PVD/'));
    const pcidRows = Array.from(r7Settings.values()).filter((r) => r.Setting.startsWith('Inbox/PCID/'));
    expect(pvdRows.length).toBe(2);
    expect(pcidRows.length).toBe(1);

    failOutboxRead = true;
    failR7VecDel = false;
    const failedReadDrain = await w1.DrainPendingVectorDeletes(r7Prov, alice);
    expect(failedReadDrain.DrainedCount).toBe(0);
    expect(r7Settings.size).toBe(3);
    failOutboxRead = false;

    const reindexed1 = await w2.IndexMessage(r7Prov, alice, { ID: r7Msg1, ThreadID: r7Thr, AccountID: r7Acct, OwnerUserID: alice.ID, Subject: 'Restored', BodyPlainText: 'Restored body' }, { CachePolicy: 'EncryptedBodyCache' });
    expect(reindexed1.Indexed).toBe(true);
    expect(reindexed1.VectorID).toContain(':v:');
    expect(Array.from(r7Settings.values()).some((r) => r.Setting.startsWith('Inbox/PCID/'))).toBe(true);

    const msg1Entry = pvdRows.map((r) => JSON.parse(r.Value) as { VectorID: string; Generation: number }).find((e) => e.VectorID === `inbox-msg:${r7Msg1}`)!;
    equalGen = msg1Entry.Generation;
    const drainEq = await w1.DrainPendingVectorDeletes(r7Prov, alice);
    expect(r7Deleted).not.toContain(`inbox-msg:${r7Msg1}`);
    expect(r7VecStore.has(reindexed1.VectorID!)).toBe(true);
    expect(drainEq.SupersededCount).toBeGreaterThanOrEqual(1);

    returnEmptyMessages = true;
    const wFresh = new InboxSemanticVectorService();
    wFresh.Configure({ VectorDB: r7VecDb, Embedder: async () => [1, 0, 0] });
    await wFresh.DrainPendingVectorDeletes(r7Prov, alice);
    expect(r7Deleted).not.toContain(`inbox-msg:${r7Msg2}`);

    // 3) R2-H6: Explicit empty indexedVectorIds: [] rejects pending attachment hits (NEVER falls back to legacy heuristic!)
    const r2h6Thr = '77770000-0000-4000-8000-000000000020';
    const r2h6Msg = '77770000-0000-4000-8000-000000000021';
    const r2h6Acct = '77770000-0000-4000-8000-000000000022';
    const svcR7 = new InboxService({ HmacSecret: 'r7-test-secret' });
    const semSvcR7 = GetInboxSemanticVectorService();
    semSvcR7.Reset();
    semSvcR7.Configure({
      VectorDB: {
        QueryIndex: vi.fn(async () => ({
          success: true,
          data: {
            matches: [
              {
                id: `inbox-att:${r2h6Msg}:doc:seg:0`,
                score: 0.99,
                metadata: {
                  EntityName: 'MJ: Inbox Message Attachments',
                  RecordID: r2h6Msg,
                  ThreadID: r2h6Thr,
                  AccountID: r2h6Acct,
                  OwnerUserID: alice.ID,
                  AttachmentID: 'doc',
                  SegmentIndex: 0,
                },
              },
            ],
          },
        })),
        DeleteRecords: vi.fn(async () => ({ success: true, message: '' })),
      } as unknown as import('@memberjunction/ai-vectordb').VectorDBBase,
      Embedder: async () => [1, 0, 0],
    });
    const r2h6Ents = [
      makeEntityInfo('e-ia6', 'MJ: Inbox Accounts', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-it6', 'MJ: Inbox Threads', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-im6', 'MJ: Inbox Messages', [makeField('ID', { IsPrimaryKey: true })]),
    ];
    const r2h6Prov = {
      Entities: r2h6Ents,
      EntityByID: (id: string) => r2h6Ents.find((e) => e.ID === id),
      EntityByName: (n: string) => r2h6Ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: r2h6Acct, OwnerUserID: alice.ID, AccountScope: 'Personal', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: r2h6Msg,
                ThreadID: r2h6Thr,
                AccountID: r2h6Acct,
                OwnerUserID: alice.ID,
                IsDraft: false,
                MetadataJSON: JSON.stringify({
                  attachments: [{ id: 'doc', extractedText: 'Some changed attachment text' }],
                  indexedVectorIds: [],
                  pendingDeletionVectorIds: [`inbox-att:${r2h6Msg}:doc:seg:0`],
                }),
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const r2h6Search = await svcR7.Search(r2h6Prov, alice, { Query: 'annex secret' });
    expect(r2h6Search.Threads).toHaveLength(0);
    semSvcR7.Reset();

    // 4) R7-H3: Tied current records synthesize actionable picker & omit BOTH from PermittedExternalWording;
    //    confirmed Maya A + older confirmed Maya B sharing email admits ONLY Maya A!
    const entContacts7 = makeEntityInfo('77770000-0000-4000-8000-000000000030', 'CRM: Contacts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true, DefaultInView: true }),
      makeField('Email', { ExtendedType: 'Email', DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
    ]);
    const r7h3Rows = [
      { ID: 'rec-maya-a', Name: 'Maya a', Email: 'maya@dual.io', Status: 'Lapsed' },
      { ID: 'rec-maya-b', Name: 'Maya b', Email: 'maya@dual.io', Status: 'Active' },
    ];
    const r7h3Prov = {
      Entities: [entContacts7],
      EntityByID: (id: string) => (id === entContacts7.ID ? entContacts7 : undefined),
      EntityByName: (n: string) => (n === 'CRM: Contacts' ? entContacts7 : undefined),
      RunView: vi.fn(async (p: { ExtraFilter?: string }) => {
        const ef = p.ExtraFilter ?? '';
        const matched = r7h3Rows.filter((r) => ef.includes(r.ID));
        return { Success: true, Results: matched.length > 0 ? matched : r7h3Rows };
      }),
    } as unknown as IMetadataProvider;
    const tiedCtx = await BuildDeterministicFrontDoorContext(
      r7h3Prov,
      alice,
      { ID: 'thr-r7h3', Subject: 'Hi', IsExternalAudience: true } as unknown as MJInboxThreadEntity,
      [{ ID: 'msg-cur-r7', Direction: 'Inbound', IsDraft: false, SenderAddress: 'maya@dual.io', SenderName: 'Maya', MetadataJSON: null } as unknown as MJInboxMessageEntity],
      [
        { ID: 'l1', MessageID: 'msg-cur-r7', TargetEntityID: entContacts7.ID, TargetRecordID: 'rec-maya-a', State: 'Active', TextQuoteAnchorJSON: null, PreflightWarningsJSON: null } as unknown as MJInboxEntityLinkEntity,
        { ID: 'l2', MessageID: 'msg-cur-r7', TargetEntityID: entContacts7.ID, TargetRecordID: 'rec-maya-b', State: 'Active', TextQuoteAnchorJSON: null, PreflightWarningsJSON: null } as unknown as MJInboxEntityLinkEntity,
      ],
    );
    expect(tiedCtx.SenderFactStrip).toBeNull();
    expect(tiedCtx.SenderDisambiguation).not.toBeNull();
    expect(tiedCtx.SenderDisambiguation!.Candidates).toHaveLength(2);
    const tiedGrounding = BuildDraftGroundingFromFrontDoorContext(tiedCtx, true, ['maya@dual.io'], true);
    expect(tiedGrounding.PermittedExternalWording).toEqual([]);
    expect(tiedGrounding.VerifiedFacts).toEqual([]);

    const confirmedACtx = await BuildDeterministicFrontDoorContext(
      r7h3Prov,
      alice,
      { ID: 'thr-r7h3-2', Subject: 'Hi', IsExternalAudience: true } as unknown as MJInboxThreadEntity,
      [{ ID: 'msg-cur-r7-2', Direction: 'Inbound', IsDraft: false, SenderAddress: 'maya@dual.io', SenderName: 'Maya', MetadataJSON: null } as unknown as MJInboxMessageEntity],
      [
        { ID: 'l-a', MessageID: 'msg-cur-r7-2', TargetEntityID: entContacts7.ID, TargetRecordID: 'rec-maya-a', State: 'Confirmed', TextQuoteAnchorJSON: null, PreflightWarningsJSON: SENDER_CONFIRMATION_MARKER_JSON } as unknown as MJInboxEntityLinkEntity,
        { ID: 'l-b', MessageID: 'msg-old-r7', TargetEntityID: entContacts7.ID, TargetRecordID: 'rec-maya-b', State: 'Confirmed', TextQuoteAnchorJSON: null, PreflightWarningsJSON: SENDER_CONFIRMATION_MARKER_JSON } as unknown as MJInboxEntityLinkEntity,
      ],
    );
    expect(confirmedACtx.SenderFactStrip?.RecordID).toBe('rec-maya-a');
    const confirmedAGrounding = BuildDraftGroundingFromFrontDoorContext(confirmedACtx, true, ['maya@dual.io'], true);
    expect(confirmedAGrounding.PermittedExternalWording.some((s) => s.includes('Maya a'))).toBe(true);
    expect(confirmedAGrounding.PermittedExternalWording.some((s) => s.includes('Maya b'))).toBe(false);
    expect(confirmedAGrounding.InternalOnlyDoNotDisclose.some((s) => s.includes('Maya b'))).toBe(true);

    // 5) R7-H1 & R2-H8: failed account lookup defers reconciliation & returns Success: false; IsOwner admin retains edge!
    let edgeDeletedOnAcctErr = false;
    const r7h1Edge = {
      ID: 'edge-r7h1',
      GraphID: 'g-r7h1',
      Origin: 'Inferred',
      SourceEntityID: 'e-u7',
      SourceRecordID: alice.ID,
      TargetEntityID: entContacts7.ID,
      TargetRecordID: 'rec-maya-a',
      Attributes: JSON.stringify({ accountId: 'acct-err-1' }),
      Delete: vi.fn(async () => { edgeDeletedOnAcctErr = true; return true; }),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const r7h1Ents = [
      entContacts7,
      makeEntityInfo('e-g7', 'MJ: Graphs', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-ge7', 'MJ: Graph Edges', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-u7', 'MJ: Users', [makeField('ID', { IsPrimaryKey: true })]),
      makeEntityInfo('e-ia7', 'MJ: Inbox Accounts', [makeField('ID', { IsPrimaryKey: true })]),
    ];
    const r7h1Prov = {
      Entities: r7h1Ents,
      EntityByID: (id: string) => r7h1Ents.find((e) => e.ID === id),
      EntityByName: (n: string) => r7h1Ents.find((e) => e.Name.toLowerCase() === n.trim().toLowerCase()),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Graphs') return { Success: true, Results: [{ ID: 'g-r7h1' }] };
        if (p.EntityName === 'MJ: Graph Edges') return { Success: true, Results: [r7h1Edge] };
        if (p.EntityName === 'MJ: Inbox Accounts') return { Success: false, ErrorMessage: 'account DB outage', Results: [] };
        if (p.EntityName === 'CRM: Contacts') return { Success: true, Results: [{ ID: 'rec-maya-a', Name: 'Maya a', Email: 'maya@dual.io' }] };
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const failedAcctRec = await svcR7.HandleSpaceGrantRevoked(r7h1Prov, alice, { RevokedRoleID: 'role-x', ReconcileLiveAccess: true, Reason: 'Role change' });
    expect(failedAcctRec.Success).toBe(false);
    expect(edgeDeletedOnAcctErr).toBe(false);

    const ownerAdmin = new UserInfo(undefined, { ID: USER_ALICE_ID, Name: 'Admin', Email: 'admin@example.com', Type: 'Owner', IsActive: true, UserRoles: [] });
    let ownerEdgeDeleted = false;
    const ownerEdge = {
      ...r7h1Edge,
      Delete: vi.fn(async () => { ownerEdgeDeleted = true; return true; }),
    };
    const ownerProv = {
      ...r7h1Prov,
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Graphs') return { Success: true, Results: [{ ID: 'g-r7h1' }] };
        if (p.EntityName === 'MJ: Graph Edges') return { Success: true, Results: [ownerEdge] };
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: 'acct-err-1', AccountScope: 'Org Shared', OwnerUserID: 'other-owner', IsActive: true, SyncPolicyJSON: JSON.stringify({ AuthorizedUserIDs: [] }) }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const ownerRes = await svcR7.HandleSpaceGrantRevoked(ownerProv, ownerAdmin, { AccountID: 'acct-err-1', Reason: 'Explicit grant removed from owner admin' });
    expect(ownerRes.Success).toBe(true);
    expect(ownerEdgeDeleted).toBe(false);

    // 6) R2-M5: Structured rule PLUS independent extra SQL restriction in WhereClause MUST be blocked without ReplaceUnstructuredFilter: true!
    const threadsEnt7 = makeEntityInfo('e-it-r7', 'MJ: Inbox Threads', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('DeletionState'),
      makeField('NeedsReply'),
      makeField('IsStarred'),
      makeField('LastMessageAt'),
    ]);
    const uvEnt7 = makeEntityInfo('e-uv-r7', 'MJ: User Views', [makeField('ID', { IsPrimaryKey: true })]);
    const existingViewWithExtraSql = {
      ID: 'view-extra-sql-r7',
      EntityID: threadsEnt7.ID,
      UserID: alice.ID,
      Name: 'Extra SQL View',
      FilterState: JSON.stringify({ logic: 'and', filters: [{ field: 'NeedsReply', operator: 'eq', value: true }] }),
      WhereClause: "DeletionState = 'Active' AND NeedsReply = 1 AND IsStarred = 1",
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      SmartFilterWhereClause: null,
      DisplayState: JSON.stringify({ inboxCustomView: true }),
      Load: vi.fn(async () => true),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const r2m5Prov = {
      Entities: [threadsEnt7, uvEnt7],
      EntityByName: (n: string) => [threadsEnt7, uvEnt7].find((e) => e.Name === n),
      RunView: vi.fn(async () => ({ Success: true, Results: [existingViewWithExtraSql] })),
      GetEntityObject: vi.fn(async () => existingViewWithExtraSql),
    } as unknown as IMetadataProvider;
    const blockedExtraSql = await SaveInboxUserView(r2m5Prov, alice, {
      ID: 'view-extra-sql-r7',
      Name: 'Renamed Extra SQL View',
      FilterSpec: { Logic: 'and', Filters: [{ Field: 'NeedsReply', Operator: 'eq', Value: true }] },
    });
    expect(blockedExtraSql.Success).toBe(false);
    expect(blockedExtraSql.ErrorMessage).toContain('ReplaceUnstructuredFilter');
  });
  it('Round 8 adversarial regressions: R3-C1, R3-H1, R2-H2, R2-H7, R6-H1, R7-H1, R7-H2, R7-H3, R8-H1, R8-H2, R8-H3, R2-M5', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@meridian.example');

    // -------------------------------------------------------------------------
    // 1) R6-H1: Replacing `doc` MUST NOT delete doc:007, doc:seg:7, doc:v:notes, doc:7, doc:notes
    // -------------------------------------------------------------------------
    const r6MsgId = '88000000-0000-4000-8000-000000000601';
    const knownAtts = new Set(['doc', 'doc:7', 'doc:notes', 'doc:007', 'doc:seg:7', 'doc:v:notes']);
    const existingAttVids = new Set([
      `inbox-att:${r6MsgId}:doc:seg:0`,
      `inbox-att:${r6MsgId}:doc:7`,
      `inbox-att:${r6MsgId}:doc:notes`,
      `inbox-att:${r6MsgId}:doc:007`,
      `inbox-att:${r6MsgId}:doc:seg:7`,
      `inbox-att:${r6MsgId}:doc:v:notes:seg:0`,
    ]);
    const replacedDoc = ReplaceAttachmentVectorIds(
      existingAttVids,
      r6MsgId,
      'doc',
      [`inbox-att:${r6MsgId}:doc:v:a1b2c3d4e5f6:seg:0`],
      knownAtts,
    );
    expect(replacedDoc.Superseded).toEqual([`inbox-att:${r6MsgId}:doc:seg:0`]);
    expect(replacedDoc.Next.has(`inbox-att:${r6MsgId}:doc:7`)).toBe(true);
    expect(replacedDoc.Next.has(`inbox-att:${r6MsgId}:doc:notes`)).toBe(true);
    expect(replacedDoc.Next.has(`inbox-att:${r6MsgId}:doc:007`)).toBe(true);
    expect(replacedDoc.Next.has(`inbox-att:${r6MsgId}:doc:seg:7`)).toBe(true);
    expect(replacedDoc.Next.has(`inbox-att:${r6MsgId}:doc:v:notes:seg:0`)).toBe(true);

    // -------------------------------------------------------------------------
    // 2) R3-C1: Overlapping soft-delete Save() pausing between 2 messages vs restore MUST NOT delete restored vector!
    // -------------------------------------------------------------------------
    const r3c1ThrId = '88000000-0000-4000-8000-000000000101';
    const r3c1Msg1 = '88000000-0000-4000-8000-000000000102';
    const r3c1Msg2 = '88000000-0000-4000-8000-000000000103';
    const r3c1Acct = '88000000-0000-4000-8000-000000000104';
    const r3c1Store = new Map<string, VectorRecord>();
    const r3c1DeletedBatches: string[][] = [];
    const r3c1VecDb = {
      CreateRecords: vi.fn(async (recs: VectorRecord[]) => {
        for (const r of recs) r3c1Store.set(r.id.toLowerCase(), r);
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      DeleteRecords: vi.fn(async (recs: VectorRecord[]) => {
        r3c1DeletedBatches.push(recs.map((r) => r.id.toLowerCase()));
        for (const r of recs) r3c1Store.delete(r.id.toLowerCase());
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      QueryIndex: vi.fn(async () => ({ success: true, message: '', data: { matches: [] } }) as BaseResponse),
    } as unknown as VectorDBBase;

    const sem = GetInboxSemanticVectorService();
    sem.Reset();
    sem.Configure({ VectorDB: r3c1VecDb, Embedder: async () => [1, 0, 0] });

    const r3c1ThrEnt = makeEntityInfo('88000000-0000-4000-8000-000000000110', 'MJ: Inbox Threads', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('AccountID'),
      makeField('OwnerUserID'),
      makeField('DeletionState'),
    ]);
    const r3c1MsgEnt = makeEntityInfo('88000000-0000-4000-8000-000000000111', 'MJ: Inbox Messages', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('ThreadID'),
      makeField('AccountID'),
      makeField('OwnerUserID'),
      makeField('Subject'),
      makeField('BodyPlainText'),
      makeField('IsDraft'),
      makeField('MetadataJSON'),
    ]);
    const r3c1AcctEnt = makeEntityInfo('88000000-0000-4000-8000-000000000112', 'MJ: Inbox Accounts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('AccountScope'),
    ]);

    let currentThrDeletionState: string = 'Active';
    const msgDb = new Map<string, { ID: string; ThreadID: string; AccountID: string; OwnerUserID: string; Subject: string; BodyPlainText: string; IsDraft: boolean; MetadataJSON: string | null }>([
      [r3c1Msg1, { ID: r3c1Msg1, ThreadID: r3c1ThrId, AccountID: r3c1Acct, OwnerUserID: alice.ID, Subject: 'S1', BodyPlainText: 'Initial body 1', IsDraft: false, MetadataJSON: null }],
      [r3c1Msg2, { ID: r3c1Msg2, ThreadID: r3c1ThrId, AccountID: r3c1Acct, OwnerUserID: alice.ID, Subject: 'S2', BodyPlainText: 'Initial body 2', IsDraft: false, MetadataJSON: null }],
    ]);

    let releasePauseMsg2!: () => void;
    let reachedPauseMsg2!: () => void;
    const msg2PauseGate = new Promise<void>((resolve) => { releasePauseMsg2 = resolve; });
    const msg2Reached = new Promise<void>((resolve) => { reachedPauseMsg2 = resolve; });
    let shouldPauseOnMsg2Load = true;

    const r3c1Prov = {
      Entities: [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt],
      EntityByName: (n: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Threads') {
          return { Success: true, Results: [{ ID: r3c1ThrId, DeletionState: currentThrDeletionState }] };
        }
        if (params.EntityName === 'MJ: Inbox Messages') {
          return { Success: true, Results: Array.from(msgDb.values()).map((r) => ({ ...r })) };
        }
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: r3c1Acct, ChannelTypeID: 'r3c1-ct-outlook', AccountScope: 'Personal' }] };
        }
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: 'r3c1-ct-outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }) }] };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async (name: string) => {
        if (name === 'MJ: Inbox Messages') {
          const obj = {
            ID: '',
            MetadataJSON: null as string | null,
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string) => {
              if (id === r3c1Msg2 && shouldPauseOnMsg2Load) {
                shouldPauseOnMsg2Load = false;
                reachedPauseMsg2();
                await msg2PauseGate;
              }
              const row = msgDb.get(id);
              if (!row) return false;
              obj.ID = row.ID;
              obj.MetadataJSON = row.MetadataJSON;
              return true;
            },
            Save: async () => {
              const row = msgDb.get(obj.ID);
              if (!row) return false;
              row.MetadataJSON = obj.MetadataJSON;
              return true;
            },
          };
          return obj;
        }
        throw new Error(`Unexpected entity ${name}`);
      }),
      Save: vi.fn(async (ent: { DeletionState?: string }) => {
        if (ent.DeletionState) currentThrDeletionState = ent.DeletionState;
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    const initialIdx = await sem.IndexMessage(
      r3c1Prov,
      alice,
      {
        ID: r3c1Msg1,
        ThreadID: r3c1ThrId,
        AccountID: r3c1Acct,
        OwnerUserID: alice.ID,
        Subject: 'S1',
        BodyPlainText: 'Initial body 1',
      },
      { CachePolicy: 'EncryptedBodyCache' },
    );
    expect(initialIdx.VectorID).toBeTruthy();
    msgDb.get(r3c1Msg1)!.MetadataJSON = JSON.stringify({
      indexedVectorIds: [initialIdx.VectorID!],
      indexGenerationByVectorId: { [initialIdx.VectorID!.toLowerCase()]: initialIdx.Generation },
    });

    const makeThreadServerInst = (prevState: string, nextState: string): MJInboxThreadEntityServer => {
      const inst = Object.create(MJInboxThreadEntityServer.prototype) as MJInboxThreadEntityServer;
      Object.defineProperties(inst, {
        ID: { value: r3c1ThrId, writable: true, configurable: true },
        AccountID: { value: r3c1Acct, writable: true, configurable: true },
        OwnerUserID: { value: alice.ID, writable: true, configurable: true },
        IsSaved: { value: true, writable: true, configurable: true },
        ContextCurrentUser: { value: alice, writable: true, configurable: true },
        ProviderToUse: { value: r3c1Prov, writable: true, configurable: true },
        DeletionState: { value: nextState, writable: true, configurable: true },
        GetFieldByName: {
          value: (fn: string) =>
            fn === 'DeletionState' ? { OldValue: prevState, Value: nextState, Dirty: prevState !== nextState } : null,
          configurable: true,
        },
      });
      return inst;
    };

    let markRestoreSuperSaved!: () => void;
    const restoreSuperSaved = new Promise<void>((r) => { markRestoreSuperSaved = r; });
    const baseSaveProto = Object.getPrototypeOf(MJInboxThreadEntityServer.prototype) as { Save: () => Promise<boolean> };
    const superSaveSpy = vi.spyOn(baseSaveProto, 'Save').mockImplementation(async function (this: { DeletionState?: string }) {
      if (this.DeletionState) currentThrDeletionState = this.DeletionState;
      if (this.DeletionState === 'Active') markRestoreSuperSaved();
      return true;
    });
    try {
      const softDeleteInst = makeThreadServerInst('Active', 'Hidden Pending Confirm');
      const softDeletePromise = softDeleteInst.Save();
      await msg2Reached;

      // Concurrent restore commits DeletionState=Active while softDeleteInst is paused loading msg2;
      // thread vector lifecycle lock serializes restore re-index cleanly behind soft-delete abort!
      const restoreInst = makeThreadServerInst('Hidden Pending Confirm', 'Active');
      const restorePromise = restoreInst.Save();
      await restoreSuperSaved;
      expect(currentThrDeletionState).toBe('Active');

      // Resume original soft-delete Save() — soft-delete aborts cleanly and restore publishes surviving vector!
      releasePauseMsg2();
      const [softDeletedSaved, restoredSaved] = await Promise.all([softDeletePromise, restorePromise]);
      expect(softDeletedSaved).toBe(true);
      expect(restoredSaved).toBe(true);
      const restoredMeta = JSON.parse(msgDb.get(r3c1Msg1)!.MetadataJSON!) as { indexedVectorIds: string[] };
      expect(restoredMeta.indexedVectorIds.length).toBe(1);
      const restoredVid = restoredMeta.indexedVectorIds[0]!;
      expect(restoredVid).not.toBe(initialIdx.VectorID!.toLowerCase());
      expect(currentThrDeletionState).toBe('Active');
      expect(r3c1Store.has(restoredVid)).toBe(true);
      expect(r3c1DeletedBatches.flat()).not.toContain(restoredVid);
    } finally {
      superSaveSpy.mockRestore();
      sem.Reset();
    }

    // -------------------------------------------------------------------------
    // 3) R7-H2: Alpha -> Beta first deletion MUST NOT report Deleted: true or drop Alpha vector!
    // -------------------------------------------------------------------------
    const alphaStore = new Map<string, VectorRecord>();
    const betaStore = new Map<string, VectorRecord>();
    @RegisterClass(VectorDBBase, 'TestR8AlphaVectorDB')
    class TestR8AlphaVectorDB extends VectorDBBase {
      public override async CreateRecords(recs: VectorRecord[]): Promise<BaseResponse> {
        for (const r of recs) alphaStore.set(r.id.toLowerCase(), r);
        return { success: true, message: '', data: null };
      }
      public override async DeleteRecords(recs: VectorRecord[]): Promise<BaseResponse> {
        for (const r of recs) alphaStore.delete(r.id.toLowerCase());
        return { success: true, message: '', data: null };
      }
      public override async ListIndexes(): Promise<IndexList> { return { indexes: [] }; }
      public override async CreateIndex(_p: CreateIndexParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async DeleteIndex(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async EditIndex(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async QueryIndex(_p: QueryOptions): Promise<BaseResponse> { return { success: true, message: '', data: { matches: [] } }; }
      public override async GetRecord(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async GetRecords(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: [] }; }
      public override async CreateRecord(_r: VectorRecord): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async UpdateRecord(_r: UpdateOptions): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async UpdateRecords(_r: UpdateOptions[]): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async DeleteRecord(_r: VectorRecord): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async ListVectorIDs(_p: ListVectorIDsParams): Promise<ListVectorIDsResult> { return { ids: Array.from(alphaStore.keys()) }; }
    }
    @RegisterClass(VectorDBBase, 'TestR8BetaVectorDB')
    class TestR8BetaVectorDB extends VectorDBBase {
      public override async CreateRecords(recs: VectorRecord[]): Promise<BaseResponse> {
        for (const r of recs) betaStore.set(r.id.toLowerCase(), r);
        return { success: true, message: '', data: null };
      }
      public override async DeleteRecords(recs: VectorRecord[]): Promise<BaseResponse> {
        // Beta happily reports success even for absent IDs (exact Astra R7-H2 reproduction!)
        for (const r of recs) betaStore.delete(r.id.toLowerCase());
        return { success: true, message: '', data: null };
      }
      public override async ListIndexes(): Promise<IndexList> { return { indexes: [] }; }
      public override async CreateIndex(_p: CreateIndexParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async DeleteIndex(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async EditIndex(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async QueryIndex(_p: QueryOptions): Promise<BaseResponse> { return { success: true, message: '', data: { matches: [] } }; }
      public override async GetRecord(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async GetRecords(_p: BaseRequestParams): Promise<BaseResponse> { return { success: true, message: '', data: [] }; }
      public override async CreateRecord(_r: VectorRecord): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async UpdateRecord(_r: UpdateOptions): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async UpdateRecords(_r: UpdateOptions[]): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async DeleteRecord(_r: VectorRecord): Promise<BaseResponse> { return { success: true, message: '', data: null }; }
      public override async ListVectorIDs(_p: ListVectorIDsParams): Promise<ListVectorIDsResult> { return { ids: Array.from(betaStore.keys()) }; }
    }
    @RegisterClass(BaseEmbeddings, 'LocalTestR8EmbedDriver')
    class LocalTestR8EmbedDriver extends BaseEmbeddings {
      public override async EmbedText(): Promise<{ object: 'object'; model: string; vector: number[]; ModelUsage: { promptTokens: number; completionTokens: number } }> {
        return { object: 'object', model: 'test', vector: [0.5, 0.5], ModelUsage: { promptTokens: 1, completionTokens: 0 } };
      }
      public override async EmbedTexts(params: { texts: string[] }): Promise<{ object: 'list'; model: string; vectors: number[][]; ModelUsage: { promptTokens: number; completionTokens: number } }> {
        return { object: 'list', model: 'test', vectors: params.texts.map(() => [0.5, 0.5]), ModelUsage: { promptTokens: 1, completionTokens: 0 } };
      }
      public override async GetEmbeddingModels(): Promise<Array<{ id: string; name: string }>> { return []; }
    }
    void TestR8AlphaVectorDB;
    void TestR8BetaVectorDB;
    void LocalTestR8EmbedDriver;

    const r7h2VdbEnt = makeEntityInfo('88000000-0000-4000-8000-000000000210', 'MJ: Vector Databases', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name'),
      makeField('ClassKey'),
    ]);
    const r7h2ModelsEnt = makeEntityInfo('88000000-0000-4000-8000-000000000211', 'MJ: AI Models', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name'),
      makeField('APIName'),
      makeField('AIModelType'),
      makeField('IsActive'),
    ]);
    const r7h2VendorsEnt = makeEntityInfo('88000000-0000-4000-8000-000000000212', 'MJ: AI Model Vendors', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('ModelID'),
      makeField('DriverClass'),
      makeField('Status'),
      makeField('Priority'),
    ]);
    const r7h2SettingsEnt = makeEntityInfo('88000000-0000-4000-8000-000000000213', 'MJ: User Settings', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('UserID'),
      makeField('Setting'),
      makeField('Value'),
    ]);
    const r7h2Settings = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>();
    let r7h2Seq = 0;
    let alphaAvailable = true;
    const r7h2Prov = {
      Entities: [r7h2VdbEnt, r7h2ModelsEnt, r7h2VendorsEnt, r7h2SettingsEnt],
      EntityByName: (n: string) => [r7h2VdbEnt, r7h2ModelsEnt, r7h2VendorsEnt, r7h2SettingsEnt].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Vector Databases') {
          const rows = alphaAvailable
            ? [
                { ID: '11111111-0000-4000-8000-000000000001', Name: 'Alpha', ClassKey: 'TestR8AlphaVectorDB' },
                { ID: '22222222-0000-4000-8000-000000000002', Name: 'Beta', ClassKey: 'TestR8BetaVectorDB' },
              ]
            : [{ ID: '22222222-0000-4000-8000-000000000002', Name: 'Beta', ClassKey: 'TestR8BetaVectorDB' }];
          return { Success: true, Results: rows };
        }
        if (params.EntityName === 'MJ: AI Models') {
          return { Success: true, Results: [{ ID: 'm-emb', Name: 'TestEmb', DriverClass: 'LocalTestR8EmbedDriver', APIName: 'test-emb', AIModelType: 'Embeddings', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: AI Model Vendors') {
          return { Success: true, Results: [{ ID: 'mv-1', ModelID: 'm-emb', DriverClass: 'LocalTestR8EmbedDriver', Status: 'Active', Priority: 1 }] };
        }
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: '88000000-0000-4000-8000-000000000203', ChannelTypeID: '40000000-0000-4000-8000-000000000108', OwnerUserID: alice.ID, AccountScope: 'Personal', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '40000000-0000-4000-8000-000000000108', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: User Settings') {
          return { Success: true, Results: Array.from(r7h2Settings.values()) };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const obj = {
          ID: '',
          UserID: alice.ID,
          Setting: '',
          Value: '',
          LatestResult: { CompleteMessage: '' },
          Load: async (id: string) => {
            const row = r7h2Settings.get(id);
            if (!row) return false;
            Object.assign(obj, row);
            return true;
          },
          Save: async () => {
            if (!obj.ID) obj.ID = `s8-${++r7h2Seq}`;
            r7h2Settings.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
            return true;
          },
          Delete: async () => { r7h2Settings.delete(obj.ID); return true; },
        };
        return obj;
      }),
    } as unknown as IMetadataProvider;

    process.env['VECTOR_DB_API_KEY__TESTR8ALPHAVECTORDB'] = 'r8-alpha-key';
    process.env['VECTOR_DB_API_KEY__TESTR8BETAVECTORDB'] = 'r8-beta-key';
    const r7h2MsgId = '88000000-0000-4000-8000-000000000201';
    const r7h2IdxWorker = new InboxSemanticVectorService();
    await r7h2IdxWorker.EnsureAutoConfigured(r7h2Prov, alice);
    const alphaIndexed = await r7h2IdxWorker.IndexMessage(
      r7h2Prov,
      alice,
      {
        ID: r7h2MsgId,
        ThreadID: '88000000-0000-4000-8000-000000000202',
        AccountID: '88000000-0000-4000-8000-000000000203',
        OwnerUserID: alice.ID,
        Subject: 'Alpha indexed',
        BodyPlainText: 'Body in Alpha store',
      },
      { CachePolicy: 'EncryptedBodyCache' },
    );
    expect(alphaIndexed.Indexed).toBe(true);
    expect(alphaStore.has(alphaIndexed.VectorID!.toLowerCase())).toBe(true);

    // Independent cleanup worker with ONLY Beta available (NO MetadataJSON, NO VectorDatabaseByVectorId!)
    alphaAvailable = false;
    const r7h2BetaWorker = new InboxSemanticVectorService();
    await r7h2BetaWorker.EnsureVectorDbConfigured(r7h2Prov, alice);
    const betaDelRes = await r7h2BetaWorker.DeleteMessageVector(r7h2MsgId, alice.ID, [alphaIndexed.VectorID!], {
      Provider: r7h2Prov,
      User: alice,
    });
    expect(betaDelRes.Success).toBe(false);
    expect(betaDelRes.Deleted).toBe(false);
    expect(alphaStore.has(alphaIndexed.VectorID!.toLowerCase())).toBe(true);
    expect(r7h2Settings.size).toBeGreaterThanOrEqual(1);

    // Alpha comes back online -> drain succeeds against Alpha!
    alphaAvailable = true;
    const recoveredAlpha = await r7h2BetaWorker.DrainPendingVectorDeletes(r7h2Prov, alice);
    expect(recoveredAlpha.DrainedCount).toBeGreaterThanOrEqual(1);
    expect(alphaStore.has(alphaIndexed.VectorID!.toLowerCase())).toBe(false);
    delete process.env['VECTOR_DB_API_KEY__TESTR8ALPHAVECTORDB'];
    delete process.env['VECTOR_DB_API_KEY__TESTR8BETAVECTORDB'];

    // -------------------------------------------------------------------------
    // 4) R2-H7: Legacy bundled ContentItemIDs promoted durably BEFORE supersession removes legacy row!
    // -------------------------------------------------------------------------
    const r2h7MsgId = '88000000-0000-4000-8000-000000000301';
    const r2h7Vid = `inbox-msg:${r2h7MsgId}:v:112233445566`;
    const r2h7Settings = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>([
      [
        'legacy-1',
        {
          ID: 'legacy-1',
          UserID: alice.ID,
          Setting: 'Inbox/PendingVectorDeletes',
          Value: JSON.stringify([
            {
              VectorID: r2h7Vid,
              MessageID: r2h7MsgId,
              AccountID: '88000000-0000-4000-8000-000000000302',
              OwnerUserID: alice.ID,
              Generation: 10,
              ContentItemIDs: ['ci-legacy-bundled-1'],
              QueuedAt: new Date().toISOString(),
            },
          ]),
        },
      ],
    ]);
    let r2h7Seq = 0;
    const r2h7CiEnt = makeEntityInfo('88000000-0000-4000-8000-000000000310', 'MJ: Content Items', [
      makeField('ID', { IsPrimaryKey: true }),
    ]);
    const r2h7ErdEnt = makeEntityInfo('88000000-0000-4000-8000-000000000311', 'MJ: Entity Record Documents', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('EntityID'),
      makeField('RecordID'),
      makeField('DocumentID'),
    ]);
    const r2h7Prov = {
      Entities: [r7h2SettingsEnt, r3c1MsgEnt, r3c1ThrEnt, r2h7CiEnt, r2h7ErdEnt],
      EntityByName: (n: string) => [r7h2SettingsEnt, r3c1MsgEnt, r3c1ThrEnt, r2h7CiEnt, r2h7ErdEnt].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: User Settings') {
          return { Success: true, Results: Array.from(r2h7Settings.values()) };
        }
        if (params.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: r2h7MsgId,
                ThreadID: '88000000-0000-4000-8000-000000000303',
                AccountID: '88000000-0000-4000-8000-000000000302',
                OwnerUserID: alice.ID,
                MetadataJSON: JSON.stringify({
                  indexedVectorIds: [r2h7Vid],
                  indexGenerationByVectorId: { [r2h7Vid]: 99 },
                }),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Threads') {
          return { Success: true, Results: [{ ID: '88000000-0000-4000-8000-000000000303', DeletionState: 'Active' }] };
        }
        if (params.EntityName === 'MJ: Content Items' || params.EntityName === 'MJ: Entity Record Documents') {
          return { Success: false, Results: [], ErrorMessage: 'Simulated ownership outage' };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => {
        const obj = {
          ID: '',
          UserID: alice.ID,
          Setting: '',
          Value: '',
          LatestResult: { CompleteMessage: '' },
          Load: async (id: string) => {
            const row = r2h7Settings.get(id);
            if (!row) return false;
            Object.assign(obj, row);
            return true;
          },
          Save: async () => {
            if (!obj.ID) obj.ID = `s2h7-${++r2h7Seq}`;
            r2h7Settings.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
            return true;
          },
          Delete: async () => { r2h7Settings.delete(obj.ID); return true; },
        };
        return obj;
      }),
    } as unknown as IMetadataProvider;

    const r2h7W1 = new InboxSemanticVectorService();
    r2h7W1.Configure({ VectorDB: r3c1VecDb, Embedder: async () => [1, 0, 0] });
    const legDrain = await r2h7W1.DrainPendingVectorDeletes(r2h7Prov, alice);
    expect(legDrain.SupersededCount).toBe(1);
    expect(legDrain.RemainingCount).toBe(1);
    // Independent durable Inbox/PCID/* row MUST survive on disk after legacy row is pruned!
    expect(Array.from(r2h7Settings.values()).some((r) => r.Setting.startsWith('Inbox/PCID/'))).toBe(true);
    const r2h7Fresh = new InboxSemanticVectorService();
    r2h7Fresh.Configure({ VectorDB: r3c1VecDb, Embedder: async () => [1, 0, 0] });
    const freshCheck = await r2h7Fresh.DrainPendingVectorDeletes(r2h7Prov, alice);
    expect(freshCheck.RemainingCount).toBe(1);

    // -------------------------------------------------------------------------
    // 5) R8-H3: Failed explicit personal-message revocation on Active thread MUST drain on recovery!
    // -------------------------------------------------------------------------
    const r8h3MsgId = '88000000-0000-4000-8000-000000000801';
    const r8h3ThrId = '88000000-0000-4000-8000-000000000802';
    const r8h3AcctId = '88000000-0000-4000-8000-000000000803';
    const r8h3Store = new Map<string, VectorRecord>();
    let failR8h3Vec = false;
    const r8h3VecDb = {
      CreateRecords: vi.fn(async (recs: VectorRecord[]) => {
        for (const r of recs) r8h3Store.set(r.id.toLowerCase(), r);
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      DeleteRecords: vi.fn(async (recs: VectorRecord[]) => {
        if (failR8h3Vec) return { success: false, message: 'outage', data: null } as BaseResponse;
        for (const r of recs) r8h3Store.delete(r.id.toLowerCase());
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      QueryIndex: vi.fn(async () => ({ success: true, message: '', data: { matches: [] } }) as BaseResponse),
    } as unknown as VectorDBBase;
    const r8h3Settings = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>();
    let r8h3Seq = 0;
    let r8h3MetaJson: string | null = null;
    const r8h3Prov = {
      Entities: [r7h2SettingsEnt, r3c1MsgEnt, r3c1ThrEnt, r3c1AcctEnt],
      EntityByName: (n: string) => [r7h2SettingsEnt, r3c1MsgEnt, r3c1ThrEnt, r3c1AcctEnt].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: User Settings') return { Success: true, Results: Array.from(r8h3Settings.values()) };
        if (params.EntityName === 'MJ: Inbox Messages') {
          return { Success: true, Results: [{ ID: r8h3MsgId, ThreadID: r8h3ThrId, AccountID: r8h3AcctId, OwnerUserID: alice.ID, MetadataJSON: r8h3MetaJson }] };
        }
        if (params.EntityName === 'MJ: Inbox Threads') {
          return { Success: true, Results: [{ ID: r8h3ThrId, AccountID: r8h3AcctId, OwnerUserID: alice.ID, DeletionState: 'Active' }] };
        }
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: r8h3AcctId, ChannelTypeID: '40000000-0000-4000-8000-000000000110', AccountScope: 'Personal', OwnerUserID: alice.ID }] };
        }
        if (params.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '40000000-0000-4000-8000-000000000110', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async (name: string) => {
        if (name === 'MJ: User Settings') {
          const obj = {
            ID: '',
            UserID: alice.ID,
            Setting: '',
            Value: '',
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string) => {
              const row = r8h3Settings.get(id);
              if (!row) return false;
              Object.assign(obj, row);
              return true;
            },
            Save: async () => {
              if (!obj.ID) obj.ID = `s8h3-${++r8h3Seq}`;
              r8h3Settings.set(obj.ID, { ID: obj.ID, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
              return true;
            },
            Delete: async () => { r8h3Settings.delete(obj.ID); return true; },
          };
          return obj;
        }
        if (name === 'MJ: Inbox Messages') {
          const msgObj = {
            ID: r8h3MsgId,
            MetadataJSON: r8h3MetaJson,
            LatestResult: { CompleteMessage: '' },
            Load: async () => { msgObj.MetadataJSON = r8h3MetaJson; return true; },
            Save: async () => { r8h3MetaJson = msgObj.MetadataJSON; return true; },
          };
          return msgObj;
        }
        throw new Error(`Unexpected ${name}`);
      }),
    } as unknown as IMetadataProvider;

    sem.Reset();
    sem.Configure({ VectorDB: r8h3VecDb, Embedder: async () => [1, 0, 0] });
    const r8h3Idx = await sem.IndexMessage(
      r8h3Prov,
      alice,
      {
        ID: r8h3MsgId,
        ThreadID: r8h3ThrId,
        AccountID: r8h3AcctId,
        OwnerUserID: alice.ID,
        Subject: 'Personal secret',
        BodyPlainText: 'Private body to revoke explicitly',
      },
      { CachePolicy: 'EncryptedBodyCache' },
    );
    r8h3MetaJson = JSON.stringify({
      indexedVectorIds: [r8h3Idx.VectorID!],
      indexGenerationByVectorId: { [r8h3Idx.VectorID!.toLowerCase()]: r8h3Idx.Generation },
    });
    failR8h3Vec = true;
    const revSvc = new InboxService({ HmacSecret: TEST_SECRET });
    const failedRev = await revSvc.HandleSpaceGrantRevoked(r8h3Prov, alice, { MessageID: r8h3MsgId, Reason: 'Explicit personal revocation' });
    expect(failedRev.Success).toBe(false);
    expect(r8h3Store.has(r8h3Idx.VectorID!.toLowerCase())).toBe(true);

    // Restore store, reset worker, drain — explicit revocation MUST delete the versioned vector on the Active thread!
    failR8h3Vec = false;
    sem.Reset();
    sem.Configure({ VectorDB: r8h3VecDb, Embedder: async () => [1, 0, 0] });
    const drainedRev = await sem.DrainPendingVectorDeletes(r8h3Prov, alice);
    expect(drainedRev.RemainingCount).toBe(0);
    expect(r8h3Store.has(r8h3Idx.VectorID!.toLowerCase())).toBe(false);
    sem.Reset();

    // -------------------------------------------------------------------------
    // 6) R8-H1: Failed inventory persistence during restoration MUST compensate newly created versioned vector!
    // -------------------------------------------------------------------------
    const r8h1Store = new Map<string, VectorRecord>();
    const r8h1VecDb = {
      CreateRecords: vi.fn(async (recs: VectorRecord[]) => {
        for (const r of recs) r8h1Store.set(r.id.toLowerCase(), r);
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      DeleteRecords: vi.fn(async (recs: VectorRecord[]) => {
        for (const r of recs) r8h1Store.delete(r.id.toLowerCase());
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      QueryIndex: vi.fn(async () => ({ success: true, message: '', data: { matches: [] } }) as BaseResponse),
    } as unknown as VectorDBBase;
    sem.Reset();
    sem.Configure({ VectorDB: r8h1VecDb, Embedder: async () => [1, 0, 0] });
    const r8h1Prov = {
      Entities: [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt],
      EntityByName: (n: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [{ ID: r3c1Acct, AccountScope: 'Personal' }] };
        if (params.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: '88000000-0000-4000-8000-000000000811',
                ThreadID: r3c1ThrId,
                AccountID: r3c1Acct,
                OwnerUserID: alice.ID,
                Subject: 'Orphan test',
                BodyPlainText: 'Body whose inventory save fails',
                IsDraft: false,
                MetadataJSON: JSON.stringify({ indexedVectorIds: ['inbox-msg:88000000-0000-4000-8000-000000000811:v:000000000001'] }),
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async () => ({
        ID: '88000000-0000-4000-8000-000000000811',
        MetadataJSON: null as string | null,
        LatestResult: { CompleteMessage: 'Simulated metadata save failure' },
        Load: async () => true,
        Save: async () => false,
      })),
    } as unknown as IMetadataProvider;
    r8h1Store.set('inbox-msg:88000000-0000-4000-8000-000000000811:v:000000000001', { id: 'inbox-msg:88000000-0000-4000-8000-000000000811:v:000000000001', values: [1, 0, 0] });
    const r8h1Restore = Object.create(MJInboxThreadEntityServer.prototype) as MJInboxThreadEntityServer;
    Object.defineProperties(r8h1Restore, {
      ID: { value: r3c1ThrId, writable: true, configurable: true },
      AccountID: { value: r3c1Acct, writable: true, configurable: true },
      OwnerUserID: { value: alice.ID, writable: true, configurable: true },
      IsSaved: { value: true, writable: true, configurable: true },
      ContextCurrentUser: { value: alice, writable: true, configurable: true },
      ProviderToUse: { value: r8h1Prov, writable: true, configurable: true },
      DeletionState: { value: 'Active', writable: true, configurable: true },
      GetFieldByName: {
        value: (fn: string) => (fn === 'DeletionState' ? { OldValue: 'Hidden Pending Confirm', Value: 'Active', Dirty: true } : null),
        configurable: true,
      },
    });
    const baseSaveSpy2 = vi.spyOn(baseSaveProto, 'Save').mockResolvedValue(true);
    try {
      await r8h1Restore.Save();
      // Newly created versioned vector MUST be compensated (deleted), while prior vector MUST NOT be deleted before inventory commits!
      expect(r8h1Store.size).toBe(1);
      expect(r8h1Store.has('inbox-msg:88000000-0000-4000-8000-000000000811:v:000000000001')).toBe(true);
    } finally {
      baseSaveSpy2.mockRestore();
      sem.Reset();
    }

    // -------------------------------------------------------------------------
    // 7) R7-H3: Revoked current confirmation Maya A MUST NOT promote historical Maya B into external wording!
    // -------------------------------------------------------------------------
    const entContacts8 = makeEntityInfo('88000000-0000-4000-8000-000000000701', 'CRM: Contacts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name', { IsNameField: true, DefaultInView: true }),
      makeField('Email', { ExtendedType: 'Email', DefaultInView: true }),
      makeField('Status', { DefaultInView: true }),
    ]);
    const mayaAId = '88000000-0000-4000-8000-00000000070a';
    const mayaBId = '88000000-0000-4000-8000-00000000070b';
    const r7h3Prov = {
      Entities: [entContacts8],
      EntityByID: (id: string) => (id === entContacts8.ID ? entContacts8 : undefined),
      EntityByName: (n: string) => (n === 'CRM: Contacts' ? entContacts8 : undefined),
      RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
        // Maya A lost access; only historical Maya B remains readable!
        if (params.ExtraFilter?.includes(mayaBId)) {
          return { Success: true, Results: [{ ID: mayaBId, Name: 'Maya b', Email: 'maya@acme.example', Status: 'Active' }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const r7h3Ctx = await BuildDeterministicFrontDoorContext(
      r7h3Prov,
      alice,
      { ID: '88000000-0000-4000-8000-000000000702', IsExternalAudience: true } as unknown as MJInboxThreadEntity,
      [
        { ID: '88000000-0000-4000-8000-000000000703', Direction: 'Inbound', IsDraft: false, SenderAddress: 'maya@acme.example', SenderName: 'Maya', MetadataJSON: null } as unknown as MJInboxMessageEntity,
        { ID: '88000000-0000-4000-8000-000000000704', Direction: 'Inbound', IsDraft: false, SenderAddress: 'maya@acme.example', SenderName: 'Maya', MetadataJSON: null } as unknown as MJInboxMessageEntity,
      ],
      [
        { MessageID: '88000000-0000-4000-8000-000000000703', TargetEntityID: entContacts8.ID, TargetEntity: 'CRM: Contacts', TargetRecordID: mayaBId, TargetDisplayName: 'Maya b', State: 'Confirmed', PreflightWarningsJSON: SENDER_CONFIRMATION_MARKER_JSON } as unknown as MJInboxEntityLinkEntity,
        { MessageID: '88000000-0000-4000-8000-000000000704', TargetEntityID: entContacts8.ID, TargetEntity: 'CRM: Contacts', TargetRecordID: mayaAId, TargetDisplayName: 'Maya a', State: 'Confirmed', PreflightWarningsJSON: SENDER_CONFIRMATION_MARKER_JSON } as unknown as MJInboxEntityLinkEntity,
      ],
    );
    expect(r7h3Ctx.SenderFactStrip).toBeNull();
    expect(r7h3Ctx.SenderDisambiguation).toBeNull();
    expect(r7h3Ctx.UnverifiedCurrentSender).toBe(true);
    const r7h3Ground = BuildDraftGroundingFromFrontDoorContext(r7h3Ctx, true, ['maya@acme.example'], true);
    expect(r7h3Ground.PermittedExternalWording).toEqual([]);
    expect(r7h3Ground.VerifiedFacts).toEqual([]);
    expect(r7h3Ground.InternalOnlyDoNotDisclose.some((s) => s.includes('Maya b'))).toBe(true);

    // -------------------------------------------------------------------------
    // 8) R8-H2 & R7-H1: Indeterminate target verification preserves valid Personal Graph edges,
    //    AND failed automatic revocation retries cleanly via WaitForPendingInboxRevocationTasks once lookup recovers!
    // -------------------------------------------------------------------------
    const r8h2FailProv = {
      Entities: [entContacts8],
      EntityByID: (id: string) => (id === entContacts8.ID ? entContacts8 : undefined),
      RunView: vi.fn(async () => ({ Success: false, Results: [], ErrorMessage: 'Transient DB timeout' })),
    } as unknown as IMetadataProvider;
    const indetCheck = await new DeterministicT0Resolver().VerifyLiveRecordAccess(
      r8h2FailProv,
      CreatePrincipalContext(alice),
      entContacts8.ID,
      mayaBId,
    );
    expect(indetCheck.Allowed).toBe(false);
    expect(indetCheck.Indeterminate).toBe(true);

    const entGraphs8 = makeEntityInfo('88000000-0000-4000-8000-000000000901', 'MJ: Graphs', [makeField('ID', { IsPrimaryKey: true }), makeField('ScopeEntityID'), makeField('ScopeRecordID')]);
    const entEdges8 = makeEntityInfo('88000000-0000-4000-8000-000000000902', 'MJ: Graph Edges', [makeField('ID', { IsPrimaryKey: true }), makeField('GraphID'), makeField('TargetEntityID'), makeField('TargetRecordID'), makeField('Attributes')]);
    const entUsers8 = makeEntityInfo('88000000-0000-4000-8000-000000000903', 'MJ: Users', [makeField('ID', { IsPrimaryKey: true }), makeField('Name'), makeField('Email')]);
    const entUserRoles8 = makeEntityInfo('88000000-0000-4000-8000-000000000904', 'MJ: User Roles', [makeField('ID', { IsPrimaryKey: true }), makeField('UserID'), makeField('RoleID'), makeField('Role')]);
    const entAccts8 = makeEntityInfo('88000000-0000-4000-8000-000000000905', 'MJ: Inbox Accounts', [makeField('ID', { IsPrimaryKey: true }), makeField('AccountScope'), makeField('OwnerUserID'), makeField('SyncPolicyJSON'), makeField('IsActive')]);

    const r8GraphId = '88000000-0000-4000-8000-000000000910';
    const r8SharedAcctId = '88000000-0000-4000-8000-000000000911';
    const r8RoleId = '88000000-0000-4000-8000-000000000912';
    let failAcctLookup = false;
    let failTargetLookup = true;
    let acctLookupCount = 0;
    let edgeDeletedCount = 0;
    const edgeObj = {
      ID: '88000000-0000-4000-8000-000000000913',
      GraphID: r8GraphId,
      TargetEntityID: entContacts8.ID,
      TargetRecordID: mayaBId,
      Attributes: JSON.stringify({ sources: [{ AccountID: r8SharedAcctId }] }),
      LatestResult: { CompleteMessage: '' },
      Save: vi.fn(async () => true),
      Delete: vi.fn(async () => { edgeDeletedCount++; return true; }),
    };
    const r8RevProv = {
      Entities: [entContacts8, entGraphs8, entEdges8, entUsers8, entUserRoles8, entAccts8],
      EntityByID: (id: string) => [entContacts8, entGraphs8, entEdges8, entUsers8, entUserRoles8, entAccts8].find((e) => e.ID === id),
      EntityByName: (n: string) => [entContacts8, entGraphs8, entEdges8, entUsers8, entUserRoles8, entAccts8].find((e) => e.Name === n),
      CurrentUser: alice,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Users') return { Success: true, Results: [{ ID: alice.ID, Name: alice.Name, Email: alice.Email, Type: 'User', IsActive: true }] };
        if (params.EntityName === 'MJ: User Roles') return { Success: true, Results: [] };
        if (params.EntityName === 'MJ: Graphs') return { Success: true, Results: [{ ID: r8GraphId, ScopeEntityID: entUsers8.ID, ScopeRecordID: alice.ID }] };
        if (params.EntityName === 'MJ: Graph Edges') return { Success: true, Results: edgeDeletedCount === 0 ? [edgeObj] : [] };
        if (params.EntityName === 'MJ: Inbox Accounts') {
          acctLookupCount++;
          if (failAcctLookup) return { Success: false, Results: [], ErrorMessage: 'Transient account lookup error' };
          return {
            Success: true,
            Results: [{ ID: r8SharedAcctId, AccountScope: 'Org Shared', OwnerUserID: USER_BOB_ID, IsActive: true, SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: [r8RoleId] }) }],
          };
        }
        if (params.EntityName === 'CRM: Contacts') {
          if (failTargetLookup) return { Success: false, Results: [], ErrorMessage: 'Transient contact lookup error' };
          return { Success: true, Results: [{ ID: mayaBId, Name: 'Maya b', Email: 'maya@acme.example', Status: 'Active' }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    // R8-H2: Indeterminate target-record lookup when account IS still accessible preserves edge and returns Success=false!
    const r8h2KeepProv = {
      ...r8RevProv,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return {
            Success: true,
            Results: [{ ID: r8SharedAcctId, AccountScope: 'Org Shared', OwnerUserID: alice.ID, IsActive: true, SyncPolicyJSON: '{}' }],
          };
        }
        return (r8RevProv.RunView as unknown as (p: { EntityName: string }) => Promise<unknown>)(params);
      }),
    } as unknown as IMetadataProvider;
    const indetRevRes = await revSvc.HandleSpaceGrantRevoked(r8h2KeepProv, alice, {
      RevokedRoleID: r8RoleId,
      ReconcileLiveAccess: true,
      Reason: 'Role removal during transient target lookup failure',
      AllowGlobalVectorDelete: false,
    });
    expect(indetRevRes.Success).toBe(false);
    expect(indetRevRes.RetractedPersonalGraphEdges).toBe(0);
    expect(edgeDeletedCount).toBe(0);

    // R7-H1: Automatic MJ: User Roles delete event during transient account lookup failure is preserved & retried!
    failAcctLookup = true;
    failTargetLookup = false;
    acctLookupCount = 0;
    const fakeRoleEntity = {
      EntityInfo: entUserRoles8,
      ProviderToUse: r8RevProv,
      ContextCurrentUser: alice,
      GetFieldByName: (fn: string) =>
        fn === 'UserID' ? { Value: alice.ID, OldValue: alice.ID } : fn === 'RoleID' ? { Value: r8RoleId, OldValue: r8RoleId } : null,
    };
    MJGlobal.Instance.RaiseEvent({
      component: fakeRoleEntity,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: {
        type: 'delete',
        baseEntity: fakeRoleEntity,
        payload: { OldValues: { UserID: alice.ID, RoleID: r8RoleId } },
      },
    });
    await WaitForPendingInboxRevocationTasks();
    expect(acctLookupCount).toBe(1);
    expect(edgeDeletedCount).toBe(0);

    // Restore account lookup — awaiting pending tasks retries the failed automatic revocation with ZERO new events!
    failAcctLookup = false;
    await WaitForPendingInboxRevocationTasks();
    expect(acctLookupCount).toBe(2);
    expect(edgeDeletedCount).toBe(1);

    // -------------------------------------------------------------------------
    // 9) R2-H2: Transactional without ExecuteSQL fails closed; non-tx failed verify compensates saved confirmation!
    // -------------------------------------------------------------------------
    const r2h2ThrId = '88000000-0000-4000-8000-000000000401';
    const r2h2MsgId = '88000000-0000-4000-8000-000000000402';
    const r2h2AcctId = '88000000-0000-4000-8000-000000000403';
    const entLinks8 = makeEntityInfo('88000000-0000-4000-8000-000000000410', 'MJ: Inbox Entity Links', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('ThreadID'),
      makeField('MessageID'),
      makeField('ResolvedForUserID'),
      makeField('TargetEntityID'),
      makeField('TargetRecordID'),
      makeField('State'),
      makeField('PreflightWarningsJSON'),
    ]);
    const savedLinks: Array<{ ID: string; State: string; TargetRecordID: string; MessageID: string; TargetEntityID: string; PreflightWarningsJSON: string | null }> = [];
    let failLinkVerify = false;
    let linkQueryCount = 0;
    const makeR2h2Prov = (txNoExecSql: boolean): IMetadataProvider => {
      const base: Record<string, unknown> = {
        Entities: [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8],
        EntityByID: (id: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8].find((e) => e.ID === id),
        EntityByName: (n: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8].find((e) => e.Name === n),
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Inbox Threads') {
            return { Success: true, Results: [{ ID: r2h2ThrId, AccountID: r2h2AcctId, OwnerUserID: alice.ID, IsExternalAudience: false }] };
          }
          if (params.EntityName === 'MJ: Inbox Accounts') {
            return { Success: true, Results: [{ ID: r2h2AcctId, ChannelTypeID: '30000000-0000-4000-8000-000000000001', AccountScope: 'Personal', OwnerUserID: alice.ID, IsActive: true }] };
          }
          if (params.EntityName === 'MJ: Inbox Channel Types') {
            return { Success: true, Results: [{ ID: '30000000-0000-4000-8000-000000000001', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: Inbox Messages') {
            return {
              Success: true,
              TotalRowCount: 1,
              Results: [
                {
                  ID: r2h2MsgId,
                  ThreadID: r2h2ThrId,
                  AccountID: r2h2AcctId,
                  OwnerUserID: alice.ID,
                  Direction: 'Inbound',
                  IsDraft: false,
                  SenderAddress: 'maya@acme.example',
                  SenderName: 'Maya',
                  MetadataJSON: JSON.stringify({
                    senderCandidates: [{ EntityID: entContacts8.ID, RecordID: mayaBId, MatchedBy: 'ExactEmail' }],
                  }),
                },
              ],
            };
          }
          if (params.EntityName === 'CRM: Contacts') {
            return { Success: true, Results: [{ ID: mayaBId, Name: 'Maya b', Email: 'maya@acme.example', Status: 'Active' }] };
          }
          if (params.EntityName === 'MJ: Inbox Entity Links') {
            linkQueryCount++;
            if (failLinkVerify && linkQueryCount >= 2) {
              return { Success: false, Results: [], ErrorMessage: 'Verify query outage' };
            }
            return { Success: true, Results: savedLinks.map((l) => ({ ...l })) };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (name: string) => {
          if (name === 'MJ: Inbox Entity Links') {
            const linkEnt = {
              ID: `lnk-${savedLinks.length + 1}`,
              ThreadID: '',
              MessageID: '',
              ResolvedForUserID: '',
              TargetEntityID: '',
              TargetRecordID: '',
              TargetDisplayName: '',
              LinkKind: 'Private Link',
              Confidence: 1,
              State: 'Active',
              PreflightWarningsJSON: null as string | null,
              LatestResult: { CompleteMessage: '' },
              Save: async () => {
                const idx = savedLinks.findIndex((l) => l.ID === linkEnt.ID);
                const snap = {
                  ID: linkEnt.ID,
                  State: linkEnt.State,
                  TargetRecordID: linkEnt.TargetRecordID,
                  MessageID: linkEnt.MessageID,
                  TargetEntityID: linkEnt.TargetEntityID,
                  PreflightWarningsJSON: linkEnt.PreflightWarningsJSON,
                };
                if (idx >= 0) savedLinks[idx] = snap;
                else savedLinks.push(snap);
                return true;
              },
              Delete: async () => {
                const idx = savedLinks.findIndex((l) => l.ID === linkEnt.ID);
                if (idx >= 0) savedLinks.splice(idx, 1);
                return true;
              },
            };
            return linkEnt;
          }
          throw new Error(`Unexpected ${name}`);
        }),
      };
      if (txNoExecSql) {
        base['SupportsEntityTransactions'] = true;
        base['BeginEntityTransaction'] = async () => ({ Commit: async () => {}, Rollback: async () => {} });
        base['CommitEntityTransaction'] = async () => {};
        base['RollbackEntityTransaction'] = async () => {};
      }
      return base as unknown as IMetadataProvider;
    };

    const txNoSqlRes = await revSvc.ConfirmSenderDisambiguation(makeR2h2Prov(true), alice, {
      ThreadID: r2h2ThrId,
      MessageID: r2h2MsgId,
      EntityID: entContacts8.ID,
      RecordID: mayaBId,
    });
    expect(txNoSqlRes.Success).toBe(false);
    expect(txNoSqlRes.ErrorMessage).toContain('ExecuteSQL');
    expect(savedLinks.filter((l) => l.State === 'Confirmed')).toHaveLength(0);

    failLinkVerify = true;
    linkQueryCount = 0;
    const nonTxFailVerify = await revSvc.ConfirmSenderDisambiguation(makeR2h2Prov(false), alice, {
      ThreadID: r2h2ThrId,
      MessageID: r2h2MsgId,
      EntityID: entContacts8.ID,
      RecordID: mayaBId,
    });
    expect(nonTxFailVerify.Success).toBe(false);
    // Compensation MUST remove/revert the saved confirmation when verifyRes fails!
    expect(savedLinks.filter((l) => l.State === 'Confirmed')).toHaveLength(0);

    // -------------------------------------------------------------------------
    // 10) R3-H1: Overlapping retriage A->B clears stale summary; failed thread save rolls back provenance!
    // -------------------------------------------------------------------------
    const r3h1ThrId = '88000000-0000-4000-8000-000000000501';
    const r3h1MsgId = '88000000-0000-4000-8000-000000000502';
    let persistedThrSummary: string | null = null;
    let persistedMsgMeta: string | null = null;
    let failThrSave = false;
    const makeThreadRowObj = () => {
      const obj = {
        ID: r3h1ThrId,
        AccountID: r2h2AcctId,
        OwnerUserID: alice.ID,
        Subject: 'Triage race',
        Snippet: 'Hello',
        TriageSummary: persistedThrSummary,
        TriagePriority: 'Normal',
        NeedsReply: false,
        IsExternalAudience: false,
        LatestResult: { CompleteMessage: 'Simulated thread save failure' },
        Save: async () => {
          if (failThrSave) return false;
          persistedThrSummary = obj.TriageSummary;
          return true;
        },
      };
      return obj;
    };
    const makeMsgRowObj = () => {
      const obj = {
        ID: r3h1MsgId,
        ThreadID: r3h1ThrId,
        AccountID: r2h2AcctId,
        OwnerUserID: alice.ID,
        Direction: 'Inbound',
        IsDraft: false,
        OutboxState: 'None',
        SenderName: 'Maya',
        SenderAddress: 'maya@acme.example',
        BodyPlainText: 'Need review',
        MetadataJSON: persistedMsgMeta,
        LatestResult: { CompleteMessage: '' },
        Save: async () => {
          persistedMsgMeta = obj.MetadataJSON;
          return true;
        },
      };
      return obj;
    };
    const r3h1Prov = {
      Entities: [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8],
      EntityByID: (id: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8].find((e) => e.ID === id),
      EntityByName: (n: string) => [r3c1ThrEnt, r3c1MsgEnt, r3c1AcctEnt, entLinks8, entContacts8].find((e) => e.Name === n),
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [makeThreadRowObj()] };
        if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [makeMsgRowObj()] };
        if (params.EntityName === 'MJ: Inbox Channel Types') return { Success: true, Results: [{ ID: CHANNEL_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [{ ID: r2h2AcctId, ChannelTypeID: CHANNEL_OUTLOOK_ID, AccountScope: 'Personal', OwnerUserID: alice.ID, IsActive: true }] };
        if (params.EntityName === 'MJ: Inbox Entity Links') return { Success: true, Results: [] };
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    let releaseTriageB!: () => void;
    let triageBStarted!: () => void;
    const gateB = new Promise<void>((resolve) => { releaseTriageB = resolve; });
    const startedB = new Promise<void>((resolve) => { triageBStarted = resolve; });
    let triageCallIdx = 0;
    const fakeAiSvc = {
      TriageMessage: vi.fn(async () => {
        triageCallIdx++;
        if (triageCallIdx === 1) {
          await startedB;
          return { Summary: 'Maya live summary', Priority: 'High', NeedsReply: true, Reasoning: 'A' };
        }
        if (triageCallIdx === 2) {
          triageBStarted();
          await gateB;
          return { Summary: undefined, Priority: 'Normal', NeedsReply: false, Reasoning: 'B' };
        }
        return { Summary: undefined, Priority: 'Normal', NeedsReply: false, Reasoning: 'C' };
      }),
    } as unknown as InboxAIService;

    const r3h1Svc = new InboxService({ HmacSecret: TEST_SECRET, AIService: fakeAiSvc });
    // Start A and B concurrently against the SAME initial empty thread snapshot!
    const pA = r3h1Svc.TriageThread(r3h1Prov, alice, r3h1ThrId);
    const pB = r3h1Svc.TriageThread(r3h1Prov, alice, r3h1ThrId);
    const resA = await pA;
    expect(resA.Success).toBe(true);
    expect(persistedThrSummary).toBe('Maya live summary');
    releaseTriageB();
    const resB = await pB;
    expect(resB.Success).toBe(true);
    // B returned no summary -> MUST unconditionally clear A's summary even though B loaded an empty initial snapshot!
    expect(persistedThrSummary).toBeNull();

    // Part B: Non-transactional failed thread Save() MUST roll back message provenance to prior manifest!
    persistedThrSummary = 'Old cited summary';
    const priorManifestJson = JSON.stringify({
      triageProvenance: { SourceManifest: [{ EntityID: entContacts8.ID, RecordID: mayaAId, Fields: ['Name'], SourceHash: 'abc' }] },
    });
    persistedMsgMeta = priorManifestJson;
    failThrSave = true;
    const resC = await r3h1Svc.TriageThread(r3h1Prov, alice, r3h1ThrId);
    expect(resC.Success).toBe(false);
    expect(persistedThrSummary).toBe('Old cited summary');
    expect(persistedMsgMeta).toBe(priorManifestJson);

    // -------------------------------------------------------------------------
    // 11) R2-M5 (Server): Uppercase "OR" logic & LastMessageAt date gt round-trip cleanly!
    // -------------------------------------------------------------------------
    const uvEnt8 = makeEntityInfo('88000000-0000-4000-8000-000000000991', 'MJ: User Views', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('Name'),
      makeField('EntityID'),
      makeField('UserID'),
      makeField('FilterState'),
      makeField('WhereClause'),
      makeField('SortState'),
      makeField('DisplayState'),
      makeField('SmartFilterEnabled'),
      makeField('SmartFilterPrompt'),
      makeField('SmartFilterWhereClause'),
    ]);
    const orViewObj = {
      ID: 'view-upper-or-r8',
      EntityID: r3c1ThrEnt.ID,
      UserID: alice.ID,
      Name: 'Upper OR View',
      FilterState: JSON.stringify({ Logic: 'OR', Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }, { Field: 'NeedsReply', Operator: 'eq', Value: true }] }),
      WhereClause: "(DeletionState = 'Active') AND (IsStarred = 1 OR NeedsReply = 1)",
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      SmartFilterWhereClause: null,
      DisplayState: JSON.stringify({ inboxCustomView: true }),
      Load: vi.fn(async () => true),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const r2m5Prov8 = {
      Entities: [r3c1ThrEnt, uvEnt8],
      EntityByName: (n: string) => [r3c1ThrEnt, uvEnt8].find((e) => e.Name === n),
      RunView: vi.fn(async () => ({ Success: true, Results: [orViewObj] })),
      GetEntityObject: vi.fn(async () => orViewObj),
    } as unknown as IMetadataProvider;
    const renamedOr = await SaveInboxUserView(r2m5Prov8, alice, {
      ID: 'view-upper-or-r8',
      Name: 'Upper OR View Renamed',
      FilterSpec: { Logic: 'or', Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }, { Field: 'NeedsReply', Operator: 'eq', Value: true }] },
    });
    expect(renamedOr.Success).toBe(true);
    expect(orViewObj.WhereClause).toContain('IsStarred = 1 OR NeedsReply = 1');

    const dateCompiled = CompileSafeInboxViewWhereClause({
      Logic: 'and',
      Filters: [{ Field: 'LastMessageAt', Operator: 'gt', Value: '2026-12-27' }],
    });
    expect(dateCompiled.Valid).toBe(true);
    expect(dateCompiled.WhereClause).toContain("LastMessageAt > '2026-12-27'");
  });

  it('Round 9 micro-edge regressions: R3-C1, R3-H1, R6-H1, R7-H1, R7-H2, R2-H7, R8-H3, R2-M5', async () => {
    const alice = makeUser(USER_ALICE_ID, 'Alice Chen', 'alice@meridian.example');

    // 1) R6-H1: doc:seg (doc:seg:0) AND replacing doc:seg:7 preserving doc:seg:7!
    const r9MsgId = '99000000-0000-4000-8000-000000000601';
    const r9Res1 = ReplaceAttachmentVectorIds(
      new Set([`inbox-att:${r9MsgId}:doc:seg:0`, `inbox-att:${r9MsgId}:doc:seg:1`]),
      r9MsgId,
      'doc',
      [`inbox-att:${r9MsgId}:doc:v:112233445566:seg:0`],
      new Set(['doc', 'doc:seg']),
    );
    expect(r9Res1.Superseded).toEqual([]);
    expect(r9Res1.Next.has(`inbox-att:${r9MsgId}:doc:seg:0`)).toBe(true);
    const r9Res2 = ReplaceAttachmentVectorIds(
      new Set([`inbox-att:${r9MsgId}:doc:seg:7`, `inbox-att:${r9MsgId}:doc:seg:7:seg:0`]),
      r9MsgId,
      'doc:seg:7',
      [`inbox-att:${r9MsgId}:doc:seg:7:v:aabbccddeeff:seg:0`],
      new Set(['doc', 'doc:seg:7']),
    );
    expect(r9Res2.Superseded).toEqual([`inbox-att:${r9MsgId}:doc:seg:7:seg:0`]);
    expect(r9Res2.Next.has(`inbox-att:${r9MsgId}:doc:seg:7`)).toBe(true);

    // 2) R7-H2: IndexName switch ('prior' -> 'current') deletes from 'prior', and fails closed if IndexName lost!
    const deletedIndexCalls: Array<{ ids: string[]; indexName: string }> = [];
    const idxSwitchVecDb = {
      CreateRecords: vi.fn(async () => ({ success: true, message: '', data: null }) as BaseResponse),
      DeleteRecords: vi.fn(async (recs: VectorRecord[], indexName?: string) => {
        deletedIndexCalls.push({ ids: recs.map((r) => r.id.toLowerCase()), indexName: indexName ?? '' });
        return { success: true, message: '', data: null } as BaseResponse;
      }),
      QueryIndex: vi.fn(async () => ({ success: true, message: '', data: { matches: [] } }) as BaseResponse),
    } as unknown as VectorDBBase;
    const sem = GetInboxSemanticVectorService();
    sem.Reset();
    sem.Configure({ VectorDB: idxSwitchVecDb, Embedder: async () => [1, 0, 0], IndexName: 'prior' });
    const idxMsgId = '99000000-0000-4000-8000-000000000701';
    const r9IdxProv = {
      Entities: [],
      EntityByName: () => undefined,
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: Inbox Accounts') {
          return { Success: true, Results: [{ ID: '99000000-0000-4000-8000-000000000702', ChannelTypeID: '40000000-0000-4000-8000-000000000109', OwnerUserID: alice.ID, AccountScope: 'Personal', IsActive: true }] };
        }
        if (p.EntityName === 'MJ: Inbox Channel Types') {
          return { Success: true, Results: [{ ID: '40000000-0000-4000-8000-000000000109', Name: 'OutlookGraph', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const priorRes = await sem.IndexMessage(
      r9IdxProv,
      alice,
      {
        ID: idxMsgId,
        ThreadID: '99000000-0000-4000-8000-000000000700',
        AccountID: '99000000-0000-4000-8000-000000000702',
        OwnerUserID: alice.ID,
        Subject: 'Prior index test',
        BodyPlainText: 'Indexed under prior index',
      },
    );
    expect(priorRes.IndexName).toBe('prior');
    expect(priorRes.VectorID).toBeTruthy();

    // Switch active index to 'current' on same VectorDB — deletion of priorRes.VectorID MUST target 'prior', NEVER 'current'!
    sem.Configure({ VectorDB: idxSwitchVecDb, Embedder: async () => [1, 0, 0], IndexName: 'current' });
    const delFromPrior = await sem.DeleteMessageVector(idxMsgId, alice.ID, [priorRes.VectorID!]);
    expect(delFromPrior.Deleted).toBe(true);
    const priorVidLow = priorRes.VectorID!.toLowerCase();
    expect(deletedIndexCalls.some((c) => c.indexName === 'prior' && c.ids.includes(priorVidLow))).toBe(true);
    expect(deletedIndexCalls.some((c) => c.indexName === 'current' && c.ids.includes(priorVidLow))).toBe(false);

    // Fresh worker without IndexName metadata configured on 'current' MUST fail closed (NEVER delete priorVidLow against 'current')!
    sem.Reset();
    sem.Configure({ VectorDB: idxSwitchVecDb, Embedder: async () => [1, 0, 0], IndexName: 'current' });
    const delWithoutIdxMeta = await sem.DeleteMessageVector(idxMsgId, alice.ID, [priorRes.VectorID!]);
    expect(delWithoutIdxMeta.Deleted).toBe(false);
    expect(deletedIndexCalls.some((c) => c.indexName === 'current' && c.ids.includes(priorVidLow))).toBe(false);

    // 3) R2-H7 & R8-H3: Empty CompleteMessage on failed legacy PCID promotion preserves legacy setting;
    //    ExplicitRevocation drains even after message row hard-delete!
    const usEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000801', 'MJ: User Settings', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('UserID'),
      makeField('Setting'),
      makeField('Value'),
    ]);
    const msgEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000802', 'MJ: Inbox Messages', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('ThreadID'),
      makeField('OwnerUserID'),
      makeField('MetadataJSON'),
    ]);
    const revVid = FormatInboxMessageVectorID('99000000-0000-4000-8000-000000000805');
    const revDeleted: string[] = [];
    let legacyDeleted = false;
    const usRows = new Map<string, { ID: string; UserID: string; Setting: string; Value: string }>([
      [
        'legacy-r9',
        {
          ID: 'legacy-r9',
          UserID: alice.ID,
          Setting: 'Inbox/PendingVectorDeletes',
          Value: JSON.stringify([
            {
              VectorID: revVid,
              MessageID: '99000000-0000-4000-8000-000000000805',
              OwnerUserID: alice.ID,
              Generation: 1,
              DeletionKind: 'ExplicitRevocation',
              ContentItemIDs: ['ci-r9-empty-err'],
              QueuedAt: new Date().toISOString(),
            },
          ]),
        },
      ],
    ]);
    const r9DrainProv = {
      Entities: [usEnt9, msgEnt9],
      EntityByName: (n: string) => [usEnt9, msgEnt9].find((e) => e.Name === n),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: User Settings') return { Success: true, Results: Array.from(usRows.values()) };
        // Simulate message hard-deleted (0 rows returned!)
        if (p.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [] };
        return { Success: true, Results: [] };
      }),
      GetEntityObject: vi.fn(async (n: string) => {
        if (n === 'MJ: User Settings') {
          const obj = {
            ID: '',
            UserID: '',
            Setting: '',
            Value: '',
            LatestResult: { CompleteMessage: '' },
            Load: async (id: string) => {
              const r = usRows.get(id);
              if (!r) return false;
              Object.assign(obj, r);
              return true;
            },
            Save: async () => {
              // Fail PCID promotion with EMPTY CompleteMessage: ''!
              if (obj.Setting.startsWith('Inbox/PCID/')) {
                obj.LatestResult = { CompleteMessage: '' };
                return false;
              }
              const id = obj.ID || `us-${usRows.size + 1}`;
              obj.ID = id;
              usRows.set(id, { ID: id, UserID: obj.UserID, Setting: obj.Setting, Value: obj.Value });
              return true;
            },
            Delete: async () => {
              if (obj.ID === 'legacy-r9') legacyDeleted = true;
              usRows.delete(obj.ID);
              return true;
            },
          };
          return obj;
        }
        throw new Error(`Unexpected entity ${n}`);
      }),
    } as unknown as IMetadataProvider;
    sem.Reset();
    sem.Configure({
      VectorDB: {
        CreateRecords: vi.fn(async () => ({ success: true, message: '', data: null }) as BaseResponse),
        DeleteRecords: vi.fn(async (recs: VectorRecord[]) => {
          for (const r of recs) revDeleted.push(r.id.toLowerCase());
          return { success: true, message: '', data: null } as BaseResponse;
        }),
        QueryIndex: vi.fn(async () => ({ success: true, message: '', data: { matches: [] } }) as BaseResponse),
      } as unknown as VectorDBBase,
      Embedder: async () => [1, 0, 0],
    });
    const drainR9 = await sem.DrainPendingVectorDeletes(r9DrainProv, alice);
    // ExplicitRevocation MUST drain even though message row is hard-deleted (0 rows)!
    expect(revDeleted).toContain(revVid.toLowerCase());
    // Legacy row MUST NOT be deleted because PCID promotion failed (even with CompleteMessage === '')!
    expect(legacyDeleted).toBe(false);
    expect(drainR9.ErrorMessage).toBeTruthy();

    // 4) R2-M5: SaveInboxUserView preserves hasSentOnly: true & rejects rename with malformed FilterState + empty WhereClause!
    const thrEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000901', 'MJ: Inbox Threads', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('OwnerUserID'),
      makeField('DeletionState'),
      makeField('IsStarred'),
    ]);
    const uvEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000902', 'MJ: User Views', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('EntityID'),
      makeField('UserID'),
      makeField('Name'),
      makeField('WhereClause'),
      makeField('FilterState'),
      makeField('SmartFilterEnabled'),
      makeField('SmartFilterPrompt'),
      makeField('SmartFilterWhereClause'),
      makeField('DisplayState'),
    ]);
    const sentOnlyView = {
      ID: 'view-sent-only-r9',
      EntityID: thrEnt9.ID,
      UserID: alice.ID,
      Name: 'Sent VIP',
      FilterState: JSON.stringify({ Logic: 'and', Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }] }),
      WhereClause: "DeletionState = 'Active' AND (IsStarred = 1)",
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      SmartFilterWhereClause: null,
      DisplayState: JSON.stringify({ inboxCustomView: true, hasSentOnly: true }),
      Load: vi.fn(async () => true),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const malformedEmptyWhereView = {
      ID: 'view-malformed-r9',
      EntityID: thrEnt9.ID,
      UserID: alice.ID,
      Name: 'Broken Filter',
      FilterState: '{not-valid-json',
      WhereClause: '',
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      SmartFilterWhereClause: null,
      DisplayState: JSON.stringify({ inboxCustomView: true }),
      Load: vi.fn(async () => true),
      Save: vi.fn(async () => true),
      LatestResult: { CompleteMessage: '' },
    };
    const r9UvProv = {
      Entities: [thrEnt9, uvEnt9],
      EntityByName: (n: string) => [thrEnt9, uvEnt9].find((e) => e.Name === n),
      RunView: vi.fn(async () => ({ Success: true, Results: [sentOnlyView] })),
      GetEntityObject: vi.fn(async () => sentOnlyView),
    } as unknown as IMetadataProvider;
    const savedSent = await SaveInboxUserView(r9UvProv, alice, {
      ID: 'view-sent-only-r9',
      Name: 'Sent VIP Renamed',
      FilterSpec: { Logic: 'and', Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }] },
    });
    expect(savedSent.Success).toBe(true);
    expect((JSON.parse(sentOnlyView.DisplayState) as { hasSentOnly?: boolean }).hasSentOnly).toBe(true);

    const r9MalformedProv = {
      ...r9UvProv,
      RunView: vi.fn(async () => ({ Success: true, Results: [malformedEmptyWhereView] })),
      GetEntityObject: vi.fn(async () => malformedEmptyWhereView),
    } as unknown as IMetadataProvider;
    const blockedMalformed = await SaveInboxUserView(r9MalformedProv, alice, {
      ID: 'view-malformed-r9',
      Name: 'Broken Filter Renamed',
      FilterSpec: { Logic: 'and', Filters: [] },
    });
    expect(blockedMalformed.Success).toBe(false);
    expect(blockedMalformed.ErrorMessage).toContain('ReplaceUnstructuredFilter');

    // 5) R7-H1: Failed resolveUserIdsForRole on MJ: Inbox Accounts role removal queues and retries via DrainFailedInboxRevocationTasks!
    const acctEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000951', 'MJ: Inbox Accounts', [
      makeField('ID', { IsPrimaryKey: true }),
      makeField('SyncPolicyJSON'),
      makeField('IsActive'),
      makeField('OwnerUserID'),
    ]);
    const urEnt9 = makeEntityInfo('99000000-0000-4000-8000-000000000952', 'MJ: User Roles', [
      makeField('UserID'),
      makeField('RoleID'),
    ]);
    let failRoleLookup = true;
    const r9RoleProv = {
      Entities: [acctEnt9, urEnt9],
      EntityByName: (n: string) => [acctEnt9, urEnt9].find((e) => e.Name === n),
      RunView: vi.fn(async (p: { EntityName: string }) => {
        if (p.EntityName === 'MJ: User Roles') {
          if (failRoleLookup) return { Success: false, ErrorMessage: 'transient role DB error', Results: [] };
          return { Success: true, Results: [{ UserID: alice.ID }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;
    const invSpy = vi.spyOn(sem, 'InvalidateUserRevocationCaches');
    try {
      const fakeAcctEntity = {
        EntityInfo: { Name: 'MJ: Inbox Accounts' },
        ID: '99000000-0000-4000-8000-000000000999',
        IsActive: true,
        OwnerUserID: USER_BOB_ID,
        SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: [] }),
        ContextCurrentUser: alice,
        ProviderToUse: r9RoleProv,
        GetFieldByName: (fn: string) => {
          if (fn === 'SyncPolicyJSON') {
            return {
              OldValue: JSON.stringify({ AuthorizedRoleIDs: ['role-r9-1'] }),
              Value: JSON.stringify({ AuthorizedRoleIDs: [] }),
              Dirty: true,
            };
          }
          if (fn === 'IsActive') return { OldValue: true, Value: true, Dirty: false };
          if (fn === 'OwnerUserID') return { OldValue: USER_BOB_ID, Value: USER_BOB_ID, Dirty: false };
          if (fn === 'ID') return { OldValue: '99000000-0000-4000-8000-000000000999', Value: '99000000-0000-4000-8000-000000000999', Dirty: false };
          return null;
        },
      };
      MJGlobal.Instance.RaiseEvent({
        component: fakeAcctEntity,
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: { type: 'save_started', baseEntity: fakeAcctEntity },
      });
      MJGlobal.Instance.RaiseEvent({
        component: fakeAcctEntity,
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: { type: 'save', saveSubType: 'update', baseEntity: fakeAcctEntity },
      });
      await WaitForPendingInboxRevocationTasks();
      expect(invSpy).not.toHaveBeenCalledWith(alice.ID);

      // Transient role lookup recovers -> DrainFailedInboxRevocationTasks retries role expansion and revokes Alice!
      failRoleLookup = false;
      const retryRes = await DrainFailedInboxRevocationTasks();
      expect(retryRes.Succeeded).toBeGreaterThanOrEqual(1);
      expect(invSpy).toHaveBeenCalledWith(alice.ID);
    } finally {
      invSpy.mockRestore();
      sem.Reset();
    }
  });
});
