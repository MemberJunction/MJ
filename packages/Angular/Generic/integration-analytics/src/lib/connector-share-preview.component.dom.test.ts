import { describe, it, expect } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectorSharePreviewComponent } from './connector-share-preview.component';

interface RenderInputs {
    PayloadJson: string | null;
    IsLoading?: boolean;
}

async function render(inputs: RenderInputs): Promise<ComponentFixture<ConnectorSharePreviewComponent>> {
    const fixture = TestBed.createComponent(ConnectorSharePreviewComponent);
    fixture.componentInstance.PayloadJson = inputs.PayloadJson;
    fixture.componentInstance.IsLoading = inputs.IsLoading ?? false;
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
}

function Query(fixture: ComponentFixture<ConnectorSharePreviewComponent>, selector: string): HTMLElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(selector);
}

describe('ConnectorSharePreviewComponent (DOM)', () => {
    it('shows the row count of each connector table and only the connector section', async () => {
        const json = JSON.stringify({ ConsentTier: 'HealthAndAggregatedUsage', HealthSignals: { Buckets: [] }, Sections: { ConnectorRuns: { SchemaVersion: 1, WindowEndIso: '2026-12-11T10:00:00.000Z', DroppedRowCount: 0, Tables: { Runs: [{ RunNumber: 1 }], Objects: [{ RunNumber: 1 }, { RunNumber: 1 }], MissingFields: [] } } } });
        const fixture = await render({ PayloadJson: json });
        expect(Query(fixture, '[data-table="Runs"]')?.textContent).toContain('1');
        expect(Query(fixture, '[data-table="Objects"]')?.textContent).toContain('2');
        expect(Query(fixture, 'pre')?.textContent).not.toContain('HealthSignals');
    });

    it('says that rows left out did not match the section format', async () => {
        const json = JSON.stringify({ ConsentTier: 'HealthAndAggregatedUsage', Sections: { ConnectorRuns: { SchemaVersion: 1, WindowEndIso: '2026-12-11T10:00:00.000Z', DroppedRowCount: 2, Tables: { Runs: [], Objects: [], MissingFields: [] } } } });
        const fixture = await render({ PayloadJson: json });
        const text = Query(fixture, '.dropped')?.textContent ?? '';
        expect(text).toContain('2 rows were left out because they did not match the section format.');
        expect(text).not.toContain('small');
    });

    it('says when no connector runs would be sent', async () => {
        const fixture = await render({ PayloadJson: JSON.stringify({ ConsentTier: 'HealthOnly' }) });
        expect(fixture.nativeElement.textContent).toContain('No connector runs would be sent');
    });
});
