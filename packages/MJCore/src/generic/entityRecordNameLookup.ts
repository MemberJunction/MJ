import { IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { CompositeKey } from './compositeKey';
import { IsPostRunViewProtectedEntity } from './dataHooks';
import type { DatabaseProviderBase } from './databaseProviderBase';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo, EntityPermissionType } from './entityInfo';
import { EntityRecordNameInput, EntityRecordNameResult } from './interfaces';
import { LogError } from './logging';
import { ReadableRecordKeyTexts, RecordKeyText } from './recordReadability';
import { DefaultRecordNameJoinAllocator, RecordNameJoin, RecordNameTemplate, RecordNameTemplateSQLBuilder } from './recordNameTemplate';
import { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';

/** One requested record key, normalized the way the database compares it. */
interface RecordNameKey {
    /** The key's values in the entity's primary-key order, as the caller gave them (bound as parameters). */
    readonly Values: readonly unknown[];
    /** The normalized key, used to deduplicate inputs and to match rows back to them. */
    readonly Text: string;
}

/** The inputs of one entity, with their distinct keys. */
interface RecordNameGroup {
    readonly Entity: EntityInfo;
    readonly Keys: Map<string, RecordNameKey>;
    /** Input index → normalized key text. */
    readonly Inputs: Array<{ Index: number; KeyText: string }>;
}

/** A query and its bound values. */
interface RecordNameQuery {
    readonly SQL: string;
    readonly Parameters: unknown[];
}

/**
 * Status of a record-name result that found no name: a missing record, one the caller may not
 * see, an invalid key, or an unknown entity. All look the same, so a lookup cannot be used to
 * probe for records the caller cannot read. Never {@link EntityRecordNameResult.ErrorStatus},
 * which is reserved for lookups that failed.
 */
export const ENTITY_RECORD_NAME_NOT_FOUND_STATUS = 'NotFound' as const;

/**
 * The set-based record-name lookup behind `DatabaseProviderBase.InternalGetEntityRecordNames`
 * (plan D-12, D-13, D-14).
 *
 * Inputs are validated, normalized and deduplicated, grouped by entity, and each group is
 * answered with one query per chunk of at most `maxParameters` bound values. Results come back
 * in input order; duplicate inputs share one answer. A group whose query throws answers every
 * one of its inputs with `Status === 'Error'`, and only those.
 *
 * Entities with a record-name template never read the view's template column: the template is
 * compiled at query time against each target's base view, wrapped in a derived table that applies
 * that target's read row filter, and parts the caller may not see are NULL without a join
 * ({@link RecordNameTemplate.IsPartWithheldForLookup}). Entities without one read their name fields.
 */
export class EntityRecordNameLookup {
    /** Column alias of the compiled template expression in a template lookup. */
    public static readonly NameColumnAlias = 'MJRecordNameLookupValue';

    private readonly isSystemUser: boolean;

    constructor(
        private readonly provider: DatabaseProviderBase,
        private readonly user: UserInfo | undefined,
        private readonly maxParameters: number,
        private readonly caseInsensitiveKeys: boolean,
    ) {
        this.isSystemUser = !!user && WellKnownUserSource.Instance.IsSystemUser(user);
    }

    /** Answers every input, in input order. Never throws. */
    public async Run(items: readonly EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> {
        const results: EntityRecordNameResult[] = items.map((item) => EntityRecordNameLookup.Missing(item));
        const groups = this.groupInputs(items);
        await Promise.all([...groups.values()].map(async (group) => {
            const names = await this.answerGroupSafely(group);
            for (const input of group.Inputs) {
                results[input.Index] = names === null
                    ? EntityRecordNameLookup.failed(items[input.Index])
                    : EntityRecordNameLookup.answer(items[input.Index], names.get(input.KeyText));
            }
        }));
        return results;
    }

    /** The result for an input that has no name: missing, withheld, invalid key or unknown entity. */
    public static Missing(item: EntityRecordNameInput): EntityRecordNameResult {
        return { EntityName: item.EntityName, CompositeKey: item.CompositeKey, Success: false, Status: ENTITY_RECORD_NAME_NOT_FOUND_STATUS };
    }

    private static failed(item: EntityRecordNameInput): EntityRecordNameResult {
        return { EntityName: item.EntityName, CompositeKey: item.CompositeKey, Success: false, Status: EntityRecordNameResult.ErrorStatus };
    }

    private static answer(item: EntityRecordNameInput, name: string | undefined): EntityRecordNameResult {
        if (name === undefined) {
            return EntityRecordNameLookup.Missing(item);
        }
        return { EntityName: item.EntityName, CompositeKey: item.CompositeKey, RecordName: name, Success: true, Status: 'Success' };
    }

    /** Groups valid inputs by entity (case-insensitive name) and deduplicates their keys. */
    private groupInputs(items: readonly EntityRecordNameInput[]): Map<EntityInfo, RecordNameGroup> {
        const groups = new Map<EntityInfo, RecordNameGroup>();
        items.forEach((item, index) => {
            const entity = item?.EntityName ? this.provider.EntityByName(item.EntityName) : undefined;
            if (!entity) {
                return;
            }
            const key = this.normalizeKey(entity, item.CompositeKey);
            if (!key) {
                return;
            }
            let group = groups.get(entity);
            if (!group) {
                group = { Entity: entity, Keys: new Map(), Inputs: [] };
                groups.set(entity, group);
            }
            if (!group.Keys.has(key.Text)) {
                group.Keys.set(key.Text, key);
            }
            group.Inputs.push({ Index: index, KeyText: key.Text });
        });
        return groups;
    }

    /**
     * The key's values in primary-key order with its normalized text, or null when the key does
     * not name every primary key exactly once with a usable value (null, blank, or not of the
     * column's type: binding such a value would fail the whole group's query).
     */
    private normalizeKey(entity: EntityInfo, compositeKey: CompositeKey | null | undefined): RecordNameKey | null {
        const pairs = compositeKey?.KeyValuePairs ?? [];
        const pks = entity.PrimaryKeys;
        if (pks.length === 0 || pairs.length !== pks.length) {
            return null;
        }
        const values: unknown[] = [];
        const texts: string[] = [];
        for (const pk of pks) {
            const matches = pairs.filter((p) => String(p.FieldName ?? '').trim().toLowerCase() === pk.Name.trim().toLowerCase());
            const text = matches.length === 1 ? this.KeyValueText(pk, matches[0].Value) : null;
            if (text === null) {
                return null;
            }
            values.push(matches[0].Value);
            texts.push(text);
        }
        return { Values: values, Text: texts.join('\u0000') };
    }

    /**
     * One key value normalized the way the database compares it, or null when it is unusable:
     * `NormalizeUUID` for a uniqueidentifier, the canonical number text for a numeric column,
     * and for text the value case-folded with trailing spaces dropped when the database compares
     * text case-insensitively with padding (SQL Server's default collation), else as given.
     */
    public KeyValueText(field: EntityFieldInfo, value: unknown): string | null {
        if (value === null || value === undefined) {
            return null;
        }
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value.toISOString();
        }
        const text = String(value);
        if (text.trim() === '') {
            return null;
        }
        if (field.IsUniqueIdentifier) {
            return IsValidUUID(text.trim()) ? NormalizeUUID(text.trim()) : null;
        }
        if (field.TSType === EntityFieldTSType.Number) {
            return EntityRecordNameLookup.numberText(text.trim());
        }
        return this.caseInsensitiveKeys ? text.trimEnd().toLowerCase() : text;
    }

    /** Canonical text of a numeric key: exact for integers of any size, `String(Number)` otherwise. Null when not a number. */
    private static numberText(text: string): string | null {
        if (/^[+-]?\d+$/.test(text)) {
            return BigInt(text).toString();
        }
        const n = Number(text);
        return Number.isFinite(n) ? String(n) : null;
    }

    /** {@link answerGroup}, turning a thrown failure into null (logged) so only this group is marked failed. */
    private async answerGroupSafely(group: RecordNameGroup): Promise<Map<string, string> | null> {
        try {
            return await this.answerGroup(group);
        } catch (e) {
            LogError(`Record name lookup on ${group.Entity.Name} failed: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** Names found for a group's keys, by normalized key text. Throws when a query or the visibility probe fails. */
    private async answerGroup(group: RecordNameGroup): Promise<Map<string, string>> {
        const entity = group.Entity;
        const found = new Map<string, string>();
        if (!this.mayQuery(entity)) {
            return found;
        }
        const keys = await this.visibleKeys(entity, [...group.Keys.values()]);
        const perChunk = Math.max(1, Math.floor(this.maxParameters / entity.PrimaryKeys.length));
        for (let i = 0; i < keys.length; i += perChunk) {
            const chunk = keys.slice(i, i + perChunk);
            const query = entity.HasRecordNameTemplate ? this.BuildTemplateQuery(entity, chunk) : this.BuildNameFieldQuery(entity, chunk);
            const rows = await this.provider.ExecuteSQL<Record<string, unknown>>(query.SQL, query.Parameters, undefined, this.user);
            this.collectNames(entity, rows ?? [], found);
        }
        return found;
    }

    /**
     * Whether any query should run for the entity. A template that fails to parse or resolve is
     * answered like a missing name (D-22). Without a template, the entity needs name fields the
     * caller may read.
     */
    private mayQuery(entity: EntityInfo): boolean {
        if (entity.HasRecordNameTemplate) {
            return entity.RecordNameTemplateError === null;
        }
        if (this.provider.RecordNameFieldsOf(entity).length === 0) {
            LogError(`Entity ${entity.Name} does not have a NameField; no record names to look up`);
            return false;
        }
        return this.provider.CanUserReadRecordName(entity, this.user);
    }

    /**
     * The keys the caller may see on an entity whose reads are guarded by `PostRunView` hooks:
     * one probe through an ordinary read as the caller, for every key of the group. None without
     * a caller; all for the system user. Throws when the probe fails.
     */
    private async visibleKeys(entity: EntityInfo, keys: RecordNameKey[]): Promise<RecordNameKey[]> {
        if (!EntityRecordNameLookup.isPostRunViewProtected(entity) || this.isSystemUser) {
            return keys;
        }
        if (!this.user) {
            return [];
        }
        const compositeKeys = keys.map((k) => this.compositeKeyOf(entity, k));
        const readable = await ReadableRecordKeyTexts(this.provider, this.user, entity, compositeKeys);
        if (readable === null) {
            throw new Error(`the visibility check of ${entity.Name} records failed`);
        }
        return keys.filter((_k, i) => readable.has(RecordKeyText(entity, compositeKeys[i])));
    }

    /** Whether the entity, or an IS-A ancestor, enforces reads through `PostRunView` hooks. */
    private static isPostRunViewProtected(entity: EntityInfo): boolean {
        return [entity, ...(entity.ParentChain ?? [])].some((e) => IsPostRunViewProtectedEntity(e.Name));
    }

    private compositeKeyOf(entity: EntityInfo, key: RecordNameKey): CompositeKey {
        return new CompositeKey(entity.PrimaryKeys.map((pk, i) => ({ FieldName: pk.Name, Value: key.Values[i] })));
    }

    /** Reads each row's key and name into `found`. */
    private collectNames(entity: EntityInfo, rows: Record<string, unknown>[], found: Map<string, string>): void {
        const nameFields = entity.HasRecordNameTemplate ? [] : this.provider.RecordNameFieldsOf(entity);
        for (const row of rows) {
            const texts = entity.PrimaryKeys.map((pk) => this.KeyValueText(pk, row[pk.Name]));
            const name = entity.HasRecordNameTemplate
                ? EntityRecordNameLookup.textOf(row[EntityRecordNameLookup.NameColumnAlias])
                : nameFields.map((f) => EntityRecordNameLookup.textOf(row[f.Name])).filter((v) => v !== '').join(' ');
            if (name !== '') {
                found.set(texts.join('\u0000'), name);
            }
        }
    }

    private static textOf(value: unknown): string {
        if (value === null || value === undefined) {
            return '';
        }
        const text = String(value);
        return text.trim() === '' ? '' : text;
    }

    /**
     * `SELECT <keys>, <name fields> FROM <view> WHERE <keys> AND (<row filter>)` for an entity
     * without a template.
     */
    public BuildNameFieldQuery(entity: EntityInfo, keys: readonly RecordNameKey[]): RecordNameQuery {
        const columns: string[] = [];
        for (const f of [...entity.PrimaryKeys, ...this.provider.RecordNameFieldsOf(entity)]) {
            const quoted = this.provider.QuoteIdentifier(f.Name);
            if (!columns.includes(quoted)) {
                columns.push(quoted);
            }
        }
        const condition = this.keyCondition(entity, keys, '');
        const rowFilter = this.readFilterFor(entity);
        const where = rowFilter ? `(${condition.SQL}) AND (${rowFilter})` : condition.SQL;
        return {
            SQL: `SELECT ${columns.join(', ')} FROM ${this.provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseView)} WHERE ${where}`,
            Parameters: condition.Parameters,
        };
    }

    /**
     * The template lookup (D-12): the root view and every hop target are each read through a
     * derived table that applies their own read row filter, so an unqualified filter column binds
     * only to its own relation, and parts the caller may not see compile to NULL with no join.
     */
    public BuildTemplateQuery(entity: EntityInfo, keys: readonly RecordNameKey[]): RecordNameQuery {
        const resolved = RecordNameTemplate.Resolve(entity, this.provider);
        const compiled = RecordNameTemplateSQLBuilder.BuildSQL(this.provider.Dialect, resolved, 'r', new DefaultRecordNameJoinAllocator('h'), {
            IsPartWithheld: (part, owner) => RecordNameTemplate.IsPartWithheldForLookup(part, owner, this.user, this.isSystemUser, this.provider),
            GetTargetReadFilter: (target) => this.readFilterFor(target),
        });
        const keyColumns = entity.PrimaryKeys.map((pk) => `r.${this.provider.QuoteIdentifier(pk.Name)}`);
        const condition = this.keyCondition(entity, keys, 'r');
        const joins = compiled.Joins.map((j) => this.joinSQL(j)).join(' ');
        const select = `SELECT ${keyColumns.join(', ')}, ${compiled.Expression} AS ${this.provider.QuoteIdentifier(EntityRecordNameLookup.NameColumnAlias)}`;
        const from = `FROM ${this.relationSQL(entity, this.readFilterFor(entity))} AS r${joins ? ' ' + joins : ''}`;
        return { SQL: `${select} ${from} WHERE ${condition.SQL}`, Parameters: condition.Parameters };
    }

    private joinSQL(join: RecordNameJoin): string {
        const fk = join.FKField;
        const targetKey = fk.RelatedEntityFieldName?.trim() || join.Target.FirstPrimaryKey.Name; // first-pk-ok: a foreign key targets a single-column key; only when metadata leaves the related field blank
        const relation = this.relationSQL(join.Target, join.Relation === 'FilteredView' ? join.FilterSQL ?? null : null);
        const q = (name: string) => this.provider.QuoteIdentifier(name);
        const instance = q(EntityInfo.IntegrationInstanceCodeColumn);
        const instanceScope = RecordNameTemplate.LookupEntityByID(this.provider, fk.EntityID)?.IsJoinScopedByIntegrationInstance(join.Target)
            ? ` AND ${join.Alias}.${instance} = ${join.FromAlias}.${instance}`
            : '';
        return `LEFT OUTER JOIN ${relation} AS ${join.Alias} ON ${join.Alias}.${q(targetKey)} = ${join.FromAlias}.${q(fk.Name)}${instanceScope}`;
    }

    /** The entity's base view, or a derived table over it when a row filter applies. */
    private relationSQL(entity: EntityInfo, filter: string | null): string {
        const view = this.provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseView);
        return filter ? `(SELECT * FROM ${view} WHERE ${filter})` : view;
    }

    /** The caller's read row filter on `entity`, written to bind against its base view; null when none or no caller. */
    private readFilterFor(entity: EntityInfo): string | null {
        if (!this.user) {
            return null;
        }
        const raw = entity.GetEffectiveRowFilterWhereClause(this.user, EntityPermissionType.Read, '');
        if (!raw) {
            return null;
        }
        const rewritten = this.provider.RewriteRowFilterForTargetRelation(raw, entity, entity.BaseView, entity.SchemaName, this.user);
        return rewritten?.trim() ? rewritten : null;
    }

    /**
     * The bound key condition: `k IN (...)` for a single-column key, an OR of `(a = ? AND b = ?)`
     * terms for a composite one. Column names come from metadata, values are parameters.
     */
    private keyCondition(entity: EntityInfo, keys: readonly RecordNameKey[], alias: string): RecordNameQuery {
        const parameters: unknown[] = [];
        const prefix = alias ? `${alias}.` : '';
        const column = (pk: EntityFieldInfo) => prefix + this.provider.QuoteIdentifier(pk.Name);
        const bind = (value: unknown) => {
            parameters.push(value);
            return this.provider.BuildParameterPlaceholder(parameters.length - 1);
        };
        const pks = entity.PrimaryKeys;
        if (pks.length === 1) {
            const placeholders = keys.map((k) => bind(k.Values[0]));
            return { SQL: `${column(pks[0])} IN (${placeholders.join(', ')})`, Parameters: parameters };
        }
        const terms = keys.map((k) => `(${pks.map((pk, i) => `${column(pk)} = ${bind(k.Values[i])}`).join(' AND ')})`);
        return { SQL: `(${terms.join(' OR ')})`, Parameters: parameters };
    }
}
