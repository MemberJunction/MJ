import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { IMetadataProvider, IRunViewProvider, Metadata, RunView } from '@memberjunction/core';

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
    TotalOpens: number;
    UniqueUsers: number;
    LatestAt: Date | null;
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

function isLoginAuditType(typeName: string): boolean {
    const lower = typeName.toLowerCase();
    return lower.includes('login') || lower.includes('session');
}

function isFailedStatus(status: string): boolean {
    const lower = status.toLowerCase();
    return lower === 'failed' || lower === 'error' || lower === 'denied';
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

        const [usersRes, auditRes, recLogRes, convRes, aiRes, errRes, dashRes, colRes] = await rv.RunViews([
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
                MaxRows: 2000,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Prompt Runs',
                Fields: ['ID', 'UserID', 'TotalCost', '__mj_CreatedAt'],
                ExtraFilter: `__mj_CreatedAt >= '${cutoffIso}'`,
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

        const users = (usersRes.Success ? usersRes.Results : []) as RawUserRow[];
        const audits = (auditRes.Success ? auditRes.Results : []) as RawAuditRow[];
        const recLogs = (recLogRes.Success ? recLogRes.Results : []) as RawRecordLogRow[];
        const convs = (convRes.Success ? convRes.Results : []) as RawConversationRow[];
        const aiRuns = (aiRes.Success ? aiRes.Results : []) as RawPromptRunRow[];
        const errors = (errRes.Success ? errRes.Results : []) as RawErrorLogRow[];
        const dashboards = (dashRes.Success ? dashRes.Results : []) as RawNamedRow[];
        const collections = (colRes.Success ? colRes.Results : []) as RawNamedRow[];

        const snap = this.AggregateSnapshot({
            windowDays,
            now,
            users,
            audits,
            recLogs,
            convs,
            aiRuns,
            errors,
            dashboards,
            collections,
        });
        this.LatestSnapshot$.next(snap);
        return snap;
    }

    /** Pure deterministic aggregator exposed for unit testing. */
    public AggregateSnapshot(input: {
        windowDays: UsageWindowDays;
        now: Date;
        users: RawUserRow[];
        audits: RawAuditRow[];
        recLogs: RawRecordLogRow[];
        convs: RawConversationRow[];
        aiRuns: RawPromptRunRow[];
        errors: RawErrorLogRow[];
        dashboards: RawNamedRow[];
        collections: RawNamedRow[];
    }): AdminUsageSnapshot {
        const { windowDays, now, users, audits, recLogs, convs, aiRuns, errors, dashboards, collections } = input;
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

        for (const a of audits) {
            const dt = toDate(a.__mj_CreatedAt);
            const typeName = a.AuditLogType ?? 'Event';
            const status = a.Status ?? 'Complete';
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

            if (isLoginAuditType(typeName)) {
                if (isFailedStatus(status)) {
                    failedLogins++;
                } else {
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
                }
            } else if (uid && dt) {
                bumpActivity(uid, dt);
            }
        }

        const dashByUser = new Map<string, Map<string, AccessedContentItem>>();
        const colByUser = new Map<string, Map<string, AccessedContentItem>>();
        const topDashMap = new Map<string, { name: string; opens: number; users: Set<string>; latest: Date | null }>();
        const topColMap = new Map<string, { name: string; opens: number; users: Set<string>; latest: Date | null }>();
        const entityMap = new Map<string, { opens: number; users: Set<string> }>();

        for (const r of recLogs) {
            const entity = r.Entity ?? 'Unknown';
            const recId = r.RecordID ?? '';
            const uid = r.UserID?.toLowerCase() ?? '';
            const count = typeof r.TotalCount === 'number' && r.TotalCount > 0 ? r.TotalCount : 1;
            const dt = toDate(r.LatestAt);
            if (uid && dt) {
                bumpActivity(uid, dt);
            }

            let ent = entityMap.get(entity);
            if (!ent) {
                ent = { opens: 0, users: new Set<string>() };
                entityMap.set(entity, ent);
            }
            ent.opens += count;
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
                    agg = { name: displayName, opens: 0, users: new Set<string>(), latest: dt };
                    targetTop.set(lookupKey, agg);
                }
                agg.opens += count;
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
                            TotalCount: count,
                            LatestAt: dt,
                        });
                    } else {
                        existing.TotalCount += count;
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
            const cost = typeof run.TotalCost === 'number' && Number.isFinite(run.TotalCost) ? run.TotalCost : 0;
            totalAISpend += cost;
            const uid = run.UserID?.toLowerCase();
            if (uid) {
                spendByUser.set(uid, (spendByUser.get(uid) ?? 0) + cost);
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
            m: Map<string, { name: string; opens: number; users: Set<string>; latest: Date | null }>,
            entityName: string,
        ): TopContentSummary[] =>
            Array.from(m.entries())
                .map(([id, v]) => ({
                    RecordID: id,
                    Name: v.name,
                    EntityName: entityName,
                    TotalOpens: v.opens,
                    UniqueUsers: v.users.size,
                    LatestAt: v.latest,
                }))
                .sort((a, b) => b.TotalOpens - a.TotalOpens)
                .slice(0, 20);

        const dormantMembers = members.filter(
            (m) => m.IsActive && !m.IsSystemAccount && (m.DaysSinceLogin === null || m.DaysSinceLogin >= 30),
        ).length;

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
        };
    }
}
