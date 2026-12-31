import type { SemanticSpanConfiguration, SemanticSpanMetadataV1 } from './semantic-span-types.js';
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
  SemanticSpan?: SemanticSpanMetadataV1;
  TargetEntityID: string;
  TargetEntityName: string;
  TargetRecordID: string;
  TargetDisplayName: string;
  /** `null` for participant-only matches that do not appear inside body text. */
  Anchor: TextQuoteAnchor | null;
  Confidence: number;
  ResolverDriverClass: string;
  /** Optional explicit link state override (e.g. `'Confirmed'` when matched via a remembered user choice). */
  PreferredState?: 'Active' | 'Confirmed';
  /** True when this draft matched the message's `From` sender. */
  MatchedSender?: boolean;
  /** Exact mechanism that matched the sender (distinguishes person candidates from domain-only org links, R2-H2). */
  SenderMatchKind?: 'ExactEmail' | 'DisplayName' | 'Domain';
}

/**
 * Zero-migration sender disambiguation candidate surfaced when `>1` distinct records match
 * a message sender (e.g. two contacts named "Maya Chen"). Persisted inside
 * `MJ: Inbox Messages.MetadataJSON.senderCandidates` until the user picks one (`State = 'Confirmed'`).
 */
/**
 * Strictly opaque sender candidate identifier persisted in `MJ: Inbox Messages.MetadataJSON` (R1-C3).
 * Contains ZERO business-record fields (`DisplayName`, `Email`, `Subtitle`, `Fields`) so shared
 * mailbox readers or post-revocation reads can NEVER observe business data through message metadata.
 */
export interface OpaqueSenderCandidateRef {
  EntityID: string;
  /** Optional legacy entity name; standardized durable storage uses strictly EntityID + RecordID (R2-M1). */
  EntityName?: string;
  RecordID: string;
  MatchedBy: 'ExactEmail' | 'DisplayName' | 'Domain';
}

/** Strips all business-record display/preview properties from candidates before persisting to message metadata (R1-C3, R2-M1). */
export function ToOpaqueSenderCandidates(
  candidates: ReadonlyArray<Pick<OpaqueSenderCandidateRef, 'EntityID' | 'RecordID' | 'MatchedBy'> & { EntityName?: string }>,
): OpaqueSenderCandidateRef[] {
  return candidates.map((c) => ({
    EntityID: c.EntityID,
    RecordID: c.RecordID,
    MatchedBy: c.MatchedBy,
  }));
}

export interface InboxSenderDisambiguationCandidate {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  Email: string | null;
  Subtitle: string | null;
  MatchedBy: 'ExactEmail' | 'DisplayName' | 'Domain';
  Fields: Record<string, unknown>;
}

/**
 * Structured resolution outcome distinguishing unambiguous links from genuine sender ambiguity
 * so ambiguous senders NEVER persist multiple `State = 'Active'` links.
 */
export interface InboxEntityResolutionOutcome {
  Links: InlineEntityLinkDraft[];
  SenderAmbiguous: boolean;
  SenderAddress: string | null;
  SenderName: string | null;
  SenderCandidates: InboxSenderDisambiguationCandidate[];
  /** Reason the sender remained unresolved (R2-M2): multiple candidates, shared role mailbox, or incomplete scan. */
  SenderDisambiguationReason?: 'ambiguous' | 'shared_role' | 'incomplete' | null;
  /** True when one or more target queries failed or hit safety page limits (prevents false uniqueness, R1-M2). */
  Incomplete?: boolean;
}

/**
 * Previously confirmed `(senderAddress -> record)` choice remembered for the user so they
 * answer sender disambiguation once and never get re-prompted for the same non-shared address.
 */
export interface RememberedSenderConfirmation {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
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
  /** Optional list of email columns (including dynamically discovered `ExtendedType === 'Email'` fields). */
  EmailFields?: string[];
  /** Optional explicit domain/website column for targeted batched `IN (...)` lookup. */
  DomainField?: string;
  /** Optional query strategy override (`'Targeted'` uses `ExtraFilter` `IN (...)`, `'Scan'` uses batch-memoized keyset scan). */
  MatchMode?: 'Targeted' | 'Scan';
  /** Lower number = higher precedence when coalescing exact-email matches across entities. */
  Priority?: number;
  /** Optional extra preview/disambiguation fields to project when constructing candidate subtitles. */
  ExtraFields?: string[];
  /** True when dynamically discovered from `Metadata.Entities` (`ExtendedType === 'Email'`). */
  AutoDiscovered?: boolean;
}

/**
 * Operational / communication / audit entities that carry email columns for delivery logging
 * rather than representing people/organizations and should never be auto-discovered as sender targets.
 */
const AUTO_DISCOVERY_ENTITY_DENYLIST: ReadonlySet<string> = new Set([
  'mj: inbox messages',
  'mj: inbox threads',
  'mj: inbox accounts',
  'mj: inbox entity links',
  'mj: inbox rules',
  'mj: inbox categories',
  'mj: user notifications',
  'mj: user connected accounts',
  'mj: communication logs',
  'mj: communication runs',
  'mj: communication provider messages',
  'mj: audit logs',
  'mj: record changes',
  'mj: magic link invites',
  'mj: list invitations',
  'mj: user invitations',
  'mj: ai agent runs',
  'mj: ai prompt runs',
  'mj: error logs',
  'mj: scheduled job runs',
]);

/** Default precedence rank for dynamically discovered richer domain entities (wins over raw `MJ: Users`). */
const DEFAULT_DOMAIN_ENTITY_PRIORITY = 20; // Richer business entities take precedence over raw MJ: Users on identical email

/** Default precedence rank for raw `MJ: Users` (lower priority than domain entities when both match the same email). */
const DEFAULT_USERS_ENTITY_PRIORITY = 100; // Fallback identity entity when no richer domain entity matches the email

/** Default precedence rank for explicit `MJ: Inbox Entity Resolvers` target overrides. */
const DEFAULT_EXPLICIT_TARGET_PRIORITY = 10; // Explicit resolver configuration overrides win over auto-discovered defaults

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
        const emailFields = Array.isArray(obj.EmailFields)
          ? obj.EmailFields.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
          : undefined;
        const extraFields = Array.isArray(obj.ExtraFields)
          ? obj.ExtraFields.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
          : undefined;
        const priority = typeof obj.Priority === 'number' && Number.isFinite(obj.Priority) ? obj.Priority : undefined;
        targets.push({
          EntityName: obj.EntityName.trim(),
          DisplayField: obj.DisplayField.trim(),
          CodeField: readNonEmptyString(obj.CodeField),
          EmailField: readNonEmptyString(obj.EmailField),
          ...(emailFields && emailFields.length > 0 ? { EmailFields: emailFields } : {}),
          DomainField: readNonEmptyString(obj.DomainField),
          ...(matchMode ? { MatchMode: matchMode } : {}),
          ...(priority !== undefined ? { Priority: priority } : {}),
          ...(extraFields && extraFields.length > 0 ? { ExtraFields: extraFields } : {}),
        });
      }
    }
    return targets;
  } catch {
    return [];
  }
}

/**
 * Dynamically discovers every readable active entity in `provider.Entities` that exposes at least
 * one non-FLS-denied field with `ExtendedType === 'Email'` and merges them with explicit
 * `MJ: Inbox Entity Resolvers` target overrides.
 *
 * ZERO hardcoded `bizapps-common` or `People` coupling — pure MJ framework metadata discovery!
 */
export function DiscoverEmailTargetsFromMetadata(
  provider: IMetadataProvider,
  principal: InboxPrincipalContext,
  explicitTargets: ReadonlyArray<DeterministicEntityTarget> = [],
): DeterministicEntityTarget[] {
  const mergedByEntityLower = new Map<string, DeterministicEntityTarget>();

  // 1. Seed explicit overrides first (preserving explicit priority, DisplayField, DomainField, ExtraFields).
  for (const explicit of explicitTargets) {
    const key = explicit.EntityName.trim().toLowerCase();
    const isRawUsers = key === 'mj: users';
    mergedByEntityLower.set(key, {
      ...explicit,
      Priority: explicit.Priority ?? (isRawUsers ? DEFAULT_USERS_ENTITY_PRIORITY : DEFAULT_EXPLICIT_TARGET_PRIORITY),
      AutoDiscovered: false,
    });
  }

  // 2. Dynamically discover any readable entity in Metadata.Entities with ExtendedType === 'Email'.
  for (const entity of provider.Entities ?? []) {
    if (!entity || !entity.Name) continue;
    const entityLower = entity.Name.trim().toLowerCase();
    if (AUTO_DISCOVERY_ENTITY_DENYLIST.has(entityLower)) continue;
    if (entity.Status && entity.Status !== 'Active') continue;
    if (entity.IncludeInAPI === false) continue;
    if (!entity.FirstPrimaryKey) continue; // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
    if (!canPrincipalReadEntity(entity, principal)) continue;

    const deniedReadFields = entity.EffectiveReadFieldSecurityApplies
      ? entity.GetEffectiveDeniedReadFields(principal.ContextUser)
      : new Set<string>();

    const emailFields = (entity.Fields ?? [])
      .filter(
        (f) =>
          f.ExtendedType?.trim().toLowerCase() === 'email' &&
          !deniedReadFields.has(f.Name.toLowerCase()) &&
          SAFE_SQL_FIELD_RE.test(f.Name),
      )
      .map((f) => f.Name);

    if (emailFields.length === 0) {
      continue;
    }

    const existing = mergedByEntityLower.get(entityLower);
    if (existing) {
      // Enrich explicit target with any discovered ExtendedType === 'Email' fields not already listed.
      const combinedEmails = new Set<string>([
        ...(existing.EmailField ? [existing.EmailField] : []),
        ...(existing.EmailFields ?? []),
        ...emailFields,
      ]);
      mergedByEntityLower.set(entityLower, {
        ...existing,
        EmailField: existing.EmailField ?? emailFields[0],
        EmailFields: [...combinedEmails],
      });
      continue;
    }

    const displayField = resolveBestDisplayField(entity, deniedReadFields, emailFields[0]!);
    if (!displayField) continue;

    const isRawUsers = entityLower === 'mj: users';
    const previewExtras = (entity.Fields ?? [])
      .filter(
        (f) =>
          (f.IncludeInUserSearchAPI || f.DefaultInView) &&
          !f.IsPrimaryKey &&
          f.Name !== displayField &&
          !emailFields.includes(f.Name) &&
          !deniedReadFields.has(f.Name.toLowerCase()) &&
          SAFE_SQL_FIELD_RE.test(f.Name),
      )
      .slice(0, 4)
      .map((f) => f.Name);

    mergedByEntityLower.set(entityLower, {
      EntityName: entity.Name,
      DisplayField: displayField,
      EmailField: emailFields[0],
      EmailFields: emailFields,
      MatchMode: 'Targeted',
      Priority: isRawUsers ? DEFAULT_USERS_ENTITY_PRIORITY : DEFAULT_DOMAIN_ENTITY_PRIORITY,
      ExtraFields: previewExtras,
      AutoDiscovered: true,
    });
  }

  return [...mergedByEntityLower.values()].sort(
    (a, b) => (a.Priority ?? DEFAULT_DOMAIN_ENTITY_PRIORITY) - (b.Priority ?? DEFAULT_DOMAIN_ENTITY_PRIORITY) || a.EntityName.localeCompare(b.EntityName),
  );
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
    context?: InboxEntityResolutionContext,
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
const T0_KEYSET_PAGE_SIZE = 500;
const MAX_TARGETED_MATCH_ROWS = 2000; // bounds paginated targeted SQL lookups to prevent runaway memory on broad name matches
const MAX_EXPLICIT_SCAN_ROWS = 5000; // seeks through all rows without arbitrary 100-row truncation

/** Maximum number of literal values grouped into a single SQL `IN (...)` batch filter. */
const T0_IN_FILTER_BATCH_SIZE = 50; // keeps SQL IN clauses compact and index-friendly across MSSQL and PostgreSQL

/** Default minimum token length considered by the T0 body-text matcher. */
const DEFAULT_MIN_CODE_LENGTH = 3; // avoids matching 1-2 character noise tokens like "Al" or "Ed" in prose

/** Minimum normalized participant display-name length eligible for exact participant lookup. */
const MIN_PARTICIPANT_NAME_LENGTH = 2; // allows exact 2-character participant names like "Al" when matching From/To metadata

/** Confidence assigned when a record matches an explicit email/domain/participant address. */
const CONFIDENCE_EXACT_PARTICIPANT = 0.95;

/** Confidence assigned when a record matches a remembered user-confirmed sender resolution. */
const CONFIDENCE_USER_CONFIRMED = 1.0; // Explicit human confirmation overrides heuristic matching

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
  let domain = trimmed.slice(at + 1);
  while (domain.endsWith('.')) {
    domain = domain.slice(0, -1);
  }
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
  cleaned = cleaned.replace(/^www\./, '');
  // A loop, because `/\.+$/` backtracks quadratically on a long run of dots.
  while (cleaned.endsWith('.')) {
    cleaned = cleaned.slice(0, -1);
  }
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
  PrimaryKeyNames: string[];
  DisplayField: string;
  CodeField?: string;
  EmailField?: string;
  EmailFields: string[];
  DomainField?: string;
  ExtraFields: string[];
  Priority: number;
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
  RecipientAddressSet: Set<string>;
  RecipientDomainSet: Set<string>;
  RecipientNameToEmails: Map<string, Set<string>>;
  SenderAddressLower: string | null;
  SenderNameNormalized: string | null;
  SenderDomain: string | null;
}

interface SenderCandidateInternal {
  Draft: InlineEntityLinkDraft;
  Candidate: InboxSenderDisambiguationCandidate;
  Priority: number;
  MatchedBy: 'ExactEmail' | 'DisplayName' | 'Domain';
  IsRawUsers: boolean;
}

/**
 * Built-in `$0` deterministic entity resolver using:
 * - Dynamic metadata discovery of ALL readable entities with `ExtendedType === 'Email'` (ZERO `bizapps-common` coupling)
 * - Batched indexed `LOWER(EmailField) IN (...)` `RunView` lookups (zero full-table scans)
 * - Rich-entity precedence over `MJ: Users` on identical email
 * - Explicit sender ambiguity candidate-set detection (never persists multiple `State = 'Active'` links for ambiguous senders!)
 * - Keyed HMAC-SHA-256 `TextQuoteAnchor`s and live RLS/FLS enforcement under `principal.ContextUser`.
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
    const outcome = await this.ResolveCandidatesWithDisambiguation(
      provider,
      principal,
      canonicalText,
      secret,
      participants,
      targets,
      batchCache,
      sender,
    );
    return outcome.Links;
  }

  /**
   * Full Front Door resolution returning unambiguous links PLUS any unresolved multi-record
   * sender disambiguation candidate set (`SenderAmbiguous: true`, `SenderCandidates`).
   */
  public async ResolveCandidatesWithDisambiguation(
    provider: IMetadataProvider,
    principal: InboxPrincipalContext,
    canonicalText: string,
    secret: string,
    participants: ReadonlyArray<InboxRecipient>,
    targets: ReadonlyArray<DeterministicEntityTarget> = [],
    batchCache?: DeterministicT0BatchCache,
    sender?: InboxResolverSender | null,
    options?: {
      EnableMetadataEmailDiscovery?: boolean;
      RememberedSenderConfirmation?: RememberedSenderConfirmation | null;
    },
  ): Promise<InboxEntityResolutionOutcome> {
    if (principal.IsSystem !== false) {
      throw new Error('DeterministicT0Resolver requires a non-System principal context.');
    }

    const enableDiscovery = options?.EnableMetadataEmailDiscovery !== false;
    const effectiveTargets = enableDiscovery
      ? DiscoverEmailTargetsFromMetadata(provider, principal, targets)
      : [...targets];

    // Keep sender and non-sender recipients strictly separated so a rejected sender candidate
    // with a conflicting email can NEVER fall through to participant display-name matching (R2-H1).
    const lookupKeys = extractMessageLookupKeys(participants, canonicalText, sender);
    const nonSenderDrafts: InlineEntityLinkDraft[] = [];
    const senderMatches: SenderCandidateInternal[] = [];
    let resolutionIncomplete = false;
    const seen = new Set<string>();
    const rv = RunView.FromMetadataProvider(provider);

    for (const target of effectiveTargets) {
      const entityInfo = provider.EntityByName(target.EntityName);
      if (!entityInfo || !entityInfo.FirstPrimaryKey) { // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
        continue;
      }
      const resolved = resolveAccessibleTargetFields(entityInfo, target, principal, canonicalText, lookupKeys);
      if (!resolved) {
        continue;
      }

      const loadOutcome = resolved.UseTargetedQuery
        ? await this.loadTargetRowsTargeted(provider, rv, principal, entityInfo, resolved, lookupKeys, batchCache)
        : await this.loadTargetRowsKeyset(provider, rv, principal, entityInfo, resolved.FieldsToSelect, batchCache);
      if (loadOutcome.Incomplete) {
        resolutionIncomplete = true;
      }
      const rows = loadOutcome.Rows;

      for (const row of rows) {
        const matched = this.evaluateRowMatch(entityInfo, resolved, row, canonicalText, secret, lookupKeys, seen);
        if (!matched) continue;
        if (matched.SenderMatch) {
          senderMatches.push(matched.SenderMatch);
        } else if (matched.Draft) {
          nonSenderDrafts.push(matched.Draft);
        }
      }
    }

    const reconciledSender = reconcileSenderCandidates(
      senderMatches,
      options?.RememberedSenderConfirmation ?? null,
      lookupKeys.SenderAddressLower,
      resolutionIncomplete,
    );

    return {
      Links: [...reconciledSender.ResolvedLinks, ...nonSenderDrafts],
      SenderAmbiguous: reconciledSender.SenderAmbiguous,
      SenderDisambiguationReason: reconciledSender.Reason,
      SenderAddress: sender?.SenderAddress?.trim() || null,
      SenderName: sender?.SenderName?.trim() || null,
      SenderCandidates: reconciledSender.Candidates,
      Incomplete: resolutionIncomplete,
    };
  }

  private evaluateRowMatch(
    entityInfo: EntityInfo,
    resolved: ResolvedTargetFields,
    row: Record<string, unknown>,
    canonicalText: string,
    secret: string,
    lookupKeys: ExtractedMessageLookupKeys,
    seen: Set<string>,
  ): { Draft?: InlineEntityLinkDraft; SenderMatch?: SenderCandidateInternal } | null {
    const recordId =
      resolved.PrimaryKeyNames.length > 1
        ? CompositeKey.FromEntityRecord(entityInfo, row).ToURLSegment().trim()
        : String(row[resolved.PrimaryKeyName] ?? '').trim();
    const displayName = String(row[resolved.DisplayField] ?? '').trim();
    if (!recordId || !displayName) {
      return null;
    }
    const dedupKey = `${entityInfo.ID.toLowerCase()}:${recordId.toLowerCase()}`;
    if (seen.has(dedupKey)) {
      return null;
    }

    const codeValue = resolved.CodeField ? String(row[resolved.CodeField] ?? '').trim() : '';
    const emailValues = resolved.EmailFields
      .map((field) => String(row[field] ?? '').trim())
      .filter((v) => v.length > 0);
    const primaryEmail = emailValues[0] ?? '';
    const domainValue = resolved.DomainField ? String(row[resolved.DomainField] ?? '').trim() : '';

    const senderMatchKind = detectSenderMatchKind(displayName, codeValue, emailValues, domainValue, lookupKeys);
    const contradictsSenderEmail = doesRowContradictSenderIdentity(displayName, emailValues, lookupKeys);
    const recipientMatch = rowMatchesParticipantKeys(displayName, codeValue, emailValues, domainValue, lookupKeys);
    const participantMatch = senderMatchKind !== null || recipientMatch;
    const bodyMatch =
      contradictsSenderEmail && !recipientMatch
        ? null
        : findBodyMatchOffset(canonicalText, displayName, codeValue, primaryEmail);
    if (!bodyMatch && !participantMatch) {
      return null;
    }

    seen.add(dedupKey);
    const draft: InlineEntityLinkDraft = {
      TargetEntityID: entityInfo.ID,
      TargetEntityName: entityInfo.Name,
      TargetRecordID: recordId,
      TargetDisplayName: displayName,
      Anchor: bodyMatch ? CreateTextQuoteAnchor(canonicalText, bodyMatch.start, bodyMatch.end, secret) : null,
      Confidence: participantMatch && !bodyMatch ? CONFIDENCE_EXACT_PARTICIPANT : CONFIDENCE_EXACT_TEXT,
      ResolverDriverClass: this.DriverClass,
      ...(senderMatchKind !== null ? { MatchedSender: true, SenderMatchKind: senderMatchKind } : {}),
    };

    if (senderMatchKind !== null) {
      const previewFields = extractRowPreviewFields(row, resolved);
      return {
        SenderMatch: {
          Draft: draft,
          Candidate: {
            EntityID: entityInfo.ID,
            EntityName: entityInfo.Name,
            RecordID: recordId,
            DisplayName: displayName,
            Email: primaryEmail || null,
            Subtitle: buildCandidateSubtitle(previewFields, entityInfo.Name, displayName, primaryEmail),
            MatchedBy: senderMatchKind,
            Fields: previewFields,
          },
          Priority: resolved.Priority,
          MatchedBy: senderMatchKind,
          IsRawUsers: entityInfo.Name.trim().toLowerCase() === 'mj: users',
        },
      };
    }

    return { Draft: draft };
  }

  private async loadTargetRowsTargeted(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: EntityInfo,
    resolved: ResolvedTargetFields,
    lookupKeys: ExtractedMessageLookupKeys,
    batchCache?: DeterministicT0BatchCache,
  ): Promise<{ Rows: ReadonlyArray<Record<string, unknown>>; Incomplete: boolean }> {
    const filters = buildTargetedExtraFilters(resolved, lookupKeys);
    if (filters.length === 0) {
      return { Rows: [], Incomplete: false };
    }
    const collected: Record<string, unknown>[] = [];
    const seenRowIds = new Set<string>();
    let incomplete = false;

    for (const extraFilter of filters) {
      const cacheKey = `${principal.UserID.toLowerCase()}|${entityInfo.ID.toLowerCase()}|${resolved.FieldsToSelect.join(',')}|${extraFilter}`;
      const outcome = await this.executeFilteredQuery(
        provider,
        rv,
        principal,
        entityInfo,
        resolved.FieldsToSelect,
        extraFilter,
        cacheKey,
        batchCache,
      );
      if (outcome.Incomplete) {
        incomplete = true;
      }
      for (const row of outcome.Rows) {
        const pk = (
          resolved.PrimaryKeyNames.length > 1
            ? CompositeKey.FromEntityRecord(entityInfo, row).ToURLSegment()
            : String(row[resolved.PrimaryKeyName] ?? '')
        )
          .trim()
          .toLowerCase();
        if (!pk || seenRowIds.has(pk)) continue;
        seenRowIds.add(pk);
        collected.push(row);
      }
    }
    return { Rows: collected, Incomplete: incomplete };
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
  ): Promise<{ Rows: ReadonlyArray<Record<string, unknown>>; Incomplete: boolean }> {
    if (batchCache) {
      const cached = batchCache.get(cacheKey);
      if (cached) return { Rows: cached, Incomplete: false };
    }
    const collected: Record<string, unknown>[] = [];
    let afterKey: CompositeKey | undefined;
    let incomplete = false;

    while (collected.length < MAX_TARGETED_MATCH_ROWS) {
      const remaining = MAX_TARGETED_MATCH_ROWS - collected.length;
      const pageLimit = Math.min(T0_KEYSET_PAGE_SIZE, remaining);
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entityInfo.Name,
          Fields: fieldsToSelect,
          ExtraFilter: extraFilter,
          ...(afterKey ? { AfterKey: afterKey } : {}),
          MaxRows: pageLimit,
          ResultType: 'simple',
        },
        principal.ContextUser,
      );
      if (!res.Success) {
        incomplete = true;
        break;
      }
      if (!Array.isArray(res.Results) || res.Results.length === 0) {
        break;
      }
      collected.push(...projectRowsForPrincipal(provider, entityInfo, res.Results, principal));
      if (res.Results.length < pageLimit) {
        break;
      }
      if (collected.length >= MAX_TARGETED_MATCH_ROWS) {
        incomplete = true;
        break;
      }
      const lastRow = res.Results[res.Results.length - 1];
      const nextKey = CompositeKey.FromEntityRecord(entityInfo, lastRow);
      if (!nextKey || nextKey.KeyValuePairs.length === 0) {
        incomplete = true;
        break;
      }
      afterKey = nextKey;
    }

    if (batchCache && !incomplete) {
      batchCache.set(cacheKey, collected);
    }
    return { Rows: collected, Incomplete: incomplete };
  }

  private async loadTargetRowsKeyset(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: EntityInfo,
    fieldsToSelect: string[],
    batchCache?: DeterministicT0BatchCache,
  ): Promise<{ Rows: ReadonlyArray<Record<string, unknown>>; Incomplete: boolean }> {
    const cacheKey = `${principal.UserID.toLowerCase()}|${entityInfo.ID.toLowerCase()}|${fieldsToSelect.join(',')}`;
    if (batchCache) {
      const cached = batchCache.get(cacheKey);
      if (cached) {
        return { Rows: cached, Incomplete: false };
      }
    }

    const collected: Record<string, unknown>[] = [];
    let afterKey: CompositeKey | undefined;
    let incomplete = false;

    while (collected.length < MAX_EXPLICIT_SCAN_ROWS) {
      const pageLimit = Math.min(T0_KEYSET_PAGE_SIZE, MAX_EXPLICIT_SCAN_ROWS - collected.length);
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entityInfo.Name,
          Fields: fieldsToSelect,
          AfterKey: afterKey,
          MaxRows: pageLimit,
          ResultType: 'simple',
        },
        principal.ContextUser,
      );
      if (!res.Success) {
        incomplete = true;
        break;
      }
      if (!Array.isArray(res.Results) || res.Results.length === 0) {
        break;
      }

      collected.push(...projectRowsForPrincipal(provider, entityInfo, res.Results, principal));

      if (res.Results.length < pageLimit) {
        break;
      }
      if (collected.length >= MAX_EXPLICIT_SCAN_ROWS) {
        incomplete = true;
        break;
      }
      const lastRow = res.Results[res.Results.length - 1];
      const nextKey = CompositeKey.FromEntityRecord(entityInfo, lastRow);
      if (!nextKey || nextKey.KeyValuePairs.length === 0) {
        incomplete = true;
        break;
      }
      afterKey = nextKey;
    }

    if (batchCache && !incomplete) {
      batchCache.set(cacheKey, collected);
    }
    return { Rows: collected, Incomplete: incomplete };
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
    /** True when verification failed due to a transient query/runtime error rather than confirmed RLS denial (R8-H2). */
    Indeterminate?: boolean;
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

    let res: { Success: boolean; Results?: Record<string, unknown>[]; ErrorMessage?: string };
    try {
      res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entityInfo.Name,
          ExtraFilter: whereClause,
          BypassCache: true,
          MaxRows: 1,
          ResultType: 'simple',
        },
        principal.ContextUser,
      );
    } catch (err) {
      return {
        Allowed: false,
        Indeterminate: true,
        EntityName: entityInfo.Name,
        Reason: err instanceof Error ? err.message : String(err),
      };
    }

    if (!res.Success) {
      return {
        Allowed: false,
        Indeterminate: true,
        EntityName: entityInfo.Name,
        Reason: res.ErrorMessage || 'Authoritative live record verification query failed.',
      };
    }
    if (!res.Results || res.Results.length === 0) {
      return {
        Allowed: false,
        Indeterminate: false,
        EntityName: entityInfo.Name,
        Reason: 'Record not accessible under caller RLS.',
      };
    }

    const rawRow = res.Results[0];
    const row = entityInfo.EffectiveReadFieldSecurityApplies
      ? (ProjectEntityValuesForUser(provider, entityInfo, rawRow, principal.ContextUser) ?? rawRow)
      : rawRow;
    const deniedReadFields = entityInfo.EffectiveReadFieldSecurityApplies
      ? entityInfo.GetEffectiveDeniedReadFields(principal.ContextUser)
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
          (f.IncludeInUserSearchAPI ||
            f.IsNameField ||
            f.DefaultInView ||
            (f.ExtendedType ?? '').trim().toLowerCase() === 'email') &&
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

function reconcileSenderCandidates(
  matches: ReadonlyArray<SenderCandidateInternal>,
  remembered: RememberedSenderConfirmation | null,
  senderAddressLower: string | null = null,
  incomplete: boolean = false,
): {
  ResolvedLinks: InlineEntityLinkDraft[];
  SenderAmbiguous: boolean;
  Reason: 'ambiguous' | 'shared_role' | 'incomplete' | null;
  Candidates: InboxSenderDisambiguationCandidate[];
} {
  if (matches.length === 0) {
    return { ResolvedLinks: [], SenderAmbiguous: false, Reason: null, Candidates: [] };
  }

  // 1. Honor explicit user confirmation first (user answered once -> never re-prompted!).
  if (remembered) {
    const confirmedMatch = matches.find(
      (m) =>
        UUIDsEqual(m.Candidate.EntityID, remembered.EntityID) &&
        m.Candidate.RecordID.toLowerCase() === remembered.RecordID.toLowerCase(),
    );
    if (confirmedMatch) {
      return {
        ResolvedLinks: [
          {
            ...confirmedMatch.Draft,
            Confidence: CONFIDENCE_USER_CONFIRMED,
            PreferredState: 'Confirmed',
          },
        ],
        SenderAmbiguous: false,
        Reason: null,
        Candidates: [],
      };
    }
  }

  // 2. Partition into exact-email matches, display-name matches, and domain-only matches.
  const exactEmailMatches = matches.filter((m) => m.MatchedBy === 'ExactEmail');
  const displayNameMatches = matches.filter((m) => m.MatchedBy === 'DisplayName');
  const domainOnlyMatches = matches.filter((m) => m.MatchedBy === 'Domain');

  let personCandidates: SenderCandidateInternal[] = [];
  if (exactEmailMatches.length > 0) {
    // Coalesce exact same email across entities: prefer richer domain entities over raw MJ: Users.
    const nonUsersExact = exactEmailMatches.filter((m) => !m.IsRawUsers);
    personCandidates = nonUsersExact.length > 0 ? nonUsersExact : exactEmailMatches;
  } else if (displayNameMatches.length > 0) {
    const nonUsersName = displayNameMatches.filter((m) => !m.IsRawUsers);
    personCandidates = nonUsersName.length > 0 ? nonUsersName : displayNameMatches;
  }

  // Domain-only matches (e.g. Company/Organization entity matching @acme.org) are non-ambiguous org context.
  const domainDrafts = domainOnlyMatches.map((m) => m.Draft);

  if (personCandidates.length === 0) {
    return { ResolvedLinks: domainDrafts, SenderAmbiguous: false, Reason: null, Candidates: [] };
  }

  const isSharedRole = Boolean(senderAddressLower && IsSharedRoleEmailAddress(senderAddressLower));
  if (personCandidates.length === 1 && !isSharedRole && !incomplete) {
    return {
      ResolvedLinks: [personCandidates[0]!.Draft, ...domainDrafts],
      SenderAmbiguous: false,
      Reason: null,
      Candidates: [],
    };
  }

  const reason: 'ambiguous' | 'shared_role' | 'incomplete' =
    personCandidates.length > 1 ? 'ambiguous' : isSharedRole ? 'shared_role' : 'incomplete';
  const ordered = [...personCandidates].sort(
    (a, b) => a.Priority - b.Priority || a.Candidate.DisplayName.localeCompare(b.Candidate.DisplayName),
  );
  return {
    ResolvedLinks: domainDrafts,
    SenderAmbiguous: true,
    Reason: reason,
    Candidates: ordered.map((m) => m.Candidate),
  };
}

function detectSenderMatchKind(
  displayName: string,
  codeValue: string,
  emailValues: ReadonlyArray<string>,
  domainValue: string,
  lookupKeys: ExtractedMessageLookupKeys,
): 'ExactEmail' | 'DisplayName' | 'Domain' | null {
  // Reject contradictory email evidence FIRST before every fallback (code, display name, or domain, R2-H1).
  if (lookupKeys.SenderAddressLower && emailValues.length > 0) {
    const hasExactEmail = emailValues.some((e) => e.toLowerCase() === lookupKeys.SenderAddressLower);
    if (hasExactEmail) {
      return 'ExactEmail';
    }
    return null;
  }
  if (lookupKeys.SenderAddressLower && codeValue && codeValue.toLowerCase() === lookupKeys.SenderAddressLower) {
    return 'ExactEmail';
  }
  if (lookupKeys.SenderNameNormalized) {
    const normalizedDisplay = NormalizeMatchToken(displayName);
    if (normalizedDisplay.length >= MIN_PARTICIPANT_NAME_LENGTH && normalizedDisplay === lookupKeys.SenderNameNormalized) {
      return 'DisplayName';
    }
  }
  if (lookupKeys.SenderDomain && !IsFreeEmailDomain(lookupKeys.SenderDomain)) {
    const normalizedDomain = NormalizeDomainValue(
      domainValue || (codeValue.includes('.') && !codeValue.includes('@') ? codeValue : ''),
    );
    if (normalizedDomain && normalizedDomain === lookupKeys.SenderDomain) {
      return 'Domain';
    }
  }
  return null;
}

function canPrincipalReadEntity(entity: EntityInfo, principal: InboxPrincipalContext): boolean {
  if (typeof entity.GetUserPermisions === 'function') {
    const perms = entity.GetUserPermisions(principal.ContextUser);
    if (perms && perms.CanRead === false) {
      return false;
    }
  }
  return true;
}

function resolveBestDisplayField(
  entity: EntityInfo,
  deniedReadFields: ReadonlySet<string>,
  fallbackEmailField: string,
): string | null {
  const candidates: Array<string | undefined> = [
    entity.NameField?.Name,
    entity.Fields?.find((f) => /^(full_?name|display_?name|name)$/i.test(f.Name))?.Name,
    fallbackEmailField,
  ];
  for (const name of candidates) {
    const resolved = resolveValidatedFieldName(entity, name, deniedReadFields);
    if (resolved) return resolved;
  }
  return null;
}

function extractRowPreviewFields(
  row: Record<string, unknown>,
  resolved: ResolvedTargetFields,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of resolved.FieldsToSelect) {
    if (field === resolved.PrimaryKeyName) continue;
    if (field in row && row[field] !== null && row[field] !== undefined && String(row[field]).trim() !== '') {
      out[field] = row[field];
    }
  }
  return out;
}

function buildCandidateSubtitle(
  fields: Record<string, unknown>,
  entityName: string,
  displayName: string,
  email: string,
): string {
  const shortEntity = entityName.includes(':') ? entityName.slice(entityName.lastIndexOf(':') + 1).trim() : entityName;
  const parts: string[] = [shortEntity];
  const displayLower = displayName.toLowerCase();
  const emailLower = email.toLowerCase();
  for (const [k, v] of Object.entries(fields)) {
    if (parts.length >= 3) break;
    if (k.endsWith('ID')) continue;
    const text = String(v ?? '').trim();
    if (!text) continue;
    if (text.toLowerCase() === displayLower) continue;
    if (emailLower && text.toLowerCase() === emailLower && parts.includes(text)) continue;
    parts.push(text);
  }
  return parts.join(' · ');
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
  const primaryKeyNames = (entityInfo.PrimaryKeys ?? []).map((pk) => pk.Name).filter((n) => SAFE_SQL_FIELD_RE.test(n));
  const pkName = primaryKeyNames[0] ?? entityInfo.FirstPrimaryKey?.Name; // first-pk-ok: fallback when PrimaryKeys array is omitted in minimal mocks
  if (!pkName) return null;
  const effectivePkNames = primaryKeyNames.length > 0 ? primaryKeyNames : [pkName];
  const deniedReadFields = entityInfo.EffectiveReadFieldSecurityApplies
    ? entityInfo.GetEffectiveDeniedReadFields(principal.ContextUser)
    : new Set<string>();
  const displayField = resolveValidatedFieldName(entityInfo, target.DisplayField, deniedReadFields);
  if (!displayField) {
    return null;
  }
  const codeField = resolveValidatedFieldName(entityInfo, target.CodeField, deniedReadFields);
  const explicitEmailField = resolveValidatedFieldName(entityInfo, target.EmailField, deniedReadFields);
  const explicitDomainField = resolveValidatedFieldName(entityInfo, target.DomainField, deniedReadFields);

  const emailFieldsSet = new Set<string>();
  if (explicitEmailField) emailFieldsSet.add(explicitEmailField);
  for (const rawEf of target.EmailFields ?? []) {
    const validated = resolveValidatedFieldName(entityInfo, rawEf, deniedReadFields);
    if (validated) emailFieldsSet.add(validated);
  }
  // Also auto-include any readable ExtendedType === 'Email' columns on this entity.
  for (const f of entityInfo.Fields ?? []) {
    if (f.ExtendedType?.trim().toLowerCase() === 'email') {
      const validated = resolveValidatedFieldName(entityInfo, f.Name, deniedReadFields);
      if (validated) emailFieldsSet.add(validated);
    }
  }
  if (emailFieldsSet.size === 0 && codeField && EMAIL_FIELD_NAME_RE.test(codeField)) {
    emailFieldsSet.add(codeField);
  }

  const emailFields = [...emailFieldsSet];
  const emailField = emailFields[0];
  const domainField = explicitDomainField ?? (codeField && DOMAIN_FIELD_NAME_RE.test(codeField) ? codeField : undefined);

  const extraFields: string[] = [];
  for (const rawExtra of target.ExtraFields ?? []) {
    const validated = resolveValidatedFieldName(entityInfo, rawExtra, deniedReadFields);
    if (validated) extraFields.push(validated);
  }

  const fieldsSet = new Set<string>([...effectivePkNames, displayField]);
  if (codeField) fieldsSet.add(codeField);
  for (const ef of emailFields) fieldsSet.add(ef);
  if (domainField) fieldsSet.add(domainField);
  for (const ext of extraFields) fieldsSet.add(ext);

  const hasTargetedKeys = Boolean(emailFields.length > 0 || domainField);
  const isParticipantOnlyMessage = !canonicalText.trim() && lookupKeys.ParticipantNames.length > 0;
  const useTargetedQuery =
    target.MatchMode === 'Targeted'
      ? true
      : target.MatchMode === 'Scan'
        ? false
        : hasTargetedKeys || isParticipantOnlyMessage;

  return {
    PrimaryKeyName: pkName,
    PrimaryKeyNames: effectivePkNames,
    DisplayField: displayField,
    CodeField: codeField,
    EmailField: emailField,
    EmailFields: emailFields,
    DomainField: domainField,
    ExtraFields: extraFields,
    Priority: target.Priority ?? DEFAULT_DOMAIN_ENTITY_PRIORITY,
    FieldsToSelect: [...fieldsSet],
    UseTargetedQuery: useTargetedQuery,
  };
}

function extractMessageLookupKeys(
  participants: ReadonlyArray<InboxRecipient>,
  canonicalText: string,
  sender?: InboxResolverSender | null,
): ExtractedMessageLookupKeys {
  const emailSet = new Set<string>();
  const domainSet = new Set<string>();
  const nameSet = new Set<string>();
  const recipientAddressSet = new Set<string>();
  const recipientDomainSet = new Set<string>();
  const recipientNameToEmails = new Map<string, Set<string>>();

  const rawSenderAddr = sender?.SenderAddress?.trim().toLowerCase() ?? '';
  const senderAddressLower = rawSenderAddr && rawSenderAddr.includes('@') && !/\s/.test(rawSenderAddr) ? rawSenderAddr : null;
  const rawSenderName = sender?.SenderName?.trim() ?? '';
  const normSenderName = rawSenderName && !rawSenderName.includes('@') ? NormalizeMatchToken(rawSenderName) : '';
  const senderNameNormalized = normSenderName.length >= MIN_PARTICIPANT_NAME_LENGTH ? normSenderName : null;
  const senderDomain = ExtractEmailDomain(senderAddressLower);

  const addQueryEmail = (raw: string | null | undefined, isRecipient: boolean): string | null => {
    const cleaned = raw?.trim().toLowerCase() ?? '';
    if (!cleaned || !cleaned.includes('@') || /\s/.test(cleaned)) return null;
    emailSet.add(cleaned);
    if (isRecipient) recipientAddressSet.add(cleaned);
    const domain = ExtractEmailDomain(cleaned);
    if (domain && !IsFreeEmailDomain(domain)) {
      domainSet.add(domain);
      if (isRecipient) recipientDomainSet.add(domain);
    }
    return cleaned;
  };

  // Seed targeted SQL fetch keys with sender info, WITHOUT placing sender into recipient sets (R2-H1).
  if (senderAddressLower) {
    addQueryEmail(senderAddressLower, false);
  }
  if (senderNameNormalized) {
    nameSet.add(senderNameNormalized);
  }

  for (const p of participants) {
    const pAddr = p.Address?.trim().toLowerCase() ?? '';
    const pNormName = p.Name && !p.Name.includes('@') ? NormalizeMatchToken(p.Name) : '';
    const isSameAsSender =
      (Boolean(senderAddressLower) && pAddr === senderAddressLower) ||
      (!pAddr && Boolean(senderNameNormalized) && pNormName === senderNameNormalized);
    if (isSameAsSender) {
      continue;
    }
    const addedEmail = addQueryEmail(p.Address, true);
    if (pNormName.length >= MIN_PARTICIPANT_NAME_LENGTH) {
      nameSet.add(pNormName);
      const set = recipientNameToEmails.get(pNormName) ?? new Set<string>();
      if (addedEmail) set.add(addedEmail);
      recipientNameToEmails.set(pNormName, set);
    }
  }

  if (canonicalText) {
    const bodyEmails = canonicalText.match(BODY_EMAIL_RE) ?? [];
    for (const email of bodyEmails) {
      const cleaned = email.trim().toLowerCase();
      addQueryEmail(cleaned, !senderAddressLower || cleaned !== senderAddressLower);
    }
  }

  return {
    Emails: [...emailSet],
    Domains: [...domainSet],
    ParticipantNames: [...nameSet],
    AddressSet: emailSet,
    DomainSet: domainSet,
    NameSet: nameSet,
    RecipientAddressSet: recipientAddressSet,
    RecipientDomainSet: recipientDomainSet,
    RecipientNameToEmails: recipientNameToEmails,
    SenderAddressLower: senderAddressLower,
    SenderNameNormalized: senderNameNormalized,
    SenderDomain: senderDomain,
  };
}

function buildTargetedExtraFilters(
  resolved: ResolvedTargetFields,
  lookupKeys: ExtractedMessageLookupKeys,
): string[] {
  const clauses: string[] = [];
  if (resolved.EmailFields.length > 0 && lookupKeys.Emails.length > 0) {
    for (const emailCol of resolved.EmailFields) {
      for (const chunk of chunkStrings(lookupKeys.Emails, T0_IN_FILTER_BATCH_SIZE)) {
        clauses.push(buildLowerInClause(emailCol, chunk));
      }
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
    !resolved.EmailFields.includes(resolved.CodeField) &&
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
  if (!entityInfo.EffectiveReadFieldSecurityApplies) {
    return [...rawRows];
  }
  return rawRows.map(
    (rawRow) => ProjectEntityValuesForUser(provider, entityInfo, rawRow, principal.ContextUser) ?? rawRow,
  );
}

function doesRowContradictSenderIdentity(
  displayName: string,
  emailValues: ReadonlyArray<string>,
  lookupKeys: ExtractedMessageLookupKeys,
): boolean {
  if (!lookupKeys.SenderAddressLower || !lookupKeys.SenderNameNormalized || emailValues.length === 0) {
    return false;
  }
  const normalizedDisplay = NormalizeMatchToken(displayName);
  if (normalizedDisplay !== lookupKeys.SenderNameNormalized) {
    return false;
  }
  return !emailValues.some((e) => e.toLowerCase() === lookupKeys.SenderAddressLower);
}

function rowMatchesParticipantKeys(
  displayName: string,
  codeValue: string,
  emailValues: ReadonlyArray<string>,
  domainValue: string,
  lookupKeys: ExtractedMessageLookupKeys,
): boolean {
  for (const email of emailValues) {
    if (email && lookupKeys.RecipientAddressSet.has(email.toLowerCase())) {
      return true;
    }
  }
  if (codeValue && lookupKeys.RecipientAddressSet.has(codeValue.toLowerCase())) {
    return true;
  }
  const normalizedDisplay = NormalizeMatchToken(displayName);
  if (normalizedDisplay.length >= MIN_PARTICIPANT_NAME_LENGTH && lookupKeys.RecipientNameToEmails.has(normalizedDisplay)) {
    const knownRecipientEmails = lookupKeys.RecipientNameToEmails.get(normalizedDisplay)!;
    if (knownRecipientEmails.size > 0 && emailValues.length > 0) {
      const compatible = emailValues.some((e) => knownRecipientEmails.has(e.toLowerCase()));
      if (!compatible) {
        return false;
      }
    }
    return true;
  }
  const normalizedDomain = NormalizeDomainValue(domainValue || (codeValue.includes('.') && !codeValue.includes('@') ? codeValue : ''));
  if (normalizedDomain && !IsFreeEmailDomain(normalizedDomain) && lookupKeys.RecipientDomainSet.has(normalizedDomain)) {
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


const SHARED_ROLE_EMAIL_PREFIXES: ReadonlySet<string> = new Set([
  'info', 'support', 'billing', 'sales', 'admin', 'team', 'hello', 'noreply', 'no-reply',
  'contact', 'help', 'office', 'hr', 'legal', 'security', 'finance', 'accounts', 'membership',
]);

/** Returns true when an email address uses a shared/role local-part (never globally remembered across threads, R1-H13). */
export function IsSharedRoleEmailAddress(email: string | null | undefined): boolean {
  if (!email) return false;
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf('@');
  if (at <= 0) return false;
  return SHARED_ROLE_EMAIL_PREFIXES.has(trimmed.slice(0, at));
}

export interface InboxEntityResolutionContext {
  readonly ThreadID: string;
  readonly MessageID: string;
  readonly SemanticAIAllowed: boolean;
  readonly ResolverID: string;
  readonly ExistingLinks: readonly InlineEntityLinkDraft[];
  readonly CancellationToken?: AbortSignal;
  readonly Configuration: SemanticSpanConfiguration;
  readonly ThreadHistory?: readonly string[];
}
