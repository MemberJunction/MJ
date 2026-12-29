import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnInit, inject } from '@angular/core';
import { IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { TabService } from '@memberjunction/ng-base-application';

/**
 * "Shared With Me" view for Lists (standalone resource or hosted inside `ListsHubResource`).
 * Thin L3 shell around the generic `mj-lists-shared-with-me` component — routes the
 * `OpenList` event into Explorer's tab system while keeping the widget framework-agnostic.
 */
@RegisterClass(BaseResourceComponent, 'ListsSharedWithMeResource')
@Component({
  standalone: false,
  selector: 'mj-lists-shared-with-me-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (EmbeddedInHub) {
      <div class="lists-shared-embedded" data-testid="lists-shared-embedded">
        <mj-page-header-interior
          Title="Shared With Me"
          Subtitle="Lists shared directly with you by teammates">
        </mj-page-header-interior>
        <div class="lists-shared-embedded__body">
          <mj-lists-shared-with-me
            [Provider]="Provider"
            (OpenList)="OnOpenList($event)">
          </mj-lists-shared-with-me>
        </div>
      </div>
    } @else {
      <mj-page-layout>
        <mj-page-header
          Title="Shared With Me"
          Icon="fa-solid fa-share-nodes"
          Subtitle="Lists shared directly with you by teammates">
        </mj-page-header>
        <mj-page-body>
          <mj-lists-shared-with-me
            [Provider]="Provider"
            (OpenList)="OnOpenList($event)">
          </mj-lists-shared-with-me>
        </mj-page-body>
      </mj-page-layout>
    }
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-height: 0;
    }

    .lists-shared-embedded {
      display: flex;
      flex-direction: column;
      flex: 1;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      background: var(--mj-bg-page);
    }

    .lists-shared-embedded__body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0 var(--mj-space-4) var(--mj-space-4);
    }

    .lists-shared-embedded__body mj-lists-shared-with-me {
      display: block;
    }
  `],
})
export class ListsSharedWithMeResource extends BaseResourceComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly tabService = inject(TabService);

  /** Optional non-default metadata provider forwarded from a parent hub. */
  @Input() override Provider: IMetadataProvider | null = null;

  /** ResourceData forwarded from ListsHubResource so tab/app context stays intact. */
  @Input() set HubData(value: ResourceData | null) {
    if (value) {
      this.Data = value;
    }
  }

  /** When true, suppresses outer page chrome and tab-level notifications (hosted inside ListsHubResource). */
  @Input() EmbeddedInHub = false;

  public override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    if (!this.EmbeddedInHub) {
      this.navigationService.SetAgentContext(this, {
        Surface: 'ListsSharedWithMe',
      });
      this.NotifyLoadComplete();
    }
    this.cdr.markForCheck();
  }

  public OnOpenList(payload: { ListID: string; ListName: string }): void {
    const appId = this.Data?.Configuration?.applicationId || '';
    this.tabService.OpenList(payload.ListID, payload.ListName, appId);
  }

  /** @deprecated Use {@link OnOpenList}. */
  public onOpenList(payload: { ListID: string; ListName: string }): void {
    return this.OnOpenList(payload);
  }

  public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Shared With Me';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-share-nodes';
  }
}

/** Tree-shaking prevention */
export function LoadListsSharedWithMeResource(): void {
  void ListsSharedWithMeResource;
}
