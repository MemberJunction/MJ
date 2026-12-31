import { BaseInfo } from "./baseInfo";
import { IMetadataProvider , type RemoteOpPrincipalClass } from "./interfaces";
import { LogError } from "./logging";
// NOTE: Circular import with metadata.ts is intentional and safe.
// Both modules reference each other at the type/getter level only;
// all cross-module calls happen inside function bodies (never at
// class-field initialisation time), so the modules are fully
// evaluated before any getter is invoked.  This is the same
// pattern already used by queryInfo.ts ↔ metadata.ts.
import { MetadataProviderFor } from "./infoProviderResolution";
import { DatabasePlatform } from "./platformSQL";
import { ParsePlatformVariants, PlatformVariantsJSON, ResolvePlatformVariant } from "./platformVariants";
import { UUIDsEqual } from "@memberjunction/global";
import { GetDialect } from "@memberjunction/sql-dialect";
import { IsUnscopedAnonymousMagicLinkUser, ResolveRLSScopeResourceID } from "./rlsSessionIdentity";

/**
 * Represents the tenant context for a given request in a multi-tenant deployment.
 * Attached to `UserInfo.TenantContext` by server middleware when multi-tenancy is enabled.
 *
 * **Extensibility**: This interface is intentionally minimal. Middle-layer packages
 * (e.g., a SaaS layer) should **extend** it with richer properties rather than
 * widening this base:
 *
 * ```typescript
 * export interface MySaaSTenantContext extends TenantContext {
 *     organizationName: string;
 *     contactID: string;
 *     // ... additional fields
 * }
 * ```
 *
 * Because `UserInfo.TenantContext` is typed as `TenantContext`, any subtype satisfies
 * it via structural typing. Hooks in the extending layer can downcast:
 *
 * ```typescript
 * const ctx = contextUser.TenantContext as MySaaSTenantContext;
 * ```
 */
export interface TenantContext {
    /** The unique identifier of the tenant (e.g., OrganizationID value) */
    TenantID: string;
    /** How this tenant context was determined */
    Source: 'header' | 'linkedEntity' | 'custom';
}

/**
 * Per-session resource scope carried on {@link UserInfo} for a magic-link resource share.
 * Sourced from the verified session token's claims. RLS filters reference it via the
 * `{{ScopeResourceID}}` / `{{ScopeResourceType}}` tokens to pin a shared resource (and
 * its FK-reachable dependents) without broadening the granted role.
 */
export interface MagicLinkScope {
    /** Primary-key value of the shared resource (stringified). */
    ResourceID?: string;
    /** ResourceType name/id of the shared resource. */
    ResourceType?: string;
}

/**
 * Per-request acting context for an API-key session, carried on {@link UserInfo}.
 * Consumed by API-key-scoped RLS filters via the `{{Acting*}}` tokens in
 * {@link RowLevelSecurityFilterInfo.MarkupFilterText}.
 *
 * TRUST BOUNDARY: these values MUST be derived server-side from an authenticated
 * identity. The engine binds what it is given and cannot validate provenance —
 * never populate from a client-supplied header, argument, or GraphQL variable,
 * and never expose via a resolver. A client-settable acting context is a total
 * bypass of API-key row filtering.
 *
 * Cardinality is a one-way door, decided per token at registration: the three
 * scalar tokens are scalar forever (moving to a set later changes the token's
 * shape and breaks every filter authored against it), and ActingCompanyIDs is
 * list-capable from day one for exactly that reason.
 */
export interface APIKeyActingContext {
    /** Organization / tenant the caller is acting on behalf of (GUID, scalar forever). */
    ActingOrganizationID?: string;
    /** Person / contact the caller is acting on behalf of (GUID, scalar forever). */
    ActingPersonID?: string;
    /** Opaque per-integration scope value (bounded identifier, scalar forever). */
    ActingScopeID?: string;
    /**
     * Companies the caller is acting for — LIST-capable. Renders inside
     * `Col IN ({{ActingCompanyIDs}})` as a sorted, per-element-validated,
     * quoted and escaped list; an empty or absent set resolves the whole
     * filter to `(1=0)` (match nothing), same as any unresolved token.
     */
    ActingCompanyIDs?: string[];
}

/**
 * Per-statement server-stamped scope for explicitly audited `Support & Compliance` reads
 * (Master Plan §4.3 / W3). Carried strictly on a cloned {@link UserInfo} populated ONLY by
 * audited server security hooks (`ConversationReadSecurityHook`) — completely separate from
 * {@link MagicLinkScope} and {@link APIKeyActingContext} so neither a magic-link share nor an
 * API key acting context can ever satisfy Support & Compliance RLS predicates.
 */
export interface SupportAccessScope {
    /** Target conversation owner user UUID (`mj.support_scope_user_id` / `{{SupportScopeUserID}}`). */
    readonly UserID?: string;
    /** Target single conversation UUID (`mj.support_scope_conversation_id` / `{{SupportScopeConversationID}}`). */
    readonly ConversationID?: string;
}

/**
 * Per-request server-stamped user impersonation context, carried on a cloned {@link UserInfo}
 * so record-change tracking (`MJ: Record Changes`) and audit logs can permanently record the
 * impersonating actor alongside the impersonated target user.
 *
 * TRUST BOUNDARY: populated strictly server-side from verified impersonation API keys;
 * never a database/GraphQL field and never client-settable.
 */
/**
 * Row-Level Security scope ceiling mode for user impersonation sessions.
 * - `'target'` (default): evaluates RLS strictly as the target user (existing behavior).
 * - `'targetWithinActor'`: intersects the target user's effective RLS clause with the
 *   impersonating actor's effective RLS clause (`(<target>) AND (<actor>)`).
 */
export type ImpersonationScopeMode = 'target' | 'targetWithinActor';

export interface ImpersonationSessionContext {
    /** Authenticated actor user ID who initiated the impersonation session (null for legacy keys). */
    readonly ActorUserID: string | null;
    /** Target user ID being impersonated. */
    readonly TargetUserID: string;
    /** `MJ: API Keys.ID` of the temporary impersonation key. */
    readonly APIKeyID: string;
    /** Impersonation execution mode (`'ViewAs'` read-only or `'ActAs'` write-enabled). */
    readonly Mode: 'ViewAs' | 'ActAs';
    /** Effective RLS scope ceiling mode (`'target'` default or `'targetWithinActor'`). */
    readonly ScopeMode?: ImpersonationScopeMode;
}

/**
 * One API-key row-filter binding carried on {@link UserInfo}: for the named
 * entity and permission type, the referenced Row Level Security Filter applies
 * IN ADDITION TO (AND-composed with) role RLS — and independently of the
 * role-RLS exemption, because a key ceiling exists precisely to bind
 * principals whose roles are unrestricted. Resolved server-side per request
 * from the validated API key's scope rules; plain data so MJCore can consume
 * it without depending on the APIKeys packages.
 */
export interface APIKeyRowFilterBinding {
    /** ID of the entity the filtered scope rule targets (exact entity — patterns are rejected at rule save). */
    EntityID: string;
    /** Which operation the binding constrains, resolved from the rule's scope path at stamp time. */
    PermissionType: 'Read' | 'Create' | 'Update' | 'Delete';
    /** FK into the RowLevelSecurityFilter catalog (same catalog role RLS uses). */
    FilterID: string;
}

/**
 * Returning-visitor context carried on {@link UserInfo} for a public web-widget guest session,
 * sourced from the verified session token's claims. Lets a server-created conversation (the voice
 * path, which mints its conversation server-side) stamp the same returning-visitor anchor + linked
 * identity the text path stamps client-side, so cross-session memory works uniformly across modalities.
 * Not a database/GraphQL field — an in-memory, per-session carrier.
 */
export interface ReturningVisitorContext {
    /** Durable, opaque returning-visitor anchor (stamped on Conversation.VisitorKey). */
    VisitorKey?: string;
    /** The prior conversation this visit chains from (stamped on Conversation.LastConversationID). */
    LastConversationID?: string;
    /** Resolved polymorphic identity entity id (stamped on the existing Conversation.LinkedEntityID when set; also on AIAgentSession.LinkedEntityID). */
    LinkedEntityID?: string;
    /** Resolved polymorphic identity record id (stamped on the existing Conversation.LinkedRecordID when set; also on AIAgentSession.LinkedRecordID). */
    LinkedRecordID?: string;
}

/**
 * Identity of the public web-widget instance a guest session was minted for, carried on
 * {@link UserInfo} and sourced from the verified session token's `mj_widget_id` claim. Lets a
 * privileged server-side dispatch resolve the AUTHORITATIVE pinned support agent (and other
 * per-widget configuration) from the trusted token rather than from client-supplied arguments —
 * the backstop that lets a widget guest run only its widget's pinned agent. In-memory, per-session;
 * not a database/GraphQL field.
 */
export interface WidgetGuestContext {
    /** The MJ: Conversation Widget Instances row id this guest session is bound to. */
    WidgetID: string;
}

/**
 * A list of all users who have or had access to the system.
 * Contains user profile information, authentication details, and role assignments.
 */
export class UserInfo extends BaseInfo {
    /**
     * Unique identifier for the user
     */
    ID: string = null;

    /**
     * Name of the user that is used in various places in UIs/etc, can be anything including FirstLast, Email, a Handle, etc
     */
    Name: string = null
    
    /**
     * User's first name or given name
     */
    FirstName: string = null
    
    /**
     * User's last name or surname
     */
    LastName: string = null
    
    /**
     * User's professional title or salutation
     */
    Title: string = null
    
    /**
     * Unique email address for the user. This field must be unique across all users in the system
     */
    Email: string = null
    
    /**
     * User account type (User, Owner)
     */
    Type: string = null

    /**
     * True for an Owner. Only an Owner may administer users, roles and the records that define
     * access (entity, field and row-level permissions, authorizations, application roles); the
     * server enforces that, and UI uses this to offer only what will succeed. `Type` is a
     * fixed-width column, so it arrives space-padded and is compared trimmed and case-insensitively.
     */
    public get IsOwner(): boolean {
        return (this.Type ?? '').trim().toLowerCase() === 'owner';
    }
    
    /**
     * Whether this user account is currently active and can log in
     */
    IsActive: boolean = null

    /**
     * Whether this user is a template: an account set up to be copied to new users (its pinned apps,
     * views, settings, dashboards and conversations). Explorer warns while a template user is signed in.
     */
    IsTemplate: boolean = null
    
    /**
     * Type of record this user is linked to (None, Employee, Contact, etc.)
     */
    LinkedRecordType: 'None' | 'Employee' | 'Other' = null
    
    /**
     * Foreign key reference to the Employee entity
     */
    EmployeeID: number = null
    
    /**
     * Foreign key reference to the Entities table
     */
    LinkedEntityID: string = null
    
    /**
     * ID of the specific record this user is linked to
     */
    LinkedEntityRecordID: string = null
    
    /**
     * Timestamp when the user record was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the user record was last updated
     */
    __mj_UpdatedAt: Date = null

    // virtual fields - returned by the database VIEW
    /**
     * Concatenated first and last name
     */
    FirstLast: string = null
    
    /**
     * Employee's concatenated first and last name
     */
    EmployeeFirstLast: string = null
    
    /**
     * Employee's email address
     */
    EmployeeEmail: string = null
    
    /**
     * Employee's job title
     */
    EmployeeTitle: string = null
    
    /**
     * Name of the employee's supervisor
     */
    EmployeeSupervisor: string = null
    
    /**
     * Email address of the employee's supervisor
     */
    EmployeeSupervisorEmail: string = null

    private _tenantContext?: TenantContext = undefined;

    /**
     * Tenant context for multi-tenant data isolation.
     * Set at request time by server middleware when multi-tenancy is enabled.
     * When undefined, no tenant filtering is applied.
     *
     * Uses a getter/setter so that `Object.keys()` does not enumerate it —
     * the GraphQLDataProvider builds CurrentUser queries from `Object.keys(new UserInfo())`,
     * and TenantContext is not a database/GraphQL field.
     */
    public get TenantContext(): TenantContext | undefined {
        return this._tenantContext;
    }
    public set TenantContext(value: TenantContext | undefined) {
        this._tenantContext = value;
    }

    private _magicLinkScope?: MagicLinkScope = undefined;

    /**
     * Per-session resource scope for a magic-link share. Set at request time from the
     * verified session token's claims (the link's ResourceType/ResourceID). Consumed by
     * RLS filters via the `{{ScopeResourceID}}` / `{{ScopeResourceType}}` tokens in
     * {@link RowLevelSecurityFilterInfo.MarkupFilterText}, so a resource-share link can
     * be scoped to exactly one resource (and its FK-reachable dependents) without the
     * granted role being broad. Same getter/setter (non-enumerable) rationale as
     * TenantContext — it is not a database/GraphQL field.
     */
    public get MagicLinkScope(): MagicLinkScope | undefined {
        return this._magicLinkScope;
    }
    public set MagicLinkScope(value: MagicLinkScope | undefined) {
        this._magicLinkScope = value;
    }

    private _aPIKeyActingContext?: APIKeyActingContext = undefined;

    /**
     * Per-request acting context for an API-key session. Set server-side in the
     * API-key auth path from an authenticated identity, ON A CLONED UserInfo
     * (the resolved userRecord may be the shared UserCache instance — stamping
     * it in place leaks one session's scope to every concurrent session of the
     * same user). Consumed by API-key row filters via the {{Acting*}} tokens.
     * Same getter/setter (non-enumerable accessor) rationale as TenantContext —
     * not a DB/GraphQL field, and it must NEVER be exposed via a resolver.
     */
    public get APIKeyActingContext(): APIKeyActingContext | undefined {
        return this._aPIKeyActingContext;
    }
    public set APIKeyActingContext(value: APIKeyActingContext | undefined) {
        this._aPIKeyActingContext = value;
    }

    private _supportAccessScope?: SupportAccessScope = undefined;

    /**
     * Per-statement audited Support & Compliance read scope. Set ONLY by trusted server
     * security hooks on a cloned `UserInfo` — never populated from client headers, GraphQL
     * variables, magic-link claims, or API-key acting contexts (W3). Consumed by Support &
     * Compliance RLS filters via `{{SupportScopeUserID}}` and `{{SupportScopeConversationID}}`.
     */
    public get SupportAccessScope(): SupportAccessScope | undefined {
        return this._supportAccessScope;
    }
    public set SupportAccessScope(value: SupportAccessScope | undefined) {
        this._supportAccessScope = value;
    }

    private _impersonationContext?: ImpersonationSessionContext = undefined;

    /**
     * Per-request impersonation attribution context stamped server-side onto cloned `UserInfo`
     * instances for active impersonation sessions. Consumed by `DatabaseProviderBase.BuildRecordChangePayload`
     * so `MJ: Record Changes` rows written during `ActAs` record both the target user and the
     * impersonating actor. Not a DB/GraphQL field and never exposed to clients.
     */
    public get ImpersonationContext(): ImpersonationSessionContext | undefined {
        return this._impersonationContext;
    }
    public set ImpersonationContext(value: ImpersonationSessionContext | undefined) {
        this._impersonationContext = value;
    }

    private _impersonationActorUser?: UserInfo = undefined;

    /**
     * Per-request cloned actor `UserInfo` stamped server-side when
     * `ImpersonationContext.ScopeMode === 'targetWithinActor'`. Kept separate from
     * {@link ImpersonationContext} so the plain metadata context stays JSON-safe and free
     * of circular or bulky user references. Consumed by
     * {@link EntityInfo.GetEffectiveRowFilterWhereClause} to intersect target reach with the
     * operator's own RLS ceiling. Never a DB/GraphQL field and never client-settable.
     */
    public get ImpersonationActorUser(): UserInfo | undefined {
        return this._impersonationActorUser;
    }
    public set ImpersonationActorUser(value: UserInfo | undefined) {
        this._impersonationActorUser = value;
    }

    private _aPIKeyRowFilters?: APIKeyRowFilterBinding[] = undefined;

    /**
     * Row-filter bindings for the API key this session authenticated with,
     * resolved per request from the key's scope rules and stamped on the CLONED
     * per-request UserInfo. Consumed by
     * {@link EntityInfo.GetEffectiveRowFilterWhereClause}, which AND-composes
     * each matching binding's filter with role RLS — outside the role-RLS
     * exemption. Plain data on purpose: MJCore cannot depend on the APIKeys
     * packages, so the bridge is this carrier. Never a DB/GraphQL field; never
     * exposed to or settable by a client.
     */
    public get APIKeyRowFilters(): APIKeyRowFilterBinding[] | undefined {
        return this._aPIKeyRowFilters;
    }
    public set APIKeyRowFilters(value: APIKeyRowFilterBinding[] | undefined) {
        this._aPIKeyRowFilters = value;
    }

    private _returningVisitorContext?: ReturningVisitorContext = undefined;

    /**
     * Returning-visitor context for a public web-widget guest session. Set at request time from the
     * verified session token's claims (the widget mint embeds the resolved VisitorKey / prior
     * conversation / resolved identity). Consumed when a conversation is created server-side (the voice
     * path) so it carries the same returning-visitor anchor + resolved identity the text path stamps
     * client-side. Same getter/setter (non-enumerable) rationale as MagicLinkScope — not a DB/GraphQL field.
     */
    public get ReturningVisitorContext(): ReturningVisitorContext | undefined {
        return this._returningVisitorContext;
    }
    public set ReturningVisitorContext(value: ReturningVisitorContext | undefined) {
        this._returningVisitorContext = value;
    }

    private _widgetGuestContext?: WidgetGuestContext = undefined;

    /**
     * Widget-instance identity for a public web-widget guest session. Set at request time from the
     * verified session token's `mj_widget_id` claim. Read by the privileged agent-dispatch path to
     * resolve the authoritative pinned agent for this guest (never trusting a client-supplied agent
     * id). Same getter/setter (non-enumerable) rationale as MagicLinkScope — not a DB/GraphQL field.
     */
    public get WidgetGuestContext(): WidgetGuestContext | undefined {
        return this._widgetGuestContext;
    }
    public set WidgetGuestContext(value: WidgetGuestContext | undefined) {
        this._widgetGuestContext = value;
    }

    private _isMagicLinkAnonymous: boolean = false;

    /**
     * True when this request resolves to the shared Anonymous magic-link principal whose
     * roles are synthesized in memory per-session (never persisted, so anonymous sessions
     * can't accrete privileges across links). The server reads this to serve the synthesized
     * {@link UserRoles} for the session's own user row instead of the DB query (which returns
     * empty for the role-less shared principal by design). Same getter/setter (non-enumerable)
     * rationale as TenantContext/MagicLinkScope — it is not a database/GraphQL field.
     */
    public get IsMagicLinkAnonymous(): boolean {
        return this._isMagicLinkAnonymous;
    }
    public set IsMagicLinkAnonymous(value: boolean) {
        this._isMagicLinkAnonymous = value;
    }

    private _anonymousVisitorID?: string = undefined;

    /**
     * Per-token identity for an anonymous magic-link or widget guest session, set at request time
     * from the verified session token's `mj_sid` claim. When the token carries no resource scope
     * (`MagicLinkScope.ResourceID`), this is what tells one anonymous visitor's realtime sessions and
     * conversations (`Conversation.ExternalID`) apart from other visitors sharing the Anonymous user row;
     * a resource scope, when present, takes precedence (see `ResolveSessionScopeIdentity` in `@memberjunction/server`).
     * Same getter/setter (non-enumerable) rationale as TenantContext/MagicLinkScope — not a database/GraphQL field.
     */
    public get AnonymousVisitorID(): string | undefined {
        return this._anonymousVisitorID;
    }
    public set AnonymousVisitorID(value: string | undefined) {
        this._anonymousVisitorID = value;
    }

    private _authMethod?: RemoteOpPrincipalClass = undefined;

    /**
     * Server-stamped authentication method for this session (`UserJWT`, `APIKey`, `MagicLink`,
     * `PublicAnonymous`, or `System`). Set by server auth middleware on per-request cloned
     * `UserInfo` instances; never persisted to the database.
     */
    public get AuthMethod(): RemoteOpPrincipalClass | undefined {
        return this._authMethod;
    }
    public set AuthMethod(value: RemoteOpPrincipalClass | undefined) {
        this._authMethod = value;
    }

    private _UserRoles: UserRoleInfo[] = []  // case-violation-ok-legacy-back-compat: reached by bracket access outside the declaring class, where a same-named key on an unrelated object is indistinguishable
    /**
     * Gets the roles assigned to this user.
     * @returns {UserRoleInfo[]} Array of user role assignments
     */
    public get UserRoles(): UserRoleInfo[] {
        return this._UserRoles;
    } 

    /**
     * Constructs a new instance of the UserInfo class, optionally initializing it with the provided metadata and initial data.
     * If newGlobalRoles are provided, the user roles will be set up to validate against those roles instead of fetching them from the metadata provider.
     * @param md 
     * @param initData 
     * @param newGlobalRoles 
     */
    constructor (md: IMetadataProvider = null, initData: any = null) {
        super();
        this.SetOwningProvider(md);
        this.copyInitData(initData);
        if (initData){
            this._UserRoles = initData.UserRoles || initData._UserRoles;
        }
    }
}

/**
 * Associates users with roles in the system, managing role-based access control and permission inheritance.
 */
export class UserRoleInfo extends BaseInfo {
    /**
     * Foreign key reference to the Users table
     */
    UserID: string = null
    
    /**
     * Foreign key reference to the Roles table
     */
    RoleID: string = null
    
    /**
     * Timestamp when the user-role association was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the user-role association was last updated
     */
    __mj_UpdatedAt: Date = null

    // virtual fields - returned by the database VIEW
    /**
     * Name of the user
     */
    User: string = null
    
    /**
     * Name of the role
     */
    Role: string = null
    
    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}

/**
 * Roles are used for security administration and can have zero to many Users as members.
 * Defines groups of permissions that can be assigned to multiple users.
 */
export class RoleInfo extends BaseInfo {
    /**
     * Unique identifier for the role
     */
    ID: string = null
    
    /**
     * Name of the role
     */
    Name: string = null
    
    /**
     * Description of the role
     */
    Description: string = null
    
    /**
     * The unique ID of the role in the directory being used for authentication, for example an ID in Azure
     */
    DirectoryID: string = null
    
    /**
     * The name of the role in the database, this is used for auto-generating permission statements by CodeGen
     */
    SQLName: string = null
    
    /**
     * Timestamp when the role was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the role was last updated
     */
    __mj_UpdatedAt: Date = null

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}

/**
 * Defines data access rules that filter records based on user context, implementing fine-grained security at the row level.
 */
export class RowLevelSecurityFilterInfo extends BaseInfo {
    /**
     * Unique identifier for the row level security filter
     */
    ID: string = null
    
    /**
     * Name of the row level security filter
     */
    Name: string = null
    
    /**
     * Description of the row level security filter
     */
    Description: string = null
    
    /**
     * SQL WHERE clause template that filters records based on user context variables
     */
    FilterText: string = null
    /**
     * JSON column containing platform-specific SQL variants for the FilterText.
     * Stores alternative filter SQL for platforms other than the default.
     */
    PlatformVariants: string | null = null

    /**
     * JSON document (IRowLevelSecurityEnforcementAnalysis) recording per-platform classification
     * results from the deterministic SQL parser.
     */
    EnforcementAnalysis: string | null = null

    /**
     * Effective enforcement layer for this install platform: 'Native', 'View', or 'Application'.
     */
    EnforcementLayer: 'Application' | 'Native' | 'View' | null = null

    /**
     * UTC timestamp when the deterministic RLS filter classifier last analyzed this filter.
     */
    EnforcementAnalyzedAt: Date | null = null

    /**
     * Timestamp when the filter was created
     */
    __mj_CreatedAt: Date = null

    /**
     * Timestamp when the filter was last updated
     */
    __mj_UpdatedAt: Date = null

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }

    private _parsedVariants: PlatformVariantsJSON | null | undefined = undefined;
    /**
     * Lazily parses and caches the PlatformVariants JSON.
     */
    private get parsedVariants(): PlatformVariantsJSON | null {
        if (this._parsedVariants === undefined) {
            this._parsedVariants = ParsePlatformVariants(this.PlatformVariants);
        }
        return this._parsedVariants;
    }

    /**
     * Resolves the FilterText for a given database platform.
     * Checks PlatformVariants first; falls back to the base FilterText property.
     * @param platform - The target database platform
     * @returns The appropriate filter text for the platform
     */
    public GetPlatformFilterText(platform: DatabasePlatform): string {
        const variant = ResolvePlatformVariant(this.parsedVariants, 'FilterText', platform);
        return variant ?? this.FilterText;
    }

    /**
     * Replaces user-specific tokens in the filter text with actual user values.
     * Tokens are in the format {{UserFieldName}} where FieldName is any property of the UserInfo object.
     * @param {UserInfo} user - The user whose properties will be substituted into the filter text
     * @returns {string} The filter text with all user tokens replaced with actual values
     */
    public MarkupFilterText(user: UserInfo, options?: MarkupFilterOptions): string {
        const rawFilterText = options?.platform ? this.GetPlatformFilterText(options.platform) : this.FilterText;
        const allowBracketIdentifiers = RowLevelSecurityFilterInfo.allowsBracketIdentifiers(options?.platform);
        const ret = this.substituteTokens(rawFilterText, user, allowBracketIdentifiers);
        const unresolvedMatch = ret.match(/\{\{(?:User\w+|Acting\w+|ScopeResource\w+|SupportScope\w+|IsAnonymous)\}\}/);
        if (unresolvedMatch) {
            const failClosedUnresolved =
                user != null &&
                this.isFailClosedUser(user) &&
                unresolvedMatch[0].startsWith('{{User');
            // Session-scoped {{Acting*}}, {{IsAnonymous}}, and fail-closed {{User*}} tokens cannot stay
            // literal when unresolved (e.g. `'{{IsAnonymous}}' <> '1'` or inline/unquoted
            // `Email LIKE '%{{UserEmail}}%' OR OwnerID = {{UserID}}`); fail closed to (1=0).
            if (
                options?.unresolvedBehavior === 'match-nothing' ||
                (options?.unresolvedBehavior !== 'legacy' &&
                    (unresolvedMatch[0].startsWith('{{Acting') ||
                        unresolvedMatch[0] === '{{IsAnonymous}}' ||
                        failClosedUnresolved))
            ) {
                // Fail closed AND diagnosably: '' substitution is only safe for equality shapes
                // (Col <> '' or LIKE '%%' match everything), so an unresolved token collapses
                // the ENTIRE filter to a predicate that matches nothing regardless of operators.
                if (options?.unresolvedBehavior === 'match-nothing' || failClosedUnresolved) {
                    LogError('Row filter has unresolved token after markup — resolving filter to (1=0): ' + unresolvedMatch[0] + ' in filter: ' + rawFilterText);
                }
                return '(1=0)';
            }
            LogError('RLS filter has unresolved token after markup: ' + unresolvedMatch[0] + ' in filter: ' + rawFilterText);
        }
        return ret;
    }

    /**
     * {@link MarkupFilterText} with the user's values bound as query parameters where that cannot
     * change the filter's meaning (#5713): a token that is a whole quoted literal on its own
     * (`'{{UserID}}'`, `N'{{UserEmail}}'`, `'{{ScopeResourceID}}'`, a scalar `'{{Acting…}}'`) is
     * replaced, quotes included, by the placeholder `binder` returns. Every other placement (inside a
     * `LIKE` pattern, unquoted, the `{{ActingCompanyIDs}}` list) keeps literal text, escaped as in
     * {@link MarkupFilterText}. Unresolved tokens are handled exactly as there, and a filter that
     * resolves to `(1=0)` binds nothing.
     *
     * The text is the same for every user whose tokens resolve, so SQL Server compiles one plan per
     * query shape instead of one per user. Placeholders follow the order tokens appear in, so the
     * same filters always produce the same text.
     */
    public MarkupFilterParameterized(user: UserInfo, binder: RowFilterParameterBinder, options?: MarkupFilterOptions): string {
        const literal = this.MarkupFilterText(user, options);
        if (!user || literal === '(1=0)') {
            return literal;
        }
        const rawFilterText = options?.platform ? this.GetPlatformFilterText(options.platform) : this.FilterText;
        const allowBracketIdentifiers = RowLevelSecurityFilterInfo.allowsBracketIdentifiers(options?.platform);
        return this.substituteTokens(
            this.bindWholeLiteralTokens(rawFilterText, user, binder, allowBracketIdentifiers),
            user,
            allowBracketIdentifiers
        );
    }

    /** Substitutes every token the user resolves as escaped literal text; unresolved tokens are left in place. */
    private substituteTokens(text: string, user: UserInfo, allowBracketIdentifiers = true): string {
        let ret = text
        if (user) {
            // Unified empty-identity rule (shared with database-native RLS NULLIF(..., '')):
            // walk SQL literals/comments/identifiers first so ONLY standalone whole-literal
            // `'{{Token}}'` / `N'{{Token}}'` tokens with an empty resolved value become SQL NULL
            // (never breaking out of embedded escaped quotes inside larger string literals).
            ret = this.replaceEmptyWholeLiteralTokensWithNull(ret, user, allowBracketIdentifiers);
            if (this.isFailClosedUser(user)) {
                // Fail-closed anonymous / blank-ID users produce EMPTY_RLS_SESSION_STAMP on DB RLS;
                // never substitute User* (e.g. SHARED_ANONYMOUS_USER_ID), SupportScope*, or Acting*
                // into any inline/unquoted position, and resolve scalar session tokens to ''.
                ret = ret.replace(/\{\{(?:ScopeResourceID|ScopeResourceType|SupportScopeUserID|SupportScopeConversationID|IsAnonymous)\}\}/g, () => '');
                return ret;
            }
            const keys = Object.keys(user)
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                const val = (user as unknown as Record<string, unknown>)[key]
                // `val != null` deliberately excludes BOTH null and undefined. The old
                // `val !== null` guard let `undefined` through, substituting the literal
                // string "undefined" — which made negation-shaped filters
                // (Col <> '{{UserX}}') match every row. Undefined is unresolved, period.
                if (val != null && typeof val !== 'object') {
                    const strVal = String(val);
                    if (strVal.length === 0) {
                        ret = ret.replace(new RegExp(`\\{\\{User${key}\\}\\}`, 'g'), () => '');
                    } else {
                        // Escape embedded quotes in the substituted value: a user-sourced value
                        // containing an apostrophe must not break (or rewrite) the predicate —
                        // the same defect class as the tenant-header injection, in the engine
                        // every RLS filter depends on.
                        const escaped = strVal.replace(/'/g, "''");
                        // ...and pass it as a replacement FUNCTION, so `$&`/`` $` ``/`$'`/`$$`
                        // inside the value are data rather than splice directives. A string
                        // replacement here rewrote the predicate the quote-escaping above is
                        // there to protect. See issue #3171.
                        ret = ret.replace(new RegExp(`{{User${key}}}`, 'g'), () => escaped)
                    }
                }
            }
            // Per-session magic-link resource scope (with AnonymousVisitorID fallback when
            // IsMagicLinkAnonymous === true, matching BuildRLSSessionStamp). Whole-literal empty
            // scopes already became SQL NULL above; any remaining inline occurrences become ''.
            const scope = user.MagicLinkScope;
            const rawScopeID = ResolveRLSScopeResourceID(user) ?? '';
            const rawScopeType = scope?.ResourceType ?? '';
            if (rawScopeID.length === 0) {
                ret = ret.replace(/\{\{ScopeResourceID\}\}/g, () => '');
            } else {
                const scopeID = rawScopeID.replace(/'/g, "''");
                ret = ret.replace(/\{\{ScopeResourceID\}\}/g, () => scopeID);
            }
            if (rawScopeType.length === 0) {
                ret = ret.replace(/\{\{ScopeResourceType\}\}/g, () => '');
            } else {
                const scopeType = rawScopeType.replace(/'/g, "''");
                ret = ret.replace(/\{\{ScopeResourceType\}\}/g, () => scopeType);
            }

            // Dedicated audited Support & Compliance scope (W3). Whole-literal empty scopes
            // already became SQL NULL above; remaining inline occurrences become ''.
            const supportScope = user.SupportAccessScope;
            const rawSupportUserID = supportScope?.UserID ?? '';
            const rawSupportConvID = supportScope?.ConversationID ?? '';
            if (rawSupportUserID.length === 0) {
                ret = ret.replace(/\{\{SupportScopeUserID\}\}/g, () => '');
            } else {
                const supportUserID = rawSupportUserID.replace(/'/g, "''");
                ret = ret.replace(/\{\{SupportScopeUserID\}\}/g, () => supportUserID);
            }
            if (rawSupportConvID.length === 0) {
                ret = ret.replace(/\{\{SupportScopeConversationID\}\}/g, () => '');
            } else {
                const supportConvID = rawSupportConvID.replace(/'/g, "''");
                ret = ret.replace(/\{\{SupportScopeConversationID\}\}/g, () => supportConvID);
            }

            const isAnonymousVal = this.scalarTokenValue('IsAnonymous', user) ?? '';
            ret = ret.replace(/\{\{IsAnonymous\}\}/g, () => isAnonymousVal);

            ret = this.resolveActingTokens(ret, user);
        }
        return ret;
    }

    /**
     * Walks SQL string literals, quoted identifiers, and comments to replace standalone
     * `'{{Token}}'` / `N'{{Token}}'` literals whose resolved scalar value is `''` with SQL `NULL`.
     * Because it respects SQL string quoting (`''`), tokens inside larger string literals
     * (e.g. `Notes LIKE '%''{{ScopeResourceID}}''%'`) are untouched and cannot cause string breakout.
     */
    private replaceEmptyWholeLiteralTokensWithNull(text: string, user: UserInfo, allowBracketIdentifiers: boolean): string {
        let out = '';
        let i = 0;
        while (i < text.length) {
            const ch = text[i];
            const skipTo = RowLevelSecurityFilterInfo.endOfNonLiteralSpan(text, i, allowBracketIdentifiers);
            if (skipTo > i) {
                out += text.slice(i, skipTo);
                i = skipTo;
                continue;
            }
            if (ch !== "'") {
                out += ch;
                i++;
                continue;
            }
            let end = i + 1;
            while (end < text.length) {
                if (text[end] === "'" && text[end + 1] === "'") {
                    end += 2;
                } else if (text[end] === "'") {
                    break;
                } else {
                    end++;
                }
            }
            const literal = text.slice(i, end + 1);
            const tokenMatch = /^'\{\{(\w+)\}\}'$/.exec(literal);
            const value = tokenMatch ? this.scalarTokenValue(tokenMatch[1], user) : undefined;
            if (tokenMatch && value === '') {
                if (/[Nn]$/.test(out) && !/[\w@#$]$/.test(out.slice(0, -1))) {
                    out = out.slice(0, -1);
                }
                out += 'NULL';
            } else {
                out += literal;
            }
            i = end + 1;
        }
        return out;
    }

    private static allowsBracketIdentifiers(platform?: DatabasePlatform): boolean {
        if (!platform) {
            return true;
        }
        return GetDialect(platform).Lexical.IdentifierQuotes.some(q => q.Open === '[');
    }

    private isFailClosedUser(user: UserInfo): boolean {
        return IsUnscopedAnonymousMagicLinkUser(user);
    }

    /**
     * The value a scalar token resolves to for `user`, unescaped, or undefined when it does not
     * resolve (or is the list token, which stays literal). Same rules as {@link substituteTokens}.
     */
    private scalarTokenValue(token: string, user: UserInfo): string | undefined {
        if (this.isFailClosedUser(user)) {
            if (token === 'ActingOrganizationID' || token === 'ActingPersonID' || token === 'ActingScopeID') {
                return undefined;
            }
            if (
                token === 'ScopeResourceID' ||
                token === 'ScopeResourceType' ||
                token === 'SupportScopeUserID' ||
                token === 'SupportScopeConversationID' ||
                token === 'IsAnonymous'
            ) {
                return '';
            }
            if (token.startsWith('User')) {
                const key = token.slice('User'.length);
                return Object.keys(user).includes(key) ? '' : undefined;
            }
            return undefined;
        }
        if (token === 'ScopeResourceID') {
            return ResolveRLSScopeResourceID(user) ?? '';
        }
        if (token === 'ScopeResourceType') {
            return user.MagicLinkScope?.ResourceType ?? '';
        }
        if (token === 'SupportScopeUserID') {
            return user.SupportAccessScope?.UserID ?? '';
        }
        if (token === 'SupportScopeConversationID') {
            return user.SupportAccessScope?.ConversationID ?? '';
        }
        if (token === 'ActingOrganizationID' || token === 'ActingPersonID' || token === 'ActingScopeID') {
            const value = user.APIKeyActingContext?.[token];
            return value != null && value.length > 0 ? value : undefined;
        }
        if (token === 'IsAnonymous') {
            if (!user.ID || user.ID.trim().length === 0) {
                return '';
            }
            return user.IsMagicLinkAnonymous || Boolean(user.WidgetGuestContext) ? '1' : '0';
        }
        if (token.startsWith('User')) {
            const key = token.slice('User'.length);
            if (!Object.keys(user).includes(key)) {
                return undefined;
            }
            const val = (user as unknown as Record<string, unknown>)[key];
            return val != null && typeof val !== 'object' ? String(val) : undefined;
        }
        return undefined;
    }

    /**
     * Replaces each string literal whose whole content is one resolvable scalar token with the
     * placeholder `binder` gives for its value. Walks the text the way the SQL parser does (string
     * literals with `''` escapes, `[...]` and `"..."` identifiers, `--` and block comments), so a
     * token is bound only where it is a complete literal.
     */
    private bindWholeLiteralTokens(
        text: string,
        user: UserInfo,
        binder: RowFilterParameterBinder,
        allowBracketIdentifiers = true
    ): string {
        let out = '';
        let i = 0;
        while (i < text.length) {
            const ch = text[i];
            const skipTo = RowLevelSecurityFilterInfo.endOfNonLiteralSpan(text, i, allowBracketIdentifiers);
            if (skipTo > i) {
                out += text.slice(i, skipTo);
                i = skipTo;
                continue;
            }
            if (ch !== "'") {
                out += ch;
                i++;
                continue;
            }
            let end = i + 1;
            while (end < text.length) {
                if (text[end] === "'" && text[end + 1] === "'") {
                    end += 2;
                } else if (text[end] === "'") {
                    break;
                } else {
                    end++;
                }
            }
            const literal = text.slice(i, end + 1);
            const tokenMatch = /^'\{\{(\w+)\}\}'$/.exec(literal);
            const value = tokenMatch ? this.scalarTokenValue(tokenMatch[1], user) : undefined;
            if (tokenMatch && value === '') {
                // Unified empty-identity rule: emit SQL NULL (not a bound empty string) so negation
                // predicates like `Email <> '{{UserEmail}}'` fail closed just like native RLS.
                if (/[Nn]$/.test(out) && !/[\w@#$]$/.test(out.slice(0, -1))) {
                    out = out.slice(0, -1);
                }
                out += 'NULL';
            } else {
                const placeholder = tokenMatch && value !== undefined ? binder.Bind(tokenMatch[1], value) : null;
                if (placeholder !== null) {
                    // An N'' prefix belongs to the literal being replaced.
                    if (/[Nn]$/.test(out) && !/[\w@#$]$/.test(out.slice(0, -1))) {
                        out = out.slice(0, -1);
                    }
                    out += placeholder;
                } else {
                    out += literal;
                }
            }
            i = end + 1;
        }
        return out;
    }

    /**
     * Where a bracketed or double-quoted identifier or a comment starting at `i` ends; `i` when none
     * starts there. Inside an identifier a doubled closing character (`]]`, `""`) is an escaped
     * character of the name, not its end.
     */
    private static endOfNonLiteralSpan(text: string, i: number, allowBracketIdentifiers = true): number {
        const ch = text[i];
        if ((ch === '[' && allowBracketIdentifiers) || ch === '"') {
            const closeChar = ch === '[' ? ']' : '"';
            let close = text.indexOf(closeChar, i + 1);
            while (close >= 0 && text[close + 1] === closeChar) {
                close = text.indexOf(closeChar, close + 2);
            }
            return close < 0 ? text.length : close + 1;
        }
        if (ch === '-' && text[i + 1] === '-') {
            const eol = text.indexOf('\n', i);
            return eol < 0 ? text.length : eol;
        }
        if (ch === '/' && text[i + 1] === '*') {
            const close = text.indexOf('*/', i + 2);
            return close < 0 ? text.length : close + 2;
        }
        return i;
    }

    /**
     * Resolves the `{{Acting*}}` token family from {@link UserInfo.APIKeyActingContext}.
     * Scalars substitute escaped; the list token renders as a canonical (sorted),
     * per-element-escaped, quoted list for use inside `IN (...)`. Sorting is not
     * cosmetic: the resolved clause participates in the RunView cache fingerprint,
     * so the same set must always produce the same clause bytes (INV-2). An absent
     * context or empty list leaves tokens unresolved, which the caller's
     * unresolved-token handling turns into a match-nothing filter for key filters.
     */
    private resolveActingTokens(text: string, user: UserInfo): string {
        const acting = user.APIKeyActingContext;
        let ret = text;
        const scalars: Array<[string, string | undefined]> = [
            ['ActingOrganizationID', acting?.ActingOrganizationID],
            ['ActingPersonID', acting?.ActingPersonID],
            ['ActingScopeID', acting?.ActingScopeID],
        ];
        for (const [token, value] of scalars) {
            if (value != null && value.length > 0) {
                // Replacement function — see the note in MarkupFilterText (#3171).
                const escaped = value.replace(/'/g, "''");
                ret = ret.replace(new RegExp(`\\{\\{${token}\\}\\}`, 'g'), () => escaped);
            }
        }
        const companies = acting?.ActingCompanyIDs;
        if (companies && companies.length > 0) {
            const rendered = [...companies]
                .sort()
                .map(c => `'${c.replace(/'/g, "''")}'`)
                .join(',');
            ret = ret.replace(/\{\{ActingCompanyIDs\}\}/g, () => rendered);
        }
        return ret;
    }
}

/**
 * Receives the values {@link RowLevelSecurityFilterInfo.MarkupFilterParameterized} binds instead of
 * writing them into the SQL text. The data provider implements it: it chooses the placeholder form
 * its driver binds and keeps the parameter list it passes with the statement.
 */
export interface RowFilterParameterBinder {
    /**
     * Records one occurrence of `token` with `value` and returns the placeholder to write in its
     * place, or null to keep the value as literal text (for example a value the parameter type
     * cannot hold).
     */
    Bind(token: string, value: string): string | null;
}

/**
 * Options for {@link RowLevelSecurityFilterInfo.MarkupFilterText}.
 */
export interface MarkupFilterOptions {
    /**
     * How an unresolved token is handled after markup:
     * - `'legacy'` (default): log the error and return the text with the token in
     *   place — the resulting SQL fails to match/parse, which is fail-closed but
     *   produces an unexplainable result. Role-RLS behavior, unchanged.
     * - `'match-nothing'`: the entire filter resolves to `(1=0)` — required for
     *   API-key row filters, where an unresolved token must deny regardless of the
     *   expression's operator shapes.
     */
    unresolvedBehavior?: 'legacy' | 'match-nothing';
    /**
     * Optional target database platform (`'sqlserver'` | `'postgresql'`).
     * When provided, resolves `PlatformVariants.FilterText[platform]` via
     * {@link RowLevelSecurityFilterInfo.GetPlatformFilterText} before token substitution,
     * falling back to base `FilterText` when no platform variant is defined.
     */
    platform?: DatabasePlatform;
}

/**
 * Stores the fundamental permissions and access rights that can be granted to users and roles throughout the system.
 */
export class AuthorizationInfo extends BaseInfo {
    /**
     * Unique identifier for the authorization
     */
    ID: string = null
    
    /**
     * The unique identifier for the parent authorization, if applicable
     */
    ParentID: string = null
    
    /**
     * Name of the authorization
     */
    Name: string = null
    
    /**
     * Indicates whether this authorization is currently active and can be granted to users or roles
     */
    IsActive: boolean = null
    
    /**
     * When set to 1, Audit Log records are created whenever this authorization is invoked for a user
     */
    UseAuditLog: boolean = null

    /**
     * Description of the authorization
     */
    Description: string = null
    
    /**
     * Timestamp when the authorization was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the authorization was last updated
     */
    __mj_UpdatedAt: Date = null

    // virtual fields from base view
    /**
     * Name of the parent authorization
     */
    Parent: string

    /**
     * Returns the role assignments for this authorization.
     *
     * **Lazy resolution** — filters the owning provider's `AuthorizationRoles` collection
     * (see {@link BaseInfo.OwningProvider}; the global provider only when there is no owner) on
     * every call, like `QueryInfo.Permissions` filters `QueryPermissions`.  No result caching is applied because
     * `AuthorizationRoleInfo` objects are lightweight and the collection is small.
     */
    public get Roles(): AuthorizationRoleInfo[] {
        return MetadataProviderFor(this)?.AuthorizationRoles?.filter(
            ar => UUIDsEqual(ar.AuthorizationID, this.ID)
        ) ?? [];
    }

    /**
     * @param initData - Raw data row from the metadata dataset / database view.
     *   `copyInitData` maps this into the typed properties (ID, Name, ParentID, etc.).
     * @param md - The provider that owns this metadata (the universal
     *   `new m.class(dataRow, metadataProvider)` convention used by
     *   `MetadataFromSimpleObjectWithoutUser`); {@link Roles} resolves through it.
     */
    constructor (initData: any = null, md?: IMetadataProvider) {
        super()
        this.SetOwningProvider(md)
        this.copyInitData(initData)
    }

    /**
     * Determines if a given user can execute actions under this authorization based on their roles.
     *
     * Evaluation rules (fixed in Phase 2b):
     * - Match by `AuthorizationRoleInfo.RoleID` (the FK to Roles), not the authorization-role PK.
     * - Honour the `Type` column: any matching Deny row wins; without a Deny, at least one Allow is required.
     *
     * @param {UserInfo} user - The user to check for execution rights.
     * @returns {boolean} True if the user has a matching Allow role and no matching Deny role; false otherwise.
     */
    public UserCanExecute(user: UserInfo): boolean {
        if (!this.IsActive || !user || !user.UserRoles) return false;
        let hasAllow = false;
        for (const userRole of user.UserRoles) {
            const matchingAuthRoles = this.Roles.filter(r => UUIDsEqual(r.RoleID, userRole.RoleID));
            for (const ar of matchingAuthRoles) {
                if (ar.AuthorizationType() === AuthorizationRoleType.Deny) return false; // Deny wins globally
                if (ar.AuthorizationType() === AuthorizationRoleType.Allow) hasAllow = true;
            }
        }
        return hasAllow;
    }

    /**
     * Determines if a given role can execute actions under this authorization.
     *
     * Phase 2b also honours Deny semantics for consistency with {@link UserCanExecute}.
     *
     * @param {RoleInfo} role - The role to check for execution rights.
     * @returns {boolean} True if an Allow authorization-role exists for this role and no Deny does.
     */
    public RoleCanExecute(role: RoleInfo): boolean {
        if (!this.IsActive) return false;
        const matchingAuthRoles = this.Roles.filter(r => UUIDsEqual(r.RoleID, role.ID));
        if (matchingAuthRoles.length === 0) return false;
        let hasAllow = false;
        for (const ar of matchingAuthRoles) {
            if (ar.AuthorizationType() === AuthorizationRoleType.Deny) return false;
            if (ar.AuthorizationType() === AuthorizationRoleType.Allow) hasAllow = true;
        }
        return hasAllow;
    }
}

export const AuthorizationRoleType = {
    Allow: 'Allow',
    Deny: 'Deny',
} as const;

export type AuthorizationRoleType = typeof AuthorizationRoleType[keyof typeof AuthorizationRoleType];


/**
 * Links authorizations to roles, defining which permissions are granted to users assigned to specific roles in the system.
 */
export class AuthorizationRoleInfo extends BaseInfo {
    /**
     * Unique identifier for the authorization-role mapping
     */
    ID: string = null
    
    /**
     * Foreign key reference to the Authorizations table
     */
    AuthorizationID: string = null
    
    /**
     * Foreign key reference to the Roles table
     */
    RoleID: string = null
    
    /**
     * Specifies whether this authorization is granted to ('Allow') or explicitly denied ('Deny') for the role. Deny overrides Allow from all other roles a user may be part of
     */
    Type: string = null
    
    /**
     * Timestamp when the authorization-role mapping was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the authorization-role mapping was last updated
     */
    __mj_UpdatedAt: Date = null

    // virtual fields from base view
    /**
     * Name of the authorization
     */
    Authorization: string
    
    /**
     * Name of the role
     */
    Role: string

    private _roleInfo: RoleInfo = null
    public get RoleInfo(): RoleInfo {
        return this._roleInfo
    }

    public AuthorizationType(): AuthorizationRoleType {
        return this.Type.trim().toLowerCase() === 'allow' ? AuthorizationRoleType.Allow : AuthorizationRoleType.Deny
    }

    SetRole(role: RoleInfo) {
        this._roleInfo = role
    }

    /** @deprecated Use {@link SetRole}. */
    _setRole(role: RoleInfo) {
        return this.SetRole(role);
    }

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}


/**
 * Defines the types of events that can be recorded in the audit log, enabling categorization and filtering of system activities.
 */
export class AuditLogTypeInfo extends BaseInfo {
    /**
     * Unique identifier for the audit log type
     */
    ID: string = null
    
    /**
     * Foreign key reference to the parent Audit Log Type
     */
    ParentID: string = null
    
    /**
     * Name of the audit log type
     */
    Name: string = null
    
    /**
     * Description of the audit log type
     */
    Description: string = null
    
    /**
     * Name of the associated authorization
     */
    AuthorizationName: string = null
    
    /**
     * Timestamp when the audit log type was created
     */
    __mj_CreatedAt: Date = null
    
    /**
     * Timestamp when the audit log type was last updated
     */
    __mj_UpdatedAt: Date = null

    // virtual fields from base view
    /**
     * Name of the parent audit log type
     */
    Parent: string

    constructor (initData: any) {
        super();
        this.copyInitData(initData);
    }
}