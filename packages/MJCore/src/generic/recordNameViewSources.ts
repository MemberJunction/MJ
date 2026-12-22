import type { EntityInfo } from './entityInfo';

/**
 * One entity a record-name column reads: the fields its value comes from and, when the read crosses
 * a foreign key, that the reader must be able to see every record of the entity.
 */
export interface RecordNameRead {
    /** The entity's name in metadata. */
    readonly Entity: string;
    /** True when the entity is joined, so a user who cannot see all of its records may not see the column. */
    readonly EveryRecord: boolean;
    /** Names of the fields read. */
    readonly Fields: readonly string[];
}

/** One generated view column that carries record-name template SQL, and everything that SQL reads. */
export interface RecordNameViewColumn {
    /** The view column's name. */
    readonly Name: string;
    /** Everything the column reads, through every nested template. */
    readonly Reads: readonly RecordNameRead[];
}

const _columnsByEntity = new WeakMap<EntityInfo, { value: string; columns: RecordNameViewColumn[] | null }>();

/**
 * What an entity's generated base view was built from. A template edit changes metadata at once but
 * the view only when CodeGen next rebuilds it; in between, the current template does not say what the
 * view's columns contain. CodeGen therefore records it here after each successful view build, and
 * `EntityInfo.GetRecordNameWithheldFields` checks this record as well as the current template.
 */
export class RecordNameViewSources {
    /** The `MJ: Entity Settings` name the record is stored under. */
    public static readonly SettingName = 'CodeGen.RecordNameViewSources';

    /** The stored text for `entity`, or `null` when CodeGen recorded nothing for it. */
    public static ValueFor(entity: EntityInfo): string | null {
        const name = RecordNameViewSources.SettingName.toLowerCase();
        const setting = entity.Settings?.find((s) => s.Name?.trim().toLowerCase() === name);
        return setting ? setting.Value ?? '' : null;
    }

    /** The recorded columns of `entity`: empty when nothing is recorded, `null` when the record cannot be read. */
    public static For(entity: EntityInfo): RecordNameViewColumn[] | null {
        const value = RecordNameViewSources.ValueFor(entity);
        if (value === null) {
            return [];
        }
        const cached = _columnsByEntity.get(entity);
        if (cached?.value === value) {
            return cached.columns;
        }
        const columns = RecordNameViewSources.Parse(value);
        _columnsByEntity.set(entity, { value, columns });
        return columns;
    }

    /** Every column of `entity`'s view that can carry template SQL, for when the record cannot be read. */
    public static PossibleColumnNames(entity: EntityInfo): string[] {
        const own = entity.Fields.filter((f) => f.IsVirtual && /^recordname(_virtual)?$/i.test(f.Name.trim())).map((f) => f.Name.trim());
        const foreignKeyNames = entity.ForeignKeys.map((fk) => fk.RelatedEntityNameFieldMap?.trim() ?? '').filter((n) => n.length > 0);
        return [...own, ...foreignKeyNames];
    }

    /** The stored form of `columns`. The same columns always give the same text. */
    public static Serialize(columns: readonly RecordNameViewColumn[]): string {
        return JSON.stringify({
            Columns: columns.map((c) => ({
                Name: c.Name,
                Reads: c.Reads.map((r) => ({ Entity: r.Entity, EveryRecord: r.EveryRecord, Fields: [...r.Fields] })),
            })),
        });
    }

    /** Reads a stored record, or returns `null` when the text is not one; the caller must then assume the worst. */
    public static Parse(value: string | null | undefined): RecordNameViewColumn[] | null {
        let parsed: unknown;
        try {
            parsed = JSON.parse(value ?? '');
        } catch {
            return null;
        }
        const columns = isObject(parsed) ? parsed.Columns : null;
        return Array.isArray(columns) && columns.every(isViewColumn) ? columns : null;
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isViewColumn(value: unknown): value is RecordNameViewColumn {
    return isObject(value) && typeof value.Name === 'string' && value.Name.trim().length > 0
        && Array.isArray(value.Reads) && value.Reads.every(isRead);
}

function isRead(value: unknown): value is RecordNameRead {
    return isObject(value) && typeof value.Entity === 'string' && typeof value.EveryRecord === 'boolean'
        && Array.isArray(value.Fields) && value.Fields.every((f) => typeof f === 'string');
}
