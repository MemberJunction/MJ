import {
    ApplicationRef,
    ComponentRef,
    EnvironmentInjector,
    Injectable,
    createComponent,
    inject,
} from '@angular/core';
import type { BaseEntity, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import type { OutputRefSubscription } from '@angular/core';
import { RecordDigestDrawerComponent } from './record-digest-drawer.component';
import { NotifyRecordDigestUpdated } from './record-digest-type-cache';

/** Parameters passed to {@link RecordDigestDrawerService.Open}. */
export interface RecordDigestDrawerOptions {
    Record: BaseEntity;
    EntityInfo: EntityInfo;
    Provider: IMetadataProvider;
    InitialDigestTypeKey?: string;
    InitialRecordDigestID?: string | null;
    InitialVersionNumber?: number | null;
    AutoRefresh?: boolean;
    OnDigestUpdated?: () => void;
}

/** Handle returned by {@link RecordDigestDrawerService.Open}. */
export interface RecordDigestDrawerRef {
    Close(): void;
}

/**
 * Decoupled host service that mounts {@link RecordDigestDrawerComponent} as a right-side slide-in
 * drawer from any Entity Record Form (`RecordDigestsToolbarAction` or `RecordDigestFormPanel`)
 * without introducing any coupling from `@memberjunction/ng-base-forms` to `@memberjunction/ng-record-digests`.
 */
@Injectable({ providedIn: 'root' })
export class RecordDigestDrawerService {
    private readonly appRef = inject(ApplicationRef);
    private readonly envInjector = inject(EnvironmentInjector);

    private activeRef: ComponentRef<RecordDigestDrawerComponent> | null = null;
    private activeHostElement: HTMLElement | null = null;
    private subscriptions: Array<{ unsubscribe(): void }> = [];
    private previousFocusElement: HTMLElement | null = null;

    public get IsOpen(): boolean {
        return this.activeRef !== null;
    }

    public Open(options: RecordDigestDrawerOptions): RecordDigestDrawerRef {
        if (this.activeRef) {
            this.Close();
        }
        if (typeof document === 'undefined') {
            return { Close: () => undefined };
        }
        this.previousFocusElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        const hostEl = document.createElement('div');
        hostEl.className = 'mj-record-digest-drawer-host';
        document.body.appendChild(hostEl);

        const ref = createComponent(RecordDigestDrawerComponent, {
            environmentInjector: this.envInjector,
            hostElement: hostEl,
        });

        ref.instance.Record = options.Record;
        ref.instance.EntityInfo = options.EntityInfo;
        ref.instance.Provider = options.Provider;
        ref.instance.InitialDigestTypeKey = options.InitialDigestTypeKey ?? null;
        ref.instance.InitialRecordDigestID = options.InitialRecordDigestID ?? null;
        ref.instance.InitialVersionNumber = options.InitialVersionNumber ?? null;
        ref.instance.AutoRefresh = options.AutoRefresh === true;

        const closedSub: OutputRefSubscription = ref.instance.Closed.subscribe(() => {
            this.Close();
        });
        const updatedSub: OutputRefSubscription = ref.instance.DigestUpdated.subscribe(() => {
            options.OnDigestUpdated?.();
            const recordId = options.Record.PrimaryKey.ToCompactURLSegment();
            if (recordId) {
                NotifyRecordDigestUpdated(options.EntityInfo.ID, recordId);
            }
        });
        this.subscriptions = [closedSub, updatedSub];

        this.activeRef = ref;
        this.activeHostElement = hostEl;
        this.appRef.attachView(ref.hostView);
        ref.changeDetectorRef.detectChanges();

        return {
            Close: () => {
                if (this.activeRef === ref) {
                    this.Close();
                }
            },
        };
    }

    public Close(): void {
        for (const sub of this.subscriptions) {
            sub.unsubscribe();
        }
        this.subscriptions = [];

        if (this.activeRef) {
            this.appRef.detachView(this.activeRef.hostView);
            this.activeRef.destroy();
            this.activeRef = null;
        }
        if (this.activeHostElement) {
            this.activeHostElement.remove();
            this.activeHostElement = null;
        }
        if (this.previousFocusElement && typeof this.previousFocusElement.focus === 'function') {
            this.previousFocusElement.focus();
            this.previousFocusElement = null;
        }
    }
}
