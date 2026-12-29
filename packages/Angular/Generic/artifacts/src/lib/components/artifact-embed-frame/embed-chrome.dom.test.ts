import { CommonModule } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import type { EmbedChrome, PreparedMediaPlayback } from '@memberjunction/artifacts-core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { EmbedContractSpec } from '@memberjunction/viewing-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactEmbedFrameComponent } from './artifact-embed-frame.component';

const artifact = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const version = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const spec: EmbedContractSpec = { SourceKind: 'artifact', TargetId: artifact, VersionId: version, DisplayMode: 'snapshot' };

function renderFrame(options: Partial<ArtifactEmbedFrameComponent> = {}) {
  return renderComponentFixture(ArtifactEmbedFrameComponent, {
    imports: [CommonModule, FormsModule, MJButtonDirective],
    declarations: [ArtifactEmbedFrameComponent],
    inputs: { Editable: true, Spec: spec, ...options },
  });
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});

describe('per-embed chrome', () => {
  it('preserves legacy headers, emits editor choices and honors explicit, spec and surface precedence', () => {
    const f = renderFrame();
    const frame = f.componentInstance;
    const root: HTMLElement = f.nativeElement;
    expect(frame.EffectiveEmbedChrome).toBe('full');
    expect(root.querySelector('[data-testid="embed-mode-live"]')).toBeTruthy();
    const changed: EmbedChrome[] = [];
    frame.EmbedChromeChanged.subscribe(value => changed.push(value));
    const picker = root.querySelector<HTMLSelectElement>('[aria-label="Embed chrome"]')!;
    picker.value = 'minimal';
    picker.dispatchEvent(new Event('change'));
    expect(changed).toEqual(['minimal']);
    f.componentRef.setInput('DefaultEmbedChrome', 'minimal');
    f.detectChanges();
    expect(root.querySelector('.mj-embed-frame--minimal [aria-label="Open in Tab"]')).toBeTruthy();
    expect(root.querySelector('[data-testid="embed-frame-type-badge"]')).toBeTruthy();
    expect(root.querySelector('select, [data-testid="embed-mode-live"], [data-testid="embed-remove-btn"]')).toBeNull();
    f.componentRef.setInput('IsSlideSlot', true);
    f.detectChanges();
    expect(root.querySelector('header')).toBeNull();
    f.componentRef.setInput('Spec', { ...spec, EmbedChrome: 'full' });
    f.detectChanges();
    expect(root.querySelector('header')).toBeTruthy();
    f.componentRef.setInput('EmbedChrome', 'content-only');
    f.detectChanges();
    expect(root.querySelector('.mj-embed-frame--content-only')).toBeTruthy();
    expect(root.querySelector('header')).toBeNull();
  });

  it('keeps unverified and denied states visible without a header or snapshot bar', () => {
    const f = renderFrame({
      EmbedChrome: 'content-only', ShowSnapshotBar: false, SnapshotVerified: false,
      FrozenSnapshot: {
        FrozenByUserID: 'spoof', FrozenByUserName: 'Forged attribution', FrozenAt: new Date(0).toISOString(),
        SecurityWarningAcknowledged: true, Rows: [], Columns: [], TotalRowCount: 0,
      },
    });
    const root: HTMLElement = f.nativeElement;
    expect(root.textContent).toContain('Unverified Snapshot');
    expect(root.textContent).not.toContain('Forged attribution');
    f.componentInstance.AccessDenied = true;
    f.componentRef.setInput('Editable', false);
    f.detectChanges();
    expect(root.querySelector('[data-testid="embed-access-denied"]')).toBeTruthy();
  });

  it.each(['Image', 'Video', 'Audio'] as const)('mounts an authorized %s only in the matching presentation slot', kind => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const media: PreparedMediaPlayback = {
      Kind: kind, ArtifactID: artifact, ArtifactVersionID: version, FileID: 'file', OccurrenceKey: 'a:b:c',
      StreamUrl: '/media/file?token=test', ContentType: 'video/mp4', Playback: { Loop: true, AutoplayMuted: true },
    };
    const f = renderFrame({ IsSlideSlot: true, PreparedMedia: media });
    const root: HTMLElement = f.nativeElement;
    expect(root.querySelector('video,audio,img')).toBeNull();
    f.componentRef.setInput('PresentationMode', true);
    f.detectChanges();
    const player = root.querySelector(kind === 'Image' ? 'img' : kind.toLowerCase());
    expect(player?.getAttribute('src')).toBe(media.StreamUrl);
    if (player instanceof HTMLMediaElement) {
      expect([player.controls, player.loop, player.autoplay, player.muted]).toEqual([true, true, true, true]);
    }
    expect(f.componentInstance.EffectiveDisplayMode).toBe('snapshot');
    for (const source of ['saved_query', 'entity_records', 'user_view']) {
      f.componentRef.setInput('Spec', { ...spec, SourceKind: source, DisplayMode: 'live' });
      f.detectChanges();
      expect(root.querySelector('video,audio,img,mj-query-viewer,mj-entity-viewer')).toBeNull();
      expect(f.componentInstance.EffectiveDisplayMode).toBe('snapshot');
    }
  });
});
