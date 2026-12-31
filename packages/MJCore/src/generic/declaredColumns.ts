import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { CurrentFieldSecurityGeneration, type EntityFieldInfo, type EntityInfo } from './entityInfo';
import { ImpersonationEntityPolicy } from './impersonationEntityPolicy';
import { MetadataProviderFor } from './infoProviderResolution';
import { IsEncryptedFieldHiddenFromAPI } from './encryptedFieldAccess';
import type { IMetadataProvider } from './interfaces';
import { GetAlwaysHiddenSnapshotFields } from './dataHooks';
import { LogError } from './logging';
import { UserReadsEveryRecord } from './recordReadability';
import type { UserInfo } from './securityInfo';
import type { IDeclaredColumnSource } from './JSONType-interfaces/IEntityFieldConfiguration';

/** One field a declared column reads. */
export interface DeclaredColumnRead {
    readonly Entity: EntityInfo;
    readonly Field: EntityFieldInfo;
    /** True when the value can come from another record, also of the same entity, so the reader must be able to see every record of {@link Entity}. */
    readonly Joined: boolean;
    /** What {@link Field} itself reads, when it is a declared column or a foreign-key name; null for a plain field. */
    readonly Through: DeclaredColumnNode | null;
}

/** Everything one column reads directly. Following {@link DeclaredColumnRead.Through} reaches the rest. */
export interface DeclaredColumnNode {
    /** True when what the column reads cannot be known, so it is hidden from everyone. */
    readonly Broken: boolean;
    readonly Reads: readonly DeclaredColumnRead[];
}

/** A view column that copies `Target` of `Entity` through a foreign key. */
interface ColumnCopy {
    readonly Entity: EntityInfo | undefined;
    readonly Target: EntityFieldInfo | undefined;
    /** True for the foreign-key name column, false for an extra joined field. */
    readonly IsName: boolean;
}

interface FieldOfEntity {
    readonly Entity: EntityInfo;
    readonly Field: EntityFieldInfo;
}

const BROKEN: DeclaredColumnNode = Object.freeze({ Broken: true, Reads: Object.freeze([]) });

/**
 * Builds the read graph of declared columns from the records CodeGen writes on their fields
 * (`EntityField.Configuration.DeclaredColumn`). One builder serves one pass over one provider's
 * metadata and resolves each field once.
 */
class DeclaredColumnGraphBuilder {
    private readonly nodes = new Map<EntityFieldInfo, DeclaredColumnNode | null>();
    private readonly building = new Set<EntityFieldInfo>();

    constructor(private readonly provider: IMetadataProvider | undefined) {}

    /**
     * True when `field` is a declared column or copies one: it carries a record, the entity's
     * `NewColumns` names it, it copies such a column through a foreign key, or it mirrors such a
     * column of an IS-A parent.
     */
    public IsDeclared(entity: EntityInfo, field: EntityFieldInfo, seen: Set<EntityFieldInfo> = new Set()): boolean {
        if (field.DeclaredColumnRecord.Kind !== 'None' || entity.DeclaresColumn(field.Name)) {
            return true;
        }
        if (seen.has(field)) {
            return false;
        }
        seen.add(field);
        return this.mirrorOf(entity, field, seen) !== null
            || this.copiesOf(entity, field).some((c) => !!c.Entity && !!c.Target && this.IsDeclared(c.Entity, c.Target, seen));
    }

    /** The read node of a declared column or foreign-key name, null for a plain field, {@link BROKEN} on a loop. */
    public Node(entity: EntityInfo, field: EntityFieldInfo): DeclaredColumnNode | null {
        const known = this.nodes.get(field);
        if (known !== undefined) {
            return known;
        }
        if (this.building.has(field)) {
            return BROKEN;
        }
        this.building.add(field);
        const mirrored = this.mirrorOf(entity, field, new Set());
        const node = mirrored ? this.mirrorNode(entity, mirrored) : this.ownNode(entity, field);
        this.building.delete(field);
        this.nodes.set(field, node);
        return node;
    }

    private ownNode(entity: EntityInfo, field: EntityFieldInfo): DeclaredColumnNode | null {
        const record = field.DeclaredColumnRecord;
        const copies = this.copiesOf(entity, field);
        if (record.Kind === 'None' && copies.length === 0 && !entity.DeclaresColumn(field.Name)) {
            return null;
        }
        const needsRecord = entity.DeclaresColumn(field.Name)
            || copies.some((c) => c.IsName && !!c.Entity && !!c.Target && this.IsDeclared(c.Entity, c.Target));
        if (record.Kind === 'Invalid' || (record.Kind === 'None' && needsRecord)) {
            return BROKEN;
        }
        const sources = record.Kind === 'Valid' ? record.Sources : [];
        const reads = [
            ...sources.map((s) => this.sourceRead(entity, s)),
            ...copies.map((c) => (c.Entity && c.Target ? this.read(c.Entity, c.Target, true) : null)),
        ];
        const resolved = reads.filter((r): r is DeclaredColumnRead => r !== null);
        return { Broken: resolved.length !== reads.length, Reads: resolved };
    }

    private sourceRead(entity: EntityInfo, source: IDeclaredColumnSource): DeclaredColumnRead | null {
        const from = this.provider?.EntityByName(source.Entity);
        const field = from?.FieldByName(source.Field);
        return from && field ? this.read(from, field, source.OtherRows === true || !UUIDsEqual(from.ID, entity.ID)) : null;
    }

    private read(entity: EntityInfo, field: EntityFieldInfo, joined: boolean): DeclaredColumnRead {
        return { Entity: entity, Field: field, Joined: joined, Through: this.Node(entity, field) };
    }

    /**
     * The parent field `field` is a copy of, when that field is declared. A child's view carries its
     * parents' table columns, computed ones included. A view-only column of the same name that the
     * child declares itself is the child's own.
     */
    private mirrorOf(entity: EntityInfo, field: EntityFieldInfo, seen: Set<EntityFieldInfo>): FieldOfEntity | null {
        const parent = entity.ParentEntityInfo;
        const parentField = parent?.FieldByName(field.Name);
        if (!parent || !parentField || !this.IsDeclared(parent, parentField, seen)) {
            return null;
        }
        const onParentTable = !parentField.IsVirtual || parentField.IsComputed === true;
        const childsOwn = field.DeclaredColumnRecord.Kind !== 'None' || entity.DeclaresColumn(field.Name);
        return onParentTable || !childsOwn ? { Entity: parent, Field: parentField } : null;
    }

    /** The parent's node, plus the child's copy of each field of the parent it reads, so the child's rules apply too. */
    private mirrorNode(child: EntityInfo, mirrored: FieldOfEntity): DeclaredColumnNode {
        const parentNode = this.Node(mirrored.Entity, mirrored.Field) ?? BROKEN;
        const childReads = parentNode.Reads
            .filter((r) => UUIDsEqual(r.Entity.ID, mirrored.Entity.ID))
            .flatMap((r) => {
                const own = child.FieldByName(r.Field.Name);
                return own ? [this.read(child, own, false)] : [];
            });
        return { Broken: parentNode.Broken, Reads: [...parentNode.Reads, ...childReads] };
    }

    /**
     * The columns `field` copies through a foreign key of `entity`, or else of an IS-A ancestor
     * whose column the entity inherits.
     */
    private copiesOf(entity: EntityInfo, field: EntityFieldInfo): ColumnCopy[] {
        if (!field.IsVirtual) {
            return [];
        }
        const own = this.copiesThroughKeysOf(entity, field.Name);
        if (own.length > 0 || field.DeclaredColumnRecord.Kind !== 'None' || entity.DeclaresColumn(field.Name)) {
            return own;
        }
        for (const ancestor of entity.ParentChain) {
            const inherited = this.copiesThroughKeysOf(ancestor, field.Name);
            if (inherited.length > 0) {
                return inherited;
            }
        }
        return [];
    }

    private copiesThroughKeysOf(entity: EntityInfo, columnName: string): ColumnCopy[] {
        const wanted = columnName.trim().toLowerCase();
        const copies: ColumnCopy[] = [];
        for (const key of entity.ForeignKeys) {
            const isName = key.RelatedEntityNameFieldMap?.trim().toLowerCase() === wanted;
            const joined = key.JoinedViewColumns.find((c) => c.Alias.trim().toLowerCase() === wanted);
            if (!isName && !joined) {
                continue;
            }
            const related = key.RelatedEntityID ? this.provider?.EntityByID(key.RelatedEntityID) : undefined;
            const target = isName ? related?.NameField : related?.FieldByName(joined.SourceField);
            copies.push({ Entity: related, Target: target ?? undefined, IsName: isName });
        }
        return copies;
    }
}

type EntityColumnsMemo = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entities: EntityInfo[] | undefined;
    length: number;
    fields: EntityFieldInfo[];
    columns: ReadonlyMap<EntityFieldInfo, DeclaredColumnNode>;
};

type DependentsMemo = { generation: number; length: number; byEntityID: Map<string, EntityInfo[]> };

type ReachMemo = {
    generation: number;
    length: number;
    /** The entities proven unable to have a declared column or a copy of one. */
    without: ReadonlySet<EntityInfo>;
};

const columnsMemo = new WeakMap<EntityInfo, EntityColumnsMemo>();
const reachMemo = new WeakMap<EntityInfo[], ReachMemo>();
const NO_COLUMNS: ReadonlyMap<EntityFieldInfo, DeclaredColumnNode> = new Map();
const dependentsMemo = new WeakMap<EntityInfo[], DependentsMemo>();
const NO_DEPENDENTS: EntityInfo[] = [];

/**
 * The declared columns of an entity and what they read. A declared column is an SQL expression in
 * the base view, so the server cannot blank single values: it hides the whole column from a user
 * who is closed to anything the column reads, however many links away.
 */
export class DeclaredColumnGraph {
    /** The entity's declared columns, and the foreign-key names and inherited columns that copy one. */
    public static For(entity: EntityInfo): ReadonlyMap<EntityFieldInfo, DeclaredColumnNode> {
        const provider = MetadataProviderFor(entity);
        const entities = provider?.Entities;
        const length = entities?.length ?? 0;
        const generation = CurrentFieldSecurityGeneration();
        // Before anything reads `entity.Fields`, which builds them.
        if (entities && DeclaredColumnGraph.cannotHaveColumns(entity, entities)) {
            return NO_COLUMNS;
        }
        const memo = columnsMemo.get(entity);
        if (memo && memo.generation === generation && memo.provider === provider && memo.entities === entities
            && memo.length === length && memo.fields === entity.Fields) {
            return memo.columns;
        }
        const columns = DeclaredColumnGraph.build(entity, provider);
        columnsMemo.set(entity, { generation, provider, entities, length, fields: entity.Fields, columns });
        return columns;
    }

    /**
     * True when no record, `NewColumns` entry, join or IS-A parent leads from `entity` to a declared
     * column. An entity outside `entities` is not proven, so false. The answer is kept until the
     * field-security generation or the list's length moves, so a change made in place needs
     * {@link EntityInfo.InvalidateFieldSecurityCache}.
     */
    private static cannotHaveColumns(entity: EntityInfo, entities: EntityInfo[]): boolean {
        const generation = CurrentFieldSecurityGeneration();
        let memo = reachMemo.get(entities);
        if (!memo || memo.generation !== generation || memo.length !== entities.length) {
            memo = { generation, length: entities.length, without: DeclaredColumnGraph.entitiesWithoutColumns(entities) };
            reachMemo.set(entities, memo);
        }
        return memo.without.has(entity);
    }

    /** Follows the links backwards from every entity that declares a column. */
    private static entitiesWithoutColumns(entities: EntityInfo[]): Set<EntityInfo> {
        const without = new Set(entities);
        const copiedBy = new Map<string, EntityInfo[]>();
        const reached: EntityInfo[] = [];
        for (const entity of entities) {
            const links = entity.DeclaredColumnLinks;
            if (links.Declares) {
                reached.push(entity);
            }
            for (const from of links.CopiesFrom) {
                const key = NormalizeUUID(from);
                const copiers = copiedBy.get(key) ?? [];
                copiers.push(entity);
                copiedBy.set(key, copiers);
            }
        }
        for (let next = reached.pop(); next; next = reached.pop()) {
            if (without.delete(next)) {
                reached.push(...(copiedBy.get(NormalizeUUID(next.ID)) ?? []));
            }
        }
        return without;
    }

    private static build(entity: EntityInfo, provider: IMetadataProvider | undefined): Map<EntityFieldInfo, DeclaredColumnNode> {
        const builder = new DeclaredColumnGraphBuilder(provider);
        const columns = new Map<EntityFieldInfo, DeclaredColumnNode>();
        for (const field of entity.Fields) {
            if (builder.IsDeclared(entity, field)) {
                columns.set(field, builder.Node(entity, field) ?? BROKEN);
            }
        }
        const broken = [...columns].filter(([, node]) => DeclaredColumnGraph.IsBroken(node)).map(([field]) => field.Name);
        if (broken.length > 0) {
            LogError(`Entity "${entity.Name}": hiding ${broken.join(', ')} from everyone, because what they read cannot be worked out (missing or unreadable record, unknown source, or a loop). Run CodeGen.`);
        }
        return columns;
    }

    /** True when the column, or anything it reads through, is hidden from everyone. */
    public static IsBroken(node: DeclaredColumnNode): boolean {
        return node.Broken || node.Reads.some((r) => r.Through !== null && DeclaredColumnGraph.IsBroken(r.Through));
    }

    /**
     * True when `user` is closed to something the column reads: a field they are denied, a field hidden
     * from everyone ({@link ReadsFieldHiddenFromEveryone}), or, across a join, an entity they cannot read every record of.
     * With no user there is nobody to check, so a column that reads anything is closed.
     */
    public static IsClosed(node: DeclaredColumnNode, user: UserInfo | null | undefined): boolean {
        if (node.Broken) {
            return true;
        }
        return node.Reads.some((r) => !user || DeclaredColumnGraph.isReadClosed(r, user)
            || (r.Through !== null && DeclaredColumnGraph.IsClosed(r.Through, user)));
    }

    private static isReadClosed(read: DeclaredColumnRead, user: UserInfo): boolean {
        if (DeclaredColumnGraph.ReadsFieldHiddenFromEveryone(read)) {
            return true;
        }
        if (read.Joined && !DeclaredColumnGraph.UserMayReadEveryRecord(read.Entity, user)) {
            return true;
        }
        return read.Entity.GetDeniedReadFields(user).has(read.Field.Name.trim().toLowerCase());
    }

    /**
     * True for a field no reader gets, whoever they are:
     * - A server-only field (`RegisterServerOnlyEntityFields`), also inside a scope that may read the field itself.
     * - An encrypted field the API may not decrypt. The database calculates the column from what is stored,
     *   normally ciphertext but clear text in a row saved before the field was encrypted, and the API masks
     *   only the field itself. So the column is hidden, also when the field may send its ciphertext.
     */
    public static ReadsFieldHiddenFromEveryone(read: DeclaredColumnRead): boolean {
        return IsEncryptedFieldHiddenFromAPI(read.Entity, read.Field.Name)
            || GetAlwaysHiddenSnapshotFields(read.Entity.Name).has(read.Field.Name.trim().toLowerCase());
    }

    /** {@link UserReadsEveryRecord}, and no impersonation session keeps the user out of the entity or an ancestor. */
    public static UserMayReadEveryRecord(entity: EntityInfo, user: UserInfo): boolean {
        return UserReadsEveryRecord(entity, user)
            && ![entity, ...entity.ParentChain].some((e) => ImpersonationEntityPolicy.Instance.IsForbidden(e, user));
    }

    /** The entities whose declared columns read `entity`, through any number of links. */
    public static DependentsOf(entity: EntityInfo): EntityInfo[] {
        const entities = MetadataProviderFor(entity)?.Entities;
        if (!entities) {
            return NO_DEPENDENTS;
        }
        const generation = CurrentFieldSecurityGeneration();
        let memo = dependentsMemo.get(entities);
        if (!memo || memo.generation !== generation || memo.length !== entities.length) {
            memo = { generation, length: entities.length, byEntityID: DeclaredColumnGraph.indexDependents(entities) };
            dependentsMemo.set(entities, memo);
        }
        return memo.byEntityID.get(NormalizeUUID(entity.ID)) ?? NO_DEPENDENTS;
    }

    /** Source entity ID to the entities whose declared columns read it. An entity is its own reader when a column reads its other records. */
    private static indexDependents(entities: EntityInfo[]): Map<string, EntityInfo[]> {
        const byEntityID = new Map<string, EntityInfo[]>();
        for (const dependent of entities) {
            const sources = new Set<EntityInfo>();
            const visited = new Set<DeclaredColumnNode>();
            for (const node of DeclaredColumnGraph.For(dependent).values()) {
                DeclaredColumnGraph.collectSources(dependent, node, sources, visited);
            }
            for (const source of sources) {
                const id = NormalizeUUID(source.ID);
                byEntityID.set(id, [...(byEntityID.get(id) ?? []), dependent]);
            }
        }
        return byEntityID;
    }

    /** Adds every entity `node` reads, with its IS-A ancestors, whose tables hold the inherited values; `reader` itself only when its other records are read. */
    private static collectSources(reader: EntityInfo, node: DeclaredColumnNode, sources: Set<EntityInfo>, visited: Set<DeclaredColumnNode>): void {
        if (visited.has(node)) {
            return;
        }
        visited.add(node);
        for (const read of node.Reads) {
            [read.Entity, ...read.Entity.ParentChain].filter((e) => read.Joined || e !== reader).forEach((e) => sources.add(e));
            if (read.Through) {
                DeclaredColumnGraph.collectSources(reader, read.Through, sources, visited);
            }
        }
    }
}
