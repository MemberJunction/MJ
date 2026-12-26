import { MJGlobal, RegisterClass, RequiresSubclass, UUIDsEqual } from '@memberjunction/global';
import {
  CompositeKey,
  ProjectEntityValuesForUser,
  RunView,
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
 * Configuration describing a searchable entity for the built-in `DeterministicT0` resolver.
 */
export interface DeterministicEntityTarget {
  EntityName: string;
  DisplayField: string;
  CodeField?: string;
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
        targets.push({
          EntityName: obj.EntityName.trim(),
          DisplayField: obj.DisplayField.trim(),
          CodeField: typeof obj.CodeField === 'string' && obj.CodeField.trim() ? obj.CodeField.trim() : undefined,
        });
      }
    }
    return targets;
  } catch {
    return [];
  }
}

/**
 * Per-sync-run memoization cache for {@link DeterministicT0Resolver} entity table scans.
 * Scoped strictly to a single ingestion batch (never process-global) and keyed by
 * `(userId, entityId, fields)` so live per-user RLS/FLS results are never shared across principals.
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

/** Default keyset page size when scanning target entities in T0 deterministic matching. */
const T0_KEYSET_PAGE_SIZE = 500; // seeks through all rows without arbitrary 100-row truncation

/** Default minimum token length considered by the T0 deterministic matcher. */
const DEFAULT_MIN_CODE_LENGTH = 3; // avoids matching 1-2 character noise tokens in prose

/** Confidence assigned when a record matches an explicit email/participant address. */
const CONFIDENCE_EXACT_PARTICIPANT = 0.95;

/** Confidence assigned when a record matches a quoted name or identifier in body text. */
const CONFIDENCE_EXACT_TEXT = 0.9;

/**
 * Built-in `$0` deterministic entity resolver using keyed HMAC-SHA-256 `TextQuoteAnchor`s
 * and enforcing live RLS/FLS read access via `RunView` under `principal.ContextUser`.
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
  ): Promise<InlineEntityLinkDraft[]> {
    if (principal.IsSystem !== false) {
      throw new Error('DeterministicT0Resolver requires a non-System principal context.');
    }

    const drafts: InlineEntityLinkDraft[] = [];
    const seen = new Set<string>();
    const rv = RunView.FromMetadataProvider(provider);

    for (const target of targets) {
      const entityInfo = provider.EntityByName(target.EntityName);
      if (!entityInfo || !entityInfo.FirstPrimaryKey) { // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
        continue;
      }
      const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
      const deniedReadFields = entityInfo.FieldLevelSecurityApplies
        ? entityInfo.GetDeniedReadFields(principal.ContextUser)
        : new Set<string>();
      if (deniedReadFields.has(target.DisplayField.toLowerCase())) {
        // Fail closed when the caller cannot read the configured DisplayField under FLS.
        continue;
      }
      const effectiveTarget: DeterministicEntityTarget =
        target.CodeField && deniedReadFields.has(target.CodeField.toLowerCase())
          ? { EntityName: target.EntityName, DisplayField: target.DisplayField }
          : target;
      const fieldsToSelect = collectTargetFields(pkName, effectiveTarget);
      const cacheKey = `${principal.UserID.toLowerCase()}|${entityInfo.ID.toLowerCase()}|${fieldsToSelect.join(',')}`;
      const rows = await this.loadTargetRows(
        provider,
        rv,
        principal,
        entityInfo,
        fieldsToSelect,
        cacheKey,
        batchCache,
      );

      for (const row of rows) {
        const recordId = String(row[pkName] ?? '');
        const displayName = String(row[effectiveTarget.DisplayField] ?? '').trim();
        if (!recordId || !displayName || displayName.length < DEFAULT_MIN_CODE_LENGTH) {
          continue;
        }
        const dedupKey = `${entityInfo.ID.toLowerCase()}:${recordId.toLowerCase()}`;
        if (seen.has(dedupKey)) {
          continue;
        }

        const codeValue = effectiveTarget.CodeField
          ? String(row[effectiveTarget.CodeField] ?? '').trim()
          : '';
        const matched = findMatchOffset(canonicalText, displayName, codeValue);
        const participantMatch = participants.some(
          (p) =>
            (p.Name && displayName.toLowerCase() === p.Name.trim().toLowerCase()) ||
            (codeValue && codeValue.toLowerCase() === p.Address.trim().toLowerCase()),
        );
        if (!matched && !participantMatch) {
          continue;
        }

        seen.add(dedupKey);
        drafts.push({
          TargetEntityID: entityInfo.ID,
          TargetEntityName: entityInfo.Name,
          TargetRecordID: recordId,
          TargetDisplayName: displayName,
          // Omit anchor for participant-only matches so unrelated opening body text is never highlighted.
          Anchor: matched ? CreateTextQuoteAnchor(canonicalText, matched.start, matched.end, secret) : null,
          Confidence: participantMatch && !matched ? CONFIDENCE_EXACT_PARTICIPANT : CONFIDENCE_EXACT_TEXT,
          ResolverDriverClass: this.DriverClass,
        });
      }
    }

    return drafts;
  }

  private async loadTargetRows(
    provider: IMetadataProvider,
    rv: RunView,
    principal: InboxPrincipalContext,
    entityInfo: NonNullable<ReturnType<IMetadataProvider['EntityByName']>>,
    fieldsToSelect: string[],
    cacheKey: string,
    batchCache?: DeterministicT0BatchCache,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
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

      for (const rawRow of res.Results) {
        const projected = entityInfo.FieldLevelSecurityApplies
          ? (ProjectEntityValuesForUser(provider, entityInfo, rawRow, principal.ContextUser) ?? rawRow)
          : rawRow;
        collected.push(projected);
      }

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

function collectTargetFields(pkName: string, target: DeterministicEntityTarget): string[] {
  const fields = new Set<string>([pkName, target.DisplayField]);
  if (target.CodeField) {
    fields.add(target.CodeField);
  }
  return [...fields];
}

function findMatchOffset(text: string, displayName: string, code: string): { start: number; end: number } | null {
  const lowerText = text.toLowerCase();
  if (code && code.length >= DEFAULT_MIN_CODE_LENGTH) {
    const codeIdx = lowerText.indexOf(code.toLowerCase());
    if (codeIdx !== -1) {
      return { start: codeIdx, end: codeIdx + code.length };
    }
  }
  const nameIdx = lowerText.indexOf(displayName.toLowerCase());
  if (nameIdx !== -1) {
    return { start: nameIdx, end: nameIdx + displayName.length };
  }
  return null;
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
