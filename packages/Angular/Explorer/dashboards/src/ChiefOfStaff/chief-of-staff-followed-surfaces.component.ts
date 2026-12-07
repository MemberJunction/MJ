import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { ResolveMJAPIURL, RunView } from '@memberjunction/core';
import {
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    WorkSurfaceDisconnectConnectedAccountOperation,
    WorkSurfaceDisconnectPreferenceOperation,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse, TrimTrailingSlashes, UUIDMap } from '@memberjunction/global';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** Explicit confirmation prompt state for destructive disconnect actions (SF4). */
export interface PendingDisconnectConfirmation {
    Kind: 'surface' | 'account';
    Title: string;
    Message: string;
    ConfirmLabel: string;
    /** Snapshotted at prompt time so toggling the checkbox afterwards cannot diverge from the confirmed action. */
    DeleteHomeThreadNotes: boolean;
    SurfaceRow?: FollowedSurfaceRow;
    Account?: MJUserConnectedAccountEntity;
}

/** OAuth provider availability option returned by `GET /oauth/connected-accounts/providers`. */
export interface ConnectedAccountProviderOption {
    Provider: MJUserConnectedAccountEntity['Provider'];
    Slug: 'microsoft365' | 'google' | 'slack' | 'zoom';
    IconClass: string;
    EnabledForOrg: boolean;
    Configured: boolean;
    Available: boolean;
}

interface RawOAuthProviderAvailability {
    provider?: MJUserConnectedAccountEntity['Provider'];
    slug?: 'microsoft365' | 'google' | 'slack' | 'zoom';
    enabledForOrg?: boolean;
    configured?: boolean;
    available?: boolean;
}

interface OAuthPopupCompletionMessage {
    type?: string;
    provider?: string;
    slug?: string;
    status?: 'pending_completion' | 'error';
    code?: string | null;
    state?: string | null;
    externalEmail?: string | null;
    error?: string | null;
}

/** Standard OAuth consent popup window width in CSS pixels. */
const DEFAULT_OAUTH_POPUP_WIDTH_PX = 600;
/** Standard OAuth consent popup window height in CSS pixels. */
const DEFAULT_OAUTH_POPUP_HEIGHT_PX = 720;
/** Polling interval (ms) checking whether the user closed the OAuth popup manually. */
const OAUTH_POPUP_CLOSE_POLL_MS = 400;
/** Allowed external OAuth authorization hostnames matching supported connected account providers. */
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
    /** Name of the organization administrator who enabled this surface for the user (R1). */
    AdminOptedInByName: string | null;
    /** Timestamp when an organization administrator enabled this surface for the user (R1). */
    AdminOptedInAt: Date | null;
    /** Timestamp when the user explicitly switched this surface off (R1 sticky opt-out). */
    UserOptedOutAt: Date | null;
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
    private oauthMessageListener: ((event: MessageEvent) => void) | null = null;
    private oauthPopupRef: Window | null = null;
    private oauthPopupCloseTimer: ReturnType<typeof setInterval> | null = null;

    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public SearchText = '';
    public ConnectedAccounts: MJUserConnectedAccountEntity[] = [];
    public AvailableProviders: ConnectedAccountProviderOption[] = [];
    public SurfaceRows: FollowedSurfaceRow[] = [];
    public RecentActivities: MJWorkActivityEntity[] = [];
    public BusyKeys = new Set<string>();
    /** Active confirmation dialog before executing a destructive surface turn-off or account disconnect (SF4). */
    public PendingConfirmation: PendingDisconnectConfirmation | null = null;
    /**
     * Honoring Sponsor Ruling R4: Home Thread notes posted from observed work activity are kept by
     * default when turning off a surface or disconnecting an account; users can explicitly check
     * this option to also delete those Home Thread notes on the server.
     */
    public DeleteHomeThreadNotesOnDisconnect = false;

    public get EnabledSurfaceCount(): number {
        return this.SurfaceRows.filter((r) => r.IsEnabled).length;
    }

    public get ConnectedAccountCount(): number {
        return this.ConnectedAccounts.filter((a) => a.Status === 'Connected').length;
    }

    /** Enabled work surfaces that were switched on by an organization administrator (R1 visible notice). */
    public get AdminEnabledSurfaces(): FollowedSurfaceRow[] {
        return this.SurfaceRows.filter(
            (r) => r.IsEnabled && Boolean(r.AdminOptedInAt || r.AdminOptedInByName)
        );
    }

    public get ConnectableProviders(): ConnectedAccountProviderOption[] {
        return this.AvailableProviders.filter(
            (opt) => opt.EnabledForOrg && !this.IsProviderConnected(opt.Provider)
        );
    }

    public IsProviderConnected(provider: MJUserConnectedAccountEntity['Provider']): boolean {
        return this.ConnectedAccounts.some((acct) => acct.Status === 'Connected' && acct.Provider === provider);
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
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const [accountsRes, typesRes, prefsRes, activitiesRes] = await rv.RunViews([
                {
                    EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                    OrderBy: 'Provider ASC',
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
                    ResultType: 'entity_object',
                },
                {
                    EntityName: WORK_ACTIVITY_ENTITY_NAME,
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
                if (acct.Status === 'Connected') {
                    accountByProvider.set(acct.Provider, acct);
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
                    DailyCostCapUSD: Number(
                        pref?.DailyCostCapUSD ?? st.DefaultDailyCostCapUSD ?? DEFAULT_SURFACE_DAILY_COST_CAP_USD
                    ),
                    DailySpendUSD: Number(pref?.DailySpendUSD ?? 0),
                    LastSyncedAt: pref?.LastSyncedAt ?? null,
                    LastError: pref?.LastError ?? null,
                    AdminOptedInByName: pref?.AdminOptedInByUser?.trim() || null,
                    AdminOptedInAt: pref?.AdminOptedInAt ?? null,
                    UserOptedOutAt: pref?.UserOptedOutAt ?? null,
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
        const expectedOrigin = conn ? this.parseOrigin(conn.BaseUrl) : null;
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
            if (!this.isSafeAuthorizeUrl(data.authorizeUrl)) {
                throw new Error(`Refused unsafe OAuth authorization URL returned for ${option.Provider}.`);
            }
            let popupTargetUrl = data.authorizeUrl;
            if (data.launchUrl) {
                if (!this.isSafeLaunchUrl(data.launchUrl, expectedOrigin, option.Slug)) {
                    throw new Error(`Refused untrusted OAuth launch URL returned for ${option.Provider}.`);
                }
                popupTargetUrl = data.launchUrl;
            }

            this.cleanupOAuthPopupListener();
            const left = Math.max(0, Math.round((window.screen.width - DEFAULT_OAUTH_POPUP_WIDTH_PX) / 2));
            const top = Math.max(0, Math.round((window.screen.height - DEFAULT_OAUTH_POPUP_HEIGHT_PX) / 2));
            const popup = window.open(
                popupTargetUrl,
                'mj-connected-account-oauth',
                `width=${DEFAULT_OAUTH_POPUP_WIDTH_PX},height=${DEFAULT_OAUTH_POPUP_HEIGHT_PX},left=${left},top=${top},popup=yes`
            );
            if (!popup) {
                this.cleanupOAuthPopupListener();
                this.BusyKeys.delete(key);
                this.ErrorMessage = 'Popup was blocked by the browser. Please allow popups and try again.';
                this.cdr.markForCheck();
                return;
            }
            this.oauthPopupRef = popup;

            this.oauthMessageListener = (event: MessageEvent) => {
                if (!expectedOrigin || event.origin !== expectedOrigin) {
                    return;
                }
                if (!this.oauthPopupRef || event.source !== this.oauthPopupRef) {
                    return;
                }
                const payload = event.data as OAuthPopupCompletionMessage | null;
                if (!payload || payload.type !== 'mj-connected-account-oauth-complete') {
                    return;
                }
                if (payload.slug !== option.Slug) {
                    return;
                }
                this.cleanupOAuthPopupListener();
                if (payload.status === 'pending_completion' && payload.code && payload.state) {
                    void this.completeOAuthConnection(conn, option, payload.code, payload.state, key);
                } else {
                    this.BusyKeys.delete(key);
                    this.ErrorMessage = payload.error || `Unable to connect ${option.Provider}.`;
                    this.cdr.markForCheck();
                }
            };
            window.addEventListener('message', this.oauthMessageListener);

            this.oauthPopupCloseTimer = setInterval(() => {
                if (this.oauthPopupRef?.closed) {
                    this.cleanupOAuthPopupListener();
                    this.BusyKeys.delete(key);
                    this.cdr.markForCheck();
                }
            }, OAUTH_POPUP_CLOSE_POLL_MS);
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

    /**
     * Prompts for confirmation before turning an active surface off (SF4), or turns an inactive
     * surface on immediately.
     */
    public RequestToggleSurface(row: FollowedSurfaceRow): void {
        if (!row.IsEnabled) {
            void this.ToggleSurface(row);
            return;
        }
        const deleteNotes = this.DeleteHomeThreadNotesOnDisconnect;
        const notesEffect = deleteNotes
            ? 'and permanently delete observed notes posted to your Home Thread from this surface'
            : 'while keeping previously posted Home Thread notes as your history';
        this.PendingConfirmation = {
            Kind: 'surface',
            Title: `Turn off ${row.SurfaceType.Name}?`,
            Message: `Turning off ${row.SurfaceType.Name} will clear its recorded activity rows ${notesEffect}. Your connected account's OAuth tokens remain active for any other surfaces sharing that account. Administrators will not be able to re-enable this surface over your choice.`,
            ConfirmLabel: deleteNotes
                ? 'Turn Off, Clear Activity & Delete Notes'
                : 'Turn Off & Clear Activity',
            DeleteHomeThreadNotes: deleteNotes,
            SurfaceRow: row,
        };
        this.cdr.markForCheck();
    }

    /** Prompts for explicit confirmation before disconnecting a connected external account (SF4). */
    public RequestDisconnectAccount(account: MJUserConnectedAccountEntity): void {
        const deleteNotes = this.DeleteHomeThreadNotesOnDisconnect;
        const notesEffect = deleteNotes
            ? 'and permanently delete observed Home Thread notes from every surface linked to this account'
            : 'while keeping previously posted Home Thread notes as your history';
        this.PendingConfirmation = {
            Kind: 'account',
            Title: `Disconnect ${account.Provider}?`,
            Message: `Disconnecting this ${account.Provider} account deletes its OAuth tokens, turns off every work surface using this account, and clears their recorded activity rows ${notesEffect}.`,
            ConfirmLabel: deleteNotes
                ? 'Disconnect, Remove Tokens & Delete Notes'
                : 'Disconnect & Remove Tokens',
            DeleteHomeThreadNotes: deleteNotes,
            Account: account,
        };
        this.cdr.markForCheck();
    }

    public CancelPendingConfirmation(): void {
        this.PendingConfirmation = null;
        this.cdr.markForCheck();
    }

    public async ConfirmPendingAction(): Promise<void> {
        const pending = this.PendingConfirmation;
        this.PendingConfirmation = null;
        this.cdr.markForCheck();
        if (!pending) {
            return;
        }
        if (pending.Kind === 'surface' && pending.SurfaceRow) {
            await this.ToggleSurface(pending.SurfaceRow, pending.DeleteHomeThreadNotes);
        } else if (pending.Kind === 'account' && pending.Account) {
            await this.DisconnectAccount(pending.Account, pending.DeleteHomeThreadNotes);
        }
    }

    public async ToggleSurface(row: FollowedSurfaceRow, deleteNotesOverride?: boolean): Promise<void> {
        const key = `surface:${row.SurfaceType.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const provider = this.ProviderToUse;
            const currentUser = provider.CurrentUser;
            if (!currentUser) {
                throw new Error('No authenticated user session.');
            }
            const nextEnabled = !row.IsEnabled;

            if (!nextEnabled && row.Preference) {
                // B2 / SF4: run disconnect & optional R4 note cleanup atomically via the server Remote Operation.
                const opRes = await new WorkSurfaceDisconnectPreferenceOperation().Execute(
                    {
                        PreferenceID: row.Preference.ID,
                        DeleteHomeThreadNotes: deleteNotesOverride ?? this.DeleteHomeThreadNotesOnDisconnect,
                    },
                    { provider }
                );
                if (!opRes.Success || !opRes.Output?.Success) {
                    this.ErrorMessage =
                        opRes.Output?.ErrorMessage ??
                        opRes.ErrorMessage ??
                        'Unable to turn off work surface preference.';
                } else {
                    await this.LoadData();
                }
                return;
            }

            const pref =
                row.Preference ??
                (await provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME
                ));
            if (!row.Preference) {
                pref.UserID = currentUser.ID;
                pref.WorkSurfaceTypeID = row.SurfaceType.ID;
                pref.DailyCostCapUSD = row.SurfaceType.DefaultDailyCostCapUSD;
            }
            pref.IsEnabled = true;
            if (row.ConnectedAccount) {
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

    public async DisconnectAccount(
        account: MJUserConnectedAccountEntity,
        deleteNotesOverride?: boolean
    ): Promise<void> {
        const key = `acct:${account.ID}`;
        if (this.BusyKeys.has(key)) {
            return;
        }
        this.BusyKeys.add(key);
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const provider = this.ProviderToUse;
            if (!provider.CurrentUser) {
                throw new Error('No authenticated user session.');
            }
            // B2 / SF4 / N2: disconnect via the server Remote Operation, which delegates to the
            // canonical DisconnectUserConnectedAccounts flow (provider revocation + atomic token/surface
            // purge + optional R4 Home Thread note cleanup).
            const opRes = await new WorkSurfaceDisconnectConnectedAccountOperation().Execute(
                {
                    ConnectedAccountID: account.ID,
                    DeleteHomeThreadNotes: deleteNotesOverride ?? this.DeleteHomeThreadNotesOnDisconnect,
                },
                { provider }
            );
            if (!opRes.Success || !opRes.Output?.Success) {
                this.ErrorMessage =
                    opRes.Output?.ErrorMessage ??
                    opRes.ErrorMessage ??
                    'Unable to disconnect account.';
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

    public OnDeleteHomeThreadNotesToggle(event: Event): void {
        if (event.target instanceof HTMLInputElement) {
            this.DeleteHomeThreadNotesOnDisconnect = event.target.checked;
            this.cdr.markForCheck();
        }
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

    private parseOrigin(url: string): string | null {
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return null;
            }
            return parsed.origin;
        } catch {
            return null;
        }
    }

    private async completeOAuthConnection(
        conn: { BaseUrl: string; Token: string },
        option: ConnectedAccountProviderOption,
        code: string,
        state: string,
        busyKey: string
    ): Promise<void> {
        try {
            const resp = await fetch(
                `${conn.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(option.Slug)}/complete`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${conn.Token}`,
                    },
                    body: JSON.stringify({ code, state }),
                }
            );
            const data = (await resp.json().catch(() => ({}))) as { success?: boolean; errorMessage?: string };
            if (!resp.ok || !data.success) {
                throw new Error(data.errorMessage || `Unable to complete ${option.Provider} connection.`);
            }
            await this.LoadData();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.BusyKeys.delete(busyKey);
            this.cdr.markForCheck();
        }
    }

    private isSafeAuthorizeUrl(rawUrl: string): boolean {
        try {
            const parsed = new URL(rawUrl);
            if (parsed.protocol !== 'https:') {
                return false;
            }
            const hostname = parsed.hostname.toLowerCase();
            return ALLOWED_OAUTH_AUTHORIZE_HOSTS.includes(hostname);
        } catch {
            return false;
        }
    }

    private isSafeLaunchUrl(
        rawUrl: string,
        expectedOrigin: string,
        expectedSlug: ConnectedAccountProviderOption['Slug']
    ): boolean {
        try {
            const parsed = new URL(rawUrl);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return false;
            }
            if (parsed.origin.toLowerCase() !== expectedOrigin.toLowerCase()) {
                return false;
            }
            return parsed.pathname.toLowerCase().endsWith(`/oauth/connected-accounts/${expectedSlug}/start-redirect`);
        } catch {
            return false;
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
                .filter(
                    (item): item is Required<RawOAuthProviderAvailability> =>
                        Boolean(item.provider && item.slug)
                )
                .map((item) => ({
                    Provider: item.provider,
                    Slug: item.slug,
                    IconClass: this.providerIconClass(item.provider),
                    EnabledForOrg: Boolean(item.enabledForOrg),
                    Configured: Boolean(item.configured),
                    Available: Boolean(item.available),
                }));
        } catch {
            // Non-fatal: keep existing provider availability when server endpoint is unreachable.
        }
    }

    private cleanupOAuthPopupListener(): void {
        if (this.oauthMessageListener) {
            window.removeEventListener('message', this.oauthMessageListener);
            this.oauthMessageListener = null;
        }
        if (this.oauthPopupCloseTimer !== null) {
            clearInterval(this.oauthPopupCloseTimer);
            this.oauthPopupCloseTimer = null;
        }
        this.oauthPopupRef = null;
    }

    private providerIconClass(provider: MJUserConnectedAccountEntity['Provider']): string {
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
