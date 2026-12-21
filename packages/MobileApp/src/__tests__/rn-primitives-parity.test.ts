import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    MJ_CONTROL_HEIGHTS,
    MJ_RADII,
    MJ_RESOLVED_TOKENS_DARK,
    MJ_RESOLVED_TOKENS_LIGHT,
    MJ_SPACING,
    MJ_TYPOGRAPHY,
} from '@memberjunction/ui-primitives-core/core';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import {
    BuildNativeTokenTheme,
    ChatColors,
    ColorForAgent,
    Colors,
    ColorsDark,
    ControlHeights,
    Radius,
    Shadow,
    Spacing,
    Type,
} from '@/theme/tokens';
import {
    BuildPrimitiveParitySnapshot,
    CORE_RN_PRIMITIVE_SLUGS,
    ComputeButtonProps,
    ComputeEmptyStateProps,
    ComputeProgressRingProps,
    CreateMobileUIPrimitiveRegistry,
    DetectPrimitiveOnlySpec,
    MobileBadge,
    MobileButton,
    MobileCard,
    MobileEmptyState,
    MobileIcon,
    MobileMetric,
    MobileProgressRing,
    MobileRow,
    MobileStatTile,
    MobileSurface,
    ResolveNativeButtonStyle,
    ResolveNativeEmptyStateStyle,
    ResolveNativeProgressRingStyle,
    ShouldUseNativePrimitivesRenderer,
} from '@/interactive/rn-primitives';
import { AssessSpec } from '@/interactive/mobile-safety';

function collectTsFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        const full = resolve(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            if (entry === 'node_modules' || entry === 'dist') continue;
            collectTsFiles(full, out);
        } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
            out.push(full);
        }
    }
    return out;
}

describe('RN MJ UI Primitives (G3) & Token Derivation (AC-MOB-4)', () => {
    it('derives theme/tokens.ts values directly from @memberjunction/ui-primitives-core while preserving backwards-compatible exports', () => {
        expect(Colors.bg).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-page']);
        expect(Colors.surface).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface']);
        expect(Colors.surface2).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface-sunken']);
        expect(Colors.ink).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-text-primary']);
        expect(Colors.brand).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary']);
        expect(Colors.line2).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-border-default']);

        expect(ColorsDark.surface).toBe(MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface']);
        expect(ColorsDark.brand).toBe(MJ_RESOLVED_TOKENS_DARK['--mj-brand-primary']);

        expect(ChatColors.bubbleUserBg).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary']);
        expect(Spacing.xs).toBe(MJ_SPACING['1']);
        expect(Spacing.lg).toBe(MJ_SPACING['4']);
        expect(Radius.md).toBe(MJ_RADII.md);
        expect(Radius.pill).toBe(MJ_RADII.pill);
        expect(Type.body).toBe(MJ_TYPOGRAPHY.sizes.base);
        expect(Type.bold).toBe(MJ_TYPOGRAPHY.fontWeights.bold);
        expect(ControlHeights.Coarse.md).toBe(MJ_CONTROL_HEIGHTS.coarse.md);
        expect(Shadow.card.elevation).toBe(2);
        expect(ColorForAgent('Sage')).toBe(Colors.agentDefault);

        const nativeLight = BuildNativeTokenTheme('light');
        const nativeDark = BuildNativeTokenTheme('dark');
        expect(nativeLight.BgSurface).toBe(MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface']);
        expect(nativeDark.BgSurface).toBe(MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface']);
    });

    it('implements all 10 core RN widget primitives with G3 structure/token/touch-target parity', () => {
        expect(CORE_RN_PRIMITIVE_SLUGS).toEqual([
            'surface',
            'row',
            'badge',
            'metric',
            'card',
            'stat-tile',
            'icon',
            'empty-state',
            'progress-ring',
            'button',
        ]);

        const registry = CreateMobileUIPrimitiveRegistry({ CoarsePointer: true });
        expect(Object.keys(registry)).toEqual(
            expect.arrayContaining([
                'Surface',
                'SurfaceHeader',
                'SurfaceBody',
                'SurfaceFooter',
                'Row',
                'RowLeading',
                'RowContent',
                'RowTrailing',
                'Badge',
                'Metric',
                'Card',
                'CardHeader',
                'CardBody',
                'CardFooter',
                'StatTile',
                'Icon',
                'EmptyState',
                'ProgressRing',
                'Button',
            ]),
        );

        // Pure compute & style resolution parity for EmptyState, ProgressRing, Button
        const emptyComputed = ComputeEmptyStateProps({ Title: 'No records', Message: 'Try another filter', Variant: 'error' });
        expect(emptyComputed.SafeTone).toBe('error');
        expect(emptyComputed.ClassName).toContain('mj-empty-state--tone-error');
        const emptyStyle = ResolveNativeEmptyStateStyle({ Title: 'No records' });
        expect(emptyStyle.ContainerStyle.backgroundColor).toBe(Colors.surface2);

        const ringComputed = ComputeProgressRingProps({ Value: 150, Max: 100, Size: 'md', Tone: 'success' });
        expect(ringComputed.Percentage).toBe(100);
        expect(ringComputed.StrokeDashoffset).toBe(0);
        expect(ringComputed.ClassName).toContain('mj-progress-ring--tone-success');
        const ringStyle = ResolveNativeProgressRingStyle({ Value: 60 });
        expect(ringStyle.TrackStyle.width).toBe(52);

        const buttonComputed = ComputeButtonProps({ Label: 'Save', Variant: 'primary', Size: 'sm', CoarsePointer: true });
        expect(buttonComputed.MinHeightPx).toBe(44); // Coarse-pointer 44px touch target parity
        expect(buttonComputed.ClassName).toContain('mj-button--variant-primary');
        const buttonStyle = ResolveNativeButtonStyle({ Label: 'Save', Variant: 'primary' });
        expect(buttonStyle.ContainerStyle.backgroundColor).toBe(Colors.brand);

        // Render all 10 primitive wrappers cleanly in Node under rn-stub
        const rendered = [
            MobileSurface({ Level: 'base', children: 'S' }),
            MobileRow({ Density: 'md', Interactive: true, children: 'R' }),
            MobileBadge({ Tone: 'info', children: 'B' }),
            MobileMetric({ Label: 'Deals', Value: 14 }),
            MobileCard({ Level: 'elevated', children: 'C' }),
            MobileStatTile({ Label: 'Win Rate', Value: '68%', BadgeText: 'Up' }),
            MobileIcon({ Name: 'sparkles', Decorative: true }),
            MobileEmptyState({ Title: 'Empty' }),
            MobileProgressRing({ Value: 75 }),
            MobileButton({ Label: 'Submit' }),
        ];
        for (const el of rendered) {
            expect(el).toBeDefined();
            expect(el.type).toBeDefined();
        }

        const parity = BuildPrimitiveParitySnapshot();
        expect(parity.Surface.ClassName).toContain('mj-surface');
        expect(parity.Row.ClassName).toContain('mj-row');
        expect(parity.Badge.ClassName).toContain('mj-badge');
        expect(parity.Metric.ClassName).toContain('mj-metric');
        expect(parity.Card.ClassName).toContain('mj-card');
        expect(parity.StatTile.ClassName).toContain('mj-stat-tile');
        expect(parity.Icon.ClassName).toContain('mj-icon');
        expect(parity.EmptyState.ClassName).toContain('mj-empty-state');
        expect(parity.ProgressRing.ClassName).toContain('mj-progress-ring');
        expect(parity.Button.ClassName).toContain('mj-button');
    });

    it('detects primitive-only ComponentSpecs for zero-WebView native swap-in and rejects DOM/canvas specs', () => {
        const primitiveSpec: ComponentSpec = {
            name: 'PipelineWidget',
            title: 'Pipeline Widget',
            description: 'Uses MJ UI Primitives',
            type: 'report',
            location: 'embedded',
            componentRole: 'widget',
            code: `
                export default function PipelineWidget({ primitives }) {
                    const { Card, StatTile, ProgressRing, Button } = primitives;
                    return (
                        <primitives.Surface Level="base">
                            <Card Level="elevated">
                                <StatTile Label="ARR" Value="$1.2M" />
                                <ProgressRing Value={82} />
                                <Button Label="Refresh" />
                            </Card>
                        </primitives.Surface>
                    );
                }
            `,
            functionalRequirements: 'Display KPI',
            technicalDesign: 'Primitives only',
            exampleUsage: '<PipelineWidget />',
        };

        const analysis = DetectPrimitiveOnlySpec(primitiveSpec);
        expect(analysis.CanUseNativePrimitives).toBe(true);
        expect(analysis.UsedPrimitives).toEqual(['surface', 'card', 'stat-tile', 'progress-ring', 'button']);
        expect(ShouldUseNativePrimitivesRenderer(primitiveSpec)).toBe(true);

        const assessed = AssessSpec(primitiveSpec);
        expect(assessed.Mode).toBe('native');
        expect(assessed.NativePrimitives).toBe(true);
        expect(assessed.UsedPrimitives).toEqual(['surface', 'card', 'stat-tile', 'progress-ring', 'button']);

        const canvasSpec: ComponentSpec = {
            ...primitiveSpec,
            name: 'CanvasChartWidget',
            libraries: [{ name: 'chart.js', globalVariable: 'Chart' }],
            code: 'export default function CanvasChartWidget({ primitives }) { return <primitives.Card><canvas id="c" /></primitives.Card>; }',
        };
        expect(DetectPrimitiveOnlySpec(canvasSpec).CanUseNativePrimitives).toBe(false);
        expect(AssessSpec(canvasSpec).Mode).toBe('dom');
    });

    it('satisfies AC-MOB-6 static gates across new/edited MobileApp files and .mj/specs/one-contract-s2-mobile', () => {
        const anyPattern = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');
        const unknownPattern = new RegExp(':\\s*' + 'unknown\\b|\\bas\\s+' + 'unknown\\b|<' + 'unknown>|,\\s*' + 'unknown\\b');
        const trademarkPattern = /\bopen[- ]?canvas\b/i;

        const targetFiles = [
            resolve(__dirname, '../dashboards/dashboard-config.ts'),
            resolve(__dirname, '../theme/tokens.ts'),
            resolve(__dirname, '../interactive/rn-primitives.ts'),
            resolve(__dirname, '../interactive/widget-host-bridge.ts'),
            resolve(__dirname, '../interactive/dom-host/bridge-protocol.ts'),
            resolve(__dirname, '../interactive/dom-host/library-definitions.ts'),
            resolve(__dirname, '../interactive/dom-host/host-page.ts'),
            resolve(__dirname, '../interactive/dom-host/DomComponentHost.tsx'),
            resolve(__dirname, '../interactive/InteractiveComponentRenderer.tsx'),
            resolve(__dirname, '../interactive/ComponentRenderer.tsx'),
            resolve(__dirname, '../updates/mobile-update-host-adapter.ts'),
            resolve(__dirname, '../updates/update-banner-controller.ts'),
            resolve(__dirname, '../updates/UpdateBanner.tsx'),
            resolve(__dirname, '../updates/index.ts'),
        ];

        for (const filePath of targetFiles) {
            const content = readFileSync(filePath, 'utf8');
            expect(content, `${filePath} must not use any`).not.toMatch(anyPattern);
            expect(content, `${filePath} must not use lazy unknown`).not.toMatch(unknownPattern);
            expect(content, `${filePath} must not use localStorage/sessionStorage`).not.toMatch(/\b(localStorage|sessionStorage)\b/);
            expect(content, `${filePath} must not re-export from @memberjunction/*`).not.toMatch(/export\s+\{[^}]*\}\s+from\s+['"]@memberjunction\//);
            expect(content, `${filePath} must have zero legacy trademarked terms`).not.toMatch(trademarkPattern);
        }

        // Also scan all MobileApp files for trademarked terms
        for (const filePath of collectTsFiles(resolve(__dirname, '..'))) {
            const content = readFileSync(filePath, 'utf8');
            expect(content, `${filePath} must have zero legacy trademarked terms`).not.toMatch(trademarkPattern);
        }
    });
});
