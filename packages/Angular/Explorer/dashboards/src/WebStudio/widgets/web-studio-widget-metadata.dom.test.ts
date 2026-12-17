import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { WebStudioBrandKitsWidgetComponent } from './web-studio-brand-kits-widget.component';
import { WebStudioPagesWidgetComponent } from './web-studio-pages-widget.component';
import { WebStudioSplitTestsWidgetComponent } from './web-studio-split-tests-widget.component';
import { WebStudioVisitorsWidgetComponent } from './web-studio-visitors-widget.component';

/** Specification of one `MJ: Components` row in the Web Studio application metadata. */
interface ComponentSpec {
    driverClass?: string;
    defaultRowSpan?: number;
    properties?: Array<{ name: string; type: string; required: boolean; defaultValue?: number; description: string }>;
}

interface MetadataNode {
    [key: string]: MetadataValue;
}
type MetadataValue = string | number | boolean | null | MetadataValue[] | MetadataNode;

/** Every `Specification` object in the metadata file, keyed by its driver class. */
function specsByDriverClass(): Map<string, ComponentSpec> {
    // vitest runs with the package directory as cwd; the metadata lives at the repo root.
    const file = resolve(process.cwd(), '../../../../metadata/applications/.web-studio-application.json');
    const specs = new Map<string, ComponentSpec>();
    const walk = (value: MetadataValue): void => {
        if (Array.isArray(value)) {
            value.forEach(walk);
        } else if (value && typeof value === 'object') {
            const spec = value['Specification'];
            if (spec && typeof spec === 'object' && !Array.isArray(spec) && typeof spec['driverClass'] === 'string') {
                specs.set(spec['driverClass'], spec as ComponentSpec);
            }
            Object.values(value).forEach(walk);
        }
    };
    walk(JSON.parse(readFileSync(file, 'utf8')) as MetadataValue);
    return specs;
}

const WIDGETS: Array<{ Name: string; Meta: WidgetDiscoveryMetadata }> = [
    { Name: 'WebStudioPagesWidget', Meta: WebStudioPagesWidgetComponent.WidgetDiscoveryMetadata },
    { Name: 'WebStudioBrandKitsWidget', Meta: WebStudioBrandKitsWidgetComponent.WidgetDiscoveryMetadata },
    { Name: 'WebStudioSplitTestsWidget', Meta: WebStudioSplitTestsWidgetComponent.WidgetDiscoveryMetadata },
    { Name: 'WebStudioVisitorsWidget', Meta: WebStudioVisitorsWidgetComponent.WidgetDiscoveryMetadata },
];

describe('Web Studio widget metadata mirrors the compiled discovery metadata (lazy discovery before the chunk loads)', () => {
    const specs = specsByDriverClass();
    for (const widget of WIDGETS) {
        it(`${widget.Name}: properties and default row span`, () => {
            const spec = specs.get(widget.Name);
            expect(spec).toBeDefined();
            expect(spec?.defaultRowSpan).toBe(widget.Meta.DefaultRowSpan);
            expect(spec?.properties).toEqual(
                (widget.Meta.Properties ?? []).map(p => ({ name: p.name, type: p.type, required: p.required, defaultValue: p.defaultValue, description: p.description })),
            );
        });
    }
});
