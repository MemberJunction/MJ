import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import {
  MediaStageComponent,
  MediaStageSurfaceDirective,
  type MediaStageScreenShareZoomMode,
  type MediaStageSurface,
} from './media-stage.component';

@Component({
  standalone: true,
  imports: [MediaStageComponent, MediaStageSurfaceDirective],
  template: `
    <mj-media-stage
      [Surfaces]="Surfaces"
      [ScreenShareZoomMode]="ZoomMode"
      [ScreenShareMediaWidth]="MediaWidth"
      [ScreenShareMediaHeight]="MediaHeight"
      (ScreenShareZoomModeChange)="ZoomChanges.push($event)"
      (ScreenSharePanChange)="PanChanges.push($event)"
    >
      <ng-template mjMediaStageSurface let-key>
        <div class="share-content">{{ key }}</div>
      </ng-template>
    </mj-media-stage>
  `,
})
class ShareZoomHostComponent {
  @Input() public Surfaces: MediaStageSurface[] = [
    { Key: 'share:alice', Label: "Alice's screen", Placement: 'stage', IsScreenShare: true },
  ];
  @Input() public ZoomMode: MediaStageScreenShareZoomMode = 'fit';
  @Input() public MediaWidth = 1920;
  @Input() public MediaHeight = 1080;
  public readonly ZoomChanges: MediaStageScreenShareZoomMode[] = [];
  public readonly PanChanges: Array<{ X: number; Y: number }> = [];
}

describe('MediaStageComponent Screen Share Zoom/Fit & Pan (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 960, 540)
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('toggles between fit and 100% zoom modes and supports clamped pointer panning', async () => {
    const f = renderComponentFixture(ShareZoomHostComponent);
    await Promise.resolve();
    f.detectChanges();

    const viewport = query(f, '[data-testid="share-zoom-pan-viewport"]') as HTMLElement;
    expect(viewport.getAttribute('data-zoom-mode')).toBe('fit');
    expect(viewport.style.transform).toBe('');

    const zoom100Btn = query(f, '[data-testid="share-zoom-100"]') as HTMLButtonElement;
    zoom100Btn.click();
    f.detectChanges();

    expect(viewport.getAttribute('data-zoom-mode')).toBe('100%');
    expect(viewport.style.transform).toContain('scale(2)');
    expect(f.componentInstance.ZoomChanges).toEqual(['100%']);

    // Pan inside 100% viewport (960x540 at scale 2 => maxPanX = 480, maxPanY = 270)
    const dispatchPointer = (type: string, x: number, y: number) =>
      viewport.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
    dispatchPointer('pointerdown', 200, 200);
    dispatchPointer('pointermove', 320, 140);
    dispatchPointer('pointerup', 320, 140);
    f.detectChanges();

    expect(f.componentInstance.PanChanges.at(-1)).toEqual({ X: 120, Y: -60 });
    expect(viewport.style.transform).toContain('translate3d(120px, -60px, 0)');

    // Clicking Fit resets both zoom mode and pan offset
    const fitBtn = query(f, '[data-testid="share-zoom-fit"]') as HTMLButtonElement;
    fitBtn.click();
    f.detectChanges();

    expect(viewport.getAttribute('data-zoom-mode')).toBe('fit');
    expect(f.componentInstance.ZoomChanges).toEqual(['100%', 'fit']);
    expect(f.componentInstance.PanChanges.at(-1)).toEqual({ X: 0, Y: 0 });
  });
});
