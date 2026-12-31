import { InboxIdsEqual, NormalizeInboxRecordKey } from './inbox-ids.js';
import type { InboxEntityLinkModel, InboxThreadModel } from '../types/inbox-models.js';

/** Coalesced Connected Record group: one primary card plus optional folded secondary entity records. */
export interface InboxCoalescedConnectedRecord {
  Primary: InboxEntityLinkModel;
  Secondary: InboxEntityLinkModel[];
}

/** Match the canonical record across multiple text anchors without losing the per-message anchors. */
export function InboxRecordKey(link: InboxEntityLinkModel): string {
  const entity = link.EntityID.trim() || link.EntityName.trim();
  return JSON.stringify([entity.toLowerCase(), NormalizeInboxRecordKey(link.RecordID)]);
}

/** Only consume the host's principal-scoped links. Never infer record access from body text. */
export function CollectInboxRecordLinks(thread: InboxThreadModel): InboxEntityLinkModel[] {
  const links = [
    ...thread.EntityLinks,
    ...(thread.RecordLinks ?? []),
    ...(thread.EntityReferences ?? []),
    ...thread.Messages.flatMap(message => [
      ...(message.EntityLinks ?? []),
      ...(message.RecordLinks ?? []),
      ...(message.EntityReferences ?? []),
    ].map(link => link.MessageID ? link : { ...link, MessageID: message.ID })),
  ];
  const scoped = links.filter(link => InboxIdsEqual(link.ThreadID, thread.ID));
  const removed = new Set(scoped.filter(link => link.State === 'Dismissed' || link.State === 'Retracted')
    .map(link => link.ID.toLowerCase()));
  return scoped.filter(link => link.RecordID.trim() && !removed.has(link.ID.toLowerCase()));
}

/** Prefer a confirmed anchor, then the highest confidence match for the same entity and record. */
function bestPerTarget(links: readonly InboxEntityLinkModel[]): InboxEntityLinkModel[] {
  const unique = new Map<string, InboxEntityLinkModel>();
  for (const link of links) {
    const key = InboxRecordKey(link);
    const prev = unique.get(key);
    if (!prev) {
      unique.set(key, link);
      continue;
    }
    const confirmed = link.State === 'Confirmed';
    const wasConfirmed = prev.State === 'Confirmed';
    const prefer = confirmed !== wasConfirmed ? confirmed : (link.Confidence ?? 0) > (prev.Confidence ?? 0);
    const best = prefer ? link : prev;
    const summary = best.Preview ?? prev.Preview ?? link.Preview;
    unique.set(key, summary ? { ...best, Preview: summary } : best);
  }
  return [...unique.values()];
}

export function SelectInboxConnectedRecords(links: readonly InboxEntityLinkModel[]): InboxEntityLinkModel[] {
  return ExcludeInboxRailDuplicates(
    bestPerTarget(links.filter(link => link.SourceOrigin !== 'SemanticSpan' || link.State === 'Confirmed')), [],
  );
}

interface TargetIdentity {
  EntityID?: string;
  EntityName: string;
  RecordID: string;
  StorageAccountID?: string | null;
  StorageObjectID?: string | null;
  StoragePath?: string | null;
  TargetKind?: string;
}

/** A storage result can use an object key where the Inbox uses a Graph Concept pointer. */
export function InboxTargetAliases(target: TargetIdentity): string[] {
  const record = NormalizeInboxRecordKey(target.RecordID);
  const aliases: string[] = [];
  const account = target.StorageAccountID?.trim().toLowerCase();
  for (const coordinate of [target.StorageObjectID, target.StoragePath]) {
    if (account && coordinate?.trim()) aliases.push(JSON.stringify(['storage', account, coordinate.trim().toLowerCase()]));
  }
  // External search rows may reuse an object key across accounts.
  if (target.TargetKind !== 'ExternalStorageFile' || InboxIdsEqual(target.EntityName, 'MJ: Graph Concepts') || !aliases.length) {
    aliases.push(JSON.stringify(['name', target.EntityName.trim().toLowerCase(), record]));
    if (target.EntityID) aliases.push(JSON.stringify(['id', target.EntityID.trim().toLowerCase(), record]));
  }
  return aliases;
}

export function ExcludeInboxRailDuplicates<T extends TargetIdentity>(
  items: readonly T[], occupied: readonly TargetIdentity[],
): T[] {
  const seen = new Set(occupied.flatMap(InboxTargetAliases));
  return items.filter(item => {
    const aliases = InboxTargetAliases(item);
    const duplicate = aliases.some(key => seen.has(key));
    for (const alias of aliases) seen.add(alias);
    return !duplicate;
  });
}

export function SelectInboxRelatedMentions(links: readonly InboxEntityLinkModel[]): InboxEntityLinkModel[] {
  return ExcludeInboxRailDuplicates(
    bestPerTarget(links.filter(link => link.SourceOrigin === 'SemanticSpan' && link.State === 'Active')),
    SelectInboxConnectedRecords(links),
  );
}

const EMAIL_EXTRACT_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;

function normalizeEntityLabel(entityName: string): string {
  return entityName
    .trim()
    .replace(/^MJ\s*:\s*/i, '')
    .replace(/^MJ_[A-Za-z0-9_]+\s*:\s*/i, '')
    .trim()
    .toLowerCase();
}

type EntityConceptualBucket = 'person' | 'org' | 'other';

function classifyEntityBucket(entityName: string): EntityConceptualBucket {
  const norm = normalizeEntityLabel(entityName);
  if (/\b(people|person|contact|contacts|member|members|user|users|employee|employees|attendee|attendees|lead|leads)\b/.test(norm)) {
    return 'person';
  }
  if (/\b(organization|organizations|company|companies|account|accounts|sales account|sales accounts|customer|customers|sponsor|sponsors|vendor|vendors)\b/.test(norm)) {
    return 'org';
  }
  return 'other';
}

function entityRichnessRank(link: InboxEntityLinkModel): number {
  const norm = normalizeEntityLabel(link.EntityName);
  if (norm === 'users' || norm === 'user') return 10;
  if (/\b(people|person|contacts|contact|members|member)\b/.test(norm)) return 90;
  if (/\b(sales accounts|sales account|organizations|organization|companies|company|accounts|account)\b/.test(norm)) return 85;
  return 60;
}

function extractNormalizedEmail(link: InboxEntityLinkModel): string | null {
  const previewFields = link.Preview?.Fields ?? [];
  for (const field of previewFields) {
    const val = (field.Value ?? '').trim();
    const m = EMAIL_EXTRACT_RE.exec(val);
    if (m) return m[0].toLowerCase();
  }
  const fromDisplay = EMAIL_EXTRACT_RE.exec(link.DisplayName ?? '');
  if (fromDisplay) return fromDisplay[0].toLowerCase();
  const fromMatched = EMAIL_EXTRACT_RE.exec(link.MatchedText ?? '');
  if (fromMatched) return fromMatched[0].toLowerCase();
  return null;
}

function extractNormalizedDisplayName(link: InboxEntityLinkModel): string | null {
  const raw = (link.Preview?.Title || link.DisplayName || '').trim();
  if (!raw || EMAIL_EXTRACT_RE.test(raw)) return null;
  const norm = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return norm.length >= 3 ? norm : null;
}

function pickHigherPriorityPrimary(a: InboxEntityLinkModel, b: InboxEntityLinkModel): InboxEntityLinkModel {
  const rankA = entityRichnessRank(a);
  const rankB = entityRichnessRank(b);
  if (rankA !== rankB) return rankA > rankB ? a : b;
  const confA = a.State === 'Confirmed' ? 1 : 0;
  const confB = b.State === 'Confirmed' ? 1 : 0;
  if (confA !== confB) return confA > confB ? a : b;
  const scoreA = a.Confidence ?? 0;
  const scoreB = b.Confidence ?? 0;
  if (scoreA !== scoreB) return scoreA > scoreB ? a : b;
  return a;
}

/**
 * Coalesce duplicate cross-entity records representing the same person or organization
 * (exact normalized email match OR exact normalized display name match within complementary
 * person/org entity buckets) into ONE primary card + folded secondary jump records.
 */
export function CoalesceInboxConnectedRecords(
  links: readonly InboxEntityLinkModel[],
): InboxCoalescedConnectedRecord[] {
  const deduped = SelectInboxConnectedRecords(links);
  if (deduped.length <= 1) {
    return deduped.map((link) => ({ Primary: link, Secondary: [] }));
  }

  interface Group {
    Bucket: EntityConceptualBucket;
    Emails: Set<string>;
    Names: Set<string>;
    Items: InboxEntityLinkModel[];
  }

  const groups: Group[] = [];
  for (const link of deduped) {
    const bucket = classifyEntityBucket(link.EntityName);
    const email = extractNormalizedEmail(link);
    const name = extractNormalizedDisplayName(link);
    const entityNorm = normalizeEntityLabel(link.EntityName);

    let matchedGroup: Group | null = null;
    if (bucket !== 'other' && (email || name)) {
      for (const g of groups) {
        if (g.Bucket !== bucket) continue;
        const sameEntityAlreadyInGroup = g.Items.some(
          (item) => normalizeEntityLabel(item.EntityName) === entityNorm,
        );
        const emailMatch = Boolean(email && g.Emails.has(email));
        const nameMatch = Boolean(!sameEntityAlreadyInGroup && name && g.Names.has(name));
        if (emailMatch || nameMatch) {
          matchedGroup = g;
          break;
        }
      }
    }

    if (matchedGroup) {
      matchedGroup.Items.push(link);
      if (email) matchedGroup.Emails.add(email);
      if (name) matchedGroup.Names.add(name);
    } else {
      const emails = new Set<string>();
      const names = new Set<string>();
      if (email) emails.add(email);
      if (name) names.add(name);
      groups.push({ Bucket: bucket, Emails: emails, Names: names, Items: [link] });
    }
  }

  return groups.map((g) => {
    let primary = g.Items[0]!;
    for (let i = 1; i < g.Items.length; i++) {
      primary = pickHigherPriorityPrimary(primary, g.Items[i]!);
    }
    const secondary = g.Items.filter((item) => item !== primary);
    return { Primary: primary, Secondary: secondary };
  });
}
