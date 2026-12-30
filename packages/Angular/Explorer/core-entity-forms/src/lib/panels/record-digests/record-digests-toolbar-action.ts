import { LogError } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { RecordDigestGetHistoryOperation } from '@memberjunction/core-entities';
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
    NotifyRecordDigestUpdated,
} from './record-digest-type-cache';

const MAX_BADGE_HISTORY_ROWS = 25; // Upper bound on authorized history entries inspected for the pinned toolbar badge

/**
 * Global pluggable form toolbar action (`Key: 'digests'`, `EntityScope: '*'`, `Order: 68`, `Pinnable: true`).
 *
 * - Strictly NOT in `DEFAULT_PINNED_TOOLBAR_ACTIONS` — lives in the toolbar's More (`...`) menu
 *   until pinned by the user via `UserInfoEngine`.
 * - Zero per-record network queries when unpinned or on entities with 0 configured digest types.
 * - Uses server-authorized `RecordDigest.GetHistory` (never raw restricted `MJ: Record Digests` queries).
 * - Clicking opens {@link RecordDigestDrawerService} resolved from `ctx.Injector`, keeping
 *   `@memberjunction/ng-base-forms` completely decoupled from Record Digests UI packages.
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
    private prewarmSeq = 0;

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

        const seq = ++this.prewarmSeq;
        const expectedEntityId = record.EntityInfo.ID;
        const expectedRecordId = record.PrimaryKey.ToCompactURLSegment();
        try {
            const count = await this.fetchAuthorizedDigestCount(ctx, record.EntityInfo.Name, expectedRecordId);
            if (
                seq !== this.prewarmSeq ||
                !UUIDsEqual(ctx.Record?.EntityInfo?.ID, expectedEntityId) ||
                ctx.Record?.PrimaryKey?.ToCompactURLSegment() !== expectedRecordId
            ) {
                return;
            }
            ctx.SetBadge(count > 0 ? count : undefined);
            ctx.RequestChangeDetection();
        } catch (err) {
            if (seq === this.prewarmSeq) {
                LogError(
                    `RecordDigestsToolbarAction.OnPrewarm failed for ${record.EntityInfo.Name}: ${err instanceof Error ? err.message : String(err)}`,
                );
            }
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
        if (!ctx.Record?.IsSaved || !ctx.EntityInfo) {
            return;
        }
        const drawerService = ctx.Injector?.get(RecordDigestDrawerService, null);
        if (!drawerService) {
            LogError('RecordDigestsToolbarAction: RecordDigestDrawerService unavailable in injector');
            return;
        }
        const entityInfo = ctx.EntityInfo;
        const recordId = ctx.Record.PrimaryKey.ToCompactURLSegment();
        this.activeDrawerRef = drawerService.Open({
            Record: ctx.Record,
            EntityInfo: entityInfo,
            Provider: ctx.Provider,
            OnDigestUpdated: () => {
                if (recordId) {
                    NotifyRecordDigestUpdated(entityInfo.ID, recordId);
                }
                void this.OnPrewarm(ctx);
            },
        });
    }

    public override OnDestroy(): void {
        this.prewarmSeq++;
        this.activeDrawerRef?.Close();
        this.activeDrawerRef = null;
    }

    private triggerCatalogLoadOnce(ctx: FormToolbarActionLifecycleContext): void {
        if (this.catalogLoadRequested) {
            return;
        }
        this.catalogLoadRequested = true;
        void EnsureDigestTypesLoaded(ctx.Provider)
            .then(() => {
                ctx.RequestChangeDetection();
                return this.OnPrewarm(ctx);
            })
            .catch(() => {
                this.catalogLoadRequested = false;
            });
    }

    private async fetchAuthorizedDigestCount(
        ctx: FormToolbarActionLifecycleContext,
        entityName: string,
        recordId: string,
    ): Promise<number> {
        if (!recordId) {
            return 0;
        }
        const res = await new RecordDigestGetHistoryOperation().Execute(
            {
                EntityName: entityName,
                RecordID: recordId,
                MaxVersions: MAX_BADGE_HISTORY_ROWS,
            },
            { provider: ctx.Provider },
        );
        if (!res.Success || !res.Output?.Versions) {
            return 0;
        }
        const activeTypes = new Set<string>();
        for (const v of res.Output.Versions) {
            if (!v.IsRevoked && (v.Status === 'Ready' || v.Status === 'Limited') && v.DigestTypeKey) {
                activeTypes.add(v.DigestTypeKey.toLowerCase());
            }
        }
        return activeTypes.size;
    }
}

/** Tree-shaking anchor retained by CoreCustomFormsModule & manifests. */
export function LoadRecordDigestsToolbarAction(): void {
    // Importing this module executes @RegisterFormToolbarAction.
}
