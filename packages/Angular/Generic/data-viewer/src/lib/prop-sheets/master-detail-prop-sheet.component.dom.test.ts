import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { MasterDetailPropSheetComponent } from './master-detail-prop-sheet.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from '../renderers/renderers-smoke-helper';

describe('MasterDetailPropSheetComponent (DOM)', () => {
  it('renders enable toggle and emits ConfigChange when toggled', () => {
    TestBed.configureTestingModule({ imports: [MasterDetailPropSheetComponent] });
    const fixture = TestBed.createComponent(MasterDetailPropSheetComponent);
    const comp = fixture.componentInstance;
    const emitted: unknown[] = [];
    comp.ConfigChange.subscribe((cfg) => emitted.push(cfg));

    comp.Schema = SAMPLE_RENDERER_SCHEMA;
    comp.SampleRows = SAMPLE_RENDERER_RECORDS;
    comp.Config = { enabled: false, layout: 'tabbed', panels: [] };
    fixture.detectChanges();

    const checkbox = fixture.nativeElement.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(checkbox).not.toBeNull();
    checkbox!.click();
    fixture.detectChanges();
    expect(emitted.length).toBeGreaterThanOrEqual(1);
  });

  it('renders existing panels list and layout selector when enabled', () => {
    TestBed.configureTestingModule({ imports: [MasterDetailPropSheetComponent] });
    const fixture = TestBed.createComponent(MasterDetailPropSheetComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SAMPLE_RENDERER_SCHEMA;
    comp.SampleRows = SAMPLE_RENDERER_RECORDS;
    comp.Config = {
      enabled: true,
      layout: 'tabbed',
      panels: [{ id: 'p1', type: 'record-overview', title: 'Member Summary' }],
    };
    fixture.detectChanges();

    const titleInput = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement | null;
    expect(titleInput?.value || fixture.nativeElement.textContent).toContain('Member Summary');
  });
});
