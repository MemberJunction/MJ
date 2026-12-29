import { describe, it, expect, vi } from 'vitest';
import { CreateImageMediaProjectSpec } from '@memberjunction/artifacts-core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MediaStudioViewerComponent } from './media-studio-viewer-plugin.component';

function stubProvider(): IMetadataProvider {
  return {
    Entities: [],
    ExecuteGQL: vi.fn(async () => ({})),
    RunView: vi.fn(async () => ({ Success: true, Results: [] })),
    RunViews: vi.fn(async () => []),
  } as unknown as IMetadataProvider;
}

describe('MediaStudioViewerComponent (DOM)', () => {
  it('mounts <mj-media-studio> and exposes Creative Brief tab + state snapshot for an Image Production', () => {
    const spec = CreateImageMediaProjectSpec('proj-dom-1', 'ICF Summit Poster', {
      Objective: 'Announce the 2026 ICF Madison Summit',
      Audience: 'ICF Member Cooperatives',
      Subject: 'Editorial artisan cheese showcase',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });

    const version = {
      ID: '11111111-1111-4111-8111-111111111111',
      ArtifactID: '22222222-2222-4222-8222-222222222222',
      VersionNumber: 1,
      Name: 'ICF Summit Poster',
      Content: JSON.stringify(spec),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(MediaStudioViewerComponent, {
      inputs: {
        Provider: stubProvider(),
        artifactVersion: version,
      },
    });

    expect(query(fixture, 'mj-media-studio')).not.toBeNull();
    const tabs = fixture.componentInstance.GetAdditionalTabs();
    expect(tabs.some((t) => t.label === 'Creative Brief')).toBe(true);
    const snap = fixture.componentInstance.GetCurrentStateSnapshot();
    expect(snap?.custom?.mediaKind).toBe('image');
    expect(snap?.custom?.projectId).toBe('proj-dom-1');
  });
});
