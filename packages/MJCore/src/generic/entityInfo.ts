import { BaseInfo } from "./baseInfo"
import { Metadata } from "./metadata"
import { IMetadataProvider } from "./interfaces"
import { MetadataProviderFor } from "./infoProviderResolution"
import { RunViewParams } from "../views/runView"
import { BaseEntity } from "./baseEntity"
import { MarkupFilterOptions, RowFilterParameterBinder, RowLevelSecurityFilterInfo, UserInfo, UserRoleInfo } from "./securityInfo"
import type { DatabasePlatform } from "./platformSQL"
import { TypeScriptTypeFromSQLType, SQLFullType, SQLMaxLength, SQLMaxByteLength, FormatValue, CodeNameFromString, CanonicalPrimaryKeyValue, ExtractActualDefaultValue } from "./util"
import { IsFixedWidthStringSQLType } from "@memberjunction/sql-dialect"
import { LogError } from "./logging"
import { CompositeKey } from "./compositeKey"
import { WarningManager, SafeJSONParse, UUIDsEqual, NormalizeUUID, UUIDSet, ordinalCompare, GeneratePluralName } from "@memberjunction/global"
import {
    ParseEntityConfiguration,
    ParseEntityRelationshipConfiguration,
    ParseEntityFieldConfiguration,
    ReadRelationshipJoinFields,
    type EntitySaveReturnMode,
    type IEntityConfiguration,
    type IEntityCommentsConfiguration,
    type IEntityRelationshipConfiguration,
    type IEntityFieldConfiguration,
    type IEntityCloneConfiguration,
    type ICloneRelationshipPolicy,
    type IEntityFieldCloneConfiguration,
} from "./entityConfiguration"
import type {
    IEntitySubtypeSelectorConfig,
    IEntitySubtypeDriverConfig,
    IEntitySubtypeUIDriverConfig,
    SubtypeSelectorChangeBehavior,
} from "./JSONType-interfaces/IEntitySubtypeSelectorConfig"
import { EntityLifecyclePolicyEngine, type IEntityLifecyclePolicy } from "./entityLifecyclePolicy"
import { DocumentNumberingEngine, type IDocumentNumberPolicy } from "./documentNumberingEngine"
import { CrossEntityPolicyEngine, type IDeclarativeParentStateLockPolicy } from "./crossEntityPolicyEngine"
import { IsUnscopedAnonymousMagicLinkUser } from "./rlsSessionIdentity"
import { ImpersonationEntityPolicy } from "./impersonationEntityPolicy"
import { RecordNameViewSources } from "./recordNameViewSources"
import {
    RecordNameTemplate,
    RecordNameTemplateParseError,
    RecordNameTemplateValidationError,
    type RecordNameEntityLookup,
    type ResolvedRecordNameTemplate,
} from "./recordNameTemplate"

/**
 * Runtime domain for {@link EntityFieldInfo.ExtendedType}. This array is the single source of
 * truth; {@link EntityFieldExtendedType} is derived from it. CodeGen validates LLM suggestions
 * against {@link EntityFieldInfo.ExtendedTypes} rather than duplicating the list.
 *
 * `Image` — the value is an image URL, a `data:image/...` URI, or raw image base64. UI surfaces
 * render a thumbnail and (in edit mode) allow replacing it with an upload capped at the field's
 * MaxLength.
 * `Color` — the value is a CSS color (hex / rgb / hsl).
 * `JSON` — the value is a JSON document; validated on save and pretty-printed in forms.
 */
export const EntityFieldExtendedTypes = [
    'Code', 'Color', 'Email', 'FaceTime', 'Geo',
    'GeoLatitude', 'GeoLongitude', 'GeoCountry', 'GeoStateProvince',
    'GeoCity', 'GeoPostalCode', 'GeoAddress',
    'HTML', 'Icon', 'Image', 'JSON', 'Markdown',
    'MSTeams', 'Other', 'SIP', 'SMS', 'Skype', 'Tel', 'URL', 'WhatsApp', 'ZoomMtg',
] as const;

export type EntityFieldExtendedType = typeof EntityFieldExtendedTypes[number];

/**
 * The possible status values for a record change
 */
export const RecordChangeStatus = {
    Pending: 'Pending',
    Complete: 'Complete',
    Error: 'Error',
} as const;

export type RecordChangeStatus = typeof RecordChangeStatus[keyof typeof RecordChangeStatus];


/**
 * Record Change object has information on a change to a record in the Record Changes entity
 */
export class RecordChange extends BaseInfo {
    ID: string = null

    EntityID: string = null
    RecordID: any = null
    ChangedAt: Date = null
    ChangesJSON: string = null
    ChangesDescription: string = null
    FullRecordJSON: string = null
    Status: string = null
    
    get StatusValue(): RecordChangeStatus {
        return RecordChangeStatus[this.Status?.trim()]
    }

    get Changes(): any {
        return JSON.parse(this.ChangesJSON)
    }

    get FullRecord(): any {
        return JSON.parse(this.FullRecordJSON)
    }

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}

/**
 * Information about the Entity Relationship between the Entity and the Related Entity - this class
 * maps to information in the Entity Relationships metadata entity.
 */
/**
 * Metadata about relationships between entities including display preferences for the UI.
 * Defines foreign key relationships and how they should be represented in the user interface.
 */
export class EntityRelationshipInfo extends BaseInfo  {
    ID: string = null

    EntityID: string = null 
    Sequence: number = null
    RelatedEntityID: string = null
    BundleInAPI: boolean = null
    IncludeInParentAllQuery: boolean = null
    Type: string = null 
    EntityKeyField: string = null
    RelatedEntityJoinField: string = null
    JoinView: string = null 
    JoinEntityJoinField: string = null  
    JoinEntityInverseJoinField: string = null     
    DisplayInForm: boolean = null
    DisplayLocation: 'After Field Tabs' | 'Before Field Tabs' = 'After Field Tabs'
    DisplayName: string = null
    DisplayIconType: 'Related Entity Icon'| 'Custom' | 'None' = 'Related Entity Icon'
    DisplayIcon: string = null
    DisplayUserViewID: string = null
    DisplayComponentID: string = null
    DisplayComponentConfiguration: string = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    /**
    * * Field Name: AutoUpdateFromSchema
    * * Display Name: Auto Update From Schema
    * * SQL Data Type: bit
    * * Default Value: true
    * * Description: Indicates whether this relationship should be automatically updated by CodeGen. When set to 0, the record will not be modified by CodeGen. Defaults to true.
    */
    AutoUpdateFromSchema: boolean = true

    /**
     * Comma-delimited list of extra related-entity fields to project in base views.
     */
    AdditionalFieldsToInclude: string = null

    /**
     * Whether CodeGen automatically updates AdditionalFieldsToInclude from schema metadata.
     */
    AutoUpdateAdditionalFieldsToInclude: boolean = true

    /**
    * * Field Name: RelatedRecordCollection
    * * SQL Data Type: nvarchar(MAX), nullable
    *
    * Optional JSON policy object declaring this relationship as a first-class **related-record
    * collection** — a set of records that load, validate and persist as one unit with the parent.
    * When non-null, CodeGen emits a typed `DeclareRelatedRecords(...)` declaration onto the
    * generated entity subclass, so applications no longer hand-write it.
    *
    * Shape is `IRelatedRecordCollectionConfig`: `Name` (the generated property name, e.g. `Lines`),
    * `Load`, `OnRemove`, `OrderBy`, `Sequence` and `ClearAfterSave`. {@link RelatedEntity} and
    * {@link RelatedEntityJoinField} are deliberately **not** repeated inside the JSON — they are
    * already columns on this row, and duplicating them would create two sources of truth with the
    * JSON copy winning silently.
    *
    * `null` (the default, and every pre-6.2 row) means the relationship is not a declared
    * collection: nothing is generated and nothing loads eagerly.
    *
    * @see guides/TRANSACTIONS_AND_BATCHING_GUIDE.md
    */
    RelatedRecordCollection: string = null

    /**
     * Raw string representation of Configuration from metadata.
     */
    protected _configuration: string = null;
    private _configurationObject: IEntityRelationshipConfiguration | null | undefined = undefined;

    /**
     * Optional JSON configuration bag (shape = {@link IEntityRelationshipConfiguration}).
     * Nested `UI.inclusion` is Primary, More, or None (omit = Auto ranker).
     * `UI.FormRole` is an accepted alias (`Detail` = More). Distinct from
     * RelatedRecordCollection, DisplayComponentConfiguration, and AdditionalFieldsToInclude.
     * Parsed lazily on first access and cached using {@link SafeJSONParse}.
     *
     * @see packages/MJCore/src/generic/entityConfiguration.ts
     */
    get Configuration(): IEntityRelationshipConfiguration | null {
        if (this._configurationObject === undefined) {
            this._configurationObject = this._configuration ? SafeJSONParse<IEntityRelationshipConfiguration>(this._configuration, false) : null;
        }
        return this._configurationObject;
    }
    set Configuration(value: string | IEntityRelationshipConfiguration | null) {
        if (typeof value === 'string') {
            this._configuration = value;
            this._configurationObject = undefined;
        } else if (value && typeof value === 'object') {
            this._configurationObject = value;
            this._configuration = JSON.stringify(value);
        } else {
            this._configuration = null;
            this._configurationObject = null;
        }
    }

    /**
     * Parsed {@link Configuration}. Null when the column is empty or not valid JSON.
     */
    get ConfigurationObject(): IEntityRelationshipConfiguration | null {
        return this.Configuration;
    }

    /**
     * Parsed clone configuration for this relationship.
     * Specifies the policy (Deep, Reference, Skip), locked status, field rules, etc.
     * @see plans/record-cloning/README.md §4.2
     */
    get CloneConfig(): ICloneRelationshipPolicy | null {
        return this.ConfigurationObject?.Clone ?? null;
    }

    // virtual fields - returned by the database VIEW
    Entity: string = null 
    EntityBaseTable: string = null 
    EntityBaseView: string = null 
    RelatedEntity: string = null  
    RelatedEntityBaseTable: string = null 
    RelatedEntityBaseView: string = null 
    RelatedEntityCodeName: string = null
    RelatedEntityClassName: string = null
    RelatedEntityBaseTableCodeName: string = null
    DisplayUserViewName: string = null
    DisplayComponent: string = null

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}

/**
 * Metadata about an organic key defined on an entity — a set of fields that constitute
 * a natural identifier for cross-system matching (e.g., email, phone, SSN).
 * Maps to the MJ: Entity Organic Keys metadata entity.
 */
export class EntityOrganicKeyInfo extends BaseInfo {
    ID: string = null
    EntityID: string = null
    Name: string = null
    Description: string | null = null
    MatchFieldNames: string = null
    NormalizationStrategy: 'LowerCaseTrim' | 'Trim' | 'ExactMatch' | 'Custom' = 'LowerCaseTrim'
    CustomNormalizationExpression: string | null = null
    AutoCreateRelatedViewOnForm: boolean = false
    Sequence: number = 0
    Status: 'Active' | 'Disabled' = 'Active'
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    // virtual fields from the database view
    Entity: string = null

    private _RelatedEntities: EntityOrganicKeyRelatedEntityInfo[] = []  // case-violation-ok-legacy-back-compat: a class in the same hierarchy already declares the camelCase name — TypeScript rejects two declarations of one private property (TS2415)

    /**
     * Gets the related entities configured for this organic key.
     */
    get RelatedEntities(): EntityOrganicKeyRelatedEntityInfo[] {
        return this._RelatedEntities;
    }

    /**
     * Returns the match field names as a parsed array, trimmed.
     */
    get MatchFieldNamesArray(): string[] {
        return this.MatchFieldNames ? this.MatchFieldNames.split(',').map(f => f.trim()) : [];
    }

    constructor(initData: {EntityOrganicKeyRelatedEntities?: unknown[]; _RelatedEntities?: unknown[]; RelatedEntities?: unknown[]} & Record<string, unknown> = null) {
        super();
        if (initData) {
            this.copyInitData(initData);

            this._RelatedEntities = [];
            const re = initData.EntityOrganicKeyRelatedEntities || initData._RelatedEntities || initData.RelatedEntities;
            if (re && Array.isArray(re)) {
                // sort by sequence
                const sorted = [...re] as Record<string, unknown>[];
                sorted.sort((a, b) => {
                    const aSeq = (a.Sequence as number) ?? 999999;
                    const bSeq = (b.Sequence as number) ?? 999999;
                    return (aSeq - bSeq) || ordinalCompare(a.RelatedEntity as string, b.RelatedEntity as string) || ordinalCompare(a.ID as string, b.ID as string);
                });
                for (const item of sorted) {
                    this._RelatedEntities.push(new EntityOrganicKeyRelatedEntityInfo(item));
                }
            }
        }
    }

}

/**
 * Metadata about a related entity that should appear on a form when viewing a record,
 * matched via a parent organic key. Supports both direct field matching and transitive
 * matching via a SQL view/table.
 * Maps to the MJ: Entity Organic Key Related Entities metadata entity.
 */
export class EntityOrganicKeyRelatedEntityInfo extends BaseInfo {
    ID: string = null
    EntityOrganicKeyID: string = null
    RelatedEntityID: string = null

    // Direct match
    RelatedEntityFieldNames: string | null = null

    // Transitive match
    TransitiveObjectName: string | null = null
    TransitiveObjectMatchFieldNames: string | null = null
    TransitiveObjectOutputFieldName: string | null = null
    RelatedEntityJoinFieldName: string | null = null

    // Display
    DisplayName: string | null = null
    DisplayLocation: 'After Field Tabs' | 'Before Field Tabs' = 'After Field Tabs'
    DisplayComponentID: string | null = null
    DisplayComponentConfiguration: string | null = null
    Sequence: number = 0

    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    // virtual fields from the database view
    EntityOrganicKey: string = null
    RelatedEntity: string = null

    /**
     * Whether this is a direct match (vs transitive).
     */
    get IsDirectMatch(): boolean {
        return this.RelatedEntityFieldNames != null;
    }

    /**
     * Whether this is a transitive match via a SQL view/table.
     */
    get IsTransitiveMatch(): boolean {
        return this.TransitiveObjectName != null;
    }

    /**
     * Returns the related entity field names as a parsed array, trimmed.
     * Only meaningful for direct matches.
     */
    get RelatedEntityFieldNamesArray(): string[] {
        return this.RelatedEntityFieldNames ? this.RelatedEntityFieldNames.split(',').map(f => f.trim()) : [];
    }

    /**
     * Returns the transitive object match field names as a parsed array, trimmed.
     * Only meaningful for transitive matches.
     */
    get TransitiveObjectMatchFieldNamesArray(): string[] {
        return this.TransitiveObjectMatchFieldNames ? this.TransitiveObjectMatchFieldNames.split(',').map(f => f.trim()) : [];
    }

    constructor(initData: Record<string, unknown> = null) {
        super();
        if (initData) {
            this.copyInitData(initData);
        }
    }

}

/**
 * A unique index or unique constraint on an entity's base table, as a set of columns. CodeGen
 * keeps these in step with the database catalog; primary keys are not included (see
 * {@link EntityFieldInfo.IsPrimaryKey}).
 *
 * {@link EntityFieldInfo.IsUnique} is true only for a column that is a key on its own. A composite
 * key — for example Action Params' (ActionID, Name) — appears here and not on its columns.
 * Maps to the MJ: Entity Unique Keys metadata entity.
 */
export class EntityUniqueKeyInfo extends BaseInfo {
    ID: string = null
    EntityID: string = null
    /** Name of the unique index or constraint in the database. */
    Name: string = null
    /** Comma-separated key column names, in key order. Use {@link FieldNamesArray}. */
    FieldNames: string = null
    /** Predicate of a filtered (SQL Server) or partial (PostgreSQL) index; null when the key covers every row. */
    FilterDefinition: string | null = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    // virtual fields from the database view
    Entity: string = null

    /** The key's field names, in key order. */
    get FieldNamesArray(): string[] {
        return this.FieldNames ? this.FieldNames.split(',').map(f => f.trim()).filter(f => f.length > 0) : [];
    }

    /**
     * True when the key only applies to rows matching {@link FilterDefinition}. Such a key does not
     * make its columns unique across the whole table.
     */
    get IsFiltered(): boolean {
        return this.FilterDefinition != null && this.FilterDefinition.trim().length > 0;
    }

    constructor(initData: Record<string, unknown> = null) {
        super();
        if (initData) {
            this.copyInitData(initData);
        }
    }
}

/** Normalized cross-database index type (matches `EntityIndex.IndexType` CHECK constraint). */
export type EntityIndexType =
    | 'BTree'
    | 'Hash'
    | 'FullText'
    | 'Columnstore'
    | 'GIN'
    | 'GiST'
    | 'BRIN'
    | 'Spatial'
    | 'XML'
    | 'Other';

/** Origin of an entity index row (matches `EntityIndex.Source` CHECK constraint). */
export type EntityIndexSource = 'Database' | 'CodeGen' | 'DBAutoDoc';

/** Lifecycle status of an entity index row (matches `EntityIndex.Status` CHECK constraint). */
export type EntityIndexStatus = 'Active' | 'Proposed' | 'Rejected';

/** Role of a column/expression within an index (matches `EntityIndexField.Role` CHECK constraint). */
export type EntityIndexFieldRole = 'Key' | 'Include';

/** Sort direction of an index key field (matches `EntityIndexField.SortDirection` CHECK constraint). */
export type EntityIndexSortDirection = 'ASC' | 'DESC';

/**
 * One ordered column or expression entry belonging to an {@link EntityIndexInfo}.
 * Maps to the `MJ: Entity Index Fields` metadata entity.
 */
export class EntityIndexFieldInfo extends BaseInfo {
    ID: string = null;
    EntityIndexID: string = null;
    /** Foreign key to `MJ: Entity Fields`, or null when this key position is an expression. */
    EntityFieldID: string | null = null;
    /** Expression text when `EntityFieldID` is null (for example `lower(email)`). */
    Expression: string | null = null;
    /** 1-based ordinal position within the index (key parts first, then INCLUDE columns). */
    Sequence: number = 0;
    /** Whether this entry is a key column/expression or a non-key INCLUDE column. */
    Role: EntityIndexFieldRole = 'Key';
    /** Sort direction (`ASC` or `DESC`). INCLUDE columns default to `ASC`. */
    SortDirection: EntityIndexSortDirection = 'ASC';
    __mj_CreatedAt: Date = null;
    __mj_UpdatedAt: Date = null;

    // Virtual fields from vwEntityIndexFields
    EntityIndex: string | null = null;
    EntityField: string | null = null;

    /** True when this key position is an expression rather than a plain base-table column. */
    get IsExpression(): boolean {
        return this.EntityFieldID == null;
    }

    /** True when this entry is a key part (not an INCLUDE column). */
    get IsKey(): boolean {
        return this.Role === 'Key';
    }

    /** True when this entry is a non-key INCLUDE column. */
    get IsInclude(): boolean {
        return this.Role === 'Include';
    }

    constructor(initData: Record<string, unknown> | null = null) {
        super();
        if (initData) {
            this.copyInitData(initData);
        }
    }
}

/**
 * A database index (or advisor proposal) on an entity's base table.
 * CodeGen keeps `Active` rows in sync with the database catalog while preserving
 * `Proposed` and `Rejected` rows from advisors such as DBAutoDoc.
 * Maps to the `MJ: Entity Indices` metadata entity.
 */
export class EntityIndexInfo extends BaseInfo {
    ID: string = null;
    EntityID: string = null;
    Name: string = null;
    IndexType: EntityIndexType = 'BTree';
    NativeType: string = '';
    IsUnique: boolean = false;
    IsPrimaryKey: boolean = false;
    IsClustered: boolean = false;
    FilterDefinition: string | null = null;
    HasExpressions: boolean = false;
    Source: EntityIndexSource = 'Database';
    Status: EntityIndexStatus = 'Active';
    Description: string | null = null;
    __mj_CreatedAt: Date = null;
    __mj_UpdatedAt: Date = null;

    // Virtual field from vwEntityIndices
    Entity: string | null = null;

    private _fields: EntityIndexFieldInfo[] = [];

    private static readonly CHILD_INIT_KEYS: ReadonlySet<string> = new Set([
        'EntityIndexFields', '_Fields', 'Fields',
    ]);

    /** All key and INCLUDE entries of this index, sorted by `Sequence`. */
    get Fields(): EntityIndexFieldInfo[] {
        return this._fields;
    }

    /** Ordered key entries of this index (including expression key parts), sorted by `Sequence`. */
    get KeyFields(): EntityIndexFieldInfo[] {
        return this._fields.filter(f => f.Role === 'Key');
    }

    /** Ordered non-key INCLUDE entries of this index, sorted by `Sequence`. */
    get IncludeFields(): EntityIndexFieldInfo[] {
        return this._fields.filter(f => f.Role === 'Include');
    }

    /** True when the index has a non-empty filter/partial predicate. */
    get IsFiltered(): boolean {
        return this.FilterDefinition != null && this.FilterDefinition.trim().length > 0;
    }

    /** True when the index exists in the database (`Status === 'Active'`). */
    get IsActive(): boolean {
        return this.Status === 'Active';
    }

    constructor(initData: Record<string, unknown> | null = null) {
        super();
        if (initData) {
            this.copyInitData(initData, EntityIndexInfo.CHILD_INIT_KEYS);
            const rawFields = initData.EntityIndexFields || initData._Fields || initData.Fields;
            if (Array.isArray(rawFields)) {
                this._fields = rawFields
                    .map(item => item instanceof EntityIndexFieldInfo
                        ? item
                        : new EntityIndexFieldInfo(item as Record<string, unknown>))
                    .sort((a, b) => (a.Sequence - b.Sequence) || ordinalCompare(a.ID, b.ID));
            }
        }
    }
}

/**
 * Metadata describing a governed alternate SQL view on an entity that maintains 100% column
 * parity with the entity's canonical `BaseView` while applying a curated canonical filter
 * or join (for example, `Active` members or `Open` orders).
 *
 * Alternate base views can form a same-entity derivation hierarchy via {@link ParentID}
 * (for example, `ActiveAutoRenew` selecting from `vwActiveMembers`).
 *
 * Maps to the `MJ: Entity Alternate Base Views` metadata entity.
 */
export class EntityAlternateBaseViewInfo extends BaseInfo {
    ID: string = null;
    EntityID: string = null;
    ParentID: string | null = null;
    Name: string = null;
    DisplayName: string | null = null;
    Description: string = null;
    SchemaName: string | null = null;
    ViewName: string = null;
    CachePolicy: 'Default' | 'Bypass' = 'Default';
    Status: 'Active' | 'Deprecated' | 'Disabled' = 'Active';
    Sequence: number = 0;

    __mj_CreatedAt: Date = null;
    __mj_UpdatedAt: Date = null;

    // Virtual fields from vwEntityAlternateBaseViews
    Entity: string = null;
    Parent: string | null = null;
    RootParentID: string | null = null;

    private _entitySchemaName: string | null = null;
    // Named without matching `ParentView` / `ChildViews` getter names so `BaseInfo.toJSON()`
    // does not serialize parent<->child object references into a circular JSON graph.
    private _resolvedParentViewRef: EntityAlternateBaseViewInfo | undefined = undefined;
    private _resolvedChildViewsList: EntityAlternateBaseViewInfo[] = [];

    /**
     * The parent alternate base view on the same entity when {@link ParentID} is set,
     * or `undefined` for a top-level alternate base view.
     */
    get ParentView(): EntityAlternateBaseViewInfo | undefined {
        return this._resolvedParentViewRef;
    }

    /**
     * Direct child alternate base views on the same entity that derive from this view via {@link ParentID}.
     */
    get ChildViews(): EntityAlternateBaseViewInfo[] {
        return this._resolvedChildViewsList;
    }

    /**
     * Effective database schema name for this alternate base view: uses {@link SchemaName}
     * when explicitly populated, falling back to the parent entity's `SchemaName`.
     */
    get EffectiveSchemaName(): string {
        const explicit = this.SchemaName?.trim();
        if (explicit && explicit.length > 0) {
            return explicit;
        }
        return this._entitySchemaName ?? '';
    }

    /**
     * Human-friendly label for UI surfaces: returns {@link DisplayName} when set,
     * falling back to {@link Name}.
     */
    get EffectiveDisplayName(): string {
        const display = this.DisplayName?.trim();
        if (display && display.length > 0) {
            return display;
        }
        return this.Name;
    }

    /**
     * True when this alternate base view (and every ancestor in its {@link ParentView} chain)
     * has `Status` equal to `'Active'` or `'Deprecated'`. Disabled views (or views derived
     * from a disabled or missing ancestor) return `false`.
     */
    get IsUsable(): boolean {
        return this.checkIsUsable(new Set<string>());
    }

    private checkIsUsable(visited: Set<string>): boolean {
        if (this.Status !== 'Active' && this.Status !== 'Deprecated') {
            return false;
        }
        if (!this.ParentID) {
            return true;
        }
        if (!this._resolvedParentViewRef) {
            return false; // ParentID is set but parent view was not found on the entity
        }
        const key = NormalizeUUID(this.ID);
        if (key && visited.has(key)) {
            return false; // Defensive cycle guard
        }
        if (key) {
            visited.add(key);
        }
        return this._resolvedParentViewRef.checkIsUsable(visited);
    }

    /**
     * True when this view (or any ancestor in its {@link ParentView} chain) has
     * `Status === 'Deprecated'`. Deprecated alternate base views remain usable at runtime
     * so existing views and queries do not break, but emit a deprecation warning.
     */
    get IsDeprecated(): boolean {
        return this.checkIsDeprecated(new Set<string>());
    }

    private checkIsDeprecated(visited: Set<string>): boolean {
        if (this.Status === 'Deprecated') {
            return true;
        }
        if (!this._resolvedParentViewRef) {
            return false;
        }
        const key = NormalizeUUID(this.ID);
        if (key && visited.has(key)) {
            return false;
        }
        if (key) {
            visited.add(key);
        }
        return this._resolvedParentViewRef.checkIsDeprecated(visited);
    }

    /**
     * True when `CachePolicy === 'Bypass'` on this view or any ancestor in its {@link ParentView}
     * chain, instructing `ProviderBase` to skip local/server result caching for reads through
     * this alternate base view (used when the view reads the clock or joins other tables whose
     * updates do not fire `BaseEntity` events on this entity).
     */
    get IsBypassCache(): boolean {
        return this.checkIsBypassCache(new Set<string>());
    }

    private checkIsBypassCache(visited: Set<string>): boolean {
        if (this.CachePolicy === 'Bypass') {
            return true;
        }
        if (!this._resolvedParentViewRef) {
            return false;
        }
        const key = NormalizeUUID(this.ID);
        if (key && visited.has(key)) {
            return false;
        }
        if (key) {
            visited.add(key);
        }
        return this._resolvedParentViewRef.checkIsBypassCache(visited);
    }

    /**
     * Links `ParentView` and `ChildViews` references across the alternate base views belonging
     * to a single entity and stamps the owning entity's `SchemaName` fallback.
     */
    public static LinkHierarchy(views: EntityAlternateBaseViewInfo[], entitySchemaName?: string | null): void {
        const byId = new Map<string, EntityAlternateBaseViewInfo>();
        for (const v of views) {
            if (entitySchemaName !== undefined) {
                v._entitySchemaName = entitySchemaName;
            }
            v._resolvedParentViewRef = undefined;
            v._resolvedChildViewsList = [];
            if (v.ID) {
                byId.set(NormalizeUUID(v.ID), v);
            }
        }
        for (const v of views) {
            if (v.ParentID && !UUIDsEqual(v.ParentID, v.ID)) {
                const parent = byId.get(NormalizeUUID(v.ParentID));
                if (parent) {
                    v._resolvedParentViewRef = parent;
                    parent._resolvedChildViewsList.push(v);
                }
            }
        }
    }

    constructor(initData: Record<string, unknown> = null, entitySchemaName?: string | null) {
        super();
        if (entitySchemaName !== undefined) {
            this._entitySchemaName = entitySchemaName;
        }
        if (initData) {
            this.copyInitData(initData);
        }
    }
}


export const EntityPermissionType = {
    Read: 'Read',
    Create: 'Create',
    Update: 'Update',
    Delete: 'Delete',
} as const;

export type EntityPermissionType = typeof EntityPermissionType[keyof typeof EntityPermissionType];

/**
 * Distinguishes an additive grant from an explicit refusal on an EntityPermission row.
 * A matching Deny row overrides any Allow rows for the same action across all of the
 * user's roles. Default is 'Allow' to preserve backwards compatibility for rows
 * created before the Type column existed.
 */
export const EntityPermissionEffect = {
    Allow: 'Allow',
    Deny: 'Deny',
} as const;

export type EntityPermissionEffect = typeof EntityPermissionEffect[keyof typeof EntityPermissionEffect];


export class EntityUserPermissionInfo {
    ID: string = null

    Entity: EntityInfo;
    User: UserInfo;
    CanCreate: boolean;
    CanRead: boolean;
    CanUpdate: boolean;
    CanDelete: boolean;   
}

/**
 * Security settings for each entity.
 * Controls which roles can perform create, read, update, and delete operations.
 */
export class EntityPermissionInfo extends BaseInfo{
    ID: string = null

    EntityID: string = null
    RoleID: string = null
    /**
     * Allow (default) or Deny. Deny rows override matching Allow rows for the same action
     * during `EntityInfo.GetUserPermisions()` aggregation. Added in Phase 2b of the unified
     * permissions architecture; defaults to 'Allow' for backwards compatibility with rows
     * materialized before the column existed.
     */
    Type: string = 'Allow'

    private _isDenyCache: boolean = false;
    private _isDenySource: string | null | undefined = undefined;
    private _normalizedRoleIdCache: string | null = null;
    private _normalizedRoleIdSource: string | null | undefined = undefined;

    /**
     * True when this row is a Deny row (`Type = 'Deny'`, compared case- and whitespace-insensitively;
     * a null/blank Type — rows created before the column existed — is Allow). On a Deny row a set
     * `Can*` flag means "deny that operation", so nothing that reads a `Can*` flag as a GRANT may
     * look at a Deny row: `GetUserPermisions` subtracts these, and the RLS readers skip them.
     */
    public get IsDeny(): boolean {
        if (this._isDenySource !== this.Type) {
            this._isDenySource = this.Type;
            this._isDenyCache = (this.Type || 'Allow').trim().toLowerCase() === 'deny';
        }
        return this._isDenyCache;
    }

    /**
     * Trimmed, lowercased `RoleID` cached against the current `RoleID` value so hot permission
     * and RLS checks avoid per-call string allocations.
     */
    public get NormalizedRoleID(): string | null {
        if (this._normalizedRoleIdSource !== this.RoleID) {
            this._normalizedRoleIdSource = this.RoleID;
            this._normalizedRoleIdCache = this.RoleID ? this.RoleID.trim().toLowerCase() : null;
        }
        return this._normalizedRoleIdCache;
    }
    CanCreate: boolean = null
    CanRead: boolean = null
    CanUpdate: boolean = null
    CanDelete: boolean = null
    ReadRLSFilterID: string = null
    CreateRLSFilterID: string = null
    UpdateRLSFilterID: string = null
    DeleteRLSFilterID: string = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    // virtual fields - returned by the database VIEW
    Entity: string = null
    Role: string = null
    RoleSQLName: string = null
    ReadRLSFilter: string = null
    CreateRLSFilter: string = null
    UpdateRLSFilter: string = null
    DeleteRLSFilter: string = null

    get CreateRLSFilterObject(): RowLevelSecurityFilterInfo {
        return this.RLSFilter(EntityPermissionType.Create)
    }
    get ReadRLSFilterObject(): RowLevelSecurityFilterInfo {
        return this.RLSFilter(EntityPermissionType.Read)
    }
    get UpdateRLSFilterObject(): RowLevelSecurityFilterInfo {
        return this.RLSFilter(EntityPermissionType.Update)
    }
    get DeleteRLSFilterObject(): RowLevelSecurityFilterInfo {
        return this.RLSFilter(EntityPermissionType.Delete)
    }

    public RLSFilter(type: EntityPermissionType): RowLevelSecurityFilterInfo {
        let fID: string = "";

        switch (type) {
            case EntityPermissionType.Read:
                fID = this.ReadRLSFilterID;
                break;
            case EntityPermissionType.Create:
                fID = this.CreateRLSFilterID;
                break;
            case EntityPermissionType.Update:
                fID = this.UpdateRLSFilterID;
                break;
            case EntityPermissionType.Delete:
                fID = this.DeleteRLSFilterID;
                break;
        }
        if (fID && fID.length > 0) 
            return MetadataProviderFor(this)?.RowLevelSecurityFilters?.find(f => UUIDsEqual(f.ID, fID));
    }

    /**
     * @param initData - the raw permission row
     * @param md - the provider that owns this metadata; RLS filters resolve through it (see {@link BaseInfo.OwningProvider})
     */
    constructor (initData: any, md?: IMetadataProvider) {
        super();
        this.SetOwningProvider(md);
        this.copyInitData(initData);
    }
}

/**
 * The three states a single field-level permission verb can hold, modelled on SQL Server's
 * posture:
 *
 * - `No Access` — neutral, and the default. Grants nothing and blocks nothing; another role's
 *   Allow still wins.
 * - `Allow` — grants the action for this role.
 * - `Deny` — trumps everything. One Deny across any of the user's roles wins no matter how
 *   many Allows sit beside it.
 */
export const FieldPermissionAccess = {
    Allow: 'Allow',
    Deny: 'Deny',
    NoAccess: 'No Access',
} as const;

export type FieldPermissionAccess = typeof FieldPermissionAccess[keyof typeof FieldPermissionAccess];

/**
 * The three trinary verbs of a single field-permission rule, on their own.
 *
 * Both `EntityFieldPermissionInfo` (metadata) and the generated `MJ: Entity Field Permissions`
 * entity satisfy this structurally, so callers can ask about a stored rule or a prospective one
 * without converting between the two.
 */
export type FieldPermissionRuleVerbs = {
    ReadAccess: FieldPermissionAccess;
    UpdateAccess: FieldPermissionAccess;
    CreateAccess: FieldPermissionAccess;
};

/**
 * A field-permission rule together with the role it binds to — the minimum
 * {@link EntityFieldInfo.AggregateFieldRulesForUser} needs to decide whether a rule applies.
 *
 * Structurally satisfied by `EntityFieldPermissionInfo` (metadata) and by the generated
 * `MJ: Entity Field Permissions` entity alike, so a caller can aggregate stored rules, prospective
 * ones, or a mix of both.
 */
export type FieldPermissionRuleForRole = FieldPermissionRuleVerbs & {
    RoleID: string;
};

/**
 * The transport-only key carrying the server's authoritative answer to "which fields on this
 * entity may the caller of THIS request read".
 *
 * **Why it lists READABLE fields rather than denied ones.** The two carry the same information
 * only while the client already holds the full permission matrix, which it does today — the
 * `MJ_Metadata` dataset ships `MJ: Entity Fields` and `MJ: Entity Field Permissions` unfiltered.
 * That is scheduled to change (MJ issue #3485, metadata filtering for restricted users), and a
 * payload that named DENIED fields would hand back exactly what such filtering exists to withhold:
 * the names of columns you are not allowed to know about. A readable list names only fields the
 * caller may already see, so it discloses nothing under any filtering design.
 *
 * **Why it is needed at all.** The server omits denied fields from the response object, but
 * GraphQL emits every SELECTED field regardless — so a denied field the client asked for arrives
 * as an explicit `null`, indistinguishable from a genuine one. The client cannot settle that from
 * its own metadata: in the window after a permission change (and permanently, once metadata is
 * filtered) the client's copy disagrees with the server's. This key is the server stating it
 * in-band, for the request that actually ran.
 *
 * Suffixed `___` following the established transport-only convention (`OldValues___`,
 * `RestoreContext___`) so it cannot collide with a real column name.
 */
export const ReadableFieldsTransportKey = 'ReadableFields___';

/**
 * True when a rule takes access AWAY rather than granting or abstaining.
 *
 * `Deny` is the only restricting value *within a single rule*. `No Access` is the aggregation's
 * identity element: it can leave a role without access, but it can never remove access one of the
 * user's other roles granted.
 *
 * **This answers a question about one rule, not about a change.** Whether a CHANGE restricts a
 * user is a property of the aggregate across every role they hold — setting each of a user's roles
 * to `No Access` in turn writes no `Deny` anywhere and still ends with the field denied. So this
 * is sound for an INSERT, which can only add rules and therefore cannot remove an existing
 * `Allow`, and is NOT sufficient for an edit or a delete. Those must project the resulting rule
 * set and aggregate it — see {@link EntityFieldInfo.AggregateFieldRulesForUser}.
 */
export function IsRestrictingFieldRule(rule: FieldPermissionRuleVerbs | null | undefined): boolean {
    return isDenyAccess(rule?.ReadAccess) || isDenyAccess(rule?.UpdateAccess) || isDenyAccess(rule?.CreateAccess);
}

/**
 * Whether one Access value means `Deny`, compared the way the aggregation compares: ignoring case
 * and surrounding whitespace. The column's CHECK constraint runs under a case-insensitive
 * collation, so `'deny'` stores, and the aggregation enforces it as a Deny; a strict `===` here
 * would call that same rule harmless.
 */
function isDenyAccess(access: string | null | undefined): boolean {
    return (access ?? '').trim().toLowerCase() === 'deny';
}

/**
 * The single wording for "you cannot use this field", modelled on SQL Server's posture of never
 * disclosing whether an object is missing or merely inaccessible.
 *
 * Naming the field is safe — the caller supplied it, so it tells them nothing they did not
 * already know. Naming the REASON is not: confirming "this field exists and is restricted"
 * turns any predicate into an oracle for probing which columns a deployment considers
 * sensitive. The ambiguity also stays correct after
 * [#3485](https://github.com/MemberJunction/MJ/issues/3485) tiers metadata and restricted fields
 * stop shipping to clients at all, at which point "does not exist" becomes literally true from
 * the client's vantage point.
 *
 * Lives here rather than on `ProviderBase` so the write path in `BaseEntity` can reach it
 * without importing the provider layer, which imports `BaseEntity` in turn.
 */
export function FieldSecurityDenialMessage(fieldName: string, entityName: string): string {
    return `Field '${fieldName}' does not exist on entity '${entityName}' or you do not have access to it.`;
}

/**
 * The wording for "you may not WRITE this field" — used only when the caller can READ it.
 *
 * Naming the reason here discloses nothing. The caller can see the field and its values, so
 * both facts the ambiguous wording withholds — that the column exists, and that it is
 * restricted for them — are already theirs. All this adds is *which* permission is missing,
 * which they would learn by trying anyway.
 *
 * The two justifications behind {@link FieldSecurityDenialMessage} do not reach this case:
 * predicate probing is a question about columns the caller cannot READ, and the
 * [#3485](https://github.com/MemberJunction/MJ/issues/3485) argument — that "does not exist"
 * becomes literally true once restricted fields stop shipping to clients — is false for a
 * readable field, which keeps shipping. Ambiguity there does not age into truth; it just tells
 * someone that a field they are looking at might not exist.
 *
 * A field the caller cannot read must still use the ambiguous wording. That is not hypothetical:
 * `SetMany` deliberately skips the readability assertion (it is the hydration and resolver-apply
 * path), so server-side code can dirty a read-denied field and reach the update gate.
 */
export function FieldSecurityWriteDenialMessage(fieldName: string, entityName: string): string {
    return `You do not have permission to update field '${fieldName}' on entity '${entityName}'.`;
}

/**
 * The error thrown when field-level security refuses a request — a caller-authored predicate
 * naming an unreadable field, a typed accessor touching one, or a save modifying a field the
 * caller may not write.
 *
 * A DISTINCT class because its message is the one security rejection that is deliberately safe
 * to show a caller: both {@link FieldSecurityDenialMessage} and
 * {@link FieldSecurityWriteDenialMessage} were designed for exactly that surface and disclose
 * nothing (see their docs). Transport layers that rightly swallow arbitrary resolver errors
 * (whose messages can carry SQL text or internal state) recognize this one and let it through,
 * so the intended wording reaches the wire instead of degenerating into a generic transport
 * error.
 *
 * Recognize it by `name === FieldSecurityError.ErrorName` rather than `instanceof` where
 * bundling might duplicate the class.
 */
export class FieldSecurityError extends Error {
    public static readonly ErrorName = 'FieldSecurityError';
    /**
     * Defaults to the ambiguous wording, which is correct for every READ denial. Pass `message`
     * only through a named factory such as {@link FieldSecurityError.WriteDenial}, so the choice
     * of wording is always a deliberate, reviewable decision rather than an inline string.
     */
    constructor(fieldName: string, entityName: string, message?: string) {
        super(message ?? FieldSecurityDenialMessage(fieldName, entityName));
        this.name = FieldSecurityError.ErrorName;
    }

    /**
     * A write refusal on a field the caller CAN read — names the missing permission instead of
     * hiding behind "or it does not exist", which would be actively misleading about a field
     * whose values they are looking at. Callers must confirm readability first; see
     * {@link FieldSecurityWriteDenialMessage}.
     */
    public static WriteDenial(fieldName: string, entityName: string): FieldSecurityError {
        return new FieldSecurityError(fieldName, entityName, FieldSecurityWriteDenialMessage(fieldName, entityName));
    }
}

/**
 * Key that marks a refusal whose message is written for the client: a field-security refusal or
 * a read-permission refusal. It marks the thrown error or the failed view result (or cache-check
 * item) that carries it, so a transport that replaces failure messages with a fixed one can let
 * it through. A symbol key is never serialized and cannot be produced by database text; it is
 * enumerable so an object spread keeps it.
 */
export const ClientSafeRefusalKey: unique symbol = Symbol.for('MemberJunction.ClientSafeRefusal');

/** Marks `target` (an error, a failed result or a cache-check item) as a client-safe refusal and returns it. */
export function MarkClientSafeRefusal<T extends object>(target: T): T {
    (target as Record<symbol, unknown>)[ClientSafeRefusalKey] = true;
    return target;
}

/** True when `target` was marked by {@link MarkClientSafeRefusal}. */
export function IsClientSafeRefusal(target: unknown): boolean {
    return typeof target === 'object' && target !== null && (target as Record<symbol, unknown>)[ClientSafeRefusalKey] === true;
}

/**
 * Field-level (column-level) security settings. Maps an entity FIELD to a role, carrying three
 * independent trinary verbs — Read, Update and Create. One row per (field, role).
 *
 * These rows are only consulted when the parent entity has
 * {@link EntityInfo.EnableFieldLevelSecurity} set. Aggregation across the roles a user holds,
 * per verb: `effective = (any matching row Allows) AND NOT (any matching row Denies)`. See
 * {@link EntityFieldInfo.GetUserFieldPermissions}.
 */
export class EntityFieldPermissionInfo extends BaseInfo {
    ID: string = null

    EntityFieldID: string = null
    RoleID: string = null
    /**
     * Whether this role may READ the field's values. The aggregation normalizes defensively and
     * treats anything unrecognized as `No Access`, so a bad value off the wire fails closed
     * rather than granting.
     */
    ReadAccess: FieldPermissionAccess = FieldPermissionAccess.NoAccess
    /**
     * Whether this role may modify the field's value on an EXISTING record.
     *
     * Requires {@link ReadAccess} = Allow — a field a user cannot see is one they cannot
     * change. Enforced per row by a CHECK constraint, and again after aggregation because the
     * constraint cannot see across roles.
     */
    UpdateAccess: FieldPermissionAccess = FieldPermissionAccess.NoAccess
    /**
     * Whether this role may supply the field's value when INSERTing a record. Requires
     * {@link ReadAccess} = Allow, on the same two-layer basis as {@link UpdateAccess}.
     *
     * A user who may not create a field does not get an error — the supplied value is dropped
     * and the column takes its default, matching the read path where a denied field is simply
     * absent.
     */
    CreateAccess: FieldPermissionAccess = FieldPermissionAccess.NoAccess
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    // virtual fields - returned by the database VIEW
    EntityField: string = null
    Role: string = null

    /**
     * @param initData raw metadata row off the wire. `BaseInfo.copyInitData` only ever reads
     * `Object.keys()` off it, so a plain record is wide enough.
     */
    constructor (initData: Record<string, unknown> | null = null) {
        super();
        this.copyInitData(initData);
    }
}

/**
 * The effective field-level access a specific user has to a specific field, after trinary
 * aggregation across all of the roles that user holds.
 *
 * Narrower than {@link EntityUserPermissionInfo}: Delete has no field-level meaning — you
 * delete rows, not columns.
 *
 * The three flags are not independent on the way out. Read is required for Update and Create,
 * so a `false` CanRead always arrives with `false` CanUpdate and CanCreate.
 */
export type EntityFieldUserPermissionInfo = {
    CanRead: boolean;
    CanUpdate: boolean;
    CanCreate: boolean;
};

export const EntityFieldTSType = {
    String: 'string',
    Number: 'number',
    Date: 'Date',
    Boolean: 'boolean',
} as const;

export type EntityFieldTSType = typeof EntityFieldTSType[keyof typeof EntityFieldTSType];

export const EntityFieldGraphQLType = {
    Int: 'Int',
    Float: 'Float',
    String: 'String',
    Boolean: 'Boolean',
    Timestamp: 'Timestamp',
} as const;

export type EntityFieldGraphQLType = typeof EntityFieldGraphQLType[keyof typeof EntityFieldGraphQLType];


export const EntityFieldValueListType = {
    None: 'None',
    List: 'List',
    ListOrUserEntry: 'ListOrUserEntry',
} as const;

export type EntityFieldValueListType = typeof EntityFieldValueListType[keyof typeof EntityFieldValueListType];


/**
 * Configuration for joining additional fields from a related entity into the base view.
 */
export interface RelatedEntityJoinFieldConfig {
    /**
     * Controls how this config interacts with default NameField behavior.
     * - "extend": Include the default NameField PLUS the specified fields (default)
     * - "override": ONLY include the specified fields, ignore NameField
     * - "disable": Don't join ANY fields from this related entity
     */
    mode?: 'extend' | 'override' | 'disable';

    /**
     * Fields to join from the related entity.
     * Ignored when mode is 'disable'.
     */
    fields?: RelatedEntityJoinField[];
}

/**
 * Individual field configuration for a related entity join.
 */
export interface RelatedEntityJoinField {
    /**
     * Name of the field on the related entity to join.
     */
    field: string;

    /**
     * Optional custom alias for the column in the view.
     * If not provided, auto-generated by the code generation process.
     */
    alias?: string;
}


/**
 * Defines allowed values for entity fields with value lists.
 * Supports dropdowns, validations, and data integrity constraints.
 */
export class EntityFieldValueInfo extends BaseInfo {
    ID: string = null

    EntityFieldID: string = null // EntityFieldID is a uniqueidentifier column
    Sequence: number = null
    Value: string = null
    Code: string = null
    Description: string = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }

    /**
     * Returns a plain object suitable for JSON serialization.
     * Called automatically by JSON.stringify().
     */
    toJSON(): { Value: string; Code: string; Description?: string } {
        return {
            Value: this.Value,
            Code: this.Code,
            Description: this.Description ?? undefined,
        };
    }
}

export const GeneratedFormSectionType = {
    Top: 'Top',
    Details: 'Details',
    Category: 'Category',
} as const;

export type GeneratedFormSectionType = typeof GeneratedFormSectionType[keyof typeof GeneratedFormSectionType];

/** Child lists accepted by EntityFieldInfo and preserved when a deferred field is serialized. */
const entityFieldChildKeys: ReadonlySet<string> = new Set([
    'EntityFieldValues', '_EntityFieldValues',
    'EntityFieldPermissions', '_FieldPermissions', 'FieldPermissions',
]);

/**
 * Field information within an entity - object models data from the Entity Fields entity in the metadata
 */
/**
 * List of all fields within each entity with metadata about each field.
 * Includes data types, relationships, defaults, and UI display preferences.
 */
export class EntityFieldInfo extends BaseInfo {
    ID: string = null

    /**
     * Foreign key to the Entities entity.
     */
    EntityID: string = null
    /**
     * The sequence of the field within the entity, typically the intended display order
     */
    Sequence: number = null 
    Name: string = null 
    /**
     * Optional property that provides the display name for the field, if null, use the Name property.
     * The DisplayNameOrName() method is a helper function that does this for you with a single method call.
     */
    DisplayName: string = null 
    Description: string = null 
    /**
     * Whether CodeGen automatically updates Description from the underlying schema object.
     */
    AutoUpdateDescription: boolean = true
    /**
     * Whether CodeGen automatically updates UserSearchPredicateAPI from schema heuristics.
     */
    AutoUpdateUserSearchPredicate: boolean = true
    /**
     * Whether CodeGen automatically updates FullTextSearchEnabled from schema indexes.
     */
    AutoUpdateFullTextSearch: boolean = true 
    /**
     * If true, the field is the primary key for the entity. There must be one primary key field per entity.
     */
    IsPrimaryKey: boolean = null
    /**
     * Indicates this field is a soft primary key (metadata-defined, not a database constraint).
     * The view ORs this with IsPrimaryKey, so existing code checking IsPrimaryKey works automatically.
     */
    IsSoftPrimaryKey: boolean = null
    /**
     * Indicates this field is a soft foreign key (metadata-defined, not a database constraint).
     * When set to 1, RelatedEntityID and RelatedEntityFieldName are preserved and not overwritten by CodeGen schema sync.
     */
    IsSoftForeignKey: boolean = null
    /**
     * True only when this column alone is a key: the sole key column of an unfiltered unique index or
     * unique constraint, or the sole column of the primary key. Columns of a composite unique key, of a
     * composite primary key, or of a filtered (partial) unique index are false; unique keys are
     * recorded as column sets in {@link EntityInfo.UniqueKeySets}.
     */
    IsUnique: boolean = null
    Category: string = null
    Type: string = null
    Length: number = null 
    Precision: number = null 
    Scale: number = null 
    AllowsNull: boolean = null
    DefaultValue: string = null
    AutoIncrement: boolean = null
    ValueListType: string = null
    /**
     * Runtime domain for {@link ExtendedType}. Same array as {@link EntityFieldExtendedTypes}.
     */
    static readonly ExtendedTypes: readonly EntityFieldExtendedType[] = EntityFieldExtendedTypes
    ExtendedType: EntityFieldExtendedType | null = null
    DefaultInView: boolean = null 
    ViewCellTemplate: string = null
    DefaultColumnWidth: number = null 
    AllowUpdateAPI: boolean = null
    AllowUpdateInView: boolean = null
    IncludeInUserSearchAPI: boolean = null
    FullTextSearchEnabled: boolean = false
    UserSearchParamFormatAPI: string = null
    /**
     * Search predicate controlling how user-search queries match against this field
     * in the LIKE-based search path used when the entity does not have FullTextSearchEnabled.
     * Valid values: 'BeginsWith' | 'Contains' | 'EndsWith' | 'Exact'. Default 'Contains'.
     * Honored by GenericDatabaseProvider.createViewUserSearchSQL.
     */
    UserSearchPredicateAPI: string = null
    IncludeInGeneratedForm: boolean = null
    GeneratedFormSection: string = null
    IsVirtual: boolean = null
    /**
     * When true, this field is a SQL Server computed column or PostgreSQL generated column —
     * physically present in the base table but read-only at the SQL layer. Distinct from
     * IsVirtual, which is also set to 1 for these fields (because they are read-only at the
     * API layer) but is additionally set for view-only columns that don't exist in the base
     * table at all (e.g., joined name lookups in the base view). Use the combination to
     * disambiguate:
     *   IsVirtual=0, IsComputed=0 → regular base-table column (writable)
     *   IsVirtual=1, IsComputed=0 → view-only column (no physical storage)
     *   IsVirtual=1, IsComputed=1 → computed/generated column (physical, read-only in SQL)
     * Only relevant downstream consumer that branches on this is base-view JOIN target
     * selection in CodeGen — when an FK's related Name Field is IsComputed=1, the join
     * targets the related entity's base table (not its view).
     */
    IsComputed: boolean = null
    IsNameField: boolean = null
    RelatedEntityID: string = null
    RelatedEntityFieldName: string = null
    IncludeRelatedEntityNameFieldInBaseView: boolean = null
    RelatedEntityNameFieldMap: string = null
    /**
     * JSON configuration for additional fields to join from the related entity.
     * Parsed from the RelatedEntityJoinFields column.
     */
    RelatedEntityJoinFields: string = null
    /**
     * Optional JSON policy object declaring this foreign-key field as a first-class
     * **embedded record** — a 1:1 peer that loads, validates and persists as one
     * unit with its owner. Shape is `IEmbeddedRecordConfig` (`OnClear`, `LoadNested`).
     *
     * `RelatedEntityID` and this field's `Name` are the join; they are deliberately
     * not repeated inside the JSON. `AllowsNull` on this same field decides whether
     * `GetEntityObject` provisions the object (required FK) or the caller uses
     * `{FieldName}_EnsureObject()` (nullable FK).
     *
     * `null` (the default, and every pre-feature row) means the field is an ordinary
     * FK: nothing is generated and nothing is constructed at `GetEntityObject` time.
     *
     * @see packages/MJCore/docs/embedded-records.md
     */
    EmbeddedRecord: string = null
    /**
     * The name of the TypeScript interface/type for this JSON field.
     * When set, CodeGen will emit a strongly-typed getter/setter using this type
     * instead of the default string getter/setter.
     */
    JSONType: string = null;
    /**
     * If true, the field holds a JSON array of JSONType items.
     * The getter returns JSONType[] | null and the setter accepts JSONType[] | null.
     */
    JSONTypeIsArray: boolean = false;
    /**
     * Raw TypeScript code emitted by CodeGen above the entity class definition.
     * Typically contains the interface/type definition referenced by JSONType.
     * Can include imports, multiple types, or any valid TypeScript.
     */
    JSONTypeDefinition: string = null;

    /**
     * Raw string representation of Configuration from metadata.
     */
    protected _configuration: string = null;
    private _configurationObject: IEntityFieldConfiguration | null | undefined = undefined;

    /**
     * Optional JSON configuration bag (shape = {@link IEntityFieldConfiguration}).
     * Defines field-level configurations such as Hierarchy options (IsHierarchy, MaxDepth).
     * Parsed lazily on first access and cached using {@link SafeJSONParse}.
     */
    get Configuration(): IEntityFieldConfiguration | null {
        if (this._configurationObject === undefined) {
            this._configurationObject = this._configuration ? SafeJSONParse<IEntityFieldConfiguration>(this._configuration, false) : null;
        }
        return this._configurationObject;
    }
    set Configuration(value: string | IEntityFieldConfiguration | null) {
        if (typeof value === 'string') {
            this._configuration = value;
            this._configurationObject = undefined;
        } else if (value && typeof value === 'object') {
            this._configurationObject = value;
            this._configuration = JSON.stringify(value);
        } else {
            this._configuration = null;
            this._configurationObject = null;
        }
    }

    /**
     * Parsed {@link Configuration}. Null when the column is empty or not valid JSON.
     */
    get ConfigurationObject(): IEntityFieldConfiguration | null {
        return this.Configuration;
    }

    /**
     * Parsed clone configuration for this field.
     * Specifies copy/reset/remap/suffix policy, value transformations, JSON remaps, etc.
     * @see plans/record-cloning/README.md §4.3
     */
    get CloneConfig(): IEntityFieldCloneConfiguration | null {
        return this.ConfigurationObject?.Clone ?? null;
    }

    /**
     * Returns true if this field is explicitly configured as an intentional recursive tree hierarchy.
     */
    get IsHierarchy(): boolean {
        return this.ConfigurationObject?.Hierarchy?.IsHierarchy === true;
    }

    /**
     * Maximum recursion depth configured for this hierarchy field (defaults to 100).
     */
    get HierarchyMaxDepth(): number {
        return this.ConfigurationObject?.Hierarchy?.MaxDepth ?? 100;
    }

    RelatedEntityDisplayType: 'Search' | 'Dropdown' = null

    /**
    * * Field Name: RelatedEntityFilter
    * * SQL Data Type: nvarchar(MAX)
    * * Description: Optional SQL WHERE fragment applied to every lookup on this foreign key
    *   (e.g. `Status = 'Active'`), AND-ed with whatever the user types. Scopes a picker from
    *   metadata rather than from every form template that renders the field. Authored, not
    *   derived from the catalog.
    */
    RelatedEntityFilter: string = null

    /**
    * * Field Name: RelatedEntityOrderBy
    * * SQL Data Type: nvarchar(500)
    * * Description: Optional ORDER BY fragment for the empty-query browse list on this foreign
    *   key. Defaults to the related entity's name field.
    */
    RelatedEntityOrderBy: string = null

    EntityIDFieldName: string = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    /**
    * * Field Name: ScopeDefault
    * * Display Name: Scope Default
    * * SQL Data Type: nvarchar(100)
    * * Description: A comma-delimited string indicating the default scope for field visibility. Options include Users, Admins, AI, and All. Defaults to All when NULL. This is used for a simple method of filtering field defaults for visibility, not security enforcement.
    */
    ScopeDefault: string | null = null; 

    /**
    * * Field Name: AutoUpdateRelatedEntityInfo
    * * Display Name: Auto Update Related Entity Info
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: Indicates whether the related entity information should be automatically updated from the database schema. When set to 0, relationships not part of the database schema can be manually defined at the application and AI agent level. Defaults to 1.
    */
    AutoUpdateRelatedEntityInfo: boolean = true 

    /**
    * * Field Name: ValuesToPackWithSchema
    * * Display Name: Values To Pack With Schema
    * * SQL Data Type: nvarchar(10)
    * * Default Value: Auto
    * * Value List Type: List
    * * Possible Values 
    *   * Auto
    *   * None
    *   * All
    * * Description: Determines whether values for the field should be included when the schema is packed. Options: Auto (include manually set or auto-derived values), None (exclude all values), All (include all distinct values from the table). Defaults to Auto.
    */
    ValuesToPackWithSchema: 'Auto' | 'None' | 'All' = 'Auto';

    /**
     * * Field Name: GeneratedValidationFunctionName
     * * Display Name: Generated Validation Function Name
     * * SQL Data Type: nvarchar(255)
     * * Default Value: null
     * * Description: Contains the name of the generated field validation function, if it exists, null otherwise.
     */
    GeneratedValidationFunctionName: string | null = null;

    /**
     * * Field Name: GeneratedValidationFunctionDescription
     * * Display Name: Generated Validation Function Description
     * * SQL Data Type: nvarchar(max)
     * * Default Value: null
     * * Description: Contains a description for business users of what the validation function for this field does, if it exists.
     */
    GeneratedValidationFunctionDescription: string | null = null;

    /**
     * * Field Name: GeneratedValidationFunctionCode
     * * Display Name: Generated Validation Function Code
     * * SQL Data Type: nvarchar(max)
     * * Default Value: null
     * * Description: Contains the generated code for the field validation function, if it exists, null otherwise.
     */
    GeneratedValidationFunctionCode: string | null = null;

    /**
     * * Field Name: GeneratedValidationFunctionCheckConstraint
     * * Display Name: Generated Validation Function Check Constraint
     * * SQL Data Type: nvarchar(max)
     * * Default Value: null
     * * Description: If a generated validation function was generated previously, this stores the text from the source CHECK constraint in the database. This is stored so that regeneration of the validation function will only occur when the source CHECK constraint changes.
     */
    GeneratedValidationFunctionCheckConstraint: string | null = null;


    /**
    * * Field Name: Status
    * * Display Name: Status
    * * SQL Data Type: nvarchar(25)
    * * Default Value: Active
    * * Value List Type: List
    * * Possible Values
    *   * Active
    *   * Deprecated
    *   * Disabled
    * * Description: Current status of the entity field - Active fields are available for use, Deprecated fields are discouraged but still functional, Disabled fields are not available for use
    */
    Status: 'Active' | 'Deprecated' | 'Disabled' = 'Active';

    /**
    * * Field Name: CodeType
    * * Display Name: Code Type
    * * SQL Data Type: nvarchar(50)
    * * Default Value: null
    * * Value List Type: List
    * * Possible Values: CSS, HTML, JavaScript, Other, SQL, TypeScript
    * * Description: The type of code associated with this field. Only used when the ExtendedType field is set to 'Code'
    */
    CodeType: 'CSS' | 'HTML' | 'JavaScript' | 'Other' | 'SQL' | 'TypeScript' | null = null;

    /**
    * * Field Name: AutoUpdateIsNameField
    * * Display Name: Auto Update Is Name Field
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows system/LLM to auto-update IsNameField; when 0, user has locked this field
    */
    AutoUpdateIsNameField: boolean = true;

    /**
    * * Field Name: AutoUpdateDefaultInView
    * * Display Name: Auto Update Default In View
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows system/LLM to auto-update DefaultInView; when 0, user has locked this field
    */
    AutoUpdateDefaultInView: boolean = true;

    /**
    * * Field Name: AutoUpdateCategory
    * * Display Name: Auto Update Category
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows system/LLM to auto-update Category; when 0, user has locked this field
    */
    AutoUpdateCategory: boolean = true;

    /**
    * * Field Name: AutoUpdateExtendedType
    * * Display Name: Auto Update Extended Type
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows CodeGen to auto-suggest and apply ExtendedType values (GeoLatitude, GeoLongitude, etc.); when 0, user has locked this field
    */
    AutoUpdateExtendedType: boolean = true;

    /**
    * * Field Name: AutoUpdateDisplayName
    * * Display Name: Auto Update Display Name
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows system/LLM to auto-update DisplayName during CodeGen; when 0, user has locked this field
    */
    AutoUpdateDisplayName: boolean = true;

    /**
    * * Field Name: AutoUpdateIncludeInUserSearchAPI
    * * Display Name: Auto Update Include In User Search API
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When 1, allows system/LLM to auto-update IncludeInUserSearchAPI during CodeGen; when 0, user has locked this field
    */
    AutoUpdateIncludeInUserSearchAPI: boolean = true;

    // ========================================================================
    // ENCRYPTION FIELDS
    // These fields control field-level encryption for sensitive data at rest
    // ========================================================================

    /**
     * When true, this field will be encrypted at rest using the specified EncryptionKeyID.
     * Encrypted fields:
     * - Cannot be indexed or searched effectively
     * - Are automatically encrypted on save and decrypted on load
     * - Store data in the format: $ENC$<keyId>$<algorithm>$<iv>$<ciphertext>[$<authTag>]
     *
     * @default false
     */
    Encrypt: boolean = false;

    /**
     * References the encryption key to use when Encrypt is true.
     * Must point to an active record in the "MJ: Encryption Keys" entity.
     * Required if Encrypt is true.
     */
    EncryptionKeyID: string | null = null;

    /**
     * Controls whether encrypted fields are decrypted when returned via API.
     *
     * When true:
     * - Field value is decrypted before returning to client
     * - Use for PII that authorized users should see
     *
     * When false:
     * - Behavior depends on SendEncryptedValue
     * - Use for secrets like API keys that should never leave the server
     *
     * @default false (secure by default)
     */
    AllowDecryptInAPI: boolean = false;

    /**
     * When AllowDecryptInAPI is false, controls what value is returned to clients.
     *
     * When true:
     * - Send the encrypted ciphertext ($ENC$...)
     * - Client knows field is encrypted but can't decrypt
     *
     * When false:
     * - Send NULL instead of the encrypted value
     * - Most secure option - client doesn't even see encrypted data
     *
     * @default false (most secure)
     */
    SendEncryptedValue: boolean = false;


    // virtual fields - returned by the database VIEW
    FieldCodeName: string =  null
    Entity: string = null 
    SchemaName: string = null
    BaseTable: string = null 
    BaseView: string = null 
    EntityCodeName: string = null
    EntityClassName: string = null
    RelatedEntity: string = null 
    RelatedEntitySchemaName: string = null 
    RelatedEntityBaseTable: string = null 
    RelatedEntityBaseView: string = null 
    RelatedEntityCodeName: string = null 
    RelatedEntityClassName: string = null 



    // These are not in the database view and are added in code
    IsFloat: boolean = false
    RelatedEntityTableAlias: string = null

    /** @deprecated Use {@link RelatedEntityTableAlias}. */
    get _RelatedEntityTableAlias(): string {
        return this.RelatedEntityTableAlias;
    }
    /** @deprecated Use {@link RelatedEntityTableAlias}. */
    set _RelatedEntityTableAlias(value: string) {
        this.RelatedEntityTableAlias = value;
    }
    RelatedEntityNameFieldIsVirtual: boolean

    /** @deprecated Use {@link RelatedEntityNameFieldIsVirtual}. */
    get _RelatedEntityNameFieldIsVirtual(): boolean {
        return this.RelatedEntityNameFieldIsVirtual;
    }
    /** @deprecated Use {@link RelatedEntityNameFieldIsVirtual}. */
    set _RelatedEntityNameFieldIsVirtual(value: boolean) {
        this.RelatedEntityNameFieldIsVirtual = value;
    }
    /**
     * Mirror of `IsComputed` on the related entity's Name Field. Tracked alongside
     * `_RelatedEntityNameFieldIsVirtual` so that base-view JOIN-target selection can
     * prefer the related entity's base table when the Name Field is a SQL computed/
     * generated column (physically present in the base table even though IsVirtual=1).
     */
    RelatedEntityNameFieldIsComputed: boolean

    /** @deprecated Use {@link RelatedEntityNameFieldIsComputed}. */
    get _RelatedEntityNameFieldIsComputed(): boolean {
        return this.RelatedEntityNameFieldIsComputed;
    }
    /** @deprecated Use {@link RelatedEntityNameFieldIsComputed}. */
    set _RelatedEntityNameFieldIsComputed(value: boolean) {
        this.RelatedEntityNameFieldIsComputed = value;
    }
    private _rawEntityFieldValues: Record<string, unknown>[] | null = null;
    private _entityFieldValuesConstructed = false;
    /**
     * Memoized state for value-list validation. NOTE THE NAMES: none of these may be the getter's
     * name minus its underscore. `BaseInfo.toJSON` walks own keys, and for a `_`-prefixed one it
     * looks for a public getter of the matching PascalCase name and serializes THROUGH it. A memo
     * called `_valueListValuesForDisplay` would therefore add `ValueListValuesForDisplay` to every
     * serialized field — including the ~5,700 MJ core fields with no value list — bloating the
     * browser metadata cache and forcing EntityFieldValues hydration purely to serialize a string
     * that only ever appears in an error message. Hence `_valueListDisplayCache`.
     */
    private _normalizedValueListValues: Set<string> | undefined = undefined;
    /** Memoized message form of the value list, built on first validation failure. */
    private _valueListDisplayCache: string | undefined = undefined;
    /** Latches the broken-metadata error so a bulk load cannot emit it once per row. */
    private _loggedEmptyValueList: boolean = false;
    /** Latches the unsupported-value-type error for the same reason. */
    private _loggedUnsupportedValueListType: boolean = false;
    /** Memoized yyyy-mm-dd keys for a `date` field's value list; null when it cannot be compared. */
    private _valueListDateKeys: Set<string> | null | undefined = undefined;
    /** Memoized numeric form of a numeric field's value list; null when it is not entirely numeric. */
    private _valueListNumericKeys: Set<number> | null | undefined = undefined;
    _EntityFieldValues: EntityFieldValueInfo[];  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    _RelatedEntityNameFieldMap: string  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    /**
     * Collection of all joined field mappings from the related entity.
     */
    RelatedEntityJoinFieldMappings: Array<{
        sourceField: string;
        alias: string;
        isVirtual: boolean;
        isComputed: boolean;
    }>;

    /** @deprecated Use {@link RelatedEntityJoinFieldMappings}. */
    get _RelatedEntityJoinFieldMappings(): Array<{
        sourceField: string;
        alias: string;
        isVirtual: boolean;
        isComputed: boolean;
    }> {
        return this.RelatedEntityJoinFieldMappings;
    }
    /** @deprecated Use {@link RelatedEntityJoinFieldMappings}. */
    set _RelatedEntityJoinFieldMappings(value: Array<{
        sourceField: string;
        alias: string;
        isVirtual: boolean;
        isComputed: boolean;
    }>) {
        this.RelatedEntityJoinFieldMappings = value;
    }

    /**
     * Cached parsed RelatedEntityJoinFieldsConfig to avoid repeated JSON.parse calls.
     * Lazy-initialized on first access.
     */
    private _relatedEntityJoinFieldsParsed: RelatedEntityJoinFieldConfig | null = undefined;

    /**
     * Flag to track if RelatedEntityJoinFieldsConfig parsing failed to avoid repeated parse attempts on bad JSON.
     */
    private _relatedEntityJoinFieldsFailedParsing: boolean = false;

    /**
     * JSON configuration for additional fields to join from the related entity.
     * Parsed from the RelatedEntityJoinFields column. Uses lazy initialization and caching
     * to avoid repeated JSON.parse calls. If parsing fails, it won't be attempted again.
     */
    get RelatedEntityJoinFieldsConfig(): RelatedEntityJoinFieldConfig | null {
        // If parsing already failed, don't try again
        if (this._relatedEntityJoinFieldsFailedParsing) {
            return null;
        }

        // If no RelatedEntityJoinFields data, return null
        if (!this.RelatedEntityJoinFields) {
            return null;
        }

        // If already parsed and cached, return cached value
        if (this._relatedEntityJoinFieldsParsed !== undefined) {
            return this._relatedEntityJoinFieldsParsed;
        }

        // Parse and cache the configuration
        const parsed = SafeJSONParse<RelatedEntityJoinFieldConfig>(this.RelatedEntityJoinFields, false);
        if (parsed === null) {
            // Parsing failed - mark as failed so we don't try again
            this._relatedEntityJoinFieldsFailedParsing = true;
            return null;
        }

        // Successfully parsed - cache and return
        this._relatedEntityJoinFieldsParsed = parsed;
        return parsed;
    }

    get EntityFieldValues(): EntityFieldValueInfo[] {
        if (!this._entityFieldValuesConstructed && this._rawEntityFieldValues) {
            this._EntityFieldValues = this._rawEntityFieldValues.map(v => new EntityFieldValueInfo(v));
            this._rawEntityFieldValues = null; // free raw data
            this._entityFieldValuesConstructed = true;
        }
        return this._EntityFieldValues;
    }

    private _fieldPermissions: EntityFieldPermissionInfo[] = [];

    /**
     * Field-level (column-level) security records configured for THIS field, across all roles.
     * Empty for the overwhelming majority of fields — see {@link HasFieldPermissions}.
     */
    public get FieldPermissions(): EntityFieldPermissionInfo[] {
        return this._fieldPermissions;
    }

    /**
     * True when at least one {@link EntityFieldPermissionInfo} record exists for this field.
     *
     * **Not an enforcement gate** — it answers "does any configuration target this field",
     * which CodeGen's DB-tier emission and the system-user entanglement guard both need. The
     * access decision is {@link EntityInfo.EnableFieldLevelSecurity} plus the aggregation; on an
     * enabled entity a field with no records is denied, not open.
     */
    public get HasFieldPermissions(): boolean {
        return this._fieldPermissions.length > 0;
    }

    /**
     * Entities whose fields can never be restricted by field-level security.
     *
     * Two distinct reasons, both amounting to "a configuration that cannot be undone through
     * the product":
     *
     * 1. **The security-configuration surface** (Entities, Entity Fields, Entity Permissions,
     *    Entity Field Permissions, Roles). Restricting `CanRead` on the Entity Field Permissions
     *    entity itself would leave the admin screen unable to render the very rows needed to
     *    reverse the restriction — recovery would require direct SQL against the database.
     * 2. **The identity surface** (Users, User Roles). Role resolution and the auth path read
     *    these on every request; restricting a column here degrades far more than one screen.
     *
     * Note this is deliberately a guard on WHICH ENTITIES are restrictable, not an exemption for
     * particular USERS. No user is above a Deny — that would undercut the entire point of the
     * feature for the confidentiality use cases (compensation, donor giving) that motivate it.
     *
     * Stored lowercased; compare with a trimmed, lowercased entity name.
     */
    private static readonly unrestrictableEntityNames: ReadonlySet<string> = new Set<string>([
        'mj: entities',
        'mj: entity fields',
        'mj: entity permissions',
        'mj: entity field permissions',
        'mj: roles',
        'mj: users',
        'mj: user roles',
    ]);

    /**
     * True when this field belongs to an entity that field-level security may never restrict.
     * See {@link EntityFieldInfo.UnrestrictableEntityNames} for the rationale.
     */
    public get IsOnUnrestrictableEntity(): boolean {
        return EntityFieldInfo.unrestrictableEntityNames.has((this.Entity ?? '').trim().toLowerCase());
    }

    /**
     * True for fields that must remain readable regardless of any permission record:
     * primary keys (hard or soft) and infrastructure `__mj_` system columns (such as
     * `__mj_CreatedAt`, `__mj_UpdatedAt`, and `__mj_DeletedAt`).
     *
     * CodeGen-managed user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) and
     * their base-view joined name columns (`__mj_CreatedByUser`, `__mj_UpdatedByUser`) are
     * explicitly EXCLUDED so administrators can restrict actor visibility via field-level
     * security — save/cache plumbing does not depend on them.
     *
     * Stripping a primary key from a result breaks entity load, {@link CompositeKey}
     * construction, relationship resolution, and cache fingerprinting — the failure surfaces
     * far from the permission record that caused it. This is enforced here AND at save time on
     * the permission record itself, so a row inserted outside the entity path still cannot take
     * a primary key out of a result set.
     */
    public get IsUnrestrictableField(): boolean {
        if (this.IsPrimaryKey === true || this.IsSoftPrimaryKey === true) {
            return true;
        }
        const normalized = (this.Name ?? '').trim().toLowerCase();
        if (!normalized.startsWith('__mj_')) {
            return false;
        }
        if (
            normalized === EntityInfo.CreatedByUserIDFieldName.toLowerCase() ||
            normalized === EntityInfo.UpdatedByUserIDFieldName.toLowerCase() ||
            normalized === EntityInfo.CreatedByUserFieldName.toLowerCase() ||
            normalized === EntityInfo.UpdatedByUserFieldName.toLowerCase()
        ) {
            return false;
        }
        return true;
    }

    /**
     * Returns the effective field-level access this user has to this field, aggregating the
     * field's permission records across every role the user holds.
     *
     * **PRECONDITION: the caller has already established that the parent entity has
     * {@link EntityInfo.EnableFieldLevelSecurity} set.** The flag is a required parameter rather
     * than something this method looks up, because `EntityFieldInfo` holds its entity's NAME and
     * not a reference to the `EntityInfo` — and a method that silently answered "denied" for a
     * field on a non-FLS entity would be a trap. Pass `false` and every field comes back fully
     * open.
     *
     * Per verb, across the user's matching roles:
     * `effective = (any row Allows) AND NOT (any row Denies)`. Deny is absorbing and No Access
     * is the identity, so three states collapse to that one expression.
     *
     * Outcomes:
     * - **Field security disabled on the entity** → fully open.
     * - **No records on the field** (enabled) → fully closed. Snapshot initialization creates a
     *   row for every (field, role) that should have one, so a missing row means reconciliation
     *   has not run — failing closed makes that visible.
     * - **Records exist, none match the user's roles** → fully closed, for want of an Allow.
     *
     * **There is no exempt user — not even the MJ system user.** Every account, including the
     * one the server runs its own background work as, gets its access from the rows. The system
     * user stays working because it holds the standard roles (UI, Developer, Integration),
     * snapshot initialization writes them `Allow` rows like any other role holding entity read,
     * and the save-time configuration guards refuse a `Deny` aimed at a role it holds. That is a
     * constraint on what can be CONFIGURED, which an administrator can see and reason about —
     * unlike a runtime bypass, which is invisible at the point where access is decided and has
     * to be trusted rather than checked.
     *
     * PERFORMANCE: this is the per-FIELD primitive. Enforcement points must never call it
     * inside a per-row loop — `MapFieldNamesToCodeNames` runs once per row, so a naive call
     * site costs `fields x rows` aggregations. Compute the denied-field Set once per
     * (entity, user) per request and pass it into the row loop.
     *
     * @param user the user whose effective access is being resolved
     * @param entityFieldSecurityEnabled the parent entity's `EnableFieldLevelSecurity` flag
     */
    public GetUserFieldPermissions(user: UserInfo, entityFieldSecurityEnabled: boolean): EntityFieldUserPermissionInfo {
        if (!entityFieldSecurityEnabled) {
            return EntityFieldInfo.fullyOpenFieldPermissions();
        }

        // Records on an unrestrictable entity are ignored entirely rather than half-applied.
        // Save-time validation rejects such rows, so reaching here means they were written
        // outside the entity path.
        if (this.IsOnUnrestrictableEntity) {
            return EntityFieldInfo.fullyOpenFieldPermissions();
        }

        // Primary keys and __mj_ system columns are forced open BEFORE aggregation rather than
        // patched afterwards: a half-corrected result (readable but not creatable) would break
        // inserts on entities whose primary key the caller supplies.
        if (this.IsUnrestrictableField) {
            return EntityFieldInfo.fullyOpenFieldPermissions();
        }

        return this.aggregateUserFieldPermissions(user);
    }

    /**
     * The "field security does not apply here" answer, named so the policy exits above cannot
     * drift apart from one another.
     */
    private static fullyOpenFieldPermissions(): EntityFieldUserPermissionInfo {
        return { CanRead: true, CanUpdate: true, CanCreate: true };
    }

    /**
     * Trinary aggregation across the user's roles. Split out of
     * {@link GetUserFieldPermissions} so the guards there read as policy and this reads as
     * arithmetic.
     */
    private aggregateUserFieldPermissions(user: UserInfo): EntityFieldUserPermissionInfo {
        return EntityFieldInfo.AggregateFieldRulesForUser(this._fieldPermissions, user);
    }

    /**
     * The same aggregation {@link GetUserFieldPermissions} performs, over a rule list the caller
     * supplies rather than this field's stored one.
     *
     * Exists so save-time guards can evaluate a **prospective** outcome — the rules as they would
     * stand after a proposed insert, edit or delete — instead of classifying a single row in
     * isolation. That distinction is load-bearing: whether a change restricts a user is a property
     * of the AGGREGATE across all the roles they hold, not of any one rule. A rule reading
     * `No Access` restricts nobody on its own, yet setting every one of a user's roles to
     * `No Access` leaves no `Allow` standing and denies the field outright.
     *
     * @param rules the rules to aggregate — any shape carrying a `RoleID` and the three verbs
     * @param user the user whose roles select which rules apply
     */
    public static AggregateFieldRulesForUser(
        rules: readonly FieldPermissionRuleForRole[],
        user: UserInfo
    ): EntityFieldUserPermissionInfo {
        const allow = { CanRead: false, CanUpdate: false, CanCreate: false };
        const deny = { CanRead: false, CanUpdate: false, CanCreate: false };
        const userRoleIds = getUserRoleIdSet(user);

        if (userRoleIds.size > 0) {
            for (const fp of rules) {
                if (!fp.RoleID || !userRoleIds.has(fp.RoleID.trim().toLowerCase())) {
                    continue; // user does not hold this role
                }
                EntityFieldInfo.applyAccessToBuckets(fp.ReadAccess, allow, deny, 'CanRead');
                EntityFieldInfo.applyAccessToBuckets(fp.UpdateAccess, allow, deny, 'CanUpdate');
                EntityFieldInfo.applyAccessToBuckets(fp.CreateAccess, allow, deny, 'CanCreate');
            }
        }

        const effective: EntityFieldUserPermissionInfo = {
            CanRead: allow.CanRead && !deny.CanRead,
            CanUpdate: allow.CanUpdate && !deny.CanUpdate,
            CanCreate: allow.CanCreate && !deny.CanCreate,
        };

        // Read is required for Update and Create. A CHECK constraint enforces this per ROW and
        // cannot enforce it here: role A granting Read+Update and role B denying Read are each
        // individually legal, yet a user holding both aggregates to read-denied +
        // update-allowed. This clamp is what makes that combination unreachable at runtime.
        if (!effective.CanRead) {
            effective.CanUpdate = false;
            effective.CanCreate = false;
        }
        return effective;
    }

    /**
     * Folds one trinary verb into the Allow/Deny buckets. Anything unrecognized is treated as
     * `No Access`, so a value reaching here outside the CHECK constraint grants nothing.
     */
    private static applyAccessToBuckets(
        access: FieldPermissionAccess,
        allow: EntityFieldUserPermissionInfo,
        deny: EntityFieldUserPermissionInfo,
        verb: keyof EntityFieldUserPermissionInfo
    ): void {
        switch ((access ?? '').trim().toLowerCase()) {
            case 'allow':
                allow[verb] = true;
                break;
            case 'deny':
                deny[verb] = true;
                break;
            default:
                break; // 'No Access', and anything unrecognized: neutral
        }
    }

    private _valueListTypeEnumCache: EntityFieldValueListType | undefined = undefined;

    /**
     * Returns the ValueListType using the EntityFieldValueListType enum.
     */
    get ValueListTypeEnum(): EntityFieldValueListType {
        if (this._valueListTypeEnumCache !== undefined) {
            return this._valueListTypeEnumCache;
        }
        if (this.ValueListType == null) {
            this._valueListTypeEnumCache = EntityFieldValueListType.None;
            return this._valueListTypeEnumCache;
        }
        const target = this.ValueListType.toLowerCase().trim();
        for (const enumMember in EntityFieldValueListType) {
            if (typeof EntityFieldValueListType[enumMember] === 'string' &&
                enumMember.toLowerCase().trim() === target) {
                this._valueListTypeEnumCache = EntityFieldValueListType[enumMember as keyof typeof EntityFieldValueListType];
                return this._valueListTypeEnumCache;
            }
        }
        this._valueListTypeEnumCache = EntityFieldValueListType.None;
        return this._valueListTypeEnumCache;
    }

    /**
     * Upper bound on how many legal values a validation message enumerates before it truncates.
     * A long list would otherwise produce an error message no user can read.
     */
    public static readonly MaxValueListValuesInErrorMessage: number = 25;

    /**
     * Normalizes a value for comparison against a value list: stringified, trimmed, lower-cased.
     *
     * Each part earns its place, and the reasons are NOT equally strong — stated precisely, because
     * a future maintainer will use this to decide whether to tighten the comparison:
     *   * **Lower-casing is load-bearing on MJ core itself.** Not merely defensive: the default-value
     *     path puts a field's SQL default into a new record (`EntityField`'s constructor assigns
     *     `DefaultValue` when no value is supplied), and two MJ core fields have a default that
     *     matches their value list by CASE ALONE — `MJ: Entity AI Actions`.TriggerEvent defaults to
     *     `'After Save'` against a list of `before save | after save`, and its OutputType defaults to
     *     `'FIeld'` against `entity | field`. Under a case-sensitive comparison, creating either
     *     record at its database default would fail validation. Separately, SQL Server's default
     *     collation is case-insensitive, so `Status = 'active'` is accepted by
     *     `CHECK (Status IN ('Active', ...))` and refusing it here would turn a save that succeeds
     *     today into a failure. (PostgreSQL IS case-sensitive, so on PG a case variant is still
     *     refused — by its CHECK, not by this rung.)
     *   * **Stringifying is required.** `EntityFieldValue.Value` is always a string in metadata while
     *     the field's runtime value may be a number, so a strict `===` would reject every legal value
     *     on a numeric list. It is not lossless: `String(1.0)` is `'1'`, so a metadata value written
     *     as `'1.00'` would fail closed here — which is why a NUMERIC column's list is not compared
     *     through this function at all but by value, in numericValueIsPermittedByValueList (MJ #3978).
     *     This normalization is what a STRING column's list is compared with.
     *   * **Trimming is cheap insurance, NOT the load-bearing rule it was first documented as.** An
     *     earlier version of this comment claimed an untrimmed comparison would reject 9,301 existing
     *     rows in fixed-width `nchar` columns (`MJ: Action Params`.Type, `MJ: Record Changes`.Status
     *     and others). That measurement was taken over RAW SQL ROWS and does not describe this code
     *     path: `EntityField`'s value setter already strips trailing padding on fixed-width columns
     *     (see `FixedWidthColumn`), and hydration assigns through that setter, so the padding is gone
     *     before `Validate()` ever reads the value. Trimming is kept because it still covers LEADING
     *     whitespace, stray spaces on the metadata side, and any caller that assigns a padded value
     *     directly — none of which the setter handles.
     */
    public static NormalizeValueListValue(value: unknown): string {
        return String(value).trim().toLowerCase();
    }

    /**
     * Whether `value` is permitted by this field's exhaustive value list (MJ issue #3969).
     *
     * A field whose `ValueListType` is `List` carries an exhaustive set of legal values in
     * `__mj.EntityFieldValue`, and for an `IN (...)` CHECK constraint that list is the ONLY runtime
     * representation CodeGen produces — `ParseCheckConstraints` emits the value list rather than a
     * generated `Validate()` method, since the list is also what the UI needs to render a dropdown.
     * So this is the only place such a constraint can be caught before the database refuses it as a
     * raw violation attributed to no field.
     *
     * The normalized set is built ONCE per field and reused, because it derives from metadata that
     * is immutable after load and is shared by every `EntityField` instance of this field — at
     * import scale (thousands to millions of rows) rebuilding it per record is pure waste.
     *
     * Four boundaries keep the rule safe to apply everywhere:
     *   * `ListOrUserEntry` is never checked — that mode exists precisely to permit values outside
     *     the list, so validating it would break every field that opted into free text.
     *   * A `List` field with no `EntityFieldValue` rows permits everything. Strictly it describes
     *     a field where nothing is legal, which should never exist; it means the metadata is
     *     broken, not that every value is wrong, so this logs loudly (once per EntityFieldInfo
     *     instance, which means it re-arms after a metadata refresh rather than being once ever)
     *     and permits rather than failing every save on the field.
     *   * Null/undefined is the nullability check's job, so one mistake never produces two errors.
     *     An EMPTY or whitespace-only string is NOT absence: SQL Server pads on comparison, so
     *     `''` and `'   '` are the same value to a CHECK constraint and it refuses both. Skipping
     *     them would leave a hole exactly where a blanked-out field lands.
     *   * Only string and number values are checked, and the gate fails OPEN — an unsupported type
     *     skips validation rather than manufacturing a failure. Nothing in the schema restricts
     *     which columns may carry a value list (`CK_EntityField_ValueListType_New` constrains the
     *     mode, not the column type). Every list WAS on a string column — measured on a 6.x
     *     instance, 455 nvarchar + 7 nchar and nothing else — because CodeGen's constraint parser
     *     only extracted quoted literals; since MJ #3978 it extracts the unquoted numeric form too,
     *     so a numeric column's list is now a real case and is compared by value (below).
     *     Booleans and Dates are excluded deliberately: a bit column carrying a `'1'`/`'0'` list
     *     would see `String(true) === 'true'` and reject every legal value, and a Date has no sane
     *     string form to compare — so guessing there would break saves rather than guard them.
     *
     * TWO PRODUCERS, ONE OF WHICH HAS NO DATABASE FLOOR. A CHECK-derived list is safe by
     * construction: the database refuses anything this rung refuses, so validating can only move a
     * failure earlier. The other producer is `applyValueListConfig` in CodeGen, which applies
     * DBAutoDoc's LLM enum detection from `additionalSchemaInfo` — those fields have NO CHECK
     * constraint, so for them this rung converts a sampled, confidence-scored guess into a hard save
     * refusal for any value the model did not see. It is opt-in (the config must exist) and arguably
     * the intended reading of `List` as a closed set, with `ListOrUserEntry` available when unsure —
     * but it means "MJ never refuses what the database would accept" holds for the first producer
     * only.
     *
     * @param value the field's current runtime value
     * @returns true when the value is permitted, INCLUDING when the rule does not apply
     */
    public ValueIsPermittedByValueList(value: unknown): boolean {
        if (this.ValueListTypeEnum !== EntityFieldValueListType.List) {
            return true;
        }
        if (this._normalizedValueListValues === undefined) {
            const values = this.EntityFieldValues ?? [];
            this._normalizedValueListValues = new Set<string>(
                values.map(v => EntityFieldInfo.NormalizeValueListValue(v.Value))
            );
        }

        // The broken-metadata report comes FIRST, before the null and type gates, so that it is
        // value-independent: a `List` field with no values whose column happens to hold null (or a
        // boolean) would otherwise never report at all, making "loud" mean "loud if someone happens
        // to set a string". The cost is building one memoized set on a field that would build it
        // anyway.
        if (this._normalizedValueListValues.size === 0) {
            if (!this._loggedEmptyValueList) {
                this._loggedEmptyValueList = true; // latched: one report per field, not per row
                LogError(
                    `Entity field ${this.Entity}.${this.Name} has ValueListType='List' but no EntityFieldValue rows. ` +
                    `That describes a field where no value is legal, which is broken metadata rather than a rule, ` +
                    `so value-list validation is being SKIPPED for this field. Re-run CodeGen for the entity, or ` +
                    `set ValueListType='None' if the field is not meant to be constrained.`
                );
            }
            return true;
        }

        if (value === null || value === undefined) {
            return true; // an unset nullable field or a new record — the nullability check's business
        }

        // Dates are compared on the calendar date rather than the string form — see
        // dateValueIsPermittedByValueList. A `date` column CAN carry a value list: SQL Server stores
        // `CHECK (D IN ('2026-01-01','2026-07-01'))` as quoted literals, which is exactly the shape
        // CodeGen's parser captures, so this is a reachable case rather than a hypothetical one.
        if (value instanceof Date) {
            return this.dateValueIsPermittedByValueList(value);
        }

        if (typeof value !== 'string' && typeof value !== 'number') {
            // The rule cannot be applied to this type at all, and that is a mismatch rather than a
            // state to absorb: either the field should not declare a value list (one on a bit column
            // — which CodeGen still never produces: it captures the unquoted numeric form as of MJ
            // #3978, but excludes `bit` fields, since `IN (0,1)` is vacuous on a bit and `= 1` is a
            // validator rather than a dropdown) or a caller assigned the wrong type. Skipping it silently would
            // leave the caller believing a guard is on when it is not, which is the exact failure
            // mode this rung was added to fix — so it is reported, once per field.
            this.reportUnsupportedValueListValue(
                `a ${typeof value} value (SQL type ${this.SQLFullType})`,
                'value-list validation compares strings, numbers and dates only — comparing anything ' +
                'else would reject legal values rather than guard them'
            );
            return true;
        }

        // A NUMERIC column's list is compared by VALUE, not by string form — see
        // numericValueIsPermittedByValueList. Falls through to the string comparison when the list is
        // not entirely numeric, which is the only case where there is nothing to compare against.
        if (this.TSType === EntityFieldTSType.Number) {
            const numericKeys = this.valueListNumericKeys();
            if (numericKeys) {
                return this.numericValueIsPermittedByValueList(value, numericKeys);
            }
        }

        return this._normalizedValueListValues.has(EntityFieldInfo.NormalizeValueListValue(value));
    }

    /**
     * Value-list membership for a NUMERIC column, compared on the numeric VALUE rather than the
     * string form (MJ issue #3978).
     *
     * Necessary because the two sides are written by different hands: SQL Server stores
     * `CHECK (Price IN (0.50, 1.00))` as the unquoted literals `([Price]=(1.00) OR [Price]=(0.50))`,
     * CodeGen captures those literals verbatim, and the runtime value of that column is the number
     * `1`. `String(1) === '1'` is not `'1.00'`, so a string comparison would refuse a value the
     * database accepts — the exact failure mode this rung exists to avoid. Comparing as numbers makes
     * the scale of the literal irrelevant.
     *
     * The comparison is gated on the column being numeric, NOT merely on the list looking numeric: on
     * a string column `CHECK (Code IN ('1','2'))` really is a string list, and comparing `'01'`
     * numerically would permit a value the database refuses.
     *
     * A value that is not a finite number falls back to the string comparison rather than being
     * refused here, so a value list that happens to hold non-numeric text on a numeric column (which
     * CodeGen cannot produce, but `applyValueListConfig` could) still behaves as it did before.
     */
    private numericValueIsPermittedByValueList(value: string | number, numericKeys: Set<number>): boolean {
        const candidate = typeof value === 'number' ? value : Number(value.trim());
        if (!Number.isFinite(candidate)) {
            return this._normalizedValueListValues.has(EntityFieldInfo.NormalizeValueListValue(value));
        }
        return numericKeys.has(candidate);
    }

    /**
     * The value list as a set of numbers, or null when any of its values is not a finite number (so
     * there is nothing to compare numerically). Memoized alongside the normalized string set, and
     * built from it — lower-casing and trimming cannot change how a numeric literal parses.
     */
    private valueListNumericKeys(): Set<number> | null {
        if (this._valueListNumericKeys === undefined) {
            const keys = new Set<number>();
            for (const normalized of this._normalizedValueListValues ?? []) {
                const parsed = Number(normalized);
                if (normalized.length === 0 || !Number.isFinite(parsed)) {
                    this._valueListNumericKeys = null;
                    return null;
                }
                keys.add(parsed);
            }
            this._valueListNumericKeys = keys.size > 0 ? keys : null;
        }
        return this._valueListNumericKeys;
    }

    /**
     * Value-list membership for a `Date` runtime value, compared on the CALENDAR DATE rather than
     * the instant.
     *
     * Only `date` columns are compared. A column carrying a time component is deliberately skipped:
     * the metadata value has no timezone, so deciding whether `'2026-01-01T00:00:00'` is the same
     * instant as the value read back would mean guessing the database's interpretation, and guessing
     * wrong rejects a legal value.
     *
     * For a `date` column the comparison accepts EITHER the value's UTC calendar date or its LOCAL
     * one. That asymmetry is deliberate: a value read back from SQL Server arrives as UTC midnight,
     * while application code that builds a date with `new Date(2026, 6, 1)` produces LOCAL midnight —
     * whose UTC calendar date is the previous day west of Greenwich. Insisting on one representation
     * would refuse legal values for half the world, so a date is in the list if either reading of it
     * is. The cost is that an adjacent day can slip through when both days are in the list, which is
     * a far better trade than a false failure.
     */
    private dateValueIsPermittedByValueList(value: Date): boolean {
        if (this._valueListDateKeys === undefined) {
            this._valueListDateKeys = this.buildValueListDateKeys();
        }
        if (this._valueListDateKeys === null) {
            this.reportUnsupportedValueListValue(
                `a Date value (SQL type ${this.SQLFullType})`,
                'only a `date` column whose value list is entirely yyyy-mm-dd literals can be ' +
                'compared — anything else would require guessing how the database interprets a ' +
                'time-zone-less literal'
            );
            return true;
        }
        if (Number.isNaN(value.getTime())) {
            return true; // an Invalid Date is not an out-of-list value; leave it to the date check
        }
        return this._valueListDateKeys.has(value.toISOString().slice(0, 10)) ||
               this._valueListDateKeys.has(EntityFieldInfo.localCalendarDate(value));
    }

    /**
     * Builds the set of yyyy-mm-dd keys for a `date` field's value list, or null when the field is
     * not a plain `date` column or any of its values is not a yyyy-mm-dd literal. Reads the already
     * normalized values, so it costs no extra pass over the metadata (lower-casing cannot affect a
     * numeric date literal).
     */
    private buildValueListDateKeys(): Set<string> | null {
        if ((this.Type ?? '').trim().toLowerCase() !== 'date') {
            return null;
        }
        const keys = new Set<string>();
        for (const normalized of this._normalizedValueListValues ?? []) {
            const match = /^(\d{4}-\d{2}-\d{2})$/.exec(normalized);
            if (!match) {
                return null; // not a date list — refuse to guess rather than reject legal values
            }
            keys.add(match[1]);
        }
        return keys.size > 0 ? keys : null;
    }

    /** The Date's LOCAL calendar date as yyyy-mm-dd (its UTC one is `toISOString().slice(0, 10)`). */
    private static localCalendarDate(value: Date): string {
        const pad = (n: number): string => String(n).padStart(2, '0');
        return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }

    /**
     * Reports, once per field, that a value could not be checked against the field's value list.
     * Latched because the metadata is shared by every record: a bulk load would otherwise emit the
     * same line per row, which is the noise the memoization elsewhere in this class exists to avoid.
     */
    private reportUnsupportedValueListValue(received: string, reason: string): void {
        if (this._loggedUnsupportedValueListType) {
            return;
        }
        this._loggedUnsupportedValueListType = true;
        LogError(
            `Entity field ${this.Entity}.${this.Name} has ValueListType='List' but was given ${received}: ` +
            `${reason}, so value-list validation is being SKIPPED for this field. Either the field's ` +
            `metadata should not declare a value list, or the caller is assigning the wrong type.`
        );
    }

    /**
     * This field's legal values formatted for a validation message, truncated past
     * {@link MaxValueListValuesInErrorMessage}. Memoized — a bad bulk load fails on the same field
     * repeatedly, and the string never changes.
     */
    get ValueListValuesForDisplay(): string {
        if (this._valueListDisplayCache !== undefined) {
            return this._valueListDisplayCache;
        }
        // De-duplicated: EntityFieldValue rows are not unique in practice (`MJ: Action Params`.ValueType
        // carries repeats today), and listing the same value twice — or double-counting it in the
        // "(N total)" tail — makes the message look like a bug in the message.
        const values: string[] = [...new Set((this.EntityFieldValues ?? []).map(v => v.Value))];
        const max = EntityFieldInfo.MaxValueListValuesInErrorMessage;
        this._valueListDisplayCache = values.length > max ?
            `${values.slice(0, max).join(', ')}, ... (${values.length} total)` :
            values.join(', ');
        return this._valueListDisplayCache;
    }

    get GeneratedFormSectionType(): GeneratedFormSectionType {
        return GeneratedFormSectionType[this.GeneratedFormSection];
    }

    /** Memoized {@link TSType} — `Type` is immutable after metadata load, so the classification never changes. */
    private _tsType: EntityFieldTSType | undefined = undefined;

    /**
     * Provides the TypeScript type for a given Entity Field. This is useful to map
     * a wide array of database types to a narrower set of TypeScript types.
     *
     * Memoized: this getter is read per-field on extremely hot paths (the EntityField
     * value getter/setter, BaseEntity.Set/SetMany, dirty-tracking, hydration, and the
     * raw-mode Get() date check). Recomputing the SQL→TS classification (which runs
     * several string-matching helpers + toLowerCase) on every access is wasteful since
     * `Type` never changes after load.
     */
    get TSType(): EntityFieldTSType {
        if (this._tsType !== undefined) return this._tsType;
        switch (TypeScriptTypeFromSQLType(this.Type).toLowerCase()) {
            case "number":
                this._tsType = EntityFieldTSType.Number;
                break;
            case "boolean":
                this._tsType = EntityFieldTSType.Boolean;
                break;
            case "date":
                this._tsType = EntityFieldTSType.Date;
                break;
            default:
                this._tsType = EntityFieldTSType.String;
                break;
        }
        return this._tsType;
    }

    /**
     * Returns true if the field type is a binary type: SQL Server `binary`, `varbinary` or `image`,
     * or PostgreSQL `bytea` (MemberJunction's PostgreSQL metadata normally reports `bytea` columns
     * as `varbinary`; `bytea` is matched too in case a provider reports the native name).
     *
     * A binary field's value in a `BaseEntity` is a **base64 string**, or null. The database
     * providers convert at the database boundary, so the value is JSON-safe everywhere above it:
     * dirty tracking, Record Changes, caches, GraphQL and other transports. Use `Base64ToBytes`
     * (or `Base64ToFloat32Vector` for an embedding) from `@memberjunction/global` to get the bytes.
     *
     * SQL Server `timestamp` / `rowversion` columns are not included: they are server-generated
     * row versions, never written by MemberJunction.
     */
    get IsBinaryFieldType(): boolean {
        switch (this.Type.trim().toLowerCase()) {
            case 'binary':
            case 'varbinary':
            case 'image':
            case 'bytea':
                return true;
            default:
                return false;
        }
    }

    /**
     * Returns the Unicode prefix (N) if the field type requires it, otherwise returns an empty string.
     */
    get UnicodePrefix(): string {
        if (this.RequiredUnicodePrefix) {
            return 'N';
        }
        else {
            return '';
        }   
    }

    /**
     * Returns true if the field type requires a Unicode prefix (N) when used in a SQL statement.
     */
    get RequiredUnicodePrefix(): boolean {
        switch (this.Type.trim().toLowerCase()) {
            case 'nchar':
            case 'nvarchar':
            case 'ntext':
                return true;
            default: 
                return false;
        }
    }

    /**
     * Returns true if the field type requires quotes around the value when used in a SQL statement
     */
    get NeedsQuotes(): boolean {
        switch (this.TSType) {
            case EntityFieldTSType.Number:
            case EntityFieldTSType.Boolean:
                return false;
            default:
                return true;
        }
    }

    /**
     * For fields in the database that have characters invalid for SQL identifiers in them, we need to replace those characters with _ in order to create variables for stored procedures. 
     * This property returns a consistent CodeName you can use everywhere to refer to the field when generated variable names
     */
    private _codeName: string = null
    get CodeName(): string {
        if (this._codeName === null) {
            this._codeName = CodeNameFromString(this.Name);
        }

        return this._codeName;
    }

    get GraphQLType(): EntityFieldGraphQLType {
        switch (TypeScriptTypeFromSQLType(this.Type).toLowerCase()) {
            case "number":
                // either an int or float if not an int
                switch (this.Type.toLowerCase().trim()) {
                    case "int": case "smallint": case "tinyint": case "bigint":
                        return EntityFieldGraphQLType.Int
                    default:
                        return EntityFieldGraphQLType.Float
                }
            case "boolean":
                return EntityFieldGraphQLType.Boolean
            case "date":
                return EntityFieldGraphQLType.Timestamp
            default:
                return EntityFieldGraphQLType.String
        }
    }

    /**
     * Returns a string with the full SQL data type that combines, as appropriate, Type, Length, Precision and Scale where these attributes are relevant to the Type
     */
    get SQLFullType(): string {
        return SQLFullType(this.Type, this.Length, this.Precision, this.Scale);
    }

    get MaxLength(): number {
        return SQLMaxLength(this.Type, this.Length);
    }

    /**
     * Byte cap of a binary column (`binary(n)` / `varbinary(n)`), or 0 when it has none
     * (`varbinary(MAX)`, `image`, `bytea`). The binary counterpart of {@link MaxLength}.
     */
    get MaxByteLength(): number {
        return SQLMaxByteLength(this.Type, this.Length);
    }

    get ReadOnly(): boolean {
        // Note: IsVirtual is intentionally NOT checked here. For IS-A (table-per-type) inheritance,
        // parent entity fields on child entities are marked IsVirtual=1 (they don't exist in the
        // child's base table) but ARE editable via the parent save chain. The AllowUpdateAPI flag
        // already correctly distinguishes editable IS-A parent fields (AllowUpdateAPI=1) from
        // truly read-only virtual fields like joined display names (AllowUpdateAPI=0).
        return !this.AllowUpdateAPI ||
               this.IsPrimaryKey ||
               this.IsSpecialDateField ||
               this.IsSpecialUserAuditField;
    }

    /**
     * True when {@link ExtendedType} is any Geo* tag (`Geo`, `GeoLatitude`, `GeoAddress`, …).
     * Used by maps, distance, and GeoCodeSyncService. Display-only virtuals still count.
     */
    get IsGeoExtendedType(): boolean {
        const t = this.ExtendedType;
        return typeof t === 'string' && t.startsWith('Geo');
    }

    /**
     * A Geo* field that can be written on Save. GeoCodeSyncService only runs when the
     * entity has at least one of these. Virtual / AllowUpdateAPI=0 fields (PrimaryAddress*,
     * `__mj_Latitude`, embedded `__mj_Latitude_{FK}`) are display-only — maps still use them.
     */
    get IsWritableGeoField(): boolean {
        return this.IsGeoExtendedType && !this.IsVirtual && !!this.AllowUpdateAPI;
    }

    /**
     * Native (table) latitude column — `ExtendedType=GeoLatitude`, or legacy `Geo` named Latitude.
     */
    get IsNativeLatitudeField(): boolean {
        if (this.IsVirtual) return false;
        if (this.ExtendedType === 'GeoLatitude') return true;
        return this.ExtendedType === 'Geo' && /^lat(itude)?$/i.test(this.Name);
    }

    /**
     * Native (table) longitude column — `ExtendedType=GeoLongitude`, or legacy `Geo` named Long*.
     */
    get IsNativeLongitudeField(): boolean {
        if (this.IsVirtual) return false;
        if (this.ExtendedType === 'GeoLongitude') return true;
        return this.ExtendedType === 'Geo' && /^(lng|lon|long|longitude)$/i.test(this.Name);
    }

    /**
     * Helper method that returns true if the field is one of the special reserved MJ date fields for tracking CreatedAt and UpdatedAt timestamps as well as the DeletedAt timestamp used for entities that
     * have DeleteType=Soft. This is only used when the entity has TrackRecordChanges=1 or for entities where DeleteType=Soft
     */
    get IsSpecialDateField(): boolean {
        return this.IsCreatedAtField || this.IsUpdatedAtField || this.IsDeletedAtField;
    }

    private _isCreatedAtFieldCache: boolean | undefined = undefined;
    private _isUpdatedAtFieldCache: boolean | undefined = undefined;
    private _isDeletedAtFieldCache: boolean | undefined = undefined;
    private _isCreatedByUserIDFieldCache: boolean | undefined = undefined;
    private _isUpdatedByUserIDFieldCache: boolean | undefined = undefined;
    private _isUniqueIdentifierCache: boolean | undefined = undefined;
    private _fixedWidthColumnCache: boolean | undefined = undefined;

    /**
     * Returns true if the field is one of the special reserved MJ user-audit fields
     * (`__mj_CreatedByUserID` or `__mj_UpdatedByUserID`) managed by CodeGen and populated
     * from the database session context (`mj.user_id`).
     */
    get IsSpecialUserAuditField(): boolean {
        return this.IsCreatedByUserIDField || this.IsUpdatedByUserIDField;
    }

    /**
     * Returns true if the field is the reserved `__mj_CreatedByUserID` field populated from
     * database session context on record creation.
     */
    get IsCreatedByUserIDField(): boolean {
        if (this._isCreatedByUserIDFieldCache !== undefined) return this._isCreatedByUserIDFieldCache;
        this._isCreatedByUserIDFieldCache = this.Name.trim().toLowerCase() === EntityInfo.CreatedByUserIDFieldName.trim().toLowerCase();
        return this._isCreatedByUserIDFieldCache;
    }

    /**
     * Returns true if the field is the reserved `__mj_UpdatedByUserID` field populated from
     * database session context on record creation and update.
     */
    get IsUpdatedByUserIDField(): boolean {
        if (this._isUpdatedByUserIDFieldCache !== undefined) return this._isUpdatedByUserIDFieldCache;
        this._isUpdatedByUserIDFieldCache = this.Name.trim().toLowerCase() === EntityInfo.UpdatedByUserIDFieldName.trim().toLowerCase();
        return this._isUpdatedByUserIDFieldCache;
    }

    /**
     * Returns true if the field is the CreatedAt field, a special field that is used to track the creation date of a record. This is only used when the entity has TrackRecordChanges=1
     */
    get IsCreatedAtField(): boolean {
        if (this._isCreatedAtFieldCache !== undefined) return this._isCreatedAtFieldCache;
        this._isCreatedAtFieldCache = this.Name.trim().toLowerCase() === EntityInfo.CreatedAtFieldName.trim().toLowerCase();
        return this._isCreatedAtFieldCache;
    }
    /**
     * Returns true if the field is the UpdatedAt field, a special field that is used to track the last update date of a record. This is only used when the entity has TrackRecordChanges=1
     */
    get IsUpdatedAtField(): boolean {
        if (this._isUpdatedAtFieldCache !== undefined) return this._isUpdatedAtFieldCache;
        this._isUpdatedAtFieldCache = this.Name.trim().toLowerCase() === EntityInfo.UpdatedAtFieldName.trim().toLowerCase();
        return this._isUpdatedAtFieldCache;
    }

    /**
     * Returns true if the field is the DeletedAt field, a special field that is used to track the deletion date of a record. This is only used when the entity has DeleteType=Soft
     */
    get IsDeletedAtField(): boolean {
        if (this._isDeletedAtFieldCache !== undefined) return this._isDeletedAtFieldCache;
        this._isDeletedAtFieldCache = this.Name.trim().toLowerCase() === EntityInfo.DeletedAtFieldName.trim().toLowerCase();
        return this._isDeletedAtFieldCache;
    }

    /**
     * Returns true if the field is a GUID/UUID column in the database.
     * Accepts both the SQL Server type name (`uniqueidentifier`) and the
     * PostgreSQL type name (`uuid`) — on PG the metadata `Type` is reported as
     * `uuid`, so a `uniqueidentifier`-only check would miss every UUID column.
     */
    get IsUniqueIdentifier(): boolean {
        if (this._isUniqueIdentifierCache !== undefined) return this._isUniqueIdentifierCache;
        const t = this.Type.trim().toLowerCase();
        this._isUniqueIdentifierCache = t === 'uniqueidentifier' || t === 'uuid';
        return this._isUniqueIdentifierCache;
    }

    /**
     * Returns the canonical string lookup key for a value of this field when matching records
     * across heterogeneous sources (e.g., SQL Server upper-case vs. PostgreSQL lower-case UUIDs,
     * while preserving exact case for non-UUID string keys).
     */
    public FormatCanonicalValue(value: unknown): string {
        return CanonicalPrimaryKeyValue(String(value ?? ''), this.IsUniqueIdentifier);
    }

    /**
     * Returns true if the field's SQL type is **fixed-width / space-padded**
     * (SQL Server `char`/`nchar`, PostgreSQL `char`/`character`/`bpchar`).
     *
     * Authoritative source is `@memberjunction/sql-dialect` so the list of
     * fixed-width types stays in one place per dialect. `BaseEntity` reads
     * this on value-set to rtrim padding the DB returned, preventing
     * spurious dirty-flagging when application code stores the logical
     * (un-padded) form of the value.
     */
    get FixedWidthColumn(): boolean {
        if (this._fixedWidthColumnCache !== undefined) return this._fixedWidthColumnCache;
        this._fixedWidthColumnCache = IsFixedWidthStringSQLType(this.Type);
        return this._fixedWidthColumnCache;
    }

    private _owningEntity: EntityInfo | null = null;

    /**
     * Records the owning {@link EntityInfo} so field-level index helpers
     * ({@link IsIndexed}, {@link IsLeadingIndexColumn}) can inspect `EntityInfo.Indexes`
     * without consulting a global provider.
     */
    public SetOwningEntity(entity: EntityInfo): void {
        this._owningEntity = entity;
    }

    private matchesIndexField(indexField: EntityIndexFieldInfo): boolean {
        if (indexField.IsExpression) {
            return false;
        }
        if (this.ID && indexField.EntityFieldID) {
            return UUIDsEqual(this.ID, indexField.EntityFieldID);
        }
        if (this.Name && indexField.EntityField) {
            return this.Name.trim().toLowerCase() === indexField.EntityField.trim().toLowerCase();
        }
        return false;
    }

    /**
     * True when this field appears as a `Key` column in at least one `Active` database index
     * on the owning entity. `Include`-only columns, `Proposed`/`Rejected` indexes, and
     * expression key parts do not count.
     */
    get IsIndexed(): boolean {
        if (!this._owningEntity) {
            return false;
        }
        return this._owningEntity.IsFieldIndexed(this);
    }

    /**
     * True when this field is the leading (first `Key`) column of at least one `Active`
     * database index on the owning entity. An index whose first key part is an expression
     * does not make a subsequent column the leading column.
     */
    get IsLeadingIndexColumn(): boolean {
        if (!this._owningEntity) {
            return false;
        }
        return this._owningEntity.IsFieldLeadingIndexColumn(this);
    }

    /**
     * Returns true if the field has a default value set
     */
    get HasDefaultValue(): boolean {
        return this.DefaultValue && this.DefaultValue.trim().length > 0
    }

    /**
     * Returns true when the field's `spUpdate` / `spCreate` procedure
     * exposes a `<Param>_Clear` companion parameter — i.e. the field is
     * nullable and has a non-NULL database default.
     *
     * Codegen emits the companion so a caller can disambiguate
     * "leave unchanged / apply default" (omit the parameter) from
     * "explicitly set this column to NULL" (`<Param>_Clear = 1`).
     * Without it, the SP body's `ISNULL(@Param, [Col])` merge silently
     * substitutes the existing value or default, and a literal NULL
     * could never be persisted.
     *
     * Save-time callers in the data providers use this to decide whether
     * to also emit the `_Clear` companion parameter when the entity
     * intentionally sets such a field to NULL. Stays in sync with
     * `CodeGenLib`'s `needsClearCompanion`.
     *
     * Note: relies on `DefaultValue` already being normalized by
     * `ExtractActualDefaultValue` at populate time — that helper strips
     * the DB's wrapping parens and converts a literal `NULL` default to
     * JS `null`. So if `HasDefaultValue` is true, the default is
     * guaranteed to be non-NULL.
     */
    get NeedsClearCompanion(): boolean {
        return this.AllowsNull;
    }

    /**
     * Returns true when this field appears as a parameter in the entity's
     * `spCreate` (when `isUpdate=false`) or `spUpdate` (when `isUpdate=true`)
     * stored procedure.
     *
     * This is the **single source of truth** for the SP parameter contract,
     * consumed by both:
     *
     *   • **CodeGen**, when emitting the SP body (which `@params` to declare
     *     and which columns to `INSERT`/`UPDATE`), and
     *   • **Runtime data providers**, via the `RenderSaveCallBinding` hook
     *     implemented by `SQLServerDataProvider` and `PostgreSQLDataProvider`
     *     (orchestrated by `GenericDatabaseProvider.GenerateSaveSQL`), when
     *     building the EXEC / parameter list passed to the SP.
     *
     * Keeping both sides on the same predicate guarantees the SP signature
     * and the call-site argument list always agree. Drift between them
     * surfaces as a SQL Server "Procedure or function ... has too many
     * arguments specified" error at save time (or its PG equivalent).
     *
     * **Exclusion rules** (in order):
     *
     *   • `IsVirtual` — view-only / joined columns. Not present in the base
     *     table; the SP body never references them. Also covers IS-A parent
     *     fields on child entities — those are saved via the parent's SP,
     *     not the child's, so they must not appear in the child's SP params.
     *   • `IsComputed` — SQL Server computed columns and PG generated
     *     columns. Physically present in the base table but read-only at
     *     the SQL layer (`INSERT`/`UPDATE` cannot target them). Today
     *     `IsComputed=1` implies `IsVirtual=1`, but checking both is
     *     defensive against future decoupling of the flags.
     *   • `IsSpecialDateField` — `__mj_CreatedAt`, `__mj_UpdatedAt`,
     *     `__mj_DeletedAt`. Set inside the SP body / trigger from
     *     `GETUTCDATE()` rather than by the caller.
     *   • Non-PK fields without `AllowUpdateAPI` — by definition not
     *     callable via the SP signature.
     *
     * **PK handling**:
     *
     *   • On **update**, the PK is always a parameter (required to identify
     *     the row).
     *   • On **create**, the PK is a parameter only when it's NOT
     *     auto-increment — the SP body declares it with a default so the
     *     caller can either supply a value or let the database default fire
     *     (e.g. `NEWSEQUENTIALID()`). For auto-increment PKs, the SP
     *     intentionally doesn't expose the PK as a parameter.
     *
     * @param isUpdate `true` for `spUpdate`, `false` for `spCreate`.
     */
    public IsSPParameter(isUpdate: boolean): boolean {
        if (this.IsVirtual) return false;
        if (this.IsComputed) return false;
        if (this.IsSpecialDateField) return false;
        if (this.IsSpecialUserAuditField) return false;
        if (this.IsPrimaryKey) {
            return isUpdate || !this.AutoIncrement;
        }
        return this.AllowUpdateAPI;
    }

    /**
     * Returns true if the field is a "special" field (see list below) and is handled inside the DB layer and should be ignored in validation by the BaseEntity architecture
     * Also, we skip validation if we have a field that is:
     *  - the primary key
     *  - an autoincrement field
     *  - the field is virtual
     *  - the field is readonly
     *  - the field is a special date field
     */
    get SkipValidation(): boolean {
        const name: string = this.Name.toLowerCase().trim(); 

        return this.IsSpecialDateField ||
               this.IsSpecialUserAuditField ||
               this.IsPrimaryKey ||
               this.AutoIncrement === true ||
               this.IsVirtual === true ||
               this.ReadOnly === true;
    }


    /**
     * Returns the DisplayName if it exists, otherwise returns the Name.
     */
    get DisplayNameOrName(): string {
        return this.DisplayName ? this.DisplayName : this.Name;
    }


    /**
     * Formats a value based on the parameters passed in. This is a wrapper utility method that already know the SQL type from the entity field definition and simply calls the generic FormatValue() function that is also exported by @memberjunction/core
     * @param value - Value to format
     * @param decimals Number of decimals to show, defaults to 2
     * @param currency Currency to use when formatting, defaults to USD
     * @param maxLength Maximum length of the string to return, if the formatted value is longer than this length then the string will be truncated and the trailingChars will be appended to the end of the string 
     * @param trailingChars Only used if maxLength is > 0 and the string being formatted is > maxLength, this is the string that will be appended to the end of the string to indicate that it was truncated, defaults to "..."
     * @returns either the original string value or a formatted version. If the format cannot be applied an an exception occurs it is captured and the error is put to the log, and the original value is returned
     */
    public FormatValue(value: any, 
                       decimals: number = 2, 
                       currency: string = 'USD', 
                       maxLength: number = 0, 
                       trailingChars: string = "..."): string {
        return FormatValue(this.Type, value, decimals, currency, maxLength, trailingChars);
    }

    /** A restored field parses its default as SQL again. Quote literals only when a
     * second parse would change them (for example, the string 'NULL' or '(1)'). */
    public override toJSON(): Record<string, unknown> {
        const row = super.toJSON();
        const value = this.DefaultValue;
        if (value && ExtractActualDefaultValue(value) !== value) {
            row.DefaultValue = `'${value}'`;
        }
        return row;
    }

    constructor(initData: any = null) {
        super();
        if (initData) {
            this.copyInitData(initData, entityFieldChildKeys);

            // Lazy-construct EntityFieldValueInfo objects — stash raw data now,
            // construct typed instances on first access via the getter.
            // This eliminates ~36,000 object constructions during startup deserialization.
            const efv = initData.EntityFieldValues || initData._EntityFieldValues;
            if (efv && efv.length > 0) {
                this._rawEntityFieldValues = efv;
                this._entityFieldValuesConstructed = false;
                this._EntityFieldValues = []; // placeholder until getter is called
            } else {
                this._EntityFieldValues = [];
                this._entityFieldValuesConstructed = true;
            }

            // Field-level security records. Constructed eagerly rather than lazily (unlike
            // EntityFieldValues above) because the array is empty for virtually every field in
            // every deployment — there is no ~36,000-object construction cost to defer, and
            // HasFieldPermissions is read on enforcement paths where a lazy hydration check
            // would cost more than the construction it avoids.
            const efp = initData.EntityFieldPermissions || initData._FieldPermissions || initData.FieldPermissions;
            if (efp && efp.length > 0) {
                this._fieldPermissions = efp.map((p: Record<string, unknown>) => new EntityFieldPermissionInfo(p));
            }
        }
    }



    /**
     * This static factory method is used to check to see if the entity field in question is active or not
     * If it is not active, it will throw an exception or log a warning depending on the status of the entity field being
     * either Deprecated or Disabled.
     * @param entityField - the EntityFieldInfo object to check the status of 
     * @param callerName - the name of the caller that is calling this method, used for logging purposes such as EntityField::constructor as an example.
     */
    public static AssertEntityFieldActiveStatus(entityField: EntityFieldInfo, callerName: string) {
        if (!entityField) {
            throw new Error(`Entity must be provided to call AssertEntityFieldActiveStatus. Caller: ${callerName}`);
        }
        if (entityField.Status === 'Active') {
            return; // no need to check further, the field is active
        }

        if (entityField.Status?.trim().toLowerCase() === 'deprecated') {
            // Record deprecation warning - will be batched and displayed after debounce period
            WarningManager.Instance.RecordFieldDeprecationWarning(
                entityField.Entity,
                entityField.Name,
                callerName
            );
        }
        else if (entityField.Status?.trim().toLowerCase() === 'disabled') {
            // console.error and throw the exception
            const exceptionString = `${callerName}: Entity Field ${entityField.Entity}.${entityField.Name} is disabled and cannot be used.`;
            LogError(exceptionString);
            throw new Error(exceptionString);
        }
    }    

    /**
     * Readonly array of SQL date/time functions that return the current date/time.
     * Includes both SQL Server and PostgreSQL variants.
     */
    private static readonly SQL_CURRENT_DATE_FUNCTIONS: readonly string[] = [
        'getdate()',
        'getutcdate()',
        'sysdatetimeoffset()',
        'current_timestamp',
        'sysdatetime()',
        'sysutcdatetime()',
        'now()',
        'clock_timestamp()',
        'statement_timestamp()',
        'transaction_timestamp()'
    ] as const;

    /**
     * Checks if a default value is a SQL Server function that returns the current date/time
     * @param defaultValue - The default value to check
     * @returns true if the default value is a SQL current date/time function, false otherwise
     */
    public static IsDefaultValueSQLCurrentDateFunction(defaultValue: string | null | undefined): boolean {
        if (!defaultValue) {
            return false;
        }

        // Trim and lowercase the value for comparison
        const normalizedValue = defaultValue.trim().toLowerCase();
        
        // Check if the normalized value contains any of our known current date functions
        // Using includes() because the value might be wrapped in parentheses like (getdate())
        return EntityFieldInfo.SQL_CURRENT_DATE_FUNCTIONS.some(func => 
            normalizedValue.includes(func)
        );
    }

    private static readonly PG_TYPED_LITERAL_REGEX = /^'((?:[^']|'')*)'::[A-Za-z][\w "()\[\],]*$/;
    private _parsedDefaultValueCache: {
        source: unknown;
        hasValue: boolean;
        value: unknown;
        isCurrentDateFunction: boolean;
    } | undefined = undefined;

    /**
     * Parses a field's SQL DefaultValue into its runtime JS representation.
     * Exposed as a static helper so unit tests passing plain-object mocks for EntityFieldInfo
     * work identically to real EntityFieldInfo instances.
     */
    public static ParseDefaultValue(
        field: Pick<EntityFieldInfo, 'DefaultValue' | 'TSType' | 'Entity' | 'Name'> & Partial<Pick<EntityFieldInfo, 'IsUniqueIdentifier' | 'IsSpecialDateField' | 'Type'>>
    ): { source: unknown; hasValue: boolean; value: unknown; isCurrentDateFunction: boolean } {
        const rawDefault = field.DefaultValue;
        if (!rawDefault) {
            return { source: rawDefault, hasValue: true, value: null, isCurrentDateFunction: false };
        }

        if (field.TSType === EntityFieldTSType.Boolean) {
            const val = typeof rawDefault === 'string' &&
                (rawDefault.trim() === '1' || rawDefault.trim().toLowerCase() === 'true');
            return { source: rawDefault, hasValue: true, value: val, isCurrentDateFunction: false };
        }

        if (field.TSType === EntityFieldTSType.Number) {
            const num = Number(rawDefault);
            if (!isNaN(num)) {
                return { source: rawDefault, hasValue: true, value: num, isCurrentDateFunction: false };
            }
            if (typeof rawDefault === 'string' && rawDefault.trim().toLowerCase() === 'null') {
                return { source: rawDefault, hasValue: true, value: null, isCurrentDateFunction: false };
            }
            return { source: rawDefault, hasValue: false, value: undefined, isCurrentDateFunction: false };
        }

        const isUniqueId = field.IsUniqueIdentifier !== undefined
            ? field.IsUniqueIdentifier
            : (typeof field.Type === 'string' && (field.Type.trim().toLowerCase() === 'uniqueidentifier' || field.Type.trim().toLowerCase() === 'uuid'));
        if (isUniqueId) {
            return { source: rawDefault, hasValue: true, value: null, isCurrentDateFunction: false };
        }

        if (field.TSType === EntityFieldTSType.Date) {
            if (typeof rawDefault === 'string' && rawDefault.trim().length > 0) {
                const temp = new Date(rawDefault);
                if (!isNaN(temp.getTime())) {
                    return { source: rawDefault, hasValue: true, value: temp, isCurrentDateFunction: false };
                }
                if (EntityFieldInfo.IsDefaultValueSQLCurrentDateFunction(rawDefault)) {
                    if (field.IsSpecialDateField) {
                        return { source: rawDefault, hasValue: true, value: null, isCurrentDateFunction: false };
                    }
                    return { source: rawDefault, hasValue: true, value: null, isCurrentDateFunction: true };
                }
                throw new Error(`Invalid default value for ${field.Entity}.${field.Name} of ${rawDefault}. Default values for date fields must be a valid date or a getdate() type default`);
            }
            return { source: rawDefault, hasValue: false, value: undefined, isCurrentDateFunction: false };
        }

        const dv = typeof rawDefault === 'string' ? rawDefault.trim() : String(rawDefault);
        const m = dv.match(EntityFieldInfo.PG_TYPED_LITERAL_REGEX);
        const strVal = m ? m[1].replace(/''/g, "'") : rawDefault;
        return { source: rawDefault, hasValue: true, value: strVal, isCurrentDateFunction: false };
    }

    /**
     * Parses and memoizes the SQL DefaultValue into its runtime JS representation once per
     * EntityFieldInfo instead of re-parsing (trimming, regex matching, Number/Date parsing)
     * on every EntityField instantiation.
     */
    public GetParsedDefaultValue(): { hasValue: boolean; value: unknown; isCurrentDateFunction: boolean } {
        const rawDefault = this.DefaultValue;
        if (this._parsedDefaultValueCache !== undefined && this._parsedDefaultValueCache.source === rawDefault) {
            return this._parsedDefaultValueCache;
        }
        this._parsedDefaultValueCache = EntityFieldInfo.ParseDefaultValue(this);
        return this._parsedDefaultValueCache;
    }
}

const _emptyStringSet: Set<string> = new Set<string>();
const _userRoleIdSetCache = new WeakMap<UserInfo, {
    rolesRef: UserRoleInfo[] | undefined;
    rolesLen: number;
    firstRoleId: string | undefined;
    lastRoleId: string | undefined;
    rolesKey: string;
    roleIds: Set<string>;
}>();

function getUserRoleIdSet(user: UserInfo | null | undefined): Set<string> {
    if (!user?.UserRoles || user.UserRoles.length === 0) {
        return _emptyStringSet;
    }
    const roles = user.UserRoles;
    const len = roles.length;
    const firstId = roles[0]?.RoleID;
    const lastId = roles[len - 1]?.RoleID;
    const cached = _userRoleIdSetCache.get(user);
    if (
        cached &&
        cached.rolesRef === roles &&
        cached.rolesLen === len &&
        cached.firstRoleId === firstId &&
        cached.lastRoleId === lastId
    ) {
        return cached.roleIds;
    }
    const roleIds = new Set<string>();
    let rolesKey = '';
    for (let i = 0; i < len; i++) {
        const rid = roles[i]?.RoleID;
        rolesKey += `${rid ?? ''}|`;
        if (rid) {
            roleIds.add(rid.trim().toLowerCase());
        }
    }
    _userRoleIdSetCache.set(user, { rolesRef: roles, rolesLen: len, firstRoleId: firstId, lastRoleId: lastId, rolesKey, roleIds });
    return roleIds;
}

const _entityFieldIndexCache = new WeakMap<EntityInfo, {
    fieldsRef: EntityFieldInfo[];
    fieldsLen: number;
    byName: Map<string, number>;
    byCodeName: Map<string, number>;
}>();

/**
 * One memoized set of denied-field answers for an (entity, user) pair, valid while the
 * field-security generation, the entity's field list, its resolved IS-A ancestors and the user's
 * roles are what they were when it was filled.
 */
type DeniedFieldsMemoEntry = {
    fieldsRef: EntityFieldInfo[];
    generation: number;
    ancestors: readonly EntityInfo[];
    rolesKey: string;
    read?: Set<string>;
    update?: Set<string>;
    create?: Set<string>;
};

type EntityUserPermissionsMemoEntry = {
    generation: number;
    permissionsRef: EntityPermissionInfo[];
    permissionsLen: number;
    permissionsStamp: number;
    firstPermRoleId: string | null | undefined;
    lastPermRoleId: string | null | undefined;
    roleIdsRef: Set<string>;
    apiFlags: number;
    result: EntityUserPermissionInfo;
};

const _entityUserPermissionsCache = new WeakMap<EntityInfo, WeakMap<UserInfo, EntityUserPermissionsMemoEntry>>();

const _entityDeniedFieldsCache = new WeakMap<EntityInfo, WeakMap<UserInfo, DeniedFieldsMemoEntry>>();

/**
 * The field-security generation: one process-wide number that moves whenever an answer derived
 * from field-security configuration may have changed. It moves when an `EntityInfo` is built (a
 * metadata refresh rebuilds every entity), when an entity's {@link EntityInfo.EnableFieldLevelSecurity}
 * flag is assigned, and when {@link EntityInfo.InvalidateFieldSecurityCache} is called. Every memo
 * of a field-security answer records the number it was filled under and is discarded once the
 * number has moved, so a memo is never served across any of those changes. Numbers only grow.
 */
let _fieldSecurityGeneration = 0;

/** Marks every memoized field-security answer stale (see {@link CurrentFieldSecurityGeneration}). */
function advanceFieldSecurityGeneration(): void {
    _fieldSecurityGeneration++;
}

/**
 * The current field-security generation. A memo of anything derived from field-security
 * configuration (denied sets, whether field security applies, a user's denial profile across a
 * catalog) is valid only while this returns the number the memo was filled under. It moves when an
 * `EntityInfo` is built, when an entity's `EnableFieldLevelSecurity` flag is assigned, and when
 * `EntityInfo.InvalidateFieldSecurityCache()` is called.
 */
export function CurrentFieldSecurityGeneration(): number {
    return _fieldSecurityGeneration;
}

/**
 * An entity's IS-A ancestors as {@link EntityInfo.ParentEntityInfo} resolves them, nearest first,
 * with what the resolution depended on: the field-security generation (which moves whenever any
 * `EntityInfo` is built, so a rebuilt ancestor is noticed), the provider it went through, that
 * provider's entity array and the entity's own `ParentID`.
 */
type LiveAncestorsMemo = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entities: EntityInfo[] | undefined;
    parentID: string | null;
    ancestors: readonly EntityInfo[];
};

const NO_ANCESTORS: readonly EntityInfo[] = Object.freeze([]);

/** Whether two ancestor lists hold the same entities, by identity, in the same order. */
function sameAncestors(a: readonly EntityInfo[], b: readonly EntityInfo[]): boolean {
    if (a === b) {
        return true;
    }
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

/**
 * The role IDs a user holds, in order, as one string: changes whenever a role is added, removed
 * or swapped. Field-level security reads nothing else about a user, so this, with
 * {@link CurrentFieldSecurityGeneration}, keys any memo of a user's field-security answers.
 */
export function FieldSecurityUserRolesKey(user: UserInfo): string {
    return userRolesKey(user);
}

function userRolesKey(user: UserInfo): string {
    const roles = user.UserRoles;
    if (!roles || roles.length === 0) {
        return '';
    }
    const len = roles.length;
    const firstId = roles[0]?.RoleID;
    const lastId = roles[len - 1]?.RoleID;
    const cached = _userRoleIdSetCache.get(user);
    if (
        cached &&
        cached.rolesRef === roles &&
        cached.rolesLen === len &&
        cached.firstRoleId === firstId &&
        cached.lastRoleId === lastId
    ) {
        return cached.rolesKey;
    }
    getUserRoleIdSet(user);
    return _userRoleIdSetCache.get(user)?.rolesKey ?? '';
}

const _entityChildEntitiesCache = new WeakMap<EntityInfo, {
    provider: IMetadataProvider | undefined;
    entitiesRef: EntityInfo[] | undefined;
    entitiesLen: number;
    children: EntityInfo[];
}>();

type RecordNameTemplateErrorType = RecordNameTemplateParseError | RecordNameTemplateValidationError;

type RecordNameTemplateMemoEntry = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entitiesRef: EntityInfo[] | undefined;
    entitiesLen: number;
    fieldsRef: EntityFieldInfo[];
    templateText: string | null;
    parsed: RecordNameTemplate | null;
    resolved: ResolvedRecordNameTemplate | null;
    error: RecordNameTemplateErrorType | null;
    sourceEntities: EntityInfo[];
    subjectField: EntityFieldInfo | null;
};

type RecordNameDependentsMemoEntry = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entitiesRef: EntityInfo[] | undefined;
    entitiesLen: number;
    dependents: EntityInfo[];
};

type RecordNameWithheldSurfaceMemoEntry = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entitiesRef: EntityInfo[] | undefined;
    entitiesLen: number;
    fieldsRef: EntityFieldInfo[];
    templateText: string | null;
    viewSources: string | null;
    hasSurface: boolean;
};

type RecordNameWithheldMemoEntry = {
    generation: number;
    provider: IMetadataProvider | undefined;
    entitiesRef: EntityInfo[] | undefined;
    entitiesLen: number;
    fieldsRef: EntityFieldInfo[];
    templateText: string | null;
    viewSources: string | null;
    apiKeyRowFilters: UserInfo['APIKeyRowFilters'];
    impersonated: boolean;
    rolesKey: string;
    withheld: Set<string>;
};

const _entityRecordNameTemplateCache = new WeakMap<EntityInfo, RecordNameTemplateMemoEntry>();
const _entityRecordNameDependentsCache = new WeakMap<EntityInfo, RecordNameDependentsMemoEntry>();
const _entityRecordNameWithheldSurfaceCache = new WeakMap<EntityInfo, RecordNameWithheldSurfaceMemoEntry>();
const _entityRecordNameWithheldCache = new WeakMap<EntityInfo, WeakMap<UserInfo, RecordNameWithheldMemoEntry>>();
const _entityRecordNameErrorLogged = new WeakMap<EntityInfo, { generation: number; templateText: string | null }>();
/** Memo for {@link EntityInfo.GetEffectiveDeniedReadFields}: valid while both underlying sets are the same objects. */
const _entityEffectiveDeniedReadCache = new WeakMap<EntityInfo, WeakMap<UserInfo, { denied: Set<string>; withheld: Set<string>; union: Set<string> }>>();



/**
 * Entity Document Type Info object has information about the document types that exist across all entities. When Entity Documents are created they are associated with a document type.
 */
/**
 * Defines types of documents that can be generated from entity data.
 * Supports various output formats for entity records.
 */
export class EntityDocumentTypeInfo extends BaseInfo {
    ID: string = null

    Name: string = null
    Description: string = null  
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    constructor (initData: any = null) {
        super()
        this.copyInitData(initData)
    }
}
 

/**
 * Metadata about a single field category: its icon and description.
 * Optionally indicates that the category contains fields inherited from an IS-A parent entity.
 */
export type FieldCategoryInfo = {
    /** Font Awesome icon class (e.g. "fa-solid fa-chart-line") */
    icon: string;
    /** Human-readable description of what this category contains */
    description: string;
    /** If set, this category contains fields inherited from an IS-A parent entity */
    inheritedFromEntityID?: string;
    /** Display name of the parent entity (for UI badges like "Inherited from Products") */
    inheritedFromEntityName?: string;
}

/**
 * Settings allow you to store key/value pairs of information that can be used to configure the behavior of the entity.
 */
/**
 * Stores entity-specific configuration settings.
 * Allows customization of how entities function within the system.
 */
export class EntitySettingInfo extends BaseInfo {   
    ID: string = null
    EntityID: string = null
    Name: string = null
    Value: string = null
    Comments: string = null
    __mj_CreatedAt: Date = null
    __mj_UpdatedAt: Date = null

    constructor (initData: any = null) {
        super()
        this.copyInitData(initData)
    }

}


/**
 * Catalog of all entities across all schemas.
 * Contains comprehensive metadata about each entity including its database mappings, security settings, and UI preferences.
 */
/** Backing list for {@link EntityInfo.ConfigurableAtCreationAttributes}. */
const ENTITY_CONFIGURABLE_AT_CREATION_ATTRIBUTES = [
    'IncludeInAPI', 'AllowUserSearchAPI', 'AllowCaching', 'TrackRecordChanges', 'AuditRecordAccess',
    'AuditViewRuns', 'AllowAllRowsAPI', 'AllowCreateAPI', 'AllowUpdateAPI', 'AllowDeleteAPI', 'UserViewMaxRows',
] as const satisfies readonly (keyof EntityInfo)[];

/** One of the entity flags in {@link EntityInfo.ConfigurableAtCreationAttributes}. */
export type EntityConfigurableAtCreationAttribute = typeof ENTITY_CONFIGURABLE_AT_CREATION_ATTRIBUTES[number];

/**
 * Record access governance model declared on `MJ: Entities.RecordAccessModel`.
 * - `'Catalog'`: zero `ReadRLSFilterID` rows on active `Allow` `EntityPermission`s; governed by entity-level RBAC.
 * - `'LegacyRowFilter'`: has at least one `ReadRLSFilterID` on an `Allow` `EntityPermission` without adopting `RecordAccessGrant`.
 * - `'RecordGrant'`: governs record access natively via `__mj.RecordAccessGrant` (+ optional `Containment` closure).
 */
export type EntityRecordAccessModel = 'Catalog' | 'LegacyRowFilter' | 'RecordGrant';

export class EntityInfo extends BaseInfo {
    /**
     * Unique identifier for the entity
     */
    public ID: string = null

    /**
     * Reserved for future use - parent entity for hierarchical relationships
     */
    public ParentID: string = null   
    /**
     * Unique name of the entity used throughout the system
     */
    public Name: string = null
    /**
     * Optional display name for the entity. If not provided, the entity Name will be used for display purposes.
     */
    public DisplayName: string = null
    /**
     * Optional suffix appended to entity names for display purposes
     */
    public NameSuffix: string = null
    /**
     * Detailed description of the entity's purpose and contents
     */
    public Description: string  = null
    /**
    * * Field Name: AutoUpdateDescription
    * * Display Name: Auto Update Description
    * * SQL Data Type: bit
    * * Default Value: 1
    * * Description: When set to 1 (default), whenever a description is modified in the underlying view (first choice) or table (second choice), the Description column in the entity definition will be automatically updated. If you never set metadata in the database directly, you can leave this alone. However, if you have metadata set in the database level for description, and you want to provide a DIFFERENT description in this entity definition, turn this bit off and then set the Description field and future CodeGen runs will NOT override the Description field here.
    */
    public AutoUpdateDescription: boolean = true
    /**
     * The underlying database table name this entity maps to
     */
    public BaseTable: string = null
    /**
     * The database view used as a "wrapper" for accessing this entity's data
     */
    public BaseView: string = null
    /**
     * Whether the base view is generated by CodeGen (true) or manually created (false)
     */
    public BaseViewGenerated: boolean = null
    /**
     * When set, CodeGen generates the entity's full base view under THIS name instead of
     * {@link BaseView}, and the application owns `BaseView` — which is expected to wrap it:
     *
     * ```sql
     * CREATE VIEW vwOrderHeaders AS
     * SELECT g.*, CASE WHEN ... END AS IsOverdue
     * FROM   vwOrderHeadersGenerated g
     * ```
     *
     * This is how an entity gets a custom base view WITHOUT inheriting the generated SQL. With
     * `BaseViewGenerated = 0` alone the application takes over the whole view — every related-entity
     * display join, the geo join, the recursive root-ID apply — and must hand-maintain it forever;
     * a foreign key added later then silently never appears, because nothing regenerates the join.
     * Naming an inner view keeps all of that regenerating underneath a thin, reviewable custom layer.
     *
     * NULL (the default, and every pre-existing entity) preserves the original behaviour exactly:
     * `BaseViewGenerated` alone decides whether CodeGen writes `BaseView`, and there is no second view.
     *
     * `BaseView` remains the public surface either way — field discovery, permissions and the
     * generated CRUD procedures all target it, so a column added by the custom layer becomes a
     * first-class virtual `EntityField`.
     */
    public GeneratedBaseViewName: string = null

    /**
     * The view CodeGen actually WRITES for this entity.
     *
     * Normally {@link BaseView}. When {@link GeneratedBaseViewName} is set, the generated SQL goes
     * there instead and `BaseView` belongs to the application, which layers over it — see
     * {@link HasLayeredBaseView}.
     *
     * Resolved in ONE place because the two names must never drift: several call sites decide where
     * to write the view, what to call the emitted file, and which object to refresh, and a
     * disagreement between any two of them produces a view that exists under a name nothing reads.
     *
     * Derived FROM {@link HasLayeredBaseView} rather than re-testing `GeneratedBaseViewName`, so the
     * two getters cannot disagree by construction. Testing the raw column here would diverge on a
     * name that differs from `BaseView` only by case: `HasLayeredBaseView` would say "not layered"
     * (it compares case-insensitively, because SQL Server object names are) while this getter
     * returned the differently-cased string — leaving CodeGen writing to one object while every
     * layering-gated code path believed there was no second view at all.
     */
    get GeneratedViewName(): string {
        if (this.HasLayeredBaseView) return this.GeneratedBaseViewName.trim();
        return this.BaseView ? this.BaseView : `vw${this.CodeName}`;
    }

    /**
     * True when this entity has a generated inner view with an application-owned `BaseView` on top.
     *
     * In that arrangement CodeGen still generates everything — related-entity display fields, geo
     * columns, recursive root-ID columns — into {@link GeneratedViewName}, so the custom layer stays
     * thin and does not go stale when the schema gains a foreign key.
     */
    get HasLayeredBaseView(): boolean {
        const layered = this.GeneratedBaseViewName?.trim();
        return !!layered && layered.toLowerCase() !== (this.BaseView ?? '').toLowerCase();
    }
    /**
     * Database schema that contains this entity's table and view
     */
    SchemaName: string = null
    /**
     * Case-stable canonical schema name, sourced from the app manifest (mj-app.json schema.name)
     * and persisted on SchemaInfo. When non-null it is used in place of SchemaName to derive the
     * schema prefix for the entity ClassName/CodeName and GraphQL type name, so PostgreSQL installs
     * (whose physical SchemaName is folded to lowercase) still produce PascalCase prefixes matching
     * the published, hand-cased entity packages. NULL means "no override" -> the prefix falls back
     * to SchemaName (every existing install, the core __mj schema, and SQL Server).
     */
    CanonicalSchemaName: string = null
    /**
     * If true, this is a virtual entity not backed by a physical database table
     */
    VirtualEntity: boolean = null
    /**
     * If set, this entity is backed by an external data source (Snowflake, MongoDB,
     * external SQL/PostgreSQL/MySQL, ...) and is read-only. Reads are proxied live
     * through the registered ExternalDataSourceReadRouter. Null = backed by the MJ database.
     */
    ExternalDataSourceID: string = null
    /**
     * Remote object name (table/view/collection) on the external system that backs
     * this entity. Resolved against the data source defaults when unqualified. Only
     * meaningful when ExternalDataSourceID is set.
     */
    ExternalObjectName: string = null
    /**
     * Whether to track all changes to records in the RecordChange table
     */
    TrackRecordChanges: boolean = null
    /**
     * When false (default), child types are disjoint — a record can only be one child type at a time.
     * When true, a record can simultaneously exist as multiple child types
     * (e.g., a Person can be both a Member and a Volunteer).
     * This flag is set on the **parent** entity and controls whether its children are exclusive.
     */
    AllowMultipleSubtypes: boolean = false
    /**
     * Optional JSON configuration specifying declarative prospective subtype resolution on an entity.
     * Stored in the SubtypeSelector column of Entity (shape = IEntitySubtypeSelectorConfig).
     */
    SubtypeSelector: string = null

    private _subtypeSelectorConfig: IEntitySubtypeSelectorConfig | null | undefined = undefined;
    private _subtypeSelectorRaw: string | null | undefined = undefined;

    /**
     * Parsed SubtypeSelector configuration, if configured.
     */
    get SubtypeSelectorConfig(): IEntitySubtypeSelectorConfig | null {
        if (this._subtypeSelectorConfig === undefined || this._subtypeSelectorRaw !== this.SubtypeSelector) {
            this._subtypeSelectorRaw = this.SubtypeSelector;
            if (this.SubtypeSelector && typeof this.SubtypeSelector === 'string') {
                try {
                    const parsed = JSON.parse(this.SubtypeSelector) as Record<string, unknown>;
                    if (parsed && typeof parsed['Path'] === 'string' && parsed['Path'].trim().length > 0) {
                        const config: IEntitySubtypeSelectorConfig = {
                            Path: parsed['Path'].trim(),
                            UseForLoadedRecords: this.parseSubtypeSelectorUseForLoadedRecords(parsed),
                        };
                        if (parsed['AutoEnsureOnSave'] !== undefined && parsed['AutoEnsureOnSave'] !== null) {
                            config.AutoEnsureOnSave = this.parseSubtypeSelectorBooleanFlag(parsed, 'AutoEnsureOnSave');
                        }
                        if (parsed['OnSubtypeChange'] !== undefined && parsed['OnSubtypeChange'] !== null) {
                            config.OnSubtypeChange = this.parseSubtypeSelectorChangeBehavior(parsed);
                        }
                        if (parsed['Driver'] !== undefined && parsed['Driver'] !== null) {
                            const driver = this.parseSubtypeSelectorDriver(parsed);
                            if (driver) {
                                config.Driver = driver;
                            }
                        }
                        if (parsed['FoldIntoForm'] !== undefined && parsed['FoldIntoForm'] !== null) {
                            config.FoldIntoForm = this.parseSubtypeSelectorBooleanFlag(parsed, 'FoldIntoForm');
                        }
                        if (parsed['UIDriver'] !== undefined && parsed['UIDriver'] !== null) {
                            const uiDriver = this.parseSubtypeSelectorUIDriver(parsed);
                            if (uiDriver) {
                                config.UIDriver = uiDriver;
                            }
                        }
                        this._subtypeSelectorConfig = config;
                    } else {
                        LogError(`EntityInfo '${this.Name}': SubtypeSelector JSON must contain a non-empty 'Path' string property. Found: ${this.SubtypeSelector}`);
                        this._subtypeSelectorConfig = null;
                    }
                } catch (err) {
                    LogError(`EntityInfo '${this.Name}': failed to parse SubtypeSelector JSON '${this.SubtypeSelector}': ${err instanceof Error ? err.message : String(err)}`);
                    this._subtypeSelectorConfig = null;
                }
            } else {
                this._subtypeSelectorConfig = null;
            }
        }
        return this._subtypeSelectorConfig;
    }

    /**
     * Reads the selector's optional `UseForLoadedRecords` flag. Only a JSON `true` turns load hints
     * on; a value of any other type is logged and leaves them off, so a quoted `"true"` can't look
     * like an opt-in that silently does nothing.
     */
    private parseSubtypeSelectorUseForLoadedRecords(parsed: Record<string, unknown>): boolean {
        const value = parsed['UseForLoadedRecords'];
        if (value === undefined || value === null || typeof value === 'boolean') {
            return value === true;
        }
        LogError(`EntityInfo '${this.Name}': SubtypeSelector 'UseForLoadedRecords' must be true or false, but is ${JSON.stringify(value)}. Loads of this entity won't use the selector.`);
        return false;
    }

    private parseSubtypeSelectorBooleanFlag(parsed: Record<string, unknown>, key: string): boolean {
        const value = parsed[key];
        if (typeof value === 'boolean') {
            return value;
        }
        LogError(`EntityInfo '${this.Name}': SubtypeSelector '${key}' must be true or false, but is ${JSON.stringify(value)}. Defaulting to false.`);
        return false;
    }

    private parseSubtypeSelectorChangeBehavior(parsed: Record<string, unknown>): SubtypeSelectorChangeBehavior {
        const value = parsed['OnSubtypeChange'];
        if (value === 'Refuse' || value === 'Replace') {
            return value;
        }
        LogError(`EntityInfo '${this.Name}': SubtypeSelector 'OnSubtypeChange' must be 'Refuse' or 'Replace', but is ${JSON.stringify(value)}. Defaulting to 'Refuse'.`);
        return 'Refuse';
    }

    private parseSubtypeSelectorDriver(parsed: Record<string, unknown>): IEntitySubtypeDriverConfig | null {
        const raw = parsed['Driver'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const driverObj = raw as Record<string, unknown>;
            const path = driverObj['Path'];
            if (typeof path === 'string' && path.trim().length > 0) {
                const driver: IEntitySubtypeDriverConfig = { Path: path.trim() };
                const baseClass = driverObj['BaseClass'];
                if (baseClass !== undefined && baseClass !== null) {
                    if (typeof baseClass === 'string' && baseClass.trim().length > 0) {
                        driver.BaseClass = baseClass.trim();
                    } else {
                        LogError(`EntityInfo '${this.Name}': SubtypeSelector 'Driver.BaseClass' must be a non-empty string when provided, but is ${JSON.stringify(baseClass)}.`);
                    }
                }
                return driver;
            }
        }
        LogError(`EntityInfo '${this.Name}': SubtypeSelector 'Driver' must be an object with a non-empty 'Path' string, but is ${JSON.stringify(raw)}.`);
        return null;
    }

    private parseSubtypeSelectorUIDriver(parsed: Record<string, unknown>): IEntitySubtypeUIDriverConfig | null {
        const raw = parsed['UIDriver'];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const uiDriverObj = raw as Record<string, unknown>;
            const path = uiDriverObj['Path'];
            if (typeof path === 'string' && path.trim().length > 0) {
                return { Path: path.trim() };
            }
        }
        LogError(`EntityInfo '${this.Name}': SubtypeSelector 'UIDriver' must be an object with a non-empty 'Path' string, but is ${JSON.stringify(raw)}.`);
        return null;
    }
    /**
     * Whether to audit when users access records from this entity
     */
    AuditRecordAccess: boolean = null
    /**
     * Whether to audit when views are run against this entity
     */
    AuditViewRuns: boolean = null
    /**
     * Whether every change to this entity's rows fires a `BaseEntity` event. True (the default)
     * declares that all mutations flow through `BaseEntity.Save()`/`Delete()`, so a cached copy
     * kept current by those events can be trusted. False declares that rows can change without an
     * event: raw SQL, a stored procedure (e.g. Record Changes created by
     * `spCreateRecordChange_Internal`), or another application writing the same table.
     *
     * Each cache layer responds to `false` in the way that suits it:
     * - **Server RunView cache:** does not cache the entity, since re-validating would cost as
     *   much as running the query.
     * - **Client RunView cache:** caches as before; every read is validated against the database.
     * - **Engine caches (`BaseEngine`):** keep the rows, and the engine sweep re-checks them on its
     *   interval. The user cache and the metadata sweep do the same for their entities.
     *
     * To keep an entity out of caching altogether, set {@link AllowCaching} to false instead.
     * Setting any `AllowDirectSQL*` flag requires this to be false (a database CHECK enforces it).
     */
    TrustServerCacheCompletely: boolean = true
    /**
     * Controls whether this entity participates in server-side and client-side
     * caching at all. When false (default for non-__mj entities), the entire
     * cache code path is short-circuited: no PreRunView cache check, no
     * auto-cache storage, no HandleBaseEntityEvent fingerprint scan, no
     * client-side IndexedDB cache. Zero overhead on hot save/query paths.
     */
    AllowCaching: boolean = false
    /**
     * Whether field-level (column-level) security is enforced for this entity.
     *
     * This is the single gate every field-security enforcement point checks first, and it is
     * explicit — never inferred from whether permission rows happen to exist. It is `false` for
     * nearly every entity in nearly every deployment, so enforcement collapses to one boolean
     * test: no field iteration, no aggregation, no allocation.
     *
     * Turning it on snapshots the entity's existing entity-level permissions into per-field
     * rows, so enabling changes no behavior until an administrator tightens a field. Turning it
     * off leaves the rows in place, inactive, so re-enabling does not lose the configuration.
     *
     * Assigning it moves the field-security generation ({@link CurrentFieldSecurityGeneration}),
     * so every memoized field-security answer that read the old value is recomputed.
     */
    public get EnableFieldLevelSecurity(): boolean {
        return this._enableFieldLevelSecurity;
    }
    public set EnableFieldLevelSecurity(value: boolean) {
        this._enableFieldLevelSecurity = value;
        advanceFieldSecurityGeneration();
    }
    private _enableFieldLevelSecurity: boolean = false
    /**
     * Whether this entity is available through the GraphQL API
     */
    IncludeInAPI: boolean = false
    /**
     * If true, allows querying all rows without pagination limits via API
     */
    AllowAllRowsAPI: boolean = false
    /**
     * Global flag controlling whether records can be updated via API
     */
    AllowUpdateAPI: boolean = false
    /**
     * Global flag controlling whether records can be created via API
     */
    AllowCreateAPI: boolean = false
    /**
     * Global flag controlling whether records can be deleted via API
     */
    AllowDeleteAPI: boolean = false
    /**
     * Whether rows may be INSERTed by SQL that does not go through {@link BaseEntity}.Save() —
     * bulk loads, ETL/integration sync, or rows created as a side effect of a stored procedure.
     *
     * `false` (the default, and every entity that has not opted in) means all inserts are expected
     * to flow through `BaseEntity`, which is the only path where record-change tracking, entity
     * actions, validation and cache invalidation actually run.
     *
     * **This DECLARES intent; it enforces nothing.** No constraint, trigger or grant prevents
     * anyone from executing SQL. It exists so the code paths and tooling that *choose* to honour
     * the platform contract — bulk/ETL and integration sync, record-set processing, and generators
     * or agents authoring SQL — have one authoritative answer instead of tribal knowledge.
     *
     * A database CHECK requires {@link TrackRecordChanges} and {@link TrustServerCacheCompletely}
     * to both be `false` when this is set, because a direct insert produces neither an audit row
     * nor a cache-invalidation event — leaving either on yields an audit trail that looks complete
     * but is not, and a server cache that serves stale rows indefinitely.
     */
    AllowDirectSQLInsert: boolean = false
    /**
     * Whether rows may be UPDATEd by SQL that does not go through {@link BaseEntity}.Save() —
     * bulk backfills, integration sync, or maintenance routines.
     *
     * `false` (the default) means all updates are expected to flow through `BaseEntity`. See
     * {@link AllowDirectSQLInsert} for the full rationale, the "declares, does not enforce"
     * caveat, and the `TrackRecordChanges` / `TrustServerCacheCompletely` requirement.
     */
    AllowDirectSQLUpdate: boolean = false
    /**
     * Whether rows may be DELETEd by SQL that does not go through {@link BaseEntity}.Delete() —
     * purge and retention routines, or integration sync reconciling against a remote source.
     *
     * `false` (the default) means all deletes are expected to flow through `BaseEntity`. See
     * {@link AllowDirectSQLInsert} for the full rationale and the `TrackRecordChanges` /
     * {@link TrustServerCacheCompletely} requirement.
     *
     * Additionally requires {@link DeleteType} to be `'Hard'`: a direct `DELETE` removes the row
     * outright rather than setting `DeletedAt`, so sanctioning it on a soft-delete entity would
     * quietly defeat soft delete. A database CHECK refuses the combination.
     */
    AllowDirectSQLDelete: boolean = false
    /**
     * Default-OFF opt-in flag indicating whether this entity's fields may be targeted by
     * install-wide or Open App records in `MJ: Metadata Overrides`.
     *
     * Always defaults to `false` (fail-closed) on every existing and newly created entity.
     * Even when `true`, the compiled server-side security backstop
     * (`METADATA_OVERRIDE_DENYLISTED_ENTITIES` and `METADATA_OVERRIDE_EXCLUDED_FIELDS`)
     * always takes precedence.
     */
    AllowMetadataOverrides: boolean = false
    /**
     * If true, uses a custom resolver for GraphQL operations instead of standard CRUD
     */
    CustomResolverAPI: boolean = false
    /**
     * Whether users can search this entity through the search API
     */
    AllowUserSearchAPI: boolean = false
    /**
     * Whether full text search is enabled for this entity
     */
    public FullTextSearchEnabled: boolean = null
    /**
     * Whether CodeGen automatically updates FullTextSearchEnabled from database catalog/index availability.
     */
    public AutoUpdateFullTextSearch: boolean = true
    /**
     * Whether CodeGen automatically updates AllowUserSearchAPI from schema rules.
     */
    public AutoUpdateAllowUserSearchAPI: boolean = true
    /**
     * Whether external changes to records are detected.
     */
    public DetectExternalChanges: boolean = false
    /**
     * Name of the SQL Server full-text catalog used for searching
     */
    FullTextCatalog: string = null
    /**
     * Whether the full-text catalog is generated by CodeGen
     */
    FullTextCatalogGenerated: boolean = true
    /**
     * Name of the full-text index on this entity
     */
    FullTextIndex: string = null
    /**
     * Whether the full-text index is generated by CodeGen
     */
    FullTextIndexGenerated: boolean = true
    /**
     * Name of the function used for full-text searching
     */
    FullTextSearchFunction: string = null
    /**
     * Whether the full-text search function is generated by CodeGen
     */
    FullTextSearchFunctionGenerated: boolean = true
    /**
     * When true, this entity participates in geo **read** features: map view, distance
     * calculations, and similar. That is independent of whether GeoCodeSyncService runs
     * on Save — the service only fires when {@link HasWritableGeoSourceFields} is true.
     * Auto-set by CodeGen when LLM detects geo-capable fields.
     */
    SupportsGeoCoding: boolean = false
    /**
     * True when at least one field is a writable Geo* source (street and/or native lat/lng).
     * Person/Org PrimaryAddress* are virtual display fields and do **not** count.
     */
    get HasWritableGeoSourceFields(): boolean {
        return (this.Fields ?? []).some(f => f.IsWritableGeoField);
    }
    /**
     * When true (default), CodeGen can automatically set SupportsGeoCoding based on
     * LLM analysis of entity fields. Set to false to lock the value.
     */
    AutoUpdateSupportsGeoCoding: boolean = true
    /**
     * Maximum number of rows to return in user views to prevent performance issues
     */
    UserViewMaxRows: number = null
    /**
     * Name of the stored procedure for creating records
     */
    SpCreate: string = null

    /** @deprecated Use {@link SpCreate}. */
    get spCreate(): string {
        return this.SpCreate;
    }
    /** @deprecated Use {@link SpCreate}. */
    set spCreate(value: string) {
        this.SpCreate = value;
    }
    /**
     * Name of the stored procedure for updating records
     */
    SpUpdate: string = null

    /** @deprecated Use {@link SpUpdate}. */
    get spUpdate(): string {
        return this.SpUpdate;
    }
    /** @deprecated Use {@link SpUpdate}. */
    set spUpdate(value: string) {
        this.SpUpdate = value;
    }
    /**
     * Name of the stored procedure for deleting records
     */
    SpDelete: string = null

    /** @deprecated Use {@link SpDelete}. */
    get spDelete(): string {
        return this.SpDelete;
    }
    /** @deprecated Use {@link SpDelete}. */
    set spDelete(value: string) {
        this.SpDelete = value;
    }
    /**
     * Whether the create stored procedure is generated by CodeGen
     */
    SpCreateGenerated: boolean = null

    /** @deprecated Use {@link SpCreateGenerated}. */
    get spCreateGenerated(): boolean {
        return this.SpCreateGenerated;
    }
    /** @deprecated Use {@link SpCreateGenerated}. */
    set spCreateGenerated(value: boolean) {
        this.SpCreateGenerated = value;
    }
    /**
     * Whether the update stored procedure is generated by CodeGen
     */
    SpUpdateGenerated: boolean = null

    /** @deprecated Use {@link SpUpdateGenerated}. */
    get spUpdateGenerated(): boolean {
        return this.SpUpdateGenerated;
    }
    /** @deprecated Use {@link SpUpdateGenerated}. */
    set spUpdateGenerated(value: boolean) {
        this.SpUpdateGenerated = value;
    }
    /**
     * Whether the delete stored procedure is generated by CodeGen
     */
    SpDeleteGenerated: boolean = null

    /** @deprecated Use {@link SpDeleteGenerated}. */
    get spDeleteGenerated(): boolean {
        return this.SpDeleteGenerated;
    }
    /** @deprecated Use {@link SpDeleteGenerated}. */
    set spDeleteGenerated(value: boolean) {
        this.SpDeleteGenerated = value;
    }
    /**
     * Whether to automatically delete related records when a parent is deleted
     */
    CascadeDeletes: boolean = null
    /**
     * Type of delete operation: Hard (physical delete) or Soft (mark as deleted)
     */
    DeleteType: 'Hard' | 'Soft' = 'Hard'
    /**
     * Whether records in this entity can be merged together
     */
    AllowRecordMerge: boolean = null
    /**
     * Name of the stored procedure used for matching/duplicate detection
     */
    SpMatch: string = null

    /** @deprecated Use {@link SpMatch}. */
    get spMatch(): string {
        return this.SpMatch;
    }
    /** @deprecated Use {@link SpMatch}. */
    set spMatch(value: string) {
        this.SpMatch = value;
    }
    /**
     * Default display type for relationships: Search (type-ahead) or Dropdown
     */
    RelationshipDefaultDisplayType: 'Search' | 'Dropdown' = null
    /**
     * Whether the user form for this entity is generated by CodeGen
     */
    UserFormGenerated: boolean = null
    /**
     * Name of the TypeScript subclass for this entity if custom behavior is needed
     */
    EntityObjectSubclassName: string = null
    /**
     * Import statement for the entity's TypeScript subclass
     */
    EntityObjectSubclassImport: string = null
    /**
     * Field name that contains the preferred communication method (email, phone, etc.)
     */
    PreferredCommunicationField: string = null
    /**
     * CSS class or icon identifier for displaying this entity in the UI
     */
    Icon: string = null

    /**
     * Raw string representation of Configuration from metadata.
     */
    protected _configuration: string = null;
    private _configurationObject: IEntityConfiguration | null | undefined = undefined;

    /**
     * Optional JSON configuration bag (shape = {@link IEntityConfiguration}).
     * Nested `UI.Form` holds generated-form chrome: layout, auto left-nav
     * threshold, related-role policy, and the Primary related budget.
     * Parsed lazily on first access and cached using {@link SafeJSONParse}.
     *
     * @see packages/MJCore/src/generic/entityConfiguration.ts
     */
    get Configuration(): IEntityConfiguration | null {
        if (this._configurationObject === undefined) {
            this._configurationObject = this._configuration ? SafeJSONParse<IEntityConfiguration>(this._configuration, false) : null;
        }
        return this._configurationObject;
    }
    set Configuration(value: string | IEntityConfiguration | null) {
        if (typeof value === 'string') {
            this._configuration = value;
            this._configurationObject = undefined;
        } else if (value && typeof value === 'object') {
            this._configurationObject = value;
            this._configuration = JSON.stringify(value);
        } else {
            this._configuration = null;
            this._configurationObject = null;
        }
    }

    /**
     * Parsed {@link Configuration}. Null when the column is empty or not valid JSON.
     */
    get ConfigurationObject(): IEntityConfiguration | null {
        return this.Configuration;
    }

    /**
     * Parsed clone configuration for this entity.
     * Controls clone enablement, not-cloneable status, caps, naming, field rules, etc.
     * @see plans/record-cloning/README.md §4.1
     */
    get CloneConfig(): IEntityCloneConfiguration | null {
        return this.ConfigurationObject?.Clone ?? null;
    }

    /**
     * Effective declarative + programmatic lifecycle policy (state machine, field-freeze, and
     * `WriteAuthority`) resolved for this entity, or `null` when none is configured.
     */
    get LifecyclePolicy(): IEntityLifecyclePolicy | null {
        return EntityLifecyclePolicyEngine.Instance.ResolvePolicy(this);
    }

    /**
     * Effective declarative + programmatic document auto-numbering policies resolved for this entity.
     */
    get AutoNumberPolicies(): ReadonlyArray<IDocumentNumberPolicy> {
        return DocumentNumberingEngine.Instance.ResolvePolicies(this);
    }

    /**
     * Effective declarative cross-entity parent-state lock policies resolved for this entity.
     */
    get CrossEntityPolicies(): ReadonlyArray<IDeclarativeParentStateLockPolicy> {
        return CrossEntityPolicyEngine.Instance.ResolveDeclarativePolicies(this);
    }

    /**
     * Controls which columns a save operation (`spCreate` / `spUpdate`) returns from the database
     * for this entity. Defaults to `'full'` when `Configuration.SaveReturnMode` is omitted or not
     * `'datestamps_only'` / `'datestamps_only_on_update'`.
     */
    get SaveReturnMode(): EntitySaveReturnMode {
        const mode = this.ConfigurationObject?.SaveReturnMode;
        if (mode === 'datestamps_only' || mode === 'datestamps_only_on_update') {
            return mode;
        }
        return 'full';
    }

    /**
     * Returns true when this entity's base table includes active CodeGen-managed user-audit columns
     * (`__mj_CreatedByUserID` and/or `__mj_UpdatedByUserID`). Returns `false` when the entity
     * explicitly opts out via `Entity.Configuration.TrackUserAuditColumns === false` even if
     * historical columns remain on the table.
     */
    get HasUserAuditFields(): boolean {
        if (this.ConfigurationObject?.TrackUserAuditColumns === false) {
            return false;
        }
        return this.Fields.some(f => !f.IsVirtual && f.IsSpecialUserAuditField);
    }

    /**
     * Returns the ordered list of base-table fields returned by a `'datestamps_only'` save:
     * the entity's primary key field(s), followed by `__mj_CreatedAt`, `__mj_UpdatedAt`,
     * `__mj_CreatedByUserID`, and `__mj_UpdatedByUserID` when those columns exist on the
     * entity's base table.
     */
    get DatestampReturnFields(): EntityFieldInfo[] {
        const result: EntityFieldInfo[] = [...this.PrimaryKeys];
        const pkNames = new Set(result.map(k => k.Name.trim().toLowerCase()));
        const createdAt = this.Fields.find(
            f => !f.IsVirtual && f.IsCreatedAtField && !pkNames.has(f.Name.trim().toLowerCase()),
        );
        if (createdAt) result.push(createdAt);
        const updatedAt = this.Fields.find(
            f => !f.IsVirtual && f.IsUpdatedAtField && !pkNames.has(f.Name.trim().toLowerCase()),
        );
        if (updatedAt) result.push(updatedAt);
        const createdByUserID = this.Fields.find(
            f => !f.IsVirtual && f.IsCreatedByUserIDField && !pkNames.has(f.Name.trim().toLowerCase()),
        );
        if (createdByUserID) result.push(createdByUserID);
        const updatedByUserID = this.Fields.find(
            f => !f.IsVirtual && f.IsUpdatedByUserIDField && !pkNames.has(f.Name.trim().toLowerCase()),
        );
        if (updatedByUserID) result.push(updatedByUserID);
        return result;
    }

    /**
     * Returns true if cloning is explicitly enabled for this entity as a ROOT record.
     */
    get CloneEnabled(): boolean {
        return this.CloneConfig?.Enabled === true;
    }

    /**
     * Returns true if this entity is strictly not cloneable (neither as root nor child).
     */
    get NotCloneable(): boolean {
        return this.CloneConfig?.NotCloneable === true;
    }

    /**
     * Parsed anchored record commenting configuration (`Configuration.Comments`) for this entity.
     */
    get CommentsConfig(): IEntityCommentsConfiguration | null {
        return this.ConfigurationObject?.Comments ?? null;
    }

    /**
     * Returns true when anchored record commenting (`MJ: Conversations` with `AnchorType` set)
     * is enabled on this entity (`Configuration.Comments.Enabled !== false`).
     * Defaults to `true` when omitted.
     */
    get AllowRecordComments(): boolean {
        return this.CommentsConfig?.Enabled !== false;
    }

    /**
     * Returns true when the specified user is permitted to post, reply to, or resolve
     * anchored record comments on this entity according to `Configuration.Comments`:
     * 1. `AllowRecordComments` must be `true`.
     * 2. The user must hold the configured `RequiredPermission` (`'Read'` by default, or `'Update'`).
     * 3. When `AllowedRoles` is non-empty, the user must belong to at least one listed role.
     */
    public CanUserComment(user: UserInfo | null | undefined): boolean {
        if (!this.AllowRecordComments) {
            return false;
        }
        if (!user) {
            return false;
        }
        const requiredPerm =
            this.CommentsConfig?.RequiredPermission === 'Update'
                ? EntityPermissionType.Update
                : EntityPermissionType.Read;
        if (!this.CheckPermissions(user, requiredPerm, false)) {
            return false;
        }
        const allowedRoles = this.CommentsConfig?.AllowedRoles;
        if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
            const normalizedAllowed = new Set(
                allowedRoles.map((r) => (r ?? '').trim().toLowerCase()).filter(Boolean)
            );
            if (normalizedAllowed.size > 0) {
                const userRoles = user.UserRoles ?? [];
                const hasRole = userRoles.some((ur) => {
                    const roleName = (ur.Role ?? '').trim().toLowerCase();
                    const roleId = (ur.RoleID ?? '').trim().toLowerCase();
                    return (
                        (roleName.length > 0 && normalizedAllowed.has(roleName)) ||
                        (roleId.length > 0 && normalizedAllowed.has(roleId))
                    );
                });
                if (!hasRole) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Returns true when a comment of the specified `MJ: Comment Types` code or name is permitted
     * on records of this entity according to `Configuration.Comments.AllowedCommentTypes`.
     *
     * - Returns `false` whenever {@link AllowRecordComments} is `false`.
     * - When `AllowedCommentTypes` is omitted, plain comments (`'COMMENT'` / `'Comment'`) are
     *   allowed by default while specialized comment types (such as `'FIELD_SUGGESTION'`) must be
     *   explicitly enabled by the entity.
     * - When `AllowedCommentTypes` includes `'*'`, every comment type is permitted.
     */
    public IsCommentTypeAllowed(codeOrName: string | null | undefined, alternateName?: string | null): boolean {
        if (!this.AllowRecordComments) {
            return false;
        }
        const primary = (codeOrName ?? '').trim().toLowerCase();
        const secondary = (alternateName ?? '').trim().toLowerCase();
        if (!primary && !secondary) {
            return true;
        }

        const configured = this.CommentsConfig?.AllowedCommentTypes;
        if (!Array.isArray(configured)) {
            return primary === 'comment' || secondary === 'comment';
        }

        const allowed = new Set(
            configured.map((entry) => (entry ?? '').trim().toLowerCase()).filter(Boolean),
        );
        if (allowed.has('*')) {
            return true;
        }
        return (
            (primary.length > 0 && allowed.has(primary)) ||
            (secondary.length > 0 && allowed.has(secondary))
        );
    }
    /**
     * Date and time when this entity was created
     */
    __mj_CreatedAt: Date = null
    /**
     * Date and time when this entity was last updated
     */
    __mj_UpdatedAt: Date = null

    /**
    * * Field Name: ScopeDefault
    * * Display Name: Scope Default
    * * SQL Data Type: nvarchar(100)
    * * Description: Optional, comma-delimited string indicating the default scope for entity visibility. Options include Users, Admins, AI, and All. Defaults to All when NULL. This is used for simple defaults for filtering entity visibility, not security enforcement.
    */
    ScopeDefault: string | null = null; 

    /**
    * * Field Name: RowsToPackWithSchema
    * * Display Name: Rows To Pack With Schema
    * * SQL Data Type: nvarchar(20)
    * * Default Value: None
    * * Value List Type: List
    * * Possible Values 
    *   * None
    *   * Sample
    *   * All
    * * Description: Determines how entity rows should be packaged for external use. Options include None, Sample, and All. Defaults to None.
    */
    RowsToPackWithSchema: 'None' | 'Sample' | 'All' = 'None';
   
    /**
    * * Field Name: RowsToPackSampleMethod
    * * Display Name: Rows To Pack Sample Method
    * * SQL Data Type: nvarchar(20)
    * * Default Value: random
    * * Value List Type: List
    * * Possible Values 
    *   * random
    *   * top n
    *   * bottom n
    * * Description: Defines the sampling method for row packing when RowsToPackWithSchema is set to Sample. Options include random, top n, and bottom n. Defaults to random.
    */
    RowsToPackSampleMethod: 'random' | 'top n' | 'bottom n' = 'random'; 

    /**
    * * Field Name: RowsToPackSampleCount
    * * Display Name: Rows To Pack Sample Count
    * * SQL Data Type: int
    * * Default Value: 0
    * * Description: The number of rows to pack when RowsToPackWithSchema is set to Sample, based on the designated sampling method. Defaults to 0.
    */
    RowsToPackSampleCount: number = 0; 

    /**
    * * Field Name: RowsToPackSampleOrder
    * * Display Name: Rows To Pack Sample Order
    * * SQL Data Type: nvarchar(MAX)
    * * Description: An optional ORDER BY clause for row packing when RowsToPackWithSchema is set to Sample. Allows custom ordering for selected entity data when using top n and bottom n.
    */
    RowsToPackSampleOrder: string | null = null; 


    /**
    * * Field Name: AutoRowCountFrequency
    * * Display Name: Auto Row Count Frequency
    * * SQL Data Type: int
    * * Description: Frequency in hours for automatically performing row counts on this entity. If NULL, automatic row counting is disabled. If greater than 0, schedules recurring SELECT COUNT(*) queries at the specified interval.
    */
    AutoRowCountFrequency: number | null = null;

    /**
    * * Field Name: RowCount
    * * Display Name: Row Count
    * * SQL Data Type: bigint
    * * Description: Cached row count for this entity, populated by automatic row count processes when AutoRowCountFrequency is configured.
    */
    RowCount: number | null = null;

    /**
    * * Field Name: RowCountRunAt
    * * Display Name: Row Count Run At
    * * SQL Data Type: datetimeoffset
    * * Description: Timestamp indicating when the last automatic row count was performed for this entity.
    */
    RowCountRunAt: Date | null = null;

    /**
    * * Field Name: Status
    * * Display Name: Status
    * * SQL Data Type: nvarchar(25)
    * * Default Value: Active
    * * Description: Status of the entity. Active: fully functional; Deprecated: functional but generates console warnings when used; Disabled: not available for use even though metadata and physical table remain.
    */
    Status: 'Active' | 'Deprecated' | 'Disabled' = 'Active';

    /**
     * Three-state record-level access governance model (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`).
     * Invariant: an entity with any active `ReadRLSFilterID` is never `'Catalog'`.
     */
    RecordAccessModel: EntityRecordAccessModel = 'Catalog';

    /**
     * When `true`, same-entity `Containment` edges exist in `__mj.RecordHierarchyClosure` for this entity.
     */
    HasContainmentClosure: boolean = false;

    /**
     * Optional display-name template for records of this entity, composed of literal text and
     * `{FieldPath}` placeholders (for example `{PersonID.FirstLast} · {RoleID}`; `{{` and `}}`
     * escape literal braces). `{FkField}` resolves the related record's name and `{FkField.Column}`
     * resolves a specific column on the related entity.
     *
     * CodeGen compiles non-null templates into a virtual `RecordName` column pinned as the
     * entity's name field, and the record-name API (`GetEntityRecordName` / `GetEntityRecordNames`)
     * evaluates the same template at query time under the acting user's permissions. `null` means
     * the entity has no record-name template.
     */
    public RecordNameTemplate: string | null = null;



    // virtual fields - returned by the database VIEW
    /**
     * CodeName is a unique name that can be used for various programatic purposes, singular version of the entity name but modified from entity name in some cases to remove whitespace and prefix with _ in the event that the entity name begins with a number or other non-alpha character
     */
    CodeName: string = null
    ClassName: string = null
    BaseTableCodeName: string = null
    ParentEntity: number = null
    ParentBaseTable: string = null
    ParentBaseView: string = null 

    // These are not in the database view and are added in code
    private _fields: EntityFieldInfo[] = []
    private _fieldsLoaded: boolean = false
    private _rawFields: ReadonlyArray<Record<string, unknown> | EntityFieldInfo> | null = null
    private _relatedEntities: EntityRelationshipInfo[]
    private _permissions: EntityPermissionInfo[]
    private _settings: EntitySettingInfo[]
    private _fieldCategories: Record<string, FieldCategoryInfo> | null = null
    private _organicKeys: EntityOrganicKeyInfo[] = []
    private _uniqueKeySets: EntityUniqueKeyInfo[] = []
    // Named without matching `Indexes` getter name so `BaseInfo.toJSON()` does NOT serialize
    // lazily-loaded index metadata into browser local metadata snapshots (#7118 Item 8).
    private _loadedIndexes: EntityIndexInfo[] = []
    private _activeIndexFieldLookup: {
        indexedIds: Set<string>;
        indexedNames: Set<string>;
        leadingIds: Set<string>;
        leadingNames: Set<string>;
    } | null = null;
    private _alternateBaseViews: EntityAlternateBaseViewInfo[] = []

    /**
     * Whether EntityFieldInfo instances have been materialized for this entity.
     * True if .Fields or any field-derived getter has been accessed; false if still deferred.
     */
    public get IsFieldsLoaded(): boolean {
        return this._fieldsLoaded;
    }

    /**
     * Serializes EntityInfo to a plain object without forcing lazy EntityFieldInfo
     * materialization when fields are still deferred.
     */
    public override toJSON(): Record<string, unknown> {
        if (this._fieldsLoaded) {
            return super.toJSON();
        }
        const savedRaw = this._rawFields;
        let result: Record<string, unknown>;
        try {
            // BaseInfo serializes the two backed flags through their getters. While Fields
            // is hidden to avoid hydration, an empty array would permanently cache false
            // for both. Supply the real answers for the snapshot and leave first access lazy.
            this._hasInactiveFields = savedRaw?.some(EntityInfo.isInactiveField) ?? false;
            this._hasSearchFields = savedRaw?.some(EntityInfo.isSearchField) ?? false;
            this._fieldsLoaded = true;
            result = super.toJSON();
        } finally {
            this._fieldsLoaded = false;
            this._hasInactiveFields = undefined;
            this._hasSearchFields = undefined;
        }
        result['Fields'] = savedRaw?.map(EntityInfo.snapshotDeferredField) ?? [];
        return result;
    }

    /** A direct toJSON() caller can edit the snapshot before the live entity first reads Fields.
     * Keep those edits away from the field rows and their value and permission lists. */
    private static snapshotDeferredField(field: EntityFieldInfo | Record<string, unknown> | null): Record<string, unknown> | null {
        if (field == null) return null;
        const row = field instanceof EntityFieldInfo ? field.toJSON() : { ...field };
        for (const key of entityFieldChildKeys) {
            const children = row[key];
            if (Array.isArray(children)) {
                // Field values have a deliberately compact storage contract. Use the
                // same projection for untouched raw rows and already constructed values.
                if (key === 'EntityFieldValues' || key === '_EntityFieldValues') {
                    row[key] = children.map((value: EntityFieldValueInfo | Record<string, unknown>) =>
                        (value instanceof EntityFieldValueInfo ? value : new EntityFieldValueInfo(value)).toJSON());
                } else {
                    row[key] = children.map((rule: EntityFieldPermissionInfo | Record<string, unknown>) =>
                        rule instanceof EntityFieldPermissionInfo ? rule.toJSON() : { ...rule });
                }
            }
        }
        return row;
    }

    /**
     * Ensures EntityFieldInfo instances are created for this entity.
     * Deferring creation until .Fields or a field-derived getter is accessed
     * saves allocating thousands of EntityFieldInfo objects at startup.
     */
    public EnsureFieldsLoaded(): void {
        if (this._fieldsLoaded) {
            return;
        }
        this._fieldsLoaded = true;
        if (this._rawFields && this._rawFields.length > 0) {
            const md = this.OwningProvider;
            const fields: EntityFieldInfo[] = [];
            for (let j = 0; j < this._rawFields.length; j++) {
                const item = this._rawFields[j];
                const field = item instanceof EntityFieldInfo ? item : new EntityFieldInfo(item);
                if (md) {
                    field.SetOwningProvider(md);
                }
                field.SetOwningEntity(this);
                fields.push(field);
            }
            this._fields = fields;
            this._rawFields = null;
        } else if (!this._fields) {
            this._fields = [];
        }

        let virtualCount: number = 0;
        let floatCount: number = 0;
        let hasIdField: boolean = false;

        for (let j = 0; j < this._fields.length; ++j) {
            const f = this._fields[j];
            if (f.Name && f.Name.trim().toUpperCase() === 'ID') {
                hasIdField = true;
            }
            virtualCount += f.IsVirtual ? 1 : 0;
            floatCount += f.IsFloat ? 1 : 0;
        }

        if (this._lazyHasIdField === undefined) {
            this._lazyHasIdField = hasIdField;
        }
        if (this._lazyVirtualCount === undefined) {
            this._lazyVirtualCount = virtualCount;
        }
        if (this._lazyFloatCount === undefined) {
            this._lazyFloatCount = floatCount;
        }
    }

    private _lazyHasIdField: boolean | undefined = undefined;
    get HasIdField(): boolean {
        this.EnsureFieldsLoaded();
        return this._lazyHasIdField ?? false;
    }
    set HasIdField(value: boolean) {
        this._lazyHasIdField = value;
    }

    /** @deprecated Use {@link HasIdField}. */
    get _hasIdField(): boolean {
        return this.HasIdField;
    }
    /** @deprecated Use {@link HasIdField}. */
    set _hasIdField(value: boolean) {
        this.HasIdField = value;
    }

    private _lazyVirtualCount: number | undefined = undefined;
    get VirtualCount(): number {
        this.EnsureFieldsLoaded();
        return this._lazyVirtualCount ?? 0;
    }
    set VirtualCount(value: number) {
        this._lazyVirtualCount = value;
    }

    /** @deprecated Use {@link VirtualCount}. */
    get _virtualCount(): number {
        return this.VirtualCount;
    }
    /** @deprecated Use {@link VirtualCount}. */
    set _virtualCount(value: number) {
        this.VirtualCount = value;
    }
    ManyToManyCount: number = 0

    /** @deprecated Use {@link ManyToManyCount}. */
    get _manyToManyCount(): number {
        return this.ManyToManyCount;
    }
    /** @deprecated Use {@link ManyToManyCount}. */
    set _manyToManyCount(value: number) {
        this.ManyToManyCount = value;
    }
    OneToManyCount: number = 0

    /** @deprecated Use {@link OneToManyCount}. */
    get _oneToManyCount(): number {
        return this.OneToManyCount;
    }
    /** @deprecated Use {@link OneToManyCount}. */
    set _oneToManyCount(value: number) {
        this.OneToManyCount = value;
    }

    private _lazyFloatCount: number | undefined = undefined;
    get FloatCount(): number {
        this.EnsureFieldsLoaded();
        return this._lazyFloatCount ?? 0;
    }
    set FloatCount(value: number) {
        this._lazyFloatCount = value;
    }

    /** @deprecated Use {@link FloatCount}. */
    get _floatCount(): number {
        return this.FloatCount;
    }
    /** @deprecated Use {@link FloatCount}. */
    set _floatCount(value: number) {
        this.FloatCount = value;
    }

    // --- Lazy caches for immutable field-derived collections ---------------------------------
    // `_Fields` is populated once in the constructor and never reassigned, so these caches never
    // need invalidation. They replace per-access `.filter()`/`.find()` scans on hot paths
    // (PrimaryKeys is read on every load + save-state check; FieldByName is read per field read).
    private _fieldByNameMap: Map<string, EntityFieldInfo> | null = null;
    private _firstPrimaryKeyCache: EntityFieldInfo | undefined = undefined;
    private _primaryKeysCache: EntityFieldInfo[] | null = null;
    private _uniqueKeysCache: EntityFieldInfo[] | null = null;
    private _foreignKeysCache: EntityFieldInfo[] | null = null;
    private _encryptedFieldsCache: EntityFieldInfo[] | null = null;
    private _datetimeFieldsCache: EntityFieldInfo[] | null = null;
    private _binaryFieldsCache: EntityFieldInfo[] | null = null;
    private _nameFieldCache: EntityFieldInfo | null | undefined = undefined;
    /** Memoized computed plural, keyed by the display name it was derived from (see `DisplayNamePlural`). */
    private _displayNamePluralCache: { source: string; plural: string } | undefined = undefined;

    /**
     * Whether field-level security decides anything on this entity: its own
     * {@link EnableFieldLevelSecurity} flag is on, or an IS-A ancestor's is.
     *
     * **Enforcement points gate on this, never on the raw flag.** An IS-A child carries each
     * ancestor's fields as mirror fields of its own, read from the same row. Gating on the child's
     * own flag — off on nearly every child, because nobody turns it on there — let a role denied
     * `Phone` on the parent read it through the child's RunView, load and `GetAll()`. The denied
     * sets ({@link GetDeniedReadFields} and siblings) carry the ancestor's denials for those mirror
     * fields; this is the matching gate, so a caller that skips work when it is false never skips
     * an ancestor's rules.
     *
     * The raw flag stays the right question for CONFIGURATION — which entities reconciliation,
     * CodeGen and the system-user sweeps cover — because the rules themselves live on the entity
     * that owns the field.
     */
    public get FieldLevelSecurityApplies(): boolean {
        if (this.EnableFieldLevelSecurity) {
            return true; // checked first: one boolean for every entity that has it on
        }
        if (!this.ParentID) {
            return false; // one boolean for every entity outside an IS-A chain
        }
        // The ancestors are memoized; their flags are read live, so an in-place flip is seen at once.
        const ancestors = this.liveAncestors();
        for (let i = 0; i < ancestors.length; i++) {
            if (ancestors[i].EnableFieldLevelSecurity) {
                return true;
            }
        }
        return false;
    }

    /** See {@link liveAncestors}. A `_` field with no matching getter, so `toJSON()` leaves it out. */
    private _liveAncestorsMemo: LiveAncestorsMemo | null = null;

    /**
     * This entity's IS-A ancestors, nearest first, as {@link ParentEntityInfo} resolves them NOW
     * rather than the cached {@link ParentChain}. The denied walk ({@link addFieldsDeniedOnParent})
     * follows the live parent, so the gate and the memo key must too: read from a chain cached
     * before a metadata refresh replaced an ancestor, the gate could answer "no" while the
     * ancestor now in place has rules, and every enforcement point would skip them.
     *
     * The walk is memoized, valid while the field-security generation (which moves whenever any
     * `EntityInfo` is built, so a rebuilt ancestor is noticed), the provider this entity resolves
     * its parent through (its owning provider, else the global one), that provider's entity array
     * and this entity's `ParentID` are unchanged. Ancestors resolve their own parents through
     * their own providers; a chain whose entities came from one provider, the only way providers
     * build them, is covered by that provider's array. A walk cut
     * short because a `ParentID` did not resolve (asked before the provider held its entities) is
     * returned but not kept, so it cannot pin an incomplete answer.
     */
    private liveAncestors(): readonly EntityInfo[] {
        if (!this.ParentID) {
            return NO_ANCESTORS;
        }
        const provider = MetadataProviderFor(this); // the provider ParentEntityInfo resolves through
        const entities = provider?.Entities;
        const memo = this._liveAncestorsMemo;
        if (memo !== null && memo.generation === _fieldSecurityGeneration && memo.provider === provider
            && memo.entities === entities && memo.parentID === this.ParentID) {
            return memo.ancestors;
        }
        const generation = _fieldSecurityGeneration;
        const { ancestors, complete } = this.walkLiveAncestors();
        if (complete) {
            this._liveAncestorsMemo = { generation, provider, entities, parentID: this.ParentID, ancestors };
        }
        return ancestors;
    }

    /** The uncached walk behind {@link liveAncestors}; stops at the root or at a cycle. */
    private walkLiveAncestors(): { ancestors: readonly EntityInfo[]; complete: boolean } {
        const ancestors: EntityInfo[] = [];
        const visited = new Set<EntityInfo>([this]);
        let current: EntityInfo = this;
        let ancestor = this.ParentEntityInfo;
        while (ancestor && !visited.has(ancestor)) {
            visited.add(ancestor);
            ancestors.push(ancestor);
            current = ancestor;
            ancestor = ancestor.ParentID ? ancestor.ParentEntityInfo : null;
        }
        const complete = !current.ParentID || ancestor !== null;
        return { ancestors: Object.freeze(ancestors), complete };
    }

    /**
     * The set of field names this user may NOT READ on this entity — the per-request primitive
     * every field-security enforcement point is built on.
     *
     * Compute this ONCE per (entity, user) per request and pass the Set into any row loop.
     * `GetUserFieldPermissions` is the per-FIELD primitive; calling it per row costs
     * `fields x rows` aggregations (40,000 for a 1,000-row x 40-column result), each of which
     * re-scans `user.UserRoles` and allocates. A Set lookup costs neither.
     *
     * Names are lowercased so callers can match case-insensitively, consistent with
     * {@link ProjectRowsToFields}. Returns an EMPTY set — never null — both when field security
     * does not apply (see {@link FieldLevelSecurityApplies}) and when the user is denied nothing,
     * so callers can treat
     * `size === 0` as the single "nothing to do" condition.
     */
    public GetDeniedReadFields(user: UserInfo): Set<string> {
        return this.getCachedDeniedFields(user, 'read', (p) => !p.CanRead);
    }

    /**
     * Whether this user may READ the named field — the single-field question, answered the same
     * way {@link GetDeniedReadFields} answers it in bulk.
     *
     * Exists for **display code that is about to read a value it did not choose**: a form
     * toolbar rendering the entity's Name field, an FK control rendering the joined display
     * column, an IS-A card walking a sibling record's fields. `BaseEntity.Get()` throws for a
     * denied field, so those call sites have to ask before they read or they take out the whole
     * screen instead of hiding one value.
     *
     * This is a PREDICATE, deliberately — not a value accessor that quietly returns nothing.
     * The caller still decides what to render in place of the value, which is the part that
     * differs per surface and should not be hidden inside a getter.
     *
     * **Fails open** on a missing user, a missing field name, or an entity where field security
     * does not apply ({@link FieldLevelSecurityApplies}) — matching `BaseEntity`'s own gate and
     * `MjFormFieldComponent`. The server is the real boundary; a UI that blanked out fields
     * because no user had resolved yet would be worse than one that shows them.
     *
     * Answers from {@link GetEffectiveDeniedReadFields}, so a withheld record-name template column
     * reads as unreadable here exactly as `BaseEntity.Get()` refuses it.
     *
     * PERFORMANCE: this delegates to {@link GetEffectiveDeniedReadFields}, which walks every field on the
     * entity. Fine for the handful of chrome reads it exists for; do NOT call it per row in a
     * grid loop — compute the denied set once and test against it.
     *
     * @param fieldName the field about to be read
     * @param user the acting user
     */
    public IsFieldReadableByUser(fieldName: string | null | undefined, user: UserInfo | null | undefined): boolean {
        if (!this.EffectiveReadFieldSecurityApplies || !fieldName || !user) {
            return true;
        }
        return !this.GetEffectiveDeniedReadFields(user).has(fieldName.trim().toLowerCase());
    }

    /**
     * Whether this user may UPDATE the named field. Companion to
     * {@link IsFieldReadableByUser}, for UI that needs to render a control read-only rather than
     * let a user type into something the server will reject on save. Fails open on the same
     * three conditions.
     */
    public IsFieldUpdatableByUser(fieldName: string | null | undefined, user: UserInfo | null | undefined): boolean {
        if (!this.FieldLevelSecurityApplies || !fieldName || !user) {
            return true;
        }
        return !this.GetDeniedUpdateFields(user).has(fieldName.trim().toLowerCase());
    }

    /**
     * Whether this user may supply a value for the named field when CREATING a record.
     * Companion to {@link IsFieldReadableByUser}. Fails open on the same three conditions.
     *
     * Note the server does not REJECT a create-denied value — it drops it and takes the column
     * default. So a UI that leaves such a field editable on a new record silently discards what
     * the user typed, which is the case this exists to prevent.
     */
    public IsFieldCreatableByUser(fieldName: string | null | undefined, user: UserInfo | null | undefined): boolean {
        if (!this.FieldLevelSecurityApplies || !fieldName || !user) {
            return true;
        }
        return !this.GetDeniedCreateFields(user).has(fieldName.trim().toLowerCase());
    }

    /**
     * The set of field names this user may NOT UPDATE on this entity. Same per-request
     * precompute contract as {@link GetDeniedReadFields}.
     *
     * A field can be readable and not updatable. The reverse cannot happen — Read is required
     * for Update — so denied-read is always a subset of denied-update, but ask for the set you
     * actually need rather than relying on that.
     */
    public GetDeniedUpdateFields(user: UserInfo): Set<string> {
        return this.getCachedDeniedFields(user, 'update', (p) => !p.CanUpdate);
    }

    /**
     * The set of field names this user may NOT supply a value for when CREATING a record. Same
     * per-request precompute contract as {@link GetDeniedReadFields}.
     *
     * Unlike the update set, this does not drive a rejection: a value supplied for a
     * create-denied field is dropped and the column takes its default.
     */
    public GetDeniedCreateFields(user: UserInfo): Set<string> {
        return this.getCachedDeniedFields(user, 'create', (p) => !p.CanCreate);
    }

    /**
     * Discards the memoized field-security answers: this entity's denied-field sets, those of
     * every IS-A descendant, and every other memo keyed on the field-security generation
     * ({@link CurrentFieldSecurityGeneration}), such as a user's denial profile across a catalog.
     * Invalidation is process-wide because a rule on one entity can change answers about others.
     *
     * A metadata refresh needs no call: it builds new `EntityInfo` objects, which start with
     * empty memos. Call this only after changing field rules IN PLACE on an existing
     * `EntityInfo`, for example editing an {@link EntityFieldPermissionInfo}'s access values.
     */
    public InvalidateFieldSecurityCache(): void {
        advanceFieldSecurityGeneration();
    }

    /**
     * Memoized front for {@link getDeniedFields}, per (entity, user, verb).
     *
     * An entry is reused while four things are unchanged: the field-security generation (see
     * {@link CurrentFieldSecurityGeneration}; it moves on every rebuild, flag assignment and
     * {@link InvalidateFieldSecurityCache}), the IS-A ancestors as they resolve now, the field
     * array itself, and the role IDs the user holds. Counting fields or rules is not enough:
     * editing a rule from `Allow` to `Deny` changes neither count.
     */
    private getCachedDeniedFields(
        user: UserInfo,
        verb: 'read' | 'update' | 'create',
        isDenied: (permissions: EntityFieldUserPermissionInfo) => boolean
    ): Set<string> {
        if (!this.FieldLevelSecurityApplies) {
            return new Set<string>(); // gate on inheritance too: an ancestor's rules still apply
        }
        if (!user || typeof user !== 'object') {
            return this.getDeniedFields(user, verb, isDenied);
        }
        const entry = this.deniedFieldsMemoEntryFor(user);
        const existing = entry[verb];
        if (existing !== undefined) {
            return existing;
        }
        const computed = this.getDeniedFields(user, verb, isDenied);
        entry[verb] = computed;
        return computed;
    }

    /** The current memo entry for `user`, replaced with an empty one when any part of its key moved. */
    private deniedFieldsMemoEntryFor(user: UserInfo): DeniedFieldsMemoEntry {
        const generation = _fieldSecurityGeneration;
        const ancestors = this.liveAncestors();
        const rolesKey = userRolesKey(user);
        let byUser = _entityDeniedFieldsCache.get(this);
        if (!byUser) {
            byUser = new WeakMap();
            _entityDeniedFieldsCache.set(this, byUser);
        }
        let entry = byUser.get(user);
        const fields = this.Fields;
        if (!entry || entry.fieldsRef !== fields || entry.generation !== generation
            || !sameAncestors(entry.ancestors, ancestors) || entry.rolesKey !== rolesKey) {
            entry = { fieldsRef: fields, generation, ancestors, rolesKey };
            byUser.set(user, entry);
        }
        return entry;
    }

    /**
     * Shared walk behind {@link GetDeniedReadFields} / {@link GetDeniedUpdateFields} /
     * {@link GetDeniedCreateFields}. Walks this entity's own fields when its
     * {@link EnableFieldLevelSecurity} is on, then adds the fields an IS-A parent denies (see
     * {@link addFieldsDeniedOnParent}).
     *
     * Every field is aggregated, including those carrying no permission records — on an enabled
     * entity those are denied. Unrestrictable fields (primary keys, `__mj_` columns) come back
     * open, decided inside `GetUserFieldPermissions` rather than skipped here.
     *
     * **Carries BOTH `Name` and `CodeName`**, because the callers do not all live in the same key
     * space and a set holding only one of them silently no-ops in the other. `BaseEntity` and the
     * predicate gate ask about field *Names*; the row projections
     * (`ProviderBase.OmitFieldsFromRows`, the Record Changes payload projector) match against a
     * *row's own keys*, and rows are keyed by `CodeName` — `getRunTimeViewFieldString` emits
     * `[Name] AS [CodeName]` whenever the two differ, and `CodeNameFromString` replaces every
     * `[^a-zA-Z0-9_]` with `_`. So for a column named `Base Salary` a Name-only set holds
     * `base salary` while the rows are keyed `Base_Salary`, nothing matches, and the denied values
     * are returned in full. Every shipped MJ field name is already a valid identifier, so the two
     * coincide throughout core and no fixture caught this; it needs a customer entity with a
     * column like `Base Salary` or `Emp #` — which is the population this feature exists for.
     *
     * Widening cannot over-deny. The only way an extra entry could catch an innocent field is if a
     * DENIED field's `CodeName` equalled a different, permitted field's `Name` — but two fields
     * that collide on `CodeName` already collide on their generated property, which is not a
     * schema CodeGen can emit.
     */
    private getDeniedFields(
        user: UserInfo,
        verb: 'read' | 'update' | 'create',
        isDenied: (permissions: EntityFieldUserPermissionInfo) => boolean
    ): Set<string> {
        const denied = new Set<string>();
        if (this.EnableFieldLevelSecurity) {
            for (const field of this.Fields) {
                if (isDenied(field.GetUserFieldPermissions(user, true))) {
                    this.addDeniedField(denied, field);
                }
            }
        }
        this.addFieldsDeniedOnParent(denied, user, verb, isDenied);
        return denied;
    }

    /**
     * IS-A inheritance for the denied sets: a field the immediate parent denies is denied on this
     * entity's mirror of it, whatever this entity's own flag says. The parent's set already
     * includes ITS parent's denials (this method runs there too), so one hop covers any depth.
     *
     * A mirror is a field of this entity whose `Name` is the `Name` of one of the parent's own
     * fields: an IS-A child's view exposes each parent column under the parent's column name, and
     * a child cannot declare a column of its own with that name. Matching goes through the
     * parent's field list rather than straight into the parent's denied set, because that set also
     * holds each denied field's `CodeName`: a parent field `Base Salary` puts `base_salary` in it,
     * and a child's OWN field named `Base_Salary` must not be denied for that.
     *
     * Additive only. When this entity ALSO has field security on, a mirror with no rows of its own
     * is already denied by the walk above (no rows on an enabled entity means denied); the parent's
     * rules cannot re-open it.
     */
    private addFieldsDeniedOnParent(
        denied: Set<string>,
        user: UserInfo,
        verb: 'read' | 'update' | 'create',
        isDenied: (permissions: EntityFieldUserPermissionInfo) => boolean
    ): void {
        const parent = this.ParentEntityInfo;
        if (!parent?.FieldLevelSecurityApplies) {
            return;
        }
        const parentDenied = parent.getCachedDeniedFields(user, verb, isDenied);
        if (parentDenied.size === 0) {
            return;
        }
        for (const field of this.Fields) {
            const parentField = parent.FieldByName(field.Name);
            if (parentField && parentDenied.has(parentField.Name.trim().toLowerCase())) {
                this.addDeniedField(denied, field);
            }
        }
    }

    /** Adds a field under BOTH key spaces — see {@link getDeniedFields} for why. */
    private addDeniedField(denied: Set<string>, field: EntityFieldInfo): void {
        denied.add(field.Name.trim().toLowerCase());
        denied.add(field.CodeName.trim().toLowerCase());
    }

    /**
     * O(1) case-insensitive field lookup by name. Use this instead of `Fields.find(f => f.Name === name)`
     * on hot paths — it builds a lowercased+trimmed `Map` once (lazily) and reuses it.
     *
     * NOTE: this is a *field-within-entity* index, distinct from the *entity-level* "Map-backed
     * entity lookups" that were evaluated and skipped (~500 entities, negligible). Here a single
     * entity can be read field-by-field in tight loops, so the index is worthwhile.
     *
     * @param name field name (matched case-insensitively, whitespace-trimmed)
     * @returns the matching EntityFieldInfo, or undefined if not found
     */
    public FieldByName(name: string): EntityFieldInfo | undefined {
        if (name == null) return undefined;
        if (this._fieldByNameMap === null) {
            const fields = this.Fields ?? [];
            const map = new Map<string, EntityFieldInfo>();
            for (const f of fields) {
                if (f.Name != null) map.set(f.Name.trim().toLowerCase(), f);
            }
            this._fieldByNameMap = map;
        }
        return this._fieldByNameMap.get(name.trim().toLowerCase());
    }

    private ensureFieldIndexEntry(): { byName: Map<string, number>; byCodeName: Map<string, number> } {
        const fields = this.Fields ?? [];
        let entry = _entityFieldIndexCache.get(this);
        if (!entry || entry.fieldsRef !== fields || entry.fieldsLen !== fields.length) {
            const byName = new Map<string, number>();
            const byCodeName = new Map<string, number>();
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                if (f.Name != null) {
                    const nameKey = f.Name.trim().toLowerCase();
                    if (!byName.has(nameKey)) {
                        byName.set(nameKey, i);
                    }
                    const rawCodeName = f.CodeName ?? f.Name;
                    const codeKey = rawCodeName.trim().toLowerCase();
                    if (!byCodeName.has(codeKey)) {
                        byCodeName.set(codeKey, i);
                    }
                }
            }
            entry = { fieldsRef: fields, fieldsLen: fields.length, byName, byCodeName };
            _entityFieldIndexCache.set(this, entry);
        }
        return entry;
    }

    /**
     * O(1) case-insensitive lookup of a field's positional index in `Fields` by `Name`.
     * Shared across all `BaseEntity` instances of this `EntityInfo` so individual entity
     * instances do not need to allocate their own `Map<string, EntityField>` on hydration.
     */
    public FieldIndexByName(name: string): number {
        if (!name) return -1;
        return this.ensureFieldIndexEntry().byName.get(name.trim().toLowerCase()) ?? -1;
    }

    /**
     * O(1) case-insensitive lookup of a field's positional index in `Fields` by `CodeName`.
     */
    public FieldIndexByCodeName(codeName: string): number {
        if (!codeName) return -1;
        return this.ensureFieldIndexEntry().byCodeName.get(codeName.trim().toLowerCase()) ?? -1;
    }

    /**
     * O(1) case-insensitive field lookup by `CodeName`. Uses the shared `_entityFieldIndexCache`
     * index so GraphQL resolvers and mutation handlers can resolve client `CodeName` keys without
     * linear `Fields.find(...)` scans.
     *
     * @param codeName field CodeName (matched case-insensitively, whitespace-trimmed)
     * @returns the matching EntityFieldInfo, or undefined if not found
     */
    public FieldByCodeName(codeName: string): EntityFieldInfo | undefined {
        const idx = this.FieldIndexByCodeName(codeName);
        const fields = this.Fields;
        return idx >= 0 && fields ? fields[idx] : undefined;
    }

    /**
     * Returns the primary key field for the entity. For entities with a composite primary key, use the PrimaryKeys property which returns all.
     * In the case of a composite primary key, the PrimaryKey property will return the first field in the sequence of the primary key fields.
     *
     * This is a single-column convenience for the places MJ is single-column *by design* — foreign-key
     * targets, keyset `ORDER BY`, IS-A shared keys, and the bare-value shorthand `CompositeKey.LoadFromURLSegment`
     * accepts. Do not use it to *construct* a load key for an arbitrary entity: that silently drops every
     * column but the first on a composite key. Build keys with `CompositeKey.FromURLSegment(entityInfo, recordId)`
     * or `CompositeKey.FromEntityRecord(entityInfo, row)`, which honor all of `PrimaryKeys`.
     */
    get FirstPrimaryKey(): EntityFieldInfo { // first-pk-ok: the accessor itself
        if (this._firstPrimaryKeyCache === undefined) {
            this._firstPrimaryKeyCache = this.Fields.find((f) => f.IsPrimaryKey);
        }
        return this._firstPrimaryKeyCache;
    }

    /**
     * Returns an array of all fields that are part of the primary key for the entity. If the entity has a single primary key, the array will have a single element.
     */
    get PrimaryKeys(): EntityFieldInfo[] {
        if (this._primaryKeysCache === null) {
            this._primaryKeysCache = this.Fields.filter((f) => f.IsPrimaryKey);
        }
        return this._primaryKeysCache;
    }

    /**
     * Returns the fields that are unique on their own ({@link EntityFieldInfo.IsUnique}): a
     * single-column primary key, or the only key column of an unfiltered unique index or
     * constraint. Columns of a composite unique key are not included; use {@link UniqueKeySets}
     * or {@link IsUniqueFieldSet} for those.
     * @returns {EntityFieldInfo[]} Array of fields that are unique on their own
     */
    get UniqueKeys(): EntityFieldInfo[] {
        if (this._uniqueKeysCache === null) {
            this._uniqueKeysCache = this.Fields.filter((f) => f.IsUnique);
        }
        return this._uniqueKeysCache;
    }

    /**
     * Returns an array of all fields that are foreign keys to other entities.
     * @returns {EntityFieldInfo[]} Array of foreign key fields
     */
    get ForeignKeys(): EntityFieldInfo[] {
        if (this._foreignKeysCache === null) {
            this._foreignKeysCache = this.Fields.filter((f) => f.RelatedEntityID && f.RelatedEntityID.length > 0);
        }
        return this._foreignKeysCache;
    }

    /**
     * Returns an array of all fields that are configured for encryption.
     * These fields will be automatically encrypted at rest and decrypted on load.
     * @returns {EntityFieldInfo[]} Array of encrypted fields
     */
    get EncryptedFields(): EntityFieldInfo[] {
        if (this._encryptedFieldsCache === null) {
            this._encryptedFieldsCache = this.Fields.filter((f) => f.Encrypt);
        }
        return this._encryptedFieldsCache;
    }

    /**
     * Returns an array of all fields whose TypeScript type is Date. Cached — used per query by
     * the data providers' row post-processing to convert datetime values; recomputing the scan
     * (and the per-field TSType classification) on every query is wasteful.
     * @returns {EntityFieldInfo[]} Array of date/datetime fields
     */
    get DatetimeFields(): EntityFieldInfo[] {
        if (this._datetimeFieldsCache === null) {
            this._datetimeFieldsCache = this.Fields.filter((f) => f.TSType === EntityFieldTSType.Date);
        }
        return this._datetimeFieldsCache;
    }

    /**
     * Returns the entity's binary fields (SQL Server `binary` / `varbinary` / `image`,
     * PostgreSQL `bytea`). Cached.
     *
     * Binary values are held in a `BaseEntity`, cached and transported as base64 strings. The
     * database providers convert driver byte arrays to base64 for exactly these fields when rows
     * are read, and convert back to bytes when a record is saved. RunView leaves these fields out
     * unless the caller asks for them (see `RunViewParams.IncludeBinaryFields`).
     * @returns {EntityFieldInfo[]} Array of binary fields, empty for most entities
     */
    get BinaryFields(): EntityFieldInfo[] {
        if (this._binaryFieldsCache === null) {
            this._binaryFieldsCache = this.Fields.filter((f) => f.IsBinaryFieldType);
        }
        return this._binaryFieldsCache;
    }

    /**
     * True when the entity has at least one binary field. See {@link BinaryFields}.
     */
    get HasBinaryFields(): boolean {
        return this.BinaryFields.length > 0;
    }

    /**
     * Gets all fields for this entity with their complete metadata.
     * @returns {EntityFieldInfo[]} Array of all entity fields
     */
    get Fields(): EntityFieldInfo[] {
        this.EnsureFieldsLoaded();
        return this._fields;
    }

    private _hasInactiveFields: boolean | undefined = undefined;
    private _hasSearchFields: boolean | undefined = undefined;

    private static isInactiveField(field: EntityFieldInfo | Record<string, unknown>): boolean {
        return field?.Status === 'Deprecated' || field?.Status === 'Disabled';
    }

    private static isSearchField(field: EntityFieldInfo | Record<string, unknown>): boolean {
        return Boolean(field?.IncludeInUserSearchAPI);
    }

    /**
     * Returns true if ANY field on this entity is `Deprecated` or `Disabled` (i.e. not `Active`).
     *
     * Computed once on first access and cached for the lifetime of this EntityInfo. The value is a
     * property of the entity definition (shared across every record instance), so the common case —
     * an entity whose fields are all Active — is a single cached boolean.
     *
     * This is the fast-path gate for active-status enforcement in BaseEntity.Get/Set/SetMany: when
     * it is false those paths skip the per-field status lookup entirely, keeping hot read/write loops
     * free of any deprecation-check overhead.
     */
    get HasInactiveFields(): boolean {
        if (this._hasInactiveFields === undefined) {
            this._hasInactiveFields = this.Fields.some(EntityInfo.isInactiveField);
        }
        return this._hasInactiveFields;
    }

    /**
     * Returns true if ANY field on this entity participates in `UserSearchString` matching
     * (`EntityField.IncludeInUserSearchAPI`).
     *
     * Computed once on first access and cached for the lifetime of this EntityInfo. Like
     * {@link HasInactiveFields} this is a property of the entity DEFINITION, shared across every
     * record instance, so an entity is scanned at most once however many searches run against it.
     *
     * It answers "does this entity have a search surface at all", which is NOT the same question as
     * "did this search produce a predicate". A field can be excluded from a particular search at
     * runtime — denied by field-level security, or not a sensible text-search target — on an entity
     * that does declare searchable fields. Providers use the distinction to tell "the caller asked
     * to filter by something this entity does not have" (ignore the term) from "every candidate
     * field dropped out" (match nothing). See MJ#4581.
     *
     * Caching assumes `EntityField.IncludeInUserSearchAPI` is not mutated in place after this
     * EntityInfo is built — the same assumption {@link HasInactiveFields} makes about `Status`.
     * A metadata refresh constructs new EntityInfo objects rather than editing existing ones, and
     * the cache is reset wherever `_Fields` is (re)assigned, so both paths stay correct.
     */
    get HasSearchFields(): boolean {
        if (this._hasSearchFields === undefined) {
            this._hasSearchFields = this.Fields.some(EntityInfo.isSearchField);
        }
        return this._hasSearchFields;
    }
    /**
     * Gets all relationships where other entities reference this entity.
     * @returns {EntityRelationshipInfo[]} Array of entity relationships
     */
    get RelatedEntities(): EntityRelationshipInfo[] {
        return this._relatedEntities;
    }
    /**
     * Gets the security permissions for this entity by role.
     * @returns {EntityPermissionInfo[]} Array of permission settings
     */
    get Permissions(): EntityPermissionInfo[] {
        return this._permissions;
    }
    /**
     * Gets custom configuration settings for this entity.
     * @returns {EntitySettingInfo[]} Array of entity-specific settings
     */
    get Settings(): EntitySettingInfo[] {
        return this._settings;
    }

    /**
     * Gets the parsed FieldCategoryInfo map for this entity, keyed by category name.
     * Auto-populated from the 'FieldCategoryInfo' EntitySetting (with legacy 'FieldCategoryIcons' fallback)
     * during EntityInfo construction. Returns null if no category info is configured.
     */
    get FieldCategories(): Record<string, FieldCategoryInfo> | null {
        return this._fieldCategories;
    }

    /**
     * Gets the organic keys defined on this entity. Organic keys enable cross-entity
     * relationships based on shared business data (email, phone, SSN, etc.) rather than
     * foreign key references. Only active organic keys are included.
     * @returns {EntityOrganicKeyInfo[]} Array of organic key definitions with their related entities
     */
    get OrganicKeys(): EntityOrganicKeyInfo[] {
        return this._organicKeys;
    }

    /**
     * The unique indexes and unique constraints on this entity's base table, each as a set of
     * columns, sorted by name. Primary keys are not included. Maintained by CodeGen from the
     * database catalog.
     * @returns {EntityUniqueKeyInfo[]} Array of unique key definitions
     */
    get UniqueKeySets(): EntityUniqueKeyInfo[] {
        return this._uniqueKeySets;
    }

    /**
     * All database indexes and advisor proposals registered for this entity's base table,
     * sorted by name. Maintained by CodeGen from the database catalog.
     * @returns {EntityIndexInfo[]} Array of index definitions
     */
    get Indexes(): EntityIndexInfo[] {
        return this._loadedIndexes;
    }

    /**
     * Active database indexes currently present on this entity's base table (`Status === 'Active'`).
     * @returns {EntityIndexInfo[]} Array of active index definitions
     */
    get ActiveIndexes(): EntityIndexInfo[] {
        return this._loadedIndexes.filter(idx => idx.IsActive);
    }

    /**
     * Replaces the entity's loaded index metadata (sorted deterministically by Name, ID). Used by
     * `ProviderBase.EnsureEntityIndexesLoaded` to hydrate indexes lazily after initial metadata boot.
     */
    public SetIndexes(indexes: EntityIndexInfo[]): void {
        this._loadedIndexes = [...indexes].sort((a, b) => ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));
        this._activeIndexFieldLookup = null;
    }

    /**
     * Lazily builds and caches O(1) lookup sets of indexed / leading-index columns across
     * all Active indexes on this entity (#7118 Item 11). Invalidated by {@link SetIndexes}.
     */
    private getActiveIndexFieldLookup(): {
        indexedIds: Set<string>;
        indexedNames: Set<string>;
        leadingIds: Set<string>;
        leadingNames: Set<string>;
    } {
        if (this._activeIndexFieldLookup) {
            return this._activeIndexFieldLookup;
        }
        const indexedIds = new Set<string>();
        const indexedNames = new Set<string>();
        const leadingIds = new Set<string>();
        const leadingNames = new Set<string>();

        for (const idx of this._loadedIndexes) {
            if (!idx.IsActive) {
                continue;
            }
            const keyFields = idx.KeyFields;
            for (let i = 0; i < keyFields.length; i++) {
                const kf = keyFields[i];
                if (kf.IsExpression) {
                    continue;
                }
                const normId = kf.EntityFieldID ? NormalizeUUID(kf.EntityFieldID) : null;
                const normName = kf.EntityField ? kf.EntityField.trim().toLowerCase() : null;
                if (normId) {
                    indexedIds.add(normId);
                    if (i === 0) leadingIds.add(normId);
                }
                if (normName) {
                    indexedNames.add(normName);
                    if (i === 0) leadingNames.add(normName);
                }
            }
        }
        this._activeIndexFieldLookup = { indexedIds, indexedNames, leadingIds, leadingNames };
        return this._activeIndexFieldLookup;
    }

    /** O(1) cached check used by {@link EntityFieldInfo.IsIndexed}. */
    public IsFieldIndexed(field: EntityFieldInfo): boolean {
        const lookup = this.getActiveIndexFieldLookup();
        if (field.ID && lookup.indexedIds.has(NormalizeUUID(field.ID))) {
            return true;
        }
        if (field.Name && lookup.indexedNames.has(field.Name.trim().toLowerCase())) {
            return true;
        }
        return false;
    }

    /** O(1) cached check used by {@link EntityFieldInfo.IsLeadingIndexColumn}. */
    public IsFieldLeadingIndexColumn(field: EntityFieldInfo): boolean {
        const lookup = this.getActiveIndexFieldLookup();
        if (field.ID && lookup.leadingIds.has(NormalizeUUID(field.ID))) {
            return true;
        }
        if (field.Name && lookup.leadingNames.has(field.Name.trim().toLowerCase())) {
            return true;
        }
        return false;
    }

    /**
     * Whether a row is identified by its values in `fieldNames`: true when the names include every
     * primary key field, a field that is unique on its own ({@link EntityFieldInfo.IsUnique}, which
     * also covers uniqueness declared by configuration on a view), or every field of an unfiltered
     * unique key ({@link UniqueKeySets}). Matching is case-insensitive. A filtered key does not
     * count, since rows outside its filter can repeat its values.
     *
     * `IsUniqueFieldSet(['ActionID'])` asks whether that column alone is unique — for a foreign key,
     * whether the relationship is one-to-one.
     */
    public IsUniqueFieldSet(fieldNames: string[]): boolean {
        return EntityInfo.IsUniqueFieldSetOf(this, fieldNames);
    }

    /**
     * {@link IsUniqueFieldSet} over any object carrying an entity's `Fields` and `UniqueKeySets`,
     * for callers that hold entity metadata in a plain shape. Missing collections count as empty.
     */
    public static IsUniqueFieldSetOf(entity: Pick<EntityInfo, 'Fields' | 'UniqueKeySets'>, fieldNames: string[]): boolean {
        const names = new Set(fieldNames.map(n => n.trim().toLowerCase()));
        if (names.size === 0) {
            return false;
        }
        const covers = (keyFields: string[]) => keyFields.length > 0 && keyFields.every(f => names.has(f.toLowerCase()));
        const fields = entity.Fields ?? [];
        if (covers(fields.filter(f => f.IsPrimaryKey).map(f => f.Name)) || fields.some(f => f.IsUnique && names.has(f.Name.toLowerCase()))) {
            return true;
        }
        return (entity.UniqueKeySets ?? []).some(k => !k.IsFiltered && covers(k.FieldNamesArray));
    }

    /**
     * Gets all registered alternate base views for this entity, sorted by `Sequence`, `Name`, and `ID`.
     * Alternate base views maintain 100% column parity with {@link BaseView} while applying a
     * curated canonical filter or join.
     * @returns {EntityAlternateBaseViewInfo[]} Array of alternate base view metadata definitions
     */
    get AlternateBaseViews(): EntityAlternateBaseViewInfo[] {
        return this._alternateBaseViews;
    }

    /**
     * Finds a registered alternate base view on this entity by its semantic `Name`
     * (case-insensitive, whitespace-trimmed).
     *
     * @param name Semantic name of the alternate base view (for example, `'Active'`).
     * @returns The matching {@link EntityAlternateBaseViewInfo}, or `undefined` if not found.
     */
    public GetAlternateBaseView(name: string | null | undefined): EntityAlternateBaseViewInfo | undefined {
        const trimmed = name?.trim().toLowerCase();
        if (!trimmed) {
            return undefined;
        }
        return this._alternateBaseViews.find(v => v.Name?.trim().toLowerCase() === trimmed);
    }

    /**
     * Finds a registered alternate base view on this entity by its physical SQL `ViewName`
     * (and optional `schemaName`), matched case-insensitively and whitespace-trimmed.
     *
     * @param viewName Physical SQL view name (for example, `'vwActiveMembers'`).
     * @param schemaName Optional schema name; when supplied, must match `EffectiveSchemaName` case-insensitively.
     * @returns The matching {@link EntityAlternateBaseViewInfo}, or `undefined` if not found.
     */
    public GetAlternateBaseViewByViewName(
        viewName: string | null | undefined,
        schemaName?: string | null,
    ): EntityAlternateBaseViewInfo | undefined {
        const trimmedView = viewName?.trim().toLowerCase();
        if (!trimmedView) {
            return undefined;
        }
        const trimmedSchema = schemaName?.trim().toLowerCase();
        return this._alternateBaseViews.find(v => {
            if (v.ViewName?.trim().toLowerCase() !== trimmedView) {
                return false;
            }
            if (trimmedSchema && trimmedSchema.length > 0) {
                return v.EffectiveSchemaName.trim().toLowerCase() === trimmedSchema;
            }
            return true;
        });
    }

    private static __createdAtFieldName = '__mj_CreatedAt';
    private static __updatedAtFieldName = '__mj_UpdatedAt';
    private static __deletedAtFieldName = '__mj_DeletedAt';
    private static __createdByUserIDFieldName = '__mj_CreatedByUserID';
    private static __updatedByUserIDFieldName = '__mj_UpdatedByUserID';
    private static __createdByUserFieldName = '__mj_CreatedByUser';
    private static __updatedByUserFieldName = '__mj_UpdatedByUser';
    /**
     * Returns the name of the special reserved field that is used to store the CreatedAt timestamp across all of MJ. This is only used when an entity has TrackRecordChanges turned on
     */
    public static get CreatedAtFieldName(): string {
        return EntityInfo.__createdAtFieldName;
    }
    /**
     * Returns the name of the special reserved field that is used to store the UpdatedAt timestamp across all of MJ. This is only used when an entity has TrackRecordChanges turned on
     */
    public static get UpdatedAtFieldName(): string {
        return EntityInfo.__updatedAtFieldName;
    }
    /**
     * Returns the name of the special reserved field that is used to store the DeletedAt timestamp across all of MJ. This is only used when an entity has DeleteType=Soft
     */
    public static get DeletedAtFieldName(): string {
        return EntityInfo.__deletedAtFieldName;
    }
    /**
     * Returns the name of the special reserved field that stores the creating User's ID when CodeGen user-audit tracking is enabled on the entity.
     */
    public static get CreatedByUserIDFieldName(): string {
        return EntityInfo.__createdByUserIDFieldName;
    }
    /**
     * Returns the name of the special reserved field that stores the last-updating User's ID when CodeGen user-audit tracking is enabled on the entity.
     */
    public static get UpdatedByUserIDFieldName(): string {
        return EntityInfo.__updatedByUserIDFieldName;
    }
    /**
     * Returns the base-view joined display-name field name paired with `__mj_CreatedByUserID`.
     */
    public static get CreatedByUserFieldName(): string {
        return EntityInfo.__createdByUserFieldName;
    }
    /**
     * Returns the base-view joined display-name field name paired with `__mj_UpdatedByUserID`.
     */
    public static get UpdatedByUserFieldName(): string {
        return EntityInfo.__updatedByUserFieldName;
    }

    /**
     * Entity flags that a per-table entry in CodeGen's additionalSchemaInfo config may set when CodeGen first
     * creates the entity, overriding the global `newEntityDefaults`. Typed against `EntityInfo`, so a name that
     * stops being an entity property fails to compile.
     */
    public static get ConfigurableAtCreationAttributes(): readonly EntityConfigurableAtCreationAttribute[] {
        return ENTITY_CONFIGURABLE_AT_CREATION_ATTRIBUTES;
    }

    /**
     * This static factory method is used to check to see if the entity in question is active or not
     * If it is not active, it will throw an exception or log a warning depending on the status of the entity being
     * either Deprecated or Disabled.
     * @param entity - the EntityInfo object to check the status of 
     * @param callerName - the name of the caller that is calling this method, used for logging purposes such as BaseEntity::constructor as an example.
     */
    public static AssertEntityActiveStatus(entity: EntityInfo, callerName: string) {
        if (!entity) {
            throw new Error(`Entity must be provided to call AssertEntityActiveStatus. Caller: ${callerName}`);
        }
        if (entity.Status?.trim().toLowerCase() === 'deprecated') {
            // Record deprecation warning - will be batched and displayed after debounce period
            WarningManager.Instance.RecordEntityDeprecationWarning(
                entity.Name,
                callerName
            );
        }
        else if (entity.Status?.trim().toLowerCase() === 'disabled') {
            // console.error and throw the exception
            const exceptionString = `${callerName}: Entity ${entity.Name} is disabled and cannot be used.`;
            LogError(exceptionString);
            throw new Error(exceptionString);
        }
    }

    /**
     * @returns The BaseTable but with spaces inbetween capital letters
     * */
    get BaseTableDisplayName(): string {
        return this.BaseTable.replace(/([A-Z])/g, ' $1').trim();
    }

    /**
     * Returns the DisplayName if it exists, otherwise returns the Name.
     */
    get DisplayNameOrName(): string {
        return this.DisplayName ? this.DisplayName : this.Name;
    }

    /**
     * Returns a business-user-friendly PLURAL of the entity's display name, e.g. "Contacts", "Companies",
     * "Addresses". Derived from `DisplayNameOrName` via `GeneratePluralName`, so a per-deployment
     * `DisplayName` override flows through (rename the entity's DisplayName to "Member" and this returns
     * "Members"). Handles irregular plurals and the common English rules (`-y` to `-ies`, `-s/ch/sh/x/z` to `-es`).
     *
     * This is the seam for surfacing the user's own domain nouns in place of the platform meta-noun
     * "entity" on business-user surfaces (empty states, counts, headers). It is display-only: never use it
     * as a lookup key. If the display name is already plural, `GeneratePluralName` returns it unchanged.
     *
     * Memoized per instance: templates read this on every change-detection pass, and the source name
     * is fixed per metadata load (the same assumption `_nameFieldCache` relies on). The cache is keyed
     * by the source name so it stays correct if `DisplayName` is ever mutated in place.
     */
    get DisplayNamePlural(): string {
        const source = this.DisplayNameOrName;
        if (this._displayNamePluralCache?.source !== source) {
            this._displayNamePluralCache = { source, plural: EntityInfo.matchLeadingCase(source, GeneratePluralName(source)) };
        }
        return this._displayNamePluralCache.plural;
    }

    /**
     * Gives `plural` the same leading-letter case as `source`. The irregular-plural table stores
     * lowercase values ('person' → 'people'), so without this an empty state reads "No people to
     * display". Only the first letter is touched: `capitalizeFirstLetterOnly` would also capitalize a
     * name that deliberately starts lowercase ("iPhone" → "IPhones").
     */
    private static matchLeadingCase(source: string, plural: string): string {
        const lead = source.charAt(0);
        const startsUpper = lead !== lead.toLowerCase();
        return startsUpper && plural.length > 0 ? plural.charAt(0).toUpperCase() + plural.slice(1) : plural;
    }

    /**
     * Returns the EntityField object for the Field that has IsNameField set to true. If multiple fields have IsNameField on, the function will return the first field (by sequence) that matches. 
     * If no fields match, if there is a field called "Name", that is returned. If there is no field called "Name", null is returned.
     */
    get NameField(): EntityFieldInfo | null {
      // Multiple fields can have IsNameField=true (e.g. Entity has both `Name`
      // and `DisplayName` marked). Without a deterministic preference, the
      // pick depends on `this.Fields` insertion order — which differs between
      // SQL Server (where `Name` happens to come first) and PostgreSQL (where
      // `DisplayName` does). Codegen builds JOIN aliases off NameField, so
      // the divergence produces views like `vwDatasetItems` that SELECT the
      // wrong column on PG (`DisplayName AS "Entity"` instead of
      // `Name AS "Entity"`), and downstream consumers like
      // TemplateEngineBase.GetDatasetByName then look up `"Templates"`
      // (the DisplayName) instead of `"MJ: Templates"` (the actual Name) and
      // crash with `Entity Templates not found in metadata`.
      //
      // Resolution rule: when more than one field claims IsNameField, prefer
      // the one literally named `Name`. Falls back to the first IsNameField
      // match (preserves prior behavior when there's no `Name` field), then
      // to a field named `Name` even without IsNameField set (legacy default).
      if (this._nameFieldCache !== undefined) return this._nameFieldCache;
      const candidates = this.Fields.filter((f) => f.IsNameField);
      if (candidates.length > 1) {
        const literalName = candidates.find((f) => f.Name?.trim().toLowerCase() === 'name');
        if (literalName) {
          this._nameFieldCache = literalName;
          return literalName;
        }
      }
      this._nameFieldCache = candidates.length > 0 ? candidates[0] : (this.FieldByName('name') ?? null);
      return this._nameFieldCache;
    }

    /**************************************************************************
     * IS-A Type Relationship Computed Properties
     *
     * These properties support the IS-A (parent/child type) inheritance model
     * where child entities share their parent's primary key and inherit all
     * parent fields. Example: Meeting IS-A Product, Webinar IS-A Meeting.
     **************************************************************************/

    /**
     * Returns the parent EntityInfo for IS-A type inheritance, or null if this entity
     * has no parent type. Uses the existing ParentID column on the Entity table.
     * Example: For "Meetings" entity with ParentID pointing to "Products", returns the Products EntityInfo.
     */
    get ParentEntityInfo(): EntityInfo | null {
        if (!this.ParentID) return null;
        const p = MetadataProviderFor(this);
        if (p?.EntityByID) {
            return p.EntityByID(this.ParentID) ?? null;
        }
        return p?.Entities?.find(e => UUIDsEqual(e.ID, this.ParentID)) ?? null;
    }

    /**
     * Returns all child entities that have their ParentID set to this entity's ID.
     * These represent IS-A type specializations of this entity.
     * Example: For "Products" entity, might return [Meetings, Publications].
     *
     * When `AllowMultipleSubtypes` is true on this entity, multiple children can
     * coexist for the same parent record (overlapping subtypes). When false (default),
     * only one child type is allowed per parent record (disjoint subtypes).
     */
    get ChildEntities(): EntityInfo[] {
        const provider = MetadataProviderFor(this);
        const entities = provider?.Entities;
        if (!entities || entities.length === 0) {
            return [];
        }
        const cached = _entityChildEntitiesCache.get(this);
        if (cached && cached.provider === provider && cached.entitiesRef === entities && cached.entitiesLen === entities.length) {
            return cached.children;
        }
        const children = entities.filter(e => UUIDsEqual(e.ParentID, this.ID));
        _entityChildEntitiesCache.set(this, {
            provider,
            entitiesRef: entities,
            entitiesLen: entities.length,
            children,
        });
        return children;
    }

    /**
     * Convenience alias: returns true when this entity is a parent type that allows
     * overlapping (non-disjoint) subtypes. Equivalent to checking both
     * `IsParentType` and `AllowMultipleSubtypes`.
     */
    get HasOverlappingSubtypes(): boolean {
        return this.IsParentType && this.AllowMultipleSubtypes;
    }

    // Cache for ParentChain to avoid repeated walks
    private _parentChainCache: EntityInfo[] | null = null;

    /**
     * Walks the IS-A chain upward from this entity to the root, returning all parent entities.
     * Does NOT include this entity itself.
     * Example: For Webinars (IS-A Meetings IS-A Products), returns [Meetings, Products].
     * Results are cached after first computation for performance — but only a COMPLETE chain:
     * one that ends at an entity with no parent, or at a cycle. A walk cut short because a
     * `ParentID` did not resolve (asked before the provider had its entities) is returned but not
     * kept, so it cannot pin an incomplete answer; field security reads this chain to decide
     * whether an ancestor's rules apply.
     */
    get ParentChain(): EntityInfo[] {
        if (this._parentChainCache !== null) return this._parentChainCache;

        const chain: EntityInfo[] = [];
        let current = this.ParentEntityInfo;
        let complete = !this.ParentID || current !== null;
        const visited = new Set<string>(); // circular reference protection
        while (current) {
            if (visited.has(current.ID)) break; // prevent infinite loop
            visited.add(current.ID);
            chain.push(current);
            const next = current.ParentEntityInfo;
            if (current.ParentID && !next) {
                complete = false;
            }
            current = next;
        }
        if (complete) {
            this._parentChainCache = chain;
        }
        return chain;
    }

    /**
     * Returns true if this entity is a child type in an IS-A relationship (has a parent entity).
     */
    get IsChildType(): boolean {
        return this.ParentID != null;
    }

    /**
     * Returns true if this entity is a parent type in an IS-A relationship (has child entities).
     */
    get IsParentType(): boolean {
        return this.ChildEntities.length > 0;
    }

    /**
     * Returns true when this entity is the ROOT of an IS-A hierarchy: it has subtypes below it and
     * no parent type above it. The root is where the shared primary key originates and where
     * `AllowMultipleSubtypes` is decided, so it is the row most IS-A questions resolve back to.
     */
    get IsRootType(): boolean {
        return this.IsParentType && !this.IsChildType;
    }

    /**
     * Returns true when this entity is a LEAF of an IS-A hierarchy: it has a parent type and no
     * subtypes of its own. A leaf is the only kind of IS-A entity that can be created by promotion
     * without also being something else's parent.
     */
    get IsLeafType(): boolean {
        return this.IsChildType && !this.IsParentType;
    }

    /**
     * Returns true when this entity takes part in an IS-A hierarchy at all, in any role.
     *
     * The cheap guard for "does IS-A apply here?", which otherwise gets written as
     * `IsChildType || IsParentType` at every call site — and gets written as just `IsChildType`
     * about half the time, which silently skips every root and intermediate type.
     */
    get ParticipatesInIsA(): boolean {
        return this.IsChildType || this.IsParentType;
    }

    /**
     * This entity's role in the IS-A graph as ONE value, for the common "what is this?" lookup.
     *
     * `Intermediate` is the case that makes booleans awkward: an entity can be a child AND a parent
     * at once (Webinars IS-A Meetings IS-A Products makes Meetings both), so code that branches on
     * `IsChildType` alone quietly mishandles the middle of every chain deeper than two.
     */
    get IsARole(): 'None' | 'Root' | 'Intermediate' | 'Leaf' {
        if (!this.ParticipatesInIsA) return 'None';
        if (!this.IsChildType) return 'Root';
        return this.IsParentType ? 'Intermediate' : 'Leaf';
    }

    /**
     * The ROOT entity of this entity's IS-A hierarchy — itself when it is already the root, and
     * `null` when it takes part in no hierarchy.
     *
     * Saves every caller the "walk up until ParentEntityInfo is null" loop, which is where the
     * cycle guard gets forgotten. Backed by {@link ParentChain}, which is cached and cycle-safe.
     */
    get RootEntityInfo(): EntityInfo | null {
        if (!this.ParticipatesInIsA) return null;
        const chain = this.ParentChain;
        return chain.length > 0 ? chain[chain.length - 1] : this;
    }

    /**
     * Every entity BELOW this one in the IS-A graph, at any depth — the downward twin of
     * {@link ParentChain}, which already walks upward.
     *
     * {@link ChildEntities} is DIRECT children only, and that distinction is a trap: on
     * Products → Meetings → Webinars, `Products.ChildEntities` omits Webinars entirely, so a
     * "find every subtype" written against it misses everything past the first level. Not cached,
     * because subtypes are discovered by scanning all entities and this is not a hot path; guarded
     * against cycles the same way `ParentChain` is.
     */
    get DescendantEntities(): EntityInfo[] {
        const descendants: EntityInfo[] = [];
        const visited = new Set<string>();
        const queue: EntityInfo[] = [...this.ChildEntities];
        while (queue.length > 0) {
            const next = queue.shift()!;
            if (visited.has(next.ID)) continue;
            visited.add(next.ID);
            descendants.push(next);
            queue.push(...next.ChildEntities);
        }
        return descendants;
    }

    /**
     * Returns all fields from all parent entities in the IS-A chain, excluding primary keys,
     * virtual fields, and timestamp fields (__mj_ prefixed). These represent the inherited
     * fields that should be available on child entities.
     */
    get AllParentFields(): EntityFieldInfo[] {
        const fields: EntityFieldInfo[] = [];
        for (const parent of this.ParentChain) {
            fields.push(...parent.Fields.filter(
                f => !f.IsPrimaryKey && !f.Name.startsWith('__mj_') && !f.IsVirtual
            ));
        }
        return fields;
    }

    // Cache for ParentEntityFieldNames
    private _parentEntityFieldNamesCache: Set<string> | null = null;

    /**
     * Returns a cached Set of field names that belong to parent entities in the IS-A chain,
     * including the shared primary key(s). Used for efficient field routing in
     * BaseEntity.Set/Get/SetMany/Hydrate operations.
     * The Set enables O(1) lookup to determine if a field should be routed to the parent entity.
     *
     * Note: AllParentFields excludes PKs (they aren't "inherited data" fields), but the
     * routing set must include them so that SetMany and Hydrate can forward the shared
     * IS-A primary key to parent entities.
     */
    get ParentEntityFieldNames(): Set<string> {
        if (this._parentEntityFieldNamesCache !== null) return this._parentEntityFieldNamesCache;

        const names = this.AllParentFields.map(f => f.Name);

        // Add shared PK names from the immediate parent — these are excluded from
        // AllParentFields but must be routed so parent entities receive their identity.
        const parentEntity = this.ParentEntityInfo;
        if (parentEntity) {
            for (const pk of parentEntity.PrimaryKeys) {
                if (!names.includes(pk.Name)) {
                    names.push(pk.Name);
                }
            }
        }

        this._parentEntityFieldNamesCache = new Set(names);
        return this._parentEntityFieldNamesCache;
    }

    /**
     * Returns the Permissions for this entity for a given user, based on the roles the user is part of.
     *
     * Allow rows are OR-aggregated across all of the user's matching roles; any single
     * Allow on an action yields permission for that action. Deny rows from any matching
     * role then *subtract* from the aggregated Allow set — so a Deny on `CanDelete`
     * overrides a Delete grant that the user otherwise has from another role. This lets
     * administrators carve out specific role exclusions without restructuring the Allow
     * hierarchy. Rows with a missing/unknown Type default to Allow for backwards
     * compatibility with data written before the Type column existed (Phase 2b).
     */
    public GetUserPermisions(user: UserInfo ): EntityUserPermissionInfo {
        try {
            const _ = user.UserRoles; // preserve throw-on-null behavior
            const userRoleIds = getUserRoleIdSet(user);
            const perms = this.Permissions;
            const permsLen = perms.length;
            const apiFlags =
                (this.AllowCreateAPI ? 1 : 0) |
                (this.AllowUpdateAPI ? 2 : 0) |
                (this.AllowDeleteAPI ? 4 : 0);

            let permsStamp = permsLen;
            for (let k = 0; k < permsLen; k++) {
                const p = perms[k];
                const mask =
                    (p.CanCreate ? 1 : 0) |
                    (p.CanRead ? 2 : 0) |
                    (p.CanUpdate ? 4 : 0) |
                    (p.CanDelete ? 8 : 0) |
                    (p.IsDeny ? 16 : 0);
                permsStamp = ((permsStamp * 31) + mask) | 0;
            }
            const firstPermRoleId = permsLen > 0 ? perms[0].RoleID : undefined;
            const lastPermRoleId = permsLen > 0 ? perms[permsLen - 1].RoleID : undefined;

            let byUser = _entityUserPermissionsCache.get(this);
            const cached = byUser?.get(user);
            if (
                cached &&
                cached.generation === _fieldSecurityGeneration &&
                cached.permissionsRef === perms &&
                cached.permissionsLen === permsLen &&
                cached.permissionsStamp === permsStamp &&
                cached.firstPermRoleId === firstPermRoleId &&
                cached.lastPermRoleId === lastPermRoleId &&
                cached.roleIdsRef === userRoleIds &&
                cached.apiFlags === apiFlags
            ) {
                return cached.result;
            }

            const allow = { CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false };
            const deny = { CanCreate: false, CanRead: false, CanUpdate: false, CanDelete: false };

            if (userRoleIds.size > 0) {
                for (let j: number = 0; j < permsLen; j++) {
                    const ep: EntityPermissionInfo = perms[j];
                    const normRoleId = ep.NormalizedRoleID;
                    if (normRoleId && userRoleIds.has(normRoleId)) {
                        const bucket = ep.IsDeny ? deny : allow;
                        bucket.CanCreate = bucket.CanCreate || !!ep.CanCreate;
                        bucket.CanRead   = bucket.CanRead   || !!ep.CanRead;
                        bucket.CanUpdate = bucket.CanUpdate || !!ep.CanUpdate;
                        bucket.CanDelete = bucket.CanDelete || !!ep.CanDelete;
                    }
                }
            }

            // An API-driven action also requires that the entity ALLOWS that action at all
            // (`Allow*API`). No role grant can create/update/delete records of an entity whose
            // corresponding API is disabled — so fold the entity-level flag into the result.
            // (Read has no `Allow*API` flag; it's governed by the entity view, so it's unchanged.)
            const userPermission: EntityUserPermissionInfo = new EntityUserPermissionInfo();
            userPermission.CanCreate = Boolean(this.AllowCreateAPI && allow.CanCreate && !deny.CanCreate);
            userPermission.CanRead   = Boolean(allow.CanRead && !deny.CanRead);
            userPermission.CanUpdate = Boolean(this.AllowUpdateAPI && allow.CanUpdate && !deny.CanUpdate);
            userPermission.CanDelete = Boolean(this.AllowDeleteAPI && allow.CanDelete && !deny.CanDelete);
            userPermission.Entity = this;
            userPermission.User = user;

            if (!byUser) {
                byUser = new WeakMap<UserInfo, EntityUserPermissionsMemoEntry>();
                _entityUserPermissionsCache.set(this, byUser);
            }
            byUser.set(user, {
                generation: _fieldSecurityGeneration,
                permissionsRef: perms,
                permissionsLen: permsLen,
                permissionsStamp: permsStamp,
                firstPermRoleId,
                lastPermRoleId,
                roleIdsRef: userRoleIds,
                apiFlags,
                result: userPermission,
            });

            return userPermission;
        }
        catch (err) {
            console.log(err)
            return null;
        }
    }

    /**
     * Checks whether the specified user has the requested permission (`Read`, `Create`, `Update`, or `Delete`)
     * on this entity. When `this.Permissions` is empty/uninitialized (e.g., in lightweight unit-test fixtures),
     * returns `true` so unconfigured fixtures are not blocked.
     */
    public CheckPermissions(user: UserInfo, type: EntityPermissionType, throwError: boolean = false): boolean {
        if (!user || !this.Permissions || this.Permissions.length === 0) {
            return true;
        }
        const perms = this.GetUserPermisions(user);
        if (!perms) {
            if (throwError) {
                throw new Error(`Permission check failed for user on entity ${this.Name}`);
            }
            return false;
        }
        let allowed = false;
        switch (type) {
            case EntityPermissionType.Read:
                allowed = perms.CanRead;
                break;
            case EntityPermissionType.Create:
                allowed = perms.CanCreate;
                break;
            case EntityPermissionType.Update:
                allowed = perms.CanUpdate;
                break;
            case EntityPermissionType.Delete:
                allowed = perms.CanDelete;
                break;
            default:
                allowed = false;
                break;
        }
        if (!allowed && throwError) {
            throw new Error(`User does not have ${type} permission on ${this.Name}`);
        }
        return allowed;
    }

    /**
     * Determines if a given user, for a given permission type, is exempt from RowLevelSecurity or not.
     *
     * A permission row confers an exemption only for an operation it GRANTS (the matching `Can*`
     * flag is true) and leaves unfiltered. A row that does not grant the operation has no filter
     * for it either, and that absence means "not applicable", not "unrestricted" — so it must not
     * lift a filter that another of the user's roles binds. Without the `Can*` check, a role that
     * grants only reads (CanCreate=false, hence CreateRLSFilterID=null) made every holder of that
     * role exempt from CREATE row-level security, which is the shape of the 'UI' role every
     * authenticated user holds on nearly every entity.
     * @param user 
     * @param type 
     * @returns 
     */
    public UserExemptFromRowLevelSecurity(user: UserInfo, type: EntityPermissionType): boolean {
        const _ = user.UserRoles; // preserve throw-on-null behavior if user is null/undefined
        if (this.hasMatchingDenyPermission(user, type)) {
            return false;
        }
        const userRoleIds = getUserRoleIdSet(user);
        if (userRoleIds.size === 0) {
            return false;
        }
        for (let j: number = 0; j < this.Permissions.length; j++) {
            const ep: EntityPermissionInfo = this.Permissions[j];
            if (ep.IsDeny) {
                continue; // a Deny row's Can* flags are denials, never grants — it cannot exempt anyone
            }
            const normRoleId = ep.NormalizedRoleID;
            if (normRoleId && userRoleIds.has(normRoleId)) { // user has this role 
                switch (type) {
                    case EntityPermissionType.Create:
                        if (ep.CanCreate && !ep.CreateRLSFilterID)
                            return true;
                        break;
                    case EntityPermissionType.Read:
                        if (ep.CanRead && !ep.ReadRLSFilterID)
                            return true;
                        break;
                    case EntityPermissionType.Update:
                        if (ep.CanUpdate && !ep.UpdateRLSFilterID)
                            return true;
                        break;
                    case EntityPermissionType.Delete:
                        if (ep.CanDelete && !ep.DeleteRLSFilterID)
                            return true;
                        break;
                }

            }
        }
        return false; // if we get here, the user is NOT exempt from RLS for this Permission Type
    }

    /**
     * Returns true if the user holds an explicit Deny permission row targeting `type`.
     */
    private hasMatchingDenyPermission(user: UserInfo, type: EntityPermissionType): boolean {
        const userRoleIds = getUserRoleIdSet(user);
        if (userRoleIds.size === 0) {
            return false;
        }
        for (let j: number = 0; j < this.Permissions.length; j++) {
            const ep: EntityPermissionInfo = this.Permissions[j];
            if (!ep.IsDeny) {
                continue;
            }
            const normRoleId = ep.NormalizedRoleID;
            if (!normRoleId || !userRoleIds.has(normRoleId)) {
                continue;
            }
            switch (type) {
                case EntityPermissionType.Create:
                    if (ep.CanCreate) return true;
                    break;
                case EntityPermissionType.Read:
                    if (ep.CanRead) return true;
                    break;
                case EntityPermissionType.Update:
                    if (ep.CanUpdate) return true;
                    break;
                case EntityPermissionType.Delete:
                    if (ep.CanDelete) return true;
                    break;
            }
        }
        return false;
    }
    
    /**
     * Returns RLS security info attributes for a given user and permission type.
     *
     * Only permission rows that GRANT the operation contribute a filter: an Allow row whose matching
     * `Can*` flag is true. Deny rows are skipped outright — on a Deny row a set `Can*` flag means
     * "deny that operation", and a user carrying one fails the permission gate before this runs
     * (`GetUserPermisions` subtracts Deny from Allow), so reading it as a grant would be wrong even
     * though it is unreachable. The filters of a user's roles are OR'd together by the caller, so a filter collected
     * from a row that does not grant the operation would WIDEN the clause: a user granted Create by
     * role A (bound to filter F1) would create against `F1 OR F2` when role B keeps a leftover
     * `CreateRLSFilterID = F2` beside `CanCreate = false`. `GetUserPermisions` aggregates the flags
     * across roles, so such a user passes the permission gate on role A alone; nothing else stops
     * F2 from applying. A user with no granting row gets no clause here — and no permission either.
     * @param user 
     * @param type 
     * @returns 
     */
    public GetUserRowLevelSecurityInfo(user: UserInfo, type: EntityPermissionType): RowLevelSecurityFilterInfo[] {
        const _ = user.UserRoles; // preserve throw-on-null behavior if user is null/undefined
        const rlsList: RowLevelSecurityFilterInfo[] = [];
        const userRoleIds = getUserRoleIdSet(user);
        if (userRoleIds.size === 0) {
            return rlsList;
        }
        for (let j: number = 0; j < this.Permissions.length; j++) {
            const ep: EntityPermissionInfo = this.Permissions[j];
            if (ep.IsDeny) {
                continue; // never a grant — see the doc comment
            }
            const normRoleId = ep.NormalizedRoleID;
            if (normRoleId && userRoleIds.has(normRoleId)) { // user has this role
                let matchObject: RowLevelSecurityFilterInfo = null;
                switch (type) {
                    case EntityPermissionType.Create:
                        if (ep.CanCreate && ep.CreateRLSFilterID)
                            matchObject = ep.CreateRLSFilterObject;
                        break;
                    case EntityPermissionType.Read:
                        if (ep.CanRead && ep.ReadRLSFilterID)
                            matchObject = ep.ReadRLSFilterObject;
                        break;
                    case EntityPermissionType.Update:
                        if (ep.CanUpdate && ep.UpdateRLSFilterID)
                            matchObject = ep.UpdateRLSFilterObject;
                        break;
                    case EntityPermissionType.Delete:
                        if (ep.CanDelete && ep.DeleteRLSFilterID)
                            matchObject = ep.DeleteRLSFilterObject;
                        break;
                }
                if (matchObject) {
                    // we have a match, so add it to the list if it isn't already there
                    const existingMatch: RowLevelSecurityFilterInfo = rlsList.find((r) => UUIDsEqual(r.ID, matchObject.ID));
                    if (!existingMatch)
                        rlsList.push(matchObject);
                }
            }
        }
        return rlsList;
    }

    /**
     * Generates a where clause for SQL filtering for a given entity for a given user and permission type. If there is no RLS for a given entity or the user is exempt from RLS for the entity, a blank string is returned.
     *
     * @deprecated ROLE RLS ONLY — this method is subject to the role-RLS exemption and
     * silently omits API-key row filters, so a caller reaching for this familiar name gets
     * a clause that is fail-open for filtered API-key sessions. Use
     * {@link GetEffectiveRowFilterWhereClause}, which composes every filter layer. A repo
     * test asserts no non-test caller exists outside that method.
     * @param user
     * @param type
     * @param returnPrefix
     * @returns
     */
    public GetUserRowLevelSecurityWhereClause(user: UserInfo, type: EntityPermissionType, returnPrefix: string, platform?: DatabasePlatform): string {
        // Central exemption check: if the user holds any role that grants this
        // permission without an RLS filter, they are exempt — return no filter.
        if (this.UserExemptFromRowLevelSecurity(user, type)) {
            return '';
        }

        const sRLSSQL = this.roleRowFilterClause(user, type, null, platform);
        if (sRLSSQL.length === 0) {
            return '';
        }
        return `${returnPrefix && returnPrefix.length > 0 ? returnPrefix + ' ' : ''}${sRLSSQL}`;
    }

    /**
     * Resolves the database platform for RLS filter variant selection: uses an explicit
     * caller-supplied platform when provided, otherwise reads `PlatformKey` from the
     * entity's owning metadata provider when available.
     */
    private resolveRLSPlatform(explicitPlatform?: DatabasePlatform): DatabasePlatform | undefined {
        if (explicitPlatform) {
            return explicitPlatform;
        }
        const provider = MetadataProviderFor(this) as { PlatformKey?: DatabasePlatform } | undefined;
        return provider?.PlatformKey;
    }

    /**
     * The role layer of the row filter, '' when no role filter applies. Callers check the
     * role-RLS exemption first. With a `binder`, user values bind as parameters
     * ({@link RowLevelSecurityFilterInfo.MarkupFilterParameterized}).
     */
    private roleRowFilterClause(user: UserInfo, type: EntityPermissionType, binder: RowFilterParameterBinder | null, platform?: DatabasePlatform): string {
        const userRLS = this.GetUserRowLevelSecurityInfo(user, type);
        if (!userRLS || userRLS.length === 0) {
            return '';
        }
        if (IsUnscopedAnonymousMagicLinkUser(user)) {
            // An unscoped anonymous magic-link user subject to a row filter on this entity fails
            // closed cleanly rather than risking partial evaluation against SHARED_ANONYMOUS_USER_ID.
            return '(1=0)';
        }
        const resolvedPlatform = this.resolveRLSPlatform(platform);
        const options: MarkupFilterOptions | undefined = resolvedPlatform ? { platform: resolvedPlatform } : undefined;
        // The user is NOT exempt, so every filter that applies is OR'd together. Each filter is
        // parenthesized, and a group of two or more is parenthesized as a whole, so a predicate the
        // caller ANDs beside the clause (`WHERE ID = @p0 AND <clause>`) applies to every filter rather
        // than binding to the first one only. A single filter keeps its one pair of parentheses.
        const terms = userRLS.map((rls) => `(${binder ? rls.MarkupFilterParameterized(user, binder, options) : rls.MarkupFilterText(user, options)})`);
        return terms.length > 1 ? `(${terms.join(' OR ')})` : terms[0];
    }

    /**
     * The EFFECTIVE row-filter clause for a user + permission type: role RLS (subject to the
     * role exemption) AND the API-key row filters carried on the session (NOT subject to the
     * role exemption — a key ceiling exists precisely to bind principals whose roles are
     * unrestricted; see UserExemptFromRowLevelSecurity, which exempts off the mere presence
     * of a filter-less permission row). Composition: OR within the role layer (roles are
     * additive), AND across layers (no layer can widen another). Returns '' only when no
     * layer contributes.
     *
     * This is THE method every enforcement point must call. Deterministic by construction —
     * key-filter clauses render in FilterID order and list tokens sort their elements —
     * because the identical clause participates in the RunView cache fingerprint (INV-2):
     * any nondeterminism silently splits or merges cache slots.
     *
     * The application-ceiling layer (APIApplicationScope.RowFilterID) is deferred to v2 by
     * design decision; the column ships unused and the term composes here when it lands.
     *
     * With a `binder`, the user's values bind as query parameters (#5713): same layers, same
     * order, same composition, but each token that is a whole quoted literal is replaced by the
     * placeholder `binder` returns, so the clause text is the same for every user and the
     * database reuses one plan per query shape. The binder collects the parameters in
     * placeholder order, and binds nothing when no layer contributes. The binder is an optional
     * argument of this method rather than a separate one so that every implementation of the
     * method, test doubles included, keeps answering the call. The RunView cache fingerprint
     * must call this without a binder: the literal clause is what keeps two users from sharing
     * a cached result.
     */
    public GetEffectiveRowFilterWhereClause(
        user: UserInfo,
        type: EntityPermissionType,
        returnPrefix: string,
        binder?: RowFilterParameterBinder,
        platform?: DatabasePlatform,
        options?: { readonly SkipRoleClause?: boolean; readonly HasNativePolicy?: boolean }
    ): string {
        const sql = this.effectiveRowFilterClause(user, type, binder ?? null, platform, options);
        if (sql.length === 0) {
            return '';
        }
        return `${returnPrefix && returnPrefix.length > 0 ? returnPrefix + ' ' : ''}${sql}`;
    }

    /** The composed row-filter clause without a prefix; literal when `binder` is null. */
    private effectiveRowFilterClause(
        user: UserInfo,
        type: EntityPermissionType,
        binder: RowFilterParameterBinder | null,
        platform?: DatabasePlatform,
        options?: { readonly SkipRoleClause?: boolean; readonly HasNativePolicy?: boolean }
    ): string {
        if (options?.HasNativePolicy && IsUnscopedAnonymousMagicLinkUser(user)) {
            return '(1=0)';
        }
        const layers: string[] = [];
        if (!options?.SkipRoleClause) {
            if (user && this.hasMatchingDenyPermission(user, type)) {
                return '(1=0)';
            }
            // The literal form goes through GetUserRowLevelSecurityWhereClause, which applies the exemption
            // itself (and respects test spies); roleRowFilterClause fails closed to (1=0) when an unscoped
            // anonymous magic-link caller has an applicable row filter on this entity.
            const roleClause = binder === null
                ? this.GetUserRowLevelSecurityWhereClause(user, type, '', platform)
                : (this.UserExemptFromRowLevelSecurity(user, type) ? '' : this.roleRowFilterClause(user, type, binder, platform));
            if (roleClause === '(1=0)') {
                return '(1=0)';
            }
            if (roleClause && roleClause.length > 0) {
                layers.push(`(${roleClause})`);
            }
        }
        const keyClause = this.getAPIKeyRowFilterClause(user, type, binder, platform);
        if (keyClause && keyClause.length > 0) {
            layers.push(`(${keyClause})`);
        }
        // Always evaluate the actor ceiling when targetWithinActor is active — even when
        // options?.SkipRoleClause is true — because native DB RLS stamps the target user,
        // never the impersonating actor.
        if (user?.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
            const actorClause = this.getImpersonationActorCeilingClause(user, type, binder, platform, options);
            if (actorClause === '(1=0)') {
                return '(1=0)';
            }
            if (actorClause && actorClause.length > 0) {
                layers.push(`(${actorClause})`);
            }
        }
        return layers.join(' AND ');
    }

    /**
     * Evaluates the impersonating actor's effective RLS ceiling for `targetWithinActor` sessions.
     * Fails closed to `'(1=0)'` when the actor user reference is missing, carries its own nested
     * impersonation context, or lacks permission for `type` on this entity.
     */
    private getImpersonationActorCeilingClause(
        targetUser: UserInfo,
        type: EntityPermissionType,
        binder: RowFilterParameterBinder | null,
        platform?: DatabasePlatform,
        options?: { readonly SkipRoleClause?: boolean; readonly HasNativePolicy?: boolean }
    ): string {
        const actorUser = targetUser.ImpersonationActorUser;
        if (!actorUser || actorUser.ImpersonationContext) {
            return '(1=0)';
        }
        if (!this.userHasActorPermissionForType(actorUser, type)) {
            return '(1=0)';
        }
        return this.effectiveRowFilterClause(
            actorUser,
            type,
            binder,
            platform,
            options?.HasNativePolicy !== undefined ? { HasNativePolicy: options.HasNativePolicy } : undefined
        );
    }

    private userHasActorPermissionForType(actorUser: UserInfo, type: EntityPermissionType): boolean {
        if (!this.Permissions || this.Permissions.length === 0) {
            return true;
        }
        const perms = this.GetUserPermisions(actorUser);
        if (!perms) {
            return false;
        }
        switch (type) {
            case EntityPermissionType.Read:
                return perms.CanRead;
            case EntityPermissionType.Create:
                return perms.CanCreate;
            case EntityPermissionType.Update:
                return perms.CanUpdate;
            case EntityPermissionType.Delete:
                return perms.CanDelete;
            default:
                return false;
        }
    }

    /**
     * Resolves the API-key row-filter clause for this entity + permission type from the
     * bindings stamped on the session UserInfo. Multiple matching bindings AND together
     * (most-restrictive-wins — an unfiltered grant elsewhere cannot cancel a filter).
     * Fail-closed at every edge: a binding whose filter is missing from metadata (dangling
     * or unloaded) contributes `(1=0)`, and unresolved tokens inside a filter collapse it
     * to `(1=0)` via the match-nothing markup mode.
     */
    private getAPIKeyRowFilterClause(user: UserInfo, type: EntityPermissionType, binder: RowFilterParameterBinder | null, platform?: DatabasePlatform): string {
        const bindings = user?.APIKeyRowFilters;
        if (!bindings || bindings.length === 0) {
            return '';
        }
        const mine = bindings.filter(b => UUIDsEqual(b.EntityID, this.ID) && b.PermissionType === type);
        if (mine.length === 0) {
            return '';
        }
        const resolvedPlatform = this.resolveRLSPlatform(platform);
        const clauses = [...mine]
            .sort((a, b) => a.FilterID.localeCompare(b.FilterID)) // deterministic order for the cache fingerprint (INV-2)
            .map(b => {
                const filter = MetadataProviderFor(this)?.RowLevelSecurityFilters?.find(f => UUIDsEqual(f.ID, b.FilterID));
                if (!filter) {
                    LogError(`API-key row filter ${b.FilterID} for entity ${this.Name} not found in metadata — resolving to (1=0)`);
                    return '(1=0)';
                }
                const options: MarkupFilterOptions = {
                    unresolvedBehavior: 'match-nothing',
                    ...(resolvedPlatform ? { platform: resolvedPlatform } : {}),
                };
                return `(${binder ? filter.MarkupFilterParameterized(user, binder, options) : filter.MarkupFilterText(user, options)})`;
            });
        return clauses.join(' AND ');
    }

    /**
     * Returns a RunViewParams object that is setup to filter the related entity for the provided record
     * @param record 
     * @param relationship 
     * @param filter 
     * @returns 
     */
    public static BuildRelationshipViewParams(record: BaseEntity, relationship: EntityRelationshipInfo, filter?: string, maxRecords?: number): RunViewParams {
        const joinFields = ReadRelationshipJoinFields(relationship.Configuration);
        if (joinFields && joinFields.length > 1) {
            const multi = EntityInfo.BuildRelationshipViewParamsForJoinFields(record, relationship.RelatedEntity, joinFields);
            if (filter && filter.length > 0 && multi.ExtraFilter) {
                multi.ExtraFilter = `(${multi.ExtraFilter}) AND (${filter})`;
            }
            if (maxRecords && maxRecords > 0) multi.MaxRows = maxRecords;
            return multi;
        }
        const params: RunViewParams = {}
        let quotes: string = '';
        let keyValue: string = '';
        if (relationship.EntityKeyField && relationship.EntityKeyField.length > 0) {
            keyValue = record.Get(relationship.EntityKeyField);
            quotes = record.EntityInfo.FieldByName(relationship.EntityKeyField)?.NeedsQuotes ? "'" : '';
        }
        else {
            // currently we only support a single value for FOREIGN KEYS, so we can just grab the first value in the primary key
            const firstKey = record.FirstPrimaryKey; // first-pk-ok: FK target — a relationship's join field references one parent key column
            keyValue = firstKey.Value;
            //When creating a new record, the keyValue is null and the quotes are not needed
            quotes = keyValue && firstKey.NeedsQuotes ? "'" : '';
        }
        if (relationship.Type.trim().toLowerCase() === 'one to many') {
            // one to many
            params.ExtraFilter = `[${relationship.RelatedEntityJoinField}] = ${quotes}${keyValue}${quotes}`;
            const instanceClause = EntityInfo.buildInstanceCodeRelationshipClause(
                record,
                relationship.RelatedEntityID,
                relationship.RelatedEntity,
            );
            if (instanceClause) {
                params.ExtraFilter = `${params.ExtraFilter} AND ${instanceClause}`;
            }
        }
        else {
            // many to many
            params.ExtraFilter = `[${relationship.RelatedEntityJoinField}] IN (SELECT [${relationship.JoinEntityInverseJoinField}] FROM [${relationship.JoinView}] WHERE [${relationship.JoinEntityJoinField}] = ${quotes}${keyValue}${quotes})`;
        }

        if (filter && filter.length > 0) 
            params.ExtraFilter = `(${params.ExtraFilter}) AND (${filter})`; // caller provided their own filter, so AND it in with the relationship filter we have here

        if (relationship.DisplayUserViewID && relationship.DisplayUserViewID.length > 0) {
            // we have been given a specific view to run, use it
            params.ViewID = relationship.DisplayUserViewID;  
        }
        else {
            // no view specified, so specify the entity instead
            params.EntityName = relationship.RelatedEntity;
        }

        if (maxRecords && maxRecords > 0)   
            params.MaxRows = maxRecords;

        return params;
    }

    /**
     * One related-entity grid over several join fields (Bill-To OR Ship-To).
     */
    public static BuildRelationshipViewParamsForJoinFields(
        record: BaseEntity,
        relatedEntityName: string,
        joinFields: readonly string[],
    ): RunViewParams {
        const fields = joinFields.map((f) => f.trim()).filter((f) => f.length > 0);
        if (fields.length === 0) return { EntityName: relatedEntityName };
        if (fields.length === 1) {
            const rel = record.EntityInfo.RelatedEntities.find((r) =>
                r.RelatedEntity.trim().toLowerCase() === relatedEntityName.trim().toLowerCase()
                && r.RelatedEntityJoinField.trim().toLowerCase() === fields[0].toLowerCase(),
            );
            if (rel) return EntityInfo.BuildRelationshipViewParams(record, rel);
        }

        const firstKey = record.FirstPrimaryKey; // first-pk-ok: FK target — a relationship's join field references one parent key column
        const keyValue = firstKey.Value;
        const quotes = keyValue && firstKey.NeedsQuotes ? "'" : '';
        const clauses = fields.map((field) => `[${field}] = ${quotes}${keyValue}${quotes}`);
        let extraFilter = clauses.join(' OR ');
        const instanceClause = EntityInfo.buildInstanceCodeRelationshipClause(record, null, relatedEntityName);
        if (instanceClause) {
            extraFilter = `(${extraFilter}) AND ${instanceClause}`;
        }
        return {
            EntityName: relatedEntityName,
            ExtraFilter: extraFilter,
        };
    }

    /** The column that says which integration instance a row of a shared multi-instance table came from. */
    public static readonly IntegrationInstanceCodeColumn = '__mj_integration_InstanceCode';

    /**
     * Whether a join from this entity to `target` must also match on
     * {@link IntegrationInstanceCodeColumn}: this entity stores the column, and `target`'s primary
     * key includes it, so the foreign key alone can match a row of another instance.
     */
    public IsJoinScopedByIntegrationInstance(target: EntityInfo): boolean {
        const column = EntityInfo.IntegrationInstanceCodeColumn.toLowerCase();
        const stores = (f: EntityFieldInfo) => !f.IsVirtual && f.Name.trim().toLowerCase() === column;
        return this.Fields.some(stores) && target.PrimaryKeys.some(stores);
    }

    private static buildInstanceCodeRelationshipClause(
        record: BaseEntity,
        relatedEntityID: string | null | undefined,
        relatedEntityName: string | null | undefined,
    ): string | null {
        const INSTANCE_COL = EntityInfo.IntegrationInstanceCodeColumn;
        const parentField = record.EntityInfo?.FieldByName?.(INSTANCE_COL);
        if (!parentField || parentField.IsVirtual) return null;

        const instanceVal = record.Get(INSTANCE_COL);
        if (instanceVal == null || String(instanceVal).trim().length === 0) return null;

        const provider = record.ProviderToUse as unknown as IMetadataProvider | undefined;
        const relatedEntity =
            (relatedEntityID ? provider?.EntityByID?.(relatedEntityID) : undefined) ??
            (relatedEntityName ? provider?.EntityByName?.(relatedEntityName) : undefined);
        const relatedField = relatedEntity?.FieldByName?.(INSTANCE_COL);
        if (!relatedField || relatedField.IsVirtual) return null;

        const escaped = String(instanceVal).replace(/'/g, "''");
        return `[${INSTANCE_COL}] = '${escaped}'`;
    }
    
    /**
     * Default field values for a new related record so it links back to `record`.
     * When the relationship's Configuration declares `UI.join.fields`, every
     * listed FK is set (Bill-To AND Ship-To). Otherwise only
     * `RelatedEntityJoinField` is set.
     */
    public static BuildRelationshipNewRecordValues(record: BaseEntity, relationship: EntityRelationshipInfo): Record<string, unknown> {
        if (!record || !relationship) return {};
        const joinFields = ReadRelationshipJoinFields(relationship.Configuration);
        if (joinFields && joinFields.length > 0) {
            return EntityInfo.BuildRelationshipNewRecordValuesForJoinFields(record, joinFields, relationship);
        }
        const joinField = (relationship.RelatedEntityJoinField ?? '').trim();
        if (!joinField) return {};
        return { [joinField]: EntityInfo.resolveRelationshipKeyValue(record, relationship) };
    }

    /**
     * Default field values for a new related record, setting every listed join
     * field to the parent key. Use this when one grid filters on several FKs
     * (Bill-To OR Ship-To) so "New" still auto-links the child to this parent.
     */
    public static BuildRelationshipNewRecordValuesForJoinFields(
        record: BaseEntity,
        joinFields: readonly string[],
        relationship?: EntityRelationshipInfo,
    ): Record<string, unknown> {
        if (!record) return {};
        const fields = joinFields.map((f) => f.trim()).filter((f) => f.length > 0);
        if (fields.length === 0) return {};
        const keyValue = EntityInfo.resolveRelationshipKeyValue(record, relationship);
        const obj: Record<string, unknown> = {};
        for (const field of fields) {
            obj[field] = keyValue;
        }
        return obj;
    }

    private static resolveRelationshipKeyValue(record: BaseEntity, relationship?: EntityRelationshipInfo): unknown {
        const explicit = relationship?.EntityKeyField?.trim();
        if (explicit) return record.Get(explicit);
        const first = record.FirstPrimaryKey; // first-pk-ok: FK target — a relationship's join field references one parent key column
        if (first?.Name) return record.Get(first.Name);
        return first?.Value;
    }

    /**
     * Returns a RunViewParams object configured to query the related entity matched via an organic key.
     * Supports both direct field matching and transitive matching via SQL views/tables.
     * @param record - The current record whose organic key values will be used for matching
     * @param organicKeyRelatedEntity - The organic key related entity configuration
     * @param organicKey - The parent organic key definition
     * @param filter - Optional additional SQL filter to AND with the organic key filter
     * @param maxRecords - Optional max rows to return
     * @returns RunViewParams ready to pass to RunView
     */
    public static BuildOrganicKeyViewParams(
        record: BaseEntity,
        organicKeyRelatedEntity: EntityOrganicKeyRelatedEntityInfo,
        organicKey: EntityOrganicKeyInfo,
        filter?: string,
        maxRecords?: number
    ): RunViewParams {
        const params: RunViewParams = {};
        const matchFields = organicKey.MatchFieldNamesArray;

        if (organicKeyRelatedEntity.IsTransitiveMatch) {
            params.ExtraFilter = EntityInfo.buildTransitiveOrganicKeyFilter(record, organicKeyRelatedEntity, organicKey, matchFields);
        } else {
            params.ExtraFilter = EntityInfo.buildDirectOrganicKeyFilter(record, organicKeyRelatedEntity, organicKey, matchFields);
        }

        if (filter && filter.length > 0) {
            params.ExtraFilter = `(${params.ExtraFilter}) AND (${filter})`;
        }

        params.EntityName = organicKeyRelatedEntity.RelatedEntity;

        if (maxRecords && maxRecords > 0) {
            params.MaxRows = maxRecords;
        }

        return params;
    }

    /**
     * Builds an ExtraFilter for direct organic key matching (field-to-field comparison).
     *
     * Per-column normalization: each side of the comparison uses its OWN normalization
     * function (the spoke entity's organic key carries its own expression; the hub uses
     * the parent organic key's expression). At runtime we look up the spoke entity's
     * matching organic key (same Name) to find its expression. Falls back to the hub's
     * expression on both sides if the spoke doesn't carry its own.
     */
    private static buildDirectOrganicKeyFilter(
        record: BaseEntity,
        relatedEntity: EntityOrganicKeyRelatedEntityInfo,
        organicKey: EntityOrganicKeyInfo,
        matchFields: string[]
    ): string {
        const relatedFields = relatedEntity.RelatedEntityFieldNamesArray;
        const conditions: string[] = [];

        // Resolve the spoke entity's own organic key (matching by Name) to pull its
        // per-column normalization. Falls back to the hub's expression if not found.
        const spokeOrganicKey = EntityInfo.resolveSpokeOrganicKey(relatedEntity, organicKey, record.EntityInfo?.OwningProvider);

        for (let i = 0; i < matchFields.length; i++) {
            const value = record.Get(matchFields[i]);
            if (value == null) {
                // NULL values can't match — return a filter that yields no results
                return '1=0';
            }
            const relatedField = relatedFields[i] || matchFields[i];
            const escapedValue = String(value).replace(/'/g, "''");
            conditions.push(EntityInfo.wrapBothSidesWithNormalization(
                `[${relatedField}]`, spokeOrganicKey ?? organicKey,
                escapedValue, organicKey
            ));
        }

        return conditions.join(' AND ');
    }

    /**
     * Look up the spoke entity's organic key matching the hub's by Name, so we can apply
     * the spoke's own normalization function on the spoke side. Returns undefined if the
     * spoke entity doesn't have a parallel organic key — caller falls back to the hub's.
     */
    private static resolveSpokeOrganicKey(
        relatedEntity: EntityOrganicKeyRelatedEntityInfo,
        hubOrganicKey: EntityOrganicKeyInfo,
        provider?: IMetadataProvider
    ): EntityOrganicKeyInfo | undefined {
        const md = provider ?? Metadata.Provider;
        if (!md) return undefined;
        const spokeEntity = md.EntityByName?.(relatedEntity.RelatedEntity)
            ?? md.Entities?.find?.((e: EntityInfo) => e.Name === relatedEntity.RelatedEntity);
        if (!spokeEntity) return undefined;
        return spokeEntity.OrganicKeys?.find((ok) => ok.Name === hubOrganicKey.Name);
    }

    /**
     * Builds an ExtraFilter for transitive organic key matching (via SQL view/table subquery).
     */
    private static buildTransitiveOrganicKeyFilter(
        record: BaseEntity,
        relatedEntity: EntityOrganicKeyRelatedEntityInfo,
        organicKey: EntityOrganicKeyInfo,
        matchFields: string[]
    ): string {
        const transitiveMatchFields = relatedEntity.TransitiveObjectMatchFieldNamesArray;
        const conditions: string[] = [];

        // Transitive bridge values are normalized using the HUB's expression on both sides —
        // the bridge view is a synthetic projection of hub-side values, not the spoke's raw
        // column, so the spoke's own expression doesn't apply here.
        for (let i = 0; i < matchFields.length; i++) {
            const value = record.Get(matchFields[i]);
            if (value == null) {
                return '1=0';
            }
            const transitiveField = transitiveMatchFields[i] || matchFields[i];
            const escapedValue = String(value).replace(/'/g, "''");
            conditions.push(EntityInfo.wrapWithNormalization(
                `[${transitiveField}]`, organicKey, escapedValue
            ));
        }

        // TransitiveObjectName is schema-qualified (e.g. "mailchimp.vwBridge") — bracket each part separately
        const transitiveObject = relatedEntity.TransitiveObjectName!.split('.').map(p => `[${p}]`).join('.');
        return `[${relatedEntity.RelatedEntityJoinFieldName}] IN (SELECT [${relatedEntity.TransitiveObjectOutputFieldName}] FROM ${transitiveObject} WHERE ${conditions.join(' AND ')})`;
    }

    /**
     * Wraps a field expression and a literal value with the appropriate normalization
     * based on the organic key's NormalizationStrategy.
     * Returns a SQL comparison expression like: LOWER(LTRIM(RTRIM([Field]))) = LOWER(LTRIM(RTRIM('value')))
     */
    private static wrapWithNormalization(
        fieldExpression: string,
        organicKey: EntityOrganicKeyInfo,
        escapedValue: string
    ): string {
        switch (organicKey.NormalizationStrategy) {
            case 'LowerCaseTrim':
                return `LOWER(LTRIM(RTRIM(${fieldExpression}))) = LOWER(LTRIM(RTRIM('${escapedValue}')))`;
            case 'Trim':
                return `LTRIM(RTRIM(${fieldExpression})) = LTRIM(RTRIM('${escapedValue}'))`;
            case 'ExactMatch':
                return `${fieldExpression} = '${escapedValue}'`;
            case 'Custom': {
                const expr = organicKey.CustomNormalizationExpression;
                if (!expr) {
                    // Fall back to exact match if no custom expression defined
                    return `${fieldExpression} = '${escapedValue}'`;
                }
                // Replacement functions: `escapedValue` is a data value, so `$&`/`` $` ``/
                // `$'`/`$$` in it would otherwise splice the custom expression's own text
                // into the SQL literal. See issue #3171.
                const normalizedField = expr.replace(/\{\{FieldName\}\}/g, () => fieldExpression);
                const normalizedValue = expr.replace(/\{\{FieldName\}\}/g, () => `'${escapedValue}'`);
                return `${normalizedField} = ${normalizedValue}`;
            }
            default:
                return `${fieldExpression} = '${escapedValue}'`;
        }
    }

    /**
     * Like WrapWithNormalization but takes a separate organic key for each side — so the
     * spoke field uses the spoke entity's own expression while the literal value (sourced
     * from the hub record) uses the hub's expression. Same canonical form on both sides
     * when the expressions agree; different transforms applied independently when they
     * don't (the per-column normalization case).
     */
    private static wrapBothSidesWithNormalization(
        fieldExpression: string,
        fieldOrganicKey: EntityOrganicKeyInfo,
        escapedValue: string,
        valueOrganicKey: EntityOrganicKeyInfo
    ): string {
        const leftSide = EntityInfo.normalizeFieldExpression(fieldExpression, fieldOrganicKey);
        const rightSide = EntityInfo.normalizeLiteralExpression(escapedValue, valueOrganicKey);
        return `${leftSide} = ${rightSide}`;
    }

    /** Apply an organic key's normalization to a SQL field expression (left side of compare). */
    private static normalizeFieldExpression(
        fieldExpression: string,
        organicKey: EntityOrganicKeyInfo
    ): string {
        switch (organicKey.NormalizationStrategy) {
            case 'LowerCaseTrim': return `LOWER(LTRIM(RTRIM(${fieldExpression})))`;
            case 'Trim':          return `LTRIM(RTRIM(${fieldExpression}))`;
            case 'ExactMatch':    return fieldExpression;
            case 'Custom': {
                const expr = organicKey.CustomNormalizationExpression;
                if (!expr) return fieldExpression;
                // Replacement function — see WrapWithNormalization (#3171).
                return expr.replace(/\{\{FieldName\}\}/g, () => fieldExpression);
            }
            default: return fieldExpression;
        }
    }

    /** Apply an organic key's normalization to a quoted literal value (right side of compare). */
    private static normalizeLiteralExpression(
        escapedValue: string,
        organicKey: EntityOrganicKeyInfo
    ): string {
        switch (organicKey.NormalizationStrategy) {
            case 'LowerCaseTrim': return `LOWER(LTRIM(RTRIM('${escapedValue}')))`;
            case 'Trim':          return `LTRIM(RTRIM('${escapedValue}'))`;
            case 'ExactMatch':    return `'${escapedValue}'`;
            case 'Custom': {
                const expr = organicKey.CustomNormalizationExpression;
                if (!expr) return `'${escapedValue}'`;
                // Replacement function — see WrapWithNormalization (#3171).
                return expr.replace(/\{\{FieldName\}\}/g, () => `'${escapedValue}'`);
            }
            default: return `'${escapedValue}'`;
        }
    }


    private static readonly CHILD_INIT_KEYS: ReadonlySet<string> = new Set([
        'EntityFields', '_Fields', 'Fields',
        'EntityPermissions', '_Permissions', 'Permissions',
        'EntitySettings', '_Settings', 'Settings',
        'EntityRelationships', '_RelatedEntities', 'RelatedEntities',
        'EntityOrganicKeys', '_OrganicKeys', 'OrganicKeys',
        'EntityUniqueKeys', '_UniqueKeySets', 'UniqueKeySets',
        'EntityIndexes', '_Indexes', 'Indexes',
        'EntityAlternateBaseViews', '_AlternateBaseViews', 'AlternateBaseViews',
    ]);

    /**
     * @param initData - the raw entity row (or another EntityInfo being re-instantiated)
     * @param md - the provider that owns this metadata. Sibling lookups ({@link ParentEntityInfo},
     *   {@link ChildEntities}, RLS filters) resolve through it rather than the global provider, so
     *   they stay correct in a multi-provider process. Optional for backward compatibility.
     */
    constructor(initData: any = null, md?: IMetadataProvider) {
        super();
        // A new entity can replace one that memoized field-security answers point at (a metadata
        // refresh, an IS-A ancestor rebuilt), so building one moves the generation.
        advanceFieldSecurityGeneration();
        this.SetOwningProvider(md);
        if (initData) {
            this.copyInitData(initData, EntityInfo.CHILD_INIT_KEYS);

            // do some special handling to create class instances instead of just data objects
            // copy the Entity Fields (accept EntityFields, _Fields, or Fields as input names)
            this._fields = [];
            this._fieldsLoaded = false;

            // Reset every lazy field-derived memo cache whenever _Fields is (re)assigned.
            // `entityInfo.cacheReset.test.ts` mirrors this list in `runProductionCacheReset`;
            // a cache added here needs adding there too, or its reset goes unexercised.
            // These caches (FieldByName map, PrimaryKeys, UniqueKeys, ForeignKeys, EncryptedFields,
            // DatetimeFields, NameField, FirstPrimaryKey) are populated lazily off this.Fields and
            // were previously relying on an implicit "_Fields is write-once after construction"
            // invariant. Today copyInitData/_Fields assignment only happens here in the constructor,
            // so the caches are already null/undefined at this point — but resetting them explicitly
            // is behavior-preserving (they simply rebuild lazily on next access) and removes the
            // load-bearing write-once assumption, so any future re-init path can never serve a stale
            // cache derived from the old field set.
            this._fieldByNameMap = null;
            this._firstPrimaryKeyCache = undefined;
            this._primaryKeysCache = null;
            this._uniqueKeysCache = null;
            this._foreignKeysCache = null;
            this._encryptedFieldsCache = null;
            this._datetimeFieldsCache = null;
            this._binaryFieldsCache = null;
            this._nameFieldCache = undefined;
            this._hasSearchFields = undefined;
            // Added late: HasInactiveFields (Jun 18) post-dates this block (Jun 15) and was never
            // listed here, so it carried exactly the staleness the block exists to prevent.
            this._hasInactiveFields = undefined;
            this._lazyHasIdField = undefined;
            this._lazyVirtualCount = undefined;
            this._lazyFloatCount = undefined;

            const ef = initData.EntityFields || initData._Fields || initData.Fields;
            if (ef && ef.length > 0) {
                // Rebuilding another provider's EntityInfo must never reparent its
                // typed fields. This is a live copy, so retain full value IDs and order.
                this._rawFields = initData instanceof EntityInfo
                    ? initData.Fields.map(field => ({
                        ...field.toJSON(),
                        EntityFieldValues: field.EntityFieldValues.map(value => ({ ...value })),
                        FieldPermissions: field.FieldPermissions.map(rule => rule.toJSON()),
                    }))
                    : ef;
            } else {
                this._rawFields = null;
                this._fieldsLoaded = true;
            }

            // copy the Entity Permissions
            this._permissions = [];
            const ep = initData.EntityPermissions || initData._Permissions || initData.Permissions;
            if (ep) {
                for (let j = 0; j < ep.length; j++) {
                    this._permissions.push(new EntityPermissionInfo(ep[j], md));
                }
            }

            // copy the Entity settings
            this._settings = [];
            const es = initData.EntitySettings || initData._Settings || initData.Settings;
            if (es) {
                es.map((s) => this._settings.push(new EntitySettingInfo(s)));
            }

            // auto-populate FieldCategories from the FieldCategoryInfo setting
            this._fieldCategories = this.parseFieldCategoriesFromSettings();

            // copy the Related Entities (accept EntityRelationships, _RelatedEntities, or RelatedEntities as input names)
            this._relatedEntities = [];
            const er = initData.EntityRelationships || initData._RelatedEntities || initData.RelatedEntities;
            if (er) {
                // check to see if ANY of the records in the er array have a non-null or non-zero sequence value. The reason is 
                // if we have any sequence values populated we want to sort by that sequence, and we want to consider null to be a high number
                // so that it sorts to the end of the list
                let bHasSequence: boolean = false;
                for (const j of er) {
                    if (j.Sequence !== null && j.Sequence !== undefined && j.Sequence !== 0) {
                        bHasSequence = true;
                        break;
                    }
                }
                if (bHasSequence) {
                    // sort by sequence if we have any populated sequence values
                    er.sort((a, b) => {
                        const aSeq = a.Sequence !== null && a.Sequence !== undefined ? a.Sequence : 999999;
                        const bSeq = b.Sequence !== null && b.Sequence !== undefined ? b.Sequence : 999999;
                        return (aSeq - bSeq) || ordinalCompare(a.RelatedEntity, b.RelatedEntity) || ordinalCompare(a.ID, b.ID);
                    }); 
                }

                // now that we have prepared the er array by sorting it, if needed, let's load up the related entities
                for (let j = 0; j < er.length; j++) {
                    this._relatedEntities.push(new EntityRelationshipInfo(er[j]));
                }
            }

            // copy the Organic Keys (sorted by sequence inside EntityOrganicKeyInfo constructor)
            this._organicKeys = [];
            const ok = initData.EntityOrganicKeys || initData._OrganicKeys || initData.OrganicKeys;
            if (ok && Array.isArray(ok)) {
                for (const item of ok) {
                    this._organicKeys.push(new EntityOrganicKeyInfo(item));
                }
            }

            // copy the Unique Key Sets, sorted by name so consumers see a stable order
            this._uniqueKeySets = [];
            const uk = initData.EntityUniqueKeys || initData._UniqueKeySets || initData.UniqueKeySets;
            if (uk && Array.isArray(uk)) {
                for (const item of uk) {
                    this._uniqueKeySets.push(new EntityUniqueKeyInfo(item as Record<string, unknown>));
                }
                this._uniqueKeySets.sort((a, b) => ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));
            }

            // copy the Entity Indexes, sorted by name so consumers see a stable order
            this._loadedIndexes = [];
            this._activeIndexFieldLookup = null;
            const idx = initData.EntityIndexes || initData._Indexes || initData.Indexes;
            if (idx && Array.isArray(idx)) {
                for (const item of idx) {
                    this._loadedIndexes.push(item instanceof EntityIndexInfo
                        ? item
                        : new EntityIndexInfo(item as Record<string, unknown>));
                }
                this._loadedIndexes.sort((a, b) => ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));
            }

            // copy the Alternate Base Views (sorted by Sequence, Name, ID, then linked via ParentID)
            this._alternateBaseViews = [];
            const abv = initData.EntityAlternateBaseViews || initData._AlternateBaseViews || initData.AlternateBaseViews;
            if (abv && Array.isArray(abv)) {
                for (const item of abv) {
                    const viewInfo = new EntityAlternateBaseViewInfo(item as Record<string, unknown>, this.SchemaName);
                    viewInfo.SetOwningProvider(md);
                    this._alternateBaseViews.push(viewInfo);
                }
                this._alternateBaseViews.sort((a, b) => {
                    const aSeq = a.Sequence !== null && a.Sequence !== undefined ? a.Sequence : 0;
                    const bSeq = b.Sequence !== null && b.Sequence !== undefined ? b.Sequence : 0;
                    return (aSeq - bSeq) || ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID);
                });
                EntityAlternateBaseViewInfo.LinkHierarchy(this._alternateBaseViews, this.SchemaName);
            }

            this.prepareRelationshipCounts();
        }
    }

    private prepareRelationshipCounts(): void {
        try {
            let manyToManyCount: number = 0;
            let oneToManyCount: number = 0;

            for (let j: number = 0; j < this.RelatedEntities.length; ++j) {
                const r = this.RelatedEntities[j];

                if (r.Type && r.Type.trim().toUpperCase() === 'ONE TO MANY')
                    oneToManyCount++;
                else    
                    manyToManyCount++;
            }

            this.ManyToManyCount = manyToManyCount;
            this.OneToManyCount = oneToManyCount;
        }
        catch (e) {
            LogError(e);
        }
    }

    private prepareSpecialFields(): void {
        this.prepareRelationshipCounts();
        this.EnsureFieldsLoaded();
    }

    /**
     * Parses FieldCategoryInfo from EntitySettings, with legacy FieldCategoryIcons fallback.
     * Called once during construction so the result is cached on _FieldCategories.
     */
    private parseFieldCategoriesFromSettings(): Record<string, FieldCategoryInfo> | null {
        if (!this._settings || this._settings.length === 0) {
            return null;
        }

        // Try new format first
        const infoSetting = this._settings.find(s => s.Name === 'FieldCategoryInfo');
        if (infoSetting?.Value) {
            const parsed = SafeJSONParse<Record<string, FieldCategoryInfo>>(infoSetting.Value, false);
            if (parsed) {
                return parsed;
            }
        }

        // Fallback to legacy FieldCategoryIcons format (icon-only map)
        const iconSetting = this._settings.find(s => s.Name === 'FieldCategoryIcons');
        if (iconSetting?.Value) {
            const icons = SafeJSONParse<Record<string, string>>(iconSetting.Value, false);
            if (icons) {
                const result: Record<string, FieldCategoryInfo> = {};
                for (const [category, icon] of Object.entries(icons)) {
                    result[category] = { icon, description: '' };
                }
                return result;
            }
        }

        return null;
    }

    /**
     * True when this entity declares a non-blank {@link RecordNameTemplate}. Never throws.
     */
    public get HasRecordNameTemplate(): boolean {
        return typeof this.RecordNameTemplate === 'string' && this.RecordNameTemplate.trim().length > 0;
    }

    /**
     * Parsed {@link RecordNameTemplate} for this entity, or `null` when blank or syntactically invalid.
     * Never throws; logs a syntax or resolution failure once per entity per field-security generation.
     */
    public get RecordNameTemplateParsed(): RecordNameTemplate | null {
        return this.getRecordNameTemplateMemo().parsed;
    }

    /**
     * Parse or validation error for this entity's {@link RecordNameTemplate}, or `null` when blank
     * or valid. Never throws; logs once per entity per field-security generation.
     */
    public get RecordNameTemplateError(): RecordNameTemplateErrorType | null {
        return this.getRecordNameTemplateMemo().error;
    }

    /**
     * Name of the CodeGen-emitted virtual column for this entity's template (`'RecordName'` or
     * `'RecordName_Virtual'`), or `null` when the entity has no template or its view is not
     * generated by CodeGen (`VirtualEntity` or `BaseViewGenerated === false`). Never throws.
     */
    public get RecordNameTemplateColumnName(): 'RecordName' | 'RecordName_Virtual' | null {
        if (!this.HasRecordNameTemplate || this.VirtualEntity === true || this.BaseViewGenerated === false) {
            return null;
        }
        return RecordNameTemplate.ColumnNameFor(this);
    }

    /**
     * Transitive entities referenced by this entity's {@link RecordNameTemplate} (including
     * virtual-column provenance edges via `RelatedEntityNameFieldMap`). Empty when blank or
     * invalid. Never throws.
     */
    public get RecordNameTemplateSourceEntities(): EntityInfo[] {
        return this.getRecordNameTemplateMemo().sourceEntities;
    }

    /**
     * Transitive entities whose {@link RecordNameTemplate} depends on this entity. Empty when no
     * owning provider is attached or no templates depend on this entity. Never throws.
     */
    public get RecordNameTemplateDependents(): EntityInfo[] {
        const provider = MetadataProviderFor(this);
        const entities = provider?.Entities;
        const entitiesLen = entities?.length ?? 0;
        const cached = _entityRecordNameDependentsCache.get(this);
        if (
            cached &&
            cached.generation === _fieldSecurityGeneration &&
            cached.provider === provider &&
            cached.entitiesRef === entities &&
            cached.entitiesLen === entitiesLen
        ) {
            return cached.dependents;
        }

        const dependents: EntityInfo[] = [];
        if (entities && entities.length > 0) {
            const targetIDSet = new UUIDSet([this.ID]);
            for (const candidate of entities) {
                if (targetIDSet.Has(candidate.ID) || !candidate.HasRecordNameTemplate) {
                    continue;
                }
                if (candidate.RecordNameTemplateSourceEntities.some(src => targetIDSet.Has(src.ID))) {
                    dependents.push(candidate);
                }
            }
        }

        _entityRecordNameDependentsCache.set(this, {
            generation: _fieldSecurityGeneration,
            provider,
            entitiesRef: entities,
            entitiesLen,
            dependents,
        });
        return dependents;
    }

    /**
     * First foreign-key field referenced in this entity's {@link RecordNameTemplate} (drawer subject
     * per D-20), or `null` when blank, invalid, or the template has no FK part. Never throws.
     */
    public get RecordNameTemplateSubjectField(): EntityFieldInfo | null {
        return this.getRecordNameTemplateMemo().subjectField;
    }

    /**
     * True when any template-derived column on this entity can be withheld from a user (either
     * its own generated template column or an FK name column targeting a template entity). Never throws.
     */
    public get HasRecordNameWithheldFieldsSurface(): boolean {
        const provider = MetadataProviderFor(this);
        const entities = provider?.Entities;
        const entitiesLen = entities?.length ?? 0;
        const fields = this.Fields;
        const templateText = this.RecordNameTemplate;
        const viewSources = RecordNameViewSources.ValueFor(this);
        const cached = _entityRecordNameWithheldSurfaceCache.get(this);
        if (
            cached &&
            cached.generation === _fieldSecurityGeneration &&
            cached.provider === provider &&
            cached.entitiesRef === entities &&
            cached.entitiesLen === entitiesLen &&
            cached.fieldsRef === fields &&
            cached.templateText === templateText &&
            cached.viewSources === viewSources
        ) {
            return cached.hasSurface;
        }

        let hasSurface = this.RecordNameTemplateColumnName !== null || RecordNameViewSources.For(this)?.length !== 0;
        if (!hasSurface) {
            const lookup = this.buildRecordNameLookup(provider);
            for (const fk of this.ForeignKeys) {
                if (!fk.RelatedEntityNameFieldMap || fk.RelatedEntityNameFieldMap.trim().length === 0) {
                    continue;
                }
                const target = this.lookupEntityForRecordName(lookup, fk.RelatedEntityID);
                if (target?.HasRecordNameTemplate) {
                    hasSurface = true;
                    break;
                }
            }
        }

        _entityRecordNameWithheldSurfaceCache.set(this, {
            generation: _fieldSecurityGeneration,
            provider,
            entitiesRef: entities,
            entitiesLen,
            fieldsRef: fields,
            templateText,
            viewSources,
            hasSurface,
        });
        return hasSurface;
    }

    /**
     * The gate every server read-enforcement point checks before it narrows what `user` may see:
     * field-level security applies ({@link FieldLevelSecurityApplies}), or a record-name-template
     * column on this entity can be withheld from some user ({@link HasRecordNameWithheldFieldsSurface}).
     * When false, {@link GetEffectiveDeniedReadFields} is empty for every user. Never throws.
     */
    public get EffectiveReadFieldSecurityApplies(): boolean {
        return this.FieldLevelSecurityApplies || this.HasRecordNameWithheldFieldsSurface;
    }

    /**
     * Every field `user` may not read on this entity: {@link GetDeniedReadFields} together with
     * {@link GetRecordNameWithheldFields}. Lowercased (Name and CodeName), as both sets are.
     *
     * Enforcement points read this set, never one half alone, so a record-name template column
     * is left out of SELECT lists, refused in filters, sorts and searches, and kept out of
     * hydrated objects exactly as a field-security denial is. Returns one of the two underlying
     * sets by reference when the other is empty, and otherwise a union memoized per user while
     * both underlying sets are unchanged. Never throws.
     */
    public GetEffectiveDeniedReadFields(user: UserInfo): Set<string> {
        const denied = this.FieldLevelSecurityApplies ? this.GetDeniedReadFields(user) : new Set<string>();
        if (!this.HasRecordNameWithheldFieldsSurface) {
            return denied;
        }
        const withheld = this.GetRecordNameWithheldFields(user);
        if (withheld.size === 0) {
            return denied;
        }
        if (denied.size === 0) {
            return withheld;
        }
        return this.unionDeniedAndWithheld(user, denied, withheld);
    }

    /** The memoized union behind {@link GetEffectiveDeniedReadFields}. */
    private unionDeniedAndWithheld(user: UserInfo, denied: Set<string>, withheld: Set<string>): Set<string> {
        let byUser = _entityEffectiveDeniedReadCache.get(this);
        if (!byUser) {
            byUser = new WeakMap();
            _entityEffectiveDeniedReadCache.set(this, byUser);
        }
        const cached = byUser.get(user);
        if (cached && cached.denied === denied && cached.withheld === withheld) {
            return cached.union;
        }
        const union = new Set<string>([...denied, ...withheld]);
        byUser.set(user, { denied, withheld, union });
        return union;
    }

    /**
     * Lowercased field names (including `CodeName` when it differs) of template-derived columns
     * on this entity that must be withheld from `user`:
     * (a) own template column when {@link RecordNameTemplate.IsWithheldFor} is true;
     * (b) every FK name field whose target has a template and is withheld or unreadable to `user`.
     * Memoized per `(entity, user)` and field-security generation. Never throws.
     */
    public GetRecordNameWithheldFields(user: UserInfo): Set<string> {
        if (!this.HasRecordNameWithheldFieldsSurface) {
            return new Set<string>();
        }
        const provider = MetadataProviderFor(this);
        if (!user || typeof user !== 'object') {
            return this.computeRecordNameWithheldFields(user, provider);
        }

        const entities = provider?.Entities;
        const entitiesLen = entities?.length ?? 0;
        const fields = this.Fields;
        const templateText = this.RecordNameTemplate;
        const viewSources = RecordNameViewSources.ValueFor(this);
        const rolesKey = userRolesKey(user);
        const impersonated = ImpersonationEntityPolicy.Instance.IsImpersonated(user);
        let byUser = _entityRecordNameWithheldCache.get(this);
        if (!byUser) {
            byUser = new WeakMap<UserInfo, RecordNameWithheldMemoEntry>();
            _entityRecordNameWithheldCache.set(this, byUser);
        }
        const cached = byUser.get(user);
        if (
            cached &&
            cached.generation === _fieldSecurityGeneration &&
            cached.provider === provider &&
            cached.entitiesRef === entities &&
            cached.entitiesLen === entitiesLen &&
            cached.fieldsRef === fields &&
            cached.templateText === templateText &&
            cached.viewSources === viewSources &&
            cached.apiKeyRowFilters === user.APIKeyRowFilters &&
            cached.impersonated === impersonated &&
            cached.rolesKey === rolesKey
        ) {
            return cached.withheld;
        }

        const withheld = this.computeRecordNameWithheldFields(user, provider);
        byUser.set(user, {
            generation: _fieldSecurityGeneration,
            provider,
            entitiesRef: entities,
            entitiesLen,
            fieldsRef: fields,
            templateText,
            viewSources,
            apiKeyRowFilters: user.APIKeyRowFilters,
            impersonated,
            rolesKey,
            withheld,
        });
        return withheld;
    }

    /**
     * Lowercased names (and `CodeName`s) of every template-derived column on this entity, whoever
     * reads it: the own template column plus each FK name column whose target has a template.
     * The user-independent superset of {@link GetRecordNameWithheldFields}, for artifacts built
     * once and served to many readers (derived indexes). Empty when there is no such column.
     */
    public GetRecordNameDerivedFieldNames(): Set<string> {
        const derived = new Set<string>();
        if (!this.HasRecordNameWithheldFieldsSurface) {
            return derived;
        }
        const recorded = RecordNameViewSources.For(this);
        const names = recorded === null ? RecordNameViewSources.PossibleColumnNames(this) : recorded.map((c) => c.Name);
        if (this.RecordNameTemplateColumnName) {
            names.push(this.RecordNameTemplateColumnName);
        }
        const lookup = this.buildRecordNameLookup(MetadataProviderFor(this));
        names.push(...this.templatedForeignKeyNames(lookup).map((t) => t.Alias));
        names.forEach((n) => this.addFieldNames(derived, n));
        return derived;
    }

    /** The name column of every foreign key whose target has a template, with that target. */
    private templatedForeignKeyNames(lookup: RecordNameEntityLookup): Array<{ Alias: string; Target: EntityInfo }> {
        return this.ForeignKeys.flatMap((fk) => {
            const alias = fk.RelatedEntityNameFieldMap?.trim();
            const target = alias ? this.lookupEntityForRecordName(lookup, fk.RelatedEntityID) : undefined;
            return alias && target?.HasRecordNameTemplate ? [{ Alias: alias, Target: target }] : [];
        });
    }

    /** Adds a field's lowercased `Name`, and its `CodeName` when the field exists. */
    private addFieldNames(names: Set<string>, fieldName: string): void {
        names.add(fieldName.trim().toLowerCase());
        const codeName = this.FieldByName(fieldName)?.CodeName;
        if (codeName) {
            names.add(codeName.trim().toLowerCase());
        }
    }

    private computeRecordNameWithheldFields(
        user: UserInfo | null | undefined,
        provider: IMetadataProvider | undefined
    ): Set<string> {
        const lookup = this.buildRecordNameLookup(provider);
        const recorded = RecordNameViewSources.For(this);
        if (recorded === null) {
            this.logRecordNameTemplateErrorOnce(new Error(`the "${RecordNameViewSources.SettingName}" setting cannot be read; run CodeGen to write it again. Its record-name columns are withheld until then`));
            return this.GetRecordNameDerivedFieldNames();
        }

        const withheld = new Set<string>();
        try {
            const ownCol = this.RecordNameTemplateColumnName;
            if (ownCol && RecordNameTemplate.IsWithheldFor(this, user, lookup)) {
                this.addFieldNames(withheld, ownCol);
            }
            for (const { Alias, Target } of this.templatedForeignKeyNames(lookup)) {
                if (!user || !RecordNameTemplate.UserMayJoinUnfiltered(Target, user) || RecordNameTemplate.IsWithheldFor(Target, user, lookup)) {
                    this.addFieldNames(withheld, Alias);
                }
            }
            for (const column of recorded) {
                if (RecordNameTemplate.IsViewColumnWithheldFor(column, user, lookup)) {
                    this.addFieldNames(withheld, column.Name);
                }
            }
        } catch (err) {
            this.logRecordNameTemplateErrorOnce(err);
            return this.GetRecordNameDerivedFieldNames();
        }
        return withheld;
    }

    private getRecordNameTemplateMemo(): RecordNameTemplateMemoEntry {
        const provider = MetadataProviderFor(this);
        const entities = provider?.Entities;
        const entitiesLen = entities?.length ?? 0;
        const fields = this.Fields;
        const templateText = this.RecordNameTemplate;
        const cached = _entityRecordNameTemplateCache.get(this);
        if (
            cached &&
            cached.generation === _fieldSecurityGeneration &&
            cached.provider === provider &&
            cached.entitiesRef === entities &&
            cached.entitiesLen === entitiesLen &&
            cached.fieldsRef === fields &&
            cached.templateText === templateText
        ) {
            return cached;
        }

        const entry = this.buildRecordNameTemplateMemo(provider, entities, entitiesLen, fields, templateText);
        _entityRecordNameTemplateCache.set(this, entry);
        return entry;
    }

    private buildRecordNameTemplateMemo(
        provider: IMetadataProvider | undefined,
        entities: EntityInfo[] | undefined,
        entitiesLen: number,
        fields: EntityFieldInfo[],
        templateText: string | null
    ): RecordNameTemplateMemoEntry {
        const empty: RecordNameTemplateMemoEntry = {
            generation: _fieldSecurityGeneration,
            provider,
            entitiesRef: entities,
            entitiesLen,
            fieldsRef: fields,
            templateText,
            parsed: null,
            resolved: null,
            error: null,
            sourceEntities: [],
            subjectField: null,
        };
        if (!this.HasRecordNameTemplate || !templateText) {
            return empty;
        }

        let parsed: RecordNameTemplate;
        try {
            parsed = RecordNameTemplate.Parse(templateText);
        } catch (err) {
            this.logRecordNameTemplateErrorOnce(err);
            empty.error = err instanceof RecordNameTemplateParseError
                ? err
                : new RecordNameTemplateParseError(String(err), 0);
            return empty;
        }

        empty.parsed = parsed;
        const lookup = this.buildRecordNameLookup(provider);
        try {
            const resolved = parsed.ResolveTemplate(this, lookup);
            empty.resolved = resolved;
            empty.sourceEntities = RecordNameTemplate.CollectSourceEntities(this, lookup);
            empty.subjectField = RecordNameTemplate.GetSubjectField(this, lookup);
        } catch (err) {
            this.logRecordNameTemplateErrorOnce(err);
            empty.error = err instanceof RecordNameTemplateValidationError || err instanceof RecordNameTemplateParseError
                ? err
                : new RecordNameTemplateValidationError(this.Name, '', 'UnknownField', String(err));
        }
        return empty;
    }

    private buildRecordNameLookup(provider: IMetadataProvider | undefined): RecordNameEntityLookup {
        const entities = provider?.Entities ?? [];
        const hasEntityByID = typeof provider?.EntityByID === 'function';
        const fallbackLookup = hasEntityByID ? undefined : RecordNameTemplate.CreateLookup(entities);
        return {
            Entities: entities,
            EntityByID: (id: string) => (hasEntityByID ? provider.EntityByID(id) : fallbackLookup?.EntityByID(id)),
            EntityByName: (name: string) => provider?.EntityByName?.(name) ?? fallbackLookup?.EntityByName?.(name),
        };
    }

    private lookupEntityForRecordName(lookup: RecordNameEntityLookup, entityID: string): EntityInfo | undefined {
        return lookup.EntityByID(entityID);
    }

    private logRecordNameTemplateErrorOnce(err: unknown): void {
        const prev = _entityRecordNameErrorLogged.get(this);
        if (prev && prev.generation === _fieldSecurityGeneration && prev.templateText === this.RecordNameTemplate) {
            return;
        }
        _entityRecordNameErrorLogged.set(this, {
            generation: _fieldSecurityGeneration,
            templateText: this.RecordNameTemplate,
        });
        const detail = err instanceof Error ? err.message : String(err);
        LogError(`RecordNameTemplate error on entity "${this.Name}": ${detail}`);
    }
}

// Re-export validation types from @memberjunction/global for backward compatibility
export { ValidationErrorType, ValidationErrorInfo, ValidationResult } from '@memberjunction/global';

/**
 * Information about the link between two entities
 */
export class EntityDependency {
    /**
     * The name of the entity that is the "parent" in the relationship
     */
    EntityName: string
    /**
     * The name of the entity that is the "child" in the relationship
     */
    RelatedEntityName: string
    /**
     * The name of the field in the related entity that is the foreign key field back to the primary key of the "parent" entity
     */
    FieldName: string
}

/**
 * Information about the link between two records
 */
export class RecordDependency {
    /**
     * The name of the entity that is the "parent" in the relationship
     */
    EntityName: string
    /**
     * The name of the entity that is the "child" in the relationship
     */
    RelatedEntityName: string
    /**
     * The name of the field in the related entity that is the foreign key field back to the primary key of the "parent" entity
     */
    FieldName: string
    /**
     * The value of the primary key field in the parent record. MemberJunction supports composite(multi-field) primary keys. However, foreign keys only support links to single-valued primary keys in their linked entity.
     */
    PrimaryKey: CompositeKey
    /**
     * True when this dependency is a **polymorphic (soft) link** rather than a hard foreign key -
     * that is, when `FieldName` is the `RecordID`-shaped payload column of an `EntityID`/`RecordID`
     * pair declared via {@link EntityFieldInfo.EntityIDFieldName}.
     *
     * The distinction matters because the two kinds of link store the target differently: a hard
     * foreign key holds the bare primary key value, while a polymorphic link holds the canonical
     * `CompositeKey.ToRecordID()` encoding (`ID|<guid>`). Anything that *rewrites* the link - record
     * merge, most importantly - has to write the right one, so this flag is what tells it which.
     *
     * Optional, and absent/false means "hard foreign key", so callers written before polymorphic
     * links were detected keep their existing behavior.
     */
    IsSoftLink?: boolean
    /**
     * For a soft link ({@link IsSoftLink}), the name of the sibling discriminator column that says
     * which entity `FieldName` points at - the value of `EntityIDFieldName` on the payload field.
     * Undefined for hard foreign keys.
     */
    EntityIDFieldName?: string
    /**
     * Friendly display name of the foreign-key or soft-link field on {@link RelatedEntityName}
     * (populated from `EntityFieldInfo.DisplayNameOrName` when available).
     */
    FieldDisplayName?: string
}

/**
 * Field overrides targeting a specific IS-A subtype entity during a record merge.
 */
export class RecordMergeSubtypeFieldMap {
    /**
     * The name of the IS-A subtype entity whose fields are being overridden
     */
    EntityName: string
    /**
     * Field name/value overrides to apply to the surviving record's row in this subtype
     */
    FieldMap: {FieldName: string, Value: unknown}[]
}

/**
 * Information about a merge request including the entity, the surviving record and the records to merge into the surviving record. Additionally, there is an optional field map that can be used to override field values in the surviving record to values specified.
 */
export class RecordMergeRequest {
    /**
     * The name of the entity to merge records for
     */
    EntityName: string
    /**
     * The composite key for the surviving record
     */
    SurvivingRecordCompositeKey: CompositeKey;
    /**
     * The composite key(s) for the record(s) to merge into the surviving record
     */
    RecordsToMerge: CompositeKey[];
    /**
     * If you want to keep the values in the fields of the surviving record as they are, leave this blank. If you want to override the values in the surviving record with other values, specify the values you would like for each field in this array of objects. Each object has two properties, FieldName and Value. The FieldName is the name of the field to set and the Value is the value to set in it.
     */
    FieldMap?: {FieldName: string, Value: any}[]
    /**
     * Optional per-subtype field overrides for IS-A hierarchies. When merging records that have
     * active IS-A subtype rows (either colliding subtypes or transferred subtypes), overrides here
     * are applied to the surviving record's row in each named subtype entity.
     */
    SubtypeFieldMaps?: RecordMergeSubtypeFieldMap[]
}

/**
 * The result of a merge request for a single record
 */
export class RecordMergeDetailResult {
    /**
     * The primary key value(s) for a record that was merged
     */
    CompositeKey: CompositeKey
    /**
     * True if the merge for this specific record was successful, false if not
     */
    Success: boolean
    /**
     * Deletion Log ID (uniqueidentifier) for the specific record that was merged
     */
    RecordMergeDeletionLogID: string | null
    /**
     * Status message, if any, for the specific record that was merged
     */
    Message?: string
}

/**
 * The result of a merge request
 */
export class RecordMergeResult {
    /**
     * True if the merge was successful, false if not
     */
    Success: boolean
    /**
     * Status message on the overall operation
     */
    OverallStatus: string
    /**
     * The ID of the log record for the merge operation
     */
    RecordMergeLogID: string | null
    /**
     * The details of the merge operation, including the status of each record that was merged
     */
    RecordStatus: RecordMergeDetailResult[]
    /**
     * The original merge request that was passed in
     */
    Request: RecordMergeRequest
}