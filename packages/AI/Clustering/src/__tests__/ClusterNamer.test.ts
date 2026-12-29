import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CLUSTER_NAMING_PROMPT_NAME, ClusterNamer } from '../ClusterNamer';
import { ClusterInfo, ClusterPoint, DEFAULT_REPRESENTATIVE_SAMPLE_SIZE, MAX_REPRESENTATIVE_SAMPLE_SIZE } from '../types';

function createMockUser(): UserInfo {
  return new UserInfo(null, {
    ID: 'user-namer-1',
    Name: 'Namer Tester',
    Email: 'namer@example.com',
    Type: 'User',
    IsActive: true,
  });
}

function makeClusters(count: number, userEditedIndices: number[] = []): ClusterInfo[] {
  const edited = new Set(userEditedIndices);
  return Array.from({ length: count }, (_, idx) => ({
    Index: idx,
    Label: `Cluster ${idx + 1}`,
    Color: '#5b8def',
    MemberCount: 10 + idx,
    IsUserEdited: edited.has(idx),
  }));
}

function mockPromptLookup(promptName: string | null): void {
  vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
  const prompts: MJAIPromptEntityExtended[] = promptName
    ? [{ Name: promptName } as MJAIPromptEntityExtended]
    : [];
  vi.spyOn(AIEngineBase.Instance, 'Prompts', 'get').mockReturnValue(prompts);
}

describe('ClusterNamer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns immediately when clusters is empty without calling AIEngineBase or AIPromptRunner', async () => {
    const configSpy = vi.spyOn(AIEngineBase.Instance, 'Config');
    const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt');
    const namer = new ClusterNamer();

    await namer.NameClusters([], [], createMockUser());

    expect(configSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
  });

  it('skips gracefully when the configured naming prompt is missing from metadata', async () => {
    mockPromptLookup(null);
    const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt');
    const clusters = makeClusters(2);
    const namer = new ClusterNamer();

    await namer.NameClusters(clusters, [], createMockUser());

    expect(execSpy).not.toHaveBeenCalled();
    expect(clusters.map((c) => c.Label)).toEqual(['Cluster 1', 'Cluster 2']);
  });

  it('truncates long representative labels to 160 chars, ignores outliers, and caps per-cluster samples', async () => {
    mockPromptLookup(CLUSTER_NAMING_PROMPT_NAME);
    const capturedSamples: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }> = [];
    vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async (params) => {
      const data = params.data as {
        clusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }>;
      };
      capturedSamples.push(...data.clusters);
      return {
        success: true,
        result: {
          labels: [{ clusterIndex: 0, label: '  Enterprise Cloud Infrastructure  ' }],
        },
      } as AIPromptRunResult;
    });

    const longTitle = 'A'.repeat(200);
    const points: ClusterPoint[] = [
      { X: 0, Y: 0, ClusterIndex: -1, Label: 'Noise Point', Key: 'noise-1', Metadata: {} },
      { X: 1, Y: 1, ClusterIndex: 0, Label: `  ${longTitle}  `, Key: 'p0', Metadata: {} },
      { X: 2, Y: 2, ClusterIndex: 0, Label: 'Short Anchor 1', Key: 'p1', Metadata: {} },
      { X: 3, Y: 3, ClusterIndex: 0, Label: 'Short Anchor 2', Key: 'p2', Metadata: {} },
      { X: 4, Y: 4, ClusterIndex: 0, Label: 'Excess Anchor 3', Key: 'p3', Metadata: {} },
    ];
    const clusters = makeClusters(1);
    const namer = new ClusterNamer();

    await namer.NameClusters(clusters, points, createMockUser(), CLUSTER_NAMING_PROMPT_NAME, 3);

    expect(capturedSamples).toHaveLength(1);
    expect(capturedSamples[0].clusterIndex).toBe(0);
    expect(capturedSamples[0].sampleLabels).toHaveLength(3);
    expect(capturedSamples[0].sampleLabels[0]).toHaveLength(160);
    expect(capturedSamples[0].sampleLabels[0].endsWith('...')).toBe(true);
    expect(capturedSamples[0].sampleLabels.slice(1)).toEqual(['Short Anchor 1', 'Short Anchor 2']);
    expect(clusters[0].Label).toBe('Enterprise Cloud Infrastructure');
  });

  it('batches high-K cluster lists into groups of at most 50 clusters per prompt call and preserves user-edited labels', async () => {
    mockPromptLookup(CLUSTER_NAMING_PROMPT_NAME);
    const batchSizes: number[] = [];
    vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async (params) => {
      const data = params.data as {
        clusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }>;
      };
      batchSizes.push(data.clusters.length);
      return {
        success: true,
        result: {
          labels: data.clusters.map((c) => ({
            clusterIndex: c.clusterIndex,
            label: c.clusterIndex === 5 ? '   ' : `Theme ${c.clusterIndex}`,
          })),
        },
      } as AIPromptRunResult;
    });

    const clusters = makeClusters(65, [0, 52]);
    const points: ClusterPoint[] = clusters.map((c) => ({
      X: c.Index,
      Y: 0,
      ClusterIndex: c.Index,
      Label: `Rep for ${c.Index}`,
      Key: `k-${c.Index}`,
      Metadata: {},
    }));

    const namer = new ClusterNamer();
    await namer.NameClusters(clusters, points, createMockUser());

    expect(batchSizes).toEqual([50, 15]);
    // User-edited clusters retain their original labels
    expect(clusters[0].Label).toBe('Cluster 1');
    expect(clusters[52].Label).toBe('Cluster 53');
    // Blank returned label leaves default intact
    expect(clusters[5].Label).toBe('Cluster 6');
    // Unedited clusters across both batches receive LLM labels
    expect(clusters[1].Label).toBe('Theme 1');
    expect(clusters[64].Label).toBe('Theme 64');
  });

  it('keeps default labels without throwing when ExecutePrompt fails or rejects, and clamps excessive sample caps', async () => {
    mockPromptLookup('Custom Prompt');
    let observedCapCheckCount = 0;
    vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt')
      .mockResolvedValueOnce({
        success: false,
        errorMessage: 'LLM rate limit',
        result: undefined,
      } as AIPromptRunResult)
      .mockRejectedValueOnce(new Error('Network reset'))
      .mockImplementationOnce(async (params) => {
        const data = params.data as {
          clusters: Array<{ clusterIndex: number; memberCount: number; sampleLabels: string[] }>;
        };
        observedCapCheckCount = data.clusters[0].sampleLabels.length;
        return {
          success: true,
          result: { labels: [{ clusterIndex: 0, label: 'Clamped Theme' }] },
        } as AIPromptRunResult;
      });

    const namer = new ClusterNamer();
    const clustersFail = makeClusters(2);
    await namer.NameClusters(clustersFail, [], createMockUser(), 'Custom Prompt');
    expect(clustersFail.map((c) => c.Label)).toEqual(['Cluster 1', 'Cluster 2']);

    const clustersThrow = makeClusters(2);
    await namer.NameClusters(clustersThrow, [], createMockUser(), 'Custom Prompt');
    expect(clustersThrow.map((c) => c.Label)).toEqual(['Cluster 1', 'Cluster 2']);

    const manyPoints: ClusterPoint[] = Array.from({ length: MAX_REPRESENTATIVE_SAMPLE_SIZE + 30 }, (_, idx) => ({
      X: idx,
      Y: 0,
      ClusterIndex: 0,
      Label: `Rep ${idx}`,
      Key: `rep-${idx}`,
      Metadata: {},
    }));
    const clustersClamped = makeClusters(1);
    await namer.NameClusters(clustersClamped, manyPoints, createMockUser(), 'Custom Prompt', MAX_REPRESENTATIVE_SAMPLE_SIZE + 50);

    expect(observedCapCheckCount).toBe(MAX_REPRESENTATIVE_SAMPLE_SIZE);
    expect(DEFAULT_REPRESENTATIVE_SAMPLE_SIZE).toBe(12);
    expect(clustersClamped[0].Label).toBe('Clamped Theme');
  });
});
