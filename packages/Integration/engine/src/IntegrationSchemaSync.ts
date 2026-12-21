  /**
 * @fileoverview Persists dynamically discovered integration objects and fields
 * to the IntegrationObject / IntegrationObjectField tables.
 *
 * Called during RSU (after IntrospectSchema) to ensure the metadata DB reflects
 * all objects and fields the connector discovered — not just the static ones
 * from mj-sync push.
 *
 * Static records (IsCustom = false) are never overwritten — they are the
 * curated baseline. Dynamic-only records (IsCustom = true) are upserted freely.
 * When a dynamic field overlaps with a static field, the static record wins
 * for constraint columns (IsPrimaryKey, IsRequired, Description, etc.) and
 * dynamic wins for type/size columns (Type, Length, Precision, Scale).
 */

import { CompositeKey, IMetadataProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import type {
  MJIntegrationObjectEntity,
  MJIntegrationObjectFieldEntity,
  MJActionEntity,
  MJActionParamEntity,
  MJActionResultCodeEntity,
  MJActionCategoryEntity,
} from '@memberjunction/core-entities';
import type { SourceSchemaInfo, SourceObjectInfo, SourceFieldInfo } from './types';
import { ReadFieldSyncDirective, WriteFieldSyncDirective } from './SyncDirectives.js';
import { CatalogWriter, PerConnectionCatalogWriter, SharedCatalogWriter } from './CatalogWriter.js';
import { ActionMetadataGenerator, type IntegrationObjectInfo } from './ActionMetadataGenerator.js';

export interface PersistSchemaOptions {
  IntegrationID: string;
  /**
   * The connection this discovery belongs to. Required to write the per-connection catalog; the
   * IntegrationID stays alongside it because the declared floor a discovery overlays is still
   * looked up by connector, and because a per-connection row carries it denormalised.
   */
  CompanyIntegrationID?: string;
  /**
   * Which catalog this discovery persists into.
   *
   * 'Shared' is the default and is bytes-identical to the behaviour before the per-connection
   * catalog existed, so the tables can be created, backfilled and verified against live traffic
   * before anything reads or writes them.
   *
   * 'PerConnection' requires CompanyIntegrationID and REFUSES rather than falling back: a silent
   * shared write would put one connection's discovery into every other connection's catalog, which
   * is the failure the whole design exists to remove, and it would report success.
   */
  CatalogSource?: 'Shared' | 'PerConnection';
  SourceSchema: SourceSchemaInfo;
  ContextUser: UserInfo;
  Provider?: IMetadataProvider;
  /**
   * When true, persistence runs through a TransactionGroup batch — substantially
   * faster on large schemas (Salesforce ~1,800 sobjects). Set false for diagnostic
   * runs where per-record error visibility matters.
   * Default: true.
   */
  UseTransactionGroup?: boolean;
  /**
   * When true, declared IntegrationObjects that are ABSENT from this discovery are deactivated
   * (Status='Disabled') so ApplyAll never materializes a table for them — avoiding thousands of
   * phantom empty tables and the per-entity CodeGen/advancedGen cost they incur. Set ONLY by a
   * COMPREHENSIVE refresh that probed every object (endpoint 404/empty = confidently absent); a
   * requested-subset ApplyAll must leave it false, or it would deactivate objects it never checked.
   * Object-level only — field-level absence (a field null across the data sample is NOT proof of
   * absence) is deliberately not deactivated here. Deactivate, never delete: the IO + its column
   * are preserved, and the CustomColumnPromoter reactivates them if the object reappears.
   */
  DeactivateAbsent?: boolean;
  /**
   * The OBJECT half of {@link DeactivateAbsent}, separately gateable. Defaults to `DeactivateAbsent`.
   *
   * A streaming discovery persists one object at a time and then the complete set of object NAMES,
   * and the two retirements belong to opposite moments: per object, the object's own field list is
   * complete but every OTHER object looks absent, so objects must not retire there; in the final
   * name pass the whole name set is known, so absent objects may retire. Still gated on an
   * authoritative source, exactly as `DeactivateAbsent` is.
   */
  DeactivateAbsentObjects?: boolean;
  /**
   * The FIELD half of {@link DeactivateAbsent}, separately gateable. Defaults to `DeactivateAbsent`.
   *
   * Per object the field list is complete, so absent fields may retire there; the final name pass
   * carries name stubs with no fields, so retiring fields there would disable every column of
   * every object. Still gated on an authoritative source, exactly as `DeactivateAbsent` is.
   */
  DeactivateAbsentFields?: boolean;
}

/** Per-field provenance recording which source decided each attribute during the merge. */
export interface FieldMergeLog {
  ObjectName: string;
  FieldName: string;
  /** What overall record was decided to be the row's MetadataSource. */
  EffectiveSource: 'Declared' | 'Discovered' | 'Custom';
  /**
   * Per-attribute precedence map: 'Declared' = curated value won (no overwrite from
   * discovery), 'Discovered' = describe output won (overwrote curated for DDL-affecting
   * attribute), 'Initial' = field is newly created (no prior value).
   */
  AttributeWinners: {
    Type?: 'Declared' | 'Discovered' | 'Initial';
    Length?: 'Declared' | 'Discovered' | 'Initial';
    AllowsNull?: 'Declared' | 'Discovered' | 'Initial';
    IsRequired?: 'Declared' | 'Discovered' | 'Initial';
    IsPrimaryKey?: 'Declared' | 'Discovered' | 'Initial';
    IsUniqueKey?: 'Declared' | 'Discovered' | 'Initial';
    IsReadOnly?: 'Declared' | 'Discovered' | 'Initial';
    Description?: 'Declared' | 'Discovered' | 'Initial';
    ForeignKey?: 'Declared' | 'Discovered' | 'Initial';
  };
}

/**
 * Pure-function overlay rule for a single boolean attribute.
 *
 * The rule that the rest of the codebase must obey when merging a Declared
 * (curated/static-catalog) row with a Discovered (live-from-connector) value:
 *
 *   - If `discovered` is `undefined`, the source has **no opinion** —
 *     the Declared value sticks. Winner = 'Declared'. Never overwrite.
 *   - If `discovered` is defined and equal to `declared`, nothing changes.
 *     Winner = 'Declared'.
 *   - If `discovered` is defined and DIFFERENT, the Discovered value wins
 *     (it reflects the live system's current truth, e.g. a column flipped
 *     from nullable to non-nullable). Winner = 'Discovered'.
 *
 * The bug this exists to prevent: pre-Phase-0 v5.39.x the overlay treated
 * `undefined` as if the source had said `false`, silently wiping declared
 * PK flags across every IO the moment live discovery ran on connectors
 * (HubSpot, Salesforce) whose property-list APIs don't return an
 * `IsPrimaryKey` field at all. See `IntegrationSchemaSync.test.ts`.
 */
export function DecideBooleanOverlay(
  declared: boolean | undefined,
  discovered: boolean | undefined,
): { value: boolean | undefined; winner: 'Declared' | 'Discovered' } {
  if (discovered === undefined) {
    return { value: declared, winner: 'Declared' };
  }
  if (declared === discovered) {
    return { value: declared, winner: 'Declared' };
  }
  return { value: discovered, winner: 'Discovered' };
}

/** @deprecated Use {@link DecideBooleanOverlay}. */
export function decideBooleanOverlay(
  declared: boolean | undefined,
  discovered: boolean | undefined,
): { value: boolean | undefined; winner: 'Declared' | 'Discovered' } {
  return DecideBooleanOverlay(declared, discovered);
}

/**
 * U1 / rsuplan line 29 — the PRIMARY KEY is EITHER declared OR stream-discovered, never unioned.
 * Pure decision for one field's `IsPrimaryKey` during the discovery-persist overlay. Extracted (like
 * {@link decideBooleanOverlay}) so the matrix is unit-pinnable.
 *
 * Also SELF-HEALS: when a declared PK exists and a *Discovered* field was previously (wrongly) promoted
 * to PK, it is demoted back to non-PK — its uniqueness survives separately via `IsUniqueKey`. This both
 * prevents NEW fabricated composites and repairs objects an earlier buggy sync already corrupted.
 *
 *  - No declared PK on the object → discovery/stream is the authority (the fallback PK picker): the
 *    discovered opinion wins when it has one; otherwise the existing value stands. One exception:
 *    when this discovery names a key for the object (`discoveryNamedKey`), a *Discovered* field it
 *    does not name is no longer part of the key. The discovered key is replaced, not added to.
 *  - A declared PK exists → either/or: a `Discovered` field is never the declared key, so it is forced
 *    non-PK (blocking a new composite AND demoting an already-persisted one); a declared/custom field
 *    keeps its own declared `IsPrimaryKey` and discovery may not flip it.
 */
export function DecidePKPromotion(args: {
  objectHasDeclaredPK: boolean;
  fieldIsDiscovered: boolean;
  existingIsPrimaryKey: boolean;
  discoveredIsPrimaryKey: boolean | undefined;
  /** Whether this discovery marks at least one field of the object as its primary key. */
  discoveryNamedKey?: boolean;
}): { value: boolean; winner: 'Declared' | 'Discovered' } {
  const { objectHasDeclaredPK, fieldIsDiscovered, existingIsPrimaryKey, discoveredIsPrimaryKey, discoveryNamedKey } = args;
  if (!objectHasDeclaredPK) {
    if (discoveredIsPrimaryKey !== undefined) return { value: discoveredIsPrimaryKey, winner: 'Discovered' };
    if (discoveryNamedKey && fieldIsDiscovered && existingIsPrimaryKey) return { value: false, winner: 'Discovered' };
    return { value: existingIsPrimaryKey, winner: 'Declared' };
  }
  if (fieldIsDiscovered) return { value: false, winner: 'Declared' };
  return { value: existingIsPrimaryKey, winner: 'Declared' };
}

/** @deprecated Use {@link DecidePKPromotion}. */
export function decidePKPromotion(args: {
  objectHasDeclaredPK: boolean;
  fieldIsDiscovered: boolean;
  existingIsPrimaryKey: boolean;
  discoveredIsPrimaryKey: boolean | undefined;
  discoveryNamedKey?: boolean;
}): { value: boolean; winner: 'Declared' | 'Discovered' } {
  return DecidePKPromotion(args);
}

/**
 * Pure overlay rule for SEMANTIC string attributes (Description, DisplayName, the
 * IncrementalWatermarkField cursor name) — external-wins-when-present:
 *
 *   - The external system RETURNED a non-empty value that differs → Discovered wins (a
 *     returned source description overrides the metadata folder's).
 *   - The external system returned the SAME value → no change, Declared credited.
 *   - The external system was SILENT (null/undefined/empty) → the curated value sticks.
 *
 * Distinct from {@link decideBooleanOverlay} only in the empty-string handling: an empty
 * string from a describe is treated as silence, never as an instruction to blank a curated
 * value.
 */
export function DecideSemanticOverlay(
  declared: string | null | undefined,
  discovered: string | null | undefined,
): { value: string | null | undefined; changed: boolean; winner: 'Declared' | 'Discovered' } {
  const said = typeof discovered === 'string' && discovered.length > 0;
  if (!said) {
    return { value: declared, changed: false, winner: 'Declared' };
  }
  if (declared === discovered) {
    return { value: declared, changed: false, winner: 'Declared' };
  }
  return { value: discovered, changed: true, winner: 'Discovered' };
}

/** @deprecated Use {@link DecideSemanticOverlay}. */
export function decideSemanticOverlay(
  declared: string | null | undefined,
  discovered: string | null | undefined,
): { value: string | null | undefined; changed: boolean; winner: 'Declared' | 'Discovered' } {
  return DecideSemanticOverlay(declared, discovered);
}

/**
 * U2 — PURE width overlay: a rediscovery's measured width should only ever GROW the persisted catalog
 * `Length`, never shrink it. RSU widens the physical column but never shrinks it, so shrinking the
 * catalog `Length` (because this run's sample happened to be narrower than a prior run's) drifts the
 * two apart — the catalog says `nvarchar(128)` while the column is still `nvarchar(512)` — and a later
 * apply keyed off the catalog could truncate a value the wider column still holds. Returns the new
 * length + whether it changed. A null/undefined `srcMaxLength` is "no opinion" → keep the persisted
 * value (never clears a width to MAX). Large-text types carry their MAX in the Type, not here.
 */
export function DecideLengthOverlay(
  existingLength: number | null | undefined,
  srcMaxLength: number | null | undefined,
): { Length: number | null | undefined; changed: boolean } {
  if (srcMaxLength == null) return { Length: existingLength, changed: false };
  // -1 is MAX/unbounded — the convention both dialects already render as `(MAX)` (see
  // sqlServerDialect/postgresqlDialect: `length === -1` → unbounded). It is therefore the WIDEST
  // possible width, not the narrowest, and a numeric `>` comparison gets that exactly backwards:
  // any sampled width beats it, so an operator who widened a column to MAX had it silently
  // narrowed again on the next discovery. Records too long for the re-narrowed column are then
  // SKIPPED WHOLE (not truncated), so the data simply stops arriving.
  if (existingLength === -1) return { Length: -1, changed: false };
  // A source that explicitly reports unbounded wins over any finite persisted width, for the same
  // grow-only reason the numeric case below exists.
  if (srcMaxLength === -1) return { Length: -1, changed: existingLength !== -1 };
  if (existingLength == null || srcMaxLength > existingLength) {
    return { Length: srcMaxLength, changed: existingLength !== srcMaxLength };
  }
  return { Length: existingLength, changed: false };   // never shrink
}

/** @deprecated Use {@link DecideLengthOverlay}. */
export function decideLengthOverlay(
  existingLength: number | null | undefined,
  srcMaxLength: number | null | undefined,
): { Length: number | null | undefined; changed: boolean } {
  return DecideLengthOverlay(existingLength, srcMaxLength);
}

/** §7 — input for {@link decideAbsentDeactivations}. */
export interface AbsentDeactivationInput {
  /** Caller requested a deactivating (comprehensive) refresh. */
  DeactivateAbsent: boolean;
  /** Discovery is AUTHORITATIVE — it enumerated the FULL gamut the credentials expose. */
  IsAuthoritative: boolean;
  /** ExternalName of every object this discovery returned. */
  DiscoveredObjectNames: string[];
  /** Per discovered object (by ExternalName): the field names it returned. */
  DiscoveredFieldNamesByObject: Record<string, string[]>;
  /**
   * Per discovered object (by ExternalName): whether that field list is the object's COMPLETE
   * column set for this account, as DECLARED by the source (SourceObjectInfo.FieldsAreAuthoritative).
   *
   * Only a complete list may deactivate columns. This used to be inferred from "the list came back
   * non-empty", which cannot distinguish a source returning only the account's CUSTOM columns from
   * one returning the full mapping — so a custom-only source looked complete and its standard
   * columns became deactivation candidates.
   *
   * Now it is DECLARED: per object where the object states one, otherwise inherited from the
   * connector's own `DiscoveryIsAuthoritative`. A connector affirming a complete gamut is affirming
   * it for the fields the same describe returned; an object that returns only custom columns sets
   * this false to opt out.
   */
  FieldsAuthoritativeByObject: Record<string, boolean>;
  /** Current ACTIVE objects in the integration. */
  ActiveObjects: Array<{ ID: string; Name: string }>;
  /** persisted IO ID → its current ACTIVE fields. */
  ActiveFieldsByObjectID: Record<string, Array<{ ID: string; Name: string }>>;
  /** discovered ExternalName (any case) → persisted IO ID. */
  ObjectIDByName: Record<string, string>;
}

/**
 * §7 — PURE decision of which active objects/fields a comprehensive AUTHORITATIVE discovery should
 * DEACTIVATE (they are ABSENT from the discovery, so the source dropped them). Returns empty unless
 * BOTH `DeactivateAbsent` AND `IsAuthoritative` — a stubbed/empty/cache-driven/scoped discovery
 * (`IsAuthoritative=false`) deactivates NOTHING, because absence proves nothing and disabling would
 * wrongly wipe the Declared metadata that is the only source. Field-level applies only to objects
 * discovered WITH ≥1 field (zero discovered fields ⇒ not authoritative for that object's columns).
 * The inverse — reactivate-on-rediscover (Disabled → Active when it reappears) — is handled in the
 * upserts, not here. Pure ⇒ unit-testable without mocking the engine or provider.
 */
export function DecideAbsentDeactivations(input: AbsentDeactivationInput): {
  ObjectIDsToDeactivate: string[];
  FieldIDsToDeactivate: string[];
} {
  if (!input.DeactivateAbsent || !input.IsAuthoritative) {
    return { ObjectIDsToDeactivate: [], FieldIDsToDeactivate: [] };
  }
  const discovered = new Set(input.DiscoveredObjectNames.map((n) => n.toLowerCase()));
  const ObjectIDsToDeactivate = input.ActiveObjects.filter((o) => !discovered.has(o.Name.toLowerCase())).map((o) => o.ID);

  const FieldIDsToDeactivate: string[] = [];
  for (const [objName, fieldNames] of Object.entries(input.DiscoveredFieldNamesByObject)) {
    // Declared-complete only. An undeclared object (or one that returned nothing) says nothing
    // about what is absent, so nothing of its is disabled.
    if (input.FieldsAuthoritativeByObject[objName] !== true) continue;
    if (fieldNames.length === 0) continue; // a complete list that is empty would disable everything
    const objID = input.ObjectIDByName[objName.toLowerCase()];
    if (!objID) continue;
    const discoveredFields = new Set(fieldNames.map((f) => f.toLowerCase()));
    for (const f of input.ActiveFieldsByObjectID[objID] ?? []) {
      if (!discoveredFields.has(f.Name.toLowerCase())) FieldIDsToDeactivate.push(f.ID);
    }
  }
  return { ObjectIDsToDeactivate, FieldIDsToDeactivate };
}

/** @deprecated Use {@link DecideAbsentDeactivations}. */
export function decideAbsentDeactivations(input: AbsentDeactivationInput): {
  ObjectIDsToDeactivate: string[];
  FieldIDsToDeactivate: string[];
} {
  return DecideAbsentDeactivations(input);
}

/** §B — input for {@link decideSchemaLimitViolations}: the selected table/column counts + the operator caps. */
export interface SchemaLimitInput {
  /** Number of tables the user selected to materialize. */
  TableCount: number;
  /** Per selected table: its name + the column count it would materialize. */
  ColumnCountByTable: Array<{ Name: string; ColumnCount: number }>;
  /** Operator cap on table count (from MJ_INTEGRATION_MAX_TABLES). null = unbounded. */
  MaxTables: number | null;
  /** Operator cap on columns per table (from MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE). null = unbounded. */
  MaxColumnsPerTable: number | null;
}

/**
 * §B — PURE decision for the create-tables/RSU table+column caps. Returns a list of human-readable
 * violation messages (empty = within limits). These caps are OPERATOR/env guardrails (a user must not be
 * able to raise their own cap via the same API they apply with). Over-limit is REJECTED, never truncated.
 * `null` caps mean unbounded (the default), so the common case returns []. Pure ⇒ unit-testable without the
 * resolver/DB; the resolver builds the input from the selection and throws if this returns any violation.
 */
export function DecideSchemaLimitViolations(input: SchemaLimitInput): string[] {
  const violations: string[] = [];
  if (input.MaxTables !== null && input.TableCount > input.MaxTables) {
    violations.push(
      `Selected ${input.TableCount} tables, which exceeds the deployment's MJ_INTEGRATION_MAX_TABLES limit (${input.MaxTables}). ` +
      `The apply was REJECTED — no tables were created. Narrow the selection (the cap is an operator/env setting).`,
    );
  }
  if (input.MaxColumnsPerTable !== null) {
    const max = input.MaxColumnsPerTable;
    const offenders = input.ColumnCountByTable.filter((t) => t.ColumnCount > max);
    if (offenders.length > 0) {
      violations.push(
        `These selected table(s) exceed the deployment's MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE limit (${max}): ` +
        `${offenders.map((o) => `${o.Name} (${o.ColumnCount} columns)`).join(', ')}. ` +
        `The apply was REJECTED — no tables were created. Narrow the columns (the cap is an operator/env setting).`,
      );
    }
  }
  return violations;
}

/** @deprecated Use {@link DecideSchemaLimitViolations}. */
export function decideSchemaLimitViolations(input: SchemaLimitInput): string[] {
  return DecideSchemaLimitViolations(input);
}

/** Per-object provenance summary. */
export interface ObjectMergeLog {
  ObjectName: string;
  EffectiveSource: 'Declared' | 'Discovered' | 'Custom';
  /** Whether the row was just created (no prior). */
  Created: boolean;
  /** Whether any attribute changed from prior value. */
  Updated: boolean;
  /**
   * MJ-RUN-37 — WHICH attributes the overlay rewrote on an existing row, by IntegrationObject
   * column name (`'Description'`, `'DisplayName'`, `'IncrementalWatermarkField'`,
   * `'Status:reactivated'`). Empty for a created row and for an unchanged one.
   *
   * `Updated` alone says only THAT something moved. The schema evolution has to know WHAT, because
   * some overlay changes invalidate state that lives outside this table — a watermark-field swap
   * changes the meaning of every stored Pull cursor without adding a column, so a DDL diff cannot
   * see it. UpsertObject already computed this list to log it; it is returned so the evolution can
   * act on it rather than re-derive it from a diff that structurally cannot contain it.
   */
  ChangedAttributes: string[];
}

/**
 * MJ-RUN-37 — the overlay attributes whose change makes an object's stored Pull watermark
 * MEANINGLESS rather than merely stale.
 *
 * `IncrementalWatermarkField` names the source column the incremental filter is built from. Swap it
 * and the stored cursor value — captured from the OLD column — is applied as a lower bound on the
 * NEW one. Where the new column sorts later, every row below that value is filtered out at the
 * source and never fetched again. Nothing reports it: the run's fetch-integrity check compares what
 * arrived against what the source said matched the filter it was given, and those agree exactly.
 * The result is silent, permanent absence with no artifact to find it in.
 */
export const WATERMARK_INVALIDATING_ATTRIBUTES: readonly string[] = ['IncrementalWatermarkField'];

/**
 * Names of the objects whose persist-time overlay invalidated their Pull watermark.
 *
 * Pure, so the decision that matters — persist DETECTED it, evolution must ACT on it, and on
 * nothing else — is pinnable without a database.
 *
 * Two exclusions, both guarding against OVER-firing. Resetting a watermark costs a full re-fetch of
 * the object, so a rule that fires when nothing relevant changed quietly turns every refresh into a
 * fleet-wide full sync:
 *
 *  - a CREATED row is never a change. A brand-new object has no watermark to invalidate.
 *  - `restrictTo`, when given, limits the answer to that set (the evolution passes its CONTINUING
 *    entity maps). An object with no continuing map has no Pull watermark this run can reset, so
 *    reporting it would inflate the change set — and `HasChanges` — with a name nothing acts on.
 *    Matched case-insensitively, as every catalog-to-map reconciliation in this codebase is.
 *    Returned names keep the CATALOG's casing, which is what the source object is called.
 */
export function ObjectsWithWatermarkFieldChange(log: readonly ObjectMergeLog[], restrictTo?: readonly string[]): string[] {
  const allowed = restrictTo === undefined ? undefined : new Set(restrictTo.map((n) => n.toLowerCase()));
  const out: string[] = [];
  for (const entry of log) {
    if (entry.Created) continue;
    const changed = entry.ChangedAttributes ?? [];
    if (!changed.some((a) => WATERMARK_INVALIDATING_ATTRIBUTES.includes(a))) continue;
    if (allowed && !allowed.has(entry.ObjectName.toLowerCase())) continue;
    out.push(entry.ObjectName);
  }
  return out;
}

/**
 * The IntegrationObject columns an object upsert changed, as {@link ObjectMergeLog.ChangedAttributes}
 * reports them: the columns rebased from the declaration plus the overlay's own entries.
 *
 * The watermark counts only on its NET change. On a per-connection row the rebase can move
 * `IncrementalWatermarkField` to the declared value and the overlay can move it straight back to
 * what discovery reports, so the step list says nothing reliable about whether it changed. Getting
 * this wrong either way is costly: a declaration that moves it must reset the stored Pull cursor
 * (see {@link ObjectsWithWatermarkFieldChange}), and a rebase the overlay undoes must not, or every
 * refresh would re-fetch the object in full.
 *
 * Pure, so that rule is pinnable without a database.
 *
 * @param rebased Columns `RebaseFromDeclared` moved.
 * @param overlay The upsert's own change log; its `rebased:` summary entry is ignored.
 * @param watermarkBefore `IncrementalWatermarkField` before the rebase.
 * @param watermarkAfter `IncrementalWatermarkField` after the overlay.
 */
export function ObjectChangedAttributes(
  rebased: readonly string[],
  overlay: readonly string[],
  watermarkBefore: string | null,
  watermarkAfter: string | null,
): string[] {
  const out = [...new Set([...rebased, ...overlay.filter((c) => !c.startsWith('rebased:'))])]
    .filter((c) => c !== 'IncrementalWatermarkField');
  if (watermarkAfter !== watermarkBefore) out.push('IncrementalWatermarkField');
  return out;
}

export interface PersistSchemaResult {
  ObjectsCreated: number;
  ObjectsUpdated: number;
  FieldsCreated: number;
  FieldsUpdated: number;
  /**
   * Per-object and per-field merge provenance.
   * Lets the caller (e.g. progress-artifacts emitter, UI dashboard) surface
   * EXACTLY which source decided each attribute — declared static metadata,
   * runtime describe overlay, or initial creation. Structural transparency
   * per the framework's overlay-precedence rule.
   */
  ObjectMergeLog: ObjectMergeLog[];
  FieldMergeLog: FieldMergeLog[];
  /**
   * Names of the objects, and `Object.Field` for the fields, that phase 3 DEACTIVATED because an
   * authoritative discovery did not observe them. Previously this was a console line and nothing
   * else, so a declared field disappearing from every subsequent apply had no trace the caller
   * could surface. Empty unless `DeactivateAbsent` ran.
   */
  ObjectsDeactivated: string[];
  FieldsDeactivated: string[];
}

/**
 * Does the source actually STATE a type, or is this silence?
 *
 * {@link MapSourceType} answers every input, including `''` and `undefined`, because its fallback
 * has to produce something for a genuinely unknown column. That makes it unable to tell "the source
 * says this is text" from "the source said nothing" — and the caller used its answer either way.
 */
function SourceStatedAType(sourceType: string | null | undefined): boolean {
  return typeof sourceType === 'string' && sourceType.trim().length > 0;
}

/**
 * Type overlay, silence-respecting — the same rule {@link decideBooleanOverlay} applies to booleans.
 *
 * A source that states a type wins; a source that says NOTHING leaves the declaration alone. Without
 * the silence check, `MapSourceType('')` fell through to its `'nvarchar'` default and a describe with
 * no type opinion quietly rewrote a curated `datetimeoffset` or `bit` to `nvarchar` — the exact
 * "never fabricate values the source didn't give you" rule this file already enforces everywhere
 * else. Types are hard constraints (real DDL), so a wrong one is a migration, not a cosmetic drift.
 *
 * A declaration that states nothing still takes the mapped value, fallback included: something has
 * to be written, and there is no curated value to protect.
 */
export function DecideTypeOverlay(
  declaredType: string | null | undefined,
  sourceType: string | null | undefined,
): { value: string; winner: 'Declared' | 'Discovered' } {
  const declared = (declaredType ?? '').trim();
  if (!SourceStatedAType(sourceType)) {
    return declared.length > 0
      ? { value: declared, winner: 'Declared' }
      : { value: MapSourceType(''), winner: 'Discovered' };
  }
  const mapped = MapSourceType(sourceType as string);
  // #3527: integration schemas used to store every number as nvarchar. An EXISTING string column is not
  // retyped to a number on re-discovery (schema evolution only widens strings); only new columns are typed.
  if (IsLegacyStringNumber(declared, mapped)) {
    return { value: declared, winner: 'Declared' };
  }
  if (declared.length === 0 || declared === mapped) {
    return { value: mapped, winner: declared === mapped ? 'Declared' : 'Discovered' };
  }
  return { value: mapped, winner: 'Discovered' };
}

/** The numeric MJ types integration schemas now persist instead of nvarchar (#3527). */
const TYPED_NUMERIC_FIELD_TYPES: ReadonlySet<string> = new Set(['int', 'bigint', 'decimal', 'float']);

/** True when an existing string column would be retyped to a number — kept as it is (#3527). */
export function IsLegacyStringNumber(declaredType: string, mappedType: string): boolean {
  const declared = declaredType.trim().toLowerCase();
  return (declared === 'nvarchar' || declared === 'varchar') && TYPED_NUMERIC_FIELD_TYPES.has(mappedType);
}

/** @deprecated Use {@link DecideTypeOverlay}. */
export function decideTypeOverlay(
  declaredType: string | null | undefined,
  sourceType: string | null | undefined,
): { value: string; winner: 'Declared' | 'Discovered' } {
  return DecideTypeOverlay(declaredType, sourceType);
}

/**
 * Nullability overlay, silence-respecting.
 *
 * `AllowsNull ?? !IsRequired` computed `true` when the source stated NEITHER — because `!undefined`
 * is `true` — so a describe with no opinion on either attribute unconditionally overwrote a declared
 * `AllowsNull: false`. A required column silently became optional, and the DDL followed.
 *
 * The derivation from `IsRequired` is kept: a source that says a column is required HAS stated its
 * nullability, just indirectly. Only the both-silent case defers to the declaration.
 */
export function DecideNullabilityOverlay(
  declaredAllowsNull: boolean | null | undefined,
  sourceAllowsNull: boolean | undefined,
  sourceIsRequired: boolean | undefined,
): { value: boolean; winner: 'Declared' | 'Discovered' } {
  if (sourceAllowsNull === undefined && sourceIsRequired === undefined) {
    // Nothing said. Keep the declaration; default to permissive only when there is none.
    return { value: declaredAllowsNull ?? true, winner: 'Declared' };
  }
  const described = sourceAllowsNull ?? !sourceIsRequired;
  return {
    value: described,
    winner: declaredAllowsNull === described ? 'Declared' : 'Discovered',
  };
}

/** @deprecated Use {@link DecideNullabilityOverlay}. */
export function decideNullabilityOverlay(
  declaredAllowsNull: boolean | null | undefined,
  sourceAllowsNull: boolean | undefined,
  sourceIsRequired: boolean | undefined,
): { value: boolean; winner: 'Declared' | 'Discovered' } {
  return DecideNullabilityOverlay(declaredAllowsNull, sourceAllowsNull, sourceIsRequired);
}

/**
 * Maps generic source types (from connectors) to MJ EntityField-compatible type strings.
 */
function MapSourceType(sourceType: string): string {
  const t = (sourceType ?? '').trim().toLowerCase();
  // LARGE-text modalities → NVARCHAR(MAX). A serialized json/array/object value (and free-form
  // text) routinely exceeds the unsized-string floor (255); mapping these to a bounded `nvarchar`
  // makes the schema builder size them at 255, and the skip-on-overflow policy then DROPS every
  // record whose value is wider than 255 (the OpenWater `Program.rounds` / Path LMS `details`
  // class of bug — a nested array's JSON is ~287 chars). 'nvarchar(MAX)' is a valid IOF.Type and is
  // self-describing (no separate Length needed). Bounded scalar `string` keeps the 255 floor.
  if (t === 'text' || t === 'richtext' || t === 'json' || t === 'object' || t === 'array') return 'nvarchar(MAX)';
  if (t === 'nvarchar(max)' || t === 'varchar(max)' || t === 'ntext') return 'nvarchar(MAX)'; // already-MAX → preserve on re-discovery
  if (t === 'string' || t === 'nvarchar' || t === 'varchar' || t === 'nchar' || t === 'char') return 'nvarchar';
  if (t === 'integer' || t === 'int') return 'int';
  if (t === 'bigint' || t === 'long') return 'bigint';
  if (t === 'smallint') return 'smallint';
  if (t === 'tinyint') return 'tinyint';
  if (t === 'decimal' || t === 'currency' || t === 'money' || t === 'number' || t === 'numeric' || t === 'percent') return 'decimal';
  if (t === 'float' || t === 'double' || t === 'real') return 'float';
  if (t === 'boolean' || t === 'bool' || t === 'bit') return 'bit';
  if (t === 'date') return 'date';
  if (t === 'datetime' || t === 'datetimeoffset' || t === 'datetime2' || t === 'timestamp' || t === 'timestamptz') return 'datetimeoffset';
  if (t === 'time') return 'time';
  if (t === 'uuid' || t === 'uniqueidentifier') return 'uniqueidentifier';
  if (t === 'enum' || t === 'enumeration' || t === 'picklist' || t === 'multipicklist') return 'nvarchar';
  return 'nvarchar';
}

export class IntegrationSchemaSync {
  /**
   * Upserts IntegrationObject and IntegrationObjectField records from
   * dynamically discovered schema.
   *
   * - Objects matched by (IntegrationID, Name)
   * - Fields matched by (IntegrationObjectID, Name)
   * - Records are never deleted here — stale ones stick around
   *
   * **Merge strategy — describe wins for technical fields.** When a discovered
   * field matches an existing record, we refresh Type, AllowsNull, IsRequired,
   * and IsPrimaryKey from the live describe output. These are the attributes
   * that drive DDL generation and sync-time coercion; curated values can
   * (and do) drift from what the external system actually exposes and cause
   * overflow / null-violation errors.
   *
   * Curated metadata still wins for **semantic** fields — DisplayName,
   * Description (only filled when empty), Sequence, Category — because those
   * are human-authored and the describe output usually doesn't improve them.
   */
  public static async PersistDiscoveredSchema(opts: PersistSchemaOptions): Promise<PersistSchemaResult> {
    const { IntegrationID, SourceSchema, ContextUser } = opts;
    const md: IMetadataProvider = opts.Provider ?? Metadata.Provider;
    const engine = IntegrationEngineBase.Instance;
    const useBatch = opts.UseTransactionGroup ?? true;
    const result: PersistSchemaResult = {
      ObjectsCreated: 0,
      ObjectsUpdated: 0,
      FieldsCreated: 0,
      FieldsUpdated: 0,
      ObjectMergeLog: [],
      FieldMergeLog: [],
      ObjectsDeactivated: [],
      FieldsDeactivated: [],
    };

    // §D — NO runtime FK-from-stream inference. Foreign keys come ONLY from (a) declared metadata
    // (the curated .<vendor>.integration.json) or (b) the connector's own DiscoverFields/DiscoverObjects
    // (which read a real describe/schema endpoint and set IsForeignKey + ForeignKeyTarget). Discovery is a
    // lightweight PK-only guess; a naming-heuristic FK guess over the sampled stream produced false edges that
    // skewed the sync DAG, so it was removed. Whatever FK info SourceSchema.Objects already carries flows
    // through the Declared/Discovered merge as-is. (EnrichSchemaConstraints remains exported for offline use.)

    // Which catalog this discovery writes into. Refuse rather than fall back: writing one
    // connection's discovery into the catalog every other connection reads is exactly the failure
    // this design removes, and it would report success.
    if (opts.CatalogSource === 'PerConnection' && !opts.CompanyIntegrationID) {
      throw new Error(
        'PER_CONNECTION_CATALOG_MISSING: CatalogSource is PerConnection but no CompanyIntegrationID '
        + 'was supplied. Refusing to fall back to the shared catalog, which would persist this '
        + "connection's discovery into every other connection of the same connector.",
      );
    }
    const writer: CatalogWriter = opts.CatalogSource === 'PerConnection'
      ? new PerConnectionCatalogWriter(md, opts.CompanyIntegrationID!, IntegrationID, ContextUser, new Date())
      : new SharedCatalogWriter(md, IntegrationID, ContextUser);

    // Existing rows come from the DATABASE, not the engine cache. The cache is refreshed between
    // discovery passes, not within one, so the second pass of a two-pass run must be able to see
    // what the first pass persisted. It is also the only thing that works for the per-connection
    // catalog: its cached rows are read-only projections with no Save().
    const existingObjects = await writer.ObjectsInScope();

    // The declared floor a discovery overlays is still looked up by CONNECTOR: a per-connection
    // object records which declared row it was matched to, and that link is what makes
    // "whose definition is this" answerable later.
    const declaredByName = new Map<string, MJIntegrationObjectEntity>();
    // Explicitly the SHARED rows. That getter is scope-aware now, and inside a per-connection run
    // it would hand back this connection's own rows — so the discovery would overlay its own
    // previous output and the provenance link back to the declared definition would be lost.
    for (const declared of engine.GetSharedIntegrationObjects(IntegrationID)) {
      // The ROW, not just its id: a refresh rebases the connection's declared-owned columns from
      // it, so an open-app upgrade reaches connections that already discovered once.
      if (declared.ID) declaredByName.set(declared.Name.toLowerCase(), declared);
    }

    // Phase 1: upsert objects. Object upserts must complete before field upserts
    // (fields need ObjectID). Within this phase, upserts are independent so we
    // batch-execute via Promise.all (concurrency cap to avoid hammering the DB).
    const objectUpserts = SourceSchema.Objects.map((srcObj) => async () => {
      const objResult = await IntegrationSchemaSync.upsertObject(
        writer, srcObj, existingObjects, declaredByName.get(srcObj.ExternalName.toLowerCase()) ?? null,
        SourceSchema.IsAuthoritative === true);
      return { srcObj, ...objResult };
    });
    const objectResults = useBatch ? await IntegrationSchemaSync.batchExec(objectUpserts, 8) : await IntegrationSchemaSync.serialExec(objectUpserts);

    for (const r of objectResults) {
      result.ObjectsCreated += r.Created ? 1 : 0;
      result.ObjectsUpdated += r.Updated ? 1 : 0;
      result.ObjectMergeLog.push({
        ObjectName: r.srcObj.ExternalName,
        EffectiveSource: r.EffectiveSource,
        Created: r.Created,
        Updated: r.Updated,
        ChangedAttributes: r.ChangedAttributes,
      });
    }

    // Build sibling name→ID map for FK resolution during field upserts.
    // Combines the freshly-upserted set with whatever was already in the engine
    // cache, so discovered FK targets like "Contacts" resolve to a UUID regardless
    // of whether the target object was just created this run or pre-existed.
    const siblingNameToID = new Map<string, string>();
    for (const eo of existingObjects) {
      if (eo.ID) siblingNameToID.set(eo.Name.toLowerCase(), eo.ID);
    }
    for (const r of objectResults) {
      if (r.ObjectID) siblingNameToID.set(r.srcObj.ExternalName.toLowerCase(), r.ObjectID);
    }

    // Phase 2: upsert fields per object. Across objects is parallelizable; within
    // an object the field set is sequential against the cached field list.
    const fieldUpsertJobs = objectResults
      .filter((r) => r.ObjectID)
      .map((r) => async () => {
        const existingFields = await writer.FieldsForObject(r.ObjectID!);
        // The declared field rows this object's fields overlay, by lowercased name. Read from the
        // engine cache because the DECLARED catalog is shared and unchanged by this run — only the
        // per-connection copy is being written. Empty for an object with no declared counterpart,
        // which is the ordinary case for something discovery found on its own.
        const declaredObjectID = declaredByName.get(r.srcObj.ExternalName.toLowerCase())?.ID;
        const declaredFieldByName = new Map<string, string>();
        const declaredFieldRowByName = new Map<string, MJIntegrationObjectFieldEntity>();
        if (declaredObjectID) {
          for (const df of engine.GetIntegrationObjectFields(declaredObjectID)) {
            if (df.ID) {
              declaredFieldByName.set(df.Name.toLowerCase(), df.ID);
              declaredFieldRowByName.set(df.Name.toLowerCase(), df);
            }
          }
        }
        // U1 / rsuplan line 29 — the primary key is EITHER declared OR streamed, NEVER unioned. If the
        // object already carries a primary key from its declared metadata, streamed discovery must not
        // promote a *different* field to PK: that fabricates a composite whose extra, often-nullable
        // component breaks the generated spCreate read-back (`WHERE a=@a AND b=@b` never matches when the
        // added component is NULL — the HubSpot `id` + `hs_object_id` failure). Streaming still runs for
        // every object to find columns/widths/customs; ONLY the PK promotion is gated. A prior *discovered*
        // PK does not count as the authoritative declared key (excluded so a re-run can't self-perpetuate).
        // MJ-CAT-17: on a first discovery the per-connection field list is empty, so the declared key
        // must be read from the declaration itself or a streamed field would be promoted over it.
        const objectHasDeclaredPK = existingFields.some(f => f.IsPrimaryKey === true && f.MetadataSource !== 'Discovered')
          || [...declaredFieldRowByName.values()].some(f => f.IsPrimaryKey === true);
        // Whether this discovery names a key for the object. When it does, an earlier discovered
        // key it does not name is dropped, so the key never becomes old columns plus new ones.
        const discoveryNamedKey = r.srcObj.Fields.some(f => f.IsPrimaryKey === true);
        const perObjectLogs: FieldMergeLog[] = [];
        const perObjectStats = { created: 0, updated: 0 };
        for (const srcField of r.srcObj.Fields) {
          const fr = await IntegrationSchemaSync.upsertField(
            writer, r.ObjectID!, srcField, existingFields, siblingNameToID, objectHasDeclaredPK,
            r.srcObj.FieldsAreAuthoritative ?? SourceSchema.IsAuthoritative === true,
            declaredFieldByName.get(srcField.Name.toLowerCase()) ?? null,
            declaredFieldRowByName.get(srcField.Name.toLowerCase()) ?? null,
            discoveryNamedKey);
          if (fr.Created) perObjectStats.created++;
          if (fr.Updated) perObjectStats.updated++;
          perObjectLogs.push({
            ObjectName: r.srcObj.ExternalName,
            FieldName: srcField.Name,
            EffectiveSource: fr.EffectiveSource,
            AttributeWinners: fr.AttributeWinners,
          });
        }
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: 'persist.object.fields-done',
            objectName: r.srcObj.ExternalName,
            integrationObjectID: r.ObjectID,
            fieldsInSource: r.srcObj.Fields.length,
            fieldsCreated: perObjectStats.created,
            fieldsUpdated: perObjectStats.updated,
            fieldsUnchanged: r.srcObj.Fields.length - perObjectStats.created - perObjectStats.updated,
          }),
        );
        return { stats: perObjectStats, logs: perObjectLogs };
      });

    const fieldResults = useBatch ? await IntegrationSchemaSync.batchExec(fieldUpsertJobs, 8) : await IntegrationSchemaSync.serialExec(fieldUpsertJobs);

    for (const fr of fieldResults) {
      result.FieldsCreated += fr.stats.created;
      result.FieldsUpdated += fr.stats.updated;
      result.FieldMergeLog.push(...fr.logs);
    }

    // Phase 3 (gated): deactivate phantom objects/fields — declared IOs/IOFs ABSENT from this discovery,
    // so ApplyAll never materializes them (the phantom-table / advancedGen-cost problem). Runs ONLY when
    // BOTH (a) the caller requested it (DeactivateAbsent) AND (b) the discovery is AUTHORITATIVE — it
    // enumerated the FULL gamut the credentials expose (SourceSchema.IsAuthoritative). A stubbed/empty or
    // cache-driven discovery has IsAuthoritative=false, so absence proves NOTHING and nothing is disabled
    // (else it would wrongly wipe the Declared metadata that is the only source). Deactivate, never delete.
    //
    // Object-level and field-level retirement are separately gateable (DeactivateAbsentObjects /
    // DeactivateAbsentFields), because a STREAMING discovery needs them at different moments with
    // opposite scopes: a per-object persist holds that object's FULL field list but sees only one
    // object, and the final name pass sees every object but no fields. Both default to
    // DeactivateAbsent, so every caller that sets neither behaves exactly as before. The PURE decider
    // still decides both from one flag — its tests stay the cheapest correctness evidence here — and
    // its OUTPUT is filtered instead of forking its logic.
    const retireObjects = opts.DeactivateAbsentObjects ?? opts.DeactivateAbsent ?? false;
    const retireFields = opts.DeactivateAbsentFields ?? opts.DeactivateAbsent ?? false;
    if ((retireObjects || retireFields) && SourceSchema.IsAuthoritative) {
      // Gather the active set + per-discovered-object fields, then let the PURE decision
      // (decideAbsentDeactivations — unit-tested) choose what to Disable. The EFFECT (load + Save) is
      // applied here; the CHOICE lives in the pure function so it is testable without mocking the engine.
      const discoveredFieldNamesByObject: Record<string, string[]> = {};
      const fieldsAuthoritativeByObject: Record<string, boolean> = {};
      const objectIDByName: Record<string, string> = {};
      const activeFieldsByObjectID: Record<string, Array<{ ID: string; Name: string }>> = {};
      for (const r of objectResults) {
        if (!r.ObjectID) continue;
        discoveredFieldNamesByObject[r.srcObj.ExternalName] = r.srcObj.Fields.map((f) => f.Name);
        // A connector that affirms its discovery is COMPLETE is affirming it for the fields it
        // described too — that is the same describe call. So the object's own declaration wins,
        // and where it says nothing we inherit the connector's claim rather than assuming false.
        // Assuming false would mean no connector ever retires a column, which is the opposite of
        // what an authoritative full-mapping source is telling us.
        fieldsAuthoritativeByObject[r.srcObj.ExternalName] =
          r.srcObj.FieldsAreAuthoritative ?? SourceSchema.IsAuthoritative === true;
        objectIDByName[r.srcObj.ExternalName.toLowerCase()] = r.ObjectID;
        activeFieldsByObjectID[r.ObjectID] = (await writer.FieldsForObject(r.ObjectID))
          .filter((iof) => iof.Status === 'Active')
          .map((iof) => ({ ID: iof.ID, Name: iof.Name }));
      }
      const decision = DecideAbsentDeactivations({
        DeactivateAbsent: true,
        // The CONNECTOR's claim, not a constant. This was hardcoded true, which silently overrode
        // every connector that declares it cannot prove absence: a refresh that did not return an
        // object disabled it even for a source whose discovery is admittedly partial. Same rule the
        // field level now follows — only a source that says its enumeration is complete may retire
        // anything from it. Undefined reads as false; a scoped introspect already forces false.
        IsAuthoritative: SourceSchema.IsAuthoritative === true,
        DiscoveredObjectNames: SourceSchema.Objects.map((o) => o.ExternalName),
        DiscoveredFieldNamesByObject: discoveredFieldNamesByObject,
        FieldsAuthoritativeByObject: fieldsAuthoritativeByObject,
        ActiveObjects: existingObjects.filter((io) => io.Status === 'Active').map((io) => ({ ID: io.ID, Name: io.Name })),
        ActiveFieldsByObjectID: activeFieldsByObjectID,
        ObjectIDByName: objectIDByName,
      });
      let deactivated = 0;
      let removed = 0;
      for (const id of retireObjects ? decision.ObjectIDsToDeactivate : []) {
        const obj = await writer.LoadObject(id);
        if (obj) {
          // The WRITER decides disable-vs-delete: shared rows are the declared floor other
          // connections read and are only disabled; a per-connection row is deleted outright,
          // per plan.md ("Removed tables ... they just dont exist, its likely a cascade delete").
          const name = obj.Name;
          const outcome = await writer.RetireObject(obj);
          if (outcome.ok) {
            if (outcome.deleted) removed++; else deactivated++;
            result.ObjectsDeactivated.push(name);
          } else {
            LogError(`[IntegrationSchemaSync] Failed to retire phantom object ${id}: ${obj.LatestResult?.CompleteMessage ?? 'unknown'}`);
          }
        }
      }
      let fieldsDeactivated = 0;
      // Name each retired field's owner from the rows this run already read. The engine cache would
      // answer for the SHARED catalog only, so on a per-connection run it would silently miss and the
      // log line would carry a bare id.
      const objectNameByID = new Map(existingObjects.map((o) => [NormalizeUUID(o.ID), o.Name]));
      for (const id of retireFields ? decision.FieldIDsToDeactivate : []) {
        const f = await writer.LoadField(id);
        if (f) {
          const owner0 = f.IntegrationObjectID;
          const fname = f.Name;
          const outcome = await writer.RetireField(f);
          if (outcome.ok) {
            fieldsDeactivated++;
            const owner = objectNameByID.get(NormalizeUUID(owner0)) ?? owner0;
            result.FieldsDeactivated.push(`${owner}.${fname}`);
          }
          else LogError(`[IntegrationSchemaSync] Failed to deactivate phantom field ${id}: ${f.LatestResult?.CompleteMessage ?? 'unknown'}`);
        }
      }
      if (deactivated > 0 || removed > 0 || fieldsDeactivated > 0)
        console.log(
          `[IntegrationSchemaSync] Retired ${deactivated} disabled + ${removed} deleted object(s) and ${fieldsDeactivated} field(s) absent from authoritative discovery for ${IntegrationID}. Mirror tables and their data are untouched either way.`,
        );
    }

    console.log(
      `[IntegrationSchemaSync] Persisted schema for ${IntegrationID}: ${result.ObjectsCreated} objects created, ${result.ObjectsUpdated} updated, ${result.FieldsCreated} fields created, ${result.FieldsUpdated} updated`,
    );
    return result;
  }

  /**
   * Batch executor with bounded concurrency. Independent async jobs run in parallel
   * up to `concurrency`; failures within a job propagate as-is. This is the lightest-
   * weight batching primitive we can rely on without depending on a TransactionGroup
   * abstraction that doesn't exist in MJCore. Order-of-completion irrelevant for
   * upserts; order-of-emission preserved in the returned array.
   */
  private static async batchExec<T>(jobs: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
    const results: T[] = new Array(jobs.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (true) {
        const i = next++;
        if (i >= jobs.length) return;
        results[i] = await jobs[i]();
      }
    });
    await Promise.all(workers);
    return results;
  }

  /** Serial executor — slower, used for diagnostic runs where per-record errors matter. */
  private static async serialExec<T>(jobs: Array<() => Promise<T>>): Promise<T[]> {
    const out: T[] = [];
    for (const j of jobs) out.push(await j());
    return out;
  }

  // ── Object upsert ────────────────────────────────────────────────

  private static async upsertObject(
    writer: CatalogWriter,
    srcObj: SourceObjectInfo,
    existingObjects: MJIntegrationObjectEntity[],
    /** The declared row this object was matched to, or null when it exists only here. */
    declaredObject: MJIntegrationObjectEntity | null,
    /** Whether the connector claims its object enumeration is complete. Decides provenance. */
    discoveryIsAuthoritative: boolean,
  ): Promise<{
    ObjectID: string | null;
    Created: boolean;
    Updated: boolean;
    EffectiveSource: 'Declared' | 'Discovered' | 'Custom';
    /** Overlay attributes rewritten on an EXISTING row — see {@link ObjectMergeLog.ChangedAttributes}. */
    ChangedAttributes: string[];
  }> {
    let existing = existingObjects.find((o) => o.Name.toLowerCase() === srcObj.ExternalName.toLowerCase());
    // MJ-CAT-17. A per-connection catalog starts EMPTY, so on a connection's first discovery every
    // declared object is "new" here even though the connector declared it. Creating it from the
    // sample alone left APIPath = Name (every fetch 404'd), no pagination, no watermark field and no
    // declared keys — observed on the sandbox 2026-09-11, first PheedLoop sync: 27 objects, 27 HTTP 404s,
    // 0 rows. Seed the row FROM THE DECLARATION, then overlay exactly as for a row that already existed.
    // On the shared catalog a declared object always IS the existing row, so this never fires there.
    let seeded = false;
    if (!existing && declaredObject) {
      const row = await writer.NewObjectRow();
      writer.StampNewObject(row, declaredObject.ID, 'Declared');
      row.Name = declaredObject.Name;
      row.Status = 'Active';
      row.IsCustom = declaredObject.IsCustom;
      row.MetadataSource = declaredObject.MetadataSource;
      writer.RebaseFromDeclared(row, declaredObject, 'object');
      existing = row;
      seeded = true;
    }

    if (existing) {
      // The watermark column as it stood before this run touched the row. The rebase below can move
      // it to the declared value and the overlay can move it straight back, so the step list in
      // `changes` says nothing reliable about whether it CHANGED. ChangedAttributes reports it on its
      // net change only (see the return below).
      const watermarkBefore = existing.IncrementalWatermarkField ?? null;
      // Declared row exists. Overlay rule (external-wins-when-present): when the
      // EXTERNAL system returns a value for an attribute, that value overrides the curated
      // metadata; when the external system is SILENT on it, the curated value sticks. This is
      // the per-attribute overlay precedence — e.g. a source object that
      // returns a description overrides the metadata folder's description, but an object whose
      // describe carries none keeps the curated text. (Previously curated non-empty values were
      // never overwritten; the spec inverts that precedence.)
      let dirty = false;
      const changes: string[] = [];
      // plan.md: a refresh uses the DECLARATION as the source of truth and replaces what is in the
      // per-connection row, rather than overlaying discovery onto that row's own previous output.
      // Otherwise an open-app upgrade that changes a declared APIPath, page size or CRUD path never
      // reaches a connection that has already discovered once. No-op for the shared catalog, where
      // the row IS the declaration.
      const rebased = writer.RebaseFromDeclared(existing, declaredObject, 'object');
      if (rebased.length > 0) {
        dirty = true;
        changes.push(`rebased:${rebased.join('/')}`);
      }
      const descOverlay = DecideSemanticOverlay(existing.Description, srcObj.Description);
      if (descOverlay.changed) {
        existing.Description = descOverlay.value ?? null;
        dirty = true;
        changes.push('Description');
      }
      const labelOverlay = DecideSemanticOverlay(existing.DisplayName, srcObj.ExternalLabel);
      if (labelOverlay.changed) {
        existing.DisplayName = labelOverlay.value ?? null;
        dirty = true;
        changes.push('DisplayName');
      }
      // §3 metadata refresh — same external-wins-when-present rule for the watermark cursor
      // field: a discovery that REPORTS one overrides the stored value ("prefer new over old
      // always for the same existing columns"); a silent discovery leaves the
      // curated choice untouched.
      const wmOverlay = DecideSemanticOverlay(existing.IncrementalWatermarkField, srcObj.IncrementalWatermarkField);
      if (wmOverlay.changed) {
        existing.IncrementalWatermarkField = wmOverlay.value ?? null;
        dirty = true;
        changes.push('IncrementalWatermarkField');
      }
      // §7 REACTIVATE-on-rediscover: an object the source dropped (and we Disabled) that REAPPEARS in a
      // later discovery flips back to Active — deactivation is reversible, the active set always tracks
      // the live source. Matched against ALL rows (GetIntegrationObjectsByIntegrationID), so a Disabled
      // row is found and reactivated rather than duplicated (UQ_IntegrationObject_Name).
      if (existing.Status !== 'Active') {
        existing.Status = 'Active';
        dirty = true;
        changes.push('Status:reactivated');
      }
      if (dirty || seeded) {
        // LastSeenAt rides the save we are already doing. It is deliberately NOT refreshed for an
        // unchanged object: that would mean one extra round trip per object per run — 205 of them
        // on the largest catalog here — to record a timestamp nothing currently reads. So it means
        // "last run that changed this row", and the day something needs true last-seen it becomes
        // a set-based UPDATE, not a per-row save.
        writer.MarkSeen(existing, false);
        // A failed save used to be swallowed whole. That is how a declared row silently kept a
        // stale definition while the run reported success.
        let saveError: string | null = null;
        try {
          if (!(await existing.Save())) saveError = existing.LatestResult?.CompleteMessage ?? 'unknown validation failure';
        } catch (e) {
          saveError = e instanceof Error ? e.message : String(e);
        }
        if (saveError) {
          LogError(`[IntegrationSchemaSync] Failed to update object '${srcObj.ExternalName}': ${saveError}`);
        }
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: 'persist.object.updated',
            objectName: srcObj.ExternalName,
            integrationObjectID: existing.ID,
            effectiveSource: 'Declared',
            fieldsTouched: changes,
          }),
        );
        // A row seeded from its declaration this run is CREATED, and a created row is never a change,
        // so it reports none. Otherwise see ObjectChangedAttributes for why the watermark is netted.
        const changedAttributes = seeded
          ? []
          : ObjectChangedAttributes(rebased, changes, watermarkBefore, existing.IncrementalWatermarkField ?? null);
        return { ObjectID: existing.ID, Created: seeded, Updated: !seeded, EffectiveSource: 'Declared', ChangedAttributes: changedAttributes };
      }
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: 'persist.object.unchanged',
          objectName: srcObj.ExternalName,
          integrationObjectID: existing.ID,
          effectiveSource: 'Declared',
          reason: 'no-overlay-deltas',
        }),
      );
      return { ObjectID: existing.ID, Created: false, Updated: false, EffectiveSource: 'Declared', ChangedAttributes: [] };
    }

    // New row — mark as 'Discovered' by default. Vendor-signaled custom objects
    // (e.g. HubSpot namespace, Salesforce __c suffix) should be promoted to
    // 'Custom' by the concrete connector's DiscoverObjects override before
    // PersistDiscoveredSchema is called; absent a signal, 'Discovered' is the
    // safer label.
    try {
      const obj = await writer.NewObjectRow();
      // Ownership and provenance. On the shared catalog this writes the integration id and nothing
      // else, exactly as before. Provenance is coarse ON PURPOSE: a row is 'Declared' when a
      // curated definition matched it, 'Endpoint' when the connector's own enumeration claimed to
      // be complete, and 'Sampled' otherwise. The per-attribute truth lives in the merge log, not
      // in this single column.
      writer.StampNewObject(obj, declaredObject?.ID ?? null,
        declaredObject ? 'Declared' : (discoveryIsAuthoritative ? 'Endpoint' : 'Sampled'));
      obj.Name = srcObj.ExternalName;
      // APIPath is NOT NULL with no DB default. Declared objects get it from the metadata file;
      // a runtime-DISCOVERED object has no source APIPath (ExternalObjectSchema carries none),
      // so default it to the object name. Path-driven connectors read APIPath; runtime-discovery
      // connectors (e.g. a file feed) key off the object name and ignore it. Without this,
      // Save() fails the NOT-NULL check and the discovered object is silently lost.
      obj.APIPath = srcObj.ExternalName;
      obj.DisplayName = srcObj.ExternalLabel || srcObj.ExternalName;
      if (srcObj.Description) obj.Description = srcObj.Description;
      if (srcObj.IncrementalWatermarkField) obj.IncrementalWatermarkField = srcObj.IncrementalWatermarkField;
      obj.Status = 'Active';
      obj.IsCustom = true;
      obj.MetadataSource = 'Discovered';
      obj.Sequence = 999;
      const saved = await obj.Save();
      if (saved) {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: 'persist.object.created',
            objectName: srcObj.ExternalName,
            integrationObjectID: obj.ID,
            effectiveSource: 'Discovered',
            metadataSource: 'Discovered',
          }),
        );
        return { ObjectID: obj.ID, Created: true, Updated: false, EffectiveSource: 'Discovered', ChangedAttributes: [] };
      }
      // Save() returned false (validation/constraint failure) WITHOUT throwing — SURFACE it.
      // A silent false here is exactly how discovered objects vanished with zero signal.
      console.warn(
        `[IntegrationSchemaSync] Save() returned false creating IntegrationObject '${srcObj.ExternalName}': ${obj.LatestResult?.CompleteMessage ?? 'unknown validation failure'}`,
      );
    } catch (err) {
      console.warn(`[IntegrationSchemaSync] Failed to create IntegrationObject '${srcObj.ExternalName}': ${err instanceof Error ? err.message : err}`);
    }
    return { ObjectID: null, Created: false, Updated: false, EffectiveSource: 'Discovered', ChangedAttributes: [] };
  }

  // ── Field upsert ─────────────────────────────────────────────────

  private static async upsertField(
    writer: CatalogWriter,
    objectID: string,
    srcField: SourceFieldInfo,
    existingFields: MJIntegrationObjectFieldEntity[],
    siblingNameToID: Map<string, string> | undefined,
    objectHasDeclaredPK: boolean,
    /** Whether the connector claims its field enumeration for this object is complete. */
    fieldsAuthoritative: boolean,
    /** The declared field this was matched to, or null when it exists only here. */
    declaredFieldID: string | null = null,
    /** The declared field ROW, when the caller has it — what a first discovery seeds from (MJ-CAT-17). */
    declaredField: MJIntegrationObjectFieldEntity | null = null,
    /** Whether this discovery marks at least one field of the object as its primary key. */
    discoveryNamedKey = false,
  ): Promise<{
    Created: boolean;
    Updated: boolean;
    EffectiveSource: 'Declared' | 'Discovered' | 'Custom';
    AttributeWinners: FieldMergeLog['AttributeWinners'];
  }> {
    const resolveFK = (target?: string | null): string | undefined => {
      if (!target || !siblingNameToID) return undefined;
      return siblingNameToID.get(target.toLowerCase());
    };
    let existing = existingFields.find((f) => f.Name.toLowerCase() === srcField.Name.toLowerCase());
    // MJ-CAT-17 — see upsertObject. A declared field with no per-connection row yet is seeded from the
    // declaration (type, width, key flags, sequence) and then overlaid like an existing row.
    let seeded = false;
    let fieldDirtyFromAdoption = false;
    if (!existing && declaredField) {
      const row = await writer.NewFieldRow();
      writer.StampNewField(row, declaredField.ID, 'Declared');
      row.IntegrationObjectID = objectID;
      row.Name = declaredField.Name;
      row.Status = 'Active';
      row.IsCustom = declaredField.IsCustom;
      row.MetadataSource = declaredField.MetadataSource;
      writer.RebaseFromDeclared(row, declaredField, 'field');
      existing = row;
      seeded = true;
    }
    const winners: FieldMergeLog['AttributeWinners'] = {};

    if (existing) {
      // MJ-CAT-21 — re-assert the DECLARATION on a row that already exists.
      //
      // upsertObject does this for objects (see its existing-row branch) under a comment that
      // states the reason: a refresh uses the declaration as the source of truth for a
      // per-connection row rather than overlaying discovery onto that row's own previous output.
      // Fields never got the same treatment, so a connector release that changed a declared FIELD
      // — its type, its width, its key flags — reached only connections that had never seen that
      // field, and silently skipped every connection that already had it.
      //
      // Observed: PheedLoop 1.4.6 added `eventCode` to the Attendees primary key. A connection that
      // had discovered `eventCode` from the source before 1.4.6 declared it already had the row, so
      // the new key never landed — its catalog kept a single-column key while the declaration said
      // two, and nothing reported a problem, because from the persist's point of view nothing
      // changed.
      //
      // `AdoptDeclaration`, not `RebaseFromDeclared`: the rebase alone is not enough. The row still
      // reads `MetadataSource = 'Discovered'`, and decidePKPromotion below uses exactly that to
      // rule that a declared key cannot include this field — so the rebase would set IsPrimaryKey
      // and have it demoted again before the row was ever saved. Adoption records that the row is
      // declared now, which is what makes the decision downstream come out right.
      if (!seeded && declaredField) {
        const adopted = writer.AdoptDeclaration(existing, declaredField, 'field');
        if (adopted.length > 0) {
          fieldDirtyFromAdoption = true;
        }
      }
      // Declared row exists. Overlay rule — external-wins-when-present, per attribute:
      //  - Describe wins for DDL-affecting attributes (Type, AllowsNull, IsRequired, IsPrimaryKey,
      //    IsUniqueKey, IsReadOnly) whenever the source states an opinion; `undefined` = no opinion
      //    and the Declared value sticks (decideBooleanOverlay). Width is the spec's one explicit
      //    exception: "pick the larger" (decideLengthOverlay — grow-only, never shrink).
      //  - Semantic attributes (Description, DisplayName) follow the SAME rule: a source that
      //    RETURNS a value overrides the curated one; a silent source keeps the curated value.
      // (The worked example — a returned description overrides the metadata
      //    folder's description; absent, the metadata description stays.)
      //
      // Returned attribute winners surface EXACTLY which source decided each
      // attribute so the caller (progress emitter, UI) can show structural
      // transparency on the merge.
      let dirty = fieldDirtyFromAdoption;
      // §7 REACTIVATE-on-rediscover: a field the source dropped (and we Disabled) that REAPPEARS flips
      // back to Active. existingFields includes Disabled rows, so it is reactivated, not duplicated.
      if (existing.Status !== 'Active') {
        existing.Status = 'Active';
        dirty = true;
      }
      // SyncDirective follows the same rule as every other attribute: a source that STATES
      // a directive overrides the stored one; a silent source (undefined) keeps whatever is
      // stored — so a directive set by an operator by hand survives connectors that predate
      // the feature. Stored in Configuration (JSON), so no DDL is involved.
      if (srcField.SyncDirective !== undefined) {
        const nextConfig = WriteFieldSyncDirective(existing.Configuration, srcField.SyncDirective);
        if (nextConfig !== existing.Configuration
            && ReadFieldSyncDirective(nextConfig) !== ReadFieldSyncDirective(existing.Configuration)) {
          existing.Configuration = nextConfig;
          dirty = true;
        }
      }
      const typeOverlay = DecideTypeOverlay(existing.Type, srcField.SourceType);
      const nullabilityOverlay = DecideNullabilityOverlay(
        existing.AllowsNull, srcField.AllowsNull, srcField.IsRequired);
      const describedAllowsNull = nullabilityOverlay.value;

      if (existing.Type !== typeOverlay.value) {
        existing.Type = typeOverlay.value;
        dirty = true;
      }
      winners.Type = typeOverlay.winner;
      // Length is DDL-affecting (describe wins): seed it so the column is sized
      // nvarchar(N) instead of defaulting to NVARCHAR(MAX) downstream. (Large-text types carry
      // their MAX in the Type itself — 'nvarchar(MAX)' — via MapSourceType, so no length here.)
      // U2 — describe wins only to GROW the persisted width, never to shrink it (see decideLengthOverlay).
      const lengthOverlay = DecideLengthOverlay(existing.Length, srcField.MaxLength);
      if (lengthOverlay.changed) {
        existing.Length = lengthOverlay.Length;
        dirty = true;
      }
      if (srcField.Precision != null && existing.Precision !== srcField.Precision) {
        existing.Precision = srcField.Precision;
        dirty = true;
      }
      if (srcField.Scale != null && existing.Scale !== srcField.Scale) {
        existing.Scale = srcField.Scale;
        dirty = true;
      }
      if (existing.AllowsNull !== describedAllowsNull) {
        existing.AllowsNull = describedAllowsNull;
        dirty = true;
      }
      winners.AllowsNull = nullabilityOverlay.winner;
      // No-fabrication overlay rule for boolean attributes — see
      // `decideBooleanOverlay`.  Discovered values only override when
      // the source actually has an opinion (defined boolean).  Undefined
      // means "no opinion" — the Declared value sticks.  Pre-Phase 0
      // v5.39.x this branch treated undefined as `false` and silently
      // wiped every declared PK on HubSpot/SF the moment live discovery
      // ran.  See IntegrationSchemaSync.test.ts for the regression pin.
      const reqOverlay = DecideBooleanOverlay(existing.IsRequired, srcField.IsRequired);
      if (reqOverlay.winner === 'Discovered' && reqOverlay.value !== undefined) {
        existing.IsRequired = reqOverlay.value;
        dirty = true;
      }
      winners.IsRequired = reqOverlay.winner;

      // U1 / rsuplan line 29 — either/or PK with self-heal. When a declared PK exists, discovery may not
      // add a *different* field as PK (fabricated composite → nullable component breaks the spCreate
      // read-back); and a Discovered field that was previously wrongly promoted is DEMOTED here (its
      // uniqueness survives via the IsUniqueKey overlay below). With no declared PK, the stream picker wins.
      const pkDecision = DecidePKPromotion({
        objectHasDeclaredPK,
        fieldIsDiscovered: existing.MetadataSource === 'Discovered',
        existingIsPrimaryKey: existing.IsPrimaryKey === true,
        discoveredIsPrimaryKey: srcField.IsPrimaryKey,
        discoveryNamedKey,
      });
      if ((existing.IsPrimaryKey === true) !== pkDecision.value) {
        existing.IsPrimaryKey = pkDecision.value;
        dirty = true;
      }
      winners.IsPrimaryKey = pkDecision.winner;

      const uqOverlay = DecideBooleanOverlay(existing.IsUniqueKey, srcField.IsUniqueKey);
      if (uqOverlay.winner === 'Discovered' && uqOverlay.value !== undefined) {
        existing.IsUniqueKey = uqOverlay.value;
        dirty = true;
      }
      winners.IsUniqueKey = uqOverlay.winner;

      const roOverlay = DecideBooleanOverlay(existing.IsReadOnly, srcField.IsReadOnly);
      if (roOverlay.winner === 'Discovered' && roOverlay.value !== undefined) {
        existing.IsReadOnly = roOverlay.value;
        dirty = true;
      }
      winners.IsReadOnly = roOverlay.winner;
      // Description / DisplayName — external-wins-when-present: a source that
      // returns a value overrides the curated one; a silent source keeps the curated value.
      const fieldDescOverlay = DecideSemanticOverlay(existing.Description, srcField.Description);
      if (fieldDescOverlay.changed) {
        existing.Description = fieldDescOverlay.value ?? null;
        dirty = true;
        winners.Description = 'Discovered';
      } else if (existing.Description) {
        winners.Description = 'Declared';
      }
      const fieldLabelOverlay = DecideSemanticOverlay(existing.DisplayName, srcField.Label);
      if (fieldLabelOverlay.changed) {
        existing.DisplayName = fieldLabelOverlay.value ?? null;
        dirty = true;
      }
      // FK metadata overlay: declared wins if already set. Otherwise resolve the
      // discovered ForeignKeyTarget name against sibling objects in this integration
      // and persist the UUID. Unresolvable targets leave the field FK-less rather than
      // fabricating an ID — explorer agents/users get to set the link later.
      if (srcField.IsForeignKey && srcField.ForeignKeyTarget && !existing.RelatedIntegrationObjectID) {
        const resolvedID = resolveFK(srcField.ForeignKeyTarget);
        if (resolvedID) {
          existing.RelatedIntegrationObjectID = resolvedID;
          dirty = true;
          winners.ForeignKey = 'Discovered';
        }
      } else if (existing.RelatedIntegrationObjectID) {
        winners.ForeignKey = 'Declared';
      }
      if (dirty || seeded) {
        const saved = await existing.Save();
        if (!saved) {
          console.warn(`[IntegrationSchemaSync] UpsertField save failed for '${srcField.Name}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return { Created: seeded, Updated: !seeded, EffectiveSource: 'Declared', AttributeWinners: winners };
      }
      return { Created: false, Updated: false, EffectiveSource: 'Declared', AttributeWinners: winners };
    }

    // New field — discovered for the first time
    try {
      const field = await writer.NewFieldRow();
      writer.StampNewField(field, declaredFieldID,
        declaredFieldID ? 'Declared' : (fieldsAuthoritative ? 'Endpoint' : 'Sampled'));
      // On the per-connection catalog this column is a view alias of CompanyIntegrationObjectID and
      // the writer maps it; on the shared one it is the column itself. Either way the parent link
      // is written the same way here.
      field.IntegrationObjectID = objectID;
      field.Name = srcField.Name;
      field.DisplayName = srcField.Label || srcField.Name;
      if (srcField.Description) field.Description = srcField.Description;
      field.Type = MapSourceType(srcField.SourceType);
      // A declared 'Exclude' lands in Configuration from the first discovery, so the field
      // never contributes to a single sync. 'Sync'/undefined writes nothing.
      if (srcField.SyncDirective === 'Exclude') {
        field.Configuration = WriteFieldSyncDirective(null, 'Exclude');
      }
      // Persist the discovered length onto IOF.Length so the schema builder sizes the column
      // (nvarchar(N)). Large-text types carry their MAX in the Type ('nvarchar(MAX)') via
      // MapSourceType, so no length is set for them here.
      if (srcField.MaxLength != null) field.Length = srcField.MaxLength;
      if (srcField.Precision != null) field.Precision = srcField.Precision;
      if (srcField.Scale != null) field.Scale = srcField.Scale;
      field.AllowsNull = srcField.AllowsNull ?? !srcField.IsRequired;
      // New row: there is no declared value to wipe, so the NOT-NULL column takes the safe
      // default when the source had no opinion (undefined). The overlay path above is where
      // undefined MUST stay undefined (U1) — this is creation, not overlay.
      // U1 / rsuplan line 29 — a newly-discovered field may BE the PK only when the object has NO
      // declared PK (either/or). With a declared PK present a streamed field never becomes a PK
      // component (its uniqueness rides IsUniqueKey below). Same pure rule as the overlay path.
      field.IsPrimaryKey = DecidePKPromotion({
        objectHasDeclaredPK,
        fieldIsDiscovered: true,
        existingIsPrimaryKey: false,
        discoveredIsPrimaryKey: srcField.IsPrimaryKey,
      }).value;
      field.IsRequired = srcField.IsRequired;
      field.IsReadOnly = srcField.IsReadOnly ?? false;
      field.IsUniqueKey = srcField.IsUniqueKey ?? false;
      field.Status = 'Active';
      field.IsCustom = true;
      field.MetadataSource = 'Discovered';
      field.Sequence = 999;
      if (srcField.IsForeignKey && srcField.ForeignKeyTarget) {
        const resolvedID = resolveFK(srcField.ForeignKeyTarget);
        if (resolvedID) field.RelatedIntegrationObjectID = resolvedID;
      }
      const saved = await field.Save();
      const initialWinners: FieldMergeLog['AttributeWinners'] = {
        Type: 'Initial',
        Length: 'Initial',
        AllowsNull: 'Initial',
        IsRequired: 'Initial',
        IsPrimaryKey: 'Initial',
        IsUniqueKey: 'Initial',
        IsReadOnly: 'Initial',
        Description: 'Initial',
        ForeignKey: 'Initial',
      };
      return { Created: saved, Updated: false, EffectiveSource: 'Discovered', AttributeWinners: initialWinners };
    } catch (err) {
      console.warn(`[IntegrationSchemaSync] Failed to create IntegrationObjectField '${srcField.Name}': ${err instanceof Error ? err.message : err}`);
    }
    return { Created: false, Updated: false, EffectiveSource: 'Discovered', AttributeWinners: {} };
  }

  // ── Action generation for discovered custom objects ──────────────

  /**
   * Generates Action entities for newly discovered custom objects by
   * feeding them through the same `ActionMetadataGenerator` used for
   * standard objects, then persisting the result via BaseEntity.Save().
   *
   * This ensures custom object actions are structurally identical to
   * standard ones — same verbs, same param shapes, same result codes.
   */
  public static async GenerateActionsForCustomObjects(opts: {
    IntegrationName: string;
    CustomObjects: IntegrationObjectInfo[];
    SupportsSearch: boolean;
    SupportsListing: boolean;
    ContextUser: UserInfo;
    IconClass?: string;
    Provider?: IMetadataProvider;
  }): Promise<{ ActionsCreated: number }> {
    const { IntegrationName, CustomObjects, ContextUser } = opts;
    if (CustomObjects.length === 0) return { ActionsCreated: 0 };

    // Use the same generator as the offline CLI
    const generator = new ActionMetadataGenerator();
    const result = generator.Generate({
      IntegrationName,
      CategoryName: IntegrationName,
      IconClass: opts.IconClass ?? 'fa-solid fa-plug',
      Objects: CustomObjects,
      IncludeSearch: opts.SupportsSearch,
      IncludeList: opts.SupportsListing,
      CreateCategory: true,
    });

    // Persist action records via BaseEntity — same structure, just saved to DB
    // instead of writing to mj-sync JSON
    const md: IMetadataProvider = opts.Provider ?? Metadata.Provider;
    let created = 0;

    // Ensure category exists
    const categoryID = await IntegrationSchemaSync.resolveOrCreateCategory(md, IntegrationName, result.CategoryRecords, ContextUser);

    for (const actionRecord of result.ActionRecords) {
      const actionName = actionRecord.fields['Name'] as string;

      // Skip if action already exists
      const rv = new RunView();
      const existing = await rv.RunView(
        {
          EntityName: 'MJ: Actions',
          ExtraFilter: `Name='${actionName.replace(/'/g, "''")}'`,
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'simple',
          Fields: ['ID'],
        },
        ContextUser,
      );
      if (existing.Success && existing.Results.length > 0) continue;

      try {
        const actionID = await IntegrationSchemaSync.persistActionRecord(md, actionRecord, categoryID, ContextUser);
        if (actionID) created++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[IntegrationSchemaSync] Failed to create action '${actionName}': ${msg}`);
      }
    }

    if (created > 0) {
      console.log(`[IntegrationSchemaSync] Created ${created} actions for ${CustomObjects.length} custom objects in ${IntegrationName}`);
    }
    return { ActionsCreated: created };
  }

  private static async persistActionRecord(
    md: IMetadataProvider,
    record: { fields: Record<string, unknown>; relatedEntities: Record<string, Array<{ fields: Record<string, unknown> }>> },
    categoryID: string | null,
    contextUser: UserInfo,
  ): Promise<string | null> {
    const action = await md.GetEntityObject<MJActionEntity>('MJ: Actions', contextUser);
    action.NewRecord();
    action.Name = record.fields['Name'] as string;
    action.Description = (record.fields['Description'] as string) ?? '';
    action.Type = 'Custom';
    action.Status = 'Active';
    action.DriverClass = record.fields['DriverClass'] as string;
    // Config is a JSON object from the generator — stringify it
    const configObj = record.fields['Config'];
    action.Set('Config_', typeof configObj === 'string' ? configObj : JSON.stringify(configObj));
    if (categoryID) action.CategoryID = categoryID;
    if (record.fields['IconClass']) action.Set('IconClass', record.fields['IconClass'] as string);

    const saved = await action.Save();
    if (!saved) return null;

    // Persist params
    const params = record.relatedEntities['MJ: Action Params'] ?? [];
    for (const p of params) {
      const param = await md.GetEntityObject<MJActionParamEntity>('MJ: Action Params', contextUser);
      param.NewRecord();
      param.ActionID = action.ID;
      param.Name = p.fields['Name'] as string;
      param.Type = p.fields['Type'] as 'Input' | 'Output' | 'Both';
      param.ValueType = (p.fields['ValueType'] ?? 'Scalar') as 'Scalar' | 'Simple Object' | 'BaseEntity Sub-Class' | 'Other' | 'MediaOutput';
      param.IsArray = (p.fields['IsArray'] as boolean) ?? false;
      param.IsRequired = (p.fields['IsRequired'] as boolean) ?? false;
      if (p.fields['Description']) param.Description = p.fields['Description'] as string;
      await param.Save();
    }

    // Persist result codes
    const codes = record.relatedEntities['MJ: Action Result Codes'] ?? [];
    for (const c of codes) {
      const code = await md.GetEntityObject<MJActionResultCodeEntity>('MJ: Action Result Codes', contextUser);
      code.NewRecord();
      code.ActionID = action.ID;
      code.ResultCode = c.fields['ResultCode'] as string;
      if (c.fields['Description']) code.Description = c.fields['Description'] as string;
      code.IsSuccess = (c.fields['IsSuccess'] as boolean) ?? false;
      await code.Save();
    }

    return action.ID;
  }

  private static async resolveOrCreateCategory(
    md: IMetadataProvider,
    integrationName: string,
    categoryRecords: Array<{ fields: Record<string, unknown> }>,
    contextUser: UserInfo,
  ): Promise<string | null> {
    const rv = new RunView();
    const existing = await rv.RunView<MJActionCategoryEntity>(
      {
        EntityName: 'MJ: Action Categories',
        ExtraFilter: `Name='${integrationName.replace(/'/g, "''")}'`,
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'entity_object',
      },
      contextUser,
    );

    if (existing.Success && existing.Results.length > 0) {
      return existing.Results[0].ID;
    }

    // Create from generator's category record if available
    const catRecord = categoryRecords[0];
    try {
      const cat = await md.GetEntityObject<MJActionCategoryEntity>('MJ: Action Categories', contextUser);
      cat.NewRecord();
      cat.Name = integrationName;
      cat.Description = (catRecord?.fields['Description'] as string) ?? `Actions for ${integrationName} integration`;
      cat.Status = 'Active';
      const saved = await cat.Save();
      return saved ? cat.ID : null;
    } catch {
      return null;
    }
  }
}
