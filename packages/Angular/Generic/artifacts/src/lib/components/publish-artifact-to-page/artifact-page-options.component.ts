import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective } from '@memberjunction/ng-ui-components';
import { IsValidPageSlug, MAX_PAGE_SLUG_LENGTH } from '@memberjunction/public-pages-core';
import {
  MAX_CUSTOM_SNAPSHOT_INTERVAL_MINUTES, MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES,
} from '@memberjunction/artifacts-core';
import { type UserInfo } from '@memberjunction/core';
import type { ArtifactPageDraft } from './artifact-page-draft';
import { UUIDsEqual } from '@memberjunction/global';
import { ArtifactPagePublishService, type PageDestination, type PageDomain } from '../../services/artifact-page-publish.service';

/** Shared by the Library dialog and Media Studio, so they submit identical policy contracts. */
@Component({
  standalone: true,
  selector: 'mj-artifact-page-options',
  imports: [FormsModule, MJAlertComponent, MJButtonDirective],
  templateUrl: './artifact-page-options.component.html',
  styleUrls: ['./publish-artifact-to-page-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArtifactPageOptionsComponent extends BaseAngularComponent implements OnInit {
  private readonly service = inject(ArtifactPagePublishService);
  private readonly cdr = inject(ChangeDetectorRef);
  @Input({ required: true }) public Draft!: ArtifactPageDraft;
  @Input() public User?: UserInfo;
  @Input() public ContainsRestrictedData = false;
  @Input() public Media = false;
  @Input() public SupportsSources = false;
  @Input() public Busy = false;
  public Pages: PageDestination[] = [];
  public Domains: PageDomain[] = [];
  public LoadError = false;
  public readonly MinMinutes = MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES;
  public readonly MaxMinutes = MAX_CUSTOM_SNAPSHOT_INTERVAL_MINUTES;
  public readonly MaxSlug = MAX_PAGE_SLUG_LENGTH;
  public readonly ValidSlug = IsValidPageSlug;

  public async ngOnInit(): Promise<void> {
    const provider = this.ProviderToUse;
    const user = this.User ?? provider?.CurrentUser;
    if (!provider || !user) return;
    const [pages, domains] = await Promise.allSettled([
      this.service.LoadPages(provider, user), this.service.LoadDomains(provider, user),
    ]);
    if (provider !== this.ProviderToUse || !UUIDsEqual(user.ID, (this.User ?? provider.CurrentUser)?.ID)) return;
    this.Pages = pages.status === 'fulfilled' ? pages.value : [];
    this.Domains = domains.status === 'fulfilled' ? domains.value : [];
    this.LoadError = pages.status === 'rejected';
    this.cdr.markForCheck();
  }
}
