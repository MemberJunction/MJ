/**
 * @fileoverview MJ host adapter for durable document record-mention links.
 *
 * Pure rendering, Markdown preview rewriting, and `[[` trigger utilities are lifted to
 * `@memberjunction/artifacts-core` (L0). This module preserves 100% of the public API while
 * keeping `@memberjunction/core` / `@memberjunction/ai-core-plus` / `ArtifactPermissionEngine`
 * metadata & batched access resolution in the Angular/MJ host layer.
 */

import { ConversationUtility, ExtractDocRecordLinks, type ParsedDocRecordLink } from '@memberjunction/ai-core-plus';
import {
  DOC_LINK_PREVIEW_HREF_READABLE as CoreDocLinkPreviewHrefReadable,
  DOC_LINK_PREVIEW_HREF_UNREADABLE as CoreDocLinkPreviewHrefUnreadable,
  FindActiveDocLinkTrigger as CoreFindActiveDocLinkTrigger,
  RenderDocRecordLinkChipHtml as CoreRenderDocRecordLinkChipHtml,
  ReplaceDocLinkTriggerWithToken as CoreReplaceDocLinkTriggerWithToken,
  ReplaceDocRecordLinksWithChipHtml as CoreReplaceDocRecordLinksWithChipHtml,
  ReplaceDocRecordLinksWithPreviewMarkdown as CoreReplaceDocRecordLinksWithPreviewMarkdown,
  type ActiveDocLinkTrigger as CoreActiveDocLinkTrigger,
  type DocRecordLinkAccessState as CoreDocRecordLinkAccessState,
} from '@memberjunction/artifacts-core';
import { CompositeKey, EntityInfo, IMetadataProvider, LogError, RunView, type RunViewParams, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';

const ARTIFACTS_ENTITY = 'MJ: Artifacts';
/** Max keys per single entity batch query to stay well below SQL IN / OR expression limits. */
const MAX_KEYS_PER_BATCH_QUERY = 200; // Batch chunk ceiling to stay well below SQL Server / Postgres IN-clause limits

export const DOC_LINK_PREVIEW_HREF_READABLE = CoreDocLinkPreviewHrefReadable;
export const DOC_LINK_PREVIEW_HREF_UNREADABLE = CoreDocLinkPreviewHrefUnreadable;
export type DocRecordLinkAccessState = CoreDocRecordLinkAccessState;
export type ActiveDocLinkTrigger = CoreActiveDocLinkTrigger;
export const FindActiveDocLinkTrigger = CoreFindActiveDocLinkTrigger;
export const ReplaceDocLinkTriggerWithToken = CoreReplaceDocLinkTriggerWithToken;

/**
 * Resolves a parsed record link to its `EntityInfo`, `CompositeKey`, and compact URL segment
 * using entity metadata (`EntityByName` + `CompositeKeyFromRecordLink`).
 */
export function ResolveDocRecordLinkCompositeKey(
  link: Pick<ParsedDocRecordLink, 'EntityName' | 'Content'>,
  provider: IMetadataProvider | null | undefined,
): { Entity: EntityInfo; Key: CompositeKey; CompactKey: string } | null {
  if (!provider) {
    return null;
  }
  const entity = provider.EntityByName(link.EntityName);
  if (!entity) {
    return null;
  }
  const pkNames = entity.PrimaryKeys.map((pk) => pk.Name);
  const key = ConversationUtility.CompositeKeyFromRecordLink(link.Content, pkNames);
  if (!key) {
    return null;
  }
  return {
    Entity: entity,
    Key: key,
    CompactKey: key.ToCompactURLSegment(),
  };
}

interface ResolvedBatchEntry {
  Link: ParsedDocRecordLink;
  Entity: EntityInfo;
  Key: CompositeKey;
  CompactKey: string;
}

interface NonArtifactBatchQuery {
  Entity: EntityInfo;
  Entries: ResolvedBatchEntry[];
  Params: RunViewParams;
}

/** Formats a single-column primary-key value safely for an `IN (...)` predicate. */
function formatSinglePkSqlLiteral(value: unknown, needsQuotes: boolean | undefined): string {
  if (needsQuotes === false) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
      return value.trim();
    }
  }
  return `'${EscapeSQLString(String(value))}'`;
}

/** Builds a single batched SQL `ExtraFilter` covering all keys in `entries` for one entity. */
function buildBatchEntityWhereClause(entity: EntityInfo, entries: ReadonlyArray<ResolvedBatchEntry>): string {
  if (entries.length === 1) {
    return entries[0].Key.ToWhereClause();
  }
  if (entity.PrimaryKeys.length === 1) {
    const pkField = entity.FirstPrimaryKey; // first-pk-ok: guarded by PrimaryKeys.length === 1; composite PKs use OR of ToWhereClause() below
    const pkName = pkField.Name;
    const literals = Array.from(
      new Set(
        entries
          .map((e) => e.Key.GetValueByFieldName(pkName))
          .filter((v) => v !== null && v !== undefined)
          .map((v) => formatSinglePkSqlLiteral(v, pkField.NeedsQuotes)),
      ),
    );
    if (literals.length > 0) {
      return `[${pkName}] IN (${literals.join(', ')})`;
    }
  }
  return `(${entries.map((e) => `(${e.Key.ToWhereClause()})`).join(' OR ')})`;
}

/**
 * Checks whether `user` can open each target in `links` in a batched, DB-optimal pass.
 * Fails closed (`'unreadable'`) on missing provider/user, unknown entity, incomplete PK, or error.
 */
export async function CheckDocRecordLinksAccessBatch(
  links: ReadonlyArray<ParsedDocRecordLink>,
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
): Promise<Map<string, 'readable' | 'unreadable'>> {
  const results = new Map<string, 'readable' | 'unreadable'>();
  const uniqueLinks = new Map<string, ParsedDocRecordLink>();
  for (const link of links) {
    if (!uniqueLinks.has(link.KeySignature)) {
      uniqueLinks.set(link.KeySignature, link);
      results.set(link.KeySignature, 'unreadable');
    }
  }
  if (uniqueLinks.size === 0 || !provider || !user) {
    return results;
  }

  const artifactEntries: Array<{ Link: ParsedDocRecordLink; ArtifactID: string }> = [];
  const entityGroups = new Map<string, { Entity: EntityInfo; Entries: ResolvedBatchEntry[] }>();

  for (const link of uniqueLinks.values()) {
    const resolved = ResolveDocRecordLinkCompositeKey(link, provider);
    if (!resolved) {
      continue;
    }
    if (resolved.Entity.Name.trim().toLowerCase() === ARTIFACTS_ENTITY.toLowerCase()) {
      const artifactId = resolved.Key.GetValueByFieldName('ID');
      if (artifactId) {
        artifactEntries.push({ Link: link, ArtifactID: String(artifactId) });
      }
      continue;
    }
    const entityPerms = resolved.Entity.GetUserPermisions(user);
    if (!entityPerms?.CanRead) {
      continue;
    }
    const groupKey = resolved.Entity.Name.trim().toLowerCase();
    let group = entityGroups.get(groupKey);
    if (!group) {
      group = { Entity: resolved.Entity, Entries: [] };
      entityGroups.set(groupKey, group);
    }
    group.Entries.push({
      Link: link,
      Entity: resolved.Entity,
      Key: resolved.Key,
      CompactKey: resolved.CompactKey,
    });
  }

  const tasks: Promise<void>[] = [];

  if (artifactEntries.length > 0) {
    tasks.push(resolveArtifactBatchAccess(artifactEntries, provider, user, results));
  }

  if (entityGroups.size > 0) {
    tasks.push(resolveNonArtifactBatchAccess(Array.from(entityGroups.values()), provider, user, results));
  }

  await Promise.all(tasks);
  return results;
}

async function resolveArtifactBatchAccess(
  entries: ReadonlyArray<{ Link: ParsedDocRecordLink; ArtifactID: string }>,
  provider: IMetadataProvider,
  user: UserInfo,
  results: Map<string, 'readable' | 'unreadable'>,
): Promise<void> {
  try {
    const permsById = await ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(
      provider,
      entries.map((e) => e.ArtifactID),
      user,
    );
    for (const { Link, ArtifactID } of entries) {
      const perms = permsById.get(ArtifactID);
      results.set(Link.KeySignature, perms?.CanRead ? 'readable' : 'unreadable');
    }
  } catch (error: unknown) {
    LogError(
      `DocRecordLink batched artifact access check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    for (const { Link } of entries) {
      results.set(Link.KeySignature, 'unreadable');
    }
  }
}

async function resolveNonArtifactBatchAccess(
  groups: ReadonlyArray<{ Entity: EntityInfo; Entries: ResolvedBatchEntry[] }>,
  provider: IMetadataProvider,
  user: UserInfo,
  results: Map<string, 'readable' | 'unreadable'>,
): Promise<void> {
  const queries: NonArtifactBatchQuery[] = [];
  for (const group of groups) {
    const pkNames = group.Entity.PrimaryKeys.map((pk) => pk.Name);
    if (pkNames.length === 0) {
      continue;
    }
    for (let offset = 0; offset < group.Entries.length; offset += MAX_KEYS_PER_BATCH_QUERY) {
      const chunk = group.Entries.slice(offset, offset + MAX_KEYS_PER_BATCH_QUERY);
      queries.push({
        Entity: group.Entity,
        Entries: chunk,
        Params: {
          EntityName: group.Entity.Name,
          Fields: pkNames,
          ExtraFilter: buildBatchEntityWhereClause(group.Entity, chunk),
          ResultType: 'simple',
          IgnoreMaxRows: true,
          SkipTotalRowCount: true,
        },
      });
    }
  }
  if (queries.length === 0) {
    return;
  }

  try {
    const rv = RunView.FromMetadataProvider(provider);
    const batchResults =
      queries.length === 1
        ? [await rv.RunView<Record<string, unknown>>(queries[0].Params, user)]
        : await rv.RunViews(
            queries.map((q) => q.Params),
            user,
          );

    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      const res = batchResults[i];
      if (!res?.Success || !Array.isArray(res.Results)) {
        continue;
      }
      const readableCompactKeys = new Set<string>();
      for (const rawRow of res.Results as Record<string, unknown>[]) {
        if (!rawRow || typeof rawRow !== 'object') {
          continue;
        }
        const key = CompositeKey.FromEntityRecord(query.Entity, rawRow);
        const compact = key.ToCompactURLSegment().trim().toLowerCase();
        if (compact) {
          readableCompactKeys.add(compact);
        }
      }
      for (const entry of query.Entries) {
        if (readableCompactKeys.has(entry.CompactKey.trim().toLowerCase())) {
          results.set(entry.Link.KeySignature, 'readable');
        }
      }
    }
  } catch (error: unknown) {
    LogError(
      `DocRecordLink batched access check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Convenience single-link wrapper over {@link CheckDocRecordLinksAccessBatch}.
 */
export async function CheckDocRecordLinkAccess(
  link: ParsedDocRecordLink,
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
): Promise<'readable' | 'unreadable'> {
  const batch = await CheckDocRecordLinksAccessBatch([link], provider, user);
  return batch.get(link.KeySignature) ?? 'unreadable';
}

/**
 * Renders one durable record-mention token as an inline HTML chip using ONLY its stored label.
 */
export function RenderDocRecordLinkChipHtml(
  link: ParsedDocRecordLink,
  state: DocRecordLinkAccessState,
  options?: { Editable?: boolean },
): string {
  return CoreRenderDocRecordLinkChipHtml(link, state, options);
}

/**
 * Replaces every durable record-mention token outside Markdown code spans/fences with a safe
 * Markdown fragment link using ONLY the stored label.
 */
export function ReplaceDocRecordLinksWithPreviewMarkdown(
  markdown: string,
  getState: (link: ParsedDocRecordLink) => DocRecordLinkAccessState,
): string {
  return CoreReplaceDocRecordLinksWithPreviewMarkdown(markdown, getState, (text) =>
    ExtractDocRecordLinks(text, { SkipCode: true }),
  );
}

/**
 * Replaces every record-mention token outside Markdown code spans/fences with its rendered HTML chip.
 */
export function ReplaceDocRecordLinksWithChipHtml(
  markdown: string,
  getState: (link: ParsedDocRecordLink) => DocRecordLinkAccessState,
  options?: { Editable?: boolean },
): string {
  return CoreReplaceDocRecordLinksWithChipHtml(markdown, getState, options, (text) =>
    ExtractDocRecordLinks(text, { SkipCode: true }),
  );
}
