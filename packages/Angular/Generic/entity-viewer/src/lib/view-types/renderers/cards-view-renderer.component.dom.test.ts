import { describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { CardsViewRendererComponent } from './cards-view-renderer.component';

function makeCardsEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CRD-01',
    Name: 'Contacts',
    DisplayName: 'Contacts',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'Department', Type: 'nvarchar', Length: 100, AllowsNull: true, Sequence: 2 },
      { ID: 'F4', Name: 'Revenue', Type: 'money', AllowsNull: true, Sequence: 3 },
    ],
  });
}

describe('CardsViewRendererComponent (DOM)', () => {
  it('mounts mj-entity-cards and forwards record selection events', () => {
    const entity = makeCardsEntity();
    const record = { ID: 'R1', Name: 'Ada Lovelace', Department: 'Engineering', Revenue: 125000 };
    const fixture = renderComponentFixture(CardsViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = [record];
      },
    });
    expect(query(fixture, 'mj-entity-cards')).not.toBeNull();

    const selected = capture(fixture.componentInstance.recordSelected);
    fixture.componentInstance.onRecordSelected({ record, entity, compositeKey: undefined! });
    expect(selected).toEqual([record]);
  });

  it('supports layout switching, KPI badge, sectioned GroupBy, and multi-select batch bar', () => {
    const entity = makeCardsEntity();
    const records = [
      { ID: 'R1', Name: 'Ada Lovelace', Department: 'Engineering', Revenue: 125000 },
      { ID: 'R2', Name: 'Grace Hopper', Department: 'Research', Revenue: 98000 },
    ];
    const fixture = renderComponentFixture(CardsViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = records;
        c.config = {
          layout: 'compact',
          groupByField: 'Department',
          metricField: 'Revenue',
          metricFormat: 'currency',
          enableMultiSelect: true,
        };
      },
    });

    expect(queryAll(fixture, '[data-testid="cards-group-section"]').length).toBe(2);
    expect(queryAll(fixture, '[data-testid="card-kpi-badge"]').length).toBe(2);

    fixture.componentInstance.SelectAllVisible();
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="cards-batch-bar"]')).not.toBeNull();
    expect(fixture.componentInstance.MultiSelectedIds.size).toBe(2);
  });

  it('P2 #18: Copy Link copies a navigable /resource/record/<Entity>/<PK> URL by default and honors RecordUrlBuilder', () => {
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    const entity = makeCardsEntity();
    const record = { ID: 'R1', Name: 'Ada Lovelace', Department: 'Engineering', Revenue: 125000 };
    const fixture = renderComponentFixture(CardsViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = [record];
      },
    });
    const comp = fixture.componentInstance;
    const linkEvents = capture(comp.CopyRecordLinkRequested);

    comp.OnCopyLinkRequested({ Record: record, PkString: 'R1' });
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    const defaultUrl = writeTextSpy.mock.calls[0][0] as string;
    expect(defaultUrl).toContain('/resource/record/Contacts/R1');
    expect(defaultUrl).not.toBe('Contacts:R1');
    expect(linkEvents).toHaveLength(1);
    expect(linkEvents[0].Url).toBe(defaultUrl);

    // Custom RecordUrlBuilder overrides URL generation
    comp.RecordUrlBuilder = (entityName, pk) => `https://app.example.com/entities/${entityName}/${pk}`;
    comp.OnCopyLinkRequested({ Record: record, PkString: 'R1' });
    expect(writeTextSpy.mock.calls[1][0]).toBe('https://app.example.com/entities/Contacts/R1');
  });
});
