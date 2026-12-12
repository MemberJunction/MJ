import type { TargetTableConfig } from '@memberjunction/integration-schema-builder';

const INSTANCE_CODE_COLUMN = '__mj_integration_InstanceCode';
const SCHEMA_INFO_PREFIX_MAX_LEN = 25;

/**
 * Derives the target database schema name for a connection.
 * Shared mode uses `<base>`; Per Instance mode uses `<base>_<instanceCode>` when `instanceCode` is set.
 */
export function DeriveConnectionSchemaName(
    integrationName: string,
    instanceCode?: string | null,
    storageMode?: string | null
): string {
    const base = (integrationName || 'integration').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const mode = (storageMode ?? 'Shared').trim();
    const slug = (instanceCode ?? '').trim().toLowerCase();
    if (mode === 'Per Instance' && slug.length > 0) {
        return `${base}_${slug}`;
    }
    return base;
}

function shortStableHash(input: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36).padStart(4, '0').slice(0, 4);
}

/**
 * Builds the `SchemaInfo.EntityNamePrefix` map for a Per Instance connection so CodeGen
 * assigns distinct entity names per instance schema (capped to the 25-char column limit).
 * Reserves budget for the instance label first so long integration names cannot collide.
 */
export function BuildSchemaInfoPrefixForConnection(
    integrationName: string,
    instanceCode?: string | null,
    storageMode?: string | null,
    schemaName?: string
): Record<string, string> | undefined {
    const mode = (storageMode ?? 'Shared').trim();
    const slug = (instanceCode ?? '').trim().toLowerCase();
    if (mode !== 'Per Instance' || slug.length === 0) {
        return undefined;
    }
    const resolvedSchema = schemaName || DeriveConnectionSchemaName(integrationName, slug, mode);
    const titleWord = (s: string) =>
        s
            .replace(/[_-]+/g, ' ')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(w => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ');
    const baseLabel = titleWord(integrationName || 'Integration');
    const instanceLabel = titleWord(slug);
    const suffix = ': ';
    const maxBody = SCHEMA_INFO_PREFIX_MAX_LEN - suffix.length; // 23

    let body: string;
    const full = `${baseLabel} ${instanceLabel}`.trim();
    if (full.length <= maxBody) {
        body = full;
    } else if (instanceLabel.length <= maxBody - 4) {
        const baseBudget = maxBody - instanceLabel.length - 1;
        const shortBase = baseLabel.slice(0, baseBudget).trimEnd();
        body = `${shortBase} ${instanceLabel}`.trim();
    } else {
        const hash = shortStableHash(slug);
        const labelBudget = maxBody - hash.length - 1;
        body = `${instanceLabel.slice(0, labelBudget).trimEnd()} ${hash}`.trim();
    }
    return { [resolvedSchema]: `${body}${suffix}` };
}

/**
 * Applies multi-instance Soft PK rules to target table configs:
 * - In `Shared` mode with a non-empty `instanceCode`, new tables and existing multi-instance tables include `__mj_integration_InstanceCode` in `PrimaryKeyFields`.
 * - Legacy connections (`instanceCode = null`) and pre-existing legacy `Shared` tables lacking `__mj_integration_InstanceCode` keep their single natural PK.
 * - In `Per Instance` mode, tables keep their natural PK only.
 */
export function ApplyMultiInstancePrimaryKeys(
    targetConfigs: TargetTableConfig[],
    storageMode: string | null | undefined,
    existingEntitiesByKey: ReadonlyMap<string, { PrimaryKeys: ReadonlyArray<{ Name: string }> }>,
    instanceCode?: string | null
): TargetTableConfig[] {
    const mode = (storageMode ?? 'Shared').trim();
    if (mode !== 'Shared') {
        return targetConfigs;
    }
    const hasInstanceCode = (instanceCode ?? '').trim().length > 0;

    return targetConfigs.map(cfg => {
        const key = `${cfg.SchemaName.toLowerCase()}|${cfg.TableName.toLowerCase()}`;
        const existing = existingEntitiesByKey.get(key);
        if (existing) {
            const existingHasInstancePK = existing.PrimaryKeys.some(
                pk => pk.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
            );
            if (!existingHasInstancePK) {
                return cfg;
            }
        } else if (!hasInstanceCode) {
            return cfg;
        }
        const alreadyIncluded = cfg.PrimaryKeyFields.some(
            pk => pk.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        if (alreadyIncluded) {
            return cfg;
        }
        return {
            ...cfg,
            PrimaryKeyFields: [...cfg.PrimaryKeyFields, INSTANCE_CODE_COLUMN],
        };
    });
}

/**
 * Fail-closed check preventing a `Shared`-mode connection from targeting an existing legacy
 * single-PK table already mapped by another active connection.
 * When `derivedSchemaName` is supplied, only tables inside that schema are checked so
 * cross-integration mappings onto unrelated shared entities are not blocked.
 */
export function CheckLegacySharedTableOverwriteConflict(
    companyIntegrationID: string,
    storageMode: string | null | undefined,
    targetTables: ReadonlyArray<{ SchemaName: string; TableName: string }>,
    existingEntitiesByKey: ReadonlyMap<
        string,
        { ID: string; Name: string; SchemaName: string; BaseTable: string; PrimaryKeys: ReadonlyArray<{ Name: string }> }
    >,
    otherActiveEntityIDs: ReadonlySet<string>,
    derivedSchemaName?: string
): string | null {
    const mode = (storageMode ?? 'Shared').trim();
    if (mode !== 'Shared') {
        return null;
    }
    const scopedSchema = derivedSchemaName?.trim().toLowerCase();
    for (const target of targetTables) {
        if (scopedSchema && target.SchemaName.toLowerCase() !== scopedSchema) {
            continue;
        }
        const key = `${target.SchemaName.toLowerCase()}|${target.TableName.toLowerCase()}`;
        const existing = existingEntitiesByKey.get(key);
        if (!existing) continue;
        const hasInstancePK = existing.PrimaryKeys.some(
            pk => pk.Name.toLowerCase() === INSTANCE_CODE_COLUMN.toLowerCase()
        );
        if (hasInstancePK) continue;
        if (otherActiveEntityIDs.has(existing.ID.toLowerCase())) {
            return (
                `LEGACY_SHARED_TABLE_CONFLICT: Cannot apply connection '${companyIntegrationID}' in Shared storage mode ` +
                `because table ${existing.SchemaName}.${existing.BaseTable} (${existing.Name}) is already mapped by another active connection ` +
                `and does not include ${INSTANCE_CODE_COLUMN} in its primary key. Use StorageMode='Per Instance' or migrate the table to a composite key first.`
            );
        }
    }
    return null;
}

/**
 * Returns true when a source field's type family conflicts with an existing physical column's
 * SQL type family (e.g., `integer` vs `NVARCHAR(255)`), so the field map can be skipped and
 * incoming values routed safely to `__mj_integration_CustomOverflow`.
 */
export function IsTypeFamilyConflict(
    sourceType: string | null | undefined,
    existingSqlType: string | null | undefined
): boolean {
    const srcFam = classifyTypeFamily(sourceType);
    const dstFam = classifyTypeFamily(existingSqlType);
    if (!srcFam || !dstFam) return false;
    return srcFam !== dstFam;
}

function classifyTypeFamily(rawType: string | null | undefined): string {
    const base = (rawType ?? '')
        .toLowerCase()
        .split('(')[0]
        .trim()
        .split(/\s+/)
        .join(' ');
    if (!base) return '';
    if (
        base === 'nvarchar' || base === 'varchar' || base === 'nchar' || base === 'char' ||
        base === 'ntext' || base === 'text' || base === 'string' || base === 'json' || base === 'email' || base === 'url'
    ) {
        return 'string';
    }
    if (base === 'int' || base === 'integer' || base === 'bigint' || base === 'smallint' || base === 'tinyint') {
        return 'integer';
    }
    if (base === 'decimal' || base === 'numeric' || base === 'money' || base === 'smallmoney' || base === 'currency') {
        return 'decimal';
    }
    if (base === 'float' || base === 'real' || base === 'double precision' || base === 'double' || base === 'number') {
        return 'float';
    }
    if (base === 'bit' || base === 'boolean' || base === 'bool') {
        return 'boolean';
    }
    if (
        base === 'datetimeoffset' || base === 'datetime2' || base === 'datetime' || base === 'smalldatetime' ||
        base === 'timestamptz' || base === 'timestamp' || base === 'timestamp with time zone' || base === 'timestamp without time zone'
    ) {
        return 'datetime';
    }
    if (base === 'date') return 'date';
    if (base === 'time') return 'time';
    if (base === 'uniqueidentifier' || base === 'uuid') return 'uuid';
    return base;
}
