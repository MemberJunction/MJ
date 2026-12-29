import {
  IsValidSnapshotPolicy, MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES, NormalizeMediaPlayback,
  type EmbedChrome, type SnapshotPolicy, type SnapshotSchedule,
} from '@memberjunction/artifacts-core';
import type { PublishArtifactToPageInput } from '@memberjunction/core-entities';
import { Uuidv4 } from '@memberjunction/global';
import { IsForbiddenJsonKey, IsValidPageSlug, NormalizePageSlug } from '@memberjunction/public-pages-core';
import type { PagePublishOptions } from '../../services/artifact-page-publish.service';

/** One instance per confirmation workflow. Reuse the request ID on retries, never across independent publishes. */
export class ArtifactPageDraft {
  public Destination: PublishArtifactToPageInput['Destination']['Kind'] = 'New';
  public PageID = '';
  public PageDomainID = '';
  public Name = '';
  public Slug = '';
  public Audience: PublishArtifactToPageInput['Audience'] = 'Authenticated';
  public Mode: SnapshotPolicy['Mode'] = 'Frozen';
  public Frequency: SnapshotSchedule['Frequency'] = 'Daily';
  public Minutes = MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES;
  public Chrome: EmbedChrome = 'content-only';
  public Playback = NormalizeMediaPlayback();
  public Sources: { Path: string; Fields: string }[] = [];

  /** Each data-bearing occurrence needs its own explicit allowlist. */
  public get ApprovedColumns(): Record<string, string[]> | null {
    const approved: Record<string, string[]> = {};
    if (this.Audience === 'Authenticated') return approved;
    for (const item of this.Sources) {
      const path = item.Path.trim();
      const fields = item.Fields.split(',').map(field => field.trim()).filter(Boolean);
      if (!path || IsForbiddenJsonKey(path) || Object.hasOwn(approved, path) || !fields.length) return null;
      approved[path] = [...new Set(fields)];
    }
    return approved;
  }

  private customSlug = false;
  private readonly requestID = Uuidv4();

  constructor(name: string) {
    this.ChangeName(name);
  }

  public ChangeName(name: string): void {
    this.Name = name;
    if (!this.customSlug) this.Slug = NormalizePageSlug(name) ?? '';
  }

  public ChangeSlug(slug: string): void {
    this.Slug = slug;
    this.customSlug = slug !== NormalizePageSlug(this.Name);
  }

  public get Policy(): SnapshotPolicy | undefined {
    if (this.Audience === 'Authenticated') return undefined;
    if (this.Mode === 'Frozen') return { Mode: 'Frozen' };
    const schedule: SnapshotSchedule = this.Frequency === 'Custom'
      ? { Frequency: 'Custom', IntervalMinutes: this.Minutes } : { Frequency: this.Frequency };
    return { Mode: 'Scheduled', Schedule: schedule };
  }

  public get Valid(): boolean {
    const destination = this.Destination === 'New' ? !!this.Name.trim() && IsValidPageSlug(this.Slug) : !!this.PageID;
    return destination && !!this.ApprovedColumns && (!this.Policy || IsValidSnapshotPolicy(this.Policy));
  }

  public Options(media: boolean): PagePublishOptions {
    if (!this.Valid) throw new Error('Choose a valid destination and refresh schedule.');
    return {
      RequestID: this.requestID,
      Destination: this.Destination === 'Existing' ? { Kind: 'Existing', PageID: this.PageID }
        : { Kind: 'New', Name: this.Name.trim(), Slug: this.Slug, ...(this.PageDomainID && { PageDomainID: this.PageDomainID }) },
      Audience: this.Audience, EmbedChrome: this.Chrome,
      ...(this.Policy && { SnapshotPolicy: this.Policy }),
      ...(this.Policy && this.Sources.length && { ApprovedColumns: this.ApprovedColumns! }),
      ...(this.Policy && media && { MediaPlayback: { ...this.Playback } }),
    };
  }
}
