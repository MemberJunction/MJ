import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import {
  MediaStageComponent,
  MediaStageSurfaceDirective,
  type MediaStageSurface,
} from './media-stage.component';
import type { MediaStageGalleryPageSize } from '../gallery-pagination';

@Component({
  selector: 'mj-gallery-test-tile',
  standalone: true,
  template: '<div class="tile-label">{{ Key }}</div>',
})
class GalleryTestTileComponent {
  @Input() public Key = '';
}

@Component({
  standalone: true,
  imports: [MediaStageComponent, MediaStageSurfaceDirective, GalleryTestTileComponent],
  template: `
    <mj-media-stage
      [GalleryMode]="true"
      [Surfaces]="Surfaces"
      [GalleryPageSize]="PageSize"
      [GalleryPageIndex]="PageIndex"
      [ActiveSpeakerIdentities]="ActiveSpeakers"
      [HostSpotlightIdentity]="HostSpotlightIdentity"
      [LocalPinnedIdentity]="LocalPinnedIdentity"
      [IsHost]="IsHost"
      [HideSelfView]="HideSelfView"
      [HideNonVideo]="HideNonVideo"
      (GalleryPageSizeChange)="PageSizeChanges.push($event)"
      (GalleryPageIndexChange)="PageIndexChanges.push($event)"
      (HideSelfViewChange)="HideSelfChanges.push($event)"
      (HideNonVideoChange)="HideNonVideoChanges.push($event)"
      (HostSpotlightRequested)="SpotlightRequests.push($event)"
    >
      <ng-template mjMediaStageSurface let-key>
        <mj-gallery-test-tile [Key]="key"></mj-gallery-test-tile>
      </ng-template>
    </mj-media-stage>
  `,
})
class GalleryHostComponent {
  @Input() public Surfaces: MediaStageSurface[] = [];
  @Input() public PageSize: MediaStageGalleryPageSize = 9;
  @Input() public PageIndex = 0;
  @Input() public ActiveSpeakers: string[] = [];
  @Input() public HostSpotlightIdentity: string | null = null;
  @Input() public LocalPinnedIdentity: string | null = null;
  @Input() public IsHost = false;
  @Input() public HideSelfView = false;
  @Input() public HideNonVideo = false;
  public readonly PageSizeChanges: MediaStageGalleryPageSize[] = [];
  public readonly PageIndexChanges: number[] = [];
  public readonly HideSelfChanges: boolean[] = [];
  public readonly HideNonVideoChanges: boolean[] = [];
  public readonly SpotlightRequests: Array<string | null> = [];
}

function makeGallerySurfaces(count: number): MediaStageSurface[] {
  return Array.from({ length: count }, (_, idx) => ({
    Key: idx === 0 ? 'self' : `p-${idx}`,
    Label: idx === 0 ? 'You' : `Person ${idx}`,
    Placement: 'tab' as const,
    IsSelf: idx === 0,
    HasVideo: idx % 2 === 0,
    IsSpeaking: false,
  }));
}

describe('MediaStageComponent paginated gallery & Host Spotlight (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 1200, 800)
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const render = async (inputs: Partial<GalleryHostComponent> = {}) => {
    const f = renderComponentFixture(GalleryHostComponent, { inputs: { ...inputs } });
    await Promise.resolve();
    f.detectChanges();
    return f;
  };

  it('paginates 22 participants across 9, 16, and 25 page sizes with Prev/Next navigation', async () => {
    const f = await render({ Surfaces: makeGallerySurfaces(22), PageSize: 9 });

    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(9);
    expect(query(f, '[data-testid="gallery-page-indicator"]')?.textContent).toContain('Page 1 / 3');

    const nextBtn = query(f, '[data-testid="gallery-next"]') as HTMLButtonElement;
    const prevBtn = query(f, '[data-testid="gallery-prev"]') as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    nextBtn.click();
    f.detectChanges();
    expect(query(f, '[data-testid="gallery-page-indicator"]')?.textContent).toContain('Page 2 / 3');
    expect(f.componentInstance.PageIndexChanges).toEqual([1]);

    // Switch page size to 16 -> resets to Page 1 / 2 with 16 tiles
    const select = query(f, '[data-testid="gallery-page-size"]') as HTMLSelectElement;
    select.selectedIndex = 1; // 16
    select.dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(16);
    expect(query(f, '[data-testid="gallery-page-indicator"]')?.textContent).toContain('Page 1 / 2');

    // Switch page size to 25 -> 1 page with all 22 tiles
    select.selectedIndex = 2; // 25
    select.dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(22);
    expect(query(f, '[data-testid="gallery-page-indicator"]')?.textContent).toContain('Page 1 / 1');
  });

  it('bubbles active speakers onto Page 1 ahead of silent participants', async () => {
    const surfaces = makeGallerySurfaces(20);
    const f = await render({
      Surfaces: surfaces,
      PageSize: 9,
      ActiveSpeakers: ['p-19', 'p-17'],
    });

    const renderedKeys = queryAll(f, '.stage-gallery__tile').map((el) => el.getAttribute('data-surface'));
    expect(renderedKeys[0]).toBe('p-19');
    expect(renderedKeys[1]).toBe('p-17');
  });

  it('toggles Hide Self-View and Hide Non-Video filters and updates visible tiles', async () => {
    const f = await render({ Surfaces: makeGallerySurfaces(8), PageSize: 9 });
    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(8);

    (query(f, '[data-testid="filter-hide-self"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.HideSelfChanges).toEqual([true]);
    expect(query(f, '.stage-gallery__tile[data-surface="self"]')).toBeNull();
    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(7);

    (query(f, '[data-testid="filter-hide-non-video"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.HideNonVideoChanges).toEqual([true]);
    expect(queryAll(f, '.stage-gallery__tile')).toHaveLength(3);
  });

  it('prioritizes Host Spotlight over local pin and lets hosts toggle/clear Host Spotlight', async () => {
    const f = await render({
      Surfaces: makeGallerySurfaces(15),
      HostSpotlightIdentity: 'p-13',
      LocalPinnedIdentity: 'p-4',
      IsHost: true,
    });

    const spotlightTile = query(f, '.stage-gallery__tile--spotlight');
    expect(spotlightTile?.getAttribute('data-surface')).toBe('p-13');
    expect(query(f, '[data-testid="host-spotlight-badge"]')?.textContent).toContain('p-13');

    (query(f, '[data-testid="spotlight-btn-p-2"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.SpotlightRequests).toEqual(['p-2']);

    (query(f, '[data-testid="clear-host-spotlight"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.SpotlightRequests).toEqual(['p-2', null]);
  });
});
