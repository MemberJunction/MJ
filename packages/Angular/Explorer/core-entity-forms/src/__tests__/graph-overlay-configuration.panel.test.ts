// Load the JIT compiler BEFORE any Angular library evaluates (matches core-entity-forms.test.ts).
import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injector, runInInjectionContext } from '@angular/core';
import { describe, it, expect } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPanel } from '@memberjunction/ng-base-forms';
import type {
    MJContentSourceEntity,
    MJContentSourceEntity_IContentSourceConfiguration,
    MJContentSourceEntity_IContentSourceGraphOverlayConfig,
} from '@memberjunction/core-entities';
import {
    GraphOverlayConfigurationPanel,
    LoadGraphOverlayConfigurationPanel,
} from '../lib/panels/content-sources/graph-overlay-configuration.panel';

interface FakeContentSourceRecord {
    ID: string;
    Name: string;
    GraphID: string | null;
    ConfigurationObject: MJContentSourceEntity_IContentSourceConfiguration | null;
}

function createFakeRecord(overrides: Partial<FakeContentSourceRecord> = {}): FakeContentSourceRecord {
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Policy Handbook Source',
        GraphID: null,
        ConfigurationObject: null,
        ...overrides,
    };
}

function createPanel(
    record: FakeContentSourceRecord,
    editMode = true,
): GraphOverlayConfigurationPanel {
    const injector = Injector.create({ providers: [] });
    const panel = runInInjectionContext(injector, () => new GraphOverlayConfigurationPanel());
    panel.Record = record as unknown as MJContentSourceEntity;
    panel.FormComponent = { EditMode: editMode } as unknown as BaseFormComponent;
    return panel;
}

function readOverlay(record: FakeContentSourceRecord): MJContentSourceEntity_IContentSourceGraphOverlayConfig | undefined {
    return record.ConfigurationObject?.GraphOverlay;
}

const GRAPH_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const GRAPH_A_UPPER = 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA';
const GRAPH_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const GRAPH_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const TIER_POLICY = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const TIER_REF = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

describe('GraphOverlayConfigurationPanel', () => {
    it('registers as a BaseFormPanel for MJ: Content Sources in after-fields slot with sortKey 150', () => {
        LoadGraphOverlayConfigurationPanel();
        const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseFormPanel);
        const match = registrations.find((r) => r.SubClass === GraphOverlayConfigurationPanel);
        expect(match).toBeDefined();
        expect(match?.Key).toBe('content-sources:graph-overlay-configuration');
        expect(match?.Metadata).toMatchObject({
            entity: 'MJ: Content Sources',
            slot: 'after-fields',
            sortKey: 150,
        });
    });

    it('defaults GraphBuildingEnabled to false and toggles GraphOverlay.Enabled on/off cleanly', () => {
        const record = createFakeRecord();
        const panel = createPanel(record);

        expect(panel.GraphBuildingEnabled).toBe(false);

        panel.ToggleGraphBuilding();
        expect(panel.GraphBuildingEnabled).toBe(true);
        expect(readOverlay(record)?.Enabled).toBe(true);
        expect('EnableGraphOverlay' in (readOverlay(record) ?? {})).toBe(false);

        panel.ToggleGraphBuilding();
        expect(panel.GraphBuildingEnabled).toBe(false);
        expect(readOverlay(record)?.Enabled).toBe(false);
        expect('EnableGraphOverlay' in (readOverlay(record) ?? {})).toBe(false);
    });

    it('rejects legacy EnableGraphOverlay, string Enabled, and Enabled:true with no target graph in Validate() (Findings 141, 155)', () => {
        const legacyRecord = createFakeRecord({
            ConfigurationObject: {
                GraphOverlay: { EnableGraphOverlay: true } as unknown as MJContentSourceEntity_IContentSourceGraphOverlayConfig,
            },
        });
        const legacyPanel = createPanel(legacyRecord);

        expect(legacyPanel.GraphBuildingEnabled).toBe(false);
        const legacyValidation = legacyPanel.Validate();
        expect('Success' in legacyValidation && legacyValidation.Success).toBe(false);
        expect(legacyPanel.ConfigurationValidationErrors.length).toBeGreaterThan(0);

        // Toggling via the panel writes canonical `Enabled` and clears the legacy key so Validate() passes.
        legacyPanel.GraphBuildingEnabled = false;
        expect(legacyPanel.GraphBuildingEnabled).toBe(false);
        expect(readOverlay(legacyRecord)?.Enabled).toBe(false);
        expect('EnableGraphOverlay' in (readOverlay(legacyRecord) ?? {})).toBe(false);
        const cleanedValidation = legacyPanel.Validate();
        expect('Success' in cleanedValidation && cleanedValidation.Success).toBe(true);

        // Enabled: true without any target graph is rejected; adding a target graph passes.
        legacyPanel.GraphBuildingEnabled = true;
        const missingGraphValidation = legacyPanel.Validate();
        expect('Success' in missingGraphValidation && missingGraphValidation.Success).toBe(false);
        legacyPanel.AddTargetGraph(GRAPH_A);
        const withGraphValidation = legacyPanel.Validate();
        expect('Success' in withGraphValidation && withGraphValidation.Success).toBe(true);

        // String "true" is also rejected on Validate() and never treated as enabled.
        const stringEnabledRecord = createFakeRecord({
            ConfigurationObject: {
                GraphOverlay: { Enabled: 'true' } as unknown as MJContentSourceEntity_IContentSourceGraphOverlayConfig,
            },
        });
        const stringEnabledPanel = createPanel(stringEnabledRecord);
        expect(stringEnabledPanel.GraphBuildingEnabled).toBe(false);
        const stringValidation = stringEnabledPanel.Validate();
        expect('Success' in stringValidation && stringValidation.Success).toBe(false);
    });

    it('does not toggle when EditMode is false', () => {
        const record = createFakeRecord();
        const panel = createPanel(record, false);

        panel.ToggleGraphBuilding();
        expect(panel.GraphBuildingEnabled).toBe(false);
        expect(record.ConfigurationObject).toBeNull();
    });

    it('sets Record.GraphID and TargetGraphs[0] on first add, appends second, and deduplicates UUIDs case-insensitively', () => {
        const record = createFakeRecord();
        const panel = createPanel(record);

        panel.AddTargetGraph(GRAPH_A);
        expect(record.GraphID).toBe(GRAPH_A);
        expect(readOverlay(record)?.TargetGraphs).toEqual([{ GraphID: GRAPH_A }]);

        // Case-insensitive UUID duplicate must be ignored.
        panel.AddTargetGraph(GRAPH_A_UPPER);
        expect(readOverlay(record)?.TargetGraphs).toHaveLength(1);

        panel.AddTargetGraph(GRAPH_B);
        expect(record.GraphID).toBe(GRAPH_A);
        expect(readOverlay(record)?.TargetGraphs).toEqual([
            { GraphID: GRAPH_A },
            { GraphID: GRAPH_B },
        ]);
        expect(panel.OrderedTargetGraphs.map((t) => t.GraphID)).toEqual([GRAPH_A, GRAPH_B]);
    });

    it('reorders targets and synchronizes Record.GraphID to the new first target', () => {
        const record = createFakeRecord();
        const panel = createPanel(record);

        panel.AddTargetGraph(GRAPH_A);
        panel.AddTargetGraph(GRAPH_B);
        panel.AddTargetGraph(GRAPH_C);

        panel.MoveTargetGraphUp(1);
        expect(record.GraphID).toBe(GRAPH_B);
        expect(readOverlay(record)?.TargetGraphs?.map((t) => t.GraphID)).toEqual([GRAPH_B, GRAPH_A, GRAPH_C]);

        panel.MoveTargetGraphDown(0);
        expect(record.GraphID).toBe(GRAPH_A);
        expect(readOverlay(record)?.TargetGraphs?.map((t) => t.GraphID)).toEqual([GRAPH_A, GRAPH_B, GRAPH_C]);
    });

    it('promotes the second target to Record.GraphID on removing the first, and clears to null when empty', () => {
        const record = createFakeRecord();
        const panel = createPanel(record);

        panel.AddTargetGraph(GRAPH_A);
        panel.AddTargetGraph(GRAPH_B);

        panel.RemoveTargetGraph(0);
        expect(record.GraphID).toBe(GRAPH_B);
        expect(readOverlay(record)?.TargetGraphs).toEqual([{ GraphID: GRAPH_B }]);

        panel.RemoveTargetGraph(0);
        expect(record.GraphID).toBeNull();
        expect(readOverlay(record)?.TargetGraphs).toBeUndefined();
        expect(panel.OrderedTargetGraphs).toEqual([]);
    });

    it('hydrates an existing ContentSource.GraphID as primary index 0 before stored additional targets', () => {
        const record = createFakeRecord({
            GraphID: GRAPH_A,
            ConfigurationObject: {
                GraphOverlay: {
                    Enabled: true,
                    TargetGraphs: [
                        { GraphID: GRAPH_B, ConceptTaxonomyMode: 'constrained' },
                        { GraphID: GRAPH_A_UPPER, ConceptMatchThreshold: 0.91 },
                    ],
                },
            },
        });
        const panel = createPanel(record);

        expect(panel.OrderedTargetGraphs).toEqual([
            { GraphID: GRAPH_A, ConceptMatchThreshold: 0.91 },
            { GraphID: GRAPH_B, ConceptTaxonomyMode: 'constrained' },
        ]);
    });

    it('persists per-target overrides cleanly on TargetGraphs[i] and clears them when reset', () => {
        const record = createFakeRecord();
        const panel = createPanel(record);
        panel.AvailableAuthorityTiers = [
            { ID: TIER_POLICY, Name: 'Board Policy', Rank: 90, Status: 'Active' },
            { ID: TIER_REF, Name: 'Reference', Rank: 20, Status: 'Active' },
        ];

        panel.AddTargetGraph(GRAPH_A);
        panel.AddTargetGraph(GRAPH_B);

        panel.SetTargetAuthorityTier(0, TIER_POLICY);
        panel.SetTargetTaxonomyMode(0, 'constrained');
        panel.SetTargetGroundingMode(0, 'full-canon');
        panel.SetTargetMatchThreshold(0, 0.88);

        panel.SetTargetAuthorityTier(1, TIER_REF);
        panel.SetTargetTaxonomyMode(1, 'auto-grow');
        panel.SetTargetGroundingMode(1, 'schema-and-queries');
        panel.SetTargetMatchThreshold(1, 1.5); // clamped to 1

        const targets = readOverlay(record)?.TargetGraphs;
        expect(targets).toEqual([
            {
                GraphID: GRAPH_A,
                AuthorityTierID: TIER_POLICY,
                AuthorityTier: 'Board Policy',
                ConceptTaxonomyMode: 'constrained',
                GroundingMode: 'full-canon',
                ConceptMatchThreshold: 0.88,
            },
            {
                GraphID: GRAPH_B,
                AuthorityTierID: TIER_REF,
                AuthorityTier: 'Reference',
                ConceptTaxonomyMode: 'auto-grow',
                GroundingMode: 'schema-and-queries',
                ConceptMatchThreshold: 1,
            },
        ]);

        // Reset overrides on target 0
        panel.SetTargetAuthorityTier(0, '');
        panel.SetTargetTaxonomyMode(0, '');
        panel.SetTargetGroundingMode(0, '');
        panel.SetTargetMatchThreshold(0, '');

        expect(readOverlay(record)?.TargetGraphs?.[0]).toEqual({ GraphID: GRAPH_A });
    });

    it('persists positive MaxCostPerRunUSD and preserves unrelated ConfigurationObject fields', () => {
        const record = createFakeRecord({
            ConfigurationObject: {
                TagTaxonomyMode: 'constrained',
                MaxItemsPerRun: 50,
            },
        });
        const panel = createPanel(record);

        expect(panel.MaxCostPerRunUSDValue).toBeNull();

        panel.MaxCostPerRunUSDValue = '12.50';
        expect(panel.MaxCostPerRunUSDValue).toBe(12.5);
        expect(readOverlay(record)?.MaxCostPerRunUSD).toBe(12.5);
        expect(record.ConfigurationObject?.TagTaxonomyMode).toBe('constrained');
        expect(record.ConfigurationObject?.MaxItemsPerRun).toBe(50);

        panel.MaxCostPerRunUSDValue = '';
        expect(panel.MaxCostPerRunUSDValue).toBeNull();
        expect(readOverlay(record)?.MaxCostPerRunUSD).toBeUndefined();

        panel.MaxCostPerRunUSDValue = -3;
        expect(panel.MaxCostPerRunUSDValue).toBeNull();
    });
});

describe('GraphOverlayConfigurationPanel CSS design token compliance', () => {
    const tokensFile = resolve(__dirname, '../../../../Generic/shared/src/lib/_tokens.scss');
    const cssFile = resolve(__dirname, '../lib/panels/content-sources/graph-overlay-configuration.panel.css');

    it('uses only defined --mj-* tokens, zero raw colors, and zero .mj-btn overrides', () => {
        const tokensSource = readFileSync(tokensFile, 'utf8');
        const defined = new Set<string>();
        for (const m of tokensSource.matchAll(/(--mj-[a-z0-9-]+)\s*:/g)) {
            defined.add(m[1]);
        }

        const css = readFileSync(cssFile, 'utf8');
        const referenced = [...css.matchAll(/var\(\s*(--mj-[a-z0-9-]+)\s*\)/g)].map((m) => m[1]);
        const undefinedRefs = referenced.filter((t) => !defined.has(t));
        expect([...new Set(undefinedRefs)]).toEqual([]);

        // Zero raw hex or rgb/rgba color literals
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(css).not.toMatch(/\brgba?\s*\(/i);

        // Never override .mj-btn inside component stylesheets
        expect(css).not.toMatch(/\.mj-btn\b/);
    });
});
