import { afterEach, describe, expect, it, vi } from 'vitest';
import { FormsModule } from '@angular/forms';
import { type IMetadataProvider, RunView, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { click, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { ArtifactPagePublishService } from '../../services/artifact-page-publish.service';
import { UniversalEmbedPickerComponent } from '../universal-embed-picker/universal-embed-picker.component';
import { PublishArtifactToPageDialogComponent } from './publish-artifact-to-page-dialog.component';

const user = { ID: '11111111-1111-4111-8111-111111111111' } as UserInfo;
const provider = { CurrentUser: user } as IMetadataProvider;
const source = {
  ArtifactID: '22222222-2222-4222-8222-222222222222', VersionID: '33333333-3333-4333-8333-333333333333',
  VersionNumber: 4, Type: 'Video', Name: 'A new release',
};
afterEach(() => vi.restoreAllMocks());

it('publishes both destinations with an explicit public disclosure and shows both server URLs', async () => {
  const service = new ArtifactPagePublishService();
  vi.spyOn(service, 'LoadPages').mockResolvedValue([]);
  vi.spyOn(service, 'LoadDomains').mockResolvedValue([]);
  vi.spyOn(service, 'ContainsRestrictedData').mockResolvedValue(false);
  const publish = vi.spyOn(service, 'PublishArtifactToPage').mockResolvedValue({
    Success: true, PublicURL: 'https://public.example/new', AuthenticatedURL: 'https://mj.example/artifact',
  });
  const f = renderComponentFixture(PublishArtifactToPageDialogComponent, {
    inputs: { Source: source, User: user, Provider: provider },
    providers: [{ provide: ArtifactPagePublishService, useValue: service }],
  });
  await f.whenStable();
  f.detectChanges();
  expect(query(f, '[data-testid="page-disclosure"]')).toBeNull();
  const audience = Array.from<HTMLSelectElement>(f.nativeElement.querySelectorAll('select'))
    .find(select => select.value === 'Authenticated')!;
  audience.value = 'Both';
  audience.dispatchEvent(new Event('change'));
  f.detectChanges();
  expect(query(f, '[data-testid="page-disclosure"]')).not.toBeNull();
  expect(f.nativeElement.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
  click(f, 'mj-dialog-actions button');
  await f.whenStable();
  f.detectChanges();
  expect(publish).toHaveBeenCalledWith(provider, user, expect.objectContaining({
    VersionID: source.VersionID, Audience: 'Both', SnapshotPolicy: { Mode: 'Frozen' },
    Destination: { Kind: 'New', Name: source.Name, Slug: 'a-new-release' },
  }));
  expect(f.nativeElement.querySelectorAll('mj-artifact-page-links input')).toHaveLength(2);
  f.destroy();
});

describe('Artifact-only Library search', () => {
  it('requests only artifacts and discards a late response when a newer query matches a spreadsheet', async () => {
    type Rows = { Success: boolean; Results: { ID: string; Name: string; Type: string }[] };
    let release!: (result: Rows) => void;
    const first = new Promise<Rows>(resolve => { release = resolve; });
    const read = vi.fn((params: RunViewParams) => params.UserSearchString ? Promise.resolve({
      Success: true, Results: [{ ID: source.ArtifactID, Type: 'Excel Spreadsheet', Name: 'Breakdown' }],
    }) : first);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(Object.assign(Object.create(RunView.prototype) as RunView, { RunView: read }));
    const f = renderComponentFixture(UniversalEmbedPickerComponent, {
      declarations: [UniversalEmbedPickerComponent], imports: [FormsModule, MJButtonDirective],
      inputs: { Provider: provider, ArtifactOnlyMode: true, Visible: true },
    });
    const picker = f.componentInstance;
    picker.SearchQuery = 'revenue';
    await picker.LoadArtifacts();
    release({ Success: true, Results: [{ ID: source.VersionID, Type: 'Image', Name: 'Older' }] });
    await f.whenStable();
    f.detectChanges();
    expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ EntityName: 'MJ: Artifacts', UserSearchString: 'revenue' }), user);
    expect(picker.VisibleTabs.map(t => t.Id)).toEqual(['artifacts']);
    expect(picker.FilteredItems.map(t => t.Title)).toEqual(['Breakdown']);
    expect(query(f, '[data-testid="embed-picker-mode-live"]')).toBeNull();
    const selected = vi.fn();
    picker.EmbedSelected.subscribe(selected);
    click(f, '[data-testid="embed-picker-confirm-btn"]');
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({
      Spec: expect.objectContaining({ TargetId: source.ArtifactID, SourceKind: 'artifact', DisplayMode: 'snapshot' }),
    }));
    f.destroy();
  });
});
