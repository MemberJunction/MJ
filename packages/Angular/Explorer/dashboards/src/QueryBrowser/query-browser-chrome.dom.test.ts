import { describe, it, expect } from 'vitest';
import { ResourceData } from '@memberjunction/core-entities';
import { QueryBrowserResourceComponent } from './query-browser-resource.component';

/**
 * Verifies the Option A Command Studio page-chrome switching on QueryBrowserResourceComponent:
 * - Standalone (e.g. Data Explorer → Queries nav item): renders outer `<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>`.
 * - Embedded inside Admin's `AdminDataSchema` shell: suppresses the outer page header to avoid doubled headers.
 */
function createComponentWithData(driverClass?: string): QueryBrowserResourceComponent {
    const component = Object.create(QueryBrowserResourceComponent.prototype) as QueryBrowserResourceComponent;
    const data = new ResourceData();
    data.Configuration = driverClass ? { driverClass } : {};
    Object.defineProperty(component, '_data', { value: data, writable: true });
    return component;
}

describe('QueryBrowserResourceComponent Command Studio chrome', () => {
    it('treats standalone Data Explorer → Queries as non-embedded (renders page header)', () => {
        const component = createComponentWithData('QueryBrowserResource');
        expect(component.IsEmbeddedInAdminShell).toBe(false);
    });

    it('treats missing Configuration.driverClass as non-embedded', () => {
        const component = createComponentWithData();
        expect(component.IsEmbeddedInAdminShell).toBe(false);
    });

    it('detects AdminDataSchema embedding and suppresses duplicate outer page header', () => {
        const component = createComponentWithData('AdminDataSchema');
        expect(component.IsEmbeddedInAdminShell).toBe(true);
    });
});
