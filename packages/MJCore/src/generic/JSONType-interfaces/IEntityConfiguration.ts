/**
 * AUTO-COPIED FROM metadata/entities/JSONType-interfaces/IEntityConfiguration.ts
 * DO NOT EDIT DIRECTLY. Run `pnpm run build` in MJCore to refresh.
 */

/**
 * Optional per-entity configuration bag.
 *
 * Stored as JSON in `MJ: Entities.Configuration`. CodeGen emits a typed
 * `ConfigurationObject` accessor on `MJEntityEntity` that returns
 * `IEntityConfiguration | null`.
 *
 * **NULL / `{}` / omitted keys** use the defaults on
 * {@link IEntityFormConfiguration} (`Layout: auto`, `RelatedRolePolicy: smart`).
 * Membership itself is L1 inclusion + L2 ranker + L3 `MJ: Form Chrome Rules`
 * + L4 user order. `BaseFormPolicy.DecorateChrome` is cosmetics only.
 *
 * Expand by adding a property here — no schema migration. A *setting* the engine
 * filters, sorts, or joins on stays a **column** on `Entity`. Anything the UI
 * consumes at render time belongs in this bag, as do the declarations CodeGen
 * reads to shape the database: a column declared under
 * {@link IEntityAdditionalSchemaInfo.NewColumns} sits in this JSON, but the
 * column it produces is a real view (or table) column.
 *
 * @see guides/FORMS_ARCHITECTURE_GUIDE.md §7d
 */
/**
 * Controls which columns a save operation (`spCreate` / `spUpdate` and provider save wrappers)
 * returns from the database:
 * - `'full'` (default): Re-queries `SELECT * FROM <BaseView>` after `INSERT`/`UPDATE` so all
 *   columns (including virtual/joined columns) are returned from the database.
 * - `'datestamps_only'`: Returns only the primary key column(s) plus `__mj_CreatedAt` and
 *   `__mj_UpdatedAt` (when present on the entity) directly from `<BaseTable>`, avoiding the
 *   expensive `BaseView` JOINs and large column reads while still returning exact DB-generated
 *   keys and timestamps for optimistic concurrency / inconsistency checks.
 * - `'datestamps_only_on_update'`: Returns the full `<BaseView>` row on `Create` (so virtual
 *   joined display fields and computed columns hydrate cleanly on initial insert), while returning
 *   only the primary key(s) plus `__mj_CreatedAt` / `__mj_UpdatedAt` from `<BaseTable>` on
 *   `Update` (skipping expensive multi-JOIN / recursive-CTE view re-reads on updates).
 */
export type EntitySaveReturnMode = 'full' | 'datestamps_only' | 'datestamps_only_on_update';

export interface IEntityConfiguration {
    /**
     * Presentation / chrome. Null = host defaults (`Layout: auto`,
     * `RelatedRolePolicy: smart`).
     */
    UI?: IEntityUIConfiguration;

    /**
     * Optional file attachment configuration for this entity.
     * Controls whether attachments are permitted and sets entity-level upload policies.
     */
    Attachments?: IEntityAttachmentsConfiguration;

    /**
     * Record cloning configuration.
     * Omitted or Enabled=false means the entity cannot be a clone ROOT.
     * It may still be cloned as a child of another root when that root's relationship
     * policy says Deep, unless NotCloneable is true.
     */
    Clone?: IEntityCloneConfiguration;

    /**
     * Optional anchored record commenting configuration for this entity.
     * Controls whether anchored conversations (`MJ: Conversations` with `AnchorType` set)
     * are permitted on records of this entity and which permissions/roles may post or resolve comments.
     */
    Comments?: IEntityCommentsConfiguration;

    /**
     * Controls which columns a save operation (`spCreate` / `spUpdate`) returns from the database.
     * - `'full'` (default when omitted): Re-queries `SELECT * FROM <BaseView>` after `INSERT`/`UPDATE`.
     * - `'datestamps_only'`: Selects only the primary key(s) and `__mj_CreatedAt`/`__mj_UpdatedAt`
     *   directly from `<BaseTable>`, preserving in-memory field values on the saved entity.
     * - `'datestamps_only_on_update'`: Returns full `<BaseView>` on `Create` and datestamps-only
     *   from `<BaseTable>` on `Update`, preserving hydrated virtual fields in memory across updates.
     */
    SaveReturnMode?: EntitySaveReturnMode;

    /**
     * Optional declarative lifecycle configuration (state machine transitions, field-freeze rules,
     * post-create immutability, and `WriteAuthority`: `'Standard' | 'AppendOnly' | 'ServerOperationOnly'`).
     */
    Lifecycle?: IEntityLifecycleConfiguration;

    /**
     * Optional declarative document auto-numbering policy (or array of policies for multi-sequence entities).
     */
    AutoNumber?: IDocumentNumberPolicyConfiguration | IDocumentNumberPolicyConfiguration[];

    /**
     * Optional declarative cross-entity parent-state lock policies evaluated with transaction/batch memoization.
     */
    CrossEntityPolicies?: IDeclarativeParentStateLockConfiguration[];

    /**
     * Optional per-entity override controlling CodeGen-managed system user-audit columns
     * (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`):
     * - `true`: opts this entity IN even when global `trackUserAuditColumns` is `false`.
     * - `false`: opts this entity OUT even when global `trackUserAuditColumns` is `true`.
     * - omitted / `null`: inherits global `trackUserAuditColumns` (`false` by default).
     *
     * **Opt-out behavior (`true` -> `false`):** CodeGen stops generating SP/trigger session-user
     * assignments, drops the session-user `DEFAULT` constraint, relaxes `NOT NULL` columns back
     * to `NULL`, and disables runtime session stamping for this entity (`HasUserAuditFields`
     * returns `false`), while preserving the existing columns and historical values intact.
     * Note: turning off only the global `trackUserAuditColumns` flag (leaving per-entity
     * `TrackUserAuditColumns` unset) drops the `DEFAULT` and relaxes `NOT NULL` at CodeGen time,
     * while runtime `HasUserAuditFields` remains `true` for remaining physical columns unless
     * `Entity.Configuration.TrackUserAuditColumns: false` is set explicitly.
     *
     * **Schema/runtime notes:** Opting in adds two `LEFT JOIN`s to `User` in the base view
     * (`__mj_CreatedByUser` / `__mj_UpdatedByUser`) and two `ON DELETE NO ACTION` foreign keys
     * (deleting a `User` referenced by audited rows is blocked by the DB and never cascades).
     * Automatic FK indexes and reverse `MJ: Users` `EntityRelationship` rows are skipped for
     * user-audit columns to avoid per-update index overhead and User form/resolver bloat.
     * Both ID and joined name columns remain restrictable via field-level security.
     */
    TrackUserAuditColumns?: boolean;

    /**
     * Optional per-entity nullability override for CodeGen-managed user-audit columns
     * (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`):
     * - `true` (default): columns are nullable (`NULL`); writes without a stamped `mj.user_id`
     *   session context safely record `NULL`.
     * - `false`: columns are `NOT NULL`; writes without a stamped `mj.user_id` session context
     *   are hard-rejected by the database `NOT NULL` constraint. On tables that already contain
     *   rows, adopt `NOT NULL` in two steps: (1) enable tracking with `UserAuditColumnsNullable: true`
     *   and run CodeGen, (2) backfill all `NULL` rows with a valid `User.ID`, then (3) set
     *   `UserAuditColumnsNullable: false` and re-run CodeGen.
     * - omitted / `null`: inherits global `userAuditColumnsNullable` (`true` by default; note
     *   that global `userAuditColumnsNullable: false` is ignored for the core `__mj` schema —
     *   core entities must opt in per-entity via `UserAuditColumnsNullable: false` if desired).
     */
    UserAuditColumnsNullable?: boolean;

    /**
     * Schema declarations CodeGen applies to this entity: extra view columns, field
     * settings, and the sections of `additionalSchemaInfo.json`. Written only by a
     * metadata push.
     */
    AdditionalSchemaInfo?: IEntityAdditionalSchemaInfo;
}

/**
 * Schema declarations for one entity. CodeGen merges them, entry by entry, with what
 * the external `additionalSchemaInfo.json` file declares for the same table; for the
 * same entry, this wins.
 */
export interface IEntityAdditionalSchemaInfo {
    /** Columns CodeGen adds to the base view (or, with `Computed`, to the table). */
    NewColumns?: IDeclaredColumn[];
    /** Properties to set on fields the entity already has. */
    Fields?: IFieldSettings[];
    /** Soft primary key. A single entry: it replaces the file's. */
    PrimaryKey?: ISoftPrimaryKeyDeclaration[];
    /** Soft foreign keys, one per field. */
    ForeignKeys?: ISoftForeignKeyDeclaration[];
    /** Organic keys, one per name. */
    OrganicKeys?: IOrganicKeyDeclaration[];
    /** Soft value lists, one per field. */
    ValueLists?: ISoftValueListDeclaration[];
    /** Proposed indexes, one per name. */
    ProposedIndexes?: IProposedIndexDeclaration[];
    /** Name of the IS-A parent entity. Replaces an `ISARelationships` entry. */
    ParentEntity?: string;
    /** Materialize this entity's base view. Replaces a `MaterializedBaseViews` entry. */
    MaterializedBaseView?: IMaterializedBaseViewDeclaration;
}

/** A column declared on an entity and defined by an SQL expression. */
export interface IDeclaredColumn {
    Name: string;
    /**
     * The expression, with the SQL language it is written in. The first entry is the
     * main one; the rest are alternatives for other databases.
     */
    Expressions: IColumnExpression[];
    /** Make it a real computed column on the table instead of calculating it in the view. */
    Computed?: boolean;
    /** What the expression reads. Needed only when CodeGen cannot work it out. */
    Sources?: IColumnSource[];
    /** Any `EntityField` property. */
    Field?: IDeclaredColumnField;
}

export interface IColumnExpression {
    /** The keys of MJ's `DatabasePlatform`. */
    Platform: 'sqlserver' | 'postgresql';
    SQL: string;
}

/** One field an expression reads. */
export interface IColumnSource {
    Entity: string;
    Field: string;
}

/** Properties to set on a field the entity already has. */
export interface IFieldSettings {
    Name: string;
    /** Any `EntityField` property, as for a new column. */
    Field: IDeclaredColumnField;
}

/**
 * `EntityField` properties a declaration can set. `EntityID` and `Name` come from the
 * entry itself. A test compares this list with the generated `MJEntityFieldEntity`.
 *
 * `Type`, `Length`, `Precision`, `Scale`, `AllowsNull`, `Sequence`, `IsVirtual`,
 * `IsComputed` and `AllowUpdateAPI` describe the column the view really has: CodeGen
 * fills them in, and fails the run when a declared value disagrees. To change a type,
 * use `CAST` in the expression.
 */
export interface IDeclaredColumnField {
    ID?: string;
    Sequence?: number;
    DisplayName?: string | null;
    Description?: string | null;
    AutoUpdateDescription?: boolean;
    IsPrimaryKey?: boolean;
    IsUnique?: boolean;
    Category?: string | null;
    Type?: string;
    Length?: number | null;
    Precision?: number | null;
    Scale?: number | null;
    AllowsNull?: boolean;
    DefaultValue?: string | null;
    AutoIncrement?: boolean;
    ValueListType?: 'List' | 'ListOrUserEntry' | 'None';
    ExtendedType?: 'Code' | 'Color' | 'Email' | 'FaceTime' | 'Geo' | 'GeoAddress' | 'GeoCity' | 'GeoCountry' | 'GeoLatitude' | 'GeoLongitude' | 'GeoPostalCode' | 'GeoStateProvince' | 'HTML' | 'Icon' | 'Image' | 'JSON' | 'MSTeams' | 'Markdown' | 'Other' | 'SIP' | 'SMS' | 'Skype' | 'Tel' | 'URL' | 'WhatsApp' | 'ZoomMtg' | null;
    CodeType?: 'CSS' | 'HTML' | 'JavaScript' | 'Other' | 'SQL' | 'TypeScript' | null;
    DefaultInView?: boolean;
    ViewCellTemplate?: string | null;
    DefaultColumnWidth?: number | null;
    AllowUpdateAPI?: boolean;
    AllowUpdateInView?: boolean;
    IncludeInUserSearchAPI?: boolean;
    FullTextSearchEnabled?: boolean;
    UserSearchParamFormatAPI?: string | null;
    IncludeInGeneratedForm?: boolean;
    GeneratedFormSection?: 'Category' | 'Details' | 'Top';
    IsVirtual?: boolean;
    IsNameField?: boolean;
    RelatedEntityID?: string | null;
    RelatedEntityFieldName?: string | null;
    IncludeRelatedEntityNameFieldInBaseView?: boolean;
    RelatedEntityNameFieldMap?: string | null;
    RelatedEntityDisplayType?: string;
    EntityIDFieldName?: string | null;
    ScopeDefault?: string | null;
    AutoUpdateRelatedEntityInfo?: boolean;
    ValuesToPackWithSchema?: 'All' | 'Auto' | 'None';
    Status?: 'Active' | 'Deprecated' | 'Disabled';
    AutoUpdateIsNameField?: boolean;
    AutoUpdateDefaultInView?: boolean;
    AutoUpdateCategory?: boolean;
    AutoUpdateDisplayName?: boolean;
    AutoUpdateIncludeInUserSearchAPI?: boolean;
    Encrypt?: boolean;
    EncryptionKeyID?: string | null;
    AllowDecryptInAPI?: boolean;
    SendEncryptedValue?: boolean;
    IsSoftPrimaryKey?: boolean;
    IsSoftForeignKey?: boolean;
    /** Written to the column as JSON text. */
    RelatedEntityJoinFields?: IDeclaredRelatedJoinFields | null;
    JSONType?: string | null;
    JSONTypeIsArray?: boolean;
    JSONTypeDefinition?: string | null;
    UserSearchPredicateAPI?: 'BeginsWith' | 'Contains' | 'EndsWith' | 'Exact';
    AutoUpdateUserSearchPredicate?: boolean;
    AutoUpdateFullTextSearch?: boolean;
    AutoUpdateExtendedType?: boolean;
    IsComputed?: boolean;
    /** Written to the column as JSON text. */
    EmbeddedRecord?: Record<string, unknown> | null;
    /** Keys of `EntityField.Configuration` other than `DeclaredColumn`, merged into the stored value. */
    Configuration?: Record<string, unknown> | null;
    RelatedEntityFilter?: string | null;
    RelatedEntityOrderBy?: string | null;
}

/** The value of `EntityField.RelatedEntityJoinFields`. */
export interface IDeclaredRelatedJoinFields {
    mode?: 'extend' | 'override' | 'disable';
    fields?: Array<{ field: string; alias?: string }>;
}

export interface ISoftPrimaryKeyDeclaration {
    FieldName: string;
    Description?: string;
}

export interface ISoftForeignKeyDeclaration {
    FieldName: string;
    SchemaName?: string;
    RelatedTable: string;
    RelatedField: string;
    Description?: string;
}

export interface ISoftValueListDeclaration {
    FieldName: string;
    ValueListType: 'List' | 'ListOrUserEntry';
    PossibleValues: string[];
    Description?: string;
    Confidence?: number;
}

export interface IProposedIndexDeclaration {
    Name: string;
    Columns: string[];
    IncludeColumns?: string[];
    IsUnique?: boolean;
    Description?: string;
    Reason?: string;
}

export interface IMaterializedBaseViewDeclaration {
    /** Optional cron expression for scheduled refresh; omit for manual-only. */
    RefreshSchedule?: string;
    /** What this snapshot is good for. */
    IntendedWorkload?: string;
}

export interface IOrganicKeyTransitiveViewDeclaration {
    /** The name for the view (e.g. "vwSubscriberCampaignSendBridge"). */
    Name: string;
    /** Defaults to the related entity's schema. */
    SchemaName?: string;
    /** The SELECT of the view body, in the target platform's dialect. */
    SQL: string;
}

export interface IOrganicKeyRelatedEntityDeclaration {
    SchemaName: string;
    TableName: string;
    /** Direct match: field names in the related entity, aligned with `MatchFieldNames`. */
    RelatedFieldNames?: string[];
    /** Transitive match: schema-qualified name of a bridge view or table. */
    TransitiveObject?: string;
    TransitiveMatchFieldNames?: string[];
    TransitiveOutputFieldName?: string;
    RelatedEntityJoinFieldName?: string;
    /** CodeGen creates the view and sets `TransitiveObject`. */
    TransitiveView?: IOrganicKeyTransitiveViewDeclaration;
    DisplayName?: string;
    DisplayLocation?: 'After Field Tabs' | 'Before Field Tabs';
    Sequence?: number;
}

export interface IOrganicKeyDeclaration {
    Name: string;
    Description?: string;
    MatchFieldNames: string[];
    /** Default: 'LowerCaseTrim'. */
    NormalizationStrategy?: 'LowerCaseTrim' | 'Trim' | 'ExactMatch' | 'Custom';
    /** SQL expression when `NormalizationStrategy` is 'Custom'. Uses `{{FieldName}}`. */
    CustomNormalizationExpression?: string;
    Sequence?: number;
    RelatedEntities: IOrganicKeyRelatedEntityDeclaration[];
}

/**
 * Configuration for entity-level anchored record comments (`MJ: Conversations`).
 */
export interface IEntityCommentsConfiguration {
    /**
     * Master switch for anchored record commenting on this entity.
     * Defaults to `true` when omitted. Set to `false` to disable record, field, and section
     * commenting on this entity in both the form UI and server-side validation.
     */
    Enabled?: boolean;

    /**
     * Minimum entity permission required on this entity to create, reply to, or resolve
     * anchored comments on its records:
     * - `'Read'` (default): Any user who can read the record (including RLS) can participate
     *   in anchored discussions on it without needing column-level `Update` rights.
     * - `'Update'`: Only users with `Update` permission on the entity can post or resolve
     *   comments; users with `Read`-only permission can still view existing comments.
     */
    RequiredPermission?: 'Read' | 'Update';

    /**
     * Optional list of role names (`MJ: Roles.Name`, case-insensitive) allowed to post or
     * resolve comments on this entity. When omitted or empty, any user meeting
     * {@link RequiredPermission} may comment.
     */
    AllowedRoles?: string[];

    /**
     * Optional list of comment type codes or names (`MJ: Comment Types.Code` or `Name`,
     * case-insensitive, or `'*'` for all registered comment types) allowed on this entity.
     *
     * When omitted, plain discussion comments (`'COMMENT'`) are allowed and specialized
     * comment types (such as `'FIELD_SUGGESTION'`) require explicit opt-in.
     */
    AllowedCommentTypes?: string[];
}

/**
 * Configuration for entity-level file attachments.
 */
export interface IEntityAttachmentsConfiguration {
    /**
     * Whether file attachments/linking are enabled for this entity.
     * Default: true when storage providers are active. Set to false to explicitly disallow attachments.
     */
    Enabled?: boolean;

    /**
     * Maximum allowed size per attachment in bytes (e.g. 52428800 for 50MB).
     * When omitted, uses global storage provider default.
     */
    MaxFileSizeBytes?: number;

    /**
     * Allowed MIME types or file extensions (e.g. ['image/*', 'application/pdf', '.docx']).
     * When omitted, all file types supported by the storage provider are allowed.
     */
    AllowedContentTypes?: string[];

    /**
     * Optional default Storage Account ID to route uploads for this entity.
     */
    DefaultStorageAccountID?: string;

    /**
     * Optional default File Category ID for attachments on this entity.
     */
    DefaultCategoryID?: string;
}

/**
 * Entity-level presentation configuration.
 *
 * Nested under {@link IEntityConfiguration.UI} so later UI concerns (list
 * cards, search chrome, map defaults) can sit beside `Form` without a
 * migration.
 */
export interface IEntityUIConfiguration {
    /**
     * How the generated record form arranges its sections.
     * Null = inherit {@link IEntityFormConfiguration} defaults.
     */
    Form?: IEntityFormConfiguration;
}

/**
 * Generated-form chrome for this entity (L2 defaults).
 *
 * Consumed by `<mj-record-form-container>`. L1 `inclusion` and L3
 * `MJ: Form Chrome Rules` decide membership; this bag only ranks Auto
 * leftovers and chooses accordion vs left-nav.
 */
export interface IEntityFormConfiguration {
    /**
     * Layout chrome for the generated form.
     *
     * - `'accordion'` — every first-class section is a collapsible panel.
     * - `'left-nav'` — a left rail of section groups; the body shows one group.
     * - `'auto'` — accordion until the first-class section count reaches
     *   {@link AutoLeftNavAt}, then left-nav.
     *
     * Omit to treat as `'auto'`.
     */
    Layout?: 'accordion' | 'left-nav' | 'auto';

    /**
     * Section-count threshold used when {@link Layout} is `'auto'` (or omitted).
     * Defaults to 2. Ignored for an explicit `'accordion'` or `'left-nav'`.
     */
    AutoLeftNavAt?: number;

    /**
     * Default content width mode for the generated form when the user has not
     * persisted an explicit width preference via `UserInfoEngine`.
     *
     * - `'centered'` — constrained centered reading column (default).
     * - `'full-width'` — edge-to-edge full-width layout.
     *
     * Omit to fall back to the form component's `DefaultWidthMode` (default `'centered'`).
     */
    DefaultWidthMode?: 'centered' | 'full-width';

    /**
     * How Auto (omitted inclusion) relationships are resolved.
     *
     * - `'keep-all-primary'` — every remaining Auto related stays first-class.
     * - `'smart'` — budgeted ranker: same-schema 1:N / collections / custom
     *   display components stay top-level; cross-schema hang-ons and platform
     *   plumbing fold into More once the Auto pool exceeds
     *   {@link PrimaryRelatedBudget}.
     *
     * Omit to treat as `'smart'`.
     */
    RelatedRolePolicy?: 'keep-all-primary' | 'smart';

    /**
     * Max Auto related grids that stay first-class when
     * {@link RelatedRolePolicy} is `'smart'`. Default 6. Explicit
     * `inclusion: 'Primary'` is never capped by this number.
     */
    PrimaryRelatedBudget?: number;

    /**
     * Default empty-section behaviour for this form's related sections when a
     * relationship does not set `UI.whenEmpty` itself.
     * `'show'` | `'hide'` | `'more'` — see `IEntityRelationshipUIConfiguration.whenEmpty`.
     * Omit to treat as `'show'`.
     */
    RelatedWhenEmpty?: 'show' | 'hide' | 'more';

    /**
     * Default for prefetching related-section row counts (badges) when a
     * relationship does not set `UI.showCount` itself. Omit to treat as `true`.
     */
    ShowRelatedCounts?: boolean;
}

/**
 * Configuration for record cloning at the entity level.
 * @see plans/record-cloning/README.md §4.1
 */
export interface IEntityCloneConfiguration {
    /** Schema version of this section. Default 1. */
    Version?: 1;
    /** Master switch for cloning this entity as a ROOT. Default false. */
    Enabled?: boolean;
    /** Hard refusal: this entity's rows are never created by the clone engine, as root or as child. Overrides every relationship policy. Use for audit, run, credential and metadata entities. */
    NotCloneable?: boolean;
    /**
     * Lets a NotCloneable entity's rows be copied after all, but only as children of a template copy: a
     * clone run under a preset with `TemplateSourceField` whose source record has that flag set. Use for
     * rows that are private to a person (conversations, dashboard preferences) and must never be copied
     * from one user to another, yet belong in a template built to be copied.
     */
    CloneableFromTemplate?: boolean;
    /** Shown to users and returned in warnings when NotCloneable or Enabled=false. */
    NotCloneableReason?: string;
    /** Authorization name checked with ancestors. Default 'Clone Records'; resolved per §9.1. */
    RequiredAuthorization?: string;
    /** Caps. Defaults 3 and 500. A plan that exceeds either is Blocked. */
    MaxDepth?: number;
    MaxRecords?: number;
    /** IS-A subtype rows. Default 'include'. */
    Subtypes?: 'include' | 'exclude';
    /** Self-referencing IsHierarchy fields. Default 'subtree'. */
    Hierarchy?: 'subtree' | 'node';
    /** Inbound polymorphic EntityID/RecordID rows (tags, attachments, notes...). Default 'skip'. */
    SoftLinks?: 'skip' | 'include';
    Naming?: ICloneNamingConfig;
    Fields?: ICloneFieldRules;
    /** Per-relationship policy, keyed by "<RelatedEntityName>" or "<RelatedEntityName>.<JoinField>" when an entity has two FKs to the same target. Overrides the relationship's own bag when Locked is false there. */
    Relationships?: Record<string, ICloneRelationshipPolicy>;
    /** Rules applied to descendant rows cloned under THIS root, keyed by descendant entity name. Lets a root shape its children without editing the child entity's bag. */
    Descendants?: Record<string, ICloneDescendantConfig>;
    Hooks?: ICloneHookConfig;
    /** Route the ROOT through an existing creation path instead of a raw Save. Children still clone through the engine against the created root. */
    CreationPath?: ICloneCreationPath;
    /** Offer "create derived record" (BasedOnID-style inheritance) as an alternative to copying. */
    Derivation?: { Field: string; Label?: string; Description?: string };
    /** Persisted embedding columns. Default 'copy' when EmbeddingModelID matches the configured model, else regenerate. */
    Embeddings?: 'copy' | 'regenerate';
    /** The entity's own server class refuses creates by other user types (Users, Roles). The planner blocks early with the entity's reason. */
    RequiredUserType?: 'Owner';
    /** How much the UI may change. Default 'all'. 'none' = confirm only. */
    UserEditable?: 'none' | 'fields' | 'scope' | 'all';
    Presets?: IClonePreset[];
    UI?: {
        Label?: string;
        Icon?: string;
        ConfirmationMessage?: string;
        DefaultPreset?: string;
        /** FK fields the panel offers as retarget pickers (CompanyID → another company). */
        RetargetFields?: string[];
    };
}

export interface ICloneNamingConfig {
    /** Template for the name field and any string unique field with no other rule. '{Name}' interpolates the source value; '{n}' the collision counter. Default 'Copy of {Name}'. */
    Template?: string;
    /** Fields the template applies to. Default: the entity's NameField plus every IsUnique string field not otherwise handled. */
    Fields?: string[];
    /** suffix = apply Template and probe for collisions appending ' {n}'; increment = numeric/versioned bump; prompt = user must supply; none = leave untouched. Default 'suffix'. */
    Strategy?: 'suffix' | 'increment' | 'prompt' | 'none';
}

export interface ICloneFieldRules {
    /** Never copied; take the column default. Beyond the always-excluded set (PK, __mj_*, identity, computed, virtual, denied-create). */
    Exclude?: string[];
    /** Literal stamps applied after the copy. Values pass through BaseEntity.Set and validation. */
    Reset?: Record<string, unknown>;
    /** Set to the cloning user's ID. */
    Ownership?: string[];
    /** The user must supply a value; un-suffixable uniques such as Email. Missing → plan Blocked. */
    PromptFor?: string[];
    /** Server-minted values (numbers, slugs): blanked so the entity's Save hook allocates. */
    ServerAllocated?: string[];
    /** Rich rewrites. Evaluated per row with the source row as fields, plus clone context (user, now, root, keyMap) — see §7.5. */
    Rules?: Record<string, unknown>;
    /** JSON columns that embed record IDs, one entry per column. */
    JsonRemap?: IJsonRemapColumn[];
    /** Columns that must be cleared together (all-or-nothing CHECK pairs). Each group is cleared as a unit when any member is reset. */
    ClearTogether?: string[][];
    /** Unique keys the metadata cannot see: composite and filtered indexes. See §7.3. */
    UniqueKeys?: Array<{ Fields: string[]; Scope: 'Global' | 'Parent' | 'LiveState'; ScopeField?: string }>;
    /** Drift guard (§13.3): every field must appear in Copy, Exclude, Reset, Ownership, PromptFor, ServerAllocated or JsonRemap, or validation fails. Default false. */
    Strict?: boolean;
    /** Explicit copy allow-list, used with Strict. */
    Copy?: string[];
}

export interface IJsonRemapSpec {
    /** Path selector: dot segments and [*] for arrays, e.g. 'layout.content[*].componentState.config.viewId'. */
    Path: string;
    /** remap = rewrite via key map when the target is in the clone set, else per OnMissing; reuse = leave; regenerate = new UUID; null = set null; drop = remove element/key. */
    Mode: 'remap' | 'reuse' | 'regenerate' | 'null' | 'drop';
    /** Entity the ID refers to, for remap. */
    TargetEntityName?: string;
    /** For remap when the referenced record was not cloned: reuse the original (default) or drop the element and count it. */
    OnMissing?: 'reuse' | 'drop';
    /** Remove arrays and objects left empty by a drop. Default true. */
    CleanEmptyContainers?: boolean;
}

/** One JSON column to rewrite: explicit rules, a shipped preset, or both (the preset's rules run first). An entry with neither is invalid. */
export interface IJsonRemapColumn {
    /** The JSON column. */
    Field: string;
    Rules?: IJsonRemapSpec[];
    /** A shipped rule set for a known payload shape. */
    Preset?: 'dashboard-ui-config' | 'scheduled-job-configuration';
}

export interface ICloneRelationshipPolicy {
    Policy?: 'Deep' | 'Reference' | 'Skip';
    /** UI may not change it. */
    Locked?: boolean;
    MaxRecords?: number;
    /** Write the source's positional values after the last Add instead of letting the collection renumber. Default false. */
    PreserveSequence?: boolean;
    /** Formula over the child row (fields.X); only rows evaluating true are cloned. */
    IncludeWhen?: string;
    /** Rows left out even when the edge is Deep, e.g. per-device or per-person settings. A row matching any entry is not cloned, nor are its descendants. */
    ExcludeRows?: ICloneRowExclusion[];
    Fields?: ICloneFieldRules;
}

/** Matches a child row by one field: equal to one of `Equals`, or a string starting with one of `StartsWith` (case-sensitive). */
export interface ICloneRowExclusion {
    Field: string;
    Equals?: Array<string | number | boolean>;
    StartsWith?: string[];
}

export interface ICloneDescendantConfig {
    Fields?: ICloneFieldRules;
    Naming?: ICloneNamingConfig;
}

export interface ICloneHookConfig {
    /** Entity Actions (Create/Update invocations) during the clone save. Default 'fire', as for any create. */
    EntityActions?: 'suppress' | 'fire';
    /** Entity AI Actions. Default 'suppress': each can be a paid model call per cloned row. */
    AIActions?: 'suppress' | 'fire';
    /** Children the entity's own server Save() creates. The engine never clones these, and warns if a relationship policy tries. */
    ServerGeneratedChildren?: string[];
    /** Values set before the save to keep expensive hooks quiet, restored on the row after the clone when RestoreAfterSave is true. */
    PreSaveOverrides?: Record<string, unknown>;
    RestoreAfterSave?: string[];
    /** Action run once per created ROOT after commit, with the new key. */
    PostCloneAction?: string;
}

export interface ICloneCreationPath {
    Kind: 'Action' | 'RemoteOperation';
    Name: string;
    /** Source field or formula → input param. */
    InputMapping: Record<string, string>;
    /** Output param holding the created key. */
    OutputKeyParam: string;
}

/**
 * A named clone scope a user can pick instead of adjusting options one by one.
 * `Options` apply as if the request had sent them (so `UserEditable` still limits them);
 * `Relationships` override edge policies by related entity name, like `Clone.Relationships`.
 */
export interface IClonePreset {
    /** Stable identifier sent by clients in `Options.Preset`. */
    Key: string;
    /** Name shown in the preset picker. */
    Label: string;
    Description?: string;
    /** Plan options this preset sets, e.g. `{ "MaxDepth": 2 }`. */
    Options?: Record<string, unknown>;
    /** Edge policy overrides, keyed by related entity name. */
    Relationships?: Record<string, { Policy: 'Deep' | 'Reference' | 'Skip' }>;
    /**
     * Makes this a template preset. Names a boolean field on the root entity; the preset is offered and
     * applied only when the source record has it set (e.g. `IsTemplate` on `MJ: Users`), and the plan is
     * blocked otherwise. A template preset may open edges the configuration Locks and copy children whose
     * entity is `CloneableFromTemplate`: those protections keep a person's private records from being
     * copied to someone else, which does not apply to a record built to be copied.
     */
    TemplateSourceField?: string;
}

/**
 * Declarative entity lifecycle policy stored in `MJ: Entities.Configuration.Lifecycle`.
 */
export interface IEntityLifecycleConfiguration {
    stateMachine?: IEntityStateMachineConfiguration;
    writeAuthority?: IEntityWriteAuthorityConfiguration;
}

export interface IStateTransitionRuleConfiguration {
    from: string | '*';
    to: string;
    allowedRoles?: string[];
    requireServerOperation?: boolean;
    allowedOperations?: string[];
    requiredFieldsOnEnter?: string[];
    clearedFieldsOnTransition?: string[];
    errorMessage?: string;
}

export interface IEntityStateMachineConfiguration {
    statusField: string;
    initialStates?: string[];
    transitions: IStateTransitionRuleConfiguration[];
    terminalStates?: string[];
    freezeAllFieldsInTerminalStates?: boolean;
    immutableAfterCreateFields?: string[];
    editableFieldsByState?: Record<string, string[]>;
    frozenFieldsByState?: Record<string, string[]>;
    deletableInStates?: string[];
    nonDeletableStates?: string[];
    fieldFreezeExemptOperations?: string[];
}

export interface IEntityWriteAuthorityConfiguration {
    mode: 'Standard' | 'AppendOnly' | 'ServerOperationOnly';
    perOperationMode?: Partial<Record<'Create' | 'Update' | 'Delete', 'Standard' | 'AppendOnly' | 'ServerOperationOnly'>>;
    allowedOperations?: string[];
    errorMessage?: string;
}

/**
 * Declarative document auto-numbering policy stored in `MJ: Entities.Configuration.AutoNumber`.
 */
export interface IDocumentNumberPolicyConfiguration {
    targetField: string;
    sequenceKey?: string;
    pattern: string;
    prefix?: string;
    scopeFields?: string[];
    scopeFieldFallbacks?: Record<string, string>;
    scopeByTenant?: boolean;
    resetPeriod?: 'Never' | 'CalendarYear' | 'CalendarMonth' | 'FiscalYear';
    dateSourceField?: string;
    fiscalYearStartMonth?: number;
    startAt?: number;
    incrementBy?: number;
    manualValueMode?: 'AllowNonColliding' | 'AllowAny' | 'Forbid';
    immutableAfterCreate?: boolean;
    gapFreeTransactional?: boolean;
}

/**
 * Declarative cross-entity parent-state lock policy stored in `MJ: Entities.Configuration.CrossEntityPolicies`.
 */
export interface IDeclarativeParentStateLockConfiguration {
    kind?: 'ParentStateLock';
    policyKey?: string;
    foreignKeyField: string;
    parentEntityName: string;
    parentKeyField?: string;
    parentStatusField: string;
    allowedParentStates?: string[];
    forbiddenParentStates?: string[];
    operations?: Array<'Create' | 'Update' | 'Delete'>;
    allowOrphanWhenForeignKeyNull?: boolean;
    exemptOperations?: string[];
    errorMessage?: string;
}

