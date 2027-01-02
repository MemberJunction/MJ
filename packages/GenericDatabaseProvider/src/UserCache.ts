import {
    BaseEntity, CacheCategory, CacheChangedEvent, LocalCacheManager, LogError, LogStatusEx, LogWarning,
    RLSSessionContext, UserInfo, WellKnownUserSource,
    type BaseEntityEvent, type DatabaseProviderBase, type ILocalStorageProvider, type PostCommitToken,
} from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, GroupByUUID, MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { IsSystemUser, SystemUserID } from './systemUser.js';
import { UserCacheIndex, UserEmailKey, UserIDKey } from './userCacheIndex.js';
import { UserReadOrder } from './userReadOrder.js';
import {
    ChangedUserIDsFromEvent, FormatUsersChangedMessage, IsUserIDShape, ParseUsersChangedMessage, PendingUserChanges,
    USER_CACHE_CHANGED_CHANNEL, type PendingUserChangeBatch,
} from './userCacheChanges.js';

/** Options for {@link UserCache.FindUser}. */
export interface FindUserOptions {
    /**
     * Read the database even when the same lookup missed within {@link UserCache.MissRetryIntervalMs}.
     * For a caller about to CREATE the user on a miss: a user created on another server inside that
     * window would otherwise be created a second time.
     */
    IgnoreRecentMiss?: boolean;
    /**
     * Reject when the database read fails (throws or resolves to `undefined`) instead of returning
     * `undefined`, and do not record a remembered miss. Use on paths (such as invite redemption)
     * that must fail closed rather than treating a transient read failure as an absent user.
     */
    ReportReadErrors?: boolean;
}

/** What the live array held when a full reload began reading. */
interface ReloadSnapshot {
    Array: UserInfo[];
    Members: Set<UserInfo>;
}

/**
 * Shape of a single row returned from `vwUsers`. Only `ID` is read directly here — the rest of the
 * columns are handed to `UserInfo` verbatim, which maps them onto its own strongly-typed properties.
 */
type UserRow = Record<string, unknown> & { ID: string };

/**
 * Shape of a single row returned from `vwUserRoles`. Only `UserID` is read directly here.
 */
type UserRoleRow = Record<string, unknown> & { UserID: string };

/**
 * What the database reports for the two views this cache is built from, and for the role
 * definitions whose names those views carry. The role-definition fields are kept apart: they say
 * nothing about how many entries the cache holds, so only {@link UserCache.stampsMatch} compares them.
 */
interface UserDatabaseStamp {
    UserCount: number;
    /** Rows in `vwUserRoles`: the role assignments the cache holds, summed over its users. */
    RoleCount: number;
    /** Newest `__mj_UpdatedAt` of `vwUsers` and `vwUserRoles`: the staleness watermark. */
    MaxUpdatedAt: string;
    /** Rows in `vwRoles`. */
    RoleDefCount: number;
    /** Newest `__mj_UpdatedAt` of `vwRoles`. A rename moves it without touching either view above. */
    RoleDefMaxUpdatedAt: string;
}

/** What the delta read of the staleness check found. */
interface ChangedSinceResult {
    /** Users whose user or role-assignment rows changed. */
    UserIDs: string[];
    /** Whether a role definition changed: its name may be on any number of users. */
    RoleDefinitionsChanged: boolean;
}

/**
 * Key this cache writes to the shared store to tell other processes that users changed. It lives in
 * the default category, which MJAPI publishes as a key-only notice (see `MJServer/src/sharedCache.ts`),
 * so a change costs one small message per server rather than a payload.
 */
export const USER_CACHE_STAMP_KEY = '__MJ_UserCache_Stamp__';

/** The entities this cache is built from; a save or delete of either makes it stale. */
const USERS_ENTITY = 'MJ: Users';
const USER_ROLES_ENTITY = 'MJ: User Roles';
const USER_ENTITY_NAMES: ReadonlySet<string> = new Set([USERS_ENTITY.toLowerCase(), USER_ROLES_ENTITY.toLowerCase()]);
/**
 * Role definitions. Each cached role assignment carries its role's name (`UserRoles[].Role`), so a
 * renamed or deleted role makes the cache stale for every holder. Roles are renamed rarely, by an
 * administrator, and a common role has more holders than {@link UserCache.MaxUsersPerPartialRefresh},
 * so such a change reloads every user rather than naming them.
 */
const ROLES_ENTITY = 'MJ: Roles';

/**
 * Compacts `items` in place, moving kept items forward with read/write cursors and truncating
 * `items.length` once when anything was removed. Returns `true` when at least one item was dropped.
 */
function compactInPlace<T>(items: T[], keep: (item: T, index: number) => boolean): boolean {
    let write = 0;
    for (let read = 0; read < items.length; read++) {
        const item = items[read];
        if (keep(item, read)) {
            items[write++] = item;
        }
    }
    if (write < items.length) {
        items.length = write;
        return true;
    }
    return false;
}

/**
 * Server-side cache of users and their roles, shared by every consumer in the process.
 *
 * Dialect-neutral: {@link UserCache.Refresh} takes a {@link DatabaseProviderBase} and reads through
 * `ExecuteSQL` / `QuoteSchemaAndView`, so SQL Server and PostgreSQL share one implementation.
 *
 * It keeps itself current by four independent routes, because each can be bypassed by the next:
 *
 * 1. **Local writes** — on `MJ: Users` / `MJ: User Roles` save and delete events it reloads the
 *    users the event names ({@link RefreshUsers}), or every user when it cannot name them all, so
 *    the process making the change does not have to remember to.
 * 2. **Other processes** — a local write's user IDs go out on `USER_CACHE_CHANGED_CHANNEL`, and
 *    peers reload those users. A change that names no user, a store without a channel, or a
 *    message no peer received stamps {@link USER_CACHE_STAMP_KEY} instead (and, while
 *    {@link AlsoWriteStamp} is on, in addition); a peer answers the stamp with the delta check
 *    below. Clearing the shared cache (`mj sync push`, `mj codegen`, `mj migrate`) reloads every
 *    user.
 * 3. **Writers that bypass both** (raw SQL, another application, a lost notice) —
 *    {@link RefreshIfChangedInDatabase} compares two counts and a timestamp against the database,
 *    and on a difference reloads the users whose rows changed since its watermark. MJAPI runs it on
 *    `cacheSettings.userCacheCheckIntervalSeconds`.
 * 4. **A miss is not a negative fact** — {@link FindUser} falls back to an authoritative single-row
 *    read, so a user this process has not heard about is looked up rather than denied.
 *
 * Keyed lookups ({@link UsersByEmail}, {@link UserByID}) trust misses whenever the index matches
 * the array reference, length, and version, so code that overwrites {@link Users} slots or
 * splices entries must call {@link NoteUserReplaced} or {@link NoteUsersChanged} (appending with
 * `push` changes the length and needs no notice).
 *
 * Extends `BaseSingleton` so bundler duplication cannot produce a second instance. The class NAME is
 * load-bearing: `BaseSingleton` keys its global store on the constructor name, so renaming it hands
 * every existing holder a second, empty instance.
 */
export class UserCache extends BaseSingleton<UserCache> {
    /**
     * Defaults to an empty array so that a `Refresh` that never ran — or one that failed and was
     * swallowed into `LogError` below — yields an empty cache rather than a `TypeError` off
     * `.find()`. Callers already treat a missing system user as `undefined`.
     */
    private _users: UserInfo[] = [];

    /** The provider the last {@link Refresh} read through; every self-refresh reuses it. */
    private _provider: DatabaseProviderBase | null = null;

    /** Event subscriptions are made once per process. */
    private _wired: boolean = false;
    private _unsubscribeCacheEvents: (() => void) | null = null;

    private _refreshTimer: ReturnType<typeof setTimeout> | null = null;
    /** Consecutive windows the pending reload has waited for an open transaction. */
    private _transactionWaits: number = 0;
    /**
     * The providers that raised the pending changes, so the reload waits for THEIR transactions.
     * MJServer builds a provider per request, and a resolver's save runs on that one — not on the
     * process-wide provider this cache reads through, whose depth is always 0. Waiting on the
     * wrong provider is the same as not waiting at all.
     */
    private readonly _pendingWriters = new Set<DatabaseProviderBase>();
    /**
     * What the pending reload must do: the users to reload, the changes of OUR OWN to announce, and
     * whether a stamp notice asked for the database check. Local events, peer messages and stamp
     * notices all land here, and one timer run takes them together. Whether a change is ours is
     * recorded per change, so a peer notice landing inside the debounce window (which the
     * transaction wait stretches to seconds) cannot demote a local write to "someone else's change".
     */
    private readonly _pending = new PendingUserChanges();
    /** The delay before retrying a run that failed; 0 until one fails. See {@link MaxAnnounceRetryDelayMs}. */
    private _retryDelayMs: number = 0;
    /** Why the next full reload runs, for its log line. */
    private _fullReloadReason: string | undefined = undefined;
    /** Subscription to the global entity events, so {@link Dispose} can end it. */
    private _entityEventSubscription: { unsubscribe(): void } | null = null;
    /** Whether a subscription to {@link USER_CACHE_CHANGED_CHANNEL} is held or being made. */
    private _userChangesSubscribed: boolean = false;
    /** Ends the channel subscription; set once the store confirmed it. */
    private _unsubscribeUserChanges: (() => void) | null = null;
    /** Bumped by {@link Dispose}, so a subscribe that settles afterwards is undone rather than kept. */
    private _subscriptionGeneration: number = 0;
    private _stalenessTimer: ReturnType<typeof setInterval> | null = null;
    /** The periodic full reload. See {@link scheduleAutoRefresh}. */
    private _autoRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * The reload interval the host configured, kept so that a later `Refresh(provider)` without one
     * — the authentication miss path, the roles/users sync — re-arms the same schedule instead of
     * silently ending it.
     */
    private _autoRefreshIntervalMs: number | undefined = undefined;
    /** In-flight reload, so a burst of events costs one database read. */
    private _refreshInFlight: Promise<void> | null = null;
    /**
     * Set once the in-flight full reload has issued its user read. Before that, a change already
     * committed is still in its snapshot, so a request for a fresh read can join it; after, it cannot.
     */
    private _fullReadIssued: boolean = false;
    /** The one full reload queued behind the in-flight one ({@link requestFreshFullReload}); later requests share it. */
    private _trailingFullReload: Promise<void> | null = null;
    /**
     * The per-user reads and applies, one after another ({@link serializePerUserReload}). Never
     * rejects. A full reload waits for it before reading; it never waits for a full reload.
     */
    private _perUserReloads: Promise<void> = Promise.resolve();
    /** What the database reported at the last reload; the staleness check compares against it. */
    private _lastStamp: UserDatabaseStamp | null = null;
    /** Lookups that missed both the cache and the database recently, so a retry storm cannot form. */
    private readonly _recentMisses = new Map<string, number>();
    /** Set when the pending reload stopped waiting for an open transaction; read by the run it lets through. */
    private _transactionWaitGaveUp: boolean = false;
    /**
     * Users reloaded while their writer's transaction was still open (the wait gave up). The write
     * may commit later, so they are re-read once, after every writer in {@link _timedOutWriters}
     * has settled ({@link renoteDeferredUsers}).
     */
    private readonly _deferredAfterTimeout = new Set<string>();
    /** Users being re-read from {@link _deferredAfterTimeout}; if that wait gives up too, they are dropped. */
    private readonly _retriedAfterTimeout = new Set<string>();
    /** A full reload let through by a wait that gave up; rerun once, like {@link _deferredAfterTimeout}. */
    private _fullReloadDeferredAfterTimeout: boolean = false;
    /** Set while the deferred full reload is being rerun; if that wait gives up too, it is dropped. */
    private _fullReloadRetriedAfterTimeout: boolean = false;
    /**
     * The writers whose transactions the wait gave up on. The deferred re-read waits for all of them
     * to settle, so it is not spent while the write is still uncommitted. Reading a depth costs no SQL.
     */
    private readonly _timedOutWriters = new Set<DatabaseProviderBase>();
    /** Polls {@link _timedOutWriters} (no SQL) and runs the deferred re-read once they settle. */
    private _deferredRetryTimer: ReturnType<typeof setTimeout> | null = null;
    /** When the last successful full reload started reading (epoch ms); undefined before the first. */
    private _lastFullReloadAt: number | undefined = undefined;
    /** The staleness tick's interval, which also bounds the reconcile's random offset. */
    private _stalenessIntervalMs: number = 0;
    /** The periodic full reload riding the staleness tick ({@link reconcileDue}); 0 = off. */
    private _reconcileIntervalMs: number = 0;
    /** Fraction of one staleness interval added to the reconcile interval, drawn once so replicas spread out. */
    private readonly _reconcileOffsetFraction: number = Math.random();
    /**
     * Fires the reconcile at its own due time ({@link scheduleReconcile}). The staleness tick alone would
     * round every offset shorter than one tick up to the same tick, so replicas started together would
     * all reload at once; the tick still checks {@link reconcileDue} as the retry after a failed run.
     */
    private _reconcileTimer: ReturnType<typeof setTimeout> | null = null;

    /** Keyed hint index over {@link _users} and change counter incremented on non-append mutations. */
    private readonly _index = new UserCacheIndex();
    private _usersVersion: number = 0;
    /**
     * Which read last applied each user. Lookups, per-user reloads and full reloads overlap; an
     * apply happens only when its read started after the one that last applied that user.
     */
    private readonly _readOrder = new UserReadOrder();

    /** How long a burst of user changes is collected before one reload runs. */
    public static ChangeDebounceMs: number = 250;

    /**
     * Upper bound of the random extra delay before reloading after another server's notice, so a
     * fleet does not query the database in lockstep.
     */
    public static PeerNoticeJitterMs: number = 500;

    /** How long {@link FindUser} remembers that a lookup found nothing, before it asks again. */
    public static MissRetryIntervalMs: number = 5000;

    /** How long to wait before re-checking whether the writing transaction has settled. */
    public static TransactionWaitMs: number = 250;

    /**
     * How many {@link TransactionWaitMs} windows a pending reload waits for an open transaction
     * before giving up. At the defaults that is 15 s; a unit of work still open after that is
     * stuck, and the periodic staleness check will catch whatever it eventually commits.
     */
    public static MaxTransactionWaits: number = 60;

    /**
     * How far before its watermark the staleness check reads changed rows: 15 s at the defaults.
     * `__mj_UpdatedAt` is stamped when a statement runs, not when it commits, so a row written
     * inside a transaction that commits after a check can carry a time older than that check's
     * watermark. The cache already waits up to this long for a transaction to settle. Reading the
     * overlap again is harmless: a reloaded user who did not change reloads to the same state.
     */
    public static StalenessLookbackMs: number = UserCache.MaxTransactionWaits * UserCache.TransactionWaitMs;

    /**
     * A change naming more users than this reloads every user instead: 200 IDs keep one
     * `ID IN (...)` read (and its roles read) far below every dialect's parameter and statement
     * limits, and past a few hundred users a full read is no longer much dearer than the list.
     */
    public static MaxUsersPerPartialRefresh: number = 200;

    /**
     * How long a per-user publish may wait on the message bus before the stamp is written instead:
     * 5 s. A publish waits for a disconnected Redis to come back rather than failing, and an
     * announcement that late is worth less than the stamp, which reaches peers through the
     * reconnect path.
     */
    public static UsersChangedPublishTimeoutMs: number = 5000;

    /**
     * Ceiling of the doubling delay before a failed reload-and-announce run is retried: 30 s, the
     * same ceiling as MJServer's `updateCacheWhenNotFoundDelay`. Long enough not to hammer a
     * database that is down, short enough that peers hear of the change well within a sign-in.
     */
    public static MaxAnnounceRetryDelayMs: number = 30000;

    /**
     * Whether a delivered per-user message is followed by the stamp as well. True on this line by
     * default, so instances that predate per-user messages still reload during a rolling upgrade.
     * MJServer sets it from `cacheSettings.userCacheLegacyStampNotice`; turn it off once every
     * instance runs this release. An instance that does understand the messages answers a stamp
     * with the delta check of {@link RefreshIfChangedInDatabase}, not a full reload.
     */
    public static AlsoWriteStamp: boolean = true;

    /**
     * How many passes a full reload makes over users that changed while it was reading, before it
     * hands what is left to the ordinary per-user reload: each pass re-reads only what changed
     * during the previous one, so 4 passes settle anything but a sustained stream of writes.
     */
    public static MaxReloadReconcileRounds: number = 4;

    /**
     * More changed users than this during one full read are not re-read before the swap
     * (25 reads of {@link MaxUsersPerPartialRefresh}); they are queued for the reload that follows.
     */
    public static MaxReloadReconcileIDs: number = 5000;

    /** Upper bound on remembered misses, so a probing attacker cannot grow the map without limit. */
    public static MaxRememberedMisses: number = 500;

    /**
     * Use UserCache.Instance to get the singleton instance.
     */
    public constructor() {
      super();
    }

    public get SYSTEM_USER_ID(): string {
      return SystemUserID;
    }

    /**
     * Returns the system user, or `undefined` when the cache has not been refreshed or the row is
     * absent — every caller already guards for that, and with `_users` defaulting to `[]` this can
     * no longer throw. The declared return type stays `UserInfo` because widening it to
     * `UserInfo | undefined` is a read-surface change, and Phase 1 of the provider refactor moves
     * this class without touching its read surface. The new home compiles under `strict`, hence the
     * explicit assertion where the old one silently inferred the same lie.
     */
    public GetSystemUser(): UserInfo {
      return this.UserByID(this.SYSTEM_USER_ID) as UserInfo;
    }

    /**
     * This method will refresh the cache with the latest data from the database, and subscribes this
     * process to the changes that make it stale (see the class comment).
     * @param provider - the configured database provider to read through. Works on any dialect —
     *                   the SQL is built with the provider's own quoting and core-schema name.
     * @param autoRefreshIntervalMS - optional; when set, the whole cache is also reloaded on this
     *                   interval. The subscriptions make that unnecessary for most hosts;
     *                   {@link StartStalenessChecks} is the cheaper periodic safety net. **Omit it to
     *                   keep whatever schedule an earlier call set** — `Refresh` is also called from
     *                   paths that know nothing about scheduling, and those must not end it. Pass `0`
     *                   to turn the schedule off.
     */
    public async Refresh(provider: DatabaseProviderBase, autoRefreshIntervalMS?: number): Promise<void> {
      this._provider = provider;
      this.wire();
      this.subscribeToUserChanges();
      if (autoRefreshIntervalMS !== undefined) {
        this._autoRefreshIntervalMs = autoRefreshIntervalMS;
      }
      try {
        await (this._refreshInFlight ?? this.startFullReload(provider, 'Refresh'));
      }
      catch (err) {
        LogError(err);
      }
      finally {
        this.scheduleAutoRefresh(provider, this._autoRefreshIntervalMs);
      }
    }

    /**
     * Replace the cached set with users the caller already materialized.
     *
     * The seam exists for callers that cannot take {@link Refresh}'s path — the PostgreSQL
     * bootstrap in `testing-cli` builds its `UserInfo[]` before there is a `DatabaseProviderBase`
     * to read through, so it holds users but has nothing to hand `Refresh`.
     *
     * Without this, that caller reached in and assigned the private field by string index:
     *
     *     (UserCache.Instance as unknown as Record<string, unknown>)['_users'] = userInfos;
     *
     * which type-checks forever and fails silently: rename `_users` and the cache is simply never
     * populated — no compile error, no exception, and the symptom ("no users") surfaces arbitrarily
     * far from the cause. A public method makes that rename a build error instead.
     *
     * Deliberately does NOT start the auto-refresh timer: the caller supplied this data, so there
     * is no provider to re-read it through. Use {@link Refresh} when there is one.
     */
    public SetUsers(users: UserInfo[]): void {
      this.setUserArray(users);
      this._recentMisses.clear();
    }

    /**
     * Inserts or replaces a single `UserInfo` in the cache while preserving the `Users` array
     * reference and updating the keyed index without a full rebuild.
     */
    public AddOrUpdateUser(user: UserInfo): void {
      const index = this.findIDSlot(user.ID);
      if (index >= 0) {
        this.replaceUserAt(index, user);
      } else {
        this.appendUser(user);
      }
      this._recentMisses.clear();
    }

    /**
     * Reads the users and user-roles base views through the provider and stitches each user's roles
     * onto it.
     *
     * **Why not `RunView`?** `DatabaseProviderBase` is an `IRunViewProvider`, so this could go
     * through the standard read path and inherit its shared-cache invalidation. It deliberately does
     * not, for three reasons:
     * 1. **Bootstrap.** Server-side `RunView` requires a `contextUser` and throws without one
     *    (`CheckUserReadPermissions`). This cache is what produces the system user MJAPI then passes
     *    to everything else, so at first load there is no `UserInfo` to read as.
     * 2. **It must be unfiltered.** `RunView` applies the reading user's entity permission, row-level
     *    security and field-level projection (`buildFieldSecuritySelectList`). This cache is
     *    process-global and answers "who is this?" for every request, so a set scoped to whichever
     *    user happened to bootstrap — or missing `Email` because a deployment denied that field to
     *    their role — would silently break identity for everyone else.
     * 3. **It would put the user table in the shared cache.** `MJ: Users` is cacheable, so a
     *    `RunView` load would publish every user row (names, emails, employee links) into Redis,
     *    where today nothing about users is stored.
     *
     * The freshness that `RunView` would have brought is provided instead by the subscriptions on
     * this class — see the class comment.
     * @param whereClause - optional predicate on `vwUsers` (already quoted and escaped), for
     *                      {@link FindUser}'s single-row read.
     */
    /**
     * Resolves an explicit System user stamp for shared-cache reads so lazy refreshes triggered
     * inside an end-user's HTTP request NEVER inherit that user's ambient RLS identity and poison
     * the process-global UserCache.
     */
    private async resolveSystemUserForCacheLoad(provider: DatabaseProviderBase): Promise<UserInfo> {
      const cached = this.GetSystemUser();
      if (cached) {
        return cached;
      }
      // On cold boot with native RLS session stamping enabled, resolve the System user's actual
      // assigned roles via WellKnownUserSource so role-based System exemption predicates succeed
      // on the very first UserCache load (IsSystemUser is never a DB bypass flag).
      const stampingEnabled = (provider as { EnableRLSSessionStamping?: boolean }).EnableRLSSessionStamping === true;
      if (stampingEnabled && WellKnownUserSource?.Instance) {
        const resolved = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (resolved) {
          return resolved;
        }
      }
      return new UserInfo(provider, {
        ID: SystemUserID,
        Email: 'system@memberjunction.org',
        Name: 'System',
        UserRoles: [],
      });
    }

    protected async LoadUsers(provider: DatabaseProviderBase, whereClause?: string): Promise<UserInfo[] | undefined> {
      const loaded = await this.loadUsersWithRoleCount(provider, whereClause);
      return loaded?.Users;
    }

    /**
     * Loads users and their roles together with the raw `vwUserRoles` row count so full reloads
     * can compare it against `UserDatabaseStamp.RoleCount` (which counts rows in `vwUserRoles`).
     */
    private async loadUsersWithRoleCount(
      provider: DatabaseProviderBase,
      whereClause?: string
    ): Promise<{ Users: UserInfo[]; RoleRowCount: number } | undefined> {
      const systemUser = await this.resolveSystemUserForCacheLoad(provider);
      return RLSSessionContext.Instance.RunWithUser(systemUser, async () => {
        const where = whereClause ? ` WHERE ${whereClause}` : '';
        const users = await provider.ExecuteSQL<UserRow>(
          `SELECT * FROM ${this.viewFor(provider, USERS_ENTITY, 'vwUsers')}${where}`,
          undefined,
          { description: 'UserCache.LoadUsers(vwUsers)', ignoreLogging: true },
          systemUser
        );
        if (!users) {
          return undefined;
        }
        // A single-user read must not scan the whole role table: FindUser runs this on every miss,
        // and a login attempt with an unknown address is a miss.
        const rolesWhere = whereClause ? this.rolesForUsersPredicate(provider, users) : '';
        const roles = rolesWhere === null
          ? []
          : await provider.ExecuteSQL<UserRoleRow>(
              `SELECT * FROM ${this.viewFor(provider, USER_ROLES_ENTITY, 'vwUserRoles')}${rolesWhere}`,
              undefined,
              { description: 'UserCache.LoadUsers(vwUserRoles)', ignoreLogging: true },
              systemUser
            );

        const roleRows = roles ?? [];
        const rolesByUser = GroupByUUID(roleRows, (role) => role.UserID);
        return {
          Users: users.map((user) => {
            user.UserRoles = rolesByUser.Get(user.ID) ?? [];
            return new UserInfo(provider, user);
          }),
          RoleRowCount: roleRows.length,
        };
      });
    }

    /**
     * ` WHERE UserID IN (…)` for the users just loaded, or null when there are none (no query at
     * all then). IDs come from the database, and are still shape-checked before interpolation.
     */
    private rolesForUsersPredicate(provider: DatabaseProviderBase, users: UserRow[]): string | null {
      const ids = users.map(u => String(u.ID)).filter(id => /^[0-9A-Fa-f-]{1,64}$/.test(id));
      if (ids.length === 0) {
        return null;
      }
      const list = ids.map(id => `'${EscapeSQLString(id)}'`).join(', ');
      return ` WHERE ${provider.QuoteIdentifier('UserID')} IN (${list})`;
    }

    /**
     * The quoted schema and base view for an entity, from metadata when it is loaded (a deployment
     * may point the entity at a different view), falling back to the core schema and the
     * conventional name — this cache is loaded during bootstrap, before metadata on some hosts.
     */
    private viewFor(provider: DatabaseProviderBase, entityName: string, defaultView: string): string {
      const entity = provider.Entities?.length ? provider.EntityByName(entityName) : undefined;
      return provider.QuoteSchemaAndView(entity?.SchemaName || provider.MJCoreSchemaName, entity?.BaseView || defaultView);
    }

    public static get Instance(): UserCache {
      return UserCache.getInstance<UserCache>();
    }

    /**
     * Live array of cached users. Code that overwrites `Users[i]` or splices the list must call
     * {@link NoteUserReplaced} or {@link NoteUsersChanged} so keyed lookups do not trust a stale
     * miss; appending with `push` needs no call because the length change is detected automatically.
     */
    public get Users(): UserInfo[] {
      return this._users;
    }

    static get Users(): UserInfo[] {
      return UserCache.Instance.Users;
    }

    /**
     * Convenience method to get a user by their name
     * @param name - name of the user
     * @param caseSensitive - optional, if true, the search will be case sensitive
     * @returns
     */
    public UserByName(name: string, caseSensitive: boolean = false): UserInfo | undefined {
      return UserCache.Users.find(u => {
        const comparisonItem = u.Name.trim();
        const item = name.trim();
        return caseSensitive ? comparisonItem === item : comparisonItem.toLowerCase() === item.toLowerCase();
      });
    }

    /**
     * Call after replacing or removing entries of {@link Users} in place (a push needs no call: the
     * length changes). Because keyed lookups trust misses while the index matches the array's
     * reference, length, and version, an unreported overwrite or splice leaves new entries invisible
     * until this call or a stale-slot check triggers a rebuild. After replacing ONE entry with the
     * same user, call {@link NoteUserReplaced} instead.
     */
    public NoteUsersChanged(): void {
      this._usersVersion++;
    }

    /**
     * Call after `Users[slot] = user` when `previous`, the entry that was in that slot, is the same
     * user (same ID). Corrects the index for that slot — an e-mail that changed moves from its old
     * key to its new one — instead of rebuilding it. Anything it cannot account for becomes
     * {@link NoteUsersChanged}.
     */
    public NoteUserReplaced(slot: number, previous: UserInfo | null | undefined): void {
      const users = this._users ?? [];
      if (!this._index.IsCurrentFor(users, this._usersVersion)) {
        return; // no current index to correct: the next lookup rebuilds it
      }
      if (!this._index.NoteReplaced(users, slot, previous)) {
        this.NoteUsersChanged();
      }
    }

    /**
     * IDs of cached users whose e-mail is blank or missing, in array order.
     */
    public get BlankEmailUserIDs(): readonly string[] {
      return this.syncedIndex().BlankEmailUserIDs;
    }

    /**
     * Every cached user whose e-mail equals `email` (trimmed, case-insensitive), deterministically
     * pre-sorted by `ID` (`a.ID.localeCompare(b.ID)`). Returns a new mutable copy. Trusts a miss
     * when the index is up to date; when slots are found, re-checks every indexed slot against the
     * live array and falls back to a scan if an unreported mutation made the index stale.
     */
    public UsersByEmail(email: string | null | undefined): UserInfo[] {
      const key = UserEmailKey(email);
      if (!key) {
        return [];
      }
      const users = this._users ?? [];
      const slots = this.syncedIndex().EmailSlots(key);
      if (!slots) {
        return [];
      }
      const hits: UserInfo[] = [];
      for (const i of slots) {
        const user = users[i];
        if (user && UserEmailKey(user.Email) === key) {
          hits.push(user);
        }
      }
      if (hits.length === slots.length) {
        if (hits.length > 1) {
          hits.sort((a, b) => a.ID.localeCompare(b.ID));
        }
        return hits;
      }
      const scanned = users.filter((u) => u && UserEmailKey(u.Email) === key);
      if (scanned.length > 1) {
        scanned.sort((a, b) => a.ID.localeCompare(b.ID));
      }
      this.NoteUsersChanged(); // the index disagreed with the array: rebuild on the next lookup
      return scanned;
    }

    /**
     * Returns the primary cached user matching `email` (case-insensitively, trimmed) in O(1),
     * using the deterministic ID-sorted order of {@link UsersByEmail}.
     */
    public UserByEmail(email: string | null | undefined): UserInfo | undefined {
      return this.UsersByEmail(email)[0];
    }

    /**
     * The first cached user with this ID, in array order (case-insensitive via {@link UUIDsEqual}).
     * Trusts a miss when the index is up to date; when a slot is found, re-checks it against the
     * live array and falls back to a scan when stale.
     */
    public UserByID(id: string | null | undefined): UserInfo | undefined {
      const key = UserIDKey(id);
      if (!key) {
        return undefined;
      }
      const users = this._users ?? [];
      const slot = this.syncedIndex().IDSlot(key);
      if (slot === undefined) {
        return undefined;
      }
      const user = users[slot];
      if (user && UserIDKey(user.ID) === key) {
        return user;
      }
      const scanned = users.find((u) => u && UUIDsEqual(u.ID, id));
      this.NoteUsersChanged();
      return scanned;
    }

    private syncedIndex(): UserCacheIndex {
      const users = this._users ?? [];
      this._index.Sync(users, this._usersVersion);
      return this._index;
    }

    private replaceUserAt(slot: number, user: UserInfo): void {
      const previous = this._users[slot];
      this._users[slot] = user;
      this.NoteUserReplaced(slot, previous);
    }

    private appendUser(user: UserInfo): void {
      this._users.push(user);
    }

    private setUserArray(users: UserInfo[]): void {
      this._users = users;
      this._usersVersion++;
    }

    /**
     * Removes entries where `keep` returns false in one pass, preserving array identity and
     * bumping the index version once if anything was dropped.
     */
    private compactUsers(keep: (user: UserInfo, slot: number) => boolean): void {
      if (compactInPlace(this._users, keep)) {
        this._usersVersion++;
      }
    }

    private findIDSlot(id: string): number {
      const key = UserIDKey(id);
      if (!key) {
        return -1;
      }
      const slot = this.syncedIndex().IDSlot(key);
      if (slot === undefined) {
        return -1;
      }
      const candidate = this._users[slot];
      if (candidate && UserIDKey(candidate.ID) === key) {
        return slot;
      }
      const scanned = this._users.findIndex((u) => UUIDsEqual(u.ID, id));
      this.NoteUsersChanged();
      return scanned;
    }

    // ────────────────────────────────────────────────────────────────────────────────────────────
    // Finding a user: a miss is a question for the database, not an answer
    // ────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Finds a user by ID or email. **Prefer this over `Users.find(...)` on any path that decides
     * whether a request is allowed.** A plain `find` renders "this process has not loaded that user"
     * as "that user does not exist", which is how a newly created account is rejected as invalid
     * until the server restarts.
     *
     * On a miss by ID, queries the database by `ID` (an index seek). On a miss by email, queries
     * `Email IN (...)` first so `UQ_User_Email` answers with an index seek on SQL Server (where
     * collation ignores case) and, on PostgreSQL (case-sensitive b-tree), seeks on both the trimmed
     * address as given and its lower-cased form — falling back to a `LOWER(Email)` scan only when
     * both miss. When the user is found, it is added to the cache so later lookups are free. A user
     * that the database does not have either is remembered as absent for {@link MissRetryIntervalMs},
     * so a bad credential cannot turn into a query per request.
     *
     * @param options - `IgnoreRecentMiss` reads the database even inside the remembered-miss window;
     *                  `ReportReadErrors` rejects instead of returning `undefined` when the database read fails.
     * @returns The user, or undefined when neither the cache nor the database has it.
     */
    public async FindUser(criteria: { ID?: string; Email?: string }, options?: FindUserOptions): Promise<UserInfo | undefined> {
      const cached = this.findCached(criteria);
      if (cached || !this._provider) {
        return cached;
      }
      const key = this.missKey(criteria);
      if (!key) {
        return undefined;
      }
      const lastMiss = this._recentMisses.get(key);
      if (!options?.IgnoreRecentMiss && lastMiss !== undefined && Date.now() - lastMiss < UserCache.MissRetryIntervalMs) {
        return undefined; // asked recently and the database did not have it either
      }
      try {
        // One number covers both reads: the fallback only runs when the indexed read found nothing.
        const readSeq = this._readOrder.BeginRead();
        const indexedWhere = this.indexedEmailWhere(this._provider, criteria);
        const byIndex = indexedWhere ? await this.LoadUsers(this._provider, indexedWhere) : undefined;
        if (indexedWhere && byIndex === undefined && options?.ReportReadErrors) {
          throw new Error('UserCache.FindUser: the database read returned no result');
        }
        const loaded = byIndex?.[0] ? byIndex : await this.LoadUsers(this._provider, this.whereFor(criteria));
        if (loaded === undefined && options?.ReportReadErrors) {
          throw new Error('UserCache.FindUser: the database read returned no result');
        }
        const user = this.firstMatchingUser(loaded, criteria);
        if (!user) {
          this.rememberMiss(key);
          return undefined;
        }
        if (!this._readOrder.Claim(user.ID, readSeq)) {
          // A read that started after this one already applied (or removed) this user: what the
          // cache holds now is newer than this row, so it decides the answer.
          return this.findCached(criteria);
        }
        // Keep the array instance: callers (MJServer auth) hold and push to it.
        this.AddOrUpdateUser(user);
        LogStatusEx({ message: `UserCache: loaded user ${user.ID} on demand — it was created after this process last refreshed`, verboseOnly: true });
        return user;
      } catch (e) {
        LogError(`UserCache.FindUser failed: ${e instanceof Error ? e.message : String(e)}`);
        if (options?.ReportReadErrors) {
          throw e;
        }
        return undefined;
      }
    }

    /**
     * Remembers that the database did not have this lookup either, pruning as it goes: the map is
     * keyed by whatever a caller asked for, so a credential-stuffing run of distinct addresses
     * would otherwise grow it without limit.
     */
    private rememberMiss(key: string): void {
      const now = Date.now();
      for (const [k, at] of this._recentMisses) {
        if (now - at >= UserCache.MissRetryIntervalMs) {
          this._recentMisses.delete(k);
        }
      }
      while (this._recentMisses.size >= UserCache.MaxRememberedMisses) {
        const oldest = this._recentMisses.keys().next();
        if (oldest.done) {
          break;
        }
        this._recentMisses.delete(oldest.value);
      }
      this._recentMisses.set(key, now);
    }

    /** The cached answer for {@link FindUser}'s criteria, without touching the database. */
    private findCached(criteria: { ID?: string; Email?: string }): UserInfo | undefined {
      if (criteria.ID) {
        return this.UserByID(criteria.ID);
      }
      return criteria.Email ? this.UserByEmail(criteria.Email) : undefined;
    }

    /**
     * Picks the first loaded row that matches `criteria` under JavaScript semantics, rejecting
     * rows that only matched because of a width-insensitive database collation.
     */
    private firstMatchingUser(
      rows: readonly UserInfo[] | undefined,
      criteria: { ID?: string; Email?: string },
    ): UserInfo | undefined {
      if (!rows || rows.length === 0) {
        return undefined;
      }
      if (criteria.ID) {
        return rows.find((row) => UUIDsEqual(row.ID, criteria.ID));
      }
      const expectedEmail = UserEmailKey(criteria.Email);
      if (!expectedEmail) {
        return undefined;
      }
      return rows.find((row) => UserEmailKey(row.Email) === expectedEmail);
    }

    private missKey(criteria: { ID?: string; Email?: string }): string | null {
      if (criteria.ID) return `id:${criteria.ID.trim().toLowerCase()}`;
      const email = criteria.Email?.trim().toLowerCase();
      return email ? `email:${email}` : null;
    }

    /** Predicate for the fallback single-row read; values are escaped, and the ID is checked for shape. */
    private whereFor(criteria: { ID?: string; Email?: string }): string {
      const provider = this._provider as DatabaseProviderBase;
      if (criteria.ID) {
        return `${provider.QuoteIdentifier('ID')} = '${EscapeSQLString(criteria.ID.trim())}'`;
      }
      return `LOWER(${provider.QuoteIdentifier('Email')}) = '${EscapeSQLString((criteria.Email ?? '').trim().toLowerCase())}'`;
    }

    /**
     * Indexed `Email IN (...)` predicate for {@link FindUser}: sends the trimmed address as given
     * and its lower-cased form (deduplicated when equal) so `UQ_User_Email` answers on both SQL Server
     * and PostgreSQL without a `LOWER()` scan. Returns `null` for an ID lookup or a blank e-mail.
     */
    private indexedEmailWhere(provider: DatabaseProviderBase, criteria: { ID?: string; Email?: string }): string | null {
      if (criteria.ID) {
        return null;
      }
      const trimmed = (criteria.Email ?? '').trim();
      if (!trimmed) {
        return null;
      }
      const lower = trimmed.toLowerCase();
      const forms = lower === trimmed ? [trimmed] : [trimmed, lower];
      const list = forms.map((v) => `'${EscapeSQLString(v)}'`).join(', ');
      return `${provider.QuoteIdentifier('Email')} IN (${list})`;
    }

    // ────────────────────────────────────────────────────────────────────────────────────────────
    // Staying current
    // ────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Subscribes this process to what makes the cache stale: local writes to the two entities, and
     * shared-cache events from other processes. Runs once.
     */
    private wire(): void {
      if (this._wired) {
        return;
      }
      this._wired = true;
      this._entityEventSubscription = MJGlobal.Instance.GetEventListener(false).subscribe((mjEvent) => {
        if (mjEvent.event !== MJEventType.ComponentEvent || mjEvent.eventCode !== BaseEntity.BaseEventCode) {
          return;
        }
        this.handleEntityEvent(mjEvent.args as BaseEntityEvent | undefined);
      });
      this._unsubscribeCacheEvents = LocalCacheManager.Instance.RegisterChangeCallback(
        USER_CACHE_STAMP_KEY, (event) => this.handleSharedCacheEvent(event));
    }

    /**
     * A user or user-role row changed in THIS process: reload the users it names (every user when
     * it cannot name them all), then tell the others.
     */
    private handleEntityEvent(event: BaseEntityEvent | undefined): void {
      if (!event || (event.type !== 'save' && event.type !== 'delete')) {
        return;
      }
      const entityName = event.baseEntity?.EntityInfo?.Name ?? event.entityName;
      const key = entityName?.trim().toLowerCase();
      if (key === ROLES_ENTITY.toLowerCase()) {
        this.handleRoleEvent(event);
        return;
      }
      if (!entityName || !key || !USER_ENTITY_NAMES.has(key)) {
        return;
      }
      this.noteLocalChange(event, ChangedUserIDsFromEvent(event, entityName), `${entityName} ${event.type} names no single user`);
    }

    /**
     * A role definition changed in THIS process. A rename or a delete changes the role name every
     * holder's cached assignment carries, so it reloads every user and tells peers everything
     * changed. Any other role save (a new role has no holders yet; a description edit) is ignored.
     */
    private handleRoleEvent(event: BaseEntityEvent): void {
      if (!this.roleRenamedOrDeleted(event)) {
        return;
      }
      this.noteLocalChange(event, null, `role ${this.roleIDOf(event)} was renamed or deleted`);
    }

    /**
     * Reads `ChangedFieldNames`: the entity's own dirty state is already reset when the save event
     * fires. An update that carries no field names cannot be ruled out, so it counts as a rename.
     */
    private roleRenamedOrDeleted(event: BaseEntityEvent): boolean {
      if (event.type === 'delete') {
        return true;
      }
      if (event.saveSubType === 'create') {
        return false;
      }
      const changed = event.ChangedFieldNames;
      return !changed || changed.length === 0 || changed.some((name) => name.trim().toLowerCase() === 'name');
    }

    /** The role's primary key, for the log line only. */
    private roleIDOf(event: BaseEntityEvent): string {
      return event.baseEntity?.PrimaryKey?.ToString() || '(unknown)';
    }

    /**
     * Records a change made in THIS process. `ids` are taken while the event is still synchronous
     * (null: reload everyone).
     *
     * A save raises its event while its transaction is still open. A writer that can run work after
     * its commit gets the reload queued there ({@link DatabaseProviderBase.RunAfterCommit} with a
     * token captured now): the reload reads only committed rows, a rollback costs no read at all,
     * and a long transaction cannot outlast any wait. Other writers (no commit hook, or no token
     * because the caller is outside that transaction) fall back to the bounded wait in
     * {@link scheduleRefresh}.
     */
    private noteLocalChange(event: BaseEntityEvent, ids: readonly string[] | null, reason: string): void {
      const writer = this.writerOf(event);
      const token = writer && (writer.TransactionDepth ?? 0) > 0 ? this.postCommitTokenOf(writer) : undefined;
      if (writer && token) {
        writer.RunAfterCommit(async () => {
          this._pending.Note(ids, true, reason);
          this.scheduleRefresh(UserCache.ChangeDebounceMs);
        }, 'UserCache reload after a user or role write', token);
        return;
      }
      if (writer) {
        this._pendingWriters.add(writer); // the reload waits for its transaction
      }
      this._pending.Note(ids, true, reason);
      this.scheduleRefresh(UserCache.ChangeDebounceMs);
    }

    /**
     * The writer's token for the transaction open now, when it can follow one. `undefined` when the
     * writer has no commit hook or the caller holds no transaction on it.
     */
    private postCommitTokenOf(writer: DatabaseProviderBase): PostCommitToken | undefined {
      if (typeof writer.CapturePostCommitToken !== 'function' || typeof writer.RunAfterCommit !== 'function') {
        return undefined;
      }
      const token = writer.CapturePostCommitToken();
      return token && token.Epoch !== null ? token : undefined;
    }

    /**
     * Another process changed users (the stamp key), or a tool cleared the shared cache after
     * changing the database (a RunView category clear). A stamp names no users, so it asks for the
     * database delta check, which reloads whatever changed; a clear reloads every user.
     */
    private handleSharedCacheEvent(event: CacheChangedEvent): void {
      const isClear = event.Action === 'category_cleared' && event.Category === CacheCategory.RunViewCache;
      const isStamp = event.CacheKey === USER_CACHE_STAMP_KEY && event.Action !== 'category_cleared';
      if (!isClear && !isStamp) {
        return;
      }
      if (isStamp) {
        this._pending.NoteDatabaseCheck();
      } else {
        this._pending.Note(null, false, 'the shared cache was cleared');
      }
      this.scheduleRefresh(this.peerNoticeDelay());
    }

    /**
     * A peer's message on {@link USER_CACHE_CHANGED_CHANNEL}: reload the users it names, or every
     * user when it names none usably. Never re-announced — the peer already told everyone.
     */
    private handleUsersChangedMessage(message: string): void {
      const ids = ParseUsersChangedMessage(message, MJGlobal.Instance.ProcessUUID);
      if (ids === 'own') {
        return;
      }
      this._pending.Note(ids, false, 'a message from another server that names no usable user');
      this.scheduleRefresh(this.peerNoticeDelay());
    }

    /** The debounce for a peer's notice, with jitter so a fleet does not query in lockstep. */
    private peerNoticeDelay(): number {
      return UserCache.ChangeDebounceMs + Math.floor(Math.random() * UserCache.PeerNoticeJitterMs);
    }

    /**
     * Runs the pending changes after `delayMs`, collecting a burst — local events, peer messages
     * and stamp notices alike — into one run.
     */
    private scheduleRefresh(delayMs: number): void {
      if (this._refreshTimer) {
        clearTimeout(this._refreshTimer);
      }
      const timer = setTimeout(() => {
        this._refreshTimer = null;
        // A save raises its event while the transaction that made it is still open, and this
        // cache's own writers (new-user creation on first login, the magic-link service, SaaS's
        // provisioning handler) all save inside one. Reloading now reads the database WITHOUT the
        // uncommitted row — on PostgreSQL or under RCSI it simply is not there — so the cache
        // would be rebuilt without the very user that triggered it, and the peer notice would make
        // every other server reload too early. Wait for the transaction to settle.
        if (this.transactionStillOpen()) {
          this._transactionWaits++;
          this.scheduleRefresh(UserCache.TransactionWaitMs); // the pending changes stay where they are
          return;
        }
        this._transactionWaits = 0;
        this._pendingWriters.clear();
        const gaveUp = this._transactionWaitGaveUp;
        this._transactionWaitGaveUp = false;
        this.runPendingChanges(gaveUp);
      }, delayMs);
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        (timer as { unref(): void }).unref();
      }
      this._refreshTimer = timer;
    }

    /**
     * Takes the pending changes and applies them. What is announced is taken here, with the change,
     * so a later event cannot be cleared by an earlier announcement finishing. A run that fails puts
     * its changes back and retries on a doubling delay.
     */
    private runPendingChanges(waitGaveUp: boolean = false): void {
      this.renoteDeferredUsers(false); // a deferred re-read whose writers settled rides this run
      const batch = this._pending.Take(UserCache.MaxUsersPerPartialRefresh);
      this.trackTimedOutUsers(batch, waitGaveUp);
      this.applyPendingBatch(batch)
        .then(() => {
          this._retryDelayMs = 0;
        })
        .catch((e: unknown) => this.retryFailedBatch(batch, e));
    }

    /** Reload (the named users, or everyone), then the database check a stamp asked for, then announce. */
    private async applyPendingBatch(batch: PendingUserChangeBatch): Promise<void> {
      if (batch.Reload === null) {
        await this.requestFreshFullReload(batch.Reason ?? 'unspecified');
      } else if (batch.Reload) {
        await this.RefreshUsers(batch.Reload);
      }
      if (batch.CheckDatabase && batch.Reload !== null) {
        await this.RefreshIfChangedInDatabase();
      }
      if (batch.Announce !== undefined) {
        await this.publishStamp(batch.Announce);
      }
    }

    /**
     * A batch let through by a wait that gave up reads before its writer committed. Its user IDs (or,
     * for a full reload, the reload itself) are kept for one more read once every writer the wait
     * gave up on has settled ({@link renoteDeferredUsers}), with or without peers or a staleness
     * tick. Work that was already that retry is dropped and left to the periodic reconcile, so a
     * write is read at most twice in all.
     */
    private trackTimedOutUsers(batch: PendingUserChangeBatch, waitGaveUp: boolean): void {
      if (batch.Reload === null) {
        this._retriedAfterTimeout.clear(); // every user is being read
        const wasRetry = this._fullReloadRetriedAfterTimeout;
        this._fullReloadRetriedAfterTimeout = false;
        if (waitGaveUp && !wasRetry) {
          this._fullReloadDeferredAfterTimeout = true;
        }
      } else {
        for (const id of batch.Reload ?? []) {
          const wasRetry = this._retriedAfterTimeout.delete(id);
          if (waitGaveUp && !wasRetry) {
            this._deferredAfterTimeout.add(id);
          }
        }
      }
      if (this.hasDeferredWork()) {
        this.armDeferredRetry();
      } else {
        this._timedOutWriters.clear();
      }
    }

    private hasDeferredWork(): boolean {
      return this._deferredAfterTimeout.size > 0 || this._fullReloadDeferredAfterTimeout;
    }

    /**
     * Re-notes the work {@link trackTimedOutUsers} kept, once every writer it waited on has settled;
     * it is announced again, as peers read early too. While a writer is still open nothing is read.
     * @param schedule - start a run for it (false when the caller is about to take the pending changes itself).
     * @returns true when the work was re-noted.
     */
    private renoteDeferredUsers(schedule: boolean = true): boolean {
      if (!this.hasDeferredWork()) {
        return false;
      }
      for (const writer of this._timedOutWriters) {
        if ((writer.TransactionDepth ?? 0) <= 0) {
          this._timedOutWriters.delete(writer);
        }
      }
      if (this._timedOutWriters.size > 0) {
        return false; // still uncommitted: a read now would be spent before the commit
      }
      if (this._deferredAfterTimeout.size > 0) {
        const ids = [...this._deferredAfterTimeout];
        this._deferredAfterTimeout.clear();
        for (const id of ids) {
          this._retriedAfterTimeout.add(id);
        }
        this._pending.Note(ids, true, 'users whose writer transaction outlived the wait');
      }
      if (this._fullReloadDeferredAfterTimeout) {
        this._fullReloadDeferredAfterTimeout = false;
        this._fullReloadRetriedAfterTimeout = true;
        this._pending.Note(null, true, 'a change whose writer transaction outlived the wait');
      }
      this.clearDeferredRetry();
      if (schedule) {
        this.scheduleRefresh(UserCache.ChangeDebounceMs);
      }
      return true;
    }

    /**
     * Checks the timed-out writers once per full transaction wait ({@link MaxTransactionWaits} ×
     * {@link TransactionWaitMs}) and
     * runs the deferred re-read once they settle. Only reads transaction depths, so it issues no SQL;
     * a writer that never settles (a leaked handle) keeps it polling depth until a full reload or
     * {@link Dispose} clears the deferred work.
     */
    private armDeferredRetry(): void {
      if (this._deferredRetryTimer) {
        return;
      }
      const timer = setTimeout(() => {
        this._deferredRetryTimer = null;
        if (!this.renoteDeferredUsers() && this.hasDeferredWork()) {
          this.armDeferredRetry();
        }
      }, Math.max(1, UserCache.MaxTransactionWaits * UserCache.TransactionWaitMs));
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        (timer as { unref(): void }).unref();
      }
      this._deferredRetryTimer = timer;
    }

    private clearDeferredRetry(): void {
      if (this._deferredRetryTimer) {
        clearTimeout(this._deferredRetryTimer);
        this._deferredRetryTimer = null;
      }
    }

    /**
     * Not reloaded, not announced: put the change back and run again later. Without the timer a
     * failed run waited for an unrelated event, and its announcement could wait forever.
     */
    private retryFailedBatch(batch: PendingUserChangeBatch, e: unknown): void {
      if (batch.Reload !== undefined) {
        this._pending.Note(batch.Reload, false, batch.Reason ?? 'an earlier reload failed');
      }
      if (batch.Announce !== undefined) {
        this._pending.Note(batch.Announce, true, 'an earlier reload failed');
      }
      if (batch.CheckDatabase) {
        this._pending.NoteDatabaseCheck();
      }
      this._retryDelayMs = this._retryDelayMs > 0
        ? Math.min(this._retryDelayMs * 2, UserCache.MaxAnnounceRetryDelayMs)
        : Math.min(UserCache.ChangeDebounceMs, UserCache.MaxAnnounceRetryDelayMs);
      LogError(`UserCache refresh failed (${e instanceof Error ? e.message : String(e)}); retrying in ${this._retryDelayMs} ms`);
      this.scheduleRefresh(this._retryDelayMs);
    }

    /**
     * The provider a save or delete was made through: the entity's own, which on a server is the
     * per-request instance. Falls back to the event's provider (`remote-invalidate` carries it
     * there and has no entity).
     */
    private writerOf(event: BaseEntityEvent): DatabaseProviderBase | null {
      const candidate = (event.baseEntity as unknown as { ProviderToUse?: unknown })?.ProviderToUse ?? event.provider;
      return this.isDatabaseProvider(candidate) ? candidate : null;
    }

    /** Whether a provider tracks transaction depth, which is all this cache needs from it. */
    private isDatabaseProvider(candidate: unknown): candidate is DatabaseProviderBase {
      return !!candidate && typeof (candidate as DatabaseProviderBase).TransactionDepth === 'number';
    }

    /**
     * True while a provider that raised one of the pending changes still has an open transaction,
     * and the reload should keep waiting. Bounded: a transaction that never settles (a leaked
     * handle) must not hold the reload forever — the periodic staleness check is the backstop, and
     * the next user write re-arms this one.
     */
    private transactionStillOpen(): boolean {
      for (const writer of this._pendingWriters) {
        if ((writer.TransactionDepth ?? 0) <= 0) {
          this._pendingWriters.delete(writer); // settled; stop holding a reference to it
        }
      }
      const depth = this._pendingWriters.size > 0
        ? Math.max(...[...this._pendingWriters].map(w => w.TransactionDepth ?? 0))
        : (this._provider?.TransactionDepth ?? 0);
      if (depth <= 0) {
        return false;
      }
      if (this._transactionWaits >= UserCache.MaxTransactionWaits) {
        LogWarning(`UserCache waited ${this._transactionWaits} windows for an open transaction before reloading anyway; the writing unit of work has not settled`, 'Cache');
        this._transactionWaits = 0;
        for (const writer of this._pendingWriters) {
          this._timedOutWriters.add(writer); // the deferred re-read waits for these
        }
        this._pendingWriters.clear();
        this._transactionWaitGaveUp = true;
        return false;
      }
      return true;
    }

    /**
     * Reloads the cache from the provider it was last refreshed through. Concurrent calls share one
     * read. Does nothing when this process never had a provider (a host that only calls
     * {@link SetUsers}). Rejects when the read fails, whether it throws or resolves to nothing; the
     * cache is then left as it was.
     */
    public async RefreshNow(): Promise<void> {
      if (!this._provider) {
        return;
      }
      if (this._refreshInFlight) {
        return this._refreshInFlight;
      }
      this.subscribeToUserChanges();
      return this.startFullReload(this._provider, 'RefreshNow');
    }

    /**
     * Starts the one full reload in flight ({@link _refreshInFlight}), which {@link Refresh} and
     * {@link RefreshNow} both join, so two full reads never overlap. Callers check that none is in
     * flight first.
     */
    private startFullReload(provider: DatabaseProviderBase, caller: 'Refresh' | 'RefreshNow'): Promise<void> {
      this._refreshInFlight = (async () => {
        try {
          // A read that resolves to nothing failed as surely as one that throws: reject the same way,
          // so a pending change is put back and retried instead of announced as if it was applied.
          if (!(await this.reloadEveryUser(provider, caller))) {
            throw new Error('UserCache: the full user read returned nothing; the cache was left as it was');
          }
        } finally {
          this._refreshInFlight = null;
          this._fullReadIssued = false;
        }
      })();
      return this._refreshInFlight;
    }

    /**
     * A full reload whose snapshot is taken after this call: for a change that has already committed
     * and needs every user read (an event or a {@link RefreshUsers} call it cannot name, more than
     * {@link MaxUsersPerPartialRefresh} users, a role rename, a delta the staleness check cannot name).
     *
     * {@link RefreshNow} joins the read in flight, which is right for a caller that only wants the
     * cache loaded, but that read may have taken its rows before the change: joining it would count
     * the change as applied while the cache still lacks it. So when the read in flight has already
     * issued its user query, this waits for it and runs one more. Every request arriving meanwhile
     * shares that one trailing read, and it rejects when that read fails, so the caller's retry
     * applies. A read in flight that has not issued its query yet still sees the change, so that one
     * is joined.
     *
     * @param reloadAll - the host's own full reload ({@link RefreshUsers}' parameter); default
     *        {@link RefreshNow}. The wait for the older read happens here, outside both the host's
     *        queue and the per-user chain, so neither waits on itself.
     */
    private requestFreshFullReload(reason: string, reloadAll?: () => Promise<void>): Promise<void> {
      const run = (): Promise<void> => {
        if (reloadAll) {
          return reloadAll();
        }
        this._fullReloadReason = reason;
        return this.RefreshNow();
      };
      const inFlight = this._refreshInFlight;
      if (!inFlight || !this._fullReadIssued) {
        return run();
      }
      this._trailingFullReload ??= inFlight.catch(() => undefined).then(() => {
        this._trailingFullReload = null; // a request arriving once this read is under way queues another
        return run();
      });
      return this._trailingFullReload;
    }

    /**
     * Reads every user, keeps what changed in the live array meanwhile, and makes the result live.
     *
     * The stamp is read BEFORE the users, so the staleness watermark never runs ahead of what was
     * loaded: a change committed during a 13–21 s full read carries a timestamp at or above it, and
     * the next delta check finds it.
     * @returns false when the read returned nothing (the cache is left as it was).
     */
    private async reloadEveryUser(provider: DatabaseProviderBase, caller: 'Refresh' | 'RefreshNow'): Promise<boolean> {
      const reason = this._fullReloadReason ?? `${caller} was called`;
      this._fullReloadReason = undefined;
      LogStatusEx({ message: `UserCache: reloading every user (${reason})`, verboseOnly: false });
      const started = Date.now();
      const stamp = await this.readDatabaseStamp(provider);
      await this.perUserReloadsSettled();
      const before = this.snapshotBeforeReload();
      const readSeq = this._readOrder.BeginRead();
      this._fullReadIssued = true; // from here on, a change committed now may be missing from this snapshot
      const users = await this.loadConsistentUsers(provider, stamp);
      if (!users) {
        return false;
      }
      await this.reconcileReloadedUsers(provider, before, users, readSeq);
      this._recentMisses.clear();
      this._lastStamp = stamp;
      this._lastFullReloadAt = started;
      this.scheduleReconcile();
      LogStatusEx({ message: `UserCache: reloaded all ${this._users.length} users in ${Date.now() - started} ms (${caller})`, verboseOnly: false });
      return true;
    }

    /**
     * Loads every user and guards against a torn read between the separate `vwUsers` and
     * `vwUserRoles` SELECT statements. When `LoadUsers` returns fewer role rows than the
     * pre-read stamp reported, re-reads the database stamp:
     * - If the fresh stamp confirms `RoleCount <= loaded.RoleRowCount`, a role was genuinely
     *   deleted and the result is accepted immediately.
     * - If the fresh stamp still reports more role rows than were returned (or cannot be read),
     *   retries once; if still inconsistent, returns `undefined` so a warm cache preserves its
     *   existing roles and `_lastStamp` is not advanced over an incomplete snapshot.
     */
    private async loadConsistentUsers(
      provider: DatabaseProviderBase,
      stamp: UserDatabaseStamp | null
    ): Promise<UserInfo[] | undefined> {
      const maxAttempts = 2; // initial read + 1 retry after a torn vwUsers/vwUserRoles snapshot
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const loaded = await this.loadUsersWithRoleCount(provider);
        if (!loaded) {
          return undefined;
        }
        if (!stamp || loaded.RoleRowCount >= stamp.RoleCount) {
          return loaded.Users;
        }
        const freshStamp = await this.readDatabaseStamp(provider);
        if (!freshStamp) {
          return undefined;
        }
        if (loaded.RoleRowCount >= freshStamp.RoleCount) {
          return loaded.Users;
        }
        LogWarning(
          `UserCache: full reload read ${loaded.RoleRowCount} role row(s) while database stamp reports ${freshStamp.RoleCount} ` +
          `(attempt ${attempt}/${maxAttempts}); ${attempt < maxAttempts ? 'retrying' : 'aborting reload to preserve complete roles'}`,
          'Cache'
        );
      }
      return undefined;
    }

    /**
     * Re-reads the named users (and their roles) and replaces, adds or removes exactly those entries
     * of the live array, keeping its instance. Reloads every user instead when the list cannot be
     * used (empty, more than {@link MaxUsersPerPartialRefresh}, or an entry that is not an ID) or
     * the read fails, so a failure never leaves a changed user as they were.
     *
     * @param reloadAll - how to reload every user when this call has to; default {@link RefreshNow}.
     *        A host that runs cache writes one at a time wraps `RefreshNow` so that it queues, and
     *        calls this method from inside its queue: there `this.RefreshNow()` would wait behind
     *        the very call that made it. Such a host passes the unqueued reload here.
     */
    public async RefreshUsers(userIDs: readonly string[], reloadAll?: () => Promise<void>): Promise<void> {
      const provider = this._provider;
      if (!provider) {
        return;
      }
      this.subscribeToUserChanges();
      const everyUser = (reason: string): Promise<void> => this.requestFreshFullReload(reason, reloadAll);
      const wanted = [...new Set((userIDs ?? []).map((id) => UserIDKey(id)))];
      const unusable = this.partialRefreshUnusable(wanted);
      if (unusable) {
        return everyUser(unusable);
      }
      // A full reload that began before the change committed must not overwrite this one. Waited
      // for here, outside the per-user chain: a full reload waits for that chain, so waiting for a
      // full reload from inside it would wait forever.
      // A full reload queued behind it reads its users only after this one has applied
      // ({@link perUserReloadsSettled}), so this does not wait for that one too.
      let running = this._refreshInFlight;
      while (running) {
        await running.catch(() => undefined);
        running = this._fullReadIssued ? this._refreshInFlight : null;
      }
      const fallback = await this.serializePerUserReload(() => this.readAndApplyUsers(provider, wanted));
      if (fallback !== undefined) {
        return everyUser(fallback);
      }
    }

    /**
     * Runs `reload` after every per-user reload already started, so reads apply in the order they
     * were taken: an older read that finished last would otherwise put back what a newer one
     * removed — a revoked role, a deactivation — and nothing would read that user again.
     */
    private serializePerUserReload<T>(reload: () => Promise<T>): Promise<T> {
      const run = this._perUserReloads.then(reload);
      this._perUserReloads = run.then(() => undefined, () => undefined);
      return run;
    }

    /**
     * Resolves when no per-user reload is waiting or running, including those that joined during the
     * wait. A full reload calls this right before its user read, so the two reads never overlap: a
     * per-user read that overlapped it would put older rows back, or have its removal undone.
     */
    private async perUserReloadsSettled(): Promise<void> {
      let awaited: Promise<void>;
      do {
        awaited = this._perUserReloads;
        await awaited;
      } while (awaited !== this._perUserReloads);
    }

    /**
     * Reads the named users and applies them. Returns why every user must be reloaded instead, or
     * `undefined` when applied. The full reload itself runs outside the per-user chain.
     */
    private async readAndApplyUsers(provider: DatabaseProviderBase, wanted: readonly string[]): Promise<string | undefined> {
      let loaded: UserInfo[] | undefined;
      const readSeq = this._readOrder.BeginRead();
      try {
        loaded = await this.LoadUsers(provider, this.idListWhere(provider, wanted));
      } catch (e) {
        LogError(`UserCache.RefreshUsers failed, reloading every user instead: ${e instanceof Error ? e.message : String(e)}`);
        return 'the per-user read failed';
      }
      if (!loaded) {
        return 'the per-user read returned nothing';
      }
      this.applyReloadedUsers(wanted, loaded, readSeq);
      return undefined;
    }

    /** Why a list cannot be reloaded user by user, or undefined when it can. */
    private partialRefreshUnusable(ids: readonly string[]): string | undefined {
      if (ids.length === 0) {
        return 'a per-user reload named no user';
      }
      if (ids.length > UserCache.MaxUsersPerPartialRefresh) {
        return `${ids.length} users changed at once`;
      }
      return ids.every((id) => IsUserIDShape(id)) ? undefined : 'a per-user reload named something that is not a user ID';
    }

    /** ` ID IN (...)` for IDs already shape-checked; each is still escaped. */
    private idListWhere(provider: DatabaseProviderBase, ids: readonly string[]): string {
      return `${provider.QuoteIdentifier('ID')} IN (${ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
    }

    /**
     * Applies a per-user read to the live array. Synchronous: no other write interleaves. Entries to
     * remove (users the database no longer has, later copies of a user) are only marked in the loop
     * and removed in one pass after it — each removal moves every later slot, so removing inside the
     * loop cost a rebuild of the index at the next lookup of the same loop. A user a newer read
     * already applied is left alone; a user the read did not find is claimed as a removal even when
     * it is not cached, so an older lookup cannot add it afterwards.
     */
    private applyReloadedUsers(wanted: readonly string[], loaded: readonly UserInfo[], readSeq: number): void {
      const fresh = new Map(loaded.map((u) => [UserIDKey(u.ID), u] as const));
      const gone = new Set<string>();
      const keep = new Map<string, number>(); // ID held more than once -> the one slot that stays
      for (const id of wanted) {
        if (!this._readOrder.Claim(id, readSeq)) {
          continue;
        }
        const user = fresh.get(id);
        const slot = this.findIDSlot(id);
        if (!user) {
          if (slot >= 0) gone.add(id);
          continue;
        }
        this._recentMisses.delete(`id:${id}`);
        this._recentMisses.delete(`email:${UserEmailKey(user.Email)}`);
        if (slot < 0) {
          this.appendUser(user);
          continue;
        }
        const previous = this._users[slot];
        this.replaceUserAt(slot, user);
        if (this.heldMoreThanOnce(id, previous, user)) keep.set(id, slot);
      }
      if (gone.size > 0 || keep.size > 0) {
        this.compactUsers((u, slot) => {
          const id = UserIDKey(u?.ID);
          const stays = keep.get(id);
          return !gone.has(id) && (stays === undefined || stays === slot);
        });
      }
    }

    /**
     * Whether the live array holds `id` more than once. MJServer's auth path pushes a user it just
     * created, and two requests for one new user both do. Checks {@link UsersByEmail} for the
     * current and previous e-mail (when changed) and {@link BlankEmailUserIDs} when either is
     * blank, so a duplicate holding the old address is found without scanning every cached user.
     */
    private heldMoreThanOnce(id: string, previous: UserInfo | undefined, user: UserInfo): boolean {
      const currentEmail = UserEmailKey(user.Email);
      const previousEmail = UserEmailKey(previous?.Email);
      let count = 0;
      const countUsers = (candidates: readonly UserInfo[]): boolean => {
        for (const u of candidates) {
          if (u && UserIDKey(u.ID) === id && ++count > 1) {
            return true;
          }
        }
        return false;
      };
      if (currentEmail && countUsers(this.UsersByEmail(user.Email))) {
        return true;
      }
      if (previousEmail && previousEmail !== currentEmail && countUsers(this.UsersByEmail(previous?.Email))) {
        return true;
      }
      if (!currentEmail || !previousEmail) {
        for (const blankID of this.BlankEmailUserIDs) {
          if (UserIDKey(blankID) === id && ++count > 1) {
            return true;
          }
        }
      }
      return false;
    }

    /** What the live array holds when a full reload starts reading. */
    private snapshotBeforeReload(): ReloadSnapshot {
      const array = this._users ?? [];
      return { Array: array, Members: new Set(array) };
    }

    /**
     * Makes `target` (a full reload's result) the live array, after re-reading every user whose entry
     * in the live array was added, replaced or removed since `before` was taken. A full read takes as
     * long as the user table does; a user FindUser loaded or MJServer pushed meanwhile was not in it,
     * and a user removed meanwhile was. The last check and the swap run with no `await` between them.
     */
    private async reconcileReloadedUsers(provider: DatabaseProviderBase, before: ReloadSnapshot, target: UserInfo[], fullReadSeq: number): Promise<void> {
      let snapshot = before;
      for (let round = 0; round < UserCache.MaxReloadReconcileRounds; round++) {
        const live = this._users ?? [];
        if (live !== snapshot.Array) {
          break; // another writer replaced the array: nothing to compare against, so swap as 6.2 did
        }
        const now = new Set(live);
        const ids = this.idsChangedSince(snapshot.Members, now);
        if (ids.length === 0) {
          break;
        }
        if (round === UserCache.MaxReloadReconcileRounds - 1 || ids.length > UserCache.MaxReloadReconcileIDs) {
          this.deferReconcile(ids);
          break;
        }
        const roundSeq = this._readOrder.BeginRead();
        this.applyReconciledUsers(target, ids, await this.readUsersByID(provider, ids), roundSeq);
        snapshot = { Array: live, Members: now }; // next pass: only what changed during this re-read
      }
      this._readOrder.NoteFullSwap(fullReadSeq);
      this.setUserArray(target);
    }

    /** IDs of entries present in only one of the two sets (added, removed, or replaced by another object). */
    private idsChangedSince(before: ReadonlySet<UserInfo>, now: ReadonlySet<UserInfo>): string[] {
      const changed = new Set<string>();
      for (const u of now) {
        if (!before.has(u)) changed.add(UserIDKey(u?.ID));
      }
      for (const u of before) {
        if (!now.has(u)) changed.add(UserIDKey(u?.ID));
      }
      return [...changed].filter((id) => id && IsUserIDShape(id));
    }

    /** Still changing, or too much to re-read before the swap: let the per-user reload that follows catch up. */
    private deferReconcile(ids: readonly string[]): void {
      const named = ids.length > UserCache.MaxUsersPerPartialRefresh ? null : ids;
      this._pending.Note(named, false, `${ids.length} users changed while a full reload was reading`);
      this.scheduleRefresh(0);
    }

    /**
     * Reads users by ID in chunks of {@link MaxUsersPerPartialRefresh}, keyed by normalized ID.
     * Throws when any chunk read returns `undefined` so the caller aborts the swap rather than
     * treating a failed read as deleted users.
     */
    private async readUsersByID(provider: DatabaseProviderBase, ids: readonly string[]): Promise<Map<string, UserInfo>> {
      const fresh = new Map<string, UserInfo>();
      for (let i = 0; i < ids.length; i += UserCache.MaxUsersPerPartialRefresh) {
        const chunk = ids.slice(i, i + UserCache.MaxUsersPerPartialRefresh);
        const rows = await this.LoadUsers(provider, this.idListWhere(provider, chunk));
        if (!rows) {
          throw new Error('UserCache: a reconciliation read returned no result; the full reload was abandoned');
        }
        for (const u of rows) {
          fresh.set(UserIDKey(u.ID), u);
        }
      }
      return fresh;
    }

    /**
     * Puts what the database has now for `ids` into `target`: replaced, appended, or removed. Users
     * the database no longer has are removed in one pass at the end, so slots do not move mid-loop.
     * An ID a newer read already applied is skipped: that read changed the live array, so the next
     * round (or the per-user reload a deferral queues) re-reads it. A removal claims the ID too,
     * leaving a tombstone.
     */
    private applyReconciledUsers(target: UserInfo[], ids: readonly string[], fresh: ReadonlyMap<string, UserInfo>, roundSeq: number): void {
      const slots = new Map<string, number>();
      target.forEach((u, slot) => {
        const id = UserIDKey(u?.ID);
        if (id && !slots.has(id)) slots.set(id, slot);
      });
      const drop = new Set<string>();
      for (const id of ids) {
        if (!this._readOrder.Claim(id, roundSeq)) {
          continue;
        }
        const user = fresh.get(id);
        const slot = slots.get(id);
        if (user && slot !== undefined) {
          target[slot] = user;
        } else if (user) {
          slots.set(id, target.length);
          target.push(user);
        } else if (slot !== undefined) {
          drop.add(id);
        }
      }
      if (drop.size > 0) {
        compactInPlace(target, (u) => !drop.has(UserIDKey(u?.ID)));
      }
    }

    /**
     * Subscribes to peers' per-user messages once the shared store offers a channel. Idempotent; a
     * failed subscribe is retried by the next reload and by every staleness tick, so an instance
     * whose subscribe failed cannot stay deaf with no reload ever coming.
     */
    private subscribeToUserChanges(): void {
      if (this._userChangesSubscribed) {
        return;
      }
      const storage = this._provider?.LocalStorageProvider;
      if (!storage?.SharedAcrossProcesses || storage.IsPubSubEnabled !== true || typeof storage.SubscribeToChannel !== 'function') {
        return;
      }
      this._userChangesSubscribed = true;
      const generation = this._subscriptionGeneration;
      const subscribe = storage.SubscribeToChannel.bind(storage);
      Promise.resolve()
        .then(() => subscribe(USER_CACHE_CHANGED_CHANNEL, (message) => this.handleUsersChangedMessage(message)))
        .then((unsubscribe) => {
          if (generation !== this._subscriptionGeneration) {
            unsubscribe(); // disposed while subscribing
            return;
          }
          this._unsubscribeUserChanges = unsubscribe;
          LogStatusEx({ message: 'UserCache: listening for per-user changes from other servers', verboseOnly: false });
        })
        .catch((e: unknown) => {
          if (generation === this._subscriptionGeneration) {
            this._userChangesSubscribed = false;
          }
          LogWarning(`UserCache could not subscribe to per-user changes (${e instanceof Error ? e.message : String(e)}); peers' changes arrive through the stamp and the staleness check until it can`, 'Cache');
        });
    }

    /**
     * Tells other processes that users changed. Named users go out as a message on
     * {@link USER_CACHE_CHANGED_CHANNEL}, so peers reload only those; `null` (everything changed),
     * a store without a channel, or a message no other process received writes
     * {@link USER_CACHE_STAMP_KEY} instead. A store private to this process publishes nothing.
     * Never throws: failing to notify peers must not fail the write that caused it.
     */
    private async publishStamp(changedUserIDs: readonly string[] | null): Promise<void> {
      const storage = this._provider?.LocalStorageProvider;
      if (!storage?.SharedAcrossProcesses) {
        return;
      }
      const delivered = changedUserIDs !== null && changedUserIDs.length > 0
        && await this.publishChangedUsers(storage, changedUserIDs);
      if (delivered && !UserCache.AlsoWriteStamp) {
        return;
      }
      await this.writeStamp(storage);
    }

    /**
     * Publishes the changed users, racing the publish against {@link UsersChangedPublishTimeoutMs}.
     * Delivered only when more processes received it than this one's own subscription: while Redis
     * is unreachable `PublishMessageAndWait` answers 0 without throwing, and 0 reaches no peer.
     * @returns whether a peer received it.
     */
    private async publishChangedUsers(storage: ILocalStorageProvider, ids: readonly string[]): Promise<boolean> {
      if (storage.IsPubSubEnabled !== true || typeof storage.PublishMessageAndWait !== 'function') {
        return false;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeoutMs = UserCache.UsersChangedPublishTimeoutMs;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
        });
        const payload = FormatUsersChangedMessage(MJGlobal.Instance.ProcessUUID, ids);
        const receivers = await Promise.race([storage.PublishMessageAndWait(USER_CACHE_CHANGED_CHANNEL, payload), timeout]);
        const own = this._unsubscribeUserChanges ? 1 : 0;
        if (receivers > own) {
          return true;
        }
        LogWarning(`UserCache: the changed users reached no other server (${receivers} receiver(s)); writing the reload notice instead`, 'Cache');
      } catch (e) {
        LogWarning(`UserCache could not send the changed users to other servers (${e instanceof Error ? e.message : String(e)}); writing the reload notice instead`, 'Cache');
      } finally {
        clearTimeout(timer);
      }
      return false;
    }

    /**
     * Writes {@link USER_CACHE_STAMP_KEY}. Through `SetItem`, so a disconnected Redis records the
     * write for its reconnect path, and peers hear it once it is back.
     */
    private async writeStamp(storage: ILocalStorageProvider): Promise<void> {
      try {
        await storage.SetItem(USER_CACHE_STAMP_KEY, new Date().toISOString(), CacheCategory.Default);
      } catch (e) {
        LogWarning(`UserCache could not notify other servers that users changed (${e instanceof Error ? e.message : String(e)}); they will see it at their next staleness check (cacheSettings.userCacheCheckIntervalSeconds) — or not until a restart if that check is disabled`, 'Cache');
      }
    }

    // ────────────────────────────────────────────────────────────────────────────────────────────
    // Periodic safety net
    // ────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * Compares the database with what this cache was built from — two counts and the newest
     * `__mj_UpdatedAt` — and reloads only when they differ. Two small aggregate queries, so it is
     * cheap enough to run on an interval. A deleted role row changes a count; a deactivation, or any
     * other edit, moves `__mj_UpdatedAt`.
     *
     * On a difference it reloads exactly what changed (see {@link reloadWhatChangedSince}): the
     * users whose user or role rows carry a time at or after the watermark, minus
     * {@link StalenessLookbackMs}, then a full reload if the counts still disagree (a delete). It
     * does not trust the local array's own newest timestamp: a lost revocation followed by a later
     * local save would move that past the revocation and hide it.
     *
     * It runs in two situations, and is skipped otherwise:
     *
     * - **`MJ: Users` or `MJ: User Roles` declares `TrustServerCacheCompletely = false`** — rows can
     *   change without an event (raw SQL, another application, a restore), and this is the only thing
     *   that can find them.
     * - **This process shares its cache with other processes.** Then a change made on a peer reaches
     *   this one only as a pub/sub notice, and pub/sub delivers at most once with no replay after a
     *   reconnect. A lost notice is harmless for a GRANT — a new user or role is a cache miss, and a
     *   miss falls back to an authoritative read in {@link FindUser}. It is not harmless for a
     *   REVOCATION: a removed role or a deactivated user is a cache HIT that still carries the old
     *   state, and nothing re-reads it. Without this check a dropped notice would leave a revoked user
     *   authorised on that peer until the next user write or a restart. Revocation is a security
     *   control, so the cost — one cheap query per process per interval — is paid wherever peers
     *   exist.
     *
     * A single process with a private cache has no peer whose notice it can miss, so it issues no
     * query — which keeps a serverless database free to pause.
     *
     * @param force - check even when neither situation holds. For a host that knows users are
     *                written by a process it shares no cache with, and so hears nothing from: the
     *                MCP server beside MJAPI. That host decides when the query is worth its cost.
     * @returns true when the cache was reloaded.
     */
    public async RefreshIfChangedInDatabase(force: boolean = false): Promise<boolean> {
      if (!this._provider) {
        return false;
      }
      this.subscribeToUserChanges(); // a subscribe that failed is retried here, not only at the next reload
      if (!force && !this.stalenessCheckWarranted()) {
        return false;
      }
      const provider = this._provider;
      // Before the stamp comparison: neither of these is visible in the stamp.
      this.renoteDeferredUsers();
      if (this.reconcileDue()) {
        return this.runReconcile();
      }
      try {
        const stamp = await this.readDatabaseStamp(provider);
        if (!stamp || (this._lastStamp && this.stampsMatch(stamp, this._lastStamp))) {
          return false;
        }
        await this.reloadWhatChangedSince(provider, stamp);
        return true;
      } catch (e) {
        LogError(`UserCache staleness check failed: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    }

    /**
     * The exact delta: reloads the users whose user or role rows changed since the watermark (minus
     * {@link StalenessLookbackMs}), then checks the cache's own counts against `stamp` for deletes,
     * which leave no row to find. Falls back to a full reload whenever the change cannot be named.
     * The watermark moves to `stamp` only once the reload succeeded.
     */
    private async reloadWhatChangedSince(provider: DatabaseProviderBase, stamp: UserDatabaseStamp): Promise<void> {
      const last = this._lastStamp;
      const since = this.watermarkWithLookback(last);
      if (!since || !last) {
        return this.fullReloadFor('staleness check: no usable watermark from the last reload');
      }
      if (!this.roleDefinitionsMatch(stamp, last)) {
        return this.fullReloadFor('staleness check: a role was added, renamed or deleted');
      }
      const changed = await this.readChangedSince(provider, since);
      if (changed.RoleDefinitionsChanged) {
        return this.fullReloadFor('staleness check: a role definition changed since the watermark');
      }
      const ids = changed.UserIDs;
      if (ids.length === 0) {
        return this.fullReloadFor('staleness check: the database changed, and no changed row names a user');
      }
      await this.RefreshUsers(ids);
      if (!this.cacheMatchesCounts(stamp) && !(await this.cacheMatchesFreshCounts(provider))) {
        return this.fullReloadFor('staleness check: the user or role count differs from the database (a row was deleted)');
      }
      if (this._lastStamp === last) {
        this._lastStamp = stamp; // a full reload in between set a newer one already
      }
    }

    private fullReloadFor(reason: string): Promise<void> {
      return this.requestFreshFullReload(reason);
    }

    /** `MaxUpdatedAt - StalenessLookbackMs` as ISO, or null without a usable watermark (none read, or empty views). */
    private watermarkWithLookback(stamp: UserDatabaseStamp | null): string | null {
      const at = stamp?.MaxUpdatedAt ? Date.parse(stamp.MaxUpdatedAt) : NaN;
      return Number.isFinite(at) ? new Date(at - UserCache.StalenessLookbackMs).toISOString() : null;
    }

    /**
     * Compares the cache with a stamp read now. `stamp` was read before two awaits (the delta read
     * and the per-user reload), so a user or role created after it, and already in the cache by the
     * time the counts are compared, makes the cache look bigger than the database: the delta read
     * itself names it, a concurrent per-user reload applies it, or {@link FindUser} appends it on a
     * miss. That is a create, not a delete, and must not cost a full reload. A fresh read that still
     * disagrees is a real delete. A failed read counts as disagreeing.
     */
    private async cacheMatchesFreshCounts(provider: DatabaseProviderBase): Promise<boolean> {
      const fresh = await this.readDatabaseStamp(provider);
      return !!fresh && this.cacheMatchesCounts(fresh);
    }

    /** Whether the cache holds as many users, and as many roles in all, as `stamp` reports. */
    private cacheMatchesCounts(stamp: UserDatabaseStamp): boolean {
      const users = this._users ?? [];
      if (users.length !== stamp.UserCount) {
        return false;
      }
      let roles = 0;
      for (const user of users) {
        roles += user?.UserRoles?.length ?? 0;
      }
      return roles === stamp.RoleCount;
    }

    /**
     * The users named by every user row and user-role row stamped at or after `since`, in one round
     * trip: `ID` for users, `UserID` for roles — and whether any role definition was stamped after
     * it (a role ID is never taken for a user ID). `since` is an ISO timestamp, escaped as a literal.
     */
    private async readChangedSince(provider: DatabaseProviderBase, since: string): Promise<ChangedSinceResult> {
      const updatedAt = provider.QuoteIdentifier('__mj_UpdatedAt');
      const scope = provider.QuoteIdentifier('Scope');
      const id = provider.QuoteIdentifier('ID');
      const literal = `'${EscapeSQLString(since)}'`;
      const sql =
        `SELECT 'users' AS ${scope}, ${id} AS ${id} FROM ${this.viewFor(provider, USERS_ENTITY, 'vwUsers')} WHERE ${updatedAt} >= ${literal}` +
        ` UNION ALL ` +
        `SELECT 'roles' AS ${scope}, ${provider.QuoteIdentifier('UserID')} AS ${id} FROM ${this.viewFor(provider, USER_ROLES_ENTITY, 'vwUserRoles')} WHERE ${updatedAt} >= ${literal}` +
        ` UNION ALL ` +
        `SELECT 'roledefs' AS ${scope}, ${id} AS ${id} FROM ${this.viewFor(provider, ROLES_ENTITY, 'vwRoles')} WHERE ${updatedAt} > ${literal}`;
      // As in LoadUsers: the read runs as the System user, never the request's ambient identity.
      const systemUser = await this.resolveSystemUserForCacheLoad(provider);
      const rows = await RLSSessionContext.Instance.RunWithUser(systemUser, () =>
        provider.ExecuteSQL<{ Scope: string; ID: string | null }>(
          sql,
          undefined,
          { description: 'UserCache.readChangedSince', ignoreLogging: true },
          systemUser
        ));
      const ids = new Set<string>();
      let roleDefinitionsChanged = false;
      for (const row of rows ?? []) {
        if (row?.Scope === 'roledefs') {
          roleDefinitionsChanged = true;
          continue;
        }
        const key = typeof row?.ID === 'string' ? UserIDKey(row.ID) : '';
        if (key && IsUserIDShape(key)) ids.add(key);
      }
      return { UserIDs: [...ids], RoleDefinitionsChanged: roleDefinitionsChanged };
    }

    /**
     * Arms the periodic full reload of users and roles, replacing any previous schedule.
     *
     * The timer ticks every `intervalMs`, but it reads the database **only when `MJ: Users` or
     * `MJ: User Roles` declares `TrustServerCacheCompletely = false`** — see
     * {@link usersMayChangeWithoutAnEvent}. A tick with nothing declared costs one in-memory lookup
     * and issues no query, so an entity marked later is honoured on the next tick without a restart.
     *
     * Why the reload is conditional: a recurring query prevents a serverless database from pausing,
     * and when every mutation flows through `BaseEntity` there is nothing for a reload to discover —
     * a local save raises an event, a save on another process publishes the shared stamp, and
     * {@link FindUser} falls back to an authoritative read on a miss. The reload therefore earns its
     * cost only where rows can appear without an event.
     *
     * `Refresh` may be called more than once in a process (a bootstrap pass, then host
     * configuration); each call re-arms this single timer rather than starting another chain.
     *
     * @param intervalMs Tick interval. `0` or absent leaves the timer off.
     */
    private scheduleAutoRefresh(provider: DatabaseProviderBase, intervalMs?: number): void {
      if (this._autoRefreshTimer) {
        clearTimeout(this._autoRefreshTimer);
        this._autoRefreshTimer = null;
      }
      if (!intervalMs || intervalMs <= 0) {
        return;
      }
      const timer = setTimeout(() => {
        this._autoRefreshTimer = null;
        if (this.usersMayChangeWithoutAnEvent()) {
          void this.Refresh(provider, intervalMs); // reloads, and re-arms from there
        } else {
          this.scheduleAutoRefresh(provider, intervalMs); // keep ticking, ask the database nothing
        }
      }, intervalMs);
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        (timer as { unref(): void }).unref();
      }
      this._autoRefreshTimer = timer;
    }

    /**
     * Whether {@link RefreshIfChangedInDatabase} should query: rows can change without an event, or
     * peers share this cache and one of their notices could have been lost. See that method for why
     * the second case cannot be left to the event path.
     */
    private stalenessCheckWarranted(): boolean {
      return this.usersMayChangeWithoutAnEvent() || this.peersShareThisCache();
    }

    /** Whether other processes read and write the same cache store as this one. */
    private peersShareThisCache(): boolean {
      return this._provider?.LocalStorageProvider?.SharedAcrossProcesses === true;
    }

    /**
     * Whether `MJ: Users`, `MJ: User Roles` or `MJ: Roles` (whose names a cached user's roles carry) has
     * **declared** that its rows can change without
     * firing an event — the only thing a periodic database check can discover.
     *
     * `Entity.TrustServerCacheCompletely` is that declaration: true (the default) means every
     * mutation flows through `BaseEntity.Save()`, which this cache already hears. Polling such an
     * entity buys nothing and costs a recurring query, which on Azure SQL serverless prevents
     * auto-pause outright — the interval cannot fix that, only not running can.
     *
     * Nothing is lost for the case that motivated this cache's rework (a new user unable to log
     * in): a save in any process raises an event, a save in another process publishes the shared
     * stamp, and a lookup that misses still falls back to an authoritative read in `FindUser`. So
     * even a user inserted by raw SQL can authenticate without this poll — it is the backstop for
     * out-of-band writes. It is one of the two conditions under which the staleness check runs; see
     * {@link stalenessCheckWarranted}.
     */
    private usersMayChangeWithoutAnEvent(): boolean {
      const provider = this._provider;
      if (!provider) {
        return false;
      }
      return [USERS_ENTITY, USER_ROLES_ENTITY, ROLES_ENTITY]
        .some(name => provider.EntityByName(name)?.TrustServerCacheCompletely === false);
    }

    /**
     * Whether the periodic full reload is due: the last one started more than the reconcile
     * interval, plus this process's offset of up to one staleness interval, ago. It bounds how long
     * a change no event, stamp or delta read can name (raw SQL committed beyond the lookback) stays
     * cached. It rides the staleness tick, so it never runs where that tick does not.
     */
    private reconcileDue(): boolean {
      if (this._reconcileIntervalMs <= 0) {
        return false;
      }
      if (this._lastFullReloadAt === undefined) {
        return true;
      }
      const offset = Math.floor(this._reconcileOffsetFraction * this._stalenessIntervalMs);
      return Date.now() - this._lastFullReloadAt > this._reconcileIntervalMs + offset;
    }

    /**
     * Arms a one-shot timer for the moment {@link reconcileDue} turns true: the last full reload's start,
     * plus the reconcile interval, plus this process's offset (up to one staleness interval). When it
     * fires it runs the staleness check, which applies the usual gate and runs the reconcile. Re-armed
     * after every successful full reload; a failed reconcile is retried by the next staleness tick.
     */
    private scheduleReconcile(): void {
      this.clearReconcileTimer();
      if (this._reconcileIntervalMs <= 0 || this._stalenessTimer === null || this._lastFullReloadAt === undefined) {
        return; // off, not started, or due at once (the next tick runs it)
      }
      const offset = Math.floor(this._reconcileOffsetFraction * this._stalenessIntervalMs);
      // +1: reconcileDue compares with `>`, so the timer fires just past the due instant.
      const delayMs = Math.max(0, this._lastFullReloadAt + this._reconcileIntervalMs + offset - Date.now() + 1);
      const timer = setTimeout(() => {
        this._reconcileTimer = null;
        this.RefreshIfChangedInDatabase().catch(() => undefined); // already logged
      }, delayMs);
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        (timer as { unref(): void }).unref();
      }
      this._reconcileTimer = timer;
    }

    private clearReconcileTimer(): void {
      if (this._reconcileTimer) {
        clearTimeout(this._reconcileTimer);
        this._reconcileTimer = null;
      }
    }

    /**
     * Runs the periodic full reload through the instance's {@link RefreshNow}, so a host that
     * replaced it with a queued wrapper is honoured. A failure is logged; the next tick tries again,
     * as only a successful reload moves {@link _lastFullReloadAt}.
     */
    private async runReconcile(): Promise<boolean> {
      try {
        this._fullReloadReason = `periodic reconciliation (every ${Math.round(this._reconcileIntervalMs / 1000)} s)`;
        await this.RefreshNow();
        return true;
      } catch (e) {
        LogError(`UserCache periodic reconciliation failed; the next staleness tick retries it: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    }

    /**
     * Runs {@link RefreshIfChangedInDatabase} on an interval. `intervalMs <= 0` stops it.
     * @param reconcileIntervalMs - optional; a full reload at most this often (see {@link reconcileDue}),
     *        started by its own timer at this process's offset, so it begins between `reconcileIntervalMs`
     *        and `reconcileIntervalMs + intervalMs` after the last full reload (plus timer slack), and
     *        retried on the next tick if it fails. Omitted or `0`: none.
     */
    public StartStalenessChecks(intervalMs: number, reconcileIntervalMs?: number): void {
      this.StopStalenessChecks();
      if (!intervalMs || intervalMs <= 0) {
        return;
      }
      this._stalenessIntervalMs = intervalMs;
      this._reconcileIntervalMs = reconcileIntervalMs && reconcileIntervalMs > 0 ? reconcileIntervalMs : 0;
      this._stalenessTimer = setInterval(() => {
        this.RefreshIfChangedInDatabase().catch(() => undefined); // already logged
      }, intervalMs);
      if (typeof this._stalenessTimer === 'object' && this._stalenessTimer !== null && 'unref' in this._stalenessTimer) {
        (this._stalenessTimer as { unref(): void }).unref();
      }
      this.scheduleReconcile();
    }

    /**
     * Sets the reconcile age without a timer: a host that runs {@link RefreshIfChangedInDatabase}
     * on demand (the MCP server, which hears nothing from MJAPI's writes) gets the full reload on the
     * first such call after the last full reload is this old. Issues no query by itself, so an idle
     * host sends none. `0` turns it off. {@link StartStalenessChecks} sets the same value for hosts
     * that run the tick.
     */
    public SetReconcileInterval(reconcileIntervalMs: number): void {
      this._reconcileIntervalMs = reconcileIntervalMs > 0 ? reconcileIntervalMs : 0;
      this.scheduleReconcile(); // re-armed for a ticking host; a no-op without the tick
    }

    public StopStalenessChecks(): void {
      if (this._stalenessTimer) {
        clearInterval(this._stalenessTimer);
        this._stalenessTimer = null;
      }
      this.clearReconcileTimer();
      this._stalenessIntervalMs = 0;
      this._reconcileIntervalMs = 0;
    }

    private stampsMatch(a: UserDatabaseStamp, b: UserDatabaseStamp): boolean {
      return a.UserCount === b.UserCount && a.RoleCount === b.RoleCount && a.MaxUpdatedAt === b.MaxUpdatedAt
        && this.roleDefinitionsMatch(a, b);
    }

    private roleDefinitionsMatch(a: UserDatabaseStamp, b: UserDatabaseStamp): boolean {
      return a.RoleDefCount === b.RoleDefCount && a.RoleDefMaxUpdatedAt === b.RoleDefMaxUpdatedAt;
    }

    /**
     * Row counts and the newest update timestamp across both views, plus the same for `vwRoles`.
     * A user row's own `__mj_UpdatedAt` covers edits and deactivations; the counts cover creates
     * and deletes; the role-definition pair covers renames, which reach no user or assignment row.
     */
    private async readDatabaseStamp(provider: DatabaseProviderBase): Promise<UserDatabaseStamp | null> {
      const systemUser = await this.resolveSystemUserForCacheLoad(provider);
      return RLSSessionContext.Instance.RunWithUser(systemUser, async () => {
        try {
          const updatedAt = provider.QuoteIdentifier('__mj_UpdatedAt');
          const count = provider.QuoteIdentifier('RowCount');
          const newest = provider.QuoteIdentifier('MaxUpdatedAt');
          const scope = provider.QuoteIdentifier('Scope');
          // One round trip for both views.
          const rows = await provider.ExecuteSQL<{ Scope: string; RowCount: number; MaxUpdatedAt: Date | string | null }>(
            `SELECT 'users' AS ${scope}, COUNT(*) AS ${count}, MAX(${updatedAt}) AS ${newest} FROM ${this.viewFor(provider, USERS_ENTITY, 'vwUsers')}` +
            ` UNION ALL ` +
            `SELECT 'roles' AS ${scope}, COUNT(*) AS ${count}, MAX(${updatedAt}) AS ${newest} FROM ${this.viewFor(provider, USER_ROLES_ENTITY, 'vwUserRoles')}` +
            ` UNION ALL ` +
            `SELECT 'roledefs' AS ${scope}, COUNT(*) AS ${count}, MAX(${updatedAt}) AS ${newest} FROM ${this.viewFor(provider, ROLES_ENTITY, 'vwRoles')}`,
            undefined,
            { description: 'UserCache.readDatabaseStamp', ignoreLogging: true },
            systemUser
          );
          const users = rows?.find(r => r.Scope === 'users');
          const roles = rows?.find(r => r.Scope === 'roles');
          const roleDefs = rows?.find(r => r.Scope === 'roledefs');
          if (!users || !roles) {
            return null;
          }
          const latest = [users.MaxUpdatedAt, roles.MaxUpdatedAt].map(v => this.isoOrBlank(v)).sort().at(-1) ?? '';
          return {
            UserCount: Number(users.RowCount),
            RoleCount: Number(roles.RowCount),
            MaxUpdatedAt: latest,
            RoleDefCount: Number(roleDefs?.RowCount ?? 0),
            RoleDefMaxUpdatedAt: this.isoOrBlank(roleDefs?.MaxUpdatedAt ?? null),
          };
        } catch (e) {
          LogError(`UserCache could not read the user/role stamp: ${e instanceof Error ? e.message : String(e)}`);
          return null;
        }
      });
    }

    private isoOrBlank(value: Date | string | null): string {
      return value instanceof Date ? value.toISOString() : value ? new Date(value).toISOString() : '';
    }

    /** Stops the timers and event subscriptions this cache owns. For tests and clean shutdown. */
    public Dispose(): void {
      this.StopStalenessChecks();
      if (this._refreshTimer) {
        clearTimeout(this._refreshTimer);
        this._refreshTimer = null;
      }
      if (this._autoRefreshTimer) {
        clearTimeout(this._autoRefreshTimer);
        this._autoRefreshTimer = null;
      }
      this._autoRefreshIntervalMs = undefined;
      this._unsubscribeCacheEvents?.();
      this._unsubscribeCacheEvents = null;
      this._entityEventSubscription?.unsubscribe();
      this._entityEventSubscription = null;
      this._subscriptionGeneration++;
      this._unsubscribeUserChanges?.();
      this._unsubscribeUserChanges = null;
      this._userChangesSubscribed = false;
      this._pending.Take(UserCache.MaxUsersPerPartialRefresh); // drop what was pending
      this._retryDelayMs = 0;
      this._fullReloadReason = undefined;
      this._transactionWaitGaveUp = false;
      this._deferredAfterTimeout.clear();
      this._retriedAfterTimeout.clear();
      this._fullReloadDeferredAfterTimeout = false;
      this._fullReloadRetriedAfterTimeout = false;
      this._timedOutWriters.clear();
      this._trailingFullReload = null;
      this.clearDeferredRetry();
      this._wired = false;
    }
}
