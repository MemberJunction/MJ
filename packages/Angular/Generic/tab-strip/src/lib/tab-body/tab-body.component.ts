
import { ChangeDetectorRef, Component, ElementRef, Host, Input, OnDestroy, inject } from '@angular/core';
import { MJTabBase } from '../tab.base';
import { MJTabStripComponent } from '../tab-strip/tab-strip.component';

@Component({
  standalone: false,
  selector: 'mj-tab-body',
  templateUrl: './tab-body.component.html',
  styleUrl: './tab-body.component.css'
})
export class MJTabBodyComponent extends MJTabBase implements OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private _tabVisible: boolean = false;
  private isDestroyed: boolean = false;

  /**
   * Controls whether this tab body is visible. The body owns its own view update so
   * visibility writes performed outside the host's check pass (e.g., from
   * {@link MJTabStripComponent.innerRefreshTabVisibility}) keep `[hidden]` in sync
   * without triggering dev-mode NG0100.
   */
  @Input()
  get TabVisible(): boolean {
    return this._tabVisible;
  }
  set TabVisible(value: boolean) {
    if (this._tabVisible === value) {
      return;
    }
    this._tabVisible = value;
    if (!this.isDestroyed) {
      this.cdr.detectChanges();
    }
  }

  /** @deprecated No longer read — the body sizes to content and the HOST owns region sizing. Kept only so existing bindings compile; remove on the next major. */
  @Input() FillWidth: boolean = true;
  /** @deprecated No longer read — the body sizes to content and the HOST owns region sizing. Kept only so existing bindings compile; remove on the next major. */
  @Input() FillHeight: boolean = true;
  
  constructor(@Host() private tabStrip: MJTabStripComponent, public elementRef: ElementRef) {
    super();
  }

  ngOnDestroy(): void {
    this.isDestroyed = true;
  }
}
