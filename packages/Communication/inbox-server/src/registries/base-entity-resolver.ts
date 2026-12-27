import { EscapeSQLString, MJGlobal, RegisterClass, RequiresSubclass, UUIDsEqual } from '@memberjunction/global';
import {
  CompositeKey,
  ProjectEntityValuesForUser,
  RunView,
  type EntityInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import { CreateTextQuoteAnchor, type InboxRecipient, type TextQuoteAnchor } from '../crypto/inbox-crypto.js';
import type { InboxPrincipalContext } from './base-agent-extension.js';

/**
 * Candidate inline entity link returned by a {@link BaseInboxEntityResolver}.
 */
export interface InlineEntityLinkDraft {
  TargetEntityID: string;
  TargetEntityName: string;
  TargetRecordID: string;
  TargetDisplayName: string;
  /** `null` for participant-only matches that do not appear inside body text. */
  Anchor: TextQuoteAnchor | null;
  Confidence: number;
  ResolverDriverClass: string;
}

/**
 * Optional message sender metadata passed to entity resolvers alongside To/CC/BCC recipients
 * so `From` (`SenderAddress` + `SenderName`) is always included in entity resolution.
 */
export interface InboxResolverSender {
  SenderAddress?: string | null;
  SenderName?: string | null;
}

/**
 * Configuration describing a searchable entity for the built-in `DeterministicT0` resolver.
 */
export interface DeterministicEntityTarget {
  EntityName: string;
  DisplayField: string;
  CodeField?: string;
  /** Optional explicit email column for targeted batched `IN (...)` lookup. */
  EmailField?: string;
  /** Optional explicit domain/website column for targeted batched `IN (...)` lookup. */
  DomainField?: string;
  /** Optional query strategy override (`'Targeted'` uses `ExtraFilter` `IN (...)`, `'Scan'` uses batch-memoized keyset scan). */
  MatchMode?: 'Targeted' | 'Scan';
}

/**
 * Parse `DeterministicEntityTarget[]` from `MJ: Inbox Entity Resolvers.ConfigurationJSON`.
 * Returns `[]` when unset or malformed.
 */
export function ParseResolverTargets(configJson: string | null | undefined): DeterministicEntityTarget[] {
  if (!configJson || !configJson.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(configJson);
    if (!parsed || typeof parsed !== 'object' || !('Targets' in parsed)) {
      return [];
    }
    const rawTargets = (parsed as { Targets?: unknown }).Targets;
    if (!Array.isArray(rawTargets)) {
      return [];
    }
    const targets: DeterministicEntityTarget[] = [];
    for (const item of rawTargets) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (typeof obj.EntityName === 'string' && obj.EntityName.trim() && typeof obj.DisplayField === 'string' && obj.DisplayField.trim()) {
        const matchMode = obj.MatchMode === 'Targeted' || obj.MatchMode === 'Scan' ? obj.MatchMode : undefined;
        targets.push({
          EntityName: obj.EntityName.trim(),
          DisplayField: obj.DisplayField.trim(),
          CodeField: readNonEmptyString(obj.CodeField),
          EmailField: readNonEmptyString(obj.EmailField),
          DomainField: readNonEmptyString(obj.DomainField),
          ...(matchMode ? { MatchMode: matchMode } : {}),
        });
      }
    }
    return targets;
  } catch {
    return [];
  }
}

/**
 * Merge message `From` sender metadata (`SenderAddress`, `SenderName`) into a participant list
 * without mutating input entries, enriching existing entries if an address already appears.
 */
export function CollectResolverParticipants(
  participants: ReadonlyArray<InboxRecipient>,
  sender?: InboxResolverSender | null,
): InboxRecipient[] {
  const out: InboxRecipient[] = participants.map((p) => ({ ...p }));
  if (!sender) {
    return out;
  }
  const senderAddress = sender.SenderAddress?.trim() ?? '';
  const senderName = sender.SenderName?.trim() ?? '';
  if (!senderAddress && !senderName) {
    return out;
  }
  if (senderAddress) {
    const addrLower = senderAddress.toLowerCase();
    const existingIdx = out.findIndex((p) => p.Address.trim().toLowerCase() === addrLower);
    if (existingIdx >= 0) {
      if (!out[existingIdx]!.Name?.trim() && senderName && senderName.toLowerCase() !== addrLower) {
        out[existingIdx] = { ...out[existingIdx]!, Name: senderName };
      }
      return out;
    }
  }
  out.unshift({
    Address: senderAddress,
    ...(senderName ? { Name: senderName } : {}),
    IsExternal: false,
  });
  return out;
}

/**
 * Per-sync-run memoization cache for {@link DeterministicT0Resolver} entity lookups.
 * Scoped strictly to a single ingestion batch (never process-global) and keyed by
 * `(userId, entityId, fields, filter)` so live per-user RLS/FLS results are never shared across principals.
 */
export type DeterministicT0BatchCache = Map<string, ReadonlyArray<Record<string, unknown>>>;

/**
 * Axis 2 Plugin Base Class — Entity Link Resolvers.
 * Implementations MUST execute all entity lookups under `principal.ContextUser`
 * so zero entity highlights leak without live RLS/FLS read access.
 */
@RequiresSubclass()
export abstract class BaseInboxEntityResolver {
  public abstract readonly DriverClass: string;
  public abstract readonly RequiresAI: boolean;

  public abstract ResolveCandidates(
    provider: IMetadataProvider,
    principal: InboxPrincipalContext,
    canonicalText: string,
    secret: string,
    participants: ReadonlyArray<InboxRecipient>,
    targets?: ReadonlyArray<DeterministicEntityTarget>,
    batchCache?: DeterministicT0BatchCache,
    sender?: InboxResolverSender | null,
  ): Promise<InlineEntityLinkDraft[]>;
}

/**
 * Axis 2 Plugin Registry resolving `BaseInboxEntityResolver` subclasses via `ClassFactory`.
 */
export class InboxEntityResolverRegistry {
  private readonly driverCache = new Map<string, BaseInboxEntityResolver>();

  public ResolveDriver(driverClass: string): BaseInboxEntityResolver {
    const cached = this.driverCache.get(driverClass);
    if (cached) {
      return cached;
    }
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxEntityResolver>(
      BaseInboxEntityResolver,
      driverClass,
    );
    if (!instance) {
      throw new Error(`Inbox entity resolver driver '${driverClass}' is not registered.`);
    }
    this.driverCache.set(driverClass, instance);
    return instance;
  }
}

/** Default keyset page size when scanning DisplayField-only target entities in T0 matching. */
const T0_KEYSET_PAGE_SIZE = 500; // seeks through all rows without arbitrary 100-row truncation

/** Maximum number of literal values grouped into a single SQL `IN (...)` batch filter. */
const T0_IN_FILTER_BATCH_SIZE = 50; // keeps SQL IN clauses compact and index-friendly across MSSQL and PostgreSQL

/** Default minimum token length considered by the T0 body-text matcher. */
const DEFAULT_MIN_CODE_LENGTH = 3; // avoids matching 1-2 character noise tokens like "Al" or "Ed" in prose

/** Minimum normalized participant display-name length eligible for exact participant lookup. */
const MIN_PARTICIPANT_NAME_LENGTH = 2; // allows exact 2-character participant names like "Al" when matching From/To metadata

/** Confidence assigned when a record matches an explicit email/domain/participant address. */
const CONFIDENCE_EXACT_PARTICIPANT = 0.95;

/** Confidence assigned when a record matches a quoted name or identifier in body text. */
const CONFIDENCE_EXACT_TEXT = 0.9;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const BODY_EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const EMAIL_FIELD_NAME_RE = /email|e_mail|mailaddress/i;
const DOMAIN_FIELD_NAME_RE = /domain|website|hostname/i;
const SAFE_SQL_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const FREE_WEBMAIL_DOMAINS = new Set<string>([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'mail.com',
  'zoho.com',
  'fastmail.com',
]);

/** Normalize a display name or phrase by trimming, collapsing whitespace, and lowercasing. */
export function NormalizeMatchToken(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Extract the normalized lowercase domain from an email address, or `null` if invalid. */
export function ExtractEmailDomain(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  const domain = trimmed.slice(at + 1).replace(/\.+$/, '');
  return domain.includes('.') && !/\s/.test(domain) ? domain : null;
}

/** Normalize a domain or website URL (e.g. `https://www.Acme.com/path`) into bare lowercase `acme.com`. */
export function NormalizeDomainValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^https?:\/\//, '').replace(/^@/, '');
  const slashIdx = cleaned.indexOf('/');
  if (slashIdx >= 0) cleaned = cleaned.slice(0, slashIdx);
  const queryIdx = cleaned.indexOf('?');
  if (queryIdx >= 0) cleaned = cleaned.slice(0, queryIdx);
  const portIdx = cleaned.indexOf(':');
  if (portIdx >= 0) cleaned = cleaned.slice(0, portIdx);
  cleaned = cleaned.replace(/^www\./, '').replace(/\.+$/, '');
  return cleaned.includes('.') && !/\s/.test(cleaned) ? cleaned : null;
}

/** Return true for consumer webmail domains that should never trigger company-level domain linking. */
export function IsFreeEmailDomain(domain: string | null | undefined): boolean {
  if (!domain) return true;
  return FREE_WEBMAIL_DOMAINS.has(domain.trim().toLowerCase());
}

/**
 * Find the first case-insensitive, word-boundary-safe occurrence of `needle` inside `text`,
 * returning exact character offsets in `text` (preserving whitespace variations).
 */
export function FindWordBoundaryMatch(
  text: string,
  needle: string,
  minLength: number = DEFAULT_MIN_CODE_LENGTH,
): { start: number; end: number } | null {
  const collapsed = needle.trim().replace(/\s+/g, ' ');
  if (!text || collapsed.length < minLength) {
    return null;
  }
  const tokens = collapsed.split(' ').map(escapeRegexLiteral);
  const pattern = new RegExp(tokens.join('\\s+'), 'gi');
  const firstChar = collapsed[0] ?? '';
  const lastChar = collapsed[collapsed.length - 1] ?? '';
  const requireLeadingBoundary = WORD_CHAR_RE.test(firstChar);
  const requireTrailingBoundary = WORD_CHAR_RE.test(lastChar);

  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const leadingOk = !requireLeadingBoundary || start === 0 || !WORD_CHAR_RE.test(text[start - 1] ?? '');
    const trailingOk = !requireTrailingBoundary || end >= text.length || !WORD_CHAR_RE.test(text[end] ?? '');
    if (leadingOk && trailingOk) {
      return { start, end };
    }
    pattern.lastIndex = start + 1;
    match = pattern.exec(text);
  }
  return null;
}

interface ResolvedTargetFields {
  PrimaryKeyName: string;
  DisplayField: string;
  CodeField?: string;
  EmailField?: string;
  DomainField?: string;
  FieldsToSelect: string[];
  UseTargetedQuery: boolean;
}

interface ExtractedMessageLookupKeys {
  Emails: string[];
  Domains: string[];
  ParticipantNames: string[];
  AddressSet: Set<string>;
  DomainSet: Set<string>;
  NameSet: Set<string>;
}

/**
 * Built-in `$0` deterministic entity resolver using keyed HMAC-SHA-256 `TextQuoteAnchor`s,
 * targeted batched `ExtraFilter` `IN (...)` lookups for email/domain/participant entities,
 * word-boundary prose matching, and live RLS/FLS enforcement under `principal.ContextUser`.
 */
@RegisterClass(BaseInboxEntityResolver, 'DeterministicT0')
export class DeterministicT0Resolver extends BaseInboxEntityResolver {
  public readonly DriverClass = 'DeterministicT0';
  public readonly RequiresAI = false;

  public async ResolveCandidates(
    provider: IMetadataProvider,
    principal: InboxPrincipalContext,
    canonicalText: string,
    secret: string,
    participants: ReadonlyArray<InboxRecipient>,
    targets: ReadonlyArray<DeterministicEntityTarget> = [],
    batchCache?: DeterministicT0BatchCache,
    sender?: InboxResolverSender | null,
  ): Promise<InlineEntityLinkDraft[]> {
    if (principal.IsSystem !== false) {
      throw new Error('DeterministicT0Resolver requires a non-System principal context.');
    }

    const allParticipants = CollectResolverParticipants(participants, sender);
    const lookupKeys = extractMessageLookupKeys(allParticipants, canonicalText);
    const drafts: InlineEntityLinkDraft[] = [];
    const seen = new Set<string>();
    const rv = RunView.FromMetadataProvider(provider);

    for (const target of targets) {
      const entityInfo = provider.EntityByName(target.EntityName);
      if (!entityInfo || !entityInfo.FirstPrimaryKey) { // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
        continue;
      }
      const resolved = resolveAccessibleTargetFields(entityInfo, target, principal, canonicalText, lookupKeys);
      if (!resolved) {
        continue;
      }

      const rows = resolved.UseTargetedQuery
        ? await this.loadTargetRowsTargeted(provider, rv, principal, entityInfo, resolved, lookupKeys, batchCache)
        : await this.loadTargetRowsKeyset(provider, rv, principal, entityInfo, resolved.FieldsToSelect, batchCache);

      for (const row of rows) {
        const draft = this.matchRowToCandidate(entityInfo, resolved, row, canonicalText, secret, lookupKeys, seen);
        if (draft) {
          drafts.push(draft);
        }
      }
    }

    return drafts;
  }

  private matchRowToCandidate(
    entityInfo: EntityInfo,
    resolved: ResolvedTargetFields,
    row: Record<string, unknown>,
    canonicalText: string,
    secret: string,
    lookupKeys: ExtractedMessageLookupKeys,
    seen: Set<string>,
  ): InlineEntityLinkDraft | null {
    const recordId = String(row[resolved.PrimaryKeyName] ?? '').trim();
    const displayName = String(row[resolved.DisplayField] ?? '').trim();
    if (!recordId || !displayName) {
      return null;
    }
    const dedupKey = `${entityInfo.ID.toLowerCase()}:${recordId.toLowerCase()}`;
    if (seen.has(dedupKey)) {
      return null;
    }

    const codeValue = resolved.CodeField ? String(row[resolved.CodeField] ?? '').trim() : '';
    const emailValue = resolved.EmailField ? String(row[resolved.EmailField] ?? '').trim() : '';
    const domainValue = resolved.DomainField ? String(row[resolved.DomainField] ?? '').trim() : '';

    const participantMatch = rowMatchesParticipantKeys(displayName, codeValue, emailValue, domainValue, lookupKeys);
    const bodyMatch = findBodyMatchOffset(canonicalText, displayName, codeValue, emailValue);
    if (!bodyMatch && !participantMatch) {
      return null;
    }

    seen.add(dedupKey);
    return {
      TargetEntityID: entityInfo.ID,
      TargetEntityName: entityInfo.Name,
      TargetRecordID: recordId,
      TargetDisplayName: displayName,
      // Omit anchor for participant-only matches so unrelated opening body text is never highlighted.
      Anchor: bodyMatch ? CreateTextQuoteAnchor(canonicalText, bodyMatch.start, bodyMatch.end, secret) : null,
      Confidence: participantMatch && !bodyMatch ? CONFIDENCE_EXACT_PARTICIPANT : CONFIDENCE_EXACT_TEXT,
      ResolverDriverClass: this.DriverClass,
    };
  }

  private async loadTargetRowsTargeted(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: EntityInfo,
    resolved: ResolvedTargetFields,
    lookupKeys: ExtractedMessageLookupKeys,
    batchCache?: DeterministicT0BatchCache,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    const filters = buildTargetedExtraFilters(resolved, lookupKeys);
    if (filters.length === 0) {
      return [];
    }
    const collected: Record<string, unknown>[] = [];
    const seenRowIds = new Set<string>();

    for (const extraFilter of filters) {
      const cacheKey = `${principal.UserID.toLowerCase()}|${entityInfo.ID.toLowerCase()}|${resolved.FieldsToSelect.join(',')}|${extraFilter}`;
      const rows = await this.executeFilteredQuery(
        provider,
        rv,
        principal,
        entityInfo,
        resolved.FieldsToSelect,
        extraFilter,
        cacheKey,
        batchCache,
      );
      for (const row of rows) {
        const pk = String(row[resolved.PrimaryKeyName] ?? '').trim().toLowerCase();
        if (!pk || seenRowIds.has(pk)) continue;
        seenRowIds.add(pk);
        collected.push(row);
      }
    }
    return collected;
  }

  private async executeFilteredQuery(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: EntityInfo,
    fieldsToSelect: string[],
    extraFilter: string,
    cacheKey: string,
    batchCache?: DeterministicT0BatchCache,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    if (batchCache) {
      const cached = batchCache.get(cacheKey);
      if (cached) return cached;
    }
    const res = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: entityInfo.Name,
        Fields: fieldsToSelect,
        ExtraFilter: extraFilter,
        MaxRows: T0_KEYSET_PAGE_SIZE,
        ResultType: 'simple',
      },
      principal.ContextUser,
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
      if (batchCache && res.Success) {
        batchCache.set(cacheKey, []);
      }
      return [];
    }
    const projectedRows = projectRowsForPrincipal(provider, entityInfo, res.Results, principal);
    if (batchCache) {
      batchCache.set(cacheKey, projectedRows);
    }
    return projectedRows;
  }

  private async loadTargetRowsKeyset(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: EntityInfo,
    fieldsToSelect: string[],
    batchCache?: DeterministicT0BatchCache,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    const cacheKey = `${principal.UserID.toLowerCase()}|${entityInfo.ID.toLowerCase()}|${fieldsToSelect.join(',')}`;
    if (batchCache) {
      const cached = batchCache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const collected: Record<string, unknown>[] = [];
    let afterKey: CompositeKey | undefined;
    let keepPaging = true;

    while (keepPaging) {
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entityInfo.Name,
          Fields: fieldsToSelect,
          AfterKey: afterKey,
          MaxRows: T0_KEYSET_PAGE_SIZE,
          ResultType: 'simple',
        },
        principal.ContextUser,
      );
      if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        // Fail closed when the caller lacks read access, RLS blocks the entity, or table ends.
        break;
      }

      collected.push(...projectRowsForPrincipal(provider, entityInfo, res.Results, principal));

      if (res.Results.length < T0_KEYSET_PAGE_SIZE) {
        keepPaging = false;
      } else {
        const lastRow = res.Results[res.Results.length - 1];
        const nextKey = CompositeKey.FromEntityRecord(entityInfo, lastRow);
        if (!nextKey || nextKey.KeyValuePairs.length === 0) {
          keepPaging = false;
        } else {
          afterKey = nextKey;
        }
      }
    }

    if (batchCache) {
      batchCache.set(cacheKey, collected);
    }
    return collected;
  }

  /**
   * Perform a live principal-scoped RLS/FLS check for a single record hovercard or link target.
   * Uses `CompositeKey.FromURLSegment` for platform-neutral single & composite key filters,
   * and fails closed on denied access or missing allowlist fields (projects only name field).
   */
  public async VerifyLiveRecordAccess(
    provider: IMetadataProvider,
    principal: InboxPrincipalContext,
    targetEntityId: string,
    targetRecordId: string,
  ): Promise<{
    Allowed: boolean;
    EntityName?: string;
    DisplayName?: string;
    ResolvedName?: string | null;
    Fields?: Record<string, unknown>;
    Reason?: string;
  }> {
    if (principal.IsSystem !== false) {
      return { Allowed: false, Reason: 'VerifyLiveRecordAccess requires a non-System principal context.' };
    }
    const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, targetEntityId));
    if (!entityInfo) {
      return { Allowed: false, Reason: 'Target entity not found.' };
    }
    if (!targetRecordId || !targetRecordId.trim()) {
      return { Allowed: false, EntityName: entityInfo.Name, Reason: 'Target record ID is required.' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    let whereClause: string;
    try {
      const key = CompositeKey.FromURLSegment(entityInfo, targetRecordId.trim());
      whereClause = key.ToWhereClause();
    } catch {
      return { Allowed: false, EntityName: entityInfo.Name, Reason: 'Invalid target record key format.' };
    }

    const res = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: entityInfo.Name,
        ExtraFilter: whereClause,
        MaxRows: 1,
        ResultType: 'simple',
      },
      principal.ContextUser,
    );

    if (!res.Success) {
      return { Allowed: false, EntityName: entityInfo.Name, Reason: res.ErrorMessage || 'Access denied.' };
    }
    if (!res.Results || res.Results.length === 0) {
      return { Allowed: false, EntityName: entityInfo.Name, Reason: 'Record not accessible under caller RLS.' };
    }

    const rawRow = res.Results[0];
    const row = entityInfo.FieldLevelSecurityApplies
      ? (ProjectEntityValuesForUser(provider, entityInfo, rawRow, principal.ContextUser) ?? rawRow)
      : rawRow;
    const deniedReadFields = entityInfo.FieldLevelSecurityApplies
      ? entityInfo.GetDeniedReadFields(principal.ContextUser)
      : new Set<string>();
    const nameFieldName = entityInfo.NameField?.Name ?? null;
    const canReadNameField =
      Boolean(nameFieldName) &&
      !deniedReadFields.has(nameFieldName!.toLowerCase()) &&
      nameFieldName! in row;
    const rawName = canReadNameField ? row[nameFieldName!] : undefined;
    const resolvedName =
      rawName !== null && rawName !== undefined && String(rawName).trim()
        ? String(rawName).trim()
        : null;
    const displayName = resolvedName ?? targetRecordId;
    const allowlistedFields = entityInfo.Fields
      .filter(
        (f) =>
          (f.IncludeInUserSearchAPI || f.IsNameField) &&
          !deniedReadFields.has(f.Name.toLowerCase()),
      )
      .map((f) => f.Name);

    return {
      Allowed: true,
      EntityName: entityInfo.Name,
      DisplayName: displayName,
      ResolvedName: resolvedName,
      Fields: projectHovercardFields(row, allowlistedFields, canReadNameField ? nameFieldName : null),
    };
  }
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveValidatedFieldName(
  entityInfo: EntityInfo,
  candidateField: string | undefined,
  deniedReadFields: ReadonlySet<string>,
): string | undefined {
  if (!candidateField) return undefined;
  const trimmed = candidateField.trim();
  if (!trimmed || deniedReadFields.has(trimmed.toLowerCase())) return undefined;
  const metaField = entityInfo.Fields?.find((f) => f.Name.toLowerCase() === trimmed.toLowerCase());
  const canonical = metaField ? metaField.Name : trimmed;
  return SAFE_SQL_FIELD_RE.test(canonical) ? canonical : undefined;
}

function resolveAccessibleTargetFields(
  entityInfo: EntityInfo,
  target: DeterministicEntityTarget,
  principal: InboxPrincipalContext,
  canonicalText: string,
  lookupKeys: ExtractedMessageLookupKeys,
): ResolvedTargetFields | null {
  const pkName = entityInfo.FirstPrimaryKey?.Name; // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
  if (!pkName) return null;
  const deniedReadFields = entityInfo.FieldLevelSecurityApplies
    ? entityInfo.GetDeniedReadFields(principal.ContextUser)
    : new Set<string>();
  const displayField = resolveValidatedFieldName(entityInfo, target.DisplayField, deniedReadFields);
  if (!displayField) {
    // Fail closed when the caller cannot read the configured DisplayField under FLS.
    return null;
  }
  const codeField = resolveValidatedFieldName(entityInfo, target.CodeField, deniedReadFields);
  const explicitEmailField = resolveValidatedFieldName(entityInfo, target.EmailField, deniedReadFields);
  const explicitDomainField = resolveValidatedFieldName(entityInfo, target.DomainField, deniedReadFields);
  const emailField = explicitEmailField ?? (codeField && EMAIL_FIELD_NAME_RE.test(codeField) ? codeField : undefined);
  const domainField = explicitDomainField ?? (codeField && DOMAIN_FIELD_NAME_RE.test(codeField) ? codeField : undefined);

  const fieldsSet = new Set<string>([pkName, displayField]);
  if (codeField) fieldsSet.add(codeField);
  if (emailField) fieldsSet.add(emailField);
  if (domainField) fieldsSet.add(domainField);

  const hasTargetedKeys = Boolean(emailField || domainField);
  const isParticipantOnlyMessage = !canonicalText.trim() && lookupKeys.ParticipantNames.length > 0;
  const useTargetedQuery =
    target.MatchMode === 'Targeted'
      ? true
      : target.MatchMode === 'Scan'
        ? false
        : hasTargetedKeys || isParticipantOnlyMessage;

  return {
    PrimaryKeyName: pkName,
    DisplayField: displayField,
    CodeField: codeField,
    EmailField: emailField,
    DomainField: domainField,
    FieldsToSelect: [...fieldsSet],
    UseTargetedQuery: useTargetedQuery,
  };
}

function extractMessageLookupKeys(
  participants: ReadonlyArray<InboxRecipient>,
  canonicalText: string,
): ExtractedMessageLookupKeys {
  const emailSet = new Set<string>();
  const domainSet = new Set<string>();
  const nameSet = new Set<string>();

  const addEmail = (raw: string | null | undefined): void => {
    const cleaned = raw?.trim().toLowerCase() ?? '';
    if (!cleaned || !cleaned.includes('@') || /\s/.test(cleaned)) return;
    emailSet.add(cleaned);
    const domain = ExtractEmailDomain(cleaned);
    if (domain && !IsFreeEmailDomain(domain)) {
      domainSet.add(domain);
    }
  };

  for (const p of participants) {
    addEmail(p.Address);
    if (p.Name) {
      const normalized = NormalizeMatchToken(p.Name);
      if (normalized.length >= MIN_PARTICIPANT_NAME_LENGTH && !normalized.includes('@')) {
        nameSet.add(normalized);
      }
    }
  }

  if (canonicalText) {
    const bodyEmails = canonicalText.match(BODY_EMAIL_RE) ?? [];
    for (const email of bodyEmails) {
      addEmail(email);
    }
  }

  return {
    Emails: [...emailSet],
    Domains: [...domainSet],
    ParticipantNames: [...nameSet],
    AddressSet: emailSet,
    DomainSet: domainSet,
    NameSet: nameSet,
  };
}

function buildTargetedExtraFilters(
  resolved: ResolvedTargetFields,
  lookupKeys: ExtractedMessageLookupKeys,
): string[] {
  const clauses: string[] = [];
  if (resolved.EmailField && lookupKeys.Emails.length > 0) {
    for (const chunk of chunkStrings(lookupKeys.Emails, T0_IN_FILTER_BATCH_SIZE)) {
      clauses.push(buildLowerInClause(resolved.EmailField, chunk));
    }
  }
  if (resolved.DomainField && lookupKeys.Domains.length > 0) {
    const domainVariants = expandDomainFilterVariants(resolved.DomainField, lookupKeys.Domains);
    for (const chunk of chunkStrings(domainVariants, T0_IN_FILTER_BATCH_SIZE)) {
      clauses.push(buildLowerInClause(resolved.DomainField, chunk));
    }
  }
  if (
    resolved.CodeField &&
    resolved.CodeField !== resolved.EmailField &&
    resolved.CodeField !== resolved.DomainField &&
    lookupKeys.Emails.length > 0
  ) {
    for (const chunk of chunkStrings(lookupKeys.Emails, T0_IN_FILTER_BATCH_SIZE)) {
      clauses.push(buildLowerInClause(resolved.CodeField, chunk));
    }
  }
  if (lookupKeys.ParticipantNames.length > 0) {
    for (const chunk of chunkStrings(lookupKeys.ParticipantNames, T0_IN_FILTER_BATCH_SIZE)) {
      clauses.push(buildLowerInClause(resolved.DisplayField, chunk));
    }
  }
  if (clauses.length === 0) {
    return [];
  }
  // Combine small clause sets into a single RunView OR filter; split only when batches overflow.
  if (clauses.length <= 4) {
    return [clauses.length === 1 ? clauses[0]! : `(${clauses.join(' OR ')})`];
  }
  return clauses;
}

function expandDomainFilterVariants(domainField: string, domains: ReadonlyArray<string>): string[] {
  const out = new Set<string>();
  const isWebsiteCol = /website/i.test(domainField);
  for (const domain of domains) {
    out.add(domain);
    if (isWebsiteCol) {
      out.add(`www.${domain}`);
      out.add(`https://${domain}`);
      out.add(`https://www.${domain}`);
      out.add(`http://${domain}`);
      out.add(`http://www.${domain}`);
    }
  }
  return [...out];
}

function buildLowerInClause(fieldName: string, values: ReadonlyArray<string>): string {
  const literals = values.map((v) => `'${EscapeSQLString(v.toLowerCase())}'`).join(', ');
  return `LOWER(${fieldName}) IN (${literals})`;
}

function chunkStrings(values: ReadonlyArray<string>, batchSize: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < values.length; i += batchSize) {
    chunks.push(values.slice(i, i + batchSize));
  }
  return chunks;
}

function projectRowsForPrincipal(
  provider: IMetadataProvider,
  entityInfo: EntityInfo,
  rawRows: ReadonlyArray<Record<string, unknown>>,
  principal: InboxPrincipalContext,
): Record<string, unknown>[] {
  if (!entityInfo.FieldLevelSecurityApplies) {
    return [...rawRows];
  }
  return rawRows.map(
    (rawRow) => ProjectEntityValuesForUser(provider, entityInfo, rawRow, principal.ContextUser) ?? rawRow,
  );
}

function rowMatchesParticipantKeys(
  displayName: string,
  codeValue: string,
  emailValue: string,
  domainValue: string,
  lookupKeys: ExtractedMessageLookupKeys,
): boolean {
  const normalizedDisplay = NormalizeMatchToken(displayName);
  if (normalizedDisplay.length >= MIN_PARTICIPANT_NAME_LENGTH && lookupKeys.NameSet.has(normalizedDisplay)) {
    return true;
  }
  if (emailValue && lookupKeys.AddressSet.has(emailValue.toLowerCase())) {
    return true;
  }
  if (codeValue && lookupKeys.AddressSet.has(codeValue.toLowerCase())) {
    return true;
  }
  const normalizedDomain = NormalizeDomainValue(domainValue || (codeValue.includes('.') && !codeValue.includes('@') ? codeValue : ''));
  if (normalizedDomain && !IsFreeEmailDomain(normalizedDomain) && lookupKeys.DomainSet.has(normalizedDomain)) {
    return true;
  }
  return false;
}

function findBodyMatchOffset(
  text: string,
  displayName: string,
  code: string,
  email: string,
): { start: number; end: number } | null {
  if (!text) return null;
  if (email && email.length >= DEFAULT_MIN_CODE_LENGTH) {
    const emailMatch = FindWordBoundaryMatch(text, email, DEFAULT_MIN_CODE_LENGTH);
    if (emailMatch) return emailMatch;
  }
  if (code && code.length >= DEFAULT_MIN_CODE_LENGTH) {
    const codeMatch = FindWordBoundaryMatch(text, code, DEFAULT_MIN_CODE_LENGTH);
    if (codeMatch) return codeMatch;
  }
  return FindWordBoundaryMatch(text, displayName, DEFAULT_MIN_CODE_LENGTH);
}

/**
 * Fail-closed hovercard projection: when no search/name fields are allowlisted,
 * project ONLY the entity's name field (never dump arbitrary columns).
 */
function projectHovercardFields(
  row: Record<string, unknown>,
  allowedFields: ReadonlyArray<string>,
  nameFieldName: string | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (allowedFields.length === 0) {
    if (nameFieldName && nameFieldName in row) {
      out[nameFieldName] = row[nameFieldName];
    }
    return out;
  }
  for (const field of allowedFields) {
    if (field in row) {
      out[field] = row[field];
    }
  }
  return out;
}
