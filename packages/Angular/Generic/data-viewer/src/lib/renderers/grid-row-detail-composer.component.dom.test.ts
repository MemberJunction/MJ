import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { GridRowDetailComposerComponent } from './grid-row-detail-composer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('GridRowDetailComposerComponent (DOM)', () => {
  it('renders record-overview fields and emits OpenRecordRequested on Open Full Record click', () => {
    TestBed.configureTestingModule({ imports: [GridRowDetailComposerComponent] });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    const opened: unknown[] = [];
    comp.OpenRecordRequested.subscribe((ev) => opened.push(ev));

    comp.Schema = SAMPLE_RENDERER_SCHEMA;
    comp.Record = SAMPLE_RENDERER_RECORDS[0]!;
    comp.RowKey = 'p-1';
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [{ id: 'ov', type: 'record-overview', title: 'Summary', fields: ['Name', 'Status'], showOpenRecordButton: true }],
    };
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.textContent).toContain('Alpha Launch');
    const openBtn = host.querySelector<HTMLButtonElement>('[data-testid="detail-open-record-btn"]');
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(opened).toHaveLength(1);
  });

  it('switches active panel tab cleanly in tabbed layout with resolved panel icons', () => {
    TestBed.configureTestingModule({ imports: [GridRowDetailComposerComponent] });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SAMPLE_RENDERER_SCHEMA;
    comp.Record = SAMPLE_RENDERER_RECORDS[0]!;
    comp.RowKey = 'p-1';
    comp.MasterDetail = {
      enabled: true,
      layout: 'tabbed',
      panels: [
        { id: 'ov-1', type: 'record-overview', title: 'Overview', fields: ['Name'] },
        { id: 'ov-2', type: 'record-overview', title: 'Details', fields: ['Status'] },
      ],
    };
    fixture.detectChanges();

    const tabs = fixture.nativeElement.querySelectorAll('.mj-detail-tab') as NodeListOf<HTMLButtonElement>;
    expect(tabs.length).toBe(2);
    tabs[1]!.click();
    fixture.detectChanges();
    expect(comp.ActiveTabId).toBe('ov-2');
    expect(fixture.nativeElement.textContent).toContain('Active');
  });
});
