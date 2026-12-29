import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type UserInfo, RunView } from '@memberjunction/core';
import { CapturePageArtifactSnapshotsOperation, PublishArtifactToPageOperation } from '@memberjunction/core-entities';
import { ArtifactPagePublishService } from '../services/artifact-page-publish.service';
import { ArtifactPageDraft } from '../components/publish-artifact-to-page/artifact-page-draft';

const user = { ID: '12345678-1111-4111-8111-111111111111' } as UserInfo;
const provider = { CurrentUser: user } as IMetadataProvider;
const source = { ArtifactID: '12345678-2222-4222-8222-222222222222', VersionID: '12345678-3333-4333-8333-333333333333' };
const service = new ArtifactPagePublishService();

afterEach(() => vi.restoreAllMocks());

describe('Publish to Page', () => {
  it('auto-generates slugs until manually edited, and omits policy for authenticated links', () => {
    const draft = new ArtifactPageDraft('Édition #5');
    expect(draft.Slug).toBe('edition-5');
    draft.ChangeName('Annual review');
    expect(draft.Slug).toBe('annual-review');
    draft.ChangeSlug('annual');
    draft.ChangeName('Annual report');
    const input = draft.Options(false);
    expect(input.Destination).toEqual({ Kind: 'New', Name: 'Annual report', Slug: 'annual' });
    expect(input).not.toHaveProperty('SnapshotPolicy');
    expect(input).not.toHaveProperty('MediaPlayback');
    expect(draft.Options(false).RequestID).toBe(input.RequestID);
    expect(new ArtifactPageDraft('Annual report').Options(false).RequestID).not.toBe(input.RequestID);
    draft.ChangeSlug('not allowed');
    expect(draft.Valid).toBe(false);
  });

  it.each([14, 15, 15.5, 10080, 10081, NaN, Infinity])('validates custom minutes %s before submitting', minutes => {
    const draft = new ArtifactPageDraft('Launch');
    draft.Audience = 'Both';
    draft.Mode = 'Scheduled';
    draft.Frequency = 'Custom';
    draft.Minutes = minutes;
    if (minutes === 15 || minutes === 10080) {
      expect(draft.Options(true)).toMatchObject({
        SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Custom', IntervalMinutes: minutes } },
        EmbedChrome: 'content-only', MediaPlayback: { ShowControls: true, AutoplayMuted: false, Loop: false },
      });
    } else expect(() => draft.Options(true)).toThrow();
  });

  it('requires distinct source paths and releases only the selected public columns', () => {
    const draft = new ArtifactPageDraft('Annual report');
    draft.Audience = 'Public';
    draft.Sources = [{ Path: ' orders ', Fields: ' Month, Total, Month ' }];
    expect(draft.Options(false).ApprovedColumns).toEqual({ orders: ['Month', 'Total'] });
    for (const path of ['orders', '', '__proto__']) {
      draft.Sources[1] = { Path: path, Fields: 'Name' };
      expect(draft.Valid).toBe(false);
    }
    draft.Sources[1] = { Path: 'members', Fields: ' , ' };
    expect(draft.Valid).toBe(false);
    draft.Audience = 'Authenticated';
    expect(draft.Options(false)).not.toHaveProperty('ApprovedColumns');
  });

  it('publishes the exact version in one provider-scoped call and surfaces nested failures', async () => {
    const draft = new ArtifactPageDraft('Release');
    draft.Destination = 'Existing';
    expect(draft.Valid).toBe(false);
    draft.PageID = user.ID;
    draft.Audience = 'Public';
    const input = { ...source, ...draft.Options(false) };
    const execute = vi.spyOn(PublishArtifactToPageOperation.prototype, 'Execute')
      .mockResolvedValueOnce({ Success: true, Output: { Success: true, PublicURL: 'https://pages.example/launch' } })
      .mockResolvedValueOnce({ Success: true, Output: { Success: false, ErrorMessage: 'Declined' } });
    expect((await service.PublishArtifactToPage(provider, user, input)).PublicURL).toContain('/launch');
    expect(execute).toHaveBeenCalledWith({ ...input, PublishImmediately: true }, { provider, user });
    expect(input.SnapshotPolicy).toEqual({ Mode: 'Frozen' });
    await expect(service.PublishArtifactToPage(provider, user, input)).rejects.toThrow('Declined');
  });

  it('rejects stale capture responses and forwards the caller and reviewed digest', async () => {
    const input = { PageID: user.ID, PageVersionID: source.VersionID, ExpectedSpecDigest: 'a'.repeat(64) };
    const output = { Success: true, PageID: input.PageID, PageVersionID: input.PageVersionID, SpecDigest: input.ExpectedSpecDigest };
    const execute = vi.spyOn(CapturePageArtifactSnapshotsOperation.prototype, 'Execute')
      .mockResolvedValueOnce({ Success: true, Output: { ...output, SpecDigest: 'stale' } })
      .mockResolvedValueOnce({ Success: true, Output: output });
    await expect(service.CapturePageArtifactSnapshots(provider, user, input)).rejects.toThrow('verified');
    expect(await service.CapturePageArtifactSnapshots(provider, user, input)).toEqual(output);
    expect(execute).toHaveBeenCalledWith(input, { provider, user });
  });

  it('queries only accessible Page destination fields and fails closed on governance read failure', async () => {
    const read = vi.fn().mockResolvedValueOnce({ Success: true, Results: [] }).mockResolvedValue({ Success: false });
    const from = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(Object.assign(Object.create(RunView.prototype) as RunView, { RunView: read }));
    await service.LoadPages(provider, user);
    expect(from).toHaveBeenCalledWith(provider);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({
      EntityName: 'MJ: Pages', ResultType: 'simple', Fields: ['ID', 'Name', 'Slug', 'Status', 'PageDomainID'],
    }), user);
    expect(await service.ContainsRestrictedData(provider, user, source.VersionID)).toBe(true);
  });
});
