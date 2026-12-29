import { describe, it, expect, vi } from 'vitest';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, query, text } from '@memberjunction/ng-test-utils';
import { MediaProductionArtifactPreviewComponent } from './media-production-artifact-preview.component';

function stubProvider(): IMetadataProvider {
  return {
    Entities: [],
    ExecuteGQL: vi.fn(async (_q: string, vars: { fileId?: string; FileID?: string }) => {
      const id = vars?.fileId ?? vars?.FileID ?? 'file';
      return {
        CreateMediaAccessToken: { Success: true, Url: `http://localhost:4000/media/${id}`, MimeType: 'image/png' },
        CreateFileAccessToken: { Success: true, Url: `http://localhost:4000/media/${id}`, MimeType: 'image/png' },
        MintMediaAccessToken: { Success: true, Url: `http://localhost:4000/media/${id}`, MimeType: 'image/png' },
      };
    }),
  } as unknown as IMetadataProvider;
}

describe('MediaProductionArtifactPreviewComponent (DOM)', () => {
  it('renders Audio Production waveform preview with chapter count and duration', () => {
    const audioSpec = CreateAudioMediaProjectSpec('aud-preview-1', 'ICF Weekly Briefing', {
      Objective: 'Weekly cooperative market update',
      Audience: 'ICF Producers',
    });
    audioSpec.Audio.BeatsById['b-1'] = {
      BeatID: 'b-1',
      OrderKey: 'V',
      Label: 'Export Volume',
      DurationTicks: 60000,
    };

    const version = {
      ID: 'ver-aud-1',
      ArtifactID: 'art-aud-1',
      VersionNumber: 1,
      Name: 'ICF Weekly Briefing',
      Content: JSON.stringify(audioSpec),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(MediaProductionArtifactPreviewComponent, {
      inputs: {
        Provider: stubProvider(),
        artifactVersion: version,
      },
    });

    expect(fixture.componentInstance.MediaKind).toBe('audio');
    expect(fixture.componentInstance.AudioChapterCount).toBe(1);
    expect(query(fixture, '.mp-preview__waveform')).not.toBeNull();
  });

  it('renders Image Production preview metadata and hydrates primary image URL', async () => {
    const imgSpec = CreateImageMediaProjectSpec('img-preview-1', 'ICF Poster', {
      Objective: 'Hero visual',
      Audience: 'Members',
      Subject: 'Cheese board',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    imgSpec.Image.VariantsById['var-1'] = {
      VariantID: 'var-1',
      IterationID: 'iter-1',
      Label: 'Editorial Take 1',
      FileID: '44444444-4444-4444-8444-444444444444',
      Format: 'png',
      Width: 1600,
      Height: 900,
      IsSelected: true,
      IsPublished: false,
    };

    const version = {
      ID: 'ver-img-1',
      ArtifactID: 'art-img-1',
      VersionNumber: 1,
      Name: 'ICF Poster',
      Content: JSON.stringify(imgSpec),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(MediaProductionArtifactPreviewComponent, {
      inputs: {
        Provider: stubProvider(),
        artifactVersion: version,
      },
    });
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();

    expect(fixture.componentInstance.MediaKind).toBe('image');
    expect(fixture.componentInstance.VariantCount).toBe(1);
    expect(fixture.componentInstance.PrimaryImageUrl).toContain('44444444-4444-4444-8444-444444444444');
    expect((query(fixture, 'img') as HTMLImageElement | null)?.getAttribute('src')).toContain('44444444-4444-4444-8444-444444444444');
  });
});
