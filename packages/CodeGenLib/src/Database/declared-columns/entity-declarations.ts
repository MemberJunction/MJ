/**
 * Loading `Configuration.AdditionalSchemaInfo` for every entity, read from the database so a push
 * made just before this run is seen.
 */
import type { IEntityAdditionalSchemaInfo } from '@memberjunction/core';
import type { DeclaringEntity } from './schema-declarations';

/** An `MJ: Entities` row, as far as its declarations need it. */
export interface EntityConfigurationRow {
    Name: string;
    SchemaName: string;
    BaseTable: string;
    Configuration: string | null;
}

export interface LoadedDeclarations {
    Entities: DeclaringEntity[];
    /** Entities whose `Configuration` could not be read. Their declarations are unknown, not absent. */
    Unreadable: Pick<EntityConfigurationRow, 'Name' | 'SchemaName'>[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

export function ParseEntityDeclarations(rows: EntityConfigurationRow[]): LoadedDeclarations {
    const loaded: LoadedDeclarations = { Entities: [], Unreadable: [] };
    for (const row of rows) {
        if (!row.Configuration?.trim()) continue;
        try {
            const configuration: unknown = JSON.parse(row.Configuration);
            if (!isObject(configuration)) throw new Error('not an object');
            const info = configuration.AdditionalSchemaInfo;
            if (info === undefined || info === null) continue;
            if (!isObject(info)) throw new Error('AdditionalSchemaInfo is not an object');
            loaded.Entities.push({
                Name: row.Name,
                SchemaName: row.SchemaName,
                BaseTable: row.BaseTable,
                AdditionalSchemaInfo: info as IEntityAdditionalSchemaInfo,
            });
        }
        catch {
            loaded.Unreadable.push({ Name: row.Name, SchemaName: row.SchemaName });
        }
    }
    return loaded;
}
