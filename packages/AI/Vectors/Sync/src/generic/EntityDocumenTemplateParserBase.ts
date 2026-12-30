import { CreateDocumentTemplatePlan, ParseDocumentExpression, type DocumentExpression } from './DocumentTemplatePlan.js';
import { createHash } from 'node:crypto';
import { CompositeKey, IMetadataProvider, Metadata, UserInfo } from '@memberjunction/core';
import { UUIDsEqual, UserScopedCacheKey } from '@memberjunction/global';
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

  public static ClearCache(): void {
    EntityDocumentTemplateParserBase._userScopedCache.clear();
    EntityDocumentTemplateParserBase.__cache = {};
  }

  /** The number of resolved placeholders currently cached. */
  public static get CachedPlaceholderCount(): number {
    return EntityDocumentTemplateParserBase._userScopedCache.size;
  }

  /**
   * Builds the key a resolved placeholder is cached under. Placeholders such as `Relationship()` load
   * rows under the caller's permissions, so the key includes the user. It also includes a hash of the
   * record values the placeholder was resolved from: a caller that strips restricted fields from a
   * record must not be served a value resolved earlier from the full record, and a record whose values
   * changed must not be served the old value. Returns null when there is no user ID, in which case the
   * placeholder is resolved without caching.
   *
   * @param RecordValuesHash a hash of the record values, from {@link HashRecordValues}
   */
  public static CreateUserScopedCacheKey(
    EntityID: string,
    EntityRecordPrimaryKey: string,
    Content: string,
    UserID: string | null | undefined,
    RecordValuesHash: string = ''
  ): string | null {
    return UserScopedCacheKey(UserID, `${EntityID}___${EntityRecordPrimaryKey}___${RecordValuesHash}___${Content}`);
  }

  /**
   * @deprecated Use {@link CreateUserScopedCacheKey} so cache entries are isolated per user.
   * Retained on the 5.x LTS line with its original 3-argument signature for backwards API
   * compatibility; internal Parse() always uses {@link CreateUserScopedCacheKey} and never
   * reads or writes legacy unscoped keys.
   */
  public static CreateCacheKey(EntityID: string, EntityRecordPrimaryKey: string, Content: string): string {
    return `${EntityID}___${EntityRecordPrimaryKey}___${Content}`;
  }

  /**
   * A hash of a record's values (nested objects such as `__Parent` included), independent of key order,
   * so two records with the same values hash alike however they were built.
   */
  public static HashRecordValues(EntityRecord: object): string {
    return createHash('sha256').update(stableSerialize(EntityRecord, new WeakSet<object>())).digest('hex');
  }

  /**
   * @deprecated Retained on the 5.x LTS line for subclass compatibility.
   * Internal Parse() stores user-scoped entries in an isolated LRU cache and never reads or writes __cache.
   */
  protected static __cache: { [key: string]: string } = {};

  /**
   * @deprecated Retained on the 5.x LTS line for subclass compatibility.
   */
  protected static get _cache(): { [key: string]: string } {
    return EntityDocumentTemplateParserBase.__cache;
  }

  /** Resolved placeholders by user-scoped cache key, in least-recently-used-first order. */
  private static _userScopedCache: Map<string, string> = new Map<string, string>();

  /** Returns a cached placeholder value and marks it most recently used, or undefined on a miss. */
  protected static getCachedPlaceholder(cacheKey: string): string | undefined {
    const cache = EntityDocumentTemplateParserBase._userScopedCache;
    const value = cache.get(cacheKey);
    if (value !== undefined) {
      cache.delete(cacheKey);
      cache.set(cacheKey, value);
    }
    return value;
  }

  /** Caches a placeholder value, evicting the least recently used entries beyond {@link MaxCachedPlaceholders}. */
  protected static setCachedPlaceholder(cacheKey: string, value: string): void {
    const cache = EntityDocumentTemplateParserBase._userScopedCache;
    cache.delete(cacheKey);
    cache.set(cacheKey, value);
    while (cache.size > EntityDocumentTemplateParserBase.MaxCachedPlaceholders) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      cache.delete(oldest);
    }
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
    const key = new CompositeKey();
    key.LoadFromEntityInfoAndRecord(entityInfo, EntityRecord);
    const recordHash = EntityDocumentTemplateParserBase.HashRecordValues(EntityRecord);
    const pending = new Map<string, Promise<string>>();
    const resolveSlot = async (index: number): Promise<string> => {
      const slot = plan.Slots[index];
      if (!Number.isSafeInteger(index) || !slot) throw new Error('Invalid document slot');
      const cacheKey = EntityDocumentTemplateParserBase.CreateUserScopedCacheKey(EntityID, key.ToString(), slot.Source, ContextUser.ID, recordHash);
      const cached = cacheKey === null ? undefined : EntityDocumentTemplateParserBase.getCachedPlaceholder(cacheKey);
      if (cached !== undefined) return cached;
      let work = pending.get(slot.Source);
      if (!work) {
        work = this.evalSingleArgument(slot.Source, EntityID, EntityRecord, ContextUser, slot.Expression);
        pending.set(slot.Source, work);
      }
      const value = await work;
      if (cacheKey !== null) EntityDocumentTemplateParserBase.setCachedPlaceholder(cacheKey, value);
      return value;
    };
    if (!plan.RequiresEngine) {
      const values = await Promise.all(plan.Slots.map(slot => resolveSlot(slot.Index)));
      return plan.Literals.map((text, index) => text + (values[index] ?? '')).join('');
    }
    const engine = TemplateEngineServer.Instance;
    await engine.Config(false, ContextUser, md);
    const result = await engine.RenderTemplateSimple(plan.RenderSource, EntityRecord as Record<string, unknown>, {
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
    if (!Object.prototype.hasOwnProperty.call(record, expression.Path[0])) return '';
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
