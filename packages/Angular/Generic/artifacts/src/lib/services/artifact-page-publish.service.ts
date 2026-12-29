import { Injectable } from '@angular/core';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  CapturePageArtifactSnapshotsOperation, PublishArtifactToPageOperation,
  type CapturePageArtifactSnapshotsInput, type CapturePageArtifactSnapshotsOutput,
  type MJArtifactRenditionEntity, type MJPageDomainEntity, type MJPageEntity,
  type PublishArtifactToPageInput, type PublishArtifactToPageOutput,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

export type PageDestination = Pick<MJPageEntity, 'ID' | 'Name' | 'Slug' | 'Status' | 'PageDomainID'>;
export type PageDomain = Pick<MJPageDomainEntity, 'ID' | 'Hostname'>;
export type PagePublishOptions = Omit<PublishArtifactToPageInput, 'ArtifactID' | 'VersionID' | 'RenditionID'>;

/** Stateless client for the caller's MJ instance. The publish operation runs capture inside the normal Pages action. */
@Injectable({ providedIn: 'root' })
export class ArtifactPagePublishService {
  public async PublishArtifactToPage(provider: IMetadataProvider, user: UserInfo,
    input: PublishArtifactToPageInput): Promise<PublishArtifactToPageOutput> {
    const result = await new PublishArtifactToPageOperation().Execute({ ...input, PublishImmediately: true }, { provider, user });
    if (!result.Success || !result.Output?.Success) {
      throw new Error(result.Output?.ErrorMessage || result.ErrorMessage || 'Page publication failed. Check the destination and release permissions.');
    }
    return result.Output;
  }

  /** Capture an existing reviewed draft without transitioning its publication status. */
  public async CapturePageArtifactSnapshots(provider: IMetadataProvider, user: UserInfo,
    input: CapturePageArtifactSnapshotsInput): Promise<CapturePageArtifactSnapshotsOutput> {
    const result = await new CapturePageArtifactSnapshotsOperation().Execute(input, { provider, user });
    const output = result.Output;
    if (!result.Success || !output?.Success || !UUIDsEqual(output.PageID, input.PageID) ||
      !UUIDsEqual(output.PageVersionID, input.PageVersionID) || output.SpecDigest !== input.ExpectedSpecDigest) {
      throw new Error(output?.ErrorMessage || result.ErrorMessage || 'Snapshot capture could not be verified. Review the draft again.');
    }
    return output;
  }

  public async LoadPages(provider: IMetadataProvider, user: UserInfo): Promise<PageDestination[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<PageDestination>({
      EntityName: 'MJ: Pages', ResultType: 'simple', Fields: ['ID', 'Name', 'Slug', 'Status', 'PageDomainID'],
      ExtraFilter: "Status <> 'Archived'", OrderBy: 'Name, ID',
    }, user);
    if (!result.Success) throw new Error('Could not load accessible Pages.');
    return result.Results;
  }

  public async LoadDomains(provider: IMetadataProvider, user: UserInfo): Promise<PageDomain[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<PageDomain>({
      EntityName: 'MJ: Page Domains', ResultType: 'simple', Fields: ['ID', 'Hostname'], OrderBy: 'Hostname',
    }, user);
    return result.Success ? result.Results : [];
  }

  /** Only the disclosure flag crosses this boundary. A failed read must never imply that data is unrestricted. */
  public async ContainsRestrictedData(provider: IMetadataProvider, user: UserInfo, versionID: string): Promise<boolean> {
    const id = EscapeSQLString(versionID);
    const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJArtifactRenditionEntity, 'ContainsRestrictedData'>>({
      EntityName: 'MJ: Artifact Renditions', ResultType: 'simple', Fields: ['ContainsRestrictedData'],
      ExtraFilter: `(OutputArtifactVersionID='${id}' OR SourceArtifactVersionID='${id}') AND ContainsRestrictedData=1`,
      MaxRows: 1, // An existence check is sufficient for the warning.
    }, user);
    return !result.Success || result.Results.length > 0;
  }
}
