import { SchemaNameMatches } from '../Misc/schema-emit';

/**
 * Per-schema output override. Lets a brownfield / demo schema emit into its
 * own directory (or be skipped) instead of landing in `@memberjunction/core-entities`
 * or the host app's generated folder.
 *
 * `schema` accepts an exact name or a `%` wildcard (`bsd_%` matches `bsd_crm`).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaOutputOverride {
  schema: string;
  EntitySubClasses?: string;
  GraphQLServer?: string;
  Angular?: string;
  skip?: Array<'EntitySubClasses' | 'GraphQLServer' | 'Angular' | 'SQL'>;
}

export type SchemaOutputKind = 'EntitySubClasses' | 'GraphQLServer' | 'Angular' | 'SQL';

/**
 * First matching override wins. Returns undefined when no override applies.
 */
export function FindSchemaOutputOverride(
  schemaName: string,
  overrides: readonly SchemaOutputOverride[] | undefined,
): SchemaOutputOverride | undefined {
  if (!overrides || overrides.length === 0) {
    return undefined;
  }
  return overrides.find((entry) => SchemaNameMatches(entry.schema, schemaName));
}

/** @deprecated Use {@link FindSchemaOutputOverride}. */
export function findSchemaOutputOverride(
  schemaName: string,
  overrides: readonly SchemaOutputOverride[] | undefined,
): SchemaOutputOverride | undefined {
  return FindSchemaOutputOverride(schemaName, overrides);
}

/**
 * Resolve the output directory for one entity's schema + artifact kind.
 * `undefined` means "use the default `outputDir(kind)`". `null` means skip.
 */
export function ResolveSchemaOutputDirectory(
  schemaName: string,
  kind: SchemaOutputKind,
  overrides: readonly SchemaOutputOverride[] | undefined,
): string | null | undefined {
  const match = FindSchemaOutputOverride(schemaName, overrides);
  if (!match) {
    return undefined;
  }
  if (match.skip?.includes(kind)) {
    return null;
  }
  const dir = match[kind as 'EntitySubClasses' | 'GraphQLServer' | 'Angular'];
  return dir;
}

/** @deprecated Use {@link ResolveSchemaOutputDirectory}. */
export function resolveSchemaOutputDirectory(
  schemaName: string,
  kind: SchemaOutputKind,
  overrides: readonly SchemaOutputOverride[] | undefined,
): string | null | undefined {
  return ResolveSchemaOutputDirectory(schemaName, kind, overrides);
}

/**
 * Partition entities into destination directories for one artifact kind.
 * Entities whose override says `skip` are dropped. Entities with no override
 * go to `defaultDirectory` (and are dropped if that is empty).
 *
 * The default directory is always present in the result when it is set, even
 * with zero entities. Every caller writes a barrel or module into that
 * directory that the host package imports unconditionally, so an empty group
 * must still produce an empty file. A fresh install has no non-core entities
 * at all, and dropping the group there left `entity_subclasses.ts` unwritten
 * and MJAPI unable to start (MemberJunction/MJ#4477).
 */
export function PartitionEntitiesByOutputDirectory<T extends { SchemaName: string }>(
  entities: readonly T[],
  kind: SchemaOutputKind,
  defaultDirectory: string | null,
  overrides: readonly SchemaOutputOverride[] | undefined,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  if (defaultDirectory) {
    groups.set(defaultDirectory, []);
  }
  for (const entity of entities) {
    const resolved = ResolveSchemaOutputDirectory(entity.SchemaName, kind, overrides);
    if (resolved === null) {
      continue;
    }
    const dir = resolved ?? defaultDirectory;
    if (!dir) {
      continue;
    }
    const list = groups.get(dir);
    if (list) {
      list.push(entity);
    } else {
      groups.set(dir, [entity]);
    }
  }
  return groups;
}

/** @deprecated Use {@link PartitionEntitiesByOutputDirectory}. */
export function partitionEntitiesByOutputDirectory<T extends { SchemaName: string }>(
  entities: readonly T[],
  kind: SchemaOutputKind,
  defaultDirectory: string | null,
  overrides: readonly SchemaOutputOverride[] | undefined,
): Map<string, T[]> {
  return PartitionEntitiesByOutputDirectory(entities, kind, defaultDirectory, overrides);
}
