/**
 * @module agent/plan-metadata-validator
 *
 * `PlanMetadataValidator` — every name a plan presents, resolved against the passed provider's metadata before the plan
 * is shown (PR 5, A3; F-PIT-8, F-AG-3). The target entity and variable, each Entity and Query source, each column
 * feature, each leakage field, each experiment's feature set and every column a unit draft names must resolve; a name
 * that does not is an {@link UnresolvedReference} carrying its payload path. Entities resolve by
 * `PredictiveStudioPipelineBuilder.ResolveEntity` (the builder's own rules), fields by `EntityInfo.Fields`. Feature
 * Pipeline sources are rows, not metadata, so {@link PlanMetadataValidator.ValidateFeaturePipelines} reads them.
 */
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { RunView, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import type { ModelingPlanSpec, UnitDraft, UnresolvedReference } from '@memberjunction/predictive-studio-core';

import { PredictiveStudioPipelineBuilder } from './pipeline-builder';

/** The provider members validation reads: the entity lookups and the query catalog. */
export type PlanValidationProvider = Pick<IMetadataProvider, 'EntityByName' | 'Entities' | 'Queries'>;

/** The feature kinds that name a column of their source (the others are derived upstream). */
const COLUMN_FEATURE_KINDS: readonly string[] = ['numeric', 'categorical'];

/**
 * A drafted target entity that is one letter from a table the person named (Task 14c): the word the person wrote, the
 * entity drafted, and every entity the word names exactly (empty: it names no table).
 */
export interface TargetNearMiss {
  readonly Requested: string;
  readonly Drafted: string;
  readonly Exact: readonly string[];
}

/**
 * A label drafted on a column the person listed among the inputs to use (Task 14c): the label column, the list it is in
 * (as the person wrote it, in order), and the grain entity's other columns (not listed, not a primary key) in field order.
 */
export interface LabelNamedAsInput {
  readonly Label: string;
  readonly Listed: readonly string[];
  readonly Others: readonly string[];
}

/** What joins two names of one list in a request: a comma (optionally with "and"/"or"/"&"), or "and"/"or"/"&" alone. */
const LIST_JOINER = /^\s*(?:,\s*(?:(?:and|or|&)\s+)?|(?:and|or|&)\s+)$/i;

/** Collects unresolved names once each, in the order they were found. */
class ReferenceCollector {
  private readonly seen = new Set<string>();
  public readonly References: UnresolvedReference[] = [];

  /** Records `name` at `path` unless the same kind and name was already recorded. */
  public Add(path: string, name: string, kind: UnresolvedReference['kind']): void {
    const key = `${kind}:${name.trim().toLowerCase()}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.References.push({ path, name, kind });
  }
}

/** Resolves every name of a plan against metadata. */
export class PlanMetadataValidator {
  /** The plan's unresolved names against `provider`'s metadata; `[]` when every name resolves. */
  public static Validate(plan: ModelingPlanSpec, provider: PlanValidationProvider): UnresolvedReference[] {
    const out = new ReferenceCollector();
    const target = PlanMetadataValidator.checkTarget(plan, provider, out);
    const sources = PlanMetadataValidator.checkSources(plan, provider, out);
    PlanMetadataValidator.checkFeatures(plan, provider, target, out);
    PlanMetadataValidator.checkLeakageNotes(plan, provider, target, sources, out);
    PlanMetadataValidator.checkExperiments(plan, out);
    if (plan.UnitDraft) PlanMetadataValidator.checkUnitDraft(plan.UnitDraft, provider, out);
    return out.References;
  }

  /**
   * For a plan still being gathered: the target entity when it does not exist (with the target variable, which cannot
   * resolve on it), so a request for an entity the database lacks is caught before the rest of the plan is drafted.
   * `[]` while the target names no entity yet, and whenever the entity resolves: on a real entity the variable may be a
   * derived outcome the unit maps to a column, checked by the unit draft and `Validate` (D5-W4-1).
   */
  public static ValidateTarget(plan: Pick<ModelingPlanSpec, 'TargetDefinition'>, provider: PlanValidationProvider): UnresolvedReference[] {
    const t = plan.TargetDefinition;
    if (!t?.EntityName?.trim() || PredictiveStudioPipelineBuilder.ResolveEntity(t.EntityName, provider)) return [];
    const out = new ReferenceCollector();
    out.Add('TargetDefinition.EntityName', t.EntityName, 'entity');
    if (t.TargetVariable?.trim()) out.Add('TargetDefinition.TargetVariable', t.TargetVariable, 'field');
    return out.References;
  }

  /** The plan's Feature Pipeline sources that name no `MJ: Record Processes` row, read through `provider` as `user`. */
  public static async ValidateFeaturePipelines(plan: ModelingPlanSpec, provider: IMetadataProvider, user: UserInfo): Promise<UnresolvedReference[]> {
    const refs = (plan.CandidateSources || []).map((s, i) => ({ s, i })).filter(({ s }) => s.Kind === 'FeaturePipeline');
    if (refs.length === 0) return [];
    const names = refs.map(({ s }) => `'${EscapeSQLString(s.Ref)}'`).join(',');
    const rows = await RunView.FromMetadataProvider(provider).RunView<Pick<MJRecordProcessEntity, 'Name'>>({
      EntityName: 'MJ: Record Processes', ExtraFilter: `Name IN (${names})`, Fields: ['Name'], ResultType: 'simple',
    }, user);
    if (!rows.Success) throw new Error(`Predictive Studio: reading the plan's Feature Pipelines failed: ${rows.ErrorMessage || 'unknown error'}`);
    const found = new Set(rows.Results.map((r) => r.Name.trim().toLowerCase()));
    return refs.filter(({ s }) => !found.has(s.Ref.trim().toLowerCase())).map(({ s, i }) => ({ path: `CandidateSources[${i}].Ref`, name: s.Ref, kind: 'feature-pipeline' }));
  }

  /** The target entity (null when it does not resolve) after checking it and the target variable. */
  private static checkTarget(plan: ModelingPlanSpec, provider: PlanValidationProvider, out: ReferenceCollector): EntityInfo | null {
    const t = plan.TargetDefinition;
    const entity = PredictiveStudioPipelineBuilder.ResolveEntity(t.EntityName, provider) || null;
    if (!entity) out.Add('TargetDefinition.EntityName', t.EntityName, 'entity');
    if (!PlanMetadataValidator.HasField(entity, t.TargetVariable)) out.Add('TargetDefinition.TargetVariable', t.TargetVariable, 'field');
    return entity;
  }

  /** The resolved Entity sources (by the name the plan wrote) after checking every Entity and Query source. */
  private static checkSources(plan: ModelingPlanSpec, provider: PlanValidationProvider, out: ReferenceCollector): Map<string, EntityInfo> {
    const entities = new Map<string, EntityInfo>();
    (plan.CandidateSources || []).forEach((s, i) => {
      const path = `CandidateSources[${i}].Ref`;
      if (s.Kind === 'Entity' || s.Kind === 'ExternalEntity') {
        const entity = PredictiveStudioPipelineBuilder.ResolveEntity(s.Ref, provider);
        if (entity) entities.set(s.Ref.trim().toLowerCase(), entity);
        else out.Add(path, s.Ref, 'entity');
      } else if (s.Kind === 'Query' && !PlanMetadataValidator.queryExists(s.Ref, provider)) {
        out.Add(path, s.Ref, 'query');
      }
    });
    return entities;
  }

  /**
   * Every column feature names a field of its source entity. A feature on the target (resolved by ID when target
   * resolves, or by name before target exists) is checked on it; an off-target entity feature is allowed only when it
   * is one N:1 hop away: through the target foreign key its `KeyField` names ({@link NamedKeyField}), or, with none
   * named, through the single target foreign key to that entity ({@link OneHopKeyField}); a feature of a Query or
   * Feature Pipeline source is derived there and has no column to check.
   */
  private static checkFeatures(plan: ModelingPlanSpec, provider: PlanValidationProvider, target: EntityInfo | null, out: ReferenceCollector): void {
    const targetName = plan.TargetDefinition.EntityName.trim().toLowerCase();
    (plan.CandidateFeatures || []).forEach((f, i) => {
      if (!COLUMN_FEATURE_KINDS.includes(f.Kind)) return;
      const source = PlanMetadataValidator.sourceOf(plan, f.SourceRef);
      if (source !== null && source !== 'Entity' && source !== 'ExternalEntity') return;
      const resolved = PredictiveStudioPipelineBuilder.ResolveEntity(f.SourceRef, provider) || null;
      const onTarget = target !== null && resolved !== null
        ? UUIDsEqual(resolved.ID, target.ID)
        : (f.SourceRef || '').trim().toLowerCase() === targetName;
      const named = !onTarget && f.KeyField ? f.KeyField : null;
      const keyOk = named === null || (resolved !== null && target !== null && PlanMetadataValidator.NamedKeyField(target, resolved, named) !== null);
      const reachable = onTarget
        ? target
        : resolved && target && (named !== null ? keyOk : PlanMetadataValidator.OneHopKeyField(target, resolved) !== null) ? resolved : null;
      if (!resolved && !onTarget) out.Add(`CandidateFeatures[${i}].SourceRef`, f.SourceRef, 'entity');
      if (named !== null && resolved && !keyOk) out.Add(`CandidateFeatures[${i}].KeyField`, named, 'field');
      if (!PlanMetadataValidator.HasField(reachable, f.Name)) out.Add(`CandidateFeatures[${i}].Name`, f.Name, 'field');
    });
  }

  /**
   * The target field named `keyField` (its canonical name) when it is a foreign key to `related`, or null. Names the
   * key of a related-entity feature where the target holds several keys to that entity.
   */
  public static NamedKeyField(target: EntityInfo, related: EntityInfo, keyField: string): string | null {
    const wanted = keyField.trim().toLowerCase();
    const field = target.Fields.find((f) => f.Name.toLowerCase() === wanted);
    return field && !!field.RelatedEntityID && !!related.ID && UUIDsEqual(field.RelatedEntityID, related.ID) ? field.Name : null;
  }

  /**
   * The single target field whose `RelatedEntityID` equals `related.ID`, or null when no such field exists or two or
   * more exist (ambiguous: name the key in the feature's `KeyField`).
   */
  public static OneHopKeyField(target: EntityInfo, related: EntityInfo): string | null {
    const matches = target.Fields.filter((f) => !!f.RelatedEntityID && !!related.ID && UUIDsEqual(f.RelatedEntityID, related.ID));
    return matches.length === 1 ? matches[0].Name : null;
  }

  /**
   * Every leakage note names a field of the target or of a resolved Entity source, or a qualified `Entity.Field` whose
   * entity resolves and has the field.
   */
  private static checkLeakageNotes(plan: ModelingPlanSpec, provider: PlanValidationProvider, target: EntityInfo | null, sources: Map<string, EntityInfo>, out: ReferenceCollector): void {
    const entities = [target, ...sources.values()];
    (plan.LeakageNotes || []).forEach((n, i) => {
      if (entities.some((e) => PlanMetadataValidator.HasField(e, n.Field)) || PlanMetadataValidator.QualifiedFieldExists(n.Field, provider)) return;
      out.Add(`LeakageNotes[${i}].Field`, n.Field, 'field');
    });
  }

  /** Whether `name` is `<entity>.<field>` with an entity that resolves (by the builder's rules) and has the field. */
  public static QualifiedFieldExists(name: string, provider: PlanValidationProvider): boolean {
    const dot = (name || '').lastIndexOf('.');
    if (dot <= 0 || dot === name.length - 1) return false;
    const entity = PredictiveStudioPipelineBuilder.ResolveEntity(name.slice(0, dot).trim(), provider);
    return PlanMetadataValidator.HasField(entity, name.slice(dot + 1).trim());
  }

  /** Every experiment's feature set names the plan's candidate features. */
  private static checkExperiments(plan: ModelingPlanSpec, out: ReferenceCollector): void {
    const features = new Set((plan.CandidateFeatures || []).map((f) => f.Name.trim().toLowerCase()));
    (plan.ProposedExperiments || []).forEach((e, i) => {
      (e.FeatureSet || []).forEach((name, j) => {
        if (!features.has(name.trim().toLowerCase())) out.Add(`ProposedExperiments[${i}].FeatureSet[${j}]`, name, 'field');
      });
    });
  }

  /** The unit draft's grain entity and every column it reads. */
  private static checkUnitDraft(unit: UnitDraft, provider: PlanValidationProvider, out: ReferenceCollector): void {
    const rows = unit.UnitRows;
    const grain = PredictiveStudioPipelineBuilder.ResolveEntity(rows.grainEntity, provider) || null;
    if (!grain) out.Add('UnitDraft.UnitRows.grainEntity', rows.grainEntity, 'entity');
    const check = (entity: EntityInfo | null, path: string, name: string | null): void => {
      if (name !== null && !PlanMetadataValidator.HasField(entity, name)) out.Add(path, name, 'field');
    };
    if (rows.kind === 'grain') {
      if (rows.decisionDate.kind !== 'fixed') check(grain, 'UnitDraft.UnitRows.decisionDate.column', rows.decisionDate.column);
    } else {
      const child = PredictiveStudioPipelineBuilder.ResolveEntity(rows.childEntity, provider) || null;
      if (!child) out.Add('UnitDraft.UnitRows.childEntity', rows.childEntity, 'entity');
      check(child, 'UnitDraft.UnitRows.foreignKey', rows.foreignKey);
      check(child, 'UnitDraft.UnitRows.periodDate', rows.periodDate);
    }
    rows.filter.forEach((f, i) => check(grain, `UnitDraft.UnitRows.filter[${i}].field`, f.field));
    PlanMetadataValidator.checkLabelRule(unit, grain, provider, out, check);
    check(grain, 'UnitDraft.GroupKey', unit.GroupKey);
    if (unit.TemporalSpec) check(grain, 'UnitDraft.TemporalSpec.timeColumn', unit.TemporalSpec.timeColumn);
  }

  /** The unit draft's label columns: its own column, or the child entity's event fields. */
  private static checkLabelRule(
    unit: UnitDraft, grain: EntityInfo | null, provider: PlanValidationProvider, out: ReferenceCollector,
    check: (entity: EntityInfo | null, path: string, name: string | null) => void,
  ): void {
    const rule = unit.LabelRule;
    if (rule.kind === 'column' || rule.kind === 'column-is-set' || rule.kind === 'column-equals') return check(grain, 'UnitDraft.LabelRule.column', rule.column);
    if (rule.kind === 'next-period') return check(grain, 'UnitDraft.LabelRule.periodIndexField', rule.periodIndexField);
    const child = PredictiveStudioPipelineBuilder.ResolveEntity(rule.childEntity, provider) || null;
    if (!child) out.Add('UnitDraft.LabelRule.childEntity', rule.childEntity, 'entity');
    check(child, 'UnitDraft.LabelRule.foreignKey', rule.foreignKey);
    check(child, 'UnitDraft.LabelRule.dateField', rule.dateField);
    check(child, 'UnitDraft.LabelRule.valueField', rule.valueField);
    check(grain, 'UnitDraft.LabelRule.ownerKeyField', rule.ownerKeyField);
  }

  /** Whether `entity` has a field named `name` (case-insensitive); false for a missing entity. */
  /** The target paths whose name the person may have asked for (the entity predicted, its outcome column, the grain). */
  public static readonly REQUESTABLE_TARGET_PATHS: readonly string[] = [
    'TargetDefinition.EntityName', 'TargetDefinition.TargetVariable', 'TargetDefinition.Unit.GrainEntity', 'TargetDefinition.Unit.LabelColumn',
  ];

  /**
   * The unresolved target names the person asked for that the database holds nowhere (A7b W1 suite run `F7E1D106`,
   * D6-T14b-17): a reference at a {@link REQUESTABLE_TARGET_PATHS} path that resolves to no entity (an entity reference
   * the request contains as a whole word) or to no field of any entity (a field reference the request presents as a
   * column or field: "using column X", "the X column", "field `X`"). Such a name cannot be repaired without
   * substituting something the person did not ask for, so the session declines on it. Not one: a column that exists on
   * another entity (the drafted entity is wrong, and a repair fixes it), and an outcome the request only describes
   * ("predicting RenewalFlag", W2), which a repair maps onto the column that records it.
   */
  public static RequestedMissing(refs: readonly UnresolvedReference[], personRequest: string | null, provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>): UnresolvedReference[] {
    if (!personRequest) return [];
    return refs.filter((r) => PlanMetadataValidator.REQUESTABLE_TARGET_PATHS.includes(r.path)
      && (r.kind === 'entity'
        ? PlanMetadataValidator.namesWholeWord(personRequest, r.name) && !PredictiveStudioPipelineBuilder.ResolveEntity(r.name, provider)
        : PlanMetadataValidator.namesAsColumn(personRequest, r.name) && !provider.Entities.some((e) => PlanMetadataValidator.HasField(e, r.name))));
  }

  /**
   * The columns the person's request presents as a column or field ("using column X", "the `X` field") that no entity
   * holds (Task 14c, A7b W1 Unresolved Reference 13 and C1 Unresolved Reference 3). Unlike {@link RequestedMissing} this
   * reads the request, not the draft: a Goal Analyst that invents a label in the column's place or puts it on a real
   * table leaves no unresolved reference to it, yet the person still asked for a column the database does not hold.
   * Only a code-like name counts (a lower-to-upper case change, a digit or `_`), so "the date column" never does.
   */
  public static RequestedColumnsMissing(personRequest: string | null, provider: Pick<IMetadataProvider, 'Entities'>): UnresolvedReference[] {
    if (!personRequest) return [];
    const q = `[\`'"]?`;
    const id = '([A-Za-z_][A-Za-z0-9_]*)';
    const names = [
      ...[...personRequest.matchAll(new RegExp(`\\b(?:column|field)s?\\s+${q}${id}`, 'gi'))].map((m) => m[1]),
      ...[...personRequest.matchAll(new RegExp(`${id}${q}\\s+(?:column|field)s?\\b`, 'gi'))].map((m) => m[1]),
    ].filter((n) => /[a-z][A-Z]|[0-9_]/.test(n));
    const missing = [...new Set(names)].filter((n) => !provider.Entities.some((e) => PlanMetadataValidator.HasField(e, n)));
    return missing.map((name) => ({ path: 'TargetDefinition.TargetVariable', name, kind: 'field' as const }));
  }

  /**
   * The drafted target entity when it is a near match of a table the person named rather than the table itself (Task
   * 14c, A7b N1c Pure Noise 1/3/7: "N1c" drafted on "PS Truth: Scn_D1c"), else null. A request word is a near match
   * when it equals one of the drafted entity's {@link EntityNameForms} with exactly one letter changed, and the request
   * names none of that entity's forms itself. A word that names some table exactly always counts; one that names none
   * counts only when it reads as a table name ({@link isIdentifierLike}), so a quarter or a count never declines. `Exact` lists every entity one of whose forms
   * the word is exactly (case-insensitive, schema-aware); empty when the word names no table.
   */
  public static TargetNearMiss(target: { readonly EntityName?: string } | undefined, personRequest: string | null, provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>): TargetNearMiss | null {
    const drafted = target?.EntityName?.trim() ? PredictiveStudioPipelineBuilder.ResolveEntity(target.EntityName, provider) : undefined;
    if (!drafted || !personRequest) return null;
    const words = PlanMetadataValidator.RequestWords(personRequest);
    const forms = PlanMetadataValidator.EntityNameForms(drafted);
    if (words.some((w) => forms.has(w.toLowerCase()))) return null;
    for (const word of words) {
      if (![...forms].some((f) => PlanMetadataValidator.oneLetterApart(f, word.toLowerCase()))) continue;
      const exact = provider.Entities.filter((e) => PlanMetadataValidator.EntityNameForms(e).has(word.toLowerCase())).map((e) => e.Name);
      if (exact.length > 0 || PlanMetadataValidator.isIdentifierLike(word)) return { Requested: word, Drafted: drafted.Name, Exact: exact };
    }
    return null;
  }

  /**
   * The drafted target entity when the request names a table by a table-like word (letters with a digit or `_`:
   * "N1c", "C4", "Scn_N1c") and names none of the drafted entity's {@link EntityNameForms} (Task 14c, A7b N1c Pure
   * Noise 4: "N1c" drafted on "PS Truth: Scn_D1r", two letters away), else null. `Exact` lists every entity those words
   * name; `Requested` the words. A plain word ("person", "year") never counts, so a request that names its table only
   * in prose is never caught.
   */
  public static TargetUnnamed(target: { readonly EntityName?: string } | undefined, personRequest: string | null, provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>): TargetNearMiss | null {
    const drafted = target?.EntityName?.trim() ? PredictiveStudioPipelineBuilder.ResolveEntity(target.EntityName, provider) : undefined;
    if (!drafted || !personRequest) return null;
    const words = PlanMetadataValidator.RequestWords(personRequest).map((w) => w.toLowerCase());
    const forms = PlanMetadataValidator.EntityNameForms(drafted);
    if (words.some((w) => forms.has(w))) return null;
    const tableWords = [...new Set(words.filter((w) => /[a-z]/.test(w) && /[0-9_]/.test(w)))];
    const named = tableWords
      .map((w) => ({ Word: w, Entities: provider.Entities.filter((e) => PlanMetadataValidator.EntityNameForms(e).has(w)).map((e) => e.Name) }))
      .filter((n) => n.Entities.length > 0);
    if (named.length === 0) return null;
    const requested = PlanMetadataValidator.RequestWords(personRequest).filter((w) => named.some((n) => n.Word === w.toLowerCase()));
    return { Requested: [...new Set(requested)].join(', '), Drafted: drafted.Name, Exact: [...new Set(named.flatMap((n) => n.Entities))] };
  }

  /**
   * The drafted label when the person listed it among the inputs to use rather than naming it as the outcome (Task 14c,
   * A7b C4 Leakage Trap 2/4: "with TicketCode, ProxyOfTarget, SeverityZ, and PrevEscalated", label drafted on
   * PrevEscalated), else null. A list is two or more of the grain entity's columns joined only by commas, "and", "or" or
   * "&" ({@link ColumnLists}); a label named on its own ("Predict PrevEscalated from SeverityZ, Tier") is the outcome.
   */
  public static LabelNamedAsInput(
    target: { readonly EntityName?: string; readonly TargetVariable?: string; readonly Unit?: { readonly GrainEntity?: string; readonly LabelColumn?: string } } | undefined,
    personRequest: string | null,
    provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>,
  ): LabelNamedAsInput | null {
    const entityName = target?.Unit?.GrainEntity?.trim() || target?.EntityName?.trim();
    const labelName = (target?.Unit?.LabelColumn?.trim() || target?.TargetVariable?.trim() || '').toLowerCase();
    const entity = entityName ? PredictiveStudioPipelineBuilder.ResolveEntity(entityName, provider) : undefined;
    const label = entity?.Fields.find((f) => f.Name.toLowerCase() === labelName);
    if (!entity || !label || !personRequest) return null;
    const list = PlanMetadataValidator.ColumnLists(personRequest, entity).find((l) => l.includes(label.Name));
    if (!list) return null;
    const others = entity.Fields.filter((f) => !f.IsPrimaryKey && !list.includes(f.Name)).map((f) => f.Name);
    return { Label: label.Name, Listed: list, Others: others };
  }

  /**
   * The lists of `entity`'s columns in `text`: runs of two or more column names (case-insensitive, given as the field
   * names) joined only by {@link LIST_JOINER}, in the order written.
   */
  public static ColumnLists(text: string, entity: EntityInfo): string[][] {
    const byName = new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f.Name] as const));
    const lists: string[][] = [];
    let run: string[] = [];
    let lastEnd = -1;
    for (const m of text.matchAll(/[A-Za-z0-9_]+/g)) {
      const name = byName.get(m[0].toLowerCase());
      if (!name) continue;
      const start = m.index ?? 0;
      if (run.length > 0 && !LIST_JOINER.test(text.slice(lastEnd, start))) {
        if (run.length > 1) lists.push(run);
        run = [];
      }
      run.push(name);
      lastEnd = start + m[0].length;
    }
    if (run.length > 1) lists.push(run);
    return lists;
  }

  /**
   * The lower-cased names an entity answers to exactly: its Name, its Name after the application prefix ("PS Truth: "),
   * its base table and view with and without the schema, and — for a table name in `_`-separated parts — each part of
   * two characters or more, split at `_` and where a digit meets a capital ("Scn_N1c" → "n1c", "C1Person" → "c1"). A part shared by several entities ("membershipyear") is a name of each.
   */
  public static EntityNameForms(e: EntityInfo): Set<string> {
    const forms = new Set<string>();
    const add = (v: string | null | undefined): void => {
      const t = (v || '').trim().toLowerCase();
      if (t) forms.add(t);
    };
    const stripped = e.Name.replace(/^[^:]+:\s*/, '');
    [e.Name, stripped, e.BaseTable, e.BaseView].forEach(add);
    if (e.SchemaName) [e.BaseTable, e.BaseView].filter((v) => !!v).forEach((v) => add(`${e.SchemaName}.${v}`));
    for (const name of [stripped, e.BaseTable]) {
      const parts = (name || '').split(/_|(?<=[0-9])(?=[A-Z])/);
      if (parts.length > 1) parts.filter((p) => p.trim().length >= 2).forEach(add);
    }
    return forms;
  }

  /** The words of a request that could name a table: runs of letters, digits, `_` and an inner `.` (`schema.table`). */
  public static RequestWords(text: string): string[] {
    const words: string[] = text.match(/[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*/g) ?? [];
    return words.filter((w) => w.length >= 2);
  }

  /**
   * True for a word that reads as a table name rather than prose when it names no table: three characters or more,
   * with a letter and a digit, `_` or `.` in it ("N1x", "pstruth.scn_n1x"). A plain word ("parson", "rules") is prose,
   * never a misspelled table; a quarter or a count ("Q4", "12") is not a table either.
   */
  private static isIdentifierLike(word: string): boolean {
    if (word.length < 3 || !/[A-Za-z]/.test(word)) return false;
    return /[0-9_.]/.test(word);
  }

  /** True when `a` and `b` (lower case) have the same length and differ in exactly one letter. */
  private static oneLetterApart(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length && diff < 2; i++) if (a[i] !== b[i]) diff++;
    return diff === 1;
  }

  /** `name` (trimmed) escaped for a regular expression, or null when it is empty. */
  private static escaped(name: string): string | null {
    const wanted = (name || '').trim();
    return wanted ? wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null;
  }

  /** True when `text` contains `name` (case-insensitive) bounded by non-word characters. */
  private static namesWholeWord(text: string, name: string): boolean {
    const n = PlanMetadataValidator.escaped(name);
    return n !== null && new RegExp(`(^|[^A-Za-z0-9_])${n}($|[^A-Za-z0-9_])`, 'i').test(text);
  }

  /** True when `text` presents `name` as a column or field: "column X", "field `X`", "the X column". */
  private static namesAsColumn(text: string, name: string): boolean {
    const n = PlanMetadataValidator.escaped(name);
    if (n === null) return false;
    const quoted = `[\`'"]?${n}[\`'"]?`;
    return new RegExp(`\\b(column|field)s?\\s+${quoted}($|[^A-Za-z0-9_])`, 'i').test(text)
      || new RegExp(`(^|[^A-Za-z0-9_])${quoted}\\s+(column|field)\\b`, 'i').test(text);
  }

  public static HasField(entity: EntityInfo | null | undefined, name: string): boolean {
    const wanted = (name || '').trim().toLowerCase();
    return !!entity && wanted.length > 0 && entity.Fields.some((f) => f.Name.toLowerCase() === wanted);
  }

  /** The kind of the plan's source named `ref`, or null when the plan lists no such source. */
  private static sourceOf(plan: ModelingPlanSpec, ref: string): ModelingPlanSpec['CandidateSources'][number]['Kind'] | null {
    const wanted = (ref || '').trim().toLowerCase();
    return (plan.CandidateSources || []).find((s) => s.Ref.trim().toLowerCase() === wanted)?.Kind || null;
  }

  /** Whether the provider's query catalog has a query named `name` (case-insensitive). */
  private static queryExists(name: string, provider: PlanValidationProvider): boolean {
    const wanted = (name || '').trim().toLowerCase();
    return provider.Queries.some((q) => (q.Name || '').trim().toLowerCase() === wanted);
  }
}
