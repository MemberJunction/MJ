/**
 * Computed columns that are leaving their tables, because the declaration is gone or no longer says
 * `Computed` (design §4). The views are written without the column first and the table follows, so
 * for a while the entity's metadata names a column its view must not take from the table.
 */
import type { EntityInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { DeclarationError, type ColumnPlatform } from './column-declaration';
import { IsComputedAsDeclared, type TableColumn } from './computed-columns';
import { RecordsOf, type DeclaredColumnRun, type EntityColumns } from './declared-column-run';

/**
 * Where a removal stands. `Leaving`: in the table, and left out of the views by listing the other
 * columns. `Dropped`: out of the table. `Kept`: it stays for this run, and the views have it again.
 */
export type RemovalStage = 'Leaving' | 'Dropped' | 'Kept';

export interface ComputedRemoval {
    Entity: EntityInfo;
    /** The column, as the table spells it when it is still there. */
    Column: string;
    /** True when the column stays declared and only `Computed` was turned off. */
    TurnedOff: boolean;
    Stage: RemovalStage;
}

const lower = (name: string): string => name.toLowerCase();

function removalOf(declared: EntityColumns, name: string, turnedOff: boolean, table: readonly TableColumn[]): ComputedRemoval[] {
    const { Entity } = declared;
    const inTable = table.find(c => lower(c.Name) === lower(name));
    const record = [...RecordsOf(Entity)].find(([field]) => lower(field) === lower(name))?.[1];
    const wasComputed = record?.Declaration?.Computed === true;
    if (inTable) return inTable.IsComputed && wasComputed ? [{ Entity, Column: inTable.Name, TurnedOff: turnedOff, Stage: 'Leaving' }] : [];
    // Dropped by a run that did not finish. The metadata can still call it a column of the table.
    const stale = Entity.Fields.some(f => f.IsComputed && lower(f.Name) === lower(name));
    return wasComputed || stale ? [{ Entity, Column: name, TurnedOff: turnedOff, Stage: 'Dropped' }] : [];
}

/** The entities whose tables must be read to know what is computed there now. */
export function EntitiesWithComputedColumns(run: DeclaredColumnRun, entities: readonly EntityInfo[]): EntityColumns[] {
    return entities.filter(e => !e.VirtualEntity && !e.ExternalDataSourceID).flatMap(e => {
        const declared = run.For(e.Name);
        if (!declared) return [];
        const computed = new Set(e.Fields.filter(f => f.IsComputed || f.ConfigurationObject?.DeclaredColumn?.Declaration?.Computed).map(f => lower(f.Name)));
        const concerned = declared.Columns.some(c => c.Column.Computed || computed.has(lower(c.Column.Name))) || declared.Removed.some(n => computed.has(lower(n)));
        return concerned ? [declared] : [];
    });
}

/**
 * The declared computed columns that are not in the table as declared, which is what a refused table
 * change leaves behind. A view written now, or a record narrowed now, would not match the table.
 */
export function UnappliedComputedColumns(declared: EntityColumns, table: readonly TableColumn[], platform: ColumnPlatform): DeclarationError[] {
    const { Entity: entity } = declared;
    const records = new Map([...RecordsOf(entity)].map(([name, record]) => [lower(name), record]));
    return declared.Columns.map(c => c.Column).filter(c => c.Computed).filter(column => {
        const inTable = table.some(c => c.IsComputed && lower(c.Name) === lower(column.Name));
        // With no field row yet, the column was added moments ago by this run.
        const hasField = entity.Fields.some(f => lower(f.Name) === lower(column.Name));
        return !inTable || (hasField && !IsComputedAsDeclared(column, records.get(lower(column.Name)), platform));
    }).map(column => new DeclarationError(entity.Name, column.Name, 'its table does not have it as declared, so no view was written. See the error of its table change.'));
}

/** Every computed column on its way out in one SQL pass, and what that means for the views. */
export class ComputedRemovals {
    private readonly removals: ComputedRemoval[] = [];

    /** Adds the removals of one entity, given the columns its table has now. */
    public Add(declared: EntityColumns, table: readonly TableColumn[]): void {
        const computed = new Set(declared.Columns.filter(c => c.Column.Computed).map(c => lower(c.Column.Name)));
        for (const name of declared.Removed.filter(n => !computed.has(lower(n)))) this.removals.push(...removalOf(declared, name, false, table));
        for (const { Column } of declared.Columns.filter(c => !c.Column.Computed)) this.removals.push(...removalOf(declared, Column.Name, true, table));
    }

    /** The columns still to be dropped. */
    public get Leaving(): ComputedRemoval[] {
        return this.removals.filter(r => r.Stage === 'Leaving');
    }

    private of(entity: EntityInfo): ComputedRemoval[] {
        return this.removals.filter(r => UUIDsEqual(r.Entity.ID, entity.ID));
    }

    /** Lower-case names of `entity`'s table columns that no view may select, in the table or not. */
    public GoneFromViews(entity: EntityInfo): Set<string> {
        return new Set(this.of(entity).filter(r => r.Stage !== 'Kept').map(r => lower(r.Column)));
    }

    /** Lower-case names of `entity`'s columns whose removal is at `stage`. */
    public InStage(entity: EntityInfo, stage: RemovalStage): Set<string> {
        return new Set(this.of(entity).filter(r => r.Stage === stage).map(r => lower(r.Column)));
    }

    /** Lower-case names of `entity`'s removed columns that its table still has. */
    public StillInTable(entity: EntityInfo): Set<string> {
        return new Set(this.of(entity).filter(r => r.Stage !== 'Dropped').map(r => lower(r.Column)));
    }

    /** True when the view of `entity` changes because a column leaves its table or an IS-A ancestor's. */
    public Affects(entity: EntityInfo): boolean {
        return this.removals.some(r => ViewsWithTableOf(r.Entity, [entity]).length > 0);
    }
}

/** Those of `entities` whose views select the table of `owner`: itself, and its IS-A descendants. */
export function ViewsWithTableOf(owner: EntityInfo, entities: readonly EntityInfo[]): EntityInfo[] {
    const id = NormalizeUUID(owner.ID);
    return entities.filter(e => NormalizeUUID(e.ID) === id || e.ParentChain.some(p => NormalizeUUID(p.ID) === id));
}
