import { TestBed } from '@angular/core/testing';
import {
  GetSlideRegionBlocks, SerializeDocumentBlock, type DocumentBlockSpec,
} from '@memberjunction/artifacts-core';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine, type MJArtifactVersionEntity, SlideDeckEngine } from '@memberjunction/core-entities';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentCollaborationService } from '../../services/document-collaboration.service';
import { ArtifactsModule } from '../../artifacts.module';
import { SlideDeckArtifactViewerComponent } from '../plugins/slide-deck-artifact-viewer.component';
import { PrepareSlideMedia } from './presentation-media';

const artifactID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const versionID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const fileID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const cutID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const outputVersionID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const outputID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const block: DocumentBlockSpec = {
  Kind: 'Artifact', BlockID: 'asset', Mode: 'Live', ArtifactID: artifactID, VersionID: versionID,
  ArtifactType: 'Untrusted author hint', MediaPlayback: { AutoplayMuted: true, Loop: true },
};
const occurrence = { Block: block, OccurrenceKey: 'opening:main:asset' };
const stream = '/media/' + fileID + '?token=private-test-value';
const user = new UserInfo(undefined, { ID: 'aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa', Name: 'Presenter' });

function createProvider(type: string, status = 'Published') {
  const mime = type === 'Image' ? 'image/png' : type === 'Audio' ? 'audio/mpeg' : 'video/mp4';
  const ExecuteGQL = vi.fn(async () => ({ CreateMediaAccessToken: { Success: true, Url: stream, MimeType: mime } }));
  const RunView = vi.fn(async (p: RunViewParams) => {
    const filter = String(p.ExtraFilter ?? '').toLowerCase();
    const output = filter.includes(outputID) || filter.includes(outputVersionID);
    if (p.EntityName === 'MJ: Artifacts') return { Success: true, Results: [
      { ID: output ? outputID : artifactID, Name: 'Launch clip', Type: output ? 'Video' : type },
    ] };
    if (p.EntityName === 'MJ: Artifact Renditions') return { Success: true, Results: [
      { ID: cutID, Status: status, MediaKind: 'Video', SourceArtifactVersionID: versionID, OutputArtifactVersionID: outputVersionID, FileID: fileID },
    ] };
    if (p.EntityName === 'MJ: Artifact Versions') return { Success: true, Results: [
      { ID: output ? outputVersionID : versionID, ArtifactID: output ? outputID : artifactID,
        FileID: fileID, MimeType: mime, ContentMode: !output && type.endsWith(' Production') ? 'Text' : 'File' },
    ] };
    return { Success: true, Results: [] };
  });
  const provider = {
    CurrentUser: user, EntityByName: vi.fn(), ExecuteGQL, RunView, RunViews: (batch: RunViewParams[]) => Promise.all(batch.map(p => RunView(p))),
  };
  return { Provider: provider as Partial<IMetadataProvider> as IMetadataProvider, ExecuteGQL, RunView };
}

function renderDeck(provider: IMetadataProvider) {
  const engine = SlideDeckEngine.Instance;
  const deck = engine.AddSlide(engine.CreateDefaultDeck('Launch'), { Layout: 'TitleAndBody', Title: 'Closing' }).Deck;
  deck.Slides[0].Regions = [{
    RegionID: 'main', Label: 'Featured', Kind: 'mj-block', BlockSpec: block, MarkdownContent: SerializeDocumentBlock(block),
  }];
  const artifactVersion = {
    Name: deck.Title, ArtifactID: '', VersionNumber: 1, ContentMode: 'Text', Content: engine.SerializeDeckSpec(deck),
  } as Partial<MJArtifactVersionEntity> as MJArtifactVersionEntity;
  return renderComponentFixture(SlideDeckArtifactViewerComponent, {
    imports: [ArtifactsModule], inputs: { Provider: provider, artifactVersion, readonly: false },
  });
}

beforeEach(() => {
  vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(false);
  vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissionsBatch').mockImplementation(async (_provider, ids) =>
    new Map(ids.map(id => [id, {
      ArtifactID: id, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false, Reason: 'Shared', Source: 'Delegate' as const,
    }])));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('prepared slide media', () => {
  it.each(['Image', 'Video', 'Audio'])('uses authoritative %s metadata and detaches playback on navigation and exit', async type => {
    const { Provider, ExecuteGQL } = createProvider(type);
    const sent = vi.fn();
    vi.stubGlobal('BroadcastChannel', class { postMessage = sent; close = vi.fn(); });
    const f = renderDeck(Provider);
    const viewer = f.componentInstance;
    const root: HTMLElement = f.nativeElement;
    const first = viewer.ActiveSlideID;
    await viewer.EnterPresentationMode('present');
    f.detectChanges();
    const selector = '.mj-slide-prepared ' + (type === 'Image' ? 'img' : type.toLowerCase());
    const native = root.querySelector(selector);
    expect(native?.getAttribute('src')).toBe(stream);
    expect(ExecuteGQL).toHaveBeenCalledWith(expect.anything(), { fileId: fileID });
    if (native instanceof HTMLMediaElement) {
      expect([native.muted, native.autoplay, native.controls, native.loop]).toEqual([true, true, true, true]);
      native.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      expect(viewer.ActiveSlideID).toBe(first);
    }
    expect(JSON.stringify([viewer.Deck, viewer.PresentationFrozenDeck, sent.mock.calls])).not.toContain('private-test-value');
    viewer.NextSlide();
    f.detectChanges();
    expect(native?.hasAttribute('src')).toBe(false);
    if (native instanceof HTMLMediaElement) expect(native.pause).toHaveBeenCalled();
    viewer.SelectSlide(first);
    f.detectChanges();
    const again = root.querySelector(selector);
    expect(again?.getAttribute('src')).toBe(stream);
    viewer.ExitPresentationMode();
    f.detectChanges();
    expect(again?.hasAttribute('src')).toBe(false);
  });

  it('leaves the presenter silent and mounts the same-origin audience player independently', async () => {
    const { Provider } = createProvider('Video');
    const f = renderDeck(Provider);
    const viewer = f.componentInstance;
    await viewer.EnterPresentationMode('presenter');
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).querySelector('.mj-slide-prepared video')).toBeNull();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    try {
      const win = iframe.contentWindow!;
      Object.defineProperty(win, 'ResizeObserver', { value: function () { return { observe: vi.fn(), disconnect: vi.fn() }; } });
      vi.spyOn(window, 'open').mockReturnValue(win);
      viewer.OpenAudienceStageWindow();
      const player = win.document.querySelector('video');
      expect(player?.getAttribute('src')).toBe(stream);
      player!.pause = vi.fn();
      player!.load = vi.fn();
      viewer.ToggleLaserPointer();
      expect(win.document.querySelector('video')).toBe(player);
      viewer.ExitPresentationMode();
      expect(player!.pause).toHaveBeenCalled();
      expect(player!.hasAttribute('src')).toBe(false);
      win.dispatchEvent(new Event('pagehide'));
    } finally {
      iframe.remove();
    }
  });

  it('persists only the selected block settings in the structured and serialized slide', async () => {
    const f = renderDeck(createProvider('Video').Provider);
    const root: HTMLElement = f.nativeElement;
    expect(f.componentInstance.IsEditable).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-testid="inspect-embeds"]')!.click();
    f.detectChanges();
    const select = root.querySelector<HTMLSelectElement>('.mj-slide-embed-settings select')!;
    select.value = 'minimal';
    select.dispatchEvent(new Event('change'));
    f.detectChanges();
    await f.whenStable();
    const autoplay = root.querySelector<HTMLInputElement>('.mj-slide-embed-settings input')!;
    expect(autoplay.checked).toBe(true);
    autoplay.click();
    await f.whenStable();
    f.detectChanges();
    const region = f.componentInstance.ActiveSlide.Regions[0];
    expect(region.BlockSpec).toMatchObject({ EmbedChrome: 'minimal', MediaPlayback: { AutoplayMuted: false, Loop: true } });
    expect(GetSlideRegionBlocks({ ...region, BlockSpec: undefined })[0]).toEqual(region.BlockSpec);
  });

  it('ignores a fabricated media hint on a non-media artifact', async () => {
    const { Provider, ExecuteGQL } = createProvider('Spreadsheet');
    const spoofed = { ...occurrence, Block: { ...block, ArtifactType: 'Video' } };
    expect((await PrepareSlideMedia(Provider, user, [spoofed], () => true)).size).toBe(0);
    expect(ExecuteGQL).not.toHaveBeenCalled();
  });

  it('does not mint upon a denied read or a cancelled presentation', async () => {
    const { Provider, ExecuteGQL } = createProvider('Audio');
    vi.mocked(ArtifactPermissionEngine.Instance.ResolvePermissionsBatch).mockResolvedValue(new Map());
    expect((await PrepareSlideMedia(Provider, user, [occurrence], () => true)).size).toBe(0);
    expect((await PrepareSlideMedia(Provider, user, [occurrence], () => false)).size).toBe(0);
    expect(ExecuteGQL).not.toHaveBeenCalled();
  });

  it.each(['Published', 'Ready', 'Cancelled'])('only mounts Published production outputs with exact bindings (%s)', async status => {
    const { Provider, ExecuteGQL } = createProvider('Video Production', status);
    const map = await PrepareSlideMedia(Provider, user, [occurrence], () => true);
    expect(map.get(occurrence.OccurrenceKey)?.RenditionID).toBe(status === 'Published' ? cutID : undefined);
    expect(ExecuteGQL).toHaveBeenCalledTimes(status === 'Published' ? 1 : 0);
  });
});
