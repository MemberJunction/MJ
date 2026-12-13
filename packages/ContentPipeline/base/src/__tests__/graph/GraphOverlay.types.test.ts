import { describe, it, expect } from 'vitest';
import {
    DEFAULT_GRAPH_EXTRACTION_PROMPT_NAME,
    DEFAULT_GRAPH_OVERLAY_MAX_COST_USD,
    DEFAULT_GRAPH_SYNTHESIZER_KEY,
    FinalizeGraphOverlayConfig,
    MergeGraphOverlayConfig,
    ResolveGraphOverlayConfig,
} from '../../graph/GraphOverlay.types.js';

describe('GraphOverlay.types configuration resolution', () => {
    it('applies documented defaults including cost cap, prompt name, and ManagedPrompt key', () => {
        const resolved = ResolveGraphOverlayConfig('graph-1', { GraphOverlay: { Enabled: true } });

        expect(resolved.Enabled).toBe(true);
        expect(resolved.EnableGraphOverlay).toBe(true);
        expect(resolved.GraphID).toBe('graph-1');
        expect(resolved.SynthesizerKey).toBe(DEFAULT_GRAPH_SYNTHESIZER_KEY);
        expect(resolved.SynthesizerKey).toBe('ManagedPrompt');
        expect(resolved.MaxCostPerRunUSD).toBe(DEFAULT_GRAPH_OVERLAY_MAX_COST_USD);
        expect(resolved.MaxCostPerRunUSD).toBeGreaterThan(0);
        expect(resolved.AIConfigurationID).toBeNull();
        expect(resolved.ExtractionPromptName).toBe(DEFAULT_GRAPH_EXTRACTION_PROMPT_NAME);
        expect(resolved.ExtractionPromptName).toBe('Graph Concept Extraction');
    });

    it('merges MaxCostPerRunUSD (and CostCapUSD alias), AIConfigurationID, and ExtractionPromptName across layers', () => {
        const typeLayer = {
            GraphOverlay: {
                CostCapUSD: 2.5,
                AIConfigurationID: 'ai-cfg-default',
                ExtractionPromptName: 'Custom Prompt A',
            },
        };
        const sourceLayer = {
            GraphOverlay: {
                Enabled: true,
                MaxCostPerRunUSD: 1.25,
                AIConfigurationID: 'ai-cfg-source',
            },
        };
        const runLayer = {
            GraphOverlay: {
                MaxCostPerRunUSD: 0.75,
            },
        };

        const resolved = ResolveGraphOverlayConfig('graph-2', typeLayer, sourceLayer, runLayer);
        expect(resolved.Enabled).toBe(true);
        expect(resolved.MaxCostPerRunUSD).toBe(0.75);
        expect(resolved.AIConfigurationID).toBe('ai-cfg-source');
        expect(resolved.ExtractionPromptName).toBe('Custom Prompt A');
    });

    it('preserves backwards-compatible JSON parsing for legacy SynthesizerKey values and explicit null overrides', () => {
        const resolved = ResolveGraphOverlayConfig(
            null,
            {
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'graph-legacy',
                    SynthesizerKey: 'Deterministic',
                    AIConfigurationID: 'ai-cfg-1',
                },
            },
            {
                GraphOverlay: {
                    AIConfigurationID: null,
                    MaxCostPerRunUSD: 0,
                },
            },
        );

        expect(resolved.EnableGraphOverlay).toBe(true);
        expect(resolved.GraphID).toBe('graph-legacy');
        expect(resolved.SynthesizerKey).toBe('Deterministic');
        expect(resolved.AIConfigurationID).toBeNull();
        expect(resolved.MaxCostPerRunUSD).toBe(0);
    });

    it('ignores invalid non-finite or negative MaxCostPerRunUSD values when merging', () => {
        const merged = MergeGraphOverlayConfig('graph-3', {
            GraphOverlay: {
                MaxCostPerRunUSD: -4,
                ExtractionPromptName: '   ',
            },
        });
        const finalized = FinalizeGraphOverlayConfig(merged);

        expect(merged.MaxCostPerRunUSD).toBeUndefined();
        expect(merged.ExtractionPromptName).toBeUndefined();
        expect(finalized.MaxCostPerRunUSD).toBe(DEFAULT_GRAPH_OVERLAY_MAX_COST_USD);
        expect(finalized.ExtractionPromptName).toBe(DEFAULT_GRAPH_EXTRACTION_PROMPT_NAME);
    });
});
