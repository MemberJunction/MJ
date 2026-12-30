/**
 * Provider-scoped Smart Recipient Autocomplete engine for Unified Inbox.
 *
 * Strictly enforces:
 * - Caller ownership/grant verification on `AccountID` (caller passes verified account + driver).
 * - User-keyed short-lived cache via `UserScopedCacheKey` (skips cache when key is `null`).
 * - Zero SQL injection (`EscapeSQLString` + `LIKE` wildcard escaping with `ESCAPE '\'`).
 * - RLS + FLS enforcement by passing `contextUser` to every `RunView` call.
 * - Aggregates and ranks: (1) recent frequent correspondents from caller's synced messages on
 *   that account, (2) provider directory search (e.g. Microsoft Graph `/me/people` & `/users`),
 *   and (3) MJ Core `MJ: Users` / `MJ: Employees` / `Contacts` / `People`.
 */

import { EscapeSQLString, MJLruCache, UserScopedCacheKey } from '@memberjunction/global';
import {
  ProjectEntityValueRowsForUser,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type {
  MJEmployeeEntity,
  MJInboxAccountEntity,
  MJUserEntity,
} from '@memberjunction/core-entities';
import {
  IsAddressExternal,
  RankAndMergeRecipientCandidates,
  type InboxRecipientCandidate,
} from '@memberjunction/inbox-core';
import type {
  BaseInboxChannelProvider,
  InboxChannelProviderContext,
  InboxDirectoryRecipientResult,
} from '../registries/base-channel-provider.js';

/** Default maximum number of ranked recipient candidates returned per search request. */
const DEFAULT_RECIPIENT_SEARCH_LIMIT = 12; // compact autocomplete dropdown ceiling

/** Upper bound on requested recipient search results to prevent oversized responses. */
const MAX_RECIPIENT_SEARCH_LIMIT = 25; // bounds per-request fan-out and wire payload

/** Maximum character length accepted for an autocomplete query string. */
const MAX_RECIPIENT_SEARCH_QUERY_LENGTH = 120; // prevents abusive search predicates

/** Maximum recent synced messages scanned on the selected account to score frequent correspondents. */
const RECENT_CORRESPONDENT_MESSAGE_SCAN_LIMIT = 250; // captures recent active contacts in one fast indexed read

/** Maximum rows fetched per MJ directory entity (`MJ: Users`, `MJ: Employees`, `Contacts`, `People`). */
const MJ_DIRECTORY_ENTITY_FETCH_LIMIT = 15; // keeps interactive autocomplete queries sub-100ms

/** Per-user autocomplete cache TTL (60 seconds). */
const RECIPIENT_SEARCH_CACHE_TTL_MS = 60_000; // smooths rapid keystroke/backspacing without serving stale directories

/** Bounded cache capacity for short-lived per-user recipient search entries. */
const RECIPIENT_SEARCH_CACHE_MAX_ENTRIES = 500; // caps RAM across concurrent users; entries also expire after 60s TTL

/** Request parameters for {@link SearchInboxRecipients}. */
export interface InboxSearchRecipientsParams {
  Provider: IMetadataProvider;
  User: UserInfo;
  Account: MJInboxAccountEntity;
  Driver: BaseInboxChannelProvider | null;
  ChannelContext: InboxChannelProviderContext | null;
  InternalDomains: ReadonlyArray<string>;
  Query: string;
  Limit?: number;
}

/** Result returned by {@link SearchInboxRecipients}. */
export interface InboxSearchRecipientsResult {
  Success: boolean;
  Candidates: InboxRecipientCandidate[];
  ErrorMessage?: string;
}

interface RecentMessageScanRow {
  SenderName?: string | null;
  SenderAddress?: string | null;
  RecipientsJSON?: string | null;
  ReceivedAt?: Date | string | null;
  SentAt?: Date | string | null;
}

interface CorrespondentTally {
  Name: string;
  Address: string;
  Frequency: number;
  LastInteractionMs: number;
}

const recipientSearchCache = new MJLruCache<string, InboxRecipientCandidate[]>({
  maxSize: RECIPIENT_SEARCH_CACHE_MAX_ENTRIES,
  ttlMs: RECIPIENT_SEARCH_CACHE_TTL_MS,
});

/** Clear the in-memory per-user recipient search cache (used in tests and grant-revocation flows). */
export function ClearInboxRecipientSearchCache(): void {
  recipientSearchCache.Clear();
}

/**
 * Sanitize a user-typed autocomplete query string: strips control characters/null bytes,
 * trims whitespace, and caps length.
 */
export function SanitizeRecipientSearchQuery(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_RECIPIENT_SEARCH_QUERY_LENGTH);
}

/**
 * Escape a string for safe inclusion inside a SQL `LIKE '%...%' ESCAPE '\'` literal.
 * Doubles single quotes via `EscapeSQLString` and escapes `%`, `_`, `[`, and `\`.
 */
export function EscapeSqlLikePatternValue(raw: string): string {
  const escapedWildcards = raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
  return EscapeSQLString(escapedWildcards);
}

/**
 * Aggregate and rank provider-scoped recipient candidates from:
 * 1. Recent frequent correspondents on `Account.ID` (`Source: 'Recent'`),
 * 2. Provider directory search (`driver.SearchDirectoryRecipients`, `Source: 'Directory'`),
 * 3. MJ Core `MJ: Users` / `MJ: Employees` / `Contacts` / `People` (`Source: 'Directory'`),
 * strictly scoped to `User` RLS/FLS and cached per-user via `UserScopedCacheKey`.
 */
export async function SearchInboxRecipients(
  params: InboxSearchRecipientsParams,
): Promise<InboxSearchRecipientsResult> {
  const sanitizedQuery = SanitizeRecipientSearchQuery(params.Query);
  const effectiveLimit = clampRecipientLimit(params.Limit);
  const accountAddress = (params.Account.AddressOrHandle ?? params.User.Email ?? '').trim();
  const cacheKey = UserScopedCacheKey(
    params.User.ID,
    'inbox-recipients',
    params.Account.ID.trim().toLowerCase(),
    sanitizedQuery.toLowerCase(),
    String(effectiveLimit),
  );
  if (cacheKey) {
    const cached = recipientSearchCache.Get(cacheKey);
    if (cached) {
      return {
        Success: true,
        Candidates: cached.map((c) => ({ ...c })),
      };
    }
  }

  const [recentCandidates, providerDirectoryCandidates, mjDirectoryCandidates] = await Promise.all([
    loadRecentAccountCorrespondents(
      params.Provider,
      params.User,
      params.Account.ID,
      accountAddress,
      params.InternalDomains,
    ),
    loadProviderDirectoryCandidates(
      params.Driver,
      params.ChannelContext,
      sanitizedQuery,
      effectiveLimit,
      accountAddress,
      params.InternalDomains,
    ),
    sanitizedQuery.length > 0
      ? loadMjCoreDirectoryCandidates(
          params.Provider,
          params.User,
          sanitizedQuery,
          accountAddress,
          params.InternalDomains,
        )
      : Promise.resolve([]),
  ]);

  const ranked = RankAndMergeRecipientCandidates(
    [...providerDirectoryCandidates, ...mjDirectoryCandidates],
    recentCandidates,
    sanitizedQuery,
    accountAddress ? [accountAddress] : [],
    effectiveLimit,
  );

  if (cacheKey) {
    recipientSearchCache.Set(
      cacheKey,
      ranked.map((c) => ({ ...c })),
    );
  }

  return {
    Success: true,
    Candidates: ranked,
  };
}

function clampRecipientLimit(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_RECIPIENT_SEARCH_LIMIT;
  }
  return Math.max(1, Math.min(MAX_RECIPIENT_SEARCH_LIMIT, Math.floor(raw)));
}

function canReadEntitySafely(provider: IMetadataProvider, user: UserInfo, entityName: string): boolean {
  const entity = provider.EntityByName(entityName);
  if (!entity) return false;
  const perms = entity.GetUserPermisions(user);
  return Boolean(perms?.CanRead);
}

async function loadRecentAccountCorrespondents(
  provider: IMetadataProvider,
  user: UserInfo,
  accountId: string,
  selfAddress: string,
  internalDomains: ReadonlyArray<string>,
): Promise<InboxRecipientCandidate[]> {
  if (!canReadEntitySafely(provider, user, 'MJ: Inbox Messages')) {
    return [];
  }
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<RecentMessageScanRow>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['SenderName', 'SenderAddress', 'RecipientsJSON', 'ReceivedAt', 'SentAt'],
        ExtraFilter: `AccountID = '${EscapeSQLString(accountId)}'`,
        OrderBy: 'ReceivedAt DESC',
        MaxRows: RECENT_CORRESPONDENT_MESSAGE_SCAN_LIMIT,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
      return [];
    }
    const msgEntity = provider.EntityByName('MJ: Inbox Messages');
    const safeRows =
      (ProjectEntityValueRowsForUser(provider, msgEntity, res.Results, user) as RecentMessageScanRow[] | null) ??
      res.Results;
    return tallyCorrespondentsFromMessages(safeRows, selfAddress, internalDomains);
  } catch {
    return [];
  }
}

function tallyCorrespondentsFromMessages(
  rows: ReadonlyArray<RecentMessageScanRow>,
  selfAddress: string,
  internalDomains: ReadonlyArray<string>,
): InboxRecipientCandidate[] {
  const selfLower = selfAddress.trim().toLowerCase();
  const byAddr = new Map<string, CorrespondentTally>();

  const recordPerson = (rawName: string | null | undefined, rawAddr: string | null | undefined, tsMs: number): void => {
    const addr = (rawAddr ?? '').trim();
    const key = addr.toLowerCase();
    if (!key || !key.includes('@') || key === selfLower) {
      return;
    }
    const cleanName = (rawName ?? '').trim();
    const existing = byAddr.get(key);
    if (!existing) {
      byAddr.set(key, {
        Name: cleanName || addr,
        Address: addr,
        Frequency: 1,
        LastInteractionMs: tsMs,
      });
      return;
    }
    existing.Frequency += 1;
    if (tsMs > existing.LastInteractionMs) {
      existing.LastInteractionMs = tsMs;
    }
    if (
      cleanName &&
      cleanName.toLowerCase() !== key &&
      (existing.Name.toLowerCase() === key || !existing.Name)
    ) {
      existing.Name = cleanName;
    }
  };

  for (const row of rows) {
    const tsMs = parseRowTimestampMs(row.SentAt) ?? parseRowTimestampMs(row.ReceivedAt) ?? 0;
    recordPerson(row.SenderName, row.SenderAddress, tsMs);
    if (row.RecipientsJSON && row.RecipientsJSON.trim()) {
      try {
        const parsed: unknown = JSON.parse(row.RecipientsJSON);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as { Name?: unknown; Address?: unknown };
            recordPerson(
              typeof rec.Name === 'string' ? rec.Name : null,
              typeof rec.Address === 'string' ? rec.Address : null,
              tsMs,
            );
          }
        }
      } catch {
        // Ignore malformed RecipientsJSON entries cleanly.
      }
    }
  }

  const out: InboxRecipientCandidate[] = [];
  for (const tally of byAddr.values()) {
    out.push({
      ID: `recent:${tally.Address.toLowerCase()}`,
      Name: tally.Name,
      Address: tally.Address,
      IsExternal: IsAddressExternal(tally.Address, internalDomains, selfAddress),
      Source: 'Recent',
      Frequency: tally.Frequency,
      LastInteractionAt: tally.LastInteractionMs > 0 ? new Date(tally.LastInteractionMs).toISOString() : null,
    });
  }
  return out;
}

function parseRowTimestampMs(raw: Date | string | null | undefined): number | null {
  if (!raw) return null;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

async function loadProviderDirectoryCandidates(
  driver: BaseInboxChannelProvider | null,
  channelCtx: InboxChannelProviderContext | null,
  sanitizedQuery: string,
  limit: number,
  selfAddress: string,
  internalDomains: ReadonlyArray<string>,
): Promise<InboxRecipientCandidate[]> {
  if (!driver || !channelCtx || sanitizedQuery.length < 2) {
    return [];
  }
  if (typeof driver.SearchDirectoryRecipients !== 'function') {
    return [];
  }
  try {
    const rawResults: ReadonlyArray<InboxDirectoryRecipientResult> = await driver.SearchDirectoryRecipients(
      channelCtx,
      sanitizedQuery,
      limit,
    );
    return rawResults
      .filter((r) => typeof r.Address === 'string' && r.Address.trim().includes('@'))
      .map((r, idx): InboxRecipientCandidate => {
        const addr = r.Address.trim();
        return {
          ID: r.ID?.trim() || `dir:${addr.toLowerCase()}:${idx}`,
          Name: r.Name?.trim() || addr,
          Address: addr,
          Organization: r.Organization ?? null,
          IsExternal: IsAddressExternal(addr, internalDomains, selfAddress),
          Source: 'Directory',
        };
      });
  } catch {
    // Graceful soft-fail when offline, unconsented, or throttled.
    return [];
  }
}

async function loadMjCoreDirectoryCandidates(
  provider: IMetadataProvider,
  user: UserInfo,
  sanitizedQuery: string,
  selfAddress: string,
  internalDomains: ReadonlyArray<string>,
): Promise<InboxRecipientCandidate[]> {
  const likeTerm = EscapeSqlLikePatternValue(sanitizedQuery);
  const rv = RunView.FromMetadataProvider(provider);
  const out: InboxRecipientCandidate[] = [];

  if (canReadEntitySafely(provider, user, 'MJ: Users')) {
    try {
      const users = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>(
        {
          EntityName: 'MJ: Users',
          Fields: ['ID', 'Name', 'Email'],
          ExtraFilter: `IsActive = 1 AND (Name LIKE '%${likeTerm}%' ESCAPE '\\' OR Email LIKE '%${likeTerm}%' ESCAPE '\\')`,
          MaxRows: MJ_DIRECTORY_ENTITY_FETCH_LIMIT,
          ResultType: 'simple',
        },
        user,
      );
      if (users.Success && Array.isArray(users.Results)) {
        const userEntity = provider.EntityByName('MJ: Users');
        const safeUsers =
          (ProjectEntityValueRowsForUser(provider, userEntity, users.Results, user) as Array<
            Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>
          > | null) ?? users.Results;
        for (const u of safeUsers) {
          if (!u.Email?.trim()) continue;
          out.push({
            ID: `user:${u.ID}`,
            Name: u.Name?.trim() || u.Email.trim(),
            Address: u.Email.trim(),
            Organization: 'Directory',
            EntityName: 'MJ: Users',
            IsExternal: IsAddressExternal(u.Email, internalDomains, selfAddress),
            Source: 'Directory',
          });
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (canReadEntitySafely(provider, user, 'MJ: Employees')) {
    try {
      const emps = await rv.RunView<Pick<MJEmployeeEntity, 'ID' | 'FirstName' | 'LastName' | 'Email' | 'Title'>>(
        {
          EntityName: 'MJ: Employees',
          Fields: ['ID', 'FirstName', 'LastName', 'Email', 'Title'],
          ExtraFilter: `Active = 1 AND (FirstName LIKE '%${likeTerm}%' ESCAPE '\\' OR LastName LIKE '%${likeTerm}%' ESCAPE '\\' OR Email LIKE '%${likeTerm}%' ESCAPE '\\')`,
          MaxRows: MJ_DIRECTORY_ENTITY_FETCH_LIMIT,
          ResultType: 'simple',
        },
        user,
      );
      if (emps.Success && Array.isArray(emps.Results)) {
        const empEntity = provider.EntityByName('MJ: Employees');
        const safeEmps =
          (ProjectEntityValueRowsForUser(provider, empEntity, emps.Results, user) as Array<
            Pick<MJEmployeeEntity, 'ID' | 'FirstName' | 'LastName' | 'Email' | 'Title'>
          > | null) ?? emps.Results;
        for (const e of safeEmps) {
          if (!e.Email?.trim()) continue;
          const name = [e.FirstName, e.LastName].filter(Boolean).join(' ').trim() || e.Email.trim();
          out.push({
            ID: `emp:${e.ID}`,
            Name: name,
            Address: e.Email.trim(),
            Organization: e.Title?.trim() || 'Directory',
            EntityName: 'MJ: Employees',
            IsExternal: IsAddressExternal(e.Email, internalDomains, selfAddress),
            Source: 'Directory',
          });
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const contactEntityNames = ['MJ_BizApps_Common: People', 'People', 'Contacts'];
  for (const entityName of contactEntityNames) {
    const entity = provider.EntityByName(entityName);
    if (!entity || !entity.GetUserPermisions(user)?.CanRead) continue;
    const emailField = entity.Fields.find((f) => f.Name.toLowerCase() === 'email')?.Name;
    if (!emailField) continue;
    const nameField =
      entity.Fields.find((f) => f.Name === 'FullName' || f.Name === 'Name')?.Name ??
      entity.Fields.find((f) => f.Name === 'FirstName')?.Name;
    const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
    if (pkNames.length === 0) continue;
    const filterClauses = [`${emailField} LIKE '%${likeTerm}%' ESCAPE '\\'`];
    if (nameField) {
      filterClauses.push(`${nameField} LIKE '%${likeTerm}%' ESCAPE '\\'`);
    }
    try {
      const rows = await rv.RunView<Record<string, string | null>>(
        {
          EntityName: entity.Name,
          Fields: [...pkNames, emailField, ...(nameField ? [nameField] : [])],
          ExtraFilter: `(${filterClauses.join(' OR ')})`,
          MaxRows: MJ_DIRECTORY_ENTITY_FETCH_LIMIT,
          ResultType: 'simple',
        },
        user,
      );
      if (rows.Success && Array.isArray(rows.Results)) {
        const safeRows =
          (ProjectEntityValueRowsForUser(provider, entity, rows.Results, user) as Array<
            Record<string, string | null>
          > | null) ?? rows.Results;
        for (const row of safeRows) {
          const email = row[emailField]?.trim();
          const rowId = pkNames.map((k) => row[k] ?? '').filter(Boolean).join('|');
          if (!email || !rowId) continue;
          const displayName = (nameField && row[nameField]?.trim()) || email;
          out.push({
            ID: `${entity.Name}:${rowId}`,
            Name: displayName,
            Address: email,
            Organization: entity.DisplayNameOrName,
            EntityName: entity.Name,
            IsExternal: IsAddressExternal(email, internalDomains, selfAddress),
            Source: 'Directory',
          });
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  return out;
}
