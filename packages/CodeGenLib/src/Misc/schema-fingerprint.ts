/**
 * Metadata fingerprints per schema — what makes a metadata-only change dirty a schema.
 *
 * `fileEmit.dirtySchemaOnly` (the default) re-emits a schema's generated files only when CodeGen
 * itself saw a new or modified entity in it (`ManageMetadataBase.newEntityList` /
 * `modifiedEntityList`). Those lists record what CodeGen's OWN metadata pass changed. An entity
 * setting changed by anything else — `mj sync push` setting `AuditRecordAccess`, an admin editing
 * `AllowDeleteAPI` in Explorer, a value list edited by hand — never enters them, so the schema stayed
 * clean and its generated resolvers and classes silently went stale (`createRecordAccessAuditLogRecord`
 * calls missing until a `--skipdb` run forced a full emit).
 *
 * **Design: compare what the generators read, not who changed it.** Each run fingerprints the
 * metadata the generators consume, per schema — every entity's own settings plus its fields (with
 * their value lists and field permissions), relationships, permissions, settings, field categories,
 * organic keys, unique-key sets and alternate base views — and compares it with the fingerprint
 * recorded after the last successful file-generation phase. A schema whose fingerprint differs, or
 * that has none recorded, is dirty.
 *
 * Why this over the alternatives:
 * - **vs. `__mj_UpdatedAt` high-water marks**: a timestamp says a row was saved, not that anything a
 *   generator reads changed, and it cannot see a DELETED field or relationship (the row is gone, its
 *   timestamp with it). It would also need its own queries over half a dozen metadata tables, each a
 *   place to forget one. The fingerprint reads the same in-memory metadata the generators do, so
 *   "changed" means exactly "a generator could produce different output".
 * - **vs. embedding the fingerprint in the generated file**: committed generated files would then
 *   change whenever a developer's database differs in any detail, churning diffs nobody made.
 *
 * Over-inclusion is the safe direction: a property no generator reads only costs a re-emit, and
 * write-if-changed keeps the bytes (and mtimes) of an unchanged file as they were. `__mj_*` stamps
 * and every `_`-prefixed cache are excluded, so an unchanged database fingerprints identically run
 * after run and the fast path stays fast.
 *
 * The record lives in `node_modules/.cache/mj-codegen/` beside the project's `mj.config` — never in
 * the source tree — and is written only after every generator succeeded, so a failed run leaves the
 * old fingerprints in place and the next run re-emits what it could not.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { ordinalCompare } from '@memberjunction/global';

import { SchemaKey } from './schema-emit';

/** A JSON value — the shape a metadata snapshot reduces to. */
export type SnapshotValue = string | number | boolean | null | SnapshotValue[] | { [key: string]: SnapshotValue };

/** The metadata collections of an entity the generators read, by their public accessors. */
export interface FingerprintableEntity {
  Name: string;
  SchemaName: string;
  Fields: readonly object[];
  RelatedEntities: readonly object[];
  Permissions: readonly object[];
  Settings: readonly object[];
  FieldCategories: Record<string, object> | null;
  OrganicKeys: readonly object[];
  UniqueKeySets: readonly object[];
  AlternateBaseViews: readonly object[];
}

/** A field's own collections the generators read, beyond its columns. */
interface FingerprintableField {
  EntityFieldValues?: readonly object[];
  FieldPermissions?: readonly object[];
}

/** Bumped when the snapshot's shape changes, so an old record is treated as absent rather than compared. */
export const SCHEMA_FINGERPRINT_STORE_VERSION = 1;

/** The persisted record: the fingerprint of every schema at the last successful file-generation phase. */
export interface SchemaFingerprintRecord {
  Version: number;
  /** Schema key (lower-cased) → fingerprint. */
  Schemas: Record<string, string>;
}

/**
 * Snapshot of an object's own data: own enumerable properties, sorted, skipping functions and every
 * key that starts with `_` (private caches, and the `__mj_CreatedAt` / `__mj_UpdatedAt` stamps that
 * move on every save whether or not anything changed). Plain objects and arrays are walked; any other
 * class instance held as a property is reduced to its own data the same way, with cycles cut.
 */
export function SnapshotOwnData(value: unknown, seen: WeakSet<object> = new WeakSet()): SnapshotValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) return value.map((item) => SnapshotOwnData(item, seen));
  if (typeof value !== 'object') return null;
  if (seen.has(value)) return '[cycle]';
  seen.add(value);
  const out: { [key: string]: SnapshotValue } = {};
  for (const key of Object.keys(value).sort()) {
    if (key.startsWith('_')) continue;
    const child = (value as Record<string, unknown>)[key];
    if (typeof child === 'function') continue;
    out[key] = SnapshotOwnData(child, seen);
  }
  seen.delete(value);
  return out;
}

/** One field: its columns plus its value list and field permissions. */
function snapshotField(field: object): SnapshotValue {
  const typed = field as FingerprintableField;
  return {
    Own: SnapshotOwnData(field),
    Values: SnapshotOwnData(typed.EntityFieldValues ?? []),
    Permissions: SnapshotOwnData(typed.FieldPermissions ?? []),
  };
}

/** Everything about one entity that a generator can read. */
export function SnapshotEntityMetadata(entity: FingerprintableEntity): SnapshotValue {
  return {
    Own: SnapshotOwnData(entity),
    Fields: entity.Fields.map(snapshotField),
    RelatedEntities: SnapshotOwnData(entity.RelatedEntities),
    Permissions: SnapshotOwnData(entity.Permissions),
    Settings: SnapshotOwnData(entity.Settings),
    FieldCategories: SnapshotOwnData(entity.FieldCategories),
    OrganicKeys: SnapshotOwnData(entity.OrganicKeys),
    UniqueKeySets: SnapshotOwnData(entity.UniqueKeySets),
    AlternateBaseViews: SnapshotOwnData(entity.AlternateBaseViews),
  };
}

/**
 * The fingerprint of each schema in `entities`, keyed by {@link SchemaKey}. Entities are ordered by
 * name first, so the fingerprint does not depend on the order the provider loaded them in.
 */
export function ComputeSchemaFingerprints(entities: readonly FingerprintableEntity[]): Map<string, string> {
  const bySchema = new Map<string, FingerprintableEntity[]>();
  for (const entity of entities) {
    const key = SchemaKey(entity.SchemaName);
    const list = bySchema.get(key);
    if (list) list.push(entity);
    else bySchema.set(key, [entity]);
  }
  const fingerprints = new Map<string, string>();
  for (const [schema, list] of bySchema) {
    const hash = crypto.createHash('sha256');
    const ordered = [...list].sort((a, b) => ordinalCompare(SchemaKey(a.Name), SchemaKey(b.Name)));
    for (const entity of ordered) {
      hash.update(JSON.stringify(SnapshotEntityMetadata(entity)));
      hash.update('\n');
    }
    fingerprints.set(schema, hash.digest('hex'));
  }
  return fingerprints;
}

/**
 * Schemas whose metadata changed since the recorded run — a different fingerprint, or none recorded
 * (first run, a schema newly in scope, a missing or unreadable record). Returned as schema keys.
 */
export function SchemasWithChangedMetadata(
  current: ReadonlyMap<string, string>,
  previous: SchemaFingerprintRecord | null,
): Set<string> {
  const changed = new Set<string>();
  for (const [schema, fingerprint] of current) {
    if (previous?.Schemas[schema] !== fingerprint) changed.add(schema);
  }
  return changed;
}

/** Where a project's record lives: `node_modules/.cache/mj-codegen/` beside its `mj.config`. */
export function SchemaFingerprintStorePath(projectDirectory: string): string {
  return path.join(projectDirectory, 'node_modules', '.cache', 'mj-codegen', 'schema-fingerprints.json');
}

/** Reads the record, or null when there is none, it is unreadable, or it is from another snapshot version. */
export function ReadSchemaFingerprints(storePath: string): SchemaFingerprintRecord | null {
  try {
    if (!fs.existsSync(storePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Partial<SchemaFingerprintRecord>;
    if (parsed.Version !== SCHEMA_FINGERPRINT_STORE_VERSION || typeof parsed.Schemas !== 'object' || parsed.Schemas === null) {
      return null;
    }
    return { Version: parsed.Version, Schemas: parsed.Schemas };
  } catch {
    return null;
  }
}

/**
 * Records the fingerprints of a successful file-generation phase. Never throws: failing to record
 * only means the next run treats every schema as changed, which costs time, not correctness.
 *
 * @returns an error message when the record could not be written, else null
 */
export function WriteSchemaFingerprints(storePath: string, fingerprints: ReadonlyMap<string, string>): string | null {
  try {
    const record: SchemaFingerprintRecord = {
      Version: SCHEMA_FINGERPRINT_STORE_VERSION,
      Schemas: Object.fromEntries([...fingerprints].sort(([a], [b]) => ordinalCompare(a, b))),
    };
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, `${JSON.stringify(record, null, 2)}\n`);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
