import { CreateDocumentTemplatePlan, ParseDocumentExpression, type DocumentExpression } from './DocumentTemplatePlan.js';
import { createHash } from 'node:crypto';
import { CompositeKey, IMetadataProvider, Metadata, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

function userScopedCacheKey(userID: string | null | undefined, key: string): string | null {
  const normalized = NormalizeUUID(userID);
  return normalized ? `${key}:${normalized}` : null;
}
import { TemplateEngineServer } from '@memberjunction/templates';

/**
 * Abstract base class for entity document template parsing.
 * Use EntityDocumentTemplateParser or a subclass thereof.
 */
export abstract class EntityDocumentTemplateParserBase {
  /**
   * The most resolved placeholders kept at once. Every record version adds entries (the key includes a
   * hash of the record values), so the least recently used entry is evicted once the cache is full.
   */
  public static readonly MaxCachedPlaceholders = 10_000;

  /** @deprecated Per-parse deduplication is scoped to each Parse() call; retained for 5.x API compatibility. */
  protected static __cache: { [key: string]: string } = {};

  /** @deprecated Per-parse deduplication is scoped to each Parse() call; retained for 5.x API compatibility. */
  protected static get _cache(): { [key: string]: string } {
    return EntityDocumentTemplateParserBase.__cache;
  }

  /** Clears the legacy compatibility cache map. */
  public static ClearCache(): void {
    EntityDocumentTemplateParserBase.__cache = {};
  }

  /** The number of resolved placeholders currently cached in the legacy compatibility map. */
  public static get CachedPlaceholderCount(): number {
    return Object.keys(EntityDocumentTemplateParserBase.__cache).length;
  }

  /**
   * Builds a stable cache key for a placeholder on an entity record.
   * Preserves the 5.x 3-argument signature while accepting optional user/record-hash qualifiers.
   */
  public static CreateCacheKey(
    EntityID: string,
    EntityRecordPrimaryKey: string,
    Content: string,
    UserID?: string | null,
    RecordValuesHash?: string
  ): string {
    const base = `${EntityID}___${EntityRecordPrimaryKey}___${Content}`;
    if (UserID === undefined && RecordValuesHash === undefined) {
      return base;
    }
    const scopedUser = UserID ? userScopedCacheKey(UserID, `${EntityID}___${EntityRecordPrimaryKey}___${RecordValuesHash ?? ''}___${Content}`) : null;
    return scopedUser ?? `${EntityID}___${EntityRecordPrimaryKey}___${RecordValuesHash ?? ''}___${Content}`;
  }

  /**
   * A hash of a record's values (nested objects such as `__Parent` included), independent of key order.
   */
  public static HashRecordValues(EntityRecord: object): string {
    return createHash('sha256').update(stableSerialize(EntityRecord, new WeakSet<object>())).digest('hex');
  }

  /** Optional provider override; falls back to Metadata.Provider when not set. */
  protected _provider?: IMetadataProvider;

  /** Allows setting or reading an explicit provider override for testing or isolated execution */
  public get ProviderOverride(): IMetadataProvider | undefined {
    return this._provider;
  }
  public set ProviderOverride(value: IMetadataProvider | undefined) {
    this._provider = value;
  }

  /** Returns the active provider — explicit override if set, otherwise the global default. */
  protected get ProviderToUse(): IMetadataProvider {
    return this._provider ?? Metadata.Provider;
  }

  /**
   * Parses an entity document template and replaces values within ${} placeholders with actual values from the entity record.
   * Only expressions from the original source are evaluated.
   *
   * @param Template - the document template to parse
   * @param EntityID - the ID of the entity
   * @param EntityRecord - the values for the entity record (may contain __Parent context)
   * @param ContextUser - the current user
   * @returns the evaluated value of the template incorporating fields, nested contexts, and function call(s)
   */
  public async Parse(
    Template: string,
    EntityID: string,
    EntityRecord: object,
    ContextUser: UserInfo
  ): Promise<string> {
    if (!ContextUser) {
      throw new Error('ContextUser is required to parse the template');
    }

    const md = this.ProviderToUse;
    const entityInfo = md.Entities.find((e) => UUIDsEqual(e.ID, EntityID));
    if (!entityInfo) {
      throw new Error(`Entity with ID ${EntityID} not found.`);
    }

    const plan = CreateDocumentTemplatePlan(Template);
    const pending = new Map<string, Promise<string>>();
    const resolveSlot = async (index: number): Promise<string> => {
      const slot = plan.Slots[index];
      if (!Number.isSafeInteger(index) || !slot) throw new Error('Invalid document slot');
      let work = pending.get(slot.Source);
      if (!work) {
        work = this.evalSingleArgument(slot.Source, EntityID, EntityRecord as Record<string, unknown>, ContextUser, slot.Expression);
        pending.set(slot.Source, work);
      }
      return await work;
    };
    if (!plan.RequiresEngine) {
      const values = await Promise.all(plan.Slots.map(slot => resolveSlot(slot.Index)));
      return plan.Literals.map((text, index) => text + (values[index] ?? '')).join('');
    }
    const engine = TemplateEngineServer.Instance;
    await engine.Config(false, ContextUser, md);
    const result = await engine.RenderTemplateSimple(plan.RenderSource, EntityRecord, {
      ContextUser, Provider: md, ResolveDocumentSlot: plan.Slots.length ? resolveSlot : undefined,
    });
    if (!result.Success) throw new Error(result.Message || 'Document template render failed');
    return result.Output;
  }

  protected async Relationship(
    _entityID: string, _record: Parameters<EntityDocumentTemplateParserBase['Parse']>[2],
    _user: UserInfo, _relationshipName: string, _maxRows: number, _documentName: string
  ): Promise<string> {
    throw new Error('Relationship is unavailable for this parser');
  }

  /**
   * Evaluates a single placeholder argument: either a function call like Relationship(...) or a field/path reference like Name or __Parent.Title.
   */
  protected async evalSingleArgument(
    argument: string,
    entityID: string,
    entityRecord: object,
    ContextUser: UserInfo,
    expression: DocumentExpression = ParseDocumentExpression(argument)
  ): Promise<string> {
    if (expression.Kind === 'Function') {
      const [name, rows, document = ''] = expression.Arguments;
      return this.Relationship(entityID, entityRecord, ContextUser, name, rows ? Number(rows) : undefined, document);
    }
    const record = entityRecord as Record<string, unknown>;
    let current = record[expression.Path[0]];
    if (!Object.prototype.hasOwnProperty.call(entityRecord, expression.Path[0])) return '';
    for (const key of expression.Path.slice(1)) {
      if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, key)) return '';
      current = Reflect.get(current, key);
    }
    return current == null ? '' : String(current);
  }
}

/**
 * Serializes a value with object keys sorted, for {@link EntityDocumentTemplateParserBase.HashRecordValues}.
 * Strings are JSON-quoted, so no string value can spell out the separators of another record shape.
 * A value already being serialized higher up (a cycle) is written as a marker instead of recursing.
 */
function stableSerialize(value: unknown, seen: WeakSet<object>): string {
  if (typeof value === 'string') {
    return `string:${JSON.stringify(value)}`;
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'undefined' ? 'u' : `${typeof value}:${String(value)}`;
  }
  if (value instanceof Date) {
    return `date:${Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString()}`;
  }
  if (seen.has(value)) {
    return 'cycle';
  }
  seen.add(value);
  const body = Array.isArray(value)
    ? `[${value.map((item) => stableSerialize(item, seen)).join(',')}]`
    : `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}=${stableSerialize((value as Record<string, unknown>)[key], seen)}`)
        .join(',')}}`;
  seen.delete(value);
  return body;
}
