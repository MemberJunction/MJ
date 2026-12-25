import { MJGlobal, RegisterClass, RequiresSubclass, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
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
  Anchor: TextQuoteAnchor;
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
  ): Promise<InlineEntityLinkDraft[]> {
    if (principal.IsSystem !== false) {
      throw new Error('DeterministicT0Resolver requires a non-System principal context.');
    }

    const drafts: InlineEntityLinkDraft[] = [];
    const seen = new Set<string>();
    const rv = RunView.FromMetadataProvider(provider);

    for (const target of targets) {
      const entityInfo = provider.EntityByName(target.EntityName);
      if (!entityInfo) {
        continue;
      }
      const fieldsToSelect = collectTargetFields(entityInfo.FirstPrimaryKey.Name, target); // first-pk-ok: T0 candidate lookup resolves single-column entity PKs
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entityInfo.Name,
          Fields: fieldsToSelect,
          MaxRows: 100,
          ResultType: 'simple',
        },
        principal.ContextUser,
      );
      if (!res.Success || !Array.isArray(res.Results)) {
        // Fail closed when the caller lacks read access or RLS blocks the entity.
        continue;
      }

      for (const row of res.Results) {
        const recordId = String(row[entityInfo.FirstPrimaryKey.Name] ?? ''); // first-pk-ok: T0 candidate key matches selected PK field
        const displayName = String(row[target.DisplayField] ?? '').trim();
        if (!recordId || !displayName || displayName.length < DEFAULT_MIN_CODE_LENGTH) {
          continue;
        }
        const dedupKey = `${entityInfo.ID.toLowerCase()}:${recordId.toLowerCase()}`;
        if (seen.has(dedupKey)) {
          continue;
        }

        const matched = findMatchOffset(canonicalText, displayName, target.CodeField ? String(row[target.CodeField] ?? '').trim() : '');
        const participantMatch = participants.some((p) => p.Name && displayName.toLowerCase() === p.Name.trim().toLowerCase());
        if (!matched && !participantMatch) {
          continue;
        }

        seen.add(dedupKey);
        const start = matched ? matched.start : 0;
        const end = matched ? matched.end : Math.min(canonicalText.length, displayName.length);
        drafts.push({
          TargetEntityID: entityInfo.ID,
          TargetEntityName: entityInfo.Name,
          TargetRecordID: recordId,
          TargetDisplayName: displayName,
          Anchor: CreateTextQuoteAnchor(canonicalText, start, end, secret),
          Confidence: participantMatch && !matched ? CONFIDENCE_EXACT_PARTICIPANT : CONFIDENCE_EXACT_TEXT,
          ResolverDriverClass: this.DriverClass,
        });
      }
    }

    return drafts;
  }

  /**
   * Perform a live principal-scoped RLS/FLS check for a single record hovercard.
   * Returns `Allowed: false` whenever the entity is unreadable or the record is filtered out.
   */
  public async VerifyLiveRecordAccess(
    provider: IMetadataProvider,
    principal: InboxPrincipalContext,
    targetEntityId: string,
    targetRecordId: string,
  ): Promise<{ Allowed: boolean; EntityName?: string; DisplayName?: string; Fields?: Record<string, unknown>; Reason?: string }> {
    const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, targetEntityId));
    if (!entityInfo) {
      return { Allowed: false, Reason: 'Target entity not found.' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: single-column PK lookup for hovercard verification
    const safeId = EscapeSQLString(targetRecordId);
    const res = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: entityInfo.Name,
        ExtraFilter: `[${pkName}] = '${safeId}'`,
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

    const row = res.Results[0];
    const nameField = entityInfo.NameField?.Name ?? pkName;
    const displayName = String(row[nameField] ?? targetRecordId);
    return {
      Allowed: true,
      EntityName: entityInfo.Name,
      DisplayName: displayName,
      Fields: projectHovercardFields(row, entityInfo.Fields.filter((f) => f.IncludeInUserSearchAPI || f.IsNameField).map((f) => f.Name)),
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

function projectHovercardFields(
  row: Record<string, unknown>,
  allowedFields: ReadonlyArray<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (allowedFields.length === 0) {
    for (const [k, v] of Object.entries(row)) {
      if (!k.startsWith('__mj_')) {
        out[k] = v;
      }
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
