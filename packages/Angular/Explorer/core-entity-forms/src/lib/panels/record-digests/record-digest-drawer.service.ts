import {
    ApplicationRef,
    ComponentRef,
    EnvironmentInjector,
    Injectable,
    createComponent,
    inject,
} from '@angular/core';
import type { BaseEntity, EntityInfo, IMetadataProvider } from '@memberjunction/core';
import type { Subscription } from 'rxjs';
import { RecordDigestDrawerComponent } from './record-digest-drawer.component';

/** Options for opening the right-side Record Digest slide-in drawer. */
export interface RecordDigestDrawerOptions {
    Record: BaseEntity;
    EntityInfo: EntityInfo;
    Provider: IMetadataProvider;
    InitialDigestTypeKey?: string | null;
    AutoRefresh?: boolean;
    OnClosed?: () => void;
    OnDigestUpdated?: () => void;
}

/** Handle returned by {@link RecordDigestDrawerService.Open}. */
export interface RecordDigestDrawerRef {
    Close(): void;
}

/**
 * Decoupled host service that mounts {@link RecordDigestDrawerComponent} onto `document.body`
 * via `createComponent` (mirroring `MJFormPresenterService`). Keeps `@memberjunction/ng-base-forms`
 * completely free of any dependency on `@memberjunction/ng-record-digests`.
 */
@Injectable({ providedIn: 'root' })
export class RecordDigestDrawerService {
    private readonly appRef = inject(ApplicationRef);
    private readonly envInjector = inject(EnvironmentInjector);

    private activeCloseFn: (() => void) | null = null;

    public Open(options: RecordDigestDrawerOptions): RecordDigestDrawerRef {
        this.CloseActive();

        const hostEl = document.createElement('div');
        document.body.appendChild(hostEl);

        const ref: ComponentRef<RecordDigestDrawerComponent> = createComponent(
            RecordDigestDrawerComponent,
            { environmentInjector: this.envInjector, hostElement: hostEl },
        );

        ref.instance.Record = options.Record;
        ref.instance.EntityInfo = options.EntityInfo;
        ref.instance.Provider = options.Provider;
        ref.instance.InitialDigestTypeKey = options.InitialDigestTypeKey ?? null;
        ref.instance.AutoRefresh = options.AutoRefresh === true;

        this.appRef.attachView(ref.hostView);

        let closed = false;
        const subs: Subscription[] = [];
        const teardown = (): void => {
            if (closed) {
                return;
            }
            closed = true;
            if (this.activeCloseFn === teardown) {
                this.activeCloseFn = null;
            }
            for (const sub of subs) {
                sub.unsubscribe();
            }
            this.appRef.detachView(ref.hostView);
            ref.destroy();
            hostEl.remove();
            options.OnClosed?.();
        };

        subs.push(
            ref.instance.Closed.subscribe(() => teardown()),
            ref.instance.DigestUpdated.subscribe(() => options.OnDigestUpdated?.()),
        );

        this.activeCloseFn = teardown;
        ref.changeDetectorRef.detectChanges();

        return { Close: teardown };
    }

    public CloseActive(): void {
        this.activeCloseFn?.();
    }
}
