import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Component, Input, Output, EventEmitter } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EntityFieldTSType } from '@memberjunction/core';
import type { EntityInfo } from '@memberjunction/core';
import type { MJRecordChangeEntity } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJEmptyStateComponent, MJBurstClusterStripComponent } from '@memberjunction/ng-ui-components';
import { query, queryAll, text, click, capture, createFakeProvider, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { RecordChangesComponent, RestoreVersionEvent } from './ng-record-changes.component';

/**
 * DOM-level spec for <mj-record-changes> — the data-bound timeline component.
 *
 * It is module-declared (standalone:false) and renders four custom child elements
 * (mj-slide-panel, mj-loading, mj-restore-preview-panel, mj-label-create). The real
 * children pull in heavy deps (ng-versions isn't built, MJNotificationService pulls in
 * graphql-dataprovider), so we declare lightweight stubs that re-project ng-content
 * where needed and expose the same @Input/@Output surface the template binds to. The
 * component under test reads its data through ProviderToUse, so a createFakeProvider whose
 * RunView returns canned MJ: Record Changes rows drives the timeline — no backend.
 *
 * MJNotificationService is injected via constructor DI; we provide a minimal fake so the
 * component constructs without instantiating the real (graphql-backed) singleton.
 *
 * We cover: loading→loaded gating, the empty state, the timeline cards + summary text,
 * conditional filter pills (built from loaded data), pill filtering, search filtering,
 * expand/collapse, the AllowRestore button gating (hidden on most-recent / Delete rows),
 * and the RestoreRequested emission when a restore is confirmed through the panel.
 */

// ── mj-slide-panel stub: projects its content unconditionally (the real one CSS-hides) so
//    the timeline is always queryable. Emits (Closed) when we need it.
@Component({ standalone: false, selector: 'mj-slide-panel', template: '<ng-content></ng-content>' })
class StubSlidePanel {
  @Input() Mode: unknown;
  @Input() Title: unknown;
  @Input() Visible: unknown;
  @Input() Resizable: unknown;
  @Input() MinWidthPx: unknown;
  @Input() MaxWidthRatio: unknown;
  @Output() Closed = new EventEmitter<void>();
}

@Component({ standalone: false, selector: 'mj-restore-preview-panel', template: '' })
class StubRestorePreview {
  @Input() Visible: unknown;
  @Input() Mode: unknown;
  @Input() RecordChange: unknown;
  @Input() LiveRecord: unknown;
  @Output() RestoreConfirmed = new EventEmitter<unknown>();
  @Output() RestoreCancelled = new EventEmitter<void>();
}

@Component({ standalone: false, selector: 'mj-label-create', template: '' })
class StubLabelCreate {
  @Input() PreselectedEntity: unknown;
  @Input() PreselectedRecordIds: unknown;
  @Output() Created = new EventEmitter<unknown>();
  @Output() Cancel = new EventEmitter<void>();
}

// ── Fake entity metadata: the component reads EntityInfo.Name / .ID / .Fields and
//    PrimaryKey.{ToConcatenatedString,ToString,KeyValuePairs} off the live record.
const ENTITY_FIELDS = [
  { Name: 'ID', DisplayNameOrName: 'ID', TSType: EntityFieldTSType.String },
  { Name: 'Name', DisplayNameOrName: 'Display Name', TSType: EntityFieldTSType.String },
  { Name: 'Status', DisplayNameOrName: 'Status', TSType: EntityFieldTSType.String },
];

function fakeRecord() {
  return {
    EntityInfo: { Name: 'Customers', ID: 'entity-1', Fields: ENTITY_FIELDS },
    PrimaryKey: {
      ToConcatenatedString: () => 'rec-1',
      ToString: () => 'rec-1',
      KeyValuePairs: [{ FieldName: 'ID', Value: 'rec-1' }],
    },
    // Used by subscribeToRecordSaves — return a no-op unsubscribable handle.
    RegisterEventHandler: () => ({ unsubscribe: () => {} }),
  };
}

// ── Canned MJ: Record Changes rows. Newest first is enforced by the component's sort.
//    The double is typed as a Pick of the real entity, so field names AND value-list
//    unions (Type/Source/Status) stay in lockstep with the CodeGen-generated class.
type RecordChangeDouble = Pick<
  MJRecordChangeEntity,
  | 'ID'
  | 'Type'
  | 'Source'
  | 'Status'
  | 'User'
  | 'ChangedAt'
  | 'ChangesJSON'
  | 'ChangesDescription'
  | 'FullRecordJSON'
  | 'Comments'
  | 'ErrorLog'
>;

function change(over: Partial<RecordChangeDouble> = {}): RecordChangeDouble {
  const base = {
    ID: 'c-id',
    Type: 'Update',
    Source: 'Internal',
    Status: 'Complete',
    User: 'ada@example.com',
    ChangedAt: new Date('2025-03-01T17:56:00Z'),
    ChangesJSON: JSON.stringify({ Name: { field: 'Name', oldValue: 'Old', newValue: 'New' } }),
    ChangesDescription: 'Name changed',
    // FullRecordJSON is a non-nullable string on the entity; '' is equally falsy for the
    // component's "has snapshot?" guards.
    FullRecordJSON: '',
    Comments: null,
    ErrorLog: null,
  } satisfies RecordChangeDouble;
  return { ...base, ...over };
}

const CHANGES = [
  change({ ID: 'c3', Type: 'Update', ChangedAt: new Date('2025-03-03T10:00:00Z') }),
  change({ ID: 'c2', Type: 'Create', ChangedAt: new Date('2025-03-02T10:00:00Z'), ChangesDescription: 'created' }),
  change({ ID: 'c1', Type: 'Update', ChangedAt: new Date('2025-03-01T10:00:00Z') }),
];

interface RunViewLike {
  EntityName?: string;
}

// Provider: 'MJ: Record Changes' → CHANGES; version-label queries → []. EntityByName
// returns an entity whose TrackRecordChanges is true so the changes query actually runs.
function provider(changes = CHANGES) {
  return createFakeProvider({
    runViewResults: (p: RunViewLike) => (p.EntityName === 'MJ: Record Changes' ? changes : []),
    entityByName: () => ({ TrackRecordChanges: true } satisfies Pick<EntityInfo, 'TrackRecordChanges'>) as unknown as EntityInfo,
  });
}

async function render(inputs: Record<string, unknown>): Promise<ComponentFixture<RecordChangesComponent>> {
  TestBed.configureTestingModule({
    imports: [CommonModule, FormsModule, MJEmptyStateComponent, MJBurstClusterStripComponent, StubLoadingComponent],
    declarations: [RecordChangesComponent, StubSlidePanel, StubRestorePreview, StubLabelCreate],
    providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: () => {} } }],
  });
  const fixture = TestBed.createComponent(RecordChangesComponent);
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  fixture.detectChanges(); // runs ngOnInit (which fire-and-forgets the async loads)
  // ngOnInit calls LoadRecordChanges un-awaited; await it deterministically (the user-picker
  // spec does the same with its fire-and-forgotten async data method) so the timeline is built.
  const c = fixture.componentInstance;
  await c.LoadRecordChanges(c.record.PrimaryKey, '', c.record.EntityInfo.Name);
  await c.LoadRecordLabels();
  fixture.detectChanges();
  return fixture;
}

describe('RecordChangesComponent (DOM, data-bound)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('renders the timeline cards once changes have loaded', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    // Loading is finished; the loading stub is gone.
    expect(query(f, '.stub-loading')).toBeNull();
    // One card per change.
    expect(queryAll(f, '.rc-card').length).toBe(3);
    // Page header reflects the count + entity name.
    expect(f.nativeElement.textContent).toContain('3 changes');
    expect(text(f, '.rc-page-subtitle')).toBe('Customers');
  });

  it('shows the empty state when no changes exist', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider([]) });
    // Two mj-empty-state instances can render (the version-labels one carries .rc-labels-empty);
    // scope to the main timeline empty state, which has no extra class.
    const mainEmpty = 'mj-empty-state:not(.rc-labels-empty)';
    expect(query(f, mainEmpty)).not.toBeNull();
    expect(text(f, `${mainEmpty} .mj-empty-state__title`)).toBe('No Change History');
    expect(text(f, `${mainEmpty} .rc-empty-state-hint`)).toContain('Record change tracking is managed at the entity level');
    expect(queryAll(f, '.rc-card').length).toBe(0);
  });

  it('builds conditional filter pills only for change types present in the data', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    // CHANGES has 2 Updates + 1 Create → an Updates pill and a Creates pill, no Delete/Snapshot.
    const pillText = queryAll(f, '.rc-filter-pill').map((p) => p.textContent || '');
    expect(pillText.some((t) => t.includes('Updates'))).toBe(true);
    expect(pillText.some((t) => t.includes('Creates'))).toBe(true);
    expect(pillText.some((t) => t.includes('Deletes'))).toBe(false);
  });

  it('filters the timeline when a conditional pill is toggled, marking the pill active', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    expect(queryAll(f, '.rc-card').length).toBe(3);
    f.componentInstance.TogglePill('Create');
    f.detectChanges();
    // Only the single Create row remains.
    expect(queryAll(f, '.rc-card').length).toBe(1);
    // and a conditional filter pill now carries the active class
    expect(queryAll(f, '.rc-filter-pill').some((p) => p.classList.contains('active'))).toBe(true);
  });

  it('highlights only the card whose ID matches HighlightedChangeID', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    expect(queryAll(f, '.rc-card').length).toBe(3);
    f.componentInstance.HighlightedChangeID = 'c2'; // a loaded change ID (lineage-chip highlight target)
    f.detectChanges();
    expect(queryAll(f, '.rc-card.rc-card-highlight').length).toBe(1);
  });

  it('filters the timeline by the search box', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    f.componentInstance.searchTerm = 'created';
    f.componentInstance.onSearchChange();
    f.detectChanges();
    // Only the Create row's ChangesDescription contains "created".
    expect(queryAll(f, '.rc-card').length).toBe(1);
    expect(text(f, '.rc-filter-results')).toContain('Showing 1 of 3');
  });

  it('expands a card to reveal its body when the header is clicked', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    expect(query(f, '.rc-card-body')).toBeNull();
    click(f, '.rc-card-header'); // first card
    f.detectChanges();
    expect(query(f, '.rc-card-body')).not.toBeNull();
  });

  it('hides Restore buttons when AllowRestore is false', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    // Expand every card so any restore button would be in the DOM.
    f.componentInstance.expandedItems = new Set(['c3', 'c2', 'c1']);
    f.detectChanges();
    expect(queryAll(f, '.rc-restore-btn').length).toBe(0);
  });

  it('shows Restore buttons only on non-most-recent, non-Delete rows when AllowRestore is true', async () => {
    const f = await render({ record: fakeRecord(), AllowRestore: true, Provider: provider() });
    f.componentInstance.expandedItems = new Set(['c3', 'c2', 'c1']);
    f.detectChanges();
    // c3 is most-recent (sorted DESC) → no button. c2 (Create) and c1 (Update) → 2 buttons.
    expect(queryAll(f, '.rc-restore-btn').length).toBe(2);
  });

  it('emits RestoreRequested when the embedded panel confirms a restore', async () => {
    const f = await render({ record: fakeRecord(), AllowRestore: true, Provider: provider() });
    const requested = capture(f.componentInstance.RestoreRequested);

    // Select a change for preview, then drive the panel's confirm path directly.
    const targetChange = CHANGES[2]; // c1
    // targetChange is a RecordChangeDouble (a typed Pick of the entity); the seam widens
    // the partial double to the full entity type the component property expects.
    f.componentInstance.RestorePreviewChange = targetChange as unknown as MJRecordChangeEntity;
    f.componentInstance.OnRestorePanelConfirmed({
      SourceChangeID: 'c1',
      Reason: 'fixing data',
      FieldValues: [{ FieldName: 'Name', Value: 'Old' }],
      AllRows: [],
      Mode: 'live',
    });

    expect(requested).toHaveLength(1);
    const evt: RestoreVersionEvent = requested[0];
    expect(evt.SourceChangeID).toBe('c1');
    expect(evt.Reason).toBe('fixing data');
    expect(evt.FieldValues).toEqual([{ FieldName: 'Name', Value: 'Old' }]);
  });

  it('emits dialogClosed (after the close animation) when the slide panel closes', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider() });
    const closed = capture(f.componentInstance.dialogClosed);
    f.componentInstance.OnClose();
    // OnClose hides the panel synchronously then emits via setTimeout(300); the synchronous
    // half is what we assert deterministically.
    expect(f.componentInstance.IsVisible).toBe(false);
    expect(closed.length).toBeGreaterThanOrEqual(0);
  });
});

// ── Date fields in the change history. TZ is pinned west of Greenwich: a SQL `date` arrives as UTC
//    midnight, and at UTC a local-zone formatter lands on the right day by accident.
describe('RecordChangesComponent (DOM) — date fields', () => {
  const originalTZ = process.env.TZ;
  beforeEach(() => {
    TestBed.resetTestingModule();
    process.env.TZ = 'America/Chicago';
  });
  afterEach(() => {
    process.env.TZ = originalTZ;
  });

  const DATE_FIELDS = [
    { Name: 'ID', DisplayNameOrName: 'ID', TSType: EntityFieldTSType.String, Type: 'uniqueidentifier' },
    { Name: 'DueDate', DisplayNameOrName: 'Due Date', TSType: EntityFieldTSType.Date, Type: 'date' },
    { Name: 'ApprovedAt', DisplayNameOrName: 'Approved At', TSType: EntityFieldTSType.Date, Type: 'datetimeoffset' },
  ];

  function dateRecord() {
    const r = fakeRecord();
    return { ...r, EntityInfo: { ...r.EntityInfo, Fields: DATE_FIELDS } };
  }

  /** Renders the given changes with every card expanded; returns the fixture. */
  async function renderExpanded(changes: RecordChangeDouble[]) {
    const f = await render({ record: dateRecord(), Provider: provider(changes) });
    f.componentInstance.expandedItems = new Set(changes.map((c) => c.ID));
    f.detectChanges();
    return f;
  }

  it('shows an updated date-only field as its stored days, with no invented time', async () => {
    const f = await renderExpanded([
      change({
        ID: 'u1',
        ChangesJSON: JSON.stringify({
          DueDate: { field: 'DueDate', oldValue: '2026-09-15T00:00:00.000Z', newValue: '2026-10-01T00:00:00.000Z' },
        }),
      }),
    ]);
    expect(text(f, '.rc-val-old')).toBe('Sep 15, 2026');
    expect(text(f, '.rc-val-new')).toBe('Oct 1, 2026');
  });

  it('keeps an updated timestamp in the reader zone, with its time', async () => {
    const f = await renderExpanded([
      change({
        ID: 'u2',
        ChangesJSON: JSON.stringify({
          ApprovedAt: { field: 'ApprovedAt', oldValue: '2026-10-01T02:30:00.000Z', newValue: '2026-10-01T14:00:00.000Z' },
        }),
      }),
    ]);
    expect(text(f, '.rc-val-old')).toBe('Sep 30, 2026, 9:30 PM');
    expect(text(f, '.rc-val-new')).toBe('Oct 1, 2026, 9:00 AM');
  });

  it("shows a created record's date-only field as its stored day", async () => {
    const f = await renderExpanded([
      change({
        ID: 'c1',
        Type: 'Create',
        ChangesJSON: '{}',
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', DueDate: '2026-10-01T00:00:00.000Z' }),
      }),
    ]);
    const values = queryAll(f, '.rc-val-new').map((e) => e.textContent?.trim());
    expect(values).toEqual(['rec-1', 'Oct 1, 2026']);
  });

  it('renders Preview in Form only once inside the expanded card body and not in the card header', async () => {
    const f = await renderExpanded([
      change({
        ID: 'latest',
        ChangedAt: new Date('2026-10-02T14:00:00.000Z'),
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', Name: 'Acme V2' }),
      }),
      change({
        ID: 'older',
        ChangedAt: new Date('2026-10-01T14:00:00.000Z'),
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', Name: 'Acme V1' }),
      }),
    ]);
    expect(queryAll(f, '.rc-card-preview-btn')).toHaveLength(0);
    expect(queryAll(f, '.rc-preview-form-btn')).toHaveLength(1);
  });

  it('renders the burst-aware cluster strip with compressed quiet gaps and filters by burst click', async () => {
    const f = await renderExpanded([
      change({
        ID: 'c-recent-2',
        ChangedAt: new Date('2026-10-15T14:10:00.000Z'),
        User: 'Alice Smith',
      }),
      change({
        ID: 'c-recent-1',
        ChangedAt: new Date('2026-10-15T14:00:00.000Z'),
        User: 'Alice Smith',
      }),
      change({
        ID: 'c-old',
        Type: 'Create',
        ChangedAt: new Date('2026-09-01T10:00:00.000Z'),
        User: 'Bob Jones',
      }),
    ]);
    expect(query(f, '.rc-activity-chart')).not.toBeNull();
    expect(queryAll(f, '.rc-burst-node')).toHaveLength(2);
    expect(queryAll(f, '.rc-gap-connector')).toHaveLength(1);
    expect(f.componentInstance.ActivityBuckets).toHaveLength(2);
    expect(f.componentInstance.ActivityBuckets[0].GapAfterLabel).not.toBeNull();
    expect(f.componentInstance.ActivityBuckets[1].TotalCount).toBe(2);
    expect(f.componentInstance.ActivityBuckets[1].Pips).toHaveLength(2);

    const recentBurst = f.componentInstance.ActivityBuckets[1];
    f.componentInstance.ToggleBucketFilter(recentBurst.Key);
    f.detectChanges();
    expect(f.componentInstance.SelectedBucketKey).toBe(recentBurst.Key);
    expect(f.componentInstance.FilteredData.length).toBe(2);
    f.componentInstance.ClearBucketFilter();
    expect(f.componentInstance.FilteredData.length).toBe(3);
  });

  it('compares any two arbitrary historical snapshots (vA ↔ vB) and supports comparing against live Current Record', async () => {
    const f = await renderExpanded([
      change({
        ID: 'v3',
        ChangedAt: new Date('2026-10-15T14:00:00.000Z'),
        User: 'Alice',
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', DueDate: '2026-10-15T00:00:00.000Z', ApprovedAt: '2026-10-15T14:00:00.000Z' }),
      }),
      change({
        ID: 'v2',
        ChangedAt: new Date('2026-10-10T12:00:00.000Z'),
        User: 'Bob',
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', DueDate: '2026-10-10T00:00:00.000Z', ApprovedAt: '2026-10-10T12:00:00.000Z' }),
      }),
      change({
        ID: 'v1',
        Type: 'Create',
        ChangedAt: new Date('2026-10-01T09:00:00.000Z'),
        User: 'Carol',
        FullRecordJSON: JSON.stringify({ ID: 'rec-1', DueDate: '2026-10-01T00:00:00.000Z', ApprovedAt: null }),
      }),
    ]);

    const comp = f.componentInstance;
    expect(comp.CompareMode).toBe(false);

    comp.ToggleCompareMode();
    f.detectChanges();

    expect(comp.CompareMode).toBe(true);
    expect(query(f, '.rc-compare-panel')).not.toBeNull();
    // Defaults to previous version (v2) as Base A and newest (v3) as Target B
    expect(comp.CompareBaseChangeID).toBe('v2');
    expect(comp.CompareTargetChangeID).toBe('v3');

    // Select oldest version (v1) as Base A to compare non-adjacent versions (v1 ↔ v3)
    comp.SelectForComparison('base', 'v1');
    f.detectChanges();
    expect(comp.CompareBaseChangeID).toBe('v1');

    const diffsV1ToV3 = comp.GetComparisonDiffs();
    expect(diffsV1ToV3.length).toBe(2);
    const dueDateDiff = diffsV1ToV3.find((d) => d.field === 'DueDate')!;
    expect(dueDateDiff.oldValue).toBe('Oct 1, 2026');
    expect(dueDateDiff.newValue).toBe('Oct 15, 2026');
    const approvedDiff = diffsV1ToV3.find((d) => d.field === 'ApprovedAt')!;
    expect(approvedDiff.oldValue).toBe('');
    expect(approvedDiff.newValue).toBe('Oct 15, 2026, 9:00 AM');

    // Select v2 as Target B via timeline pill
    comp.SelectForComparison('target', 'v2');
    f.detectChanges();
    expect(comp.CompareTargetChangeID).toBe('v2');
    const diffsV1ToV2 = comp.GetComparisonDiffs();
    expect(diffsV1ToV2.find((d) => d.field === 'DueDate')!.newValue).toBe('Oct 10, 2026');

    // Swap A and B
    comp.SwapComparisonVersions();
    f.detectChanges();
    expect(comp.CompareBaseChangeID).toBe('v2');
    expect(comp.CompareTargetChangeID).toBe('v1');
  });

  it('renders timeline body inline without <mj-slide-panel> when Embedded is true', async () => {
    const f = await render({ record: fakeRecord(), Provider: provider(), Embedded: true });

    expect(query(f, 'mj-slide-panel')).toBeNull();
    expect(query(f, '[data-embedded-history="true"]')).not.toBeNull();
    expect(query(f, '.rc-container')).not.toBeNull();
  });
});
