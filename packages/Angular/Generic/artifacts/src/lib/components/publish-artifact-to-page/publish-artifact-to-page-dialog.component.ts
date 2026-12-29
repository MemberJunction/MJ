import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import type { UserInfo } from '@memberjunction/core';
import type { PublishArtifactToPageOutput } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';
import { ArtifactPagePublishService } from '../../services/artifact-page-publish.service';
import { ArtifactPageDraft } from './artifact-page-draft';
import { ArtifactPageOptionsComponent } from './artifact-page-options.component';

export interface ArtifactPageSource {
  ArtifactID: string;
  VersionID: string;
  VersionNumber: number;
  Name: string;
  Type: string;
  RenditionID?: string;
}

/** Only show server-issued destinations. Copied text remains selectable when clipboard access is denied. */
@Component({
  standalone: true,
  selector: 'mj-artifact-page-links',
  imports: [MJButtonDirective, MJAlertComponent],
  styleUrls: ['./publish-artifact-to-page-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-alert Variant="success">Page published</mj-alert>
    @for (link of Links; track link.Label) {
      <div class="copy-link">
        <label>{{ link.Label }}<input readonly [value]="link.Url" (focus)="Select($event)" /></label>
        <button type="button" mjButton variant="outline" size="sm" [attr.aria-label]="'Copy ' + link.Label"
                (click)="Copy(link.Url)">Copy</button>
      </div>
    }
    <span role="status">{{ CopyStatus }}</span>
  `,
})
export class ArtifactPageLinksComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  @Input({ required: true }) public Result!: PublishArtifactToPageOutput;
  public CopyStatus = '';

  public get Links(): { Label: string; Url: string }[] {
    const links = [];
    if (this.Result.PublicURL) links.push({ Label: 'Public URL', Url: this.Result.PublicURL });
    if (this.Result.AuthenticatedURL) links.push({ Label: 'Open in MJ URL', Url: this.Result.AuthenticatedURL });
    return links;
  }

  public Select(event: Event): void {
    if (event.target instanceof HTMLInputElement) event.target.select();
  }

  public async Copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      this.CopyStatus = 'Link copied.';
    } catch {
      this.CopyStatus = 'Select the URL and copy it manually.';
    }
    this.cdr.markForCheck();
  }
}

@Component({
  standalone: true,
  selector: 'mj-publish-artifact-to-page-dialog',
  imports: [MJDialogComponent, MJDialogActionsComponent, MJButtonDirective, MJAlertComponent,
    ArtifactPageOptionsComponent, ArtifactPageLinksComponent],
  templateUrl: './publish-artifact-to-page-dialog.component.html',
  styleUrls: ['./publish-artifact-to-page-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PublishArtifactToPageDialogComponent extends BaseAngularComponent implements OnInit {
  private readonly service = inject(ArtifactPagePublishService);
  private readonly cdr = inject(ChangeDetectorRef);
  @Input({ required: true }) public Source!: ArtifactPageSource;
  @Input({ required: true }) public User!: UserInfo;
  @Input() public ContainsRestrictedData = false;
  @Output() public Closed = new EventEmitter<void>();
  public Draft!: ArtifactPageDraft;
  public Busy = false;
  public Checking = true;
  public ErrorMessage = '';
  public Result: PublishArtifactToPageOutput | null = null;

  public get Media(): boolean {
    return this.Source.Type === 'Video' || this.Source.Type === 'Audio';
  }

  public async ngOnInit(): Promise<void> {
    this.Draft = new ArtifactPageDraft(this.Source.Name);
    try {
      this.ContainsRestrictedData ||= await this.service.ContainsRestrictedData(this.ProviderToUse, this.User, this.Source.VersionID);
    } catch {
      this.ContainsRestrictedData = true;
    } finally {
      this.Checking = false;
      this.cdr.markForCheck();
    }
  }

  public async Publish(): Promise<void> {
    if (this.Checking || this.Busy || this.Result || !this.Draft.Valid) return;
    this.Busy = true;
    this.ErrorMessage = '';
    const { ArtifactID, VersionID, RenditionID } = this.Source;
    try {
      this.Result = await this.service.PublishArtifactToPage(this.ProviderToUse, this.User, {
        ...this.Draft.Options(this.Media), ArtifactID, VersionID, ...(RenditionID && { RenditionID }),
      });
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : 'Could not publish this Page.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }
}
