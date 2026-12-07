import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { Metadata, ResolveMJAPIURL, RunView } from '@memberjunction/core';
import {
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, TrimTrailingSlashes, UUIDMap } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
    CompleteOAuthPendingConnection,
    LaunchOAuthConsentPopup,
    ParseUrlOriginSafe,
    SanitizeConnectedAccountIconClass,
} from '../ConnectedAccounts/connected-accounts-helpers';

/** OAuth provider availability option returned by `GET /oauth/connected-accounts/providers`. */
export interface ConnectedAccountProviderOption {
    TypeId?: string;
    Provider: string;
    Slug: string;
    IconClass: string;
    AuthFlow?: string;
    EnabledForOrg: boolean;
    Configured: boolean;
    Available: boolean;
}

interface RawOAuthProviderAvailability {
    typeId?: string;
    provider?: string;
    name?: string;
    slug?: string;
    code?: string;
    iconClass?: string | null;
    authFlow?: string;
    enabledForOrg?: boolean;
    configured?: boolean;
    available?: boolean;
}

/** Allowed external OAuth authorization hostnames matching supported work surface providers. */
const ALLOWED_OAUTH_AUTHORIZE_HOSTS: readonly string[] = Object.freeze([
    'login.microsoftonline.com',
    'accounts.google.com',
    'slack.com',
    'zoom.us',
]);
/** Display view-model combining a work surface registry row with the user's own opt-in preference. */
export interface FollowedSurfaceRow {
    SurfaceType: MJWorkSurfaceTypeEntity;
    Preference: MJUserWorkSurfacePreferenceEntity | null;
    ConnectedAccount: MJUserConnectedAccountEntity | null;
    IsEnabled: boolean;
    IncludeDirectMessages: boolean;
    SelectedChannels: WorkSurfaceSelectedChannel[];
    Exclusions: WorkSurfaceExclusionRules;
    DailyCostCapUSD: number;
    DailySpendUSD: number;
    LastSyncedAt: Date | null;
    LastError: string | null;
}

/**
 * Chief of Staff "What Is Followed" page (Master Plan §8A / Wave 9).
 *
 * Shows strictly the signed-in user's own:
 * 1. Connected external accounts (`MJ: User Connected Accounts`) with one-click Disconnect.
 * 2. Every available work surface (`MJ: Work Surface Types`) and the user's opt-in state,
 *    selected channels, direct-message toggle, exclusions, and daily USD spend cap
 *    (`MJ: User Work Surface Preferences`).
 * 3. Latest observed activity items (`MJ: Work Activities` — references and short summaries only;
 *    raw message bodies are never stored) with Dismiss and Delete actions.
 *
 * Safety boundary: exposes only read/search/refresh client tools to the co-agent; toggling
 * surfaces, disconnecting accounts, or deleting activity stay strictly human-driven in the UI.
 */
@RegisterClass(BaseResourceComponent, 'ChiefOfStaffFollowedSurfaces')
@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-followed-surfaces',
    templateUrl: './chief-of-staff-followed-surfaces.component.html',
    styleUrls: ['./chief-of-staff-pages.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffFollowedSurfacesComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private cleanupOAuthPopup: (() => void) | null = null;

    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public SearchText = '';
    public ConnectedAccounts: MJUserConnectedAccountEntity[] = [];
    public AvailableProviders: ConnectedAccountProviderOption[] = [];
    public SurfaceRows: FollowedSurfaceRow[] = [];
    public RecentActivities: MJWorkActivityEntity[] = [];
    public BusyKeys = new Set<string>();

    public get EnabledSurfaceCount(): number {
        return this.SurfaceRows.filter((r) => r.IsEnabled).length;
    }

    public get ConnectedAccountCount(): number {
        return this.ConnectedAccounts.filter((a) => a.Status === 'Connected').length;
    }

    public get ConnectableProviders(): ConnectedAccountProviderOption[] {
        return this.AvailableProviders.filter(
            (opt) =>
                opt.EnabledForOrg &&
                (opt.AuthFlow === 'OAuth2 PKCE' || opt.AuthFlow === 'OAuth2') &&
                !this.IsProviderConnected(opt.Provider)
        );
    }

    public IsProviderConnected(provider: string): boolean {
        return this.ConnectedAccounts.some((acct) => acct.Status === 'Connected' && acct.Type === provider);
    }

    public get FilteredActivities(): MJWorkActivityEntity[] {
        const q = this.SearchText.trim().toLowerCase();
        if (!q) {
            return this.RecentActivities;
        }
        return this.RecentActivities.filter(
            (a) =>
                (a.SubjectOrTitle ?? '').toLowerCase().includes(q) ||
                (a.Summary ?? '').toLowerCase().includes(q) ||
                (a.WorkSurfaceType ?? '').toLowerCase().includes(q) ||
                (a.ActivityKind ?? '').toLowerCase().includes(q)
        );
    }

    public override async GetResourceDisplayName(): Promise<string> {
        return 'What Is Followed';
    }

    public override async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-binoculars';
    }

    public async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const qp = this.GetQueryParams();
        if (qp['search']) {
            this.SearchText = qp['search'];
        }
        this.registerAgentTools();
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    public override ngOnDestroy(): void {
        this.cleanupOAuthPopupListener();
        super.ngOnDestroy();
    }

    public async LoadData(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse;
            const currentUserId = md.CurrentUser?.ID?.trim() ?? null;
            const ownerFilter = currentUserId ? `UserID='${EscapeSQLString(currentUserId)}'` : '1 = 0';
            const rv = RunView.FromMetadataProvider(md);
            const [accountsRes, typesRes, prefsRes, activitiesRes] = await rv.RunViews([
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    OrderBy: 'Type ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
                    ExtraFilter: 'IsActive = 1',
                    OrderBy: 'Category ASC, Name ASC',
                    ResultType: 'entity_object',
                },
                {
                    EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    ResultType: 'entity_object',
                },
                {
                    EntityName: WORK_ACTIVITY_ENTITY_NAME,
                    ExtraFilter: ownerFilter,
                    OrderBy: 'OccurredAt DESC',
                    MaxRows: 50,
                    ResultType: 'entity_object',
                },
            ]);

            this.ConnectedAccounts = accountsRes.Success
                ? (accountsRes.Results as MJUserConnectedAccountEntity[])
                : [];
            const surfaceTypes = typesRes.Success
                ? (typesRes.Results as MJWorkSurfaceTypeEntity[])
                : [];
            const preferences = prefsRes.Success
                ? (prefsRes.Results as MJUserWorkSurfacePreferenceEntity[])
                : [];
            this.RecentActivities = activitiesRes.Success
                ? (activitiesRes.Results as MJWorkActivityEntity[])
                : [];

            const prefBySurfaceId = new UUIDMap<MJUserWorkSurfacePreferenceEntity>();
            for (const p of preferences) {
                prefBySurfaceId.Set(p.WorkSurfaceTypeID, p);
            }
            const accountByProvider = new Map<string, MJUserConnectedAccountEntity>();
            for (const acct of this.ConnectedAccounts) {
                if (acct.Status === 'Connected' && acct.Type) {
                    accountByProvider.set(acct.Type, acct);
                }
            }

            this.SurfaceRows = surfaceTypes.map((st) => {
                const pref = prefBySurfaceId.Get(st.ID) ?? null;
                const acct = st.ConnectedAccountProvider
                    ? (accountByProvider.get(st.ConnectedAccountProvider) ?? null)
                    : null;
                const selectedChannels =
                    SafeJSONParse<WorkSurfaceSelectedChannel[]>(pref?.SelectedChannelsJSON ?? '') ?? [];
                const exclusions =
                    SafeJSONParse<WorkSurfaceExclusionRules>(pref?.ExclusionsJSON ?? '') ?? {};
                return {
                    SurfaceType: st,
                    Preference: pref,
                    ConnectedAccount: acct,
                    IsEnabled: Boolean(pref?.IsEnabled),
                    IncludeDirectMessages: Boolean(pref?.IncludeDirectMessages),
                    SelectedChannels: Array.isArray(selectedChannels) ? selectedChannels : [],
                    Exclusions: exclusions && typeof exclusions === 'object' ? exclusions : {},
                    DailyCostCapUSD: Number(pref?.DailyCostCapUSD ?? st.DefaultDailyCostCapUSD ?? 1),
                    DailySpendUSD: Number(pref?.DailySpendUSD ?? 0),
                    LastSyncedAt: pref?.LastSyncedAt ?? null,
                    LastError: pref?.LastError ?? null,
                };
            });

            await this.loadAvailableOAuthProviders();
            this.publishAgentContext();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public async ConnectAccount(option: ConnectedAccountProviderOption): Promise<void> {
        const key = `connect:${option.Slug}`;
        if (!option.Available || this.BusyKeys.has(key)) {
            return;
        }
        const conn = this.resolveApiConnection();
        const expectedOrigin = conn ? ParseUrlOriginSafe(conn.BaseUrl) : null;
        if (!conn || !expectedOrigin) {
            this.ErrorMessage = 'API connection origin is unavailable for OAuth sign-in.';
            this.cdr.markForCheck();
            return;
        }

        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const response = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(option.Slug)}/start`, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${conn.Token}`,
                },
                body: JSON.stringify({ origin: window.location.origin }),
            });
            const data = (await response.json()) as {
                authorizeUrl?: string;
                launchUrl?: string;
                errorMessage?: string;
            };
            if (!response.ok || !data.authorizeUrl) {
                throw new Error(data.errorMessage || `Unable to start ${option.Provider} connection flow.`);
            }

            this.cleanupOAuthPopupListener();
            this.cleanupOAuthPopup = LaunchOAuthConsentPopup({
                AuthorizeUrl: data.authorizeUrl,
                LaunchUrl: data.launchUrl ?? null,
                AllowedAuthorizeHosts: ALLOWED_OAUTH_AUTHORIZE_HOSTS,
                ExpectedOrigin: expectedOrigin,
                ExpectedTypeCode: option.Slug,
                WindowName: 'mj-connected-account-oauth',
                OnComplete: (payload) => {
                    this.cleanupOAuthPopup = null;
                    if (payload.status === 'pending_completion' && payload.code && payload.state) {
                        void this.completeOAuthConnection(conn, option, payload.code, payload.state, key);
                    } else if (payload.status === 'connected') {
                        this.BusyKeys.delete(key);
                        void this.LoadData();
                    } else {
                        this.BusyKeys.delete(key);
                        this.ErrorMessage = payload.error || `Unable to connect ${option.Provider}.`;
                        this.cdr.markForCheck();
                    }
                },
                OnManualClose: () => {
                    this.cleanupOAuthPopup = null;
                    this.BusyKeys.delete(key);
                    this.cdr.markForCheck();
                },
            });
            if (!this.cleanupOAuthPopup) {
                this.BusyKeys.delete(key);
                this.ErrorMessage = 'Popup was blocked by the browser. Please allow popups and try again.';
                this.cdr.markForCheck();
            }
        } catch (error) {
            this.cleanupOAuthPopupListener();
            this.BusyKeys.delete(key);
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
            this.cdr.markForCheck();
        }
    }

    public OnSearchChange(value: string): void {
        this.SearchText = value;
        this.UpdateQueryParams({ search: value.trim() ? value.trim() : null });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public async ToggleSurface(row: FollowedSurfaceRow): Promise<void> {
        const key = `surface:${row.SurfaceType.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = new Metadata(); // global-provider-ok: Angular browser explorer resource uses default client provider
            const currentUser = md.CurrentUser;
            if (!currentUser) {
                throw new Error('No authenticated user session.');
            }
            const pref =
                row.Preference ??
                (await md.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME
                ));
            if (!row.Preference) {
                pref.UserID = currentUser.ID;
                pref.WorkSurfaceTypeID = row.SurfaceType.ID;
                pref.DailyCostCapUSD = row.SurfaceType.DefaultDailyCostCapUSD;
            }
            const nextEnabled = !row.IsEnabled;
            pref.IsEnabled = nextEnabled;
            if (nextEnabled && row.ConnectedAccount) {
                pref.UserConnectedAccountID = row.ConnectedAccount.ID;
            }
            const saved = await pref.Save();
            if (!saved) {
                this.ErrorMessage =
                    pref.LatestResult?.CompleteMessage ?? 'Unable to update work surface preference.';
            } else {
                await this.LoadData();
            }
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public async DisconnectAccount(account: MJUserConnectedAccountEntity): Promise<void> {
        const key = `acct:${account.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const conn = this.resolveApiConnection();
            const typeLabel = account.Type ?? (account as { Provider?: string }).Provider ?? '';
            const slug = this.providerToSlug(typeLabel);
            if (!conn || !slug) {
                throw new Error(`API connection is unavailable to disconnect ${typeLabel || 'account'} securely.`);
            }
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(slug)}/disconnect`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({ accountId: account.ID }),
                }
            );
            if (!resp.ok) {
                const body = (await resp.json().catch(() => ({}))) as { errorMessage?: string };
                throw new Error(body.errorMessage || `Unable to disconnect ${typeLabel || 'account'}.`);
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public async DismissActivity(activity: MJWorkActivityEntity): Promise<void> {
        const key = `act:${activity.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            activity.AttentionStatus = 'Dismissed';
            const saved = await activity.Save();
            if (!saved) {
                this.ErrorMessage =
                    activity.LatestResult?.CompleteMessage ?? 'Unable to dismiss activity item.';
            } else {
                await this.LoadData();
            }
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(key);
            this.cdr.markForCheck();
        }
    }

    public FormatExclusionCount(exclusions: WorkSurfaceExclusionRules): number {
        return (
            (exclusions.senders?.length ?? 0) +
            (exclusions.domains?.length ?? 0) +
            (exclusions.channels?.length ?? 0) +
            (exclusions.folders?.length ?? 0) +
            (exclusions.labels?.length ?? 0) +
            (exclusions.sensitivityLabels?.length ?? 0)
        );
    }

    private resolveApiConnection(): { BaseUrl: string; Token: string } | null {
        const provider = this.ProviderToUse;
        if (!(provider instanceof GraphQLDataProvider)) {
            return null;
        }
        const cfg = provider.ConfigData;
        const explicitUrl = ResolveMJAPIURL(cfg?.MJAPIURL);
        const fallbackUrl = cfg?.URL ? TrimTrailingSlashes(cfg.URL.replace(/\/graphql\/?$/i, '')) : '';
        const baseUrl = explicitUrl || fallbackUrl;
        const token = cfg?.Token?.trim() ?? '';
        if (!baseUrl || !token) {
            return null;
        }
        return { BaseUrl: TrimTrailingSlashes(baseUrl), Token: token };
    }

    private async completeOAuthConnection(
        conn: { BaseUrl: string; Token: string },
        option: ConnectedAccountProviderOption,
        code: string,
        state: string,
        busyKey: string
    ): Promise<void> {
        try {
            const completed = await CompleteOAuthPendingConnection({
                BaseUrl: conn.BaseUrl,
                Token: conn.Token,
                TypeCode: option.Slug,
                Code: code,
                State: state,
            });
            if (!completed.Success) {
                throw new Error(completed.ErrorMessage || `Unable to complete ${option.Provider} connection.`);
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(busyKey);
            this.cdr.markForCheck();
        }
    }

    private async loadAvailableOAuthProviders(): Promise<void> {
        const conn = this.resolveApiConnection();
        if (!conn) {
            this.AvailableProviders = [];
            return;
        }
        try {
            const response = await fetch(`${conn.BaseUrl}/oauth/connected-accounts/providers`, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${conn.Token}`,
                    Accept: 'application/json',
                },
            });
            if (!response.ok) {
                return;
            }
            const data = (await response.json()) as { providers?: RawOAuthProviderAvailability[] };
            const items = Array.isArray(data.providers) ? data.providers : [];
            this.AvailableProviders = items
                .filter((item) => Boolean((item.provider || item.name) && (item.slug || item.code)))
                .map((item) => {
                    const name = item.provider || item.name || '';
                    const slug = item.slug || item.code || '';
                    return {
                        TypeId: item.typeId ?? '',
                        Provider: name,
                        Slug: slug,
                        IconClass: SanitizeConnectedAccountIconClass(item.iconClass, this.providerIconClass(name)),
                        AuthFlow: item.authFlow ?? 'OAuth2 PKCE',
                        EnabledForOrg: Boolean(item.enabledForOrg),
                        Configured: Boolean(item.configured),
                        Available: Boolean(item.available),
                    };
                });
        } catch {
            // Non-fatal: keep existing provider availability when server endpoint is unreachable.
        }
    }

    private cleanupOAuthPopupListener(): void {
        if (this.cleanupOAuthPopup) {
            this.cleanupOAuthPopup();
            this.cleanupOAuthPopup = null;
        }
    }

    private providerToSlug(provider: string): string | null {
        const matched = this.AvailableProviders.find(
            (p) => p.Provider.toLowerCase() === provider.trim().toLowerCase()
        );
        if (matched?.Slug) {
            return matched.Slug;
        }
        const compact = provider.trim().toLowerCase().replace(/[\s_-]+/g, '');
        return compact || null;
    }

    private providerIconClass(provider: string): string {
        switch (provider) {
            case 'Microsoft 365':
                return 'fa-brands fa-microsoft';
            case 'Google':
                return 'fa-brands fa-google';
            case 'Slack':
                return 'fa-brands fa-slack';
            case 'Zoom':
                return 'fa-solid fa-video';
            default:
                return 'fa-solid fa-plug';
        }
    }

    private publishAgentContext(): void {
        this.navigationService.SetAgentContext(this, {
            Page: 'followed-surfaces',
            ConnectedAccountCount: this.ConnectedAccountCount,
            EnabledSurfaceCount: this.EnabledSurfaceCount,
            TotalSurfaceCount: this.SurfaceRows.length,
            RecentActivityCount: this.RecentActivities.length,
            VisibleActivityCount: this.FilteredActivities.length,
            SearchText: this.SearchText,
        });
    }

    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshFollowedSurfaces',
                Description: 'Reload connected accounts, followed work surfaces, and recent observed activity.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.LoadData();
                    return {
                        Success: true,
                        Data: {
                            ConnectedAccountCount: this.ConnectedAccountCount,
                            EnabledSurfaceCount: this.EnabledSurfaceCount,
                            RecentActivityCount: this.RecentActivities.length,
                        },
                    };
                },
            },
            {
                Name: 'SearchFollowedActivity',
                Description: 'Filter the recent observed activity list on the What Is Followed page.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'Search text; empty string clears.' },
                    },
                    required: ['query'],
                },
                Handler: async (params) => {
                    const q = typeof params['query'] === 'string' ? params['query'] : '';
                    this.OnSearchChange(q);
                    return {
                        Success: true,
                        Data: {
                            SearchText: this.SearchText,
                            VisibleActivityCount: this.FilteredActivities.length,
                        },
                    };
                },
            },
        ]);
    }
}

export function LoadChiefOfStaffFollowedSurfaces(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
