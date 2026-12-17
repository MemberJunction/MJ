import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { EntityPermissionType, IMetadataProvider, IRunViewProvider, Metadata, RunView } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';

/** Row cap for the initial bulk last-login query before per-user backfill runs. */
const LAST_LOGIN_BULK_MAX_ROWS = 2000;
/** Maximum missing users backfilled individually when the bulk login query hits its cap. */
const LAST_LOGIN_BACKFILL_USER_CAP = 200;
/** Batch size for follow-up per-user last-login RunViews calls. */
const LAST_LOGIN_BACKFILL_CHUNK_SIZE = 50;

export type UsageWindowDays = 7 | 30 | 90;

export interface AccessedContentItem {
    RecordID: string;
    Name: string;
    EntityName: string;
    TotalCount: number;
    LatestAt: Date | null;
}

export interface AdminMemberSummary {
    UserID: string;
    Name: string;
    Email: string;
    Role: string;
    Initials: string;
    AvatarIndex: number;
    IsActive: boolean;
    LastLoginAt: Date | null;
    DaysSinceLogin: number | null;
    Sessions: number;
    DashboardsAccessed: number;
    CollectionsAccessed: number;
    Conversations: number;
    AISpend: number;
    /** True for built-in service accounts such as System or Anonymous (excluded from dormant seat counts by default). */
    IsSystemAccount: boolean;
    /** 30-day daily activity intensity (0..3) ordered oldest -> newest. */
    Activity30d: number[];
    RecentDashboards: AccessedContentItem[];
    RecentCollections: AccessedContentItem[];
}

export interface TopContentSummary {
    RecordID: string;
    Name: string;
    EntityName: string;
    /** Number of distinct user-record accesses recorded within the selected time window. */
    TotalOpens: number;
    /** Cumulative lifetime opens across those user-record rows. */
    LifetimeOpens: number;
    UniqueUsers: number;
    LatestAt: Date | null;
}

export interface UsageSourceStatus {
    Ok: boolean;
    Truncated: boolean;
    RowCount: number;
    MaxRows: number;
    /** True when the viewer's role permissions restrict this entity via RLS or disallow org-wide reads. */
    ScopedToViewer?: boolean;
    UnavailableReason?: string;
}

export interface AdminUsageSources {
    Users: UsageSourceStatus;
    AuditLogs: UsageSourceStatus;
    LastLogins: UsageSourceStatus;
    RecordLogs: UsageSourceStatus;
    Conversations: UsageSourceStatus;
    PromptRuns: UsageSourceStatus;
    Errors: UsageSourceStatus;
}

export interface AuditLogEntry {
    ID: string;
    UserID: string | null;
    UserName: string;
    EntityName: string;
    AuditLogType: string;
    Status: string;
    Details: string;
    CreatedAt: Date | null;
}

export interface ErrorHotspotSummary {
    Category: string;
    Count: number;
    LatestMessage: string;
    LatestAt: Date | null;
}

export interface DailyAdoptionPoint {
    DateKey: string;
    Label: string;
    ActiveUsers: number;
    Sessions: number;
}

export interface AdminUsageSnapshot {
    WindowDays: UsageWindowDays;
    LoadedAt: Date;
    TotalMembers: number;
    ActiveMembers: number;
    DormantMembers: number;
    DAU: number;
    WAU: number;
    MAU: number;
    Sessions: number;
    FailedLogins: number;
    Conversations: number;
    TotalAISpend: number;
    ErrorCount: number;
    DailyTrend: DailyAdoptionPoint[];
    Members: AdminMemberSummary[];
    TopDashboards: TopContentSummary[];
    TopCollections: TopContentSummary[];
    TopEntities: Array<{ EntityName: string; TotalOpens: number; UniqueUsers: number }>;
    AuditLogs: AuditLogEntry[];
    ErrorHotspots: ErrorHotspotSummary[];
    Sources: AdminUsageSources;
    /** True when at least one underlying query reached its row limit. */
    AnySourceTruncated: boolean;
}

interface RawUserRow {
    ID: string;
    Name: string;
    Email?: string | null;
    Type?: string | null;
    IsActive?: boolean;
}

interface RawAuditRow {
    ID: string;
    UserID?: string | null;
    User?: string | null;
    Entity?: string | null;
    AuditLogType?: string | null;
    Status?: string | null;
    Details?: string | null;
    __mj_CreatedAt?: string | Date | null;
}

interface RawRecordLogRow {
    ID: string;
    UserID?: string | null;
    Entity?: string | null;
    RecordID?: string | null;
    TotalCount?: number | null;
    LatestAt?: string | Date | null;
}

interface RawConversationRow {
    ID: string;
    UserID?: string | null;
    __mj_CreatedAt?: string | Date | null;
}

interface RawPromptRunRow {
    ID: string;
    UserID?: string | null;
    /** Per-run cost excluding child prompt executions. */
    Cost?: number | null;
    /** Deprecated rolled-up cost kept optional only for legacy test fixtures. */
    TotalCost?: number | null;
    __mj_CreatedAt?: string | Date | null;
}

interface RawErrorLogRow {
    ID: string;
    Category?: string | null;
    Message?: string | null;
    __mj_CreatedAt?: string | Date | null;
}

interface RawNamedRow {
    ID: string;
    Name: string;
}

function toDate(val: string | Date | null | undefined): Date | null {
    if (!val) return null;
    const d = val instanceof Date ? val : new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
}

function dayKey(d: Date): string {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function isBuiltInSystemAccount(name: string | null | undefined, email: string | null | undefined): boolean {
    const n = (name ?? '').trim().toLowerCase();
    const e = (email ?? '').trim().toLowerCase();
    return (
        n === 'system' ||
        n === 'anonymous' ||
        e.endsWith('@nowhere.com') ||
        e.endsWith('@magic-link.local')
    );
}

function isLoginSuccessAuditType(typeName: string): boolean {
    const lower = typeName.trim().toLowerCase();
    return lower === 'session established' || lower === 'user login' || lower === 'login';
}

function isLoginFailureAuditType(typeName: string): boolean {
    const lower = typeName.trim().toLowerCase();
    return lower === 'login failed' || lower === 'user login failed';
}

function isFailedStatus(status: string): boolean {
    const lower = status.trim().toLowerCase();
    return lower === 'failed' || lower === 'error' || lower === 'denied';
}

function defaultSourceStatus(rowCount: number, maxRows: number): UsageSourceStatus {
    return { Ok: true, Truncated: rowCount >= maxRows, RowCount: rowCount, MaxRows: maxRows };
}

/**
 * Inspects entity metadata to determine whether the signed-in user lacks read access
 * or only holds Row-Level Security filtered read access on the given entity.
 */
export function InspectViewerReadScope(
    md: IMetadataProvider | null | undefined,
    entityName: string,
): { canRead: boolean; scopedToViewer: boolean } {
    try {
        const user = md?.CurrentUser;
        const entity = md?.Entities?.find((e) => e.Name === entityName);
        if (!user || !entity) {
            return { canRead: true, scopedToViewer: false };
        }
        const perms = entity.GetUserPermisions(user);
        if (!perms?.CanRead) {
            return { canRead: false, scopedToViewer: true };
        }
        const exemptFromRls = entity.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Read);
        return { canRead: true, scopedToViewer: !exemptFromRls };
    } catch {
        return { canRead: true, scopedToViewer: false };
    }
}

function computeInitials(name: string): string {
    const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function hashAvatarIndex(seed: string): number {
    let h = 0;
    for (let i = 0; i < seed.length; i++) {
        h = (h * 31 + seed.charCodeAt(i)) | 0;
    }
    return Math.abs(h) % 6;
}

/**
 * Queries real MJ operational entities (`MJ: Users`, `MJ: Audit Logs`,
 * `MJ: User Record Logs`, `MJ: Conversations`, `MJ: AI Prompt Runs`,
 * `MJ: Error Logs`) and builds aggregated snapshots for Admin Overview widgets
 * and Admin -> Analytics & Audit views.
 */
@Injectable({ providedIn: 'root' })
export class AdminUsageAnalyticsService {
    public readonly WindowDays$ = new BehaviorSubject<UsageWindowDays>(30);
    public readonly ExportRequested$ = new Subject<void>();
    public readonly LatestSnapshot$ = new BehaviorSubject<AdminUsageSnapshot | null>(null);

    public SetWindowDays(days: UsageWindowDays): void {
        if (this.WindowDays$.value !== days) {
            this.WindowDays$.next(days);
        }
    }

    public RequestExport(): void {
        this.ExportRequested$.next();
    }

    public async LoadSnapshot(
        windowDays: UsageWindowDays = 30,
        provider?: IMetadataProvider | null,
    ): Promise<AdminUsageSnapshot> {
        const md = provider ?? Metadata.Provider;
        const rv = new RunView((md as unknown as IRunViewProvider) ?? null);
        const now = new Date();
        const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
        const cutoffIso = cutoff.toISOString();

        const convScope = InspectViewerReadScope(md, 'MJ: Conversations');
        const promptRunScope = InspectViewerReadScope(md, 'MJ: AI Prompt Runs');

        const [usersRes, auditRes, lastLoginRes, recLogRes, convRes, aiRes, errRes, dashRes, colRes] = await rv.RunViews([
            {
                EntityName: 'MJ: Users',
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                OrderBy: 'Name ASC',
                MaxRows: 1000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Audit Logs',
                Fields: ['ID', 'UserID', 'User', 'Entity', 'AuditLogType', 'Status', 'Details', '__mj_CreatedAt'],
                ExtraFilter: `__mj_CreatedAt >= '${cutoffIso}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Audit Logs',
                Fields: ['ID', 'UserID', 'AuditLogType', 'Status', '__mj_CreatedAt'],
                ExtraFilter: `AuditLogType IN ('Session Established', 'User Login', 'Login') AND Status = 'Success'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: LAST_LOGIN_BULK_MAX_ROWS,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: User Record Logs',
                Fields: ['ID', 'UserID', 'Entity', 'RecordID', 'TotalCount', 'LatestAt'],
                ExtraFilter: `LatestAt >= '${cutoffIso}'`,
                OrderBy: 'LatestAt DESC',
                MaxRows: 2000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Conversations',
                Fields: ['ID', 'UserID', '__mj_CreatedAt'],
                ExtraFilter: `__mj_CreatedAt >= '${cutoffIso}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 2000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Prompt Runs',
                Fields: ['ID', 'UserID', 'Cost', '__mj_CreatedAt'],
                ExtraFilter: `__mj_CreatedAt >= '${cutoffIso}'`,
                OrderBy: 'RunAt DESC',
                MaxRows: 2000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Error Logs',
                Fields: ['ID', 'Category', 'Message', '__mj_CreatedAt'],
                ExtraFilter: `__mj_CreatedAt >= '${cutoffIso}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 500,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Dashboards',
                Fields: ['ID', 'Name'],
                MaxRows: 500,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Collections',
                Fields: ['ID', 'Name'],
                MaxRows: 500,
                ResultType: 'simple',
            },
        ]);

        const buildSource = (
            res: { Success: boolean; Results?: unknown[]; ErrorMessage?: string },
            maxRows: number,
            scope?: { canRead: boolean; scopedToViewer: boolean },
        ): UsageSourceStatus => {
            if (scope && !scope.canRead) {
                return {
                    Ok: false,
                    Truncated: false,
                    RowCount: 0,
                    MaxRows: maxRows,
                    ScopedToViewer: true,
                    UnavailableReason: 'Your current roles do not have read access to this entity.',
                };
            }
            const count = res.Success && Array.isArray(res.Results) ? res.Results.length : 0;
            return {
                Ok: res.Success,
                Truncated: res.Success && count >= maxRows,
                RowCount: count,
                MaxRows: maxRows,
                ScopedToViewer: scope?.scopedToViewer ?? false,
                UnavailableReason: res.Success ? undefined : (res.ErrorMessage || 'Query failed'),
            };
        };

        const users = (usersRes.Success ? usersRes.Results : []) as RawUserRow[];
        const audits = (auditRes.Success ? auditRes.Results : []) as RawAuditRow[];
        const lastLoginAudits = [...((lastLoginRes.Success ? lastLoginRes.Results : []) as RawAuditRow[])];
        const lastLoginsSource = buildSource(lastLoginRes, LAST_LOGIN_BULK_MAX_ROWS);

        if (lastLoginsSource.Truncated && users.length > 0) {
            const backfilledAll = await this.backfillMissingUserLastLogins(rv, users, lastLoginAudits);
            lastLoginsSource.RowCount = lastLoginAudits.length;
            if (backfilledAll) {
                lastLoginsSource.Truncated = false;
            }
        }

        const recLogs = (recLogRes.Success ? recLogRes.Results : []) as RawRecordLogRow[];
        const convs = (convScope.canRead && convRes.Success ? convRes.Results : []) as RawConversationRow[];
        const aiRuns = (promptRunScope.canRead && aiRes.Success ? aiRes.Results : []) as RawPromptRunRow[];
        const errors = (errRes.Success ? errRes.Results : []) as RawErrorLogRow[];
        const dashboards = (dashRes.Success ? dashRes.Results : []) as RawNamedRow[];
        const collections = (colRes.Success ? colRes.Results : []) as RawNamedRow[];

        const snap = this.AggregateSnapshot({
            windowDays,
            now,
            users,
            audits,
            lastLoginAudits,
            recLogs,
            convs,
            aiRuns,
            errors,
            dashboards,
            collections,
            sources: {
                Users: buildSource(usersRes, 1000),
                AuditLogs: buildSource(auditRes, 1000),
                LastLogins: lastLoginsSource,
                RecordLogs: buildSource(recLogRes, 2000),
                Conversations: buildSource(convRes, 2000, convScope),
                PromptRuns: buildSource(aiRes, 2000, promptRunScope),
                Errors: buildSource(errRes, 500),
            },
        });
        this.LatestSnapshot$.next(snap);
        return snap;
    }

    /**
     * When the bulk last-login query hits its row cap on a busy environment, fetches the single
     * latest login row per missing non-system user so less-frequent users are not misclassified.
     */
    private async backfillMissingUserLastLogins(
        rv: RunView,
        users: RawUserRow[],
        lastLoginAudits: RawAuditRow[],
    ): Promise<boolean> {
        const seenUserIds = new UUIDSet(
            lastLoginAudits.map((row) => row.UserID).filter((id): id is string => Boolean(id)),
        );
        const missingUsers = users.filter(
            (u) => !isBuiltInSystemAccount(u.Name, u.Email) && !seenUserIds.Has(u.ID),
        );
        if (missingUsers.length === 0) {
            return true;
        }
        const toQuery = missingUsers.slice(0, LAST_LOGIN_BACKFILL_USER_CAP);
        let allSucceeded = missingUsers.length <= LAST_LOGIN_BACKFILL_USER_CAP;
        for (let i = 0; i < toQuery.length; i += LAST_LOGIN_BACKFILL_CHUNK_SIZE) {
            const chunk = toQuery.slice(i, i + LAST_LOGIN_BACKFILL_CHUNK_SIZE);
            const batch = await rv.RunViews<RawAuditRow>(
                chunk.map((u) => ({
                    EntityName: 'MJ: Audit Logs',
                    Fields: ['ID', 'UserID', 'AuditLogType', 'Status', '__mj_CreatedAt'],
                    ExtraFilter: `UserID = '${u.ID.replace(/'/g, "''")}' AND AuditLogType IN ('Session Established', 'User Login', 'Login') AND Status = 'Success'`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 1,
                    ResultType: 'simple',
                })),
            );
            for (const res of batch) {
                if (!res.Success) {
                    allSucceeded = false;
                } else if (Array.isArray(res.Results) && res.Results.length > 0) {
                    lastLoginAudits.push(res.Results[0]);
                }
            }
        }
        return allSucceeded;
    }

    /** Pure deterministic aggregator exposed for unit testing. */
    public AggregateSnapshot(input: {
        windowDays: UsageWindowDays;
        now: Date;
        users: RawUserRow[];
        audits: RawAuditRow[];
        lastLoginAudits?: RawAuditRow[];
        recLogs: RawRecordLogRow[];
        convs: RawConversationRow[];
        aiRuns: RawPromptRunRow[];
        errors: RawErrorLogRow[];
        dashboards: RawNamedRow[];
        collections: RawNamedRow[];
        sources?: Partial<AdminUsageSources>;
    }): AdminUsageSnapshot {
        const { windowDays, now, users, audits, lastLoginAudits, recLogs, convs, aiRuns, errors, dashboards, collections } = input;
        const dayMs = 24 * 60 * 60 * 1000;
        const day1Cutoff = now.getTime() - dayMs;
        const day7Cutoff = now.getTime() - 7 * dayMs;
        const day30Cutoff = now.getTime() - 30 * dayMs;

        const dashNames = new Map(dashboards.map((d) => [d.ID.toLowerCase(), d.Name]));
        const colNames = new Map(collections.map((c) => [c.ID.toLowerCase(), c.Name]));
        const userNameById = new Map(users.map((u) => [u.ID.toLowerCase(), u.Name]));

        const dauSet = new Set<string>();
        const wauSet = new Set<string>();
        const mauSet = new Set<string>();
        const activeInWindow = new Set<string>();

        const sessionsByUser = new Map<string, number>();
        const lastLoginByUser = new Map<string, Date>();
        const activityGridByUser = new Map<string, Map<string, number>>();
        const dailyUsers = new Map<string, Set<string>>();
        const dailySessions = new Map<string, number>();

        const bumpActivity = (uid: string, dt: Date | null): void => {
            if (!uid || !dt) return;
            const key = uid.toLowerCase();
            activeInWindow.add(key);
            const t = dt.getTime();
            if (t >= day1Cutoff) dauSet.add(key);
            if (t >= day7Cutoff) wauSet.add(key);
            if (t >= day30Cutoff) mauSet.add(key);

            const dk = dayKey(dt);
            let daySet = dailyUsers.get(dk);
            if (!daySet) {
                daySet = new Set<string>();
                dailyUsers.set(dk, daySet);
            }
            daySet.add(key);

            let userDays = activityGridByUser.get(key);
            if (!userDays) {
                userDays = new Map<string, number>();
                activityGridByUser.set(key, userDays);
            }
            userDays.set(dk, (userDays.get(dk) ?? 0) + 1);
        };

        let totalSessions = 0;
        let failedLogins = 0;
        const auditEntries: AuditLogEntry[] = [];

        for (const a of lastLoginAudits ?? []) {
            const dt = toDate(a.__mj_CreatedAt);
            const uid = a.UserID?.toLowerCase() ?? null;
            const typeName = a.AuditLogType ?? '';
            const status = a.Status ?? 'Success';
            if (uid && dt && isLoginSuccessAuditType(typeName) && !isFailedStatus(status)) {
                const prev = lastLoginByUser.get(uid);
                if (!prev || dt.getTime() > prev.getTime()) {
                    lastLoginByUser.set(uid, dt);
                }
            }
        }

        for (const a of audits) {
            const dt = toDate(a.__mj_CreatedAt);
            const typeName = a.AuditLogType ?? 'Event';
            const status = a.Status ?? 'Success';
            const uid = a.UserID?.toLowerCase() ?? null;

            auditEntries.push({
                ID: a.ID,
                UserID: a.UserID ?? null,
                UserName: a.User ?? (uid ? userNameById.get(uid) ?? uid : 'System'),
                EntityName: a.Entity ?? 'MJ: Users',
                AuditLogType: typeName,
                Status: status,
                Details: a.Details ?? '',
                CreatedAt: dt,
            });

            if (isLoginFailureAuditType(typeName) || (isLoginSuccessAuditType(typeName) && isFailedStatus(status))) {
                failedLogins++;
            } else if (isLoginSuccessAuditType(typeName)) {
                totalSessions++;
                if (dt) {
                    const dk = dayKey(dt);
                    dailySessions.set(dk, (dailySessions.get(dk) ?? 0) + 1);
                }
                if (uid) {
                    sessionsByUser.set(uid, (sessionsByUser.get(uid) ?? 0) + 1);
                    const prev = lastLoginByUser.get(uid);
                    if (dt && (!prev || dt.getTime() > prev.getTime())) {
                        lastLoginByUser.set(uid, dt);
                    }
                    bumpActivity(uid, dt);
                }
            } else if (uid && dt) {
                bumpActivity(uid, dt);
            }
        }

        const dashByUser = new Map<string, Map<string, AccessedContentItem>>();
        const colByUser = new Map<string, Map<string, AccessedContentItem>>();
        const topDashMap = new Map<string, { name: string; windowOpens: number; lifetimeOpens: number; users: Set<string>; latest: Date | null }>();
        const topColMap = new Map<string, { name: string; windowOpens: number; lifetimeOpens: number; users: Set<string>; latest: Date | null }>();
        const entityMap = new Map<string, { opens: number; users: Set<string> }>();

        for (const r of recLogs) {
            const entity = r.Entity ?? 'Unknown';
            const recId = r.RecordID ?? '';
            const uid = r.UserID?.toLowerCase() ?? '';
            const lifetimeCount = typeof r.TotalCount === 'number' && r.TotalCount > 0 ? r.TotalCount : 1;
            const dt = toDate(r.LatestAt);
            if (uid && dt) {
                bumpActivity(uid, dt);
            }

            let ent = entityMap.get(entity);
            if (!ent) {
                ent = { opens: 0, users: new Set<string>() };
                entityMap.set(entity, ent);
            }
            ent.opens += 1;
            if (uid) ent.users.add(uid);

            const isDashboard = entity === 'MJ: Dashboards' || entity === 'Dashboards';
            const isCollection = entity === 'MJ: Collections' || entity === 'Collections';
            if ((isDashboard || isCollection) && recId) {
                const lookupKey = recId.toLowerCase();
                const displayName = isDashboard
                    ? dashNames.get(lookupKey) ?? recId
                    : colNames.get(lookupKey) ?? recId;

                const targetTop = isDashboard ? topDashMap : topColMap;
                let agg = targetTop.get(lookupKey);
                if (!agg) {
                    agg = { name: displayName, windowOpens: 0, lifetimeOpens: 0, users: new Set<string>(), latest: dt };
                    targetTop.set(lookupKey, agg);
                }
                agg.windowOpens += 1;
                agg.lifetimeOpens += lifetimeCount;
                if (uid) agg.users.add(uid);
                if (dt && (!agg.latest || dt.getTime() > agg.latest.getTime())) {
                    agg.latest = dt;
                }

                if (uid) {
                    const userBucket = isDashboard ? dashByUser : colByUser;
                    let map = userBucket.get(uid);
                    if (!map) {
                        map = new Map<string, AccessedContentItem>();
                        userBucket.set(uid, map);
                    }
                    const existing = map.get(lookupKey);
                    if (!existing) {
                        map.set(lookupKey, {
                            RecordID: recId,
                            Name: displayName,
                            EntityName: entity,
                            TotalCount: lifetimeCount,
                            LatestAt: dt,
                        });
                    } else {
                        existing.TotalCount += lifetimeCount;
                        if (dt && (!existing.LatestAt || dt.getTime() > existing.LatestAt.getTime())) {
                            existing.LatestAt = dt;
                        }
                    }
                }
            }
        }

        const convsByUser = new Map<string, number>();
        for (const c of convs) {
            const uid = c.UserID?.toLowerCase();
            if (uid) {
                convsByUser.set(uid, (convsByUser.get(uid) ?? 0) + 1);
                bumpActivity(uid, toDate(c.__mj_CreatedAt));
            }
        }

        const spendByUser = new Map<string, number>();
        let totalAISpend = 0;
        for (const run of aiRuns) {
            // Sum per-run Cost (excluding children) so parent + child runs are never double-counted.
            const rawCost = typeof run.Cost === 'number' && Number.isFinite(run.Cost) ? run.Cost : 0;
            totalAISpend += rawCost;
            const uid = run.UserID?.toLowerCase();
            if (uid) {
                spendByUser.set(uid, (spendByUser.get(uid) ?? 0) + rawCost);
            }
        }

        const errMap = new Map<string, ErrorHotspotSummary>();
        for (const e of errors) {
            const cat = e.Category?.trim() || 'General';
            const dt = toDate(e.__mj_CreatedAt);
            const prev = errMap.get(cat);
            if (!prev) {
                errMap.set(cat, {
                    Category: cat,
                    Count: 1,
                    LatestMessage: e.Message ?? '',
                    LatestAt: dt,
                });
            } else {
                prev.Count++;
                if (dt && (!prev.LatestAt || dt.getTime() > prev.LatestAt.getTime())) {
                    prev.LatestAt = dt;
                    prev.LatestMessage = e.Message ?? prev.LatestMessage;
                }
            }
        }

        const last30Keys: string[] = [];
        for (let i = 29; i >= 0; i--) {
            last30Keys.push(dayKey(new Date(now.getTime() - i * dayMs)));
        }

        const members: AdminMemberSummary[] = users.map((u) => {
            const uid = u.ID.toLowerCase();
            const lastLogin = lastLoginByUser.get(uid) ?? null;
            const daysSince = lastLogin ? Math.max(0, Math.floor((now.getTime() - lastLogin.getTime()) / dayMs)) : null;
            const userDayMap = activityGridByUser.get(uid);
            const activity30d = last30Keys.map((dk) => {
                const count = userDayMap?.get(dk) ?? 0;
                if (count === 0) return 0;
                if (count <= 2) return 1;
                if (count <= 5) return 2;
                return 3;
            });
            const recentDash = Array.from(dashByUser.get(uid)?.values() ?? []).sort((a, b) => b.TotalCount - a.TotalCount);
            const recentCol = Array.from(colByUser.get(uid)?.values() ?? []).sort((a, b) => b.TotalCount - a.TotalCount);

            return {
                UserID: u.ID,
                Name: u.Name,
                Email: u.Email ?? '',
                Role: u.Type?.trim() || 'User',
                Initials: computeInitials(u.Name),
                AvatarIndex: hashAvatarIndex(u.ID || u.Name),
                IsActive: u.IsActive !== false,
                LastLoginAt: lastLogin,
                DaysSinceLogin: daysSince,
                Sessions: sessionsByUser.get(uid) ?? 0,
                DashboardsAccessed: recentDash.length,
                CollectionsAccessed: recentCol.length,
                Conversations: convsByUser.get(uid) ?? 0,
                AISpend: Number((spendByUser.get(uid) ?? 0).toFixed(4)),
                IsSystemAccount: isBuiltInSystemAccount(u.Name, u.Email),
                Activity30d: activity30d,
                RecentDashboards: recentDash,
                RecentCollections: recentCol,
            };
        });

        members.sort((a, b) => b.Sessions - a.Sessions || b.AISpend - a.AISpend || a.Name.localeCompare(b.Name));

        const trendDays = Math.min(windowDays, 14);
        const dailyTrend: DailyAdoptionPoint[] = [];
        for (let i = trendDays - 1; i >= 0; i--) {
            const d = new Date(now.getTime() - i * dayMs);
            const dk = dayKey(d);
            dailyTrend.push({
                DateKey: dk,
                Label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`,
                ActiveUsers: dailyUsers.get(dk)?.size ?? 0,
                Sessions: dailySessions.get(dk) ?? 0,
            });
        }

        const toTopList = (
            m: Map<string, { name: string; windowOpens: number; lifetimeOpens: number; users: Set<string>; latest: Date | null }>,
            entityName: string,
        ): TopContentSummary[] =>
            Array.from(m.entries())
                .map(([id, v]) => ({
                    RecordID: id,
                    Name: v.name,
                    EntityName: entityName,
                    TotalOpens: v.windowOpens,
                    LifetimeOpens: v.lifetimeOpens,
                    UniqueUsers: v.users.size,
                    LatestAt: v.latest,
                }))
                .sort((a, b) => b.TotalOpens - a.TotalOpens || b.LifetimeOpens - a.LifetimeOpens)
                .slice(0, 20);

        const dormantMembers = members.filter(
            (m) => m.IsActive && !m.IsSystemAccount && (m.DaysSinceLogin === null || m.DaysSinceLogin >= 30),
        ).length;

        const sources: AdminUsageSources = {
            Users: input.sources?.Users ?? defaultSourceStatus(users.length, 1000),
            AuditLogs: input.sources?.AuditLogs ?? defaultSourceStatus(audits.length, 1000),
            LastLogins: input.sources?.LastLogins ?? defaultSourceStatus((lastLoginAudits ?? []).length, 2000),
            RecordLogs: input.sources?.RecordLogs ?? defaultSourceStatus(recLogs.length, 2000),
            Conversations: input.sources?.Conversations ?? defaultSourceStatus(convs.length, 2000),
            PromptRuns: input.sources?.PromptRuns ?? defaultSourceStatus(aiRuns.length, 2000),
            Errors: input.sources?.Errors ?? defaultSourceStatus(errors.length, 500),
        };
        const anySourceTruncated = Object.values(sources).some((s) => s.Truncated);

        return {
            WindowDays: windowDays,
            LoadedAt: now,
            TotalMembers: users.length,
            ActiveMembers: activeInWindow.size,
            DormantMembers: dormantMembers,
            DAU: dauSet.size,
            WAU: wauSet.size,
            MAU: mauSet.size,
            Sessions: totalSessions,
            FailedLogins: failedLogins,
            Conversations: convs.length,
            TotalAISpend: Number(totalAISpend.toFixed(2)),
            ErrorCount: errors.length,
            DailyTrend: dailyTrend,
            Members: members,
            TopDashboards: toTopList(topDashMap, 'MJ: Dashboards'),
            TopCollections: toTopList(topColMap, 'MJ: Collections'),
            TopEntities: Array.from(entityMap.entries())
                .map(([EntityName, v]) => ({ EntityName, TotalOpens: v.opens, UniqueUsers: v.users.size }))
                .sort((a, b) => b.TotalOpens - a.TotalOpens)
                .slice(0, 15),
            AuditLogs: auditEntries,
            ErrorHotspots: Array.from(errMap.values()).sort((a, b) => b.Count - a.Count),
            Sources: sources,
            AnySourceTruncated: anySourceTruncated,
        };
    }
}
