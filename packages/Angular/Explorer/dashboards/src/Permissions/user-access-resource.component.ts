import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { Metadata, NormalizedPermission, PermissionAction } from '@memberjunction/core';
import { PermissionEngine, ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';

import { ValidateStringParam } from '../shared/agent-tool-validation';
import {
    PermissionsDomainGroup,
    PermissionsUserOption,
    GroupPermissionsByDomain,
    LoadPermissionsUsers,
    ResolvePermissionsUser,
} from './permissions-shared';
import {
    BuildPermissionsNotFoundError,
    BuildUserAccessAgentContext,
    ResolvePermissionsCandidate,
} from './permissions-agent-context';

/**
 * User Access Report resource — one of three tabs in the Permissions admin application.
 * Lets an admin pick any user and see every resource that user has access to across
 * every registered permission domain. Powered by `PermissionEngine.GetAllUserPermissions`.
 */
@RegisterClass(BaseResourceComponent, 'PermissionsUserAccessResource')
@Component({
    standalone: false,
    selector: 'mj-permissions-user-access-resource',
    templateUrl: './user-access-resource.component.html',
    styleUrls: ['./permissions-resource.component.css'],
})
export class PermissionsUserAccessResourceComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private static readonly PREFS_SETTING = 'mj.permissions.userAccess.prefs.v1';

    Users: PermissionsUserOption[] = [];
    SelectedUserId: string | null = null;
    SelectedUserName: string | null = null;
    SelectedUserRoles: string[] = [];
    DomainGroups: PermissionsDomainGroup[] = [];
    IsLoadingUsers = true;
    IsLoadingPermissions = false;
    ErrorMessage: string | null = null;
    SearchFilter = '';
    SelectedDomainFilter: string | null = null;

    get FilteredDomainGroups(): PermissionsDomainGroup[] {
        const q = this.SearchFilter.trim().toLowerCase();
        return this.DomainGroups
            .filter(g => !this.SelectedDomainFilter || g.DomainName === this.SelectedDomainFilter)
            .map(g => {
                if (!q) return g;
                const rows = g.Rows.filter(r =>
                    (r.ResourceName || '').toLowerCase().includes(q) ||
                    (r.ResourceID || '').toLowerCase().includes(q) ||
                    (r.ResourceType || '').toLowerCase().includes(q) ||
                    r.Actions.some(a => a.toLowerCase().includes(q)) ||
                    g.DomainName.toLowerCase().includes(q)
                );
                return { ...g, Rows: rows, Count: rows.length };
            })
            .filter(g => g.Rows.length > 0);
    }

    ToggleDomainFilter(domainName: string): void {
        this.SelectedDomainFilter = this.SelectedDomainFilter === domainName ? null : domainName;
        if (this.SelectedDomainFilter) {
            const target = this.DomainGroups.find(g => g.DomainName === domainName);
            if (target && !target.Expanded) {
                target.Expanded = true;
            }
        }
        this.cdr.detectChanges();
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'User Access Report';
    }

    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-user';
    }

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<{ SelectedUserId?: string }>(
            PermissionsUserAccessResourceComponent.PREFS_SETTING,
            {},
            (raw) => {
                const u = raw['SelectedUserId'];
                return typeof u === 'string' && u.length > 0 ? { SelectedUserId: u } : {};
            },
        );
        const qp = this.GetQueryParams();
        this.SelectedUserId = qp['userId'] || prefs.SelectedUserId || null;
        await this.LoadUsers();
        this.NotifyLoadComplete();
    }

    ngAfterViewInit(): void {
        this.registerAgentClientTools();
        this.publishAgentContext();
    }

    override ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(PermissionsUserAccessResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const nextUserId = params['userId'];
        if (nextUserId && !UUIDsEqual(nextUserId, this.SelectedUserId)) {
            void this.OnUserChanged(nextUserId);
        }
    }

    // ================================================================
    // AI Agent Context & Client Tools
    //
    // 🚨 SAFETY BOUNDARY — READ-ONLY / REVIEW ONLY 🚨
    // User Access Report is a security-sensitive surface that reveals every
    // resource a chosen user can access across all permission domains. The agent
    // context and client tools registered here are strictly READ-ONLY: select a
    // user to review, search/filter the user picker, and expand/collapse a domain
    // group. The agent CANNOT grant or revoke permissions, mutate any domain,
    // impersonate the selected user, alter audit records, or bulk-export effective
    // permissions — those operations are DELIBERATELY NOT exposed and must remain
    // human-initiated. Context exposes only the selected user's DISPLAY name (never
    // a credential), per-domain accessible-resource counts, and BOUNDED samples of
    // resource / user / role names.
    // ================================================================

    /**
     * Publish the current user-access state to the AI agent. Re-invoked on every
     * meaningful state change (user selection, permission load, group toggle). The
     * shaping lives in the pure {@link buildUserAccessAgentContext} helper.
     */
    private publishAgentContext(): void {
        const context = BuildUserAccessAgentContext({
            SelectedUserId: this.SelectedUserId,
            SelectedUserName: this.SelectedUserName,
            SelectedUserRoles: this.SelectedUserRoles,
            DomainSummaries: this.DomainGroups.map((g) => ({
                DomainName: g.DomainName,
                ResourceCount: g.Count,
                Expanded: g.Expanded,
                ResourceNames: g.Rows.map((r) => r.ResourceName ?? r.ResourceType).filter((n): n is string => !!n),
            })),
            TotalResourceCount: this.TotalCount,
            AvailableUserNames: this.Users.map((u) => u.Name),
            AvailableUserCount: this.Users.length,
            IsLoadingPermissions: this.IsLoadingPermissions,
        });
        this.navigationService.SetAgentContext(this, context);
    }

    /** User candidates (id+name) for the tolerant id→name→contains resolver. */
    private userCandidates(): { ID: string; Name: string }[] {
        return this.Users.map((u) => ({ ID: u.ID, Name: u.Name }));
    }

    /**
     * Resolve an agent-supplied user reference: id → name → email → name-contains.
     * Returns the matched option or null. Augments {@link resolvePermissionsCandidate}
     * with an email match (the user picker shows emails too).
     */
    private resolveUserRef(input: string): PermissionsUserOption | null {
        const needle = (input ?? '').trim().toLowerCase();
        if (!needle) return null;
        const byCandidate = ResolvePermissionsCandidate(input, this.userCandidates());
        if (byCandidate) {
            return this.Users.find((u) => UUIDsEqual(u.ID, byCandidate.ID)) ?? null;
        }
        // Fall back to an exact/contains email match.
        return (
            this.Users.find((u) => u.Email.trim().toLowerCase() === needle) ??
            this.Users.find((u) => u.Email.toLowerCase().includes(needle)) ??
            null
        );
    }

    /**
     * Register the read-only / review client tools the agent may invoke. Every
     * Handler is tolerant: validates input and returns
     * `{ Success: false, ErrorMessage }` rather than throwing.
     */
    private registerAgentClientTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SelectUserForPermissionReview',
                Description:
                    'Select a user (by ID, display name, or email) and load their effective permissions across all domains for review. Read-only — does not grant, revoke, or impersonate.',
                ParameterSchema: {
                    type: 'object',
                    properties: { userId: { type: 'string', description: 'The ID, display name, or email of the user to review' } },
                    required: ['userId'],
                },
                Handler: async (params: Record<string, unknown>) => this.handleSelectUserTool(params),
            },
            {
                Name: 'SearchAccessibleUsers',
                Description:
                    'Read-only: search the selectable users by a name or email substring. Returns the matching user display names — does not select or modify anything.',
                ParameterSchema: {
                    type: 'object',
                    properties: { query: { type: 'string', description: 'Case-insensitive substring to match against user name or email' } },
                    required: ['query'],
                },
                Handler: async (params: Record<string, unknown>) => this.handleSearchUsersTool(params),
            },
            {
                Name: 'TogglePermissionDomainGroup',
                Description:
                    'Expand or collapse a permission domain group in the current report. Read-only UI control — does not mutate data. Requires the domain name.',
                ParameterSchema: {
                    type: 'object',
                    properties: { domainName: { type: 'string', description: 'The domain group name to toggle' } },
                    required: ['domainName'],
                },
                Handler: async (params: Record<string, unknown>) => this.handleToggleGroupTool(params),
            },
        ]);
    }

    private async handleSelectUserTool(
        params: Record<string, unknown>
    ): Promise<{ Success: boolean; Data?: unknown; ErrorMessage?: string }> {
        const user = ValidateStringParam(params?.['userId'], 'userId');
        if (!user.ok) return user.result;
        if (!user.value.trim()) {
            return { Success: false, ErrorMessage: 'userId is required.' };
        }

        const match = this.resolveUserRef(user.value);
        if (!match) {
            return { Success: false, ErrorMessage: BuildPermissionsNotFoundError(user.value, 'user', this.userCandidates()) };
        }

        this.SelectedUserName = match.Name;
        await this.OnUserChanged(match.ID);
        this.publishAgentContext();

        if (this.ErrorMessage) {
            return { Success: false, ErrorMessage: this.ErrorMessage };
        }
        return {
            Success: true,
            Data: {
                SelectedUserName: this.SelectedUserName,
                TotalAccessibleResourceCount: this.TotalCount,
                DomainGroupCount: this.DomainGroups.length,
            },
        };
    }

    private handleSearchUsersTool(params: Record<string, unknown>): { Success: boolean; Data?: unknown; ErrorMessage?: string } {
        const q = ValidateStringParam(params?.['query'], 'query');
        if (!q.ok) return q.result;
        const needle = q.value.trim().toLowerCase();
        if (!needle) {
            return { Success: false, ErrorMessage: 'query is required.' };
        }
        const matches = this.Users.filter(
            (u) => u.Name.toLowerCase().includes(needle) || u.Email.toLowerCase().includes(needle)
        );
        return { Success: true, Data: { MatchCount: matches.length, Matches: matches.slice(0, 25).map((u) => u.Name) } };
    }

    private handleToggleGroupTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const domain = ValidateStringParam(params?.['domainName'], 'domainName');
        if (!domain.ok) return domain.result;

        const candidates = this.DomainGroups.map((g) => ({ ID: g.DomainName, Name: g.DomainName }));
        const match = ResolvePermissionsCandidate(domain.value, candidates);
        if (!match) {
            return { Success: false, ErrorMessage: BuildPermissionsNotFoundError(domain.value, 'domain group', candidates) };
        }
        const group = this.DomainGroups.find((g) => g.DomainName === match.Name)!;
        this.ToggleGroup(group);
        this.publishAgentContext();
        return { Success: true };
    }

    async LoadUsers(): Promise<void> {
        this.IsLoadingUsers = true;
        this.ErrorMessage = null;
        try {
            this.Users = await LoadPermissionsUsers(this.ProviderToUse);
            const md = this.ProviderToUse;
            const requestedId = this.SelectedUserId;
            const matchedRequested = requestedId ? this.Users.find((u) => UUIDsEqual(u.ID, requestedId)) : undefined;
            this.SelectedUserId = matchedRequested?.ID ?? md.CurrentUser?.ID ?? null;
            this.SelectedUserName = this.SelectedUserId
                ? this.Users.find((u) => UUIDsEqual(u.ID, this.SelectedUserId))?.Name ?? md.CurrentUser?.Name ?? null
                : null;
            if (this.SelectedUserId) {
                await this.loadPermissionsForSelectedUser();
            }
        } catch (e) {
            this.ErrorMessage = `Error loading users: ${e instanceof Error ? e.message : String(e)}`;
        }
        this.IsLoadingUsers = false;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link LoadUsers}. */
    async loadUsers(): Promise<void> {
        return this.LoadUsers();
    }

    async OnUserChanged(userId: string): Promise<void> {
        this.SelectedUserId = userId;
        this.SelectedUserName = this.Users.find((u) => UUIDsEqual(u.ID, userId))?.Name ?? this.SelectedUserName;
        WriteUserJsonSettingDebounced(PermissionsUserAccessResourceComponent.PREFS_SETTING, { SelectedUserId: userId });
        this.UpdateQueryParams({ userId });
        await this.loadPermissionsForSelectedUser();
    }

    private async loadPermissionsForSelectedUser(): Promise<void> {
        this.IsLoadingPermissions = true;
        this.ErrorMessage = null;
        this.cdr.detectChanges();

        try {
            const user = await ResolvePermissionsUser(this.SelectedUserId!, this.Users, this.ProviderToUse);
            if (!user) {
                this.ErrorMessage = 'Could not load roles for the selected user.';
                this.DomainGroups = [];
                this.IsLoadingPermissions = false;
                this.cdr.detectChanges();
                return;
            }

            this.SelectedUserRoles = (user.UserRoles ?? []).map((ur) => ur.Role).filter((n): n is string => !!n);
            const rows = await PermissionEngine.Instance.GetAllUserPermissions(user);
            const orderMap = new Map<string, number>();
            for (const d of PermissionEngine.Instance.Domains) {
                orderMap.set(d.Name, d.DisplayOrder ?? 999);
            }
            this.DomainGroups = GroupPermissionsByDomain(rows, orderMap);
        } catch (e) {
            this.ErrorMessage = `Error loading permissions: ${e instanceof Error ? e.message : String(e)}`;
            this.DomainGroups = [];
        }

        this.IsLoadingPermissions = false;
        this.cdr.detectChanges();
        this.publishAgentContext();
    }

    ToggleGroup(group: PermissionsDomainGroup): void {
        group.Expanded = !group.Expanded;
        this.cdr.detectChanges();
    }

    /** Accordion-driven handler — SETS the emitted expanded value (vs. ToggleGroup's flip). */
    public OnGroupExpandedChange(group: PermissionsDomainGroup, expanded: boolean): void {
        group.Expanded = expanded;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnGroupExpandedChange}. */
    public onGroupExpandedChange(group: PermissionsDomainGroup, expanded: boolean): void {
        return this.OnGroupExpandedChange(group, expanded);
    }

    TrackByDomain(_index: number, group: PermissionsDomainGroup): string {
        return group.DomainName;
    }

    TrackByPermission(_index: number, row: NormalizedPermission): string {
        return row.SourceRecordID ?? `${row.DomainName}|${row.ResourceType}|${row.ResourceID ?? ''}|${row.GranteeID ?? ''}`;
    }

    ActionsLabel(actions: PermissionAction[]): string {
        return actions.join(', ');
    }

    get TotalCount(): number {
        return this.DomainGroups.reduce((sum, g) => sum + g.Count, 0);
    }
}

/** Tree-shaking prevention — referenced from `public-api.ts`. */
export function LoadPermissionsUserAccessResource(): void {
    // intentionally empty
}
