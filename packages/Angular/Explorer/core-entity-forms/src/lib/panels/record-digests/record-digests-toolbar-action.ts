import { type IRunViewProvider, LogError, RunView } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import {
    BaseFormToolbarAction,
    type FormToolbarActionLifecycleContext,
    RegisterFormToolbarAction,
} from '@memberjunction/ng-base-forms';
import {
    RecordDigestDrawerService,
    type RecordDigestDrawerRef,
} from './record-digest-drawer.service';
import {
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
} from './record-digest-type-cache';

/**
 * Global pluggable form toolbar action (`Key: 'digests'`, `EntityScope: '*'`, `Order: 68`, `Pinnable: true`).
 *
 * - Strictly NOT in `DEFAULT_PINNED_TOOLBAR_ACTIONS` — lives in the toolbar's More (`...`) menu
 *   until pinned by the user via `UserInfoEngine`.
 * - Zero per-record network queries when unpinned or on entities with 0 configured digest types.
 * - Clicking opens {@link RecordDigestDrawerService} resolved from `ctx.Injector`, keeping
 *   `@memberjunction/ng-base-forms` completely decoupled from `@memberjunction/ng-record-digests`.
 */
@RegisterFormToolbarAction({
    Key: 'digests',
    EntityScope: '*',
    MenuLabel: 'Digests',
    Description: 'View or generate AI digests for this record',
    Icon: 'fa-solid fa-book-open-reader',
    Mode: 'read',
    Placement: 'actions',
    Order: 68,
    Pinnable: true,
})
export class RecordDigestsToolbarAction extends BaseFormToolbarAction {
    private activeDrawerRef: RecordDigestDrawerRef | null = null;
    private catalogLoadRequested = false;

    public override IsApplicable(ctx: FormToolbarActionLifecycleContext): boolean {
        if (!ctx.Record?.IsSaved || !ctx.EntityInfo) {
            return false;
        }
        const types = GetActiveDigestTypesForEntitySync(ctx.Provider, ctx.EntityInfo.ID);
        if (types === null) {
            this.triggerCatalogLoadOnce(ctx);
            return false;
        }
        return types.length > 0;
    }

    public override async OnPrewarm(ctx: FormToolbarActionLifecycleContext): Promise<void> {
        const record = ctx.Record;
        if (!record?.IsSaved || !record.EntityInfo) {
            ctx.SetBadge(undefined);
            return;
        }

        // Never run per-record network queries when unpinned in the More (...) overflow menu.
        if (!ctx.IsPinned && !ctx.IsVisibleOnBar) {
            return;
        }

        const types = GetActiveDigestTypesForEntitySync(ctx.Provider, record.EntityInfo.ID);
        if (!types || types.length === 0) {
            ctx.SetBadge(undefined);
            return;
        }

        try {
            const count = await this.fetchReadyDigestCount(ctx);
            ctx.SetBadge(count > 0 ? count : undefined);
            ctx.RequestChangeDetection();
        } catch (err) {
            LogError(
                `RecordDigestsToolbarAction.OnPrewarm failed for ${record.EntityInfo.Name}: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    public override async OnPinStateChanged(
        ctx: FormToolbarActionLifecycleContext,
        isPinned: boolean,
    ): Promise<void> {
        if (isPinned) {
            await this.OnPrewarm(ctx);
        }
    }

    public override async OnRecordRefreshed(ctx: FormToolbarActionLifecycleContext): Promise<void> {
        await this.OnPrewarm(ctx);
    }

    public override OnExecute(ctx: FormToolbarActionLifecycleContext): void {
        if (this.activeDrawerRef) {
            this.activeDrawerRef.Close();
            return;
        }
        const drawerService = ctx.Injector?.get(RecordDigestDrawerService, null);
        if (!drawerService || !ctx.Record || !ctx.EntityInfo) {
            return;
        }

        ctx.SetActive(true);
        ctx.RequestChangeDetection();

        this.activeDrawerRef = drawerService.Open({
            Record: ctx.Record,
            EntityInfo: ctx.EntityInfo,
            Provider: ctx.Provider,
            OnClosed: () => {
                this.activeDrawerRef = null;
                ctx.SetActive(false);
                ctx.RequestChangeDetection();
            },
            OnDigestUpdated: () => {
                if (ctx.IsPinned || ctx.IsVisibleOnBar) {
                    void this.OnPrewarm(ctx);
                }
            },
        });
    }

    public override OnDestroy(): void {
        this.activeDrawerRef?.Close();
        this.activeDrawerRef = null;
    }

    private triggerCatalogLoadOnce(ctx: FormToolbarActionLifecycleContext): void {
        if (this.catalogLoadRequested) {
            return;
        }
        this.catalogLoadRequested = true;
        void EnsureDigestTypesLoaded(ctx.Provider).then(() => {
            ctx.RequestChangeDetection();
            if (this.IsApplicable(ctx) && (ctx.IsPinned || ctx.IsVisibleOnBar)) {
                void this.OnPrewarm(ctx);
            }
        });
    }

    private async fetchReadyDigestCount(ctx: FormToolbarActionLifecycleContext): Promise<number> {
        const rv = new RunView(ctx.Provider as unknown as IRunViewProvider);
        const entityId = EscapeSQLString(ctx.EntityInfo.ID);
        const recordId = EscapeSQLString(ctx.Record.PrimaryKey.ToCompactURLSegment());
        const res = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Record Digests',
            Fields: ['ID'],
            ExtraFilter: `EntityID = '${entityId}' AND RecordID = '${recordId}' AND Status = 'Ready'`,
            ResultType: 'simple',
        });
        return res.Success ? (res.Results?.length ?? 0) : 0;
    }
}

/** Tree-shaking anchor retained by CoreCustomFormsModule & manifests. */
export function LoadRecordDigestsToolbarAction(): void {
    // Importing this module executes @RegisterFormToolbarAction for Key 'digests'.
}
