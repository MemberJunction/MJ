/**
 * @fileoverview `MJ: User Views` backing for Unified Inbox views (`Entity = 'MJ: Inbox Threads'`).
 *
 * Security & correctness invariants:
 * - Standard 6 views (`Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`) are identified
 *   via explicit seeded IDs or trusted shared DisplayState metadata (never by custom view Name, R1-M6).
 * - Standard status views compile effective-snooze predicates before SQL paging & counting (R1-M5).
 * - Custom views ALWAYS compile from allowlisted structured `FilterState` checked against the caller's
 *   live FLS `GetEffectiveDeniedReadFields(user)` on every execution — raw stored `WhereClause` /
 *   `SmartFilterWhereClause` SQL is NEVER trusted blindly (R1-H9).
 * - Sort ordering is compiled strictly from allowlisted columns with deterministic `ID ASC` tie-breaker
 *   and mirrored identically for multi-account JS merge (R1-M4).
 *
 * @module @memberjunction/inbox-server
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJInboxThreadEntity, MJUserViewEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

const USER_VIEWS_ENTITY = 'MJ: User Views';
const INBOX_THREADS_ENTITY = 'MJ: Inbox Threads';

/** Standard Inbox view keys matching the left rail. */
export type InboxStandardViewKey =
  | 'inbox'
  | 'needsReply'
  | 'starred'
  | 'snoozed'
  | 'archive'
  | 'sent'
  | 'attachments';

/** Structured filter operator supported by the Inbox Custom View Filter Builder. */
export type InboxUserViewFilterOperator = 'eq' | 'neq' | 'contains' | 'startswith' | 'gt' | 'lt';

/** Single structured filter rule inside `MJ: User Views.FilterState`. */
export interface InboxUserViewFilterRule {
  Field: string;
  Operator: InboxUserViewFilterOperator;
  Value: string | number | boolean;
}

/** Structured `FilterState` JSON contract compatible with MJ's Filter Builder. */
export interface InboxUserViewFilterSpec {
  Logic: 'and' | 'or';
  Filters: InboxUserViewFilterRule[];
}

/** Structured `SortState` entry compatible with `MJ: User Views.SortState`. */
export interface InboxUserViewSortItem {
  Field: string;
  Direction: 'asc' | 'desc';
}

/** Parsed order-by clause guaranteed to reference only allowlisted fields. */
export interface SafeInboxSortClause {
  Field: string;
  Direction: 'ASC' | 'DESC';
}

/** Wire-safe summary of an `MJ: User Views` record targeting `MJ: Inbox Threads`. */
export interface InboxUserViewSummary {
  ID: string;
  Name: string;
  Description: string | null;
  IsStandard: boolean;
  StandardViewKey: InboxStandardViewKey | null;
  IsCustom: boolean;
  IsShared: boolean;
  IsDefault: boolean;
  HasSentOnly: boolean;
  HasAttachmentsOnly?: boolean;
  SmartFilterEnabled: boolean;
  SmartFilterPrompt: string | null;
  FilterStateJSON: string | null;
  WhereClause: string | null;
  SortStateJSON: string | null;
  OwnerUserID: string;
  CanEdit: boolean;
  /** True when this custom view carries a legacy unstructured SQL WhereClause without structured FilterState rules (R2-M5). */
  HasUnstructuredWhereClause?: boolean;
}

/** Input payload for creating or updating a custom `MJ: User Views` record on `MJ: Inbox Threads`. */
export interface SaveInboxUserViewInput {
  ID?: string | null;
  Name: string;
  Description?: string | null;
  FilterSpec?: InboxUserViewFilterSpec | null;
  SmartFilterEnabled?: boolean;
  SmartFilterPrompt?: string | null;
  SortItems?: InboxUserViewSortItem[] | null;
  /** Explicit opt-in required before overwriting an existing legacy unstructured SQL WhereClause (R2-M5). */
  ReplaceUnstructuredFilter?: boolean;
}

/** Fixed seeded IDs of the 6 standard Inbox views from `metadata/user-views/.inbox-views.json` (R1-M6). */
export const STANDARD_INBOX_VIEW_ID_TO_KEY: ReadonlyMap<string, InboxStandardViewKey> = new Map([
  ['09506cb1-6b10-4c1a-b4dd-d7eee2e5815f', 'inbox'],
  ['f399cf52-9f8d-4f34-8529-e403e4040a67', 'needsReply'],
  ['b2aff8e1-85b2-4355-bdf8-e15db159da51', 'starred'],
  ['c447206c-c3a2-4900-a91a-5fd59ec2d421', 'snoozed'],
  ['47bc453c-2585-4729-8884-8f332c75597d', 'archive'],
  ['743f09ef-2ef7-4810-ad2a-09c2734bd2a9', 'sent'],
]);

/** Allowlisted `MJ: Inbox Threads` fields usable in custom Inbox views (prevents arbitrary column probing). */
export const INBOX_USER_VIEW_ALLOWED_FIELDS: ReadonlyMap<string, 'string' | 'enum' | 'boolean' | 'number' | 'date'> = new Map([
  ['Subject', 'string'],
  ['Snippet', 'string'],
  ['Status', 'enum'],
  ['TriagePriority', 'enum'],
  ['TriageCategory', 'string'],
  ['PromotionState', 'enum'],
  ['IsRead', 'boolean'],
  ['IsArchived', 'boolean'],
  ['IsStarred', 'boolean'],
  ['NeedsReply', 'boolean'],
  ['IsExternalAudience', 'boolean'],
  ['UnreadCount', 'number'],
  ['MessageCount', 'number'],
  ['LastMessageAt', 'date'],
  ['__mj_CreatedAt', 'date'],
]);

/** Canonical field aliases accepted from UI clients (e.g. `CreatedAt` -> `__mj_CreatedAt`, R1-M4). */
const FIELD_ALIASES: ReadonlyMap<string, string> = new Map([
  ['createdat', '__mj_CreatedAt'],
  ['__mj_createdat', '__mj_CreatedAt'],
]);

const STANDARD_VIEW_KEYS: ReadonlySet<string> = new Set([
  'inbox',
  'needsReply',
  'starred',
  'snoozed',
  'archive',
  'sent',
  'attachments',
]);

/**
 * Compiles canonical SQL predicates for the standard Inbox views using exact effective-snooze
 * semantics (expired snoozes belong in Inbox / Needs Reply and NOT in Snoozed, R1-M5).
 */
export function BuildStandardInboxViewWhereClause(key: InboxStandardViewKey): string {
  switch (key) {
    case 'inbox':
      return `DeletionState = 'Active' AND IsArchived = 0 AND (Status = 'Open' OR (Status = 'Snoozed' AND SnoozedUntil IS NOT NULL AND SnoozedUntil <= CURRENT_TIMESTAMP))`;
    case 'needsReply':
      return `DeletionState = 'Active' AND IsArchived = 0 AND NeedsReply = 1 AND (Status = 'Open' OR (Status = 'Snoozed' AND SnoozedUntil IS NOT NULL AND SnoozedUntil <= CURRENT_TIMESTAMP))`;
    case 'starred':
      return `DeletionState = 'Active' AND IsStarred = 1`;
    case 'snoozed':
      return `DeletionState = 'Active' AND Status = 'Snoozed' AND (SnoozedUntil IS NULL OR SnoozedUntil > CURRENT_TIMESTAMP)`;
    case 'archive':
      return `DeletionState = 'Active' AND (IsArchived = 1 OR Status = 'Archived')`;
    case 'sent':
      return `DeletionState = 'Active'`;
    case 'attachments':
      return `DeletionState = 'Active' AND Status <> 'Trash'`;
  }
}

/**
 * Lists all accessible `MJ: User Views` targeting `MJ: Inbox Threads` (standard seeded shared views
 * plus the caller's custom views), ordered with standard views first.
 */
export async function ListInboxUserViews(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<InboxUserViewSummary[]> {
  const threadsEntity = provider.EntityByName(INBOX_THREADS_ENTITY);
  if (!threadsEntity || !provider.EntityByName(USER_VIEWS_ENTITY)) {
    return [];
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<MJUserViewEntity>(
    {
      EntityName: USER_VIEWS_ENTITY,
      ExtraFilter: `EntityID = '${EscapeSQLString(threadsEntity.ID)}' AND (IsShared = 1 OR UserID = '${EscapeSQLString(user.ID)}')`,
      OrderBy: 'IsDefault DESC, Name ASC',
      ResultType: 'entity_object',
    },
    user,
  );
  if (!res.Success || !Array.isArray(res.Results)) {
    return [];
  }
  return res.Results.map((view) => mapUserViewToSummary(view, user.ID));
}

/**
 * Loads a single `MJ: User Views` entity strictly verified to target `MJ: Inbox Threads` and be
 * readable by `user` (either shared or owned by `user.ID`).
 */
export async function ResolveInboxUserViewEntity(
  provider: IMetadataProvider,
  user: UserInfo,
  userViewId: string,
): Promise<{ View: MJUserViewEntity; Summary: InboxUserViewSummary } | null> {
  const cleanId = userViewId?.trim();
  const threadsEntity = provider.EntityByName(INBOX_THREADS_ENTITY);
  if (!cleanId || !threadsEntity || !provider.EntityByName(USER_VIEWS_ENTITY)) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<MJUserViewEntity>(
    {
      EntityName: USER_VIEWS_ENTITY,
      ExtraFilter: `ID = '${EscapeSQLString(cleanId)}' AND EntityID = '${EscapeSQLString(threadsEntity.ID)}' AND (IsShared = 1 OR UserID = '${EscapeSQLString(user.ID)}')`,
      MaxRows: 1,
      ResultType: 'entity_object',
    },
    user,
  );
  if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
    return null;
  }
  const view = res.Results[0]!;
  return { View: view, Summary: mapUserViewToSummary(view, user.ID) };
}

/**
 * Compiles a structured `InboxUserViewFilterSpec` into a safe SQL WHERE fragment strictly
 * restricted to allowlisted `MJ: Inbox Threads` columns that the caller is permitted to read
 * under current Field-Level Security (R1-H9).
 */
export interface CompiledInboxViewFilter {
  Valid: boolean;
  WhereClause: string;
  ErrorMessage?: string;
}

export function CompileSafeInboxViewWhereClause(
  spec: InboxUserViewFilterSpec | null | undefined,
  deniedReadFields: ReadonlySet<string> = new Set(),
): CompiledInboxViewFilter {
  if (!spec) {
    return {
      Valid: false,
      WhereClause: '1 = 0',
      ErrorMessage: 'Missing filter specification; pass an explicit { Logic: "and" | "or", Filters: [...] } object.',
    };
  }
  if (typeof spec !== 'object' || !Array.isArray(spec.Filters) || (spec.Logic !== 'and' && spec.Logic !== 'or')) {
    return {
      Valid: false,
      WhereClause: '1 = 0',
      ErrorMessage: 'Malformed filter specification; expected { Logic: "and" | "or", Filters: [...] }.',
    };
  }
  if (spec.Filters.length === 0) {
    return { Valid: true, WhereClause: `DeletionState = 'Active'` };
  }
  const clauses: string[] = [];
  for (const rule of spec.Filters) {
    const rawField = typeof rule?.Field === 'string' ? rule.Field.trim() : '';
    if (rawField.toLowerCase() === 'deletionstate' && rule.Operator === 'eq' && String(rule.Value) === 'Active') {
      continue;
    }
    const canonicalField = findAllowlistedFieldName(rawField);
    if (!canonicalField) {
      return {
        Valid: false,
        WhereClause: '1 = 0',
        ErrorMessage: `Unsupported filter field '${rawField || '(empty)'}'.`,
      };
    }
    if (deniedReadFields.has(canonicalField.toLowerCase())) {
      return {
        Valid: false,
        WhereClause: '1 = 0',
        ErrorMessage: `Field '${canonicalField}' is restricted by Field-Level Security.`,
      };
    }
    const fieldType = INBOX_USER_VIEW_ALLOWED_FIELDS.get(canonicalField)!;
    const compiled = compileSingleFilterRule(canonicalField, fieldType, rule.Operator, rule.Value);
    if (!compiled.Valid) {
      return {
        Valid: false,
        WhereClause: '1 = 0',
        ErrorMessage: compiled.ErrorMessage ?? `Invalid filter rule on '${canonicalField}'.`,
      };
    }
    clauses.push(compiled.Clause!);
  }
  if (clauses.length === 0) {
    return { Valid: true, WhereClause: `DeletionState = 'Active'` };
  }
  const joiner = spec.Logic === 'or' ? ' OR ' : ' AND ';
  return {
    Valid: true,
    WhereClause: `DeletionState = 'Active' AND (${clauses.join(joiner)})`,
  };
}

/**
 * Strict precedence-preserving grammar compiler for Inbox Smart Filters (R2-M6):
 * - Precedence: parentheses > NOT > AND (explicit and/comma or implicit adjacent terms) > OR.
 * - Rejects dangling, leading, or consecutive binary operators.
 * - Preserves "urgent unread or starred" as "(Urgent AND Unread) OR Starred".
 * - Preserves quoted "and"/"or" literals inside subject contains "...".
 * - Fails closed on ANY unrecognized token or denied FLS field.
 */
export function CompileInboxSmartFilterPrompt(
  prompt: string | null | undefined,
  deniedReadFields: ReadonlySet<string> = new Set(),
): { Valid: boolean; Spec?: InboxUserViewFilterSpec; WhereClause: string; ErrorMessage?: string } {
  const rawPrompt = (prompt ?? '').trim();
  if (!rawPrompt) {
    return { Valid: false, WhereClause: '1 = 0', ErrorMessage: 'Smart Filter prompt cannot be empty.' };
  }

  const quotedLiterals: string[] = [];
  let inQuote: string | null = null;
  let currentLit = '';
  let placeholderText = '';
  for (let i = 0; i < rawPrompt.length; i++) {
    const ch = rawPrompt[i]!;
    const isContractionApostrophe =
      ch === "'" && i > 0 && /[a-z0-9]/i.test(rawPrompt[i - 1]!) && i + 1 < rawPrompt.length && /[a-z0-9]/i.test(rawPrompt[i + 1]!);
    if (!inQuote && (ch === '"' || (ch === "'" && !isContractionApostrophe))) {
      inQuote = ch;
      currentLit = '';
    } else if (inQuote && ch === inQuote) {
      const idx = quotedLiterals.length;
      quotedLiterals.push(currentLit);
      placeholderText += ' __Q' + idx + '__ ';
      inQuote = null;
    } else if (inQuote) {
      currentLit += ch;
    } else {
      placeholderText += ch;
    }
  }
  if (inQuote) {
    return { Valid: false, WhereClause: '1 = 0', ErrorMessage: 'Smart Filter prompt has an unterminated quoted string.' };
  }

  const resolveQuote = (ph: string): string => {
    const m = /^__Q(\d+)__$/.exec(ph.trim());
    if (!m) return ph.trim();
    return quotedLiterals[Number(m[1])] ?? '';
  };

  // Backward-compatible normalization for saved Smart Filters (R5-M3):
  // - "unread, and starred" -> "unread and starred" (prevent duplicate AND tokens)
  // - "urgent, unread" -> "urgent and unread"
  let cursor = placeholderText
    .trim()
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .reduce((acc, part) => {
      if (!acc) return part;
      return /^(?:and|or)\b/i.test(part) ? `${acc} ${part}` : `${acc} and ${part}`;
    }, '');

  const fillerRe = /^(?:show|only|all|my|the|in|inbox|threads?|messages?|emails?|that|which|are|is|with|have|has|still)\b/i;
  const termMatchers: Array<{
    Re: RegExp;
    Make: (m: RegExpExecArray) => { Rule: InboxUserViewFilterRule; NegatedRule?: InboxUserViewFilterRule; NegateCompiledSql?: boolean } | null;
  }> = [
    {
      Re: /^subject\s+(?:contains|includes|has|matching|like)\s+(__Q\d+__|[A-Za-z0-9._-]+)\b/i,
      Make: (m) => {
        const val = resolveQuote(m[1]!).trim();
        if (!val) return null;
        return {
          Rule: { Field: 'Subject', Operator: 'contains', Value: val },
          // R5-M2: Negate the compiled substring LIKE predicate itself (NEVER turn contains into <> exact inequality!).
          NegateCompiledSql: true,
        };
      },
    },
    {
      // R5-M3: Retain backward compatibility for saved negative reply phrases ("no reply needed", "does not need reply", etc.)
      Re: /^(?:no\s+reply\s+needed|does\s+not\s+need\s+reply|doesn'?t\s+need\s+reply|not\s+needing\s+reply|no\s+action\s+needed)\b/i,
      Make: () => ({
        Rule: { Field: 'NeedsReply', Operator: 'eq', Value: false },
        NegatedRule: { Field: 'NeedsReply', Operator: 'eq', Value: true },
      }),
    },
    {
      Re: /^(?:needs?\s+reply|awaiting\s+reply)\b/i,
      Make: () => ({
        Rule: { Field: 'NeedsReply', Operator: 'eq', Value: true },
        NegatedRule: { Field: 'NeedsReply', Operator: 'eq', Value: false },
      }),
    },
    {
      Re: /^urgent(?:\s+priority)?\b/i,
      Make: () => ({
        Rule: { Field: 'TriagePriority', Operator: 'eq', Value: 'Urgent' },
        NegatedRule: { Field: 'TriagePriority', Operator: 'neq', Value: 'Urgent' },
      }),
    },
    {
      Re: /^high(?:\s+priority)?\b/i,
      Make: () => ({
        Rule: { Field: 'TriagePriority', Operator: 'eq', Value: 'High' },
        NegatedRule: { Field: 'TriagePriority', Operator: 'neq', Value: 'High' },
      }),
    },
    {
      Re: /^normal(?:\s+priority)?\b/i,
      Make: () => ({
        Rule: { Field: 'TriagePriority', Operator: 'eq', Value: 'Normal' },
        NegatedRule: { Field: 'TriagePriority', Operator: 'neq', Value: 'Normal' },
      }),
    },
    {
      Re: /^low(?:\s+priority)?\b/i,
      Make: () => ({
        Rule: { Field: 'TriagePriority', Operator: 'eq', Value: 'Low' },
        NegatedRule: { Field: 'TriagePriority', Operator: 'neq', Value: 'Low' },
      }),
    },
    {
      Re: /^unread\b/i,
      Make: () => ({
        Rule: { Field: 'IsRead', Operator: 'eq', Value: false },
        NegatedRule: { Field: 'IsRead', Operator: 'eq', Value: true },
      }),
    },
    {
      Re: /^read\b/i,
      Make: () => ({
        Rule: { Field: 'IsRead', Operator: 'eq', Value: true },
        NegatedRule: { Field: 'IsRead', Operator: 'eq', Value: false },
      }),
    },
    {
      Re: /^(?:starred|flagged)\b/i,
      Make: () => ({
        Rule: { Field: 'IsStarred', Operator: 'eq', Value: true },
        NegatedRule: { Field: 'IsStarred', Operator: 'eq', Value: false },
      }),
    },
    {
      Re: /^archived\b/i,
      Make: () => ({
        Rule: { Field: 'IsArchived', Operator: 'eq', Value: true },
        NegatedRule: { Field: 'IsArchived', Operator: 'eq', Value: false },
      }),
    },
    {
      Re: /^snoozed\b/i,
      Make: () => ({
        Rule: { Field: 'Status', Operator: 'eq', Value: 'Snoozed' },
        NegatedRule: { Field: 'Status', Operator: 'neq', Value: 'Snoozed' },
      }),
    },
    {
      Re: /^open\b/i,
      Make: () => ({
        Rule: { Field: 'Status', Operator: 'eq', Value: 'Open' },
        NegatedRule: { Field: 'Status', Operator: 'neq', Value: 'Open' },
      }),
    },
    {
      Re: /^external\b/i,
      Make: () => ({
        Rule: { Field: 'IsExternalAudience', Operator: 'eq', Value: true },
        NegatedRule: { Field: 'IsExternalAudience', Operator: 'eq', Value: false },
      }),
    },
    {
      Re: /^internal\b/i,
      Make: () => ({
        Rule: { Field: 'IsExternalAudience', Operator: 'eq', Value: false },
        NegatedRule: { Field: 'IsExternalAudience', Operator: 'eq', Value: true },
      }),
    },
  ];

  // Re-declare token union cleanly inside function scope
  const parsedTokens: Array<
    | { Kind: 'LPAREN' | 'RPAREN' | 'AND' | 'OR' | 'NOT' }
    | { Kind: 'TERM'; Rule: InboxUserViewFilterRule; NegatedRule?: InboxUserViewFilterRule; NegateCompiledSql?: boolean }
  > = [];

  while (cursor.length > 0) {
    if (cursor.startsWith('(')) {
      parsedTokens.push({ Kind: 'LPAREN' });
      cursor = cursor.slice(1).trim();
      continue;
    }
    if (cursor.startsWith(')')) {
      parsedTokens.push({ Kind: 'RPAREN' });
      cursor = cursor.slice(1).trim();
      continue;
    }
    // Check multi-word term matchers BEFORE standalone NOT ("no reply needed", "does not need reply", R5-M3)!
    let matchedTerm = false;
    for (const tm of termMatchers) {
      const m = tm.Re.exec(cursor);
      if (m) {
        const built = tm.Make(m);
        if (!built) {
          return { Valid: false, WhereClause: '1 = 0', ErrorMessage: 'Invalid Smart Filter operand near ' + m[0] };
        }
        parsedTokens.push({
          Kind: 'TERM',
          Rule: built.Rule,
          NegatedRule: built.NegatedRule,
          NegateCompiledSql: built.NegateCompiledSql,
        });
        cursor = cursor.slice(m[0].length).trim();
        matchedTerm = true;
        break;
      }
    }
    if (matchedTerm) continue;
    const andM = /^and\b/i.exec(cursor);
    if (andM) {
      parsedTokens.push({ Kind: 'AND' });
      cursor = cursor.slice(andM[0].length).trim();
      continue;
    }
    const orM = /^or\b/i.exec(cursor);
    if (orM) {
      parsedTokens.push({ Kind: 'OR' });
      cursor = cursor.slice(orM[0].length).trim();
      continue;
    }
    const notM = /^(?:does\s+not|doesn'?t|do\s+not|don'?t|is\s+not|isn'?t|are\s+not|aren'?t|not|non-|no|without|exclude|excluding|except)\b/i.exec(cursor);
    if (notM) {
      parsedTokens.push({ Kind: 'NOT' });
      cursor = cursor.slice(notM[0].length).trim();
      continue;
    }
    const fillerM = fillerRe.exec(cursor);
    if (fillerM) {
      cursor = cursor.slice(fillerM[0].length).trim();
      continue;
    }
    const badTok = cursor.split(/\s+/)[0] ?? cursor;
    return {
      Valid: false,
      WhereClause: '1 = 0',
      ErrorMessage: 'Unsupported Smart Filter token ' + badTok,
    };
  }

  if (parsedTokens.length === 0) {
    return { Valid: false, WhereClause: '1 = 0', ErrorMessage: 'Smart Filter prompt did not contain any recognized predicates.' };
  }

  let pos = 0;
  let parseError: string | null = null;
  const collectedFlatRules: InboxUserViewFilterRule[] = [];
  let sawOr = false;
  let sawAnd = false;
  let hasNonFlatConstruct = false;

  const compileAtom = (rule: InboxUserViewFilterRule, recordFlat: boolean): string | null => {
    const res = CompileSafeInboxViewWhereClause({ Logic: 'and', Filters: [rule] }, deniedReadFields);
    if (!res.Valid) {
      parseError = res.ErrorMessage ?? 'Smart Filter references a restricted or invalid field.';
      return null;
    }
    if (recordFlat) {
      collectedFlatRules.push(rule);
    }
    const prefix = "DeletionState = 'Active' AND (";
    if (res.WhereClause.startsWith(prefix) && res.WhereClause.endsWith(')')) {
      return res.WhereClause.slice(prefix.length, -1);
    }
    return res.WhereClause;
  };

  const parsePrimary = (negated: boolean): string | null => {
    const tok = parsedTokens[pos];
    if (!tok) {
      parseError = 'Unexpected end of Smart Filter expression.';
      return null;
    }
    if (tok.Kind === 'LPAREN') {
      pos++;
      if (negated) {
        // Parenthesized negation cannot be represented losslessly as a flat rule list (R5-M2).
        hasNonFlatConstruct = true;
      }
      const inner = parseOr();
      if (!inner || parseError) return null;
      if (parsedTokens[pos]?.Kind !== 'RPAREN') {
        parseError = 'Unclosed parenthesis in Smart Filter expression.';
        return null;
      }
      pos++;
      return negated ? 'NOT (' + inner + ')' : '(' + inner + ')';
    }
    if (tok.Kind === 'TERM') {
      pos++;
      if (negated) {
        if (tok.NegateCompiledSql || !tok.NegatedRule) {
          // R5-M2: Negate the compiled substring LIKE predicate itself; omit lossy flat Spec.
          hasNonFlatConstruct = true;
          const positiveSql = compileAtom(tok.Rule, false);
          if (!positiveSql || parseError) return null;
          return 'NOT (' + positiveSql + ')';
        }
        return compileAtom(tok.NegatedRule, true);
      }
      return compileAtom(tok.Rule, true);
    }
    parseError = 'Unexpected operator ' + tok.Kind + ' in Smart Filter expression.';
    return null;
  };

  const parseUnary = (): string | null => {
    let negated = false;
    while (parsedTokens[pos]?.Kind === 'NOT') {
      negated = !negated;
      pos++;
    }
    return parsePrimary(negated);
  };

  const parseAnd = (): string | null => {
    let left = parseUnary();
    if (!left || parseError) return null;
    while (pos < parsedTokens.length) {
      const next = parsedTokens[pos]!;
      if (next.Kind === 'AND') {
        pos++;
        sawAnd = true;
        const right = parseUnary();
        if (!right || parseError) return null;
        left = '(' + left + ' AND ' + right + ')';
      } else if (next.Kind === 'TERM' || next.Kind === 'NOT' || next.Kind === 'LPAREN') {
        sawAnd = true;
        const right = parseUnary();
        if (!right || parseError) return null;
        left = '(' + left + ' AND ' + right + ')';
      } else {
        break;
      }
    }
    return left;
  };

  const parseOr = (): string | null => {
    let left = parseAnd();
    if (!left || parseError) return null;
    while (pos < parsedTokens.length && parsedTokens[pos]?.Kind === 'OR') {
      pos++;
      sawOr = true;
      const right = parseAnd();
      if (!right || parseError) return null;
      left = '(' + left + ' OR ' + right + ')';
    }
    return left;
  };

  const sqlBody = parseOr();
  if (!sqlBody || parseError || pos < parsedTokens.length) {
    return {
      Valid: false,
      WhereClause: '1 = 0',
      ErrorMessage: parseError ?? 'Malformed Smart Filter expression (trailing or unexpected tokens).',
    };
  }

  // Return structured Spec ONLY when it losslessly represents the complete expression (R5-M2).
  const spec: InboxUserViewFilterSpec | undefined =
    !hasNonFlatConstruct && !(sawOr && sawAnd) && collectedFlatRules.length > 0
      ? { Logic: sawOr ? 'or' : 'and', Filters: collectedFlatRules }
      : undefined;

  return {
    Valid: true,
    ...(spec ? { Spec: spec } : {}),
    WhereClause: "DeletionState = 'Active' AND (" + sqlBody + ')',
  };
}

export function ParseSafeInboxSortClauses(
  sortStateJson: string | null | undefined,
  deniedReadFields: ReadonlySet<string> = new Set(),
): SafeInboxSortClause[] {
  const clauses: SafeInboxSortClause[] = [];
  if (sortStateJson && sortStateJson.trim()) {
    const trimmed = sortStateJson.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const obj = item as Record<string, unknown>;
            const rawField =
              typeof obj['field'] === 'string'
                ? obj['field']
                : typeof obj['Field'] === 'string'
                  ? obj['Field']
                  : '';
            const rawDir =
              typeof obj['direction'] === 'string'
                ? obj['direction']
                : typeof obj['Direction'] === 'string'
                  ? obj['Direction']
                  : 'desc';
            const canonical = findAllowlistedFieldName(rawField);
            if (!canonical || deniedReadFields.has(canonical.toLowerCase())) continue;
            clauses.push({
              Field: canonical,
              Direction: rawDir.trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC',
            });
          }
        }
      } catch {
        // Fall through to default sort
      }
    } else {
      for (const segment of trimmed.split(',')) {
        const cleanSeg = segment.trim();
        const effStatusMatch = /^LOWER\(\s*CASE\s+WHEN\s+Status\s*=\s*'Snoozed'[\s\S]*?\)\s+(ASC|DESC)$/i.exec(cleanSeg);
        if (effStatusMatch) {
          if (!deniedReadFields.has('status')) {
            clauses.push({ Field: 'Status', Direction: effStatusMatch[1]!.trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC' });
          }
          continue;
        }
        if (/^CASE\s+WHEN\b/i.test(cleanSeg)) continue;
        const stripIdentQuotes = (value: string): string => {
          let start = 0;
          let end = value.length;
          while (start < end && (value[start] === '[' || value[start] === '"' || value[start] === "'" || value[start] === '`')) {
            start++;
          }
          while (end > start && (value[end - 1] === ']' || value[end - 1] === '"' || value[end - 1] === "'" || value[end - 1] === '`')) {
            end--;
          }
          return value.slice(start, end);
        };
        const lowerMatch = /^LOWER\(\s*([A-Za-z0-9_\[\]"`']+)\s*\)\s+(ASC|DESC)$/i.exec(cleanSeg);
        let rawField: string;
        let rawDir: string;
        if (lowerMatch) {
          rawField = stripIdentQuotes(lowerMatch[1]!);
          rawDir = lowerMatch[2]!.trim().toLowerCase();
        } else {
          const parts = cleanSeg.split(/\s+/);
          rawField = stripIdentQuotes(parts[0] ?? '');
          rawDir = (parts[1] ?? 'desc').trim().toLowerCase();
        }
        const canonical = findAllowlistedFieldName(rawField);
        if (!canonical || deniedReadFields.has(canonical.toLowerCase())) continue;
        clauses.push({
          Field: canonical,
          Direction: rawDir === 'asc' ? 'ASC' : 'DESC',
        });
      }
    }
  }
  if (clauses.length === 0) {
    for (const fallback of ['LastMessageAt', '__mj_CreatedAt', 'Subject', 'Status']) {
      if (!deniedReadFields.has(fallback.toLowerCase())) {
        clauses.push({ Field: fallback, Direction: fallback === 'Subject' || fallback === 'Status' ? 'ASC' : 'DESC' });
        break;
      }
    }
  }
  return clauses;
}

export function BuildSafeInboxViewOrderBy(
  sortStateJson: string | null | undefined,
  deniedReadFields: ReadonlySet<string> = new Set(),
): string {
  const clauses = ParseSafeInboxSortClauses(sortStateJson, deniedReadFields);
  const sqlParts: string[] = [];
  for (const c of clauses) {
    const fieldType = INBOX_USER_VIEW_ALLOWED_FIELDS.get(c.Field);
    if (c.Field === 'Status') {
      // Apply effective snooze expiration BEFORE partition limits so SQL & JS sort order match (R2-M4).
      const effectiveStatusExpr =
        `CASE WHEN Status = 'Snoozed' AND SnoozedUntil IS NOT NULL AND SnoozedUntil <= CURRENT_TIMESTAMP THEN 'Open' ELSE Status END`;
      sqlParts.push(`CASE WHEN Status IS NULL THEN 1 ELSE 0 END ASC`);
      sqlParts.push(`LOWER(${effectiveStatusExpr}) ${c.Direction}`);
    } else {
      sqlParts.push(`CASE WHEN ${c.Field} IS NULL THEN 1 ELSE 0 END ASC`);
      if (fieldType === 'string' || fieldType === 'enum') {
        sqlParts.push(`LOWER(${c.Field}) ${c.Direction}`);
      } else {
        sqlParts.push(`${c.Field} ${c.Direction}`);
      }
    }
  }
  // Normalized ASCII lowercase UUID tie-break matching JS `CompareThreadsBySafeOrderBy` across SQL Server & PostgreSQL (R2-M4).
  sqlParts.push('LOWER(CAST(ID AS VARCHAR(64))) ASC');
  return sqlParts.join(', ');
}

/**
 * Deterministic JS comparator matching {@link BuildSafeInboxViewOrderBy} semantics across ALL
 * sort keys plus `ID ASC` tie-breaker so merged owned + shared partitions preserve exact SQL
 * ordering (R1-M4).
 */
export function CompareThreadsBySafeOrderBy(
  a: MJInboxThreadEntity,
  b: MJInboxThreadEntity,
  clauses: ReadonlyArray<SafeInboxSortClause>,
): number {
  for (const clause of clauses) {
    const dir = clause.Direction === 'ASC' ? 1 : -1;
    const fieldType = INBOX_USER_VIEW_ALLOWED_FIELDS.get(clause.Field);
    const valA = readSortableThreadField(a, clause.Field);
    const valB = readSortableThreadField(b, clause.Field);

    if (valA == null && valB == null) continue;
    if (valA == null) return 1;
    if (valB == null) return -1;

    let cmp = 0;
    if (fieldType === 'date') {
      const msA = valA instanceof Date ? valA.getTime() : Date.parse(String(valA));
      const msB = valB instanceof Date ? valB.getTime() : Date.parse(String(valB));
      cmp = (Number.isFinite(msA) ? msA : 0) - (Number.isFinite(msB) ? msB : 0);
    } else if (fieldType === 'number') {
      cmp = Number(valA) - Number(valB);
    } else if (fieldType === 'boolean') {
      cmp = (valA ? 1 : 0) - (valB ? 1 : 0);
    } else {
      const sa = String(valA).toLowerCase();
      const sb = String(valB).toLowerCase();
      cmp = sa < sb ? -1 : sa > sb ? 1 : 0;
    }
    if (cmp !== 0) {
      return cmp * dir;
    }
  }
  const idA = String(a.ID ?? '').toLowerCase();
  const idB = String(b.ID ?? '').toLowerCase();
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

function readSortableThreadField(thread: MJInboxThreadEntity, field: string): unknown {
  switch (field) {
    case 'Subject': return thread.Subject;
    case 'Snippet': return thread.Snippet;
    case 'Status': {
      if (thread.Status === 'Snoozed' && thread.SnoozedUntil) {
        const untilMs = thread.SnoozedUntil instanceof Date ? thread.SnoozedUntil.getTime() : Date.parse(String(thread.SnoozedUntil));
        if (Number.isFinite(untilMs) && untilMs <= Date.now()) {
          return 'Open';
        }
      }
      return thread.Status;
    }
    case 'TriagePriority': return thread.TriagePriority;
    case 'TriageCategory': return thread.TriageCategory;
    case 'PromotionState': return thread.PromotionState;
    case 'IsRead': return thread.IsRead;
    case 'IsArchived': return thread.IsArchived;
    case 'IsStarred': return thread.IsStarred;
    case 'NeedsReply': return thread.NeedsReply;
    case 'IsExternalAudience': return thread.IsExternalAudience;
    case 'UnreadCount': return thread.UnreadCount;
    case 'MessageCount': return thread.MessageCount;
    case 'LastMessageAt': return thread.LastMessageAt;
    case '__mj_CreatedAt': return thread.__mj_CreatedAt;
    default: return null;
  }
}

/**
 * Compiles the effective SQL predicate for a saved `MJ: User Views` record strictly from
 * trusted standard-view keys OR allowlisted structured `FilterState` checked against the caller's
 * current FLS `deniedReadFields` — NEVER forwarding unvalidated raw `WhereClause` or
 * `SmartFilterWhereClause` SQL directly (R1-H9, R1-M5).
 */
function normalizeSqlForComparison(sql: string | null | undefined): string {
  return (sql ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function stripOuterParensForComparison(normSql: string): string {
  let s = normSql.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < s.length - 1; i++) {
      const ch = s[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function hasNonTrivialUnstructuredWhereClause(
  filterStateJson: string | null | undefined,
  whereClause: string | null | undefined,
  smartFilterEnabled: boolean,
  smartFilterPrompt?: string | null,
  smartFilterWhereClause?: string | null,
): boolean {
  const rawWhere = (whereClause ?? '').trim();
  // R2-M5: If stored FilterState or SmartFilter is malformed/uncompilable, treat as non-reproducible
  // even when WhereClause is empty so a rename NEVER silently resets a failing filter to match all rows!
  if (filterStateJson && filterStateJson.trim()) {
    const preParsed = parseMjFilterState(filterStateJson);
    if (!preParsed || !CompileSafeInboxViewWhereClause(preParsed).Valid) {
      return true;
    }
  }
  if (smartFilterEnabled) {
    const trimmedPrompt = (smartFilterPrompt ?? '').trim();
    if (!trimmedPrompt || !CompileInboxSmartFilterPrompt(trimmedPrompt).Valid) {
      return true;
    }
  }
  if (!filterStateJson?.trim() && !rawWhere && !smartFilterEnabled) {
    return true;
  }
  if (!rawWhere || /^DeletionState\s*=\s*'Active'$/i.test(rawWhere)) return false;

  // R2-M5: Compute the EXACT reproducible SQL predicate(s) from FilterState + SmartFilter and compare
  // against the complete stored WhereClause — NEVER return false just because structured rules exist!
  const normWhere = stripOuterParensForComparison(normalizeSqlForComparison(rawWhere));
  const reproducibleForms = new Set<string>();
  const addReproducible = (sql: string | null | undefined): void => {
    const n = normalizeSqlForComparison(sql);
    if (!n) return;
    reproducibleForms.add(n);
    reproducibleForms.add(stripOuterParensForComparison(n));
  };

  let structuredSql: string | null = null;
  let structuredInnerSql: string | null = null;
  let hasStructuredRules = false;
  if (filterStateJson && filterStateJson.trim()) {
    const parsed = parseMjFilterState(filterStateJson);
    if (!parsed) {
      return true;
    }
    hasStructuredRules = parsed.Filters.some((r) => r.Field.trim().toLowerCase() !== 'deletionstate');
    const compiled = CompileSafeInboxViewWhereClause(parsed);
    if (!compiled.Valid) {
      return true;
    }
    structuredSql = compiled.WhereClause;
    for (const prefix of [`(DeletionState = 'Active') AND (`, `DeletionState = 'Active' AND (`]) {
      if (structuredSql.startsWith(prefix) && structuredSql.endsWith(')')) {
        structuredInnerSql = structuredSql.slice(prefix.length, -1);
        break;
      }
    }
  }

  const smartVariants: string[] = [];
  if (smartFilterEnabled) {
    if (smartFilterWhereClause && smartFilterWhereClause.trim()) {
      smartVariants.push(smartFilterWhereClause.trim());
    }
    if (smartFilterPrompt && smartFilterPrompt.trim()) {
      const compiledSmart = CompileInboxSmartFilterPrompt(smartFilterPrompt);
      if (compiledSmart.Valid && compiledSmart.WhereClause) {
        smartVariants.push(compiledSmart.WhereClause);
      }
    }
  }

  if (hasStructuredRules && structuredSql) {
    addReproducible(structuredSql);
    if (structuredInnerSql) {
      addReproducible(structuredInnerSql);
      addReproducible(`DeletionState = 'Active' AND (${structuredInnerSql})`);
      addReproducible(`(DeletionState = 'Active') AND (${structuredInnerSql})`);
    }
    for (const sm of smartVariants) {
      addReproducible(`(${structuredSql}) AND (${sm})`);
      addReproducible(`(${sm}) AND (${structuredSql})`);
      if (structuredInnerSql) {
        addReproducible(`(${structuredInnerSql}) AND (${sm})`);
        addReproducible(`(${sm}) AND (${structuredInnerSql})`);
      }
    }
  } else if (smartFilterEnabled) {
    for (const sm of smartVariants) {
      addReproducible(sm);
      addReproducible(`DeletionState = 'Active' AND (${sm})`);
      addReproducible(`(DeletionState = 'Active') AND (${sm})`);
    }
  }

  return !reproducibleForms.has(normWhere);
}

export function ExtractInboxUserViewWhereClause(
  view: Pick<MJUserViewEntity, 'ID' | 'WhereClause' | 'SmartFilterEnabled' | 'SmartFilterPrompt' | 'SmartFilterWhereClause' | 'FilterState' | 'DisplayState' | 'IsShared'>,
  deniedReadFields: ReadonlySet<string> = new Set(),
  standardViewKey?: InboxStandardViewKey | null,
): string {
  const effectiveStandardKey = standardViewKey ?? detectStandardViewKey(view);
  if (effectiveStandardKey) {
    return BuildStandardInboxViewWhereClause(effectiveStandardKey);
  }
  const parts: string[] = [];
  if (view.FilterState && view.FilterState.trim()) {
    const parsed = parseMjFilterState(view.FilterState);
    if (!parsed) {
      return '1 = 0';
    }
    const compiled = CompileSafeInboxViewWhereClause(parsed, deniedReadFields);
    if (!compiled.Valid) {
      return '1 = 0';
    }
    if (compiled.WhereClause !== `DeletionState = 'Active'`) {
      parts.push(`(${compiled.WhereClause})`);
    }
  }
  const rawWhere = (view.WhereClause ?? '').trim();
  const rawSmartWhere = (view.SmartFilterWhereClause ?? '').trim();
  const isBenignDefaultWhere =
    !rawWhere || /^deletionstate\s*=\s*'active'$/i.test(rawWhere);
  const hasExplicitFilterState = Boolean(view.FilterState && view.FilterState.trim());
  if (!hasExplicitFilterState && !isBenignDefaultWhere) {
    if (!view.SmartFilterEnabled) {
      return '1 = 0';
    }
    if (!rawSmartWhere || rawWhere.toLowerCase() !== rawSmartWhere.toLowerCase()) {
      return '1 = 0';
    }
  }
  if (view.SmartFilterEnabled) {
    const smartCompiled = CompileInboxSmartFilterPrompt(view.SmartFilterPrompt, deniedReadFields);
    if (!smartCompiled.Valid) {
      return '1 = 0';
    }
    parts.push(`(${smartCompiled.WhereClause})`);
  }
  if (parts.length === 0) {
    if (!hasExplicitFilterState) {
      return '1 = 0';
    }
    return `DeletionState = 'Active'`;
  }
  return parts.length === 1 ? parts[0]! : parts.join(' AND ');
}

/**
 * Creates or updates a user-owned custom `MJ: User Views` record strictly on `MJ: Inbox Threads`.
 * Refuses modifying system-shared standard views or another user's view.
 */
export async function SaveInboxUserView(
  provider: IMetadataProvider,
  user: UserInfo,
  input: SaveInboxUserViewInput,
): Promise<{ Success: boolean; View?: InboxUserViewSummary; ErrorMessage?: string }> {
  const threadsEntity = provider.EntityByName(INBOX_THREADS_ENTITY);
  if (!threadsEntity || !provider.EntityByName(USER_VIEWS_ENTITY)) {
    return { Success: false, ErrorMessage: 'MJ: User Views or MJ: Inbox Threads entity metadata unavailable.' };
  }
  const cleanName = input.Name?.trim() ?? '';
  if (!cleanName) {
    return { Success: false, ErrorMessage: 'View Name is required.' };
  }

  let viewEntity: MJUserViewEntity;
  if (input.ID && input.ID.trim()) {
    const resolved = await ResolveInboxUserViewEntity(provider, user, input.ID);
    if (!resolved) {
      return { Success: false, ErrorMessage: 'Custom Inbox view not found.' };
    }
    if (resolved.Summary.IsStandard || !UUIDsEqual(resolved.View.UserID, user.ID)) {
      return { Success: false, ErrorMessage: 'Cannot edit a standard shared view or another user view.' };
    }
    viewEntity = resolved.View;
  } else {
    viewEntity = await provider.GetEntityObject<MJUserViewEntity>(USER_VIEWS_ENTITY, user);
    viewEntity.EntityID = threadsEntity.ID;
    viewEntity.UserID = user.ID;
    viewEntity.IsShared = false;
    viewEntity.IsDefault = false;
  }

  const deniedReadFields = threadsEntity.EffectiveReadFieldSecurityApplies
    ? threadsEntity.GetEffectiveDeniedReadFields(user)
    : new Set<string>();

  const existingHasUnstructuredWhere =
    Boolean(input.ID && input.ID.trim()) &&
    hasNonTrivialUnstructuredWhereClause(
      viewEntity.FilterState,
      viewEntity.WhereClause,
      Boolean(viewEntity.SmartFilterEnabled),
      viewEntity.SmartFilterPrompt,
      viewEntity.SmartFilterWhereClause,
    );
  const hasFilterSpec = input.FilterSpec !== undefined && input.FilterSpec !== null;
  const hasExplicitStructuredRules = Boolean(
    input.FilterSpec && Array.isArray(input.FilterSpec.Filters) && input.FilterSpec.Filters.length > 0,
  );
  if (existingHasUnstructuredWhere && !input.ReplaceUnstructuredFilter) {
    // R2-M5: Never let an edit that omits rules (or toggles Smart Filter) silently erase a legacy custom SQL predicate!
    return {
      Success: false,
      ErrorMessage:
        'This view has a legacy custom SQL WhereClause without structured FilterState rules. Explicitly set ReplaceUnstructuredFilter: true to overwrite it (R2-M5).',
    };
  }
  if (!hasFilterSpec && !input.SmartFilterEnabled) {
    return {
      Success: false,
      ErrorMessage: 'A valid structured FilterSpec ({ Logic, Filters }) or an enabled SmartFilterPrompt is required (R2-M5).',
    };
  }
  if (existingHasUnstructuredWhere && input.ReplaceUnstructuredFilter && !hasExplicitStructuredRules && !input.SmartFilterEnabled) {
    return {
      Success: false,
      ErrorMessage: 'Replacing a legacy unstructured filter requires at least one structured filter rule or an enabled SmartFilterPrompt (R2-M5).',
    };
  }
  let effectiveWhereClause = `DeletionState = 'Active'`;
  let smartCompiledWhere: string | null = null;
  if (hasFilterSpec) {
    const compiledFilter = CompileSafeInboxViewWhereClause(input.FilterSpec, deniedReadFields);
    if (!compiledFilter.Valid) {
      return { Success: false, ErrorMessage: compiledFilter.ErrorMessage ?? 'Invalid Inbox view filter specification.' };
    }
    effectiveWhereClause = compiledFilter.WhereClause;
  }
  if (input.SmartFilterEnabled) {
    const smartCompiled = CompileInboxSmartFilterPrompt(input.SmartFilterPrompt, deniedReadFields);
    if (!smartCompiled.Valid) {
      return { Success: false, ErrorMessage: smartCompiled.ErrorMessage ?? 'Unsupported Smart Filter prompt.' };
    }
    smartCompiledWhere = smartCompiled.WhereClause;
    effectiveWhereClause =
      effectiveWhereClause === `DeletionState = 'Active'`
        ? smartCompiled.WhereClause
        : `(${effectiveWhereClause}) AND (${smartCompiled.WhereClause})`;
  }
  const whereClause = effectiveWhereClause;
  const filterStatePayload = input.FilterSpec
    ? {
        logic: input.FilterSpec.Logic === 'or' ? 'or' : 'and',
        filters: input.FilterSpec.Filters.map((r) => ({
          field: findAllowlistedFieldName(r.Field) ?? r.Field,
          operator: r.Operator,
          value: r.Value,
        })),
      }
    : { logic: 'and', filters: [{ field: 'DeletionState', operator: 'eq', value: 'Active' }] };

  const sortItems = (input.SortItems ?? [])
    .map((s) => {
      const canonical = findAllowlistedFieldName(s.Field);
      if (!canonical || deniedReadFields.has(canonical.toLowerCase())) return null;
      return { field: canonical, direction: s.Direction === 'asc' ? 'asc' : 'desc' };
    })
    .filter((s): s is { field: string; direction: 'asc' | 'desc' } => s !== null);

  viewEntity.Name = cleanName;
  viewEntity.Description = input.Description?.trim() || null;
  viewEntity.FilterState = JSON.stringify(filterStatePayload);
  viewEntity.WhereClause = whereClause;
  viewEntity.CustomWhereClause = false;
  viewEntity.CustomFilterState = false;
  viewEntity.SmartFilterEnabled = Boolean(input.SmartFilterEnabled && input.SmartFilterPrompt?.trim());
  viewEntity.SmartFilterPrompt = input.SmartFilterPrompt?.trim() || null;
  viewEntity.SmartFilterWhereClause = smartCompiledWhere;
  viewEntity.SortState = JSON.stringify(
    sortItems.length > 0 ? sortItems : [{ field: 'LastMessageAt', direction: 'desc' }],
  );
  const existingDisplayMeta = parseInboxViewMeta(viewEntity.DisplayState);
  viewEntity.DisplayState = JSON.stringify({
    defaultMode: 'inbox-native',
    inboxStandardView: false,
    inboxCustomView: true,
    hasSentOnly: Boolean(existingDisplayMeta?.hasSentOnly),
  });

  const saved = await viewEntity.Save();
  if (!saved) {
    return {
      Success: false,
      ErrorMessage: viewEntity.LatestResult?.CompleteMessage ?? 'Failed to save custom Inbox view.',
    };
  }
  return { Success: true, View: mapUserViewToSummary(viewEntity, user.ID) };
}

/**
 * Deletes a user-owned custom `MJ: User Views` record. Refuses deleting standard shared views
 * or another user's view.
 */
export async function DeleteInboxUserView(
  provider: IMetadataProvider,
  user: UserInfo,
  userViewId: string,
): Promise<{ Success: boolean; ErrorMessage?: string }> {
  const resolved = await ResolveInboxUserViewEntity(provider, user, userViewId);
  if (!resolved) {
    return { Success: false, ErrorMessage: 'Custom Inbox view not found.' };
  }
  if (resolved.Summary.IsStandard || !UUIDsEqual(resolved.View.UserID, user.ID)) {
    return { Success: false, ErrorMessage: 'Cannot delete a standard shared view or another user view.' };
  }
  const deleted = await resolved.View.Delete();
  if (!deleted) {
    return {
      Success: false,
      ErrorMessage: resolved.View.LatestResult?.CompleteMessage ?? 'Failed to delete custom Inbox view.',
    };
  }
  return { Success: true };
}

function detectStandardViewKey(
  view: Pick<MJUserViewEntity, 'ID' | 'DisplayState' | 'IsShared'>,
): InboxStandardViewKey | null {
  const byId = view.ID ? STANDARD_INBOX_VIEW_ID_TO_KEY.get(view.ID.trim().toLowerCase()) : undefined;
  if (byId) {
    return byId;
  }
  const displayMeta = parseInboxViewMeta(view.DisplayState);
  // Custom view marker ALWAYS takes strict precedence over any standard inference (R1-M6).
  if (displayMeta?.inboxCustomView === true || !view.IsShared) {
    return null;
  }
  if (
    displayMeta?.inboxStandardView === true &&
    typeof displayMeta.inboxStandardViewKey === 'string' &&
    STANDARD_VIEW_KEYS.has(displayMeta.inboxStandardViewKey)
  ) {
    return displayMeta.inboxStandardViewKey as InboxStandardViewKey;
  }
  return null;
}

function mapUserViewToSummary(view: MJUserViewEntity, callerUserId: string): InboxUserViewSummary {
  const displayMeta = parseInboxViewMeta(view.DisplayState);
  const standardKey = detectStandardViewKey(view);
  const isStandard = standardKey !== null;
  const isCustom = !isStandard;
  const hasSentOnly = Boolean(displayMeta?.hasSentOnly) || standardKey === 'sent';
  const isOwner = Boolean(view.UserID && UUIDsEqual(view.UserID, callerUserId));

  return {
    ID: view.ID,
    Name: view.Name,
    Description: view.Description ?? null,
    IsStandard: isStandard,
    StandardViewKey: standardKey,
    IsCustom: isCustom,
    IsShared: Boolean(view.IsShared),
    IsDefault: Boolean(view.IsDefault),
    HasSentOnly: hasSentOnly,
    HasAttachmentsOnly: standardKey === 'attachments',
    SmartFilterEnabled: Boolean(view.SmartFilterEnabled),
    SmartFilterPrompt: view.SmartFilterPrompt ?? null,
    FilterStateJSON: view.FilterState ?? null,
    WhereClause: view.WhereClause ?? null,
    SortStateJSON: view.SortState ?? null,
    OwnerUserID: view.UserID,
    CanEdit: isCustom && isOwner,
    HasUnstructuredWhereClause: isCustom && hasNonTrivialUnstructuredWhereClause(view.FilterState, view.WhereClause, Boolean(view.SmartFilterEnabled), view.SmartFilterPrompt, view.SmartFilterWhereClause),
  };
}

function parseInboxViewMeta(
  raw: string | null | undefined,
): {
  inboxStandardView?: boolean;
  inboxStandardViewKey?: string;
  inboxCustomView?: boolean;
  hasSentOnly?: boolean;
} | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as {
      inboxStandardView?: boolean;
      inboxStandardViewKey?: string;
      inboxCustomView?: boolean;
      hasSentOnly?: boolean;
    };
  } catch {
    return null;
  }
}

function parseMjFilterState(raw: string): InboxUserViewFilterSpec | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const rawLogic = typeof obj['logic'] === 'string'
      ? obj['logic']
      : typeof obj['Logic'] === 'string'
        ? obj['Logic']
        : 'and';
    const logic: 'and' | 'or' = rawLogic.trim().toLowerCase() === 'or' ? 'or' : 'and';
    const rawFilters = Array.isArray(obj['filters'])
      ? obj['filters']
      : Array.isArray(obj['Filters'])
        ? obj['Filters']
        : null;
    if (!rawFilters) return null;
    const filters: InboxUserViewFilterRule[] = [];
    for (const item of rawFilters) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const r = item as Record<string, unknown>;
      const field = typeof r['field'] === 'string' ? r['field'] : typeof r['Field'] === 'string' ? r['Field'] : '';
      const rawOp = typeof r['operator'] === 'string' ? r['operator'] : typeof r['Operator'] === 'string' ? r['Operator'] : '';
      const op = rawOp.trim().toLowerCase() as InboxUserViewFilterOperator;
      const val = 'value' in r ? r['value'] : r['Value'];
      if (!field || (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean')) {
        return null;
      }
      filters.push({ Field: field, Operator: op, Value: val });
    }
    return { Logic: logic, Filters: filters };
  } catch {
    return null;
  }
}

function findAllowlistedFieldName(rawField: string): string | null {
  const lower = rawField?.trim().toLowerCase();
  if (!lower) return null;
  const alias = FIELD_ALIASES.get(lower);
  if (alias) return alias;
  for (const key of INBOX_USER_VIEW_ALLOWED_FIELDS.keys()) {
    if (key.toLowerCase() === lower) {
      return key;
    }
  }
  return null;
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/([\\%_\[])/g, '\\$1');
}

function compileSingleFilterRule(
  field: string,
  fieldType: 'string' | 'enum' | 'boolean' | 'number' | 'date',
  operator: InboxUserViewFilterOperator,
  value: string | number | boolean,
): { Valid: boolean; Clause?: string; ErrorMessage?: string } {
  if (fieldType === 'boolean') {
    if (operator !== 'eq' && operator !== 'neq') {
      return { Valid: false, ErrorMessage: `Operator '${operator}' is not supported for boolean field '${field}'.` };
    }
    const rawStr = String(value).trim().toLowerCase();
    if (value !== true && value !== false && value !== 1 && value !== 0 && rawStr !== 'true' && rawStr !== 'false' && rawStr !== '1' && rawStr !== '0') {
      return { Valid: false, ErrorMessage: `Invalid boolean value '${String(value)}' for field '${field}'.` };
    }
    const bit = value === true || value === 1 || rawStr === 'true' || rawStr === '1' ? 1 : 0;
    return { Valid: true, Clause: operator === 'neq' ? `${field} <> ${bit}` : `${field} = ${bit}` };
  }
  if (fieldType === 'number') {
    const num = Number(value);
    if (String(value).trim() === '' || !Number.isFinite(num)) {
      return { Valid: false, ErrorMessage: `Invalid numeric value '${String(value)}' for field '${field}'.` };
    }
    switch (operator) {
      case 'eq': return { Valid: true, Clause: `${field} = ${num}` };
      case 'neq': return { Valid: true, Clause: `${field} <> ${num}` };
      case 'gt': return { Valid: true, Clause: `${field} > ${num}` };
      case 'lt': return { Valid: true, Clause: `${field} < ${num}` };
      default:
        return { Valid: false, ErrorMessage: `Operator '${operator}' is not supported for numeric field '${field}'.` };
    }
  }
  if (fieldType === 'date') {
    const str = String(value).trim();
    if (!str || Number.isNaN(Date.parse(str))) {
      return { Valid: false, ErrorMessage: `Invalid date value '${str}' for field '${field}'.` };
    }
    const escaped = EscapeSQLString(str);
    switch (operator) {
      case 'eq': return { Valid: true, Clause: `${field} = '${escaped}'` };
      case 'neq': return { Valid: true, Clause: `${field} <> '${escaped}'` };
      case 'gt': return { Valid: true, Clause: `${field} > '${escaped}'` };
      case 'lt': return { Valid: true, Clause: `${field} < '${escaped}'` };
      default:
        return { Valid: false, ErrorMessage: `Operator '${operator}' is not supported for date field '${field}'.` };
    }
  }
  const str = String(value).trim();
  if (!str) {
    return { Valid: false, ErrorMessage: `Filter value is required for field '${field}'.` };
  }
  if (fieldType === 'enum') {
    const escaped = EscapeSQLString(str);
    if (operator === 'eq') return { Valid: true, Clause: `${field} = '${escaped}'` };
    if (operator === 'neq') return { Valid: true, Clause: `${field} <> '${escaped}'` };
    return { Valid: false, ErrorMessage: `Operator '${operator}' is not supported for enum field '${field}'.` };
  }
  const escapedEq = EscapeSQLString(str);
  const escapedLike = EscapeSQLString(escapeSqlLikePattern(str));
  switch (operator) {
    case 'eq': return { Valid: true, Clause: `${field} = '${escapedEq}'` };
    case 'neq': return { Valid: true, Clause: `${field} <> '${escapedEq}'` };
    case 'contains': return { Valid: true, Clause: `LOWER(${field}) LIKE LOWER('%${escapedLike}%') ESCAPE '\\'` };
    case 'startswith': return { Valid: true, Clause: `LOWER(${field}) LIKE LOWER('${escapedLike}%') ESCAPE '\\'` };
    default:
      return { Valid: false, ErrorMessage: `Operator '${operator}' is not supported for text field '${field}'.` };
  }
}
