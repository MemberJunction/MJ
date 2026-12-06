import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { RunView } from '@memberjunction/core';
import {
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    MJConversationDetailEntity,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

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
export class ChiefOfStaffFollowedSurfacesComponent extends BaseResourceComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public ErrorMessage: string | null = null;
    public SearchText = '';
    public ConnectedAccounts: MJUserConnectedAccountEntity[] = [];
    public SurfaceRows: FollowedSurfaceRow[] = [];
    public RecentActivities: MJWorkActivityEntity[] = [];
    public BusyKeys = new Set<string>();
    /**
     * Honoring Sponsor Ruling R4: Home Thread notes posted from observed work activity are kept by
     * default when turning off a surface or disconnecting an account; users can explicitly check
     * this option to also delete those Home Thread notes.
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

            this.publishAgentContext();
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.IsLoading = false;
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
            const provider = this.ProviderToUse;
            const currentUser = provider.CurrentUser;
            if (!currentUser) {
                throw new Error('No authenticated user session.');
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
            const nextEnabled = !row.IsEnabled;
            const noteIdsToDelete =
                !nextEnabled && this.DeleteHomeThreadNotesOnDisconnect
                    ? await this.loadObservedHomeThreadNoteIds(
                          `WorkSurfaceTypeID='${EscapeSQLString(row.SurfaceType.ID)}'`
                      )
                    : [];
            pref.IsEnabled = nextEnabled;
            if (nextEnabled && row.ConnectedAccount) {
                pref.UserConnectedAccountID = row.ConnectedAccount.ID;
            }
            const saved = await pref.Save();
            if (!saved) {
                this.ErrorMessage =
                    pref.LatestResult?.CompleteMessage ?? 'Unable to update work surface preference.';
            } else {
                const noteDeleteError =
                    noteIdsToDelete.length > 0
                        ? await this.deleteObservedHomeThreadNotes(currentUser.ID, noteIdsToDelete)
                        : null;
                await this.LoadData();
                if (noteDeleteError) {
                    this.ErrorMessage = noteDeleteError;
                }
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
            const currentUser = this.ProviderToUse.CurrentUser;
            if (!currentUser) {
                throw new Error('No authenticated user session.');
            }
            const boundSurfaceIds = Array.from(
                new Set(
                    this.SurfaceRows.filter(
                        (r) =>
                            r.Preference?.UserConnectedAccountID &&
                            UUIDsEqual(r.Preference.UserConnectedAccountID, account.ID)
                    ).map((r) => r.SurfaceType.ID)
                )
            );
            const accountFilterParts = [`UserConnectedAccountID='${EscapeSQLString(account.ID)}'`];
            if (boundSurfaceIds.length > 0) {
                const inClause = boundSurfaceIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                accountFilterParts.push(`WorkSurfaceTypeID IN (${inClause})`);
            }
            const noteIdsToDelete = this.DeleteHomeThreadNotesOnDisconnect
                ? await this.loadObservedHomeThreadNoteIds(`(${accountFilterParts.join(' OR ')})`)
                : [];
            account.Status = 'Disconnected';
            const saved = await account.Save();
            if (!saved) {
                this.ErrorMessage =
                    account.LatestResult?.CompleteMessage ?? 'Unable to disconnect account.';
            } else {
                const noteDeleteError =
                    noteIdsToDelete.length > 0
                        ? await this.deleteObservedHomeThreadNotes(currentUser.ID, noteIdsToDelete)
                        : null;
                await this.LoadData();
                if (noteDeleteError) {
                    this.ErrorMessage = noteDeleteError;
                }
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

    private async loadObservedHomeThreadNoteIds(extraFilter: string): Promise<string[]> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const res = await rv.RunView<{ ConversationDetailID: string | null }>({
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: `${extraFilter} AND ConversationDetailID IS NOT NULL`,
            Fields: ['ConversationDetailID'],
            ResultType: 'simple',
        });
        // I2: fail closed before saving the disconnect if the user explicitly requested Home Thread
        // note deletion and we cannot reliably enumerate the linked notes.
        if (!res.Success) {
            throw new Error(
                `Unable to look up observed Home Thread notes before disconnect: ${
                    res.ErrorMessage || 'unknown error'
                }`
            );
        }
        return Array.from(
            new Set(
                res.Results.map((r) => r.ConversationDetailID?.trim() ?? '').filter(Boolean)
            )
        );
    }

    private async deleteObservedHomeThreadNotes(
        currentUserId: string,
        detailIds: readonly string[]
    ): Promise<string | null> {
        const provider = this.ProviderToUse;
        let failedCount = 0;
        for (const detailId of detailIds) {
            const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
                'MJ: Conversation Details'
            );
            if (!(await detail.Load(detailId))) {
                continue;
            }
            if (
                !detail.UserID ||
                !UUIDsEqual(detail.UserID, currentUserId) ||
                !detail.SourceTypeID ||
                !UUIDsEqual(detail.SourceTypeID, OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID)
            ) {
                continue;
            }
            const deleted = await detail.Delete();
            if (!deleted) {
                failedCount++;
            }
        }
        if (failedCount > 0) {
            return `Disconnected successfully, but unable to delete ${failedCount} of ${detailIds.length} observed Home Thread note(s).`;
        }
        return null;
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
