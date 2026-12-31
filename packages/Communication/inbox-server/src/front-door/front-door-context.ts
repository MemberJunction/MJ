/**
 * @fileoverview Deterministic `$0`, `<150ms` Inbox Front Door Context Engine (Phase 1).
 *
 * STRICT ARCHITECTURAL INVARIANT:
 * - ZERO LLM brief generation inside Inbox Core. Briefs are strictly agent territory
 *   (Chief of Staff or user-bound agents via `BaseInboxAgentExtension` in `RightRailSlot`).
 * - Inbox Core computes ONLY deterministic, `$0`, live-RLS/FLS-verified context:
 *   1. 1-line verified sender fact strip under the sender header (suppressed when ambiguous or unverified).
 *   2. Inline sender disambiguation candidate set ("Which Maya Chen?") when >1 distinct records match
 *      the sender, backed by zero-migration `MetadataJSON.senderCandidates` and persisting
 *      `State = 'Confirmed'` once picked so the user answers once.
 *   3. Explicit cross-system discrepancy badges whenever 2+ linked records disagree on comparable
 *      facts — NEVER silently smoothing over conflicting facts!
 *
 * @module @memberjunction/inbox-server
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  MJInboxEntityLinkEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
  MJUserSettingEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { CreatePrincipalContext } from '../registries/base-agent-extension.js';
import {
  DeterministicT0Resolver,
  IsSharedRoleEmailAddress,
  type InboxSenderDisambiguationCandidate,
} from '../registries/base-entity-resolver.js';

/** `MJ: User Settings` key persisting confirmed non-shared sender email -> record mappings so the user answers once. */
export const INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY = 'Inbox/ConfirmedSenderResolutions';

/** Maximum concise facts rendered inside the 1-line verified sender fact strip. */
const MAX_SENDER_FACT_ITEMS = 3; // Keeps the sender header strip to one calm scannable line

/** Maximum value length rendered inside a fact strip item or discrepancy badge. */
const MAX_FACT_VALUE_CHARS = 80;

/** Explicit field-label allowlist eligible for external-audience wording (R2-H12). All other facts default to internal-only. */
const EXTERNAL_SAFE_FACT_LABELS = new Set<string>([
  'title',
  'job title',
  'role',
  'company',
  'organization',
  'department',
  'location',
  'city',
  'state',
  'country',
  'website',
  'membership tier',
  'tier',
  'plan',
  'status',
]); // Prevents verbose multi-line text fields from breaking single-line chrome

/** Single verified fact displayed in the 1-line sender strip. */
export interface InboxSenderFactItem {
  Label: string;
  Value: string;
}

/** Deterministic `$0` 1-line verified sender fact strip rendered under the sender header. */
export interface InboxSenderFactStrip {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  SenderAddress: string | null;
  VerificationState: 'Confirmed' | 'Matched';
  Facts: InboxSenderFactItem[];
  SummaryLine: string;
}

/** Inline sender disambiguation prompt shown when `>1` distinct records match the sender. */
export interface InboxSenderDisambiguationPayload {
  MessageID: string;
  SenderAddress: string | null;
  SenderName: string | null;
  Prompt: string;
  Reason?: 'ambiguous' | 'shared_role' | 'incomplete';
  Candidates: InboxSenderDisambiguationCandidate[];
}

/** Source attribution for one side of a cross-system factual discrepancy. */
export interface InboxDiscrepancySource {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  FieldName: string;
  Value: string;
}

/** Explicit cross-system discrepancy badge surfaced whenever linked systems disagree. */
export interface InboxCrossSystemDiscrepancy {
  FieldKey: string;
  Label: string;
  Summary: string;
  Severity: 'Warning' | 'Info';
  Sources: InboxDiscrepancySource[];
}

/** Verified live record snapshot used for deterministic context assembly & discrepancy detection. */
export interface VerifiedLinkedRecordSnapshot {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  State: MJInboxEntityLinkEntity['State'];
  Fields: Record<string, unknown>;
}

/** Persisted mapping for one confirmed sender address in `MJ: User Settings`. */
export interface ConfirmedSenderResolutionEntry {
  EntityID: string;
  EntityName: string;
  RecordID: string;
  DisplayName: string;
  ConfirmedAt: string;
}

/** Full deterministic `$0` Front Door payload returned alongside `Inbox.GetThread`. */
export interface InboxDeterministicFrontDoorContext {
  ThreadID: string;
  SenderFactStrip: InboxSenderFactStrip | null;
  SenderDisambiguation: InboxSenderDisambiguationPayload | null;
  Discrepancies: InboxCrossSystemDiscrepancy[];
  VerifiedRecords: VerifiedLinkedRecordSnapshot[];
  /** Primary inbound sender address for current-message identity tracking through drafting (R7-H3). */
  PrimarySenderAddress?: string | null;
  /** True when the current message's sender identity could not be positively reverified (e.g. confirmed target lost access, R7-H3). */
  UnverifiedCurrentSender?: boolean;
  /** Live revocation epoch timestamp so browser caches detect stale state cleanly. */
  EvaluatedAt: string;
}

interface ComparableSemanticDimension {
  Key: string;
  Label: string;
  FieldPatterns: ReadonlyArray<RegExp>;
}

/**
 * Comparable semantic field groups used to surface explicit cross-system discrepancies
 * across 2+ distinct entities (e.g. LMS says CreditStatus='Completed', AMS says CreditStatus='Pending').
 */
const COMPARABLE_DIMENSIONS: ReadonlyArray<ComparableSemanticDimension> = [
  {
    Key: 'credit_completion',
    Label: 'Credit / Completion',
    FieldPatterns: [/^(credit|completion|ce|continuing_?education|course)_?status$/i, /^credits?_?(earned|awarded|status)$/i, /^credits?$/i, /^is_?completed$/i],
  },
  {
    Key: 'membership_status',
    Label: 'Membership Status',
    FieldPatterns: [/^(membership_?status|member_?status)$/i],
  },
  {
    Key: 'account_status',
    Label: 'Account Status',
    FieldPatterns: [/^(account_?status|customer_?status)$/i],
  },
  {
    Key: 'enrollment_status',
    Label: 'Enrollment Status',
    FieldPatterns: [/^(enrollment_?status|registration_?status)$/i],
  },
  {
    Key: 'subscription_status',
    Label: 'Subscription Status',
    FieldPatterns: [/^(subscription_?status|plan_?status)$/i],
  },
  {
    Key: 'status',
    Label: 'Status',
    FieldPatterns: [/^status$/i],
  },
  {
    Key: 'title_role',
    Label: 'Title / Role',
    FieldPatterns: [/^(job_?)?title$/i, /^role(_?name)?$/i, /^committee_?role$/i],
  },
  {
    Key: 'organization',
    Label: 'Organization',
    FieldPatterns: [/^(company|organization|account|employer)(_?name)?$/i],
  },
  {
    Key: 'owner',
    Label: 'Owner',
    FieldPatterns: [/^(owner|assigned_?to|account_?manager)(_?name)?$/i],
  },
  {
    Key: 'tier_plan',
    Label: 'Membership / Plan',
    FieldPatterns: [/^(membership_?)?(tier|level|plan|type)$/i],
  },
];

/**
 * Extracts strictly opaque sender candidate identifiers (`EntityID`, `EntityName`, `RecordID`,
 * `MatchedBy`) from message metadata. Any legacy persisted `DisplayName`, `Email`, `Subtitle`, or
 * `Fields` are discarded so business-record data is ALWAYS reconstructed live under caller RLS/FLS (R1-C3).
 */
export function ExtractSenderCandidatesFromMetadata(
  metadataJson: string | null | undefined,
): InboxSenderDisambiguationCandidate[] {
  if (!metadataJson || !metadataJson.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    const raw = (parsed as Record<string, unknown>)['senderCandidates'];
    if (!Array.isArray(raw)) {
      return [];
    }
    const out: InboxSenderDisambiguationCandidate[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const entityId = typeof obj['EntityID'] === 'string' ? obj['EntityID'].trim() : '';
      const entityName = typeof obj['EntityName'] === 'string' ? obj['EntityName'].trim() : '';
      const recordId = typeof obj['RecordID'] === 'string' ? obj['RecordID'].trim() : '';
      // Standardize durable candidate contract on opaque EntityID + RecordID; EntityName is resolved live from metadata (R2-M1).
      if (!entityId || !recordId) continue;
      const matchedBy =
        obj['MatchedBy'] === 'ExactEmail' || obj['MatchedBy'] === 'Domain' || obj['MatchedBy'] === 'DisplayName'
          ? obj['MatchedBy']
          : 'DisplayName';
      out.push({
        EntityID: entityId,
        EntityName: entityName,
        RecordID: recordId,
        DisplayName: '',
        Email: null,
        Subtitle: null,
        MatchedBy: matchedBy,
        Fields: {},
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Strips `senderCandidates` and any candidate display snapshot properties from a raw message
 * `MetadataJSON` string before returning it to clients so shared mailbox readers or post-revocation
 * callers never receive unverified business-record snapshots via message metadata (R1-C3).
 */
export function ExtractSenderDisambiguationReasonFromMetadata(
  metadataJson: string | null | undefined,
): 'ambiguous' | 'shared_role' | 'incomplete' | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = (parsed as Record<string, unknown>)['senderDisambiguationReason'];
    if (raw === 'ambiguous' || raw === 'shared_role' || raw === 'incomplete') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function StripSenderCandidatesFromMetadataJSON(metadataJson: string | null | undefined): string | null {
  if (!metadataJson || !metadataJson.trim()) {
    return metadataJson ?? null;
  }
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return metadataJson;
    }
    const obj = parsed as Record<string, unknown>;
    if (!('senderCandidates' in obj)) {
      return metadataJson;
    }
    const copy: Record<string, unknown> = { ...obj };
    delete copy['senderCandidates'];
    delete copy['senderDisambiguationReason'];
    return Object.keys(copy).length > 0 ? JSON.stringify(copy) : null;
  } catch {
    return metadataJson;
  }
}

/**
 * Pure deterministic `$0` cross-system discrepancy detector.
 * Compares live RLS/FLS-verified fields across 2+ distinct linked entities and emits explicit
 * discrepancy badges whenever comparable values disagree — never silently smoothing conflicts.
 */
function extractSubjectKeysForRecord(rec: VerifiedLinkedRecordSnapshot): string[] {
  const keys: string[] = [];
  const nameNorm = rec.DisplayName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (nameNorm.length >= 2) {
    keys.push(`name:${nameNorm}`);
  }
  for (const [k, v] of Object.entries(rec.Fields)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim().toLowerCase();
    if (!trimmed) continue;
    if (/email/i.test(k) && trimmed.includes('@')) {
      keys.push(`email:${trimmed}`);
    }
  }
  return keys;
}

function recordsShareSubject(a: VerifiedLinkedRecordSnapshot, b: VerifiedLinkedRecordSnapshot): boolean {
  const emailsA = new Set(extractRecordEmails(a.Fields));
  const emailsB = new Set(extractRecordEmails(b.Fields));
  // If both records carry populated email addresses that do not overlap, they are distinct people (R2-M3).
  if (emailsA.size > 0 && emailsB.size > 0) {
    for (const ea of emailsA) {
      if (emailsB.has(ea)) return true;
    }
    return false;
  }
  const keysA = new Set(extractSubjectKeysForRecord(a));
  if (keysA.size === 0) return false;
  for (const key of extractSubjectKeysForRecord(b)) {
    if (keysA.has(key)) return true;
  }
  return false;
}

export function DetectCrossSystemDiscrepancies(
  records: ReadonlyArray<VerifiedLinkedRecordSnapshot>,
): InboxCrossSystemDiscrepancy[] {
  if (records.length < 2) {
    return [];
  }
  const discrepancies: InboxCrossSystemDiscrepancy[] = [];

  for (const dim of COMPARABLE_DIMENSIONS) {
    const matchedEntries: Array<{ Rec: VerifiedLinkedRecordSnapshot; Source: InboxDiscrepancySource }> = [];
    const seenRecordKeys = new Set<string>();

    for (const rec of records) {
      const recKey = `${rec.EntityID.toLowerCase()}|${rec.RecordID.toLowerCase()}`;
      if (seenRecordKeys.has(recKey)) continue;
      if (dim.Key === 'status' && /case|ticket|issue|task|incident|request/i.test(rec.EntityName)) {
        continue;
      }
      const matchedField = findFirstMatchingField(rec.Fields, dim.FieldPatterns);
      if (!matchedField) continue;
      seenRecordKeys.add(recKey);
      matchedEntries.push({
        Rec: rec,
        Source: {
          EntityID: rec.EntityID,
          EntityName: rec.EntityName,
          RecordID: rec.RecordID,
          DisplayName: rec.DisplayName,
          FieldName: matchedField.FieldName,
          Value: matchedField.DisplayValue,
        },
      });
    }

    if (matchedEntries.length < 2) {
      continue;
    }

    const recordsEmailCompatible = (a: VerifiedLinkedRecordSnapshot, b: VerifiedLinkedRecordSnapshot): boolean => {
      const ea = new Set(extractRecordEmails(a.Fields));
      const eb = new Set(extractRecordEmails(b.Fields));
      if (ea.size === 0 || eb.size === 0) return true;
      for (const e of ea) {
        if (eb.has(e)) return true;
      }
      return false;
    };
    // Process records WITH emails first so an email-less same-name record can NEVER bridge two conflicting email identities (R2-M3).
    const orderedEntries = [...matchedEntries].sort((a, b) => {
      const hasA = extractRecordEmails(a.Rec.Fields).length > 0 ? 0 : 1;
      const hasB = extractRecordEmails(b.Rec.Fields).length > 0 ? 0 : 1;
      return hasA - hasB;
    });
    const subjectClusters: Array<{
      Entries: Array<{ Rec: VerifiedLinkedRecordSnapshot; Source: InboxDiscrepancySource }>;
      Emails: Set<string>;
    }> = [];
    for (const entry of orderedEntries) {
      const entryEmails = extractRecordEmails(entry.Rec.Fields);
      const cluster = subjectClusters.find((c) => {
        if (c.Emails.size > 0 && entryEmails.length > 0 && !entryEmails.some((e) => c.Emails.has(e))) {
          return false;
        }
        return (
          c.Entries.some((other) => recordsShareSubject(other.Rec, entry.Rec)) &&
          c.Entries.every((other) => recordsEmailCompatible(other.Rec, entry.Rec))
        );
      });
      if (cluster) {
        cluster.Entries.push(entry);
        for (const e of entryEmails) cluster.Emails.add(e);
      } else {
        subjectClusters.push({ Entries: [entry], Emails: new Set(entryEmails) });
      }
    }

    for (const clusterObj of subjectClusters) {
      const cluster = clusterObj.Entries;
      if (cluster.length < 2) continue;
      const sources = cluster.map((e) => e.Source);
      const distinctEntityIds = new Set(sources.map((s) => s.EntityID.toLowerCase()));
      const normalizedValues = new Set(sources.map((s) => normalizeComparableValue(s.Value)));
      if (distinctEntityIds.size >= 2 && normalizedValues.size >= 2) {
        const pairs = sources.map((s) => `${formatShortEntityName(s.EntityName)} says "${s.Value}"`);
        discrepancies.push({
          FieldKey: dim.Key,
          Label: `${dim.Label} conflict`,
          Summary: `${dim.Label} conflict: ${pairs.join(' vs ')}`,
          Severity: 'Warning',
          Sources: sources,
        });
      }
    }
  }

  return discrepancies;
}

/**
 * Builds concise 1-line verified facts from a live RLS/FLS-verified record snapshot.
 */
export function BuildSenderFactItems(
  fields: Record<string, unknown>,
  displayName: string,
  senderAddress: string | null,
): InboxSenderFactItem[] {
  const skipLower = new Set<string>([
    'id',
    'name',
    'fullname',
    'displayname',
    'email',
    'emailaddress',
    '__mj_createdat',
    '__mj_updatedat',
  ]);
  const displayLower = displayName.trim().toLowerCase();
  const addrLower = senderAddress?.trim().toLowerCase() ?? '';
  const items: InboxSenderFactItem[] = [];

  for (const [key, raw] of Object.entries(fields)) {
    if (items.length >= MAX_SENDER_FACT_ITEMS) break;
    if (skipLower.has(key.toLowerCase()) || key.endsWith('ID')) continue;
    const formatted = formatFactScalar(raw);
    if (!formatted) continue;
    const valLower = formatted.toLowerCase();
    if (valLower === displayLower || (addrLower && valLower === addrLower)) continue;
    items.push({
      Label: humanizeFieldLabel(key),
      Value: formatted,
    });
  }

  return items;
}

/**
 * Formats the single-line verified sender fact strip text (`DisplayName · Fact 1 · Fact 2`).
 */
export function FormatSenderFactStripLine(
  displayName: string,
  entityName: string,
  facts: ReadonlyArray<InboxSenderFactItem>,
): string {
  const parts: string[] = [displayName];
  if (facts.length === 0) {
    parts.push(formatShortEntityName(entityName));
  } else {
    for (const f of facts.slice(0, MAX_SENDER_FACT_ITEMS)) {
      parts.push(`${f.Label}: ${f.Value}`);
    }
  }
  return parts.join(' · ');
}

/**
 * Loads the user's confirmed `(senderAddress -> record)` resolutions from `MJ: User Settings`.
 */
export async function LoadConfirmedSenderResolutions(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<Map<string, ConfirmedSenderResolutionEntry>> {
  const out = new Map<string, ConfirmedSenderResolutionEntry>();
  if (!provider.EntityByName('MJ: User Settings')) {
    return out;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<Pick<MJUserSettingEntity, 'Value'>>(
    {
      EntityName: 'MJ: User Settings',
      ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY)}'`,
      Fields: ['Value'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    user,
  );
  if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
    return out;
  }
  const raw = res.Results[0]?.Value;
  if (!raw || !raw.trim()) {
    return out;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return out;
    }
    for (const [addr, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const entry = val as Record<string, unknown>;
      const entityId = typeof entry['EntityID'] === 'string' ? entry['EntityID'].trim() : '';
      const entityName = typeof entry['EntityName'] === 'string' ? entry['EntityName'].trim() : '';
      const recordId = typeof entry['RecordID'] === 'string' ? entry['RecordID'].trim() : '';
      const displayName = typeof entry['DisplayName'] === 'string' ? entry['DisplayName'].trim() : '';
      if (entityId && entityName && recordId && displayName) {
        out.set(addr.trim().toLowerCase(), {
          EntityID: entityId,
          EntityName: entityName,
          RecordID: recordId,
          DisplayName: displayName,
          ConfirmedAt: typeof entry['ConfirmedAt'] === 'string' ? entry['ConfirmedAt'] : new Date().toISOString(),
        });
      }
    }
  } catch {
    return out;
  }
  return out;
}

/**
 * Persists a confirmed `(senderAddress -> record)` mapping into `MJ: User Settings` for
 * non-shared email addresses so the user answers sender disambiguation once, never twice.
 */
export async function SaveConfirmedSenderResolution(
  provider: IMetadataProvider,
  user: UserInfo,
  senderAddress: string | null | undefined,
  entry: ConfirmedSenderResolutionEntry,
): Promise<boolean> {
  if (!senderAddress || IsSharedRoleEmailAddress(senderAddress) || !provider.EntityByName('MJ: User Settings')) {
    return false;
  }
  const normalizedAddr = senderAddress.trim().toLowerCase();
  const existing = await LoadConfirmedSenderResolutions(provider, user);
  existing.set(normalizedAddr, entry);

  const serialized = JSON.stringify(Object.fromEntries(existing.entries()));
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<MJUserSettingEntity>(
    {
      EntityName: 'MJ: User Settings',
      ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Setting = '${EscapeSQLString(INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY)}'`,
      MaxRows: 1,
      ResultType: 'entity_object',
    },
    user,
  );
  const settingRow =
    res.Success && res.Results.length > 0
      ? res.Results[0]!
      : await provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', user);
  if (!settingRow.IsSaved) {
    settingRow.UserID = user.ID;
    settingRow.Setting = INBOX_CONFIRMED_SENDER_RESOLUTIONS_SETTING_KEY;
  }
  settingRow.Value = serialized;
  return settingRow.Save();
}

/**
 * Computes the complete `$0` deterministic Front Door context for a thread under live caller RLS/FLS:
 * - Re-verifies every linked record AND every disambiguation candidate live via `VerifyLiveRecordAccess`.
 * - Suppresses the sender fact strip whenever the sender is unverified or ambiguous.
 * - Surfaces explicit cross-system discrepancy badges whenever verified linked records disagree.
 */
export type InboxFrontDoorVerifyCache = Map<string, ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>>;

export async function BuildDeterministicFrontDoorContext(
  provider: IMetadataProvider,
  user: UserInfo,
  thread: MJInboxThreadEntity,
  messages: ReadonlyArray<MJInboxMessageEntity>,
  verifiedLinks: ReadonlyArray<MJInboxEntityLinkEntity>,
  resolver: DeterministicT0Resolver = new DeterministicT0Resolver(),
  sharedVerifyCache?: InboxFrontDoorVerifyCache,
  preProjectionAnchoredLinkIds?: ReadonlySet<string>,
): Promise<InboxDeterministicFrontDoorContext> {
  const principal = CreatePrincipalContext(user);
  const primaryInbound = findPrimaryInboundMessage(messages);
  const senderAddr = primaryInbound?.SenderAddress?.trim() || null;
  const senderName = primaryInbound?.SenderName?.trim() || null;

  // 1. Live-verify every active/confirmed linked record under caller RLS/FLS (reusing shared request cache, R2-L1).
  const activeOrConfirmedLinks = verifiedLinks.filter(
    (l) => l.State === 'Confirmed' || l.State === 'Active',
  );
  const verifiedRecords: VerifiedLinkedRecordSnapshot[] = [];
  const seenRecordKeys = new Set<string>();

  type LiveAccessPromise = ReturnType<DeterministicT0Resolver['VerifyLiveRecordAccess']>;
  const verifyCache = sharedVerifyCache ?? new Map<string, LiveAccessPromise>();
  const verifyOnce = (entityId: string, recordId: string): LiveAccessPromise => {
    const key = `${entityId.trim().toLowerCase()}|${recordId.trim().toLowerCase()}`;
    let p = verifyCache.get(key);
    if (!p) {
      p = resolver.VerifyLiveRecordAccess(provider, principal, entityId, recordId);
      verifyCache.set(key, p);
    }
    return p;
  };

  // 1. Live-verify every Active/Confirmed link on the thread in parallel under caller RLS/FLS.
  const activeLinks: MJInboxEntityLinkEntity[] = [];
  // Prioritize current-message Confirmed sender links over earlier Active links during deduplication (R2-H1).
  const primaryIdLower = primaryInbound?.ID?.trim().toLowerCase() ?? '';
  const prioritizedLinks = [...verifiedLinks].sort((a, b) => {
    const rank = (l: MJInboxEntityLinkEntity): number => {
      const isCurrentMsg = Boolean(primaryIdLower && l.MessageID && l.MessageID.trim().toLowerCase() === primaryIdLower);
      if (l.State === 'Confirmed' && IsSenderConfirmationLink(l) && isCurrentMsg) return 0;
      if (l.State === 'Confirmed' && isCurrentMsg) return 1;
      if (l.State === 'Confirmed') return 2;
      if (isCurrentMsg) return 3;
      return 4;
    };
    return rank(a) - rank(b);
  });
  for (const link of prioritizedLinks) {
    if (link.State !== 'Active' && link.State !== 'Confirmed') continue;
    const recKey = `${link.TargetEntityID.toLowerCase()}|${link.TargetRecordID.toLowerCase()}`;
    if (seenRecordKeys.has(recKey)) continue;
    seenRecordKeys.add(recKey);
    activeLinks.push(link);
  }
  const linkAccessResults = await Promise.all(
    activeLinks.map((link) => verifyOnce(link.TargetEntityID, link.TargetRecordID)),
  );
  for (let i = 0; i < activeLinks.length; i++) {
    const link = activeLinks[i]!;
    const access = linkAccessResults[i]!;
    if (!access.Allowed) {
      continue;
    }
    verifiedRecords.push({
      EntityID: link.TargetEntityID,
      EntityName: access.EntityName ?? link.TargetEntity ?? 'Record',
      RecordID: link.TargetRecordID,
      DisplayName: access.DisplayName ?? access.ResolvedName ?? link.TargetRecordID,
      State: link.State === 'Confirmed' ? 'Confirmed' : 'Active',
      Fields: access.Fields ?? {},
    });
  }

  // 2. Check for persisted unresolved opaque sender candidate identifiers on the primary inbound message.
  const rawCandidates = primaryInbound ? ExtractSenderCandidatesFromMetadata(primaryInbound.MetadataJSON) : [];
  const persistedReason = primaryInbound ? ExtractSenderDisambiguationReasonFromMetadata(primaryInbound.MetadataJSON) : null;
  const isSharedRoleSender = Boolean(senderAddr && IsSharedRoleEmailAddress(senderAddr));
  const requiresSingleCandidateConfirmation = isSharedRoleSender || persistedReason === 'shared_role' || persistedReason === 'incomplete';

  const confirmedSenderLink = findConfirmedLinkMatchingSender(
    verifiedLinks,
    verifiedRecords,
    primaryInbound?.ID ?? null,
    senderAddr,
    senderName,
    rawCandidates,
  );

  let senderDisambiguation: InboxSenderDisambiguationPayload | null = null;
  if (!confirmedSenderLink && (rawCandidates.length > 1 || (requiresSingleCandidateConfirmation && rawCandidates.length === 1)) && primaryInbound) {
    // Reconstruct 100% of candidate display/email/subtitle/fields strictly from live caller-authorized reads (R1-C3).
    const candidateAccessResults = await Promise.all(
      rawCandidates.map((c) => verifyOnce(c.EntityID, c.RecordID)),
    );
    const liveCandidates: InboxSenderDisambiguationCandidate[] = [];
    for (let i = 0; i < rawCandidates.length; i++) {
      const candidate = rawCandidates[i]!;
      const access = candidateAccessResults[i]!;
      if (!access.Allowed) {
        continue;
      }
      const fields = access.Fields ?? {};
      const liveEntityName =
        access.EntityName ||
        (typeof provider.EntityByID === 'function' ? provider.EntityByID(candidate.EntityID)?.Name : undefined) ||
        candidate.EntityName ||
        '';
      const liveDisplayName = access.DisplayName ?? access.ResolvedName ?? candidate.RecordID;
      const liveEmail = extractFirstEmailFromFields(fields);
      const facts = BuildSenderFactItems(fields, liveDisplayName, senderAddr);
      liveCandidates.push({
        EntityID: candidate.EntityID,
        EntityName: liveEntityName,
        RecordID: candidate.RecordID,
        DisplayName: liveDisplayName,
        Email: liveEmail,
        Subtitle:
          facts.length > 0
            ? facts.map((f) => `${f.Label}: ${f.Value}`).join(' · ')
            : formatShortEntityName(liveEntityName),
        MatchedBy: candidate.MatchedBy,
        Fields: fields,
      });
    }
    // Preserve unresolved ambiguity even when caller RLS leaves only 1 readable candidate — NEVER auto-promote (R2-M2).
    const wasAmbiguousCandidateSet = rawCandidates.length > 1 || persistedReason === 'ambiguous';
    if (liveCandidates.length >= 1 && (liveCandidates.length > 1 || wasAmbiguousCandidateSet || requiresSingleCandidateConfirmation)) {
      const whoLabel = senderName || senderAddr || 'sender';
      const effectiveReason: 'ambiguous' | 'shared_role' | 'incomplete' =
        liveCandidates.length > 1 || wasAmbiguousCandidateSet
          ? 'ambiguous'
          : isSharedRoleSender || persistedReason === 'shared_role'
            ? 'shared_role'
            : 'incomplete';
      senderDisambiguation = {
        MessageID: primaryInbound.ID,
        SenderAddress: senderAddr,
        SenderName: senderName,
        Prompt:
          effectiveReason === 'shared_role'
            ? `Confirm contact for shared address ${senderAddr ?? whoLabel}?`
            : effectiveReason === 'incomplete'
              ? `Confirm ${whoLabel} (partial match)?`
              : liveCandidates.length === 1
                ? `Confirm ${whoLabel}?`
                : `Which ${whoLabel}?`,
        Reason: effectiveReason,
        Candidates: liveCandidates,
      };
    }
  }

  // 3. Build 1-line verified sender fact strip ONLY when CURRENT message sender is unambiguous and live-verified (R2-H1).
  // Derive sender Confirmation state EXCLUSIVELY from current-message sender-confirmation links —
  // never let an older message's Confirmed link upgrade or re-rank a current Active link!
  let senderFactStrip: InboxSenderFactStrip | null = null;
  if (!senderDisambiguation) {
    const currentMsgConfirmedSenderKeys = new Set<string>();
    const currentMsgRecordKeys = new Set<string>();
    if (primaryIdLower) {
      for (const l of verifiedLinks) {
        if (l.State !== 'Active' && l.State !== 'Confirmed') continue;
        if (l.MessageID && l.MessageID.trim().toLowerCase() === primaryIdLower) {
          const rk = `${l.TargetEntityID.trim().toLowerCase()}|${l.TargetRecordID.trim().toLowerCase()}`;
          currentMsgRecordKeys.add(rk);
          if (l.State === 'Confirmed' && IsSenderConfirmationLink(l)) {
            currentMsgConfirmedSenderKeys.add(rk);
          }
        }
      }
    }
    // R7-H3: Detect upfront whether an explicit current-message sender confirmation became unreadable so we NEVER
    // fall back to a body-anchored reference or unrelated active link as the external recipient identity!
    const preVerifiedKeySet = new Set(
      verifiedRecords.map((r) => `${r.EntityID.trim().toLowerCase()}|${r.RecordID.trim().toLowerCase()}`),
    );
    const isBodyAnchoredLink = (l: MJInboxEntityLinkEntity): boolean =>
      Boolean(
        (l.TextQuoteAnchorJSON && l.TextQuoteAnchorJSON.trim().length > 0) ||
          (l.ID && preProjectionAnchoredLinkIds?.has(l.ID.trim().toLowerCase())),
      );
    const hasUnreadableExplicitCurrentSender = Boolean(
      primaryIdLower &&
        activeLinks.some(
          (l) =>
            l.State === 'Confirmed' &&
            !isBodyAnchoredLink(l) &&
            l.MessageID &&
            l.MessageID.trim().toLowerCase() === primaryIdLower &&
            IsSenderConfirmationLink(l) &&
            !preVerifiedKeySet.has(`${l.TargetEntityID.trim().toLowerCase()}|${l.TargetRecordID.trim().toLowerCase()}`),
        ),
    );
    let senderRecord: VerifiedLinkedRecordSnapshot | null = hasUnreadableExplicitCurrentSender ? null : confirmedSenderLink;
    let isCurrentMsgConfirmed = Boolean(
      senderRecord &&
        currentMsgConfirmedSenderKeys.has(
          `${senderRecord.EntityID.trim().toLowerCase()}|${senderRecord.RecordID.trim().toLowerCase()}`,
        ),
    );
    if (!senderRecord && !hasUnreadableExplicitCurrentSender && !requiresSingleCandidateConfirmation && rawCandidates.length === 0) {
      // R2-H1 & R7-H3: Preserve ORIGINAL current-message link order, strip historical Confirmed state, AND
      // strictly exclude body-anchored inline references (both visible TextQuoteAnchorJSON and pre-projection anchored IDs)!
      const verifiedByRecKey = new Map<string, VerifiedLinkedRecordSnapshot>();
      for (const r of verifiedRecords) {
        verifiedByRecKey.set(`${r.EntityID.trim().toLowerCase()}|${r.RecordID.trim().toLowerCase()}`, r);
      }
      const eligibleRecords: VerifiedLinkedRecordSnapshot[] = [];
      if (primaryIdLower) {
        const seenCurrentKeys = new Set<string>();
        for (const l of verifiedLinks) {
          if (l.State !== 'Active' && l.State !== 'Confirmed') continue;
          if (isBodyAnchoredLink(l)) continue;
          if (!l.MessageID || l.MessageID.trim().toLowerCase() !== primaryIdLower) continue;
          const rk = `${l.TargetEntityID.trim().toLowerCase()}|${l.TargetRecordID.trim().toLowerCase()}`;
          if (seenCurrentKeys.has(rk)) continue;
          seenCurrentKeys.add(rk);
          const snap = verifiedByRecKey.get(rk);
          if (snap) {
            eligibleRecords.push({
              ...snap,
              State: currentMsgConfirmedSenderKeys.has(rk) ? ('Confirmed' as const) : ('Active' as const),
            });
          }
        }
      } else {
        for (const r of verifiedRecords) {
          const rk = `${r.EntityID.trim().toLowerCase()}|${r.RecordID.trim().toLowerCase()}`;
          eligibleRecords.push({
            ...r,
            State: currentMsgConfirmedSenderKeys.has(rk) ? ('Confirmed' as const) : ('Active' as const),
          });
        }
      }
      const selection = selectVerifiedSenderRecord(
        eligibleRecords,
        senderAddr,
        senderName,
        primaryInbound?.ID ?? null,
        verifiedLinks,
      );
      senderRecord = selection.Selected;
      if (senderRecord) {
        isCurrentMsgConfirmed = currentMsgConfirmedSenderKeys.has(
          `${senderRecord.EntityID.trim().toLowerCase()}|${senderRecord.RecordID.trim().toLowerCase()}`,
        );
      } else if (selection.TiedCandidates.length >= 2 && primaryInbound) {
        // R7-H3: Construct an actionable disambiguation picker when >=2 current records tie without confirmation!
        const whoLabel = senderName || senderAddr || 'sender';
        senderDisambiguation = {
          MessageID: primaryInbound.ID,
          SenderAddress: senderAddr,
          SenderName: senderName,
          Prompt: `Which ${whoLabel}?`,
          Reason: 'ambiguous',
          Candidates: selection.TiedCandidates.map((cand) => {
            const candEmail = extractFirstEmailFromFields(cand.Fields);
            const candFacts = BuildSenderFactItems(cand.Fields, cand.DisplayName, senderAddr);
            return {
              EntityID: cand.EntityID,
              EntityName: cand.EntityName,
              RecordID: cand.RecordID,
              DisplayName: cand.DisplayName,
              Email: candEmail,
              Subtitle:
                candFacts.length > 0
                  ? candFacts.map((f) => `${f.Label}: ${f.Value}`).join(' · ')
                  : formatShortEntityName(cand.EntityName),
              MatchedBy: candEmail && senderAddr && candEmail.toLowerCase() === senderAddr.toLowerCase() ? 'ExactEmail' : 'DisplayName',
              Fields: cand.Fields,
            };
          }),
        };
      }
    }
    if (senderRecord) {
      const facts = BuildSenderFactItems(senderRecord.Fields, senderRecord.DisplayName, senderAddr);
      senderFactStrip = {
        EntityID: senderRecord.EntityID,
        EntityName: senderRecord.EntityName,
        RecordID: senderRecord.RecordID,
        DisplayName: senderRecord.DisplayName,
        SenderAddress: senderAddr,
        VerificationState: isCurrentMsgConfirmed ? 'Confirmed' : 'Matched',
        Facts: facts,
        SummaryLine: FormatSenderFactStripLine(senderRecord.DisplayName, senderRecord.EntityName, facts),
      };
    }
  }

  // 4. Detect explicit cross-system discrepancies across live-verified linked records.
  const discrepancies = DetectCrossSystemDiscrepancies(verifiedRecords);

  // R7-H3: Track whether the current message's sender identity is unresolved or its confirmation became unreadable
  // so drafting NEVER promotes a historical same-address contact into PermittedExternalWording!
  const verifiedKeySet = new Set(
    verifiedRecords.map((r) => `${r.EntityID.trim().toLowerCase()}|${r.RecordID.trim().toLowerCase()}`),
  );
  const hasUnreadableCurrentSenderConfirmation = Boolean(
    primaryIdLower &&
      activeLinks.some(
        (l) =>
          l.MessageID &&
          l.MessageID.trim().toLowerCase() === primaryIdLower &&
          IsSenderConfirmationLink(l) &&
          !verifiedKeySet.has(`${l.TargetEntityID.trim().toLowerCase()}|${l.TargetRecordID.trim().toLowerCase()}`),
      ),
  );
  const unverifiedCurrentSender = Boolean(
    senderFactStrip === null &&
      (hasUnreadableCurrentSenderConfirmation || senderDisambiguation !== null || rawCandidates.length > 0),
  );

  return {
    ThreadID: thread.ID,
    SenderFactStrip: senderFactStrip,
    SenderDisambiguation: senderDisambiguation,
    Discrepancies: discrepancies,
    VerifiedRecords: verifiedRecords,
    PrimarySenderAddress: senderAddr,
    UnverifiedCurrentSender: unverifiedCurrentSender,
    EvaluatedAt: new Date().toISOString(),
  };
}

function findPrimaryInboundMessage(messages: ReadonlyArray<MJInboxMessageEntity>): MJInboxMessageEntity | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && !m.IsDraft && m.Direction === 'Inbound') {
      return m;
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && !m.IsDraft) {
      return m;
    }
  }
  return null;
}

/**
 * Projects a freshly live-RLS/FLS-checked {@link InboxDeterministicFrontDoorContext} into
 * structured grounding facts and discrepancies for `Inbox: Draft Reply`. Any record whose
 * access was revoked is absent from `frontDoor.VerifiedRecords`, so withdrawn facts are
 * never injected into fresh draft prompts.
 */
function extractFirstEmailFromFields(fields: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (trimmed.includes('@') && (/email/i.test(k) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed))) {
      return trimmed;
    }
  }
  return null;
}

function extractRecordEmails(fields: Record<string, unknown>): string[] {
  const emails: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim().toLowerCase();
    if (trimmed.includes('@') && (/email/i.test(k) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed))) {
      emails.push(trimmed);
    }
  }
  return emails;
}

export function BuildDraftGroundingFromFrontDoorContext(
  frontDoor: InboxDeterministicFrontDoorContext | null | undefined,
  isExternalAudience: boolean = false,
  recipientAddresses: ReadonlyArray<string> = [],
  audienceResolved: boolean = true,
): {
  VerifiedFacts: string[];
  PermittedExternalWording: string[];
  InternalOnlyDoNotDisclose: string[];
  Discrepancies: string[];
} {
  if (!frontDoor) {
    return {
      VerifiedFacts: [],
      PermittedExternalWording: [],
      InternalOnlyDoNotDisclose: [],
      Discrepancies: [],
    };
  }
  const facts: string[] = [];
  const permittedExternal: string[] = [];
  const internalOnly: string[] = [];

  const isExternallyDisclosableFact = (label: string, entityName: string): boolean => {
    if (/note|internal|audit|incident|ticket|case|slack|teams|graph concept|proposal/i.test(entityName)) {
      return false;
    }
    const normLabel = label.trim().toLowerCase();
    if (/note|internal|risk|score|sentiment|cap|limit|priv|secret|confidential|legal|audit|ticket|case|incident|cost|margin|discount|salary|ssn|tax|password|owner|stage|probability/i.test(normLabel)) {
      return false;
    }
    return EXTERNAL_SAFE_FACT_LABELS.has(normLabel);
  };

  const normalizedRecipients = new Set(
    recipientAddresses
      .map((a) => (typeof a === 'string' ? a.trim().toLowerCase() : ''))
      .filter((a) => a.length > 0),
  );
  const senderAddrLower = frontDoor.SenderFactStrip?.SenderAddress?.trim().toLowerCase() ?? null;
  // Require a positively resolved sole external recipient before admitting recipient-specific external wording (R2-H12).
  // Never substitute the original sender when recipientAddresses is empty/unresolved!
  const soleExternalRecipient = normalizedRecipients.size === 1 ? Array.from(normalizedRecipients)[0]! : null;
  // R2-H12: When audience resolution failed, treat as restricted even if thread flag is false!
  const effectiveRestrictedAudience = isExternalAudience || !audienceResolved;

  if (frontDoor.SenderFactStrip) {
    const strip = frontDoor.SenderFactStrip;
    if (effectiveRestrictedAudience) {
      const stripMatchesSoleRecipient = Boolean(soleExternalRecipient && senderAddrLower && senderAddrLower === soleExternalRecipient);
      if (stripMatchesSoleRecipient) {
        const safeStripFacts = strip.Facts.filter((f) => isExternallyDisclosableFact(f.Label, strip.EntityName));
        const internalStripFacts = strip.Facts.filter((f) => !isExternallyDisclosableFact(f.Label, strip.EntityName));
        const safeSummary =
          safeStripFacts.length > 0
            ? `${strip.DisplayName} · ${safeStripFacts.map((f) => `${f.Label}: ${f.Value}`).join(' · ')}`
            : strip.DisplayName;
        facts.push(`Verified Sender: ${safeSummary}`);
        permittedExternal.push(`Addressing verified contact ${strip.DisplayName}.`);
        if (internalStripFacts.length > 0) {
          internalOnly.push(
            `Sender internal context (${strip.DisplayName}): ${internalStripFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')}`,
          );
        }
      } else {
        internalOnly.push(`Original sender context (NOT sole external recipient — do not disclose): ${strip.SummaryLine}`);
      }
    } else {
      facts.push(`Verified Sender: ${strip.SummaryLine}`);
      permittedExternal.push(`Addressing verified contact ${strip.DisplayName}.`);
    }
  }
  // R7-H3: Preserve ambiguity through drafting and restrict recipient-specific external facts STRICTLY
  // to the single positively established identity for soleExternalRecipient!
  const disambigAddrLower = frontDoor.SenderDisambiguation?.SenderAddress?.trim().toLowerCase() ?? null;
  const disambigAppliesToSoleRecipient = Boolean(
    frontDoor.SenderDisambiguation &&
      (!soleExternalRecipient || !disambigAddrLower || disambigAddrLower === soleExternalRecipient),
  );
  const matchingRecipientRecords = soleExternalRecipient
    ? frontDoor.VerifiedRecords.filter((rec) => {
        const isInt = /note|internal|audit|incident|ticket|case|slack|teams/i.test(rec.EntityName);
        if (isInt) return false;
        return extractRecordEmails(rec.Fields).includes(soleExternalRecipient);
      })
    : [];
  const primarySenderLower = frontDoor.PrimarySenderAddress?.trim().toLowerCase() ?? null;
  const currentSenderUnresolvedForSoleRecipient = Boolean(
    soleExternalRecipient &&
      frontDoor.SenderFactStrip === null &&
      ((frontDoor.UnverifiedCurrentSender && (!primarySenderLower || primarySenderLower === soleExternalRecipient)) ||
        (primarySenderLower && primarySenderLower === soleExternalRecipient)),
  );
  let establishedSoleRecipientKey: string | null = null;
  if (soleExternalRecipient && !disambigAppliesToSoleRecipient && !currentSenderUnresolvedForSoleRecipient) {
    if (
      frontDoor.SenderFactStrip &&
      (!senderAddrLower || senderAddrLower === soleExternalRecipient)
    ) {
      establishedSoleRecipientKey = `${frontDoor.SenderFactStrip.EntityID.trim().toLowerCase()}|${frontDoor.SenderFactStrip.RecordID.trim().toLowerCase()}`;
    } else if (matchingRecipientRecords.length === 1) {
      const soleRec = matchingRecipientRecords[0]!;
      establishedSoleRecipientKey = `${soleRec.EntityID.trim().toLowerCase()}|${soleRec.RecordID.trim().toLowerCase()}`;
    }
  }
  const disambigCandidateKeys = new Set<string>(
    (frontDoor.SenderDisambiguation?.Candidates ?? []).map(
      (c) => `${c.EntityID.trim().toLowerCase()}|${c.RecordID.trim().toLowerCase()}`,
    ),
  );
  if (frontDoor.SenderDisambiguation) {
    internalOnly.push(
      `Sender identity is unresolved/ambiguous (${frontDoor.SenderDisambiguation.Prompt}) — do not assert unconfirmed contact facts.`,
    );
  } else if (currentSenderUnresolvedForSoleRecipient) {
    internalOnly.push(
      'Current message sender identity could not be positively reverified — withhold person-specific external contact facts until confirmed (R7-H3).',
    );
  }

  for (const rec of frontDoor.VerifiedRecords) {
    const recFacts = BuildSenderFactItems(rec.Fields, rec.DisplayName, null);
    const isInternalEntity = /note|internal|audit|incident|ticket|case|slack|teams/i.test(rec.EntityName);
    const recKey = `${rec.EntityID.trim().toLowerCase()}|${rec.RecordID.trim().toLowerCase()}`;
    if (effectiveRestrictedAudience) {
      const recEmails = extractRecordEmails(rec.Fields);
      const isSoleRecipientSubject = Boolean(
        soleExternalRecipient &&
          recEmails.includes(soleExternalRecipient) &&
          establishedSoleRecipientKey !== null &&
          recKey === establishedSoleRecipientKey,
      );
      if (isInternalEntity || !isSoleRecipientSubject) {
        const detail =
          recFacts.length > 0 ? ` (${recFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')})` : '';
        internalOnly.push(`${rec.EntityName} — ${rec.DisplayName}${detail}`);
        continue;
      }
      const safeFacts = recFacts.filter((f) => isExternallyDisclosableFact(f.Label, rec.EntityName));
      const internalFacts = recFacts.filter((f) => !isExternallyDisclosableFact(f.Label, rec.EntityName));
      const safeDetail =
        safeFacts.length > 0 ? ` (${safeFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')})` : '';
      facts.push(`${rec.EntityName} — ${rec.DisplayName}${safeDetail}`);
      if (safeFacts.length > 0) {
        permittedExternal.push(`${rec.DisplayName}: ${safeFacts.map((f) => `${f.Label} is ${f.Value}`).join(', ')}.`);
      }
      if (internalFacts.length > 0) {
        internalOnly.push(
          `${rec.EntityName} — ${rec.DisplayName} (Internal-only fields: ${internalFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')})`,
        );
      }
    } else {
      if (frontDoor.SenderDisambiguation && disambigCandidateKeys.has(recKey)) {
        const detail =
          recFacts.length > 0 ? ` (${recFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')})` : '';
        internalOnly.push(`${rec.EntityName} — ${rec.DisplayName}${detail} (ambiguous candidate — unconfirmed)`);
        continue;
      }
      const detail =
        recFacts.length > 0 ? ` (${recFacts.map((f) => `${f.Label}: ${f.Value}`).join('; ')})` : '';
      facts.push(`${rec.EntityName} — ${rec.DisplayName}${detail}`);
      if (recFacts.length > 0) {
        permittedExternal.push(`${rec.DisplayName}: ${recFacts.map((f) => `${f.Label} is ${f.Value}`).join(', ')}.`);
      }
    }
  }
  const discrepancies = frontDoor.Discrepancies.map((d) => {
    const sources = d.Sources.map((s) => `${s.EntityName} "${s.DisplayName}"=${s.Value}`).join(' vs ');
    return `${d.Label}: ${sources}`;
  });
  if (discrepancies.length > 0) {
    internalOnly.push(...discrepancies.map((d) => `Unreconciled cross-system discrepancy: ${d}`));
  }
  return {
    VerifiedFacts: facts,
    PermittedExternalWording: permittedExternal,
    InternalOnlyDoNotDisclose: internalOnly,
    Discrepancies: discrepancies,
  };
}

function findConfirmedLinkMatchingSender(
  links: ReadonlyArray<MJInboxEntityLinkEntity>,
  verifiedRecords: ReadonlyArray<VerifiedLinkedRecordSnapshot>,
  primaryMessageId: string | null,
  senderAddr: string | null,
  senderName: string | null,
  rawCandidates: ReadonlyArray<InboxSenderDisambiguationCandidate>,
): VerifiedLinkedRecordSnapshot | null {
  const confirmed = verifiedRecords.filter((r) => r.State === 'Confirmed');
  if (confirmed.length === 0) return null;
  const confirmedByKey = new Map<string, VerifiedLinkedRecordSnapshot>();
  for (const r of confirmed) {
    confirmedByKey.set(`${r.EntityID.trim().toLowerCase()}|${r.RecordID.trim().toLowerCase()}`, r);
  }
  // Require sender-specific confirmation provenance on the CURRENT message — NEVER let an earlier message
  // confirmation on a shared or ambiguous address suppress the picker for primaryMessageId (R2-H1).
  if (rawCandidates.length > 0) {
    if (!primaryMessageId) return null;
    const candidateKeys = new Set(
      rawCandidates.map((c) => `${c.EntityID.trim().toLowerCase()}|${c.RecordID.trim().toLowerCase()}`),
    );
    const primaryLower = primaryMessageId.trim().toLowerCase();
    for (const link of links) {
      if (link.State !== 'Confirmed') continue;
      if (!IsSenderConfirmationLink(link)) continue;
      if (link.MessageID && link.MessageID.trim().toLowerCase() === primaryLower) {
        const key = `${link.TargetEntityID.trim().toLowerCase()}|${link.TargetRecordID.trim().toLowerCase()}`;
        if (candidateKeys.has(key) && confirmedByKey.has(key)) {
          return confirmedByKey.get(key)!;
        }
      }
    }
    return null;
  }
  if (primaryMessageId) {
    const primaryLower = primaryMessageId.trim().toLowerCase();
    for (const link of links) {
      if (
        link.State === 'Confirmed' &&
        IsSenderConfirmationLink(link) &&
        link.MessageID &&
        link.MessageID.trim().toLowerCase() === primaryLower
      ) {
        const key = `${link.TargetEntityID.trim().toLowerCase()}|${link.TargetRecordID.trim().toLowerCase()}`;
        if (confirmedByKey.has(key)) return confirmedByKey.get(key)!;
      }
    }
    // Never fall back to an earlier message's confirmed record when primaryMessageId lacks a current confirmation (R2-H1).
    return null;
  }
  return selectVerifiedSenderRecord(confirmed, senderAddr, senderName, primaryMessageId, links).Selected;
}

function selectVerifiedSenderRecord(
  records: ReadonlyArray<VerifiedLinkedRecordSnapshot>,
  senderAddr: string | null,
  senderName: string | null,
  primaryMessageId?: string | null,
  links?: ReadonlyArray<MJInboxEntityLinkEntity>,
): { Selected: VerifiedLinkedRecordSnapshot | null; TiedCandidates: VerifiedLinkedRecordSnapshot[] } {
  if (records.length === 0) return { Selected: null, TiedCandidates: [] };
  const addrLower = senderAddr?.trim().toLowerCase() ?? '';
  const nameLower = senderName?.trim().toLowerCase() ?? '';

  const senderConfirmedLinkKeys = new Set<string>();
  if (primaryMessageId && links) {
    const pmLower = primaryMessageId.trim().toLowerCase();
    for (const link of links) {
      if (link.State !== 'Confirmed') continue;
      if (!link.MessageID || link.MessageID.trim().toLowerCase() !== pmLower) continue;
      if (IsSenderConfirmationLink(link)) {
        senderConfirmedLinkKeys.add(
          `${link.TargetEntityID.trim().toLowerCase()}|${link.TargetRecordID.trim().toLowerCase()}`,
        );
      }
    }
  }

  let best: VerifiedLinkedRecordSnapshot | null = null;
  let bestScore = -1;
  let topCandidates: VerifiedLinkedRecordSnapshot[] = [];
  for (const rec of records) {
    const recEmails = extractRecordEmails(rec.Fields);
    const hasExactEmail = Boolean(addrLower && recEmails.includes(addrLower));
    const hasContradictoryEmail = Boolean(addrLower && recEmails.length > 0 && !hasExactEmail);
    const hasExactName = Boolean(nameLower && rec.DisplayName.trim().toLowerCase() === nameLower);
    const recKey = `${rec.EntityID.trim().toLowerCase()}|${rec.RecordID.trim().toLowerCase()}`;
    const confirmedAsSender = senderConfirmedLinkKeys.has(recKey);

    if (hasContradictoryEmail) {
      continue;
    }
    const hasPositiveEvidence =
      hasExactEmail ||
      confirmedAsSender ||
      (hasExactName && !/graph concept|case|note|ticket|incident|audit|proposal/i.test(rec.EntityName));
    if (!hasPositiveEvidence) {
      continue;
    }

    let score = 0;
    if (hasExactEmail) score += 100;
    if (confirmedAsSender) score += 80;
    if (hasExactName) score += 30;
    if (rec.State === 'Confirmed') score += 25;
    if (rec.EntityName.trim().toLowerCase() !== 'mj: users') score += 20;

    if (score > bestScore) {
      bestScore = score;
      best = rec;
      topCandidates = [rec];
    } else if (score === bestScore && bestScore >= 0) {
      topCandidates.push(rec);
    }
  }
  // R2-H1 & R7-H3: When >=2 distinct current candidates tie on equal evidence without confirmation,
  // preserve ambiguity AND return TiedCandidates so an actionable picker is constructed!
  if (topCandidates.length > 1) {
    return { Selected: null, TiedCandidates: topCandidates };
  }
  return { Selected: best, TiedCandidates: [] };
}

/** Provenance marker stored in `PreflightWarningsJSON` so sender confirmations are cleanly distinguished from unrelated confirmed links (R2-H1, R2-H2). */
export const SENDER_CONFIRMATION_MARKER_JSON = JSON.stringify({ senderConfirmation: true });

export function IsSenderConfirmationLink(
  link: Pick<MJInboxEntityLinkEntity, 'PreflightWarningsJSON' | 'TextQuoteAnchorJSON'>,
): boolean {
  const raw = link.PreflightWarningsJSON;
  if (!raw || !raw.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Boolean(
      parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>)['senderConfirmation'] === true,
    );
  } catch {
    return false;
  }
}

function findFirstMatchingField(
  fields: Record<string, unknown>,
  patterns: ReadonlyArray<RegExp>,
): { FieldName: string; DisplayValue: string } | null {
  for (const [key, raw] of Object.entries(fields)) {
    if (!patterns.some((re) => re.test(key))) continue;
    const formatted = formatFactScalar(raw);
    if (formatted) {
      return { FieldName: key, DisplayValue: formatted };
    }
  }
  return null;
}

function normalizeComparableValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function formatFactScalar(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw ? 'Yes' : 'No';
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (!cleaned) return null;
    return cleaned.length > MAX_FACT_VALUE_CHARS ? `${cleaned.slice(0, MAX_FACT_VALUE_CHARS - 1)}…` : cleaned;
  }
  return null;
}

function humanizeFieldLabel(fieldName: string): string {
  return fieldName
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatShortEntityName(entityName: string): string {
  const colonIdx = entityName.lastIndexOf(':');
  return colonIdx >= 0 ? entityName.slice(colonIdx + 1).trim() : entityName.trim();
}
