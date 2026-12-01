/**
 * @fileoverview {@link LookupNames} — the two directions of a `Lookup` field (see `EntityFieldMap`): a working record
 * carries the related row's NAME (`'html'`, `'Standard'`), while the entity stores its foreign key. The committer
 * turns a name into the ID it writes; the hydrator turns an ID into the name a stage reads, when the entity's view has
 * no denormalized name column to read it from (an IS-A extension of Content Items: its base view carries the inherited
 * foreign keys but not the parent view's joined names).
 *
 * Both directions read `KnowledgeHubMetadataEngine`'s cached rows (never a query per record). A miss refreshes the cache
 * so a row created since it loaded is still found, but at most ONCE per `LookupNames` instance: a batch with many
 * unknown values (an unseeded file type, an orphaned foreign key) reloads the engine once, not once per item. Hold one
 * instance for a run (the hydrator and the committer each do). A new lookup entity is one entry in
 * {@link LOOKUP_SOURCES}: where its rows are cached and which names besides its own a value may use.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/** The entities a `Lookup` field resolves against. */
export type LookupEntityName = 'MJ: Content File Types' | 'MJ: Content Types';

/** One row of a lookup entity, as both directions read it. */
interface LookupRow {
    ID: string;
    Name: string;
    /** Other spellings a value may use for this row, lowercased (a file type's extension, without its dot). */
    Aliases: readonly string[];
}

/** Where each lookup entity's rows are cached. */
const LOOKUP_SOURCES: Record<LookupEntityName, (engine: KnowledgeHubMetadataEngine) => LookupRow[]> = {
    'MJ: Content Types': (engine) => engine.ContentTypes.map((r) => ({ ID: r.ID, Name: r.Name, Aliases: [] })),
    'MJ: Content File Types': (engine) =>
        engine.ContentFileTypes.map((r) => {
            const extension = r.FileExtension?.trim().replace(/^\./, '').toLowerCase();
            return { ID: r.ID, Name: r.Name, Aliases: extension ? [extension] : [] };
        }),
};

/** Resolves a `Lookup` field's value in either direction, from the cached lookup rows. */
export class LookupNames {
    /** Whether this instance has already refreshed the cache after a miss (it does so at most once). */
    private refreshed = false;

    public constructor(
        private readonly provider: IMetadataProvider,
        private readonly contextUser: UserInfo,
    ) {}

    /**
     * The ID of the row a value names: by name (case-insensitive) across every row first, then by alias (a file type's
     * extension, with or without its dot), so one row's alias never beats another row's name. Null when nothing
     * matches; that is reported, and the caller leaves the column unset.
     */
    public async ID(entityName: LookupEntityName, value: string): Promise<string | null> {
        const key = value.trim().toLowerCase();
        if (!key) {
            return null;
        }
        const bare = key.replace(/^\./, '');
        const byName = (row: LookupRow): boolean => {
            const name = row.Name.trim().toLowerCase();
            return name === key || name === bare;
        };
        const byAlias = (row: LookupRow): boolean => row.Aliases.includes(bare);
        const row = await this.find(entityName, [byName, byAlias]);
        if (!row) {
            LogStatus(`LookupNames: no '${entityName}' row named '${value}'; leaving the column unset.`);
        }
        return row?.ID ?? null;
    }

    /** The name of the row an ID points at, or null when no such row exists. */
    public async Name(entityName: LookupEntityName, id: string): Promise<string | null> {
        if (!id.trim()) {
            return null;
        }
        return (await this.find(entityName, [(row) => UUIDsEqual(row.ID, id)]))?.Name ?? null;
    }

    /**
     * The first cached row the first matching rule finds (each rule is tried across every row before the next), with
     * the cache refreshed on a miss if this instance has not refreshed it yet.
     */
    private async find(entityName: LookupEntityName, rules: readonly ((row: LookupRow) => boolean)[]): Promise<LookupRow | null> {
        const engine = KnowledgeHubMetadataEngine.Instance;
        await engine.Config(false, this.contextUser, this.provider);
        let row = FirstMatch(LOOKUP_SOURCES[entityName](engine), rules);
        if (!row && !this.refreshed) {
            this.refreshed = true;
            await engine.Config(true, this.contextUser, this.provider);
            row = FirstMatch(LOOKUP_SOURCES[entityName](engine), rules);
        }
        return row;
    }
}

/** The first row the first rule that matches anything finds: rules in order of precedence, each across every row. */
function FirstMatch(rows: readonly LookupRow[], rules: readonly ((row: LookupRow) => boolean)[]): LookupRow | null {
    for (const rule of rules) {
        const row = rows.find(rule);
        if (row) {
            return row;
        }
    }
    return null;
}
