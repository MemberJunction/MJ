import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ComponentFixture } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EntityFieldTSType } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import { MjSlidePanelComponent, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll, text, click, capture } from '@memberjunction/ng-test-utils';
import { RestorePreviewPanelComponent, RestoreCommitEvent, BeforeRestoreCommitEvent } from './restore-preview-panel.component';

/**
 * DOM-level spec for <mj-restore-preview-panel>.
 *
 * This is a module-declared (standalone:false), purely presentational component:
 * it takes a historical RecordChange (+ a live record in 'live' mode), builds a
 * field-level diff table, and emits RestoreConfirmed / RestoreCancelled — it never
 * touches a backend. So the inputs are plain typed fakes; no provider needed. It
 * renders inside <mj-slide-panel>, whose content is always projected into the DOM
 * (CSS-hidden, not @if-gated), so the table is queryable.
 *
 * We cover: header rendering, the parsed diff table (changed rows, [class.x] flags),
 * drift/empty banners, the reason gate (RequireReason → button disabled), the
 * select/deselect actions driving the button label + SelectedCount, the
 * BeforeRestoreCommit cancel seam, and the RestoreConfirmed / RestoreCancelled
 * emissions with their payload shapes.
 */

// ── Minimal field-metadata fakes (the component reads Name / DisplayNameOrName /
//    TSType / ReadOnly / IsPrimaryKey from EntityInfo.Fields, and Name / Value from
//    LiveRecord.Fields). EntityFieldTSType is a real const object, so we use real values.
interface FakeField {
  Name: string;
  DisplayNameOrName: string;
  TSType: string;
  ReadOnly: boolean;
  IsPrimaryKey: boolean;
  Encrypt?: boolean;
}
interface FakeLiveField {
  Name: string;
  Value: unknown;
}

function field(name: string, opts: Partial<FakeField> = {}): FakeField {
  return {
    Name: name,
    DisplayNameOrName: opts.DisplayNameOrName ?? name,
    TSType: opts.TSType ?? EntityFieldTSType.String,
    ReadOnly: opts.ReadOnly ?? false,
    IsPrimaryKey: opts.IsPrimaryKey ?? false,
    Encrypt: opts.Encrypt ?? false,
  };
}

const ENTITY_FIELDS: FakeField[] = [
  field('ID', { IsPrimaryKey: true }),
  field('Name', { DisplayNameOrName: 'Display Name' }),
  field('Description'),
  field('Status'),
];

// Live record currently shows Name='New Name', Description unchanged, Status changed.
function liveRecord(values: Record<string, unknown>) {
  const fields: FakeLiveField[] = ENTITY_FIELDS.map((f) => ({ Name: f.Name, Value: values[f.Name] }));
  return {
    EntityInfo: { Fields: ENTITY_FIELDS },
    Fields: fields,
  };
}

// A historical change whose snapshot (FullRecordJSON) is the state we'd restore to.
function recordChange(snapshot: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    ID: 'change-1',
    ChangedAt: new Date('2025-03-01T17:56:00Z'),
    User: 'ada@example.com',
    FullRecordJSON: JSON.stringify(snapshot),
    ...overrides,
  };
}

function render(inputs: Record<string, unknown>): ComponentFixture<RestorePreviewPanelComponent> {
  return renderComponentFixture(RestorePreviewPanelComponent, {
    declarations: [RestorePreviewPanelComponent],
    imports: [CommonModule, FormsModule, MjSlidePanelComponent, MJEmptyStateComponent],
    inputs,
  });
}

// Standard live-mode scenario: snapshot differs from live in Name + Status, same Description.
const SNAPSHOT = { ID: 'rec-1', Name: 'Old Name', Description: 'same', Status: 'Old' };
const LIVE = { ID: 'rec-1', Name: 'New Name', Description: 'same', Status: 'New' };

describe('RestorePreviewPanelComponent (DOM)', () => {
  it('renders the header title and version metadata from the RecordChange', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    expect(text(f, '.rpp-header-title')).toBe('Restore record to this version');
    // The "By:" user line renders the change's User.
    expect(f.nativeElement.textContent).toContain('ada@example.com');
  });

  it('builds one diff row per non-system snapshot field and pre-checks the changed ones', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    // Two fields differ (Name, Status); Description matches and is unchanged. By default
    // only changed rows show (ShowUnchanged=false), so 2 rows render.
    const rows = queryAll(f, 'tbody tr');
    expect(rows.length).toBe(2);
    // Both changed rows carry the changed class and are pre-selected (checkbox checked).
    expect(queryAll(f, 'tr.rpp-row-changed').length).toBe(2);
    expect(queryAll(f, '.rpp-checkbox.checked').length).toBe(2);
  });

  it('shows current vs restore values in live mode', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    const cells = queryAll(f, '.rpp-col-current').map((c) => c.textContent?.trim());
    // The Name row's current value is the live value.
    expect(cells).toContain('New Name');
    const restoreCells = queryAll(f, '.rpp-col-restore').map((c) => c.textContent?.trim());
    expect(restoreCells).toContain('Old Name');
  });

  it('reveals unchanged rows when the disclosure is toggled', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    expect(queryAll(f, 'tbody tr').length).toBe(2);
    click(f, '.rpp-disclosure'); // Show unchanged
    f.detectChanges();
    // Now the unchanged Description row also renders (3 total: ID is PK/immutable but
    // still a snapshot field → also a row). Recompute: snapshot has ID, Name, Description,
    // Status = 4 fields, none are __mj_, so 4 rows once unchanged are shown.
    expect(queryAll(f, 'tbody tr').length).toBe(4);
    // the revealed set carries the per-row state classes: unchanged rows + the immutable PK row
    expect(queryAll(f, 'tr.rpp-row-unchanged').length).toBeGreaterThan(0);
    expect(queryAll(f, 'tr.rpp-row-immutable').length).toBeGreaterThan(0);
  });

  it('disables the Restore button until a reason is entered when RequireReason is set', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RequireReason: true,
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    const btn = query(f, '.rpp-btn-primary') as HTMLButtonElement;
    expect(btn.disabled).toBe(true); // changed rows selected, but no reason yet
  });

  it('Deselect all disables the Restore button and resets the label', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    let btn = query(f, '.rpp-btn-primary') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain('Restore (2 fields)');

    click(f, '.rpp-action-bar-buttons button:last-child'); // Deselect all
    f.detectChanges();
    btn = query(f, '.rpp-btn-primary') as HTMLButtonElement;
    expect(btn.disabled).toBe(true); // SelectedCount === 0
    expect(btn.textContent).toContain('Restore');
    expect(btn.textContent).not.toContain('(');
  });

  it('emits RestoreConfirmed with the selected field values when Restore is clicked', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    const confirmed = capture(f.componentInstance.RestoreConfirmed);
    click(f, '.rpp-btn-primary');
    f.detectChanges();

    expect(confirmed).toHaveLength(1);
    const evt: RestoreCommitEvent = confirmed[0];
    expect(evt.SourceChangeID).toBe('change-1');
    expect(evt.Mode).toBe('live');
    // Both changed fields (Name, Status) are selected; their RawRestoreValue is the snapshot value.
    const byField = new Map(evt.FieldValues.map((fv) => [fv.FieldName, fv.Value]));
    expect(byField.get('Name')).toBe('Old Name');
    expect(byField.get('Status')).toBe('Old');
    expect(byField.has('Description')).toBe(false); // unchanged → not selected
  });

  it('fires BeforeRestoreCommit and aborts RestoreConfirmed when a consumer cancels', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    // Wire the cancelable Before event to set cancel=true.
    f.componentInstance.BeforeRestoreCommit.subscribe((e: BeforeRestoreCommitEvent) => {
      e.cancel = true;
    });
    const confirmed = capture(f.componentInstance.RestoreConfirmed);
    click(f, '.rpp-btn-primary');
    f.detectChanges();

    expect(confirmed).toHaveLength(0); // aborted
  });

  it('emits RestoreCancelled when Cancel is clicked', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    const cancelled = capture(f.componentInstance.RestoreCancelled);
    click(f, '.rpp-btn-secondary');
    expect(cancelled).toHaveLength(1);
  });

  it('shows the drift banner for snapshot fields that no longer exist on the entity', () => {
    // snapshot has a "Legacy" field not present in ENTITY_FIELDS → drift.
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange({ ...SNAPSHOT, Legacy: 'gone' }),
      LiveRecord: liveRecord(LIVE),
    });
    expect(query(f, '.rpp-banner-warning')).not.toBeNull();
    expect(text(f, '.rpp-banner-warning')).toContain('no longer exist');
  });

  it('shows the empty state when the snapshot has no parseable fields', () => {
    const f = render({
      Visible: true,
      Mode: 'live',
      RecordChange: recordChange({}),
      LiveRecord: liveRecord(LIVE),
    });
    expect(query(f, '.rpp-empty')).not.toBeNull();
    expect(text(f, '.rpp-empty')).toContain('No fields');
  });

  it('uses undelete-mode labels and a single value column', () => {
    // undelete mode ignores LiveRecord's current values, but resolveEntityInfo still
    // prefers LiveRecord.EntityInfo over a provider lookup — so pass a LiveRecord purely
    // to supply field metadata (avoids needing a fake provider's Entities list).
    const f = render({
      Visible: true,
      Mode: 'undelete',
      EntityName: 'Customers',
      RecordChange: recordChange(SNAPSHOT),
      LiveRecord: liveRecord(LIVE),
    });
    expect(text(f, '.rpp-header-title')).toBe('Re-create from snapshot');
    // The header row uses the combined "Will be created with" column (no Current Value column).
    expect(f.nativeElement.textContent).toContain('Will be created with');
    expect(query(f, '.rpp-col-current')).toBeNull();
    const btn = query(f, '.rpp-btn-primary') as HTMLButtonElement;
    expect(btn.textContent).toContain('Re-create');
  });
});

// ── Date fields. TZ is pinned west of Greenwich: a SQL `date` arrives as UTC midnight, and at UTC a
//    local-zone formatter lands on the right day by accident, so none of these could fail there.
describe('RestorePreviewPanelComponent (DOM) — date fields', () => {
  const originalTZ = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'America/Chicago';
  });
  afterEach(() => {
    process.env.TZ = originalTZ;
  });

  const DATE_FIELDS = [
    { ...field('ID', { IsPrimaryKey: true }), Type: 'uniqueidentifier' },
    { ...field('DueDate', { TSType: EntityFieldTSType.Date }), Type: 'date' },
    { ...field('ApprovedAt', { TSType: EntityFieldTSType.Date }), Type: 'datetimeoffset' },
  ];

  function dateLive(values: Record<string, unknown>) {
    return {
      EntityInfo: { Fields: DATE_FIELDS },
      Fields: DATE_FIELDS.map((f) => ({ Name: f.Name, Value: values[f.Name] })),
    };
  }

  /** Renders, reveals unchanged rows too, and returns each row's cells keyed by field name. */
  function rowsByField(snapshot: Record<string, unknown>, live: Record<string, unknown>) {
    const f = render({ Visible: true, Mode: 'live', RecordChange: recordChange(snapshot), LiveRecord: dateLive(live) });
    click(f, '.rpp-disclosure');
    f.detectChanges();
    const byField = new Map<string, { changed: boolean; current: string; restore: string }>();
    for (const tr of queryAll(f, 'tbody tr')) {
      byField.set(tr.querySelector('.rpp-field-name')?.textContent?.trim() ?? '', {
        changed: tr.classList.contains('rpp-row-changed'),
        current: tr.querySelector('.rpp-col-current')?.textContent?.trim() ?? '',
        restore: tr.querySelector('.rpp-col-restore')?.textContent?.trim() ?? '',
      });
    }
    return byField;
  }

  it('shows a date-only field as its stored day on both sides, with no time', () => {
    const rows = rowsByField(
      { ID: 'rec-1', DueDate: '2026-09-15T00:00:00.000Z' },
      { ID: 'rec-1', DueDate: new Date('2026-10-01T00:00:00.000Z') },
    );
    expect(rows.get('DueDate')).toEqual({ changed: true, current: 'Oct 1, 2026', restore: 'Sep 15, 2026' });
  });

  it('treats a snapshot day and the same live day (a Date at UTC midnight) as unchanged', () => {
    const rows = rowsByField(
      { ID: 'rec-1', DueDate: '2026-10-01' },
      { ID: 'rec-1', DueDate: new Date('2026-10-01T00:00:00.000Z') },
    );
    expect(rows.get('DueDate')?.changed).toBe(false);
  });

  it('flags a timestamp that moved by under a minute as changed', () => {
    // Both sides display "Oct 1, 2026, 9:00 AM"; only the seconds differ.
    const rows = rowsByField(
      { ID: 'rec-1', ApprovedAt: '2026-10-01T14:00:00.000Z' },
      { ID: 'rec-1', ApprovedAt: new Date('2026-10-01T14:00:30.000Z') },
    );
    expect(rows.get('ApprovedAt')).toEqual({ changed: true, current: 'Oct 1, 2026, 9:00 AM', restore: 'Oct 1, 2026, 9:00 AM' });
  });

  it('treats the same instant in a snapshot string and a live Date as unchanged', () => {
    const rows = rowsByField(
      { ID: 'rec-1', ApprovedAt: '2026-10-01T14:00:30.000Z' },
      { ID: 'rec-1', ApprovedAt: new Date('2026-10-01T14:00:30.000Z') },
    );
    expect(rows.get('ApprovedAt')?.changed).toBe(false);
  });
});

describe('RestorePreviewPanelComponent — masked encrypted fields', () => {
  const ENCRYPTED_FIELDS: FakeField[] = [
    field('ID', { IsPrimaryKey: true }),
    field('Name'),
    field('AccessToken', { DisplayNameOrName: 'Access Token', Encrypt: true }),
    field('RestorableCipher', { DisplayNameOrName: 'Restorable Cipher', Encrypt: true }),
  ];

  function renderEncrypted(mode: 'live' | 'undelete', snapshot: Record<string, unknown>, live?: Record<string, unknown>) {
    const liveObj = {
      EntityInfo: { Fields: ENCRYPTED_FIELDS },
      Fields: ENCRYPTED_FIELDS.map((f) => ({ Name: f.Name, Value: live ? live[f.Name] : undefined })),
    };
    return render({
      Visible: true,
      Mode: mode,
      RecordChange: recordChange(snapshot),
      LiveRecord: liveObj,
    });
  }

  it('marks sentinel-masked encrypted fields as non-restorable, shows a warning banner, and omits them from RestoreConfirmed', () => {
    const ciphertext = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$ct$tag`;
    const fixture = renderEncrypted('undelete', {
      ID: 'rec-1',
      Name: 'Integration A',
      AccessToken: ENCRYPTED_SENTINEL,
      RestorableCipher: ciphertext,
    });
    const comp = fixture.componentInstance;

    expect(comp.EncryptedMaskedCount).toBe(1);
    const tokenRow = comp.Rows.find((r) => r.FieldName === 'AccessToken');
    const cipherRow = comp.Rows.find((r) => r.FieldName === 'RestorableCipher');
    expect(tokenRow?.IsEncryptedMasked).toBe(true);
    expect(tokenRow?.Selected).toBe(false);
    expect(cipherRow?.IsEncryptedMasked).toBe(false);
    expect(cipherRow?.Selected).toBe(true);

    // Clicking ToggleRow or SelectAll must never select the masked encrypted field
    comp.ToggleRow(tokenRow!);
    comp.SelectAll();
    expect(tokenRow?.Selected).toBe(false);

    // Warning banner tells the user encrypted fields cannot be restored from this snapshot
    const banners = queryAll(fixture, '.rpp-banner-warning').map((el) => el.textContent?.trim() ?? '');
    expect(banners.some((b) => b.includes('1 encrypted field') && b.includes('cannot be restored'))).toBe(true);

    const emitted = capture<RestoreCommitEvent>(comp.RestoreConfirmed);
    comp.ConfirmRestore();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].FieldValues.map((fv) => fv.FieldName)).toEqual(['Name', 'RestorableCipher']);
    expect(emitted[0].FieldValues.find((fv) => fv.FieldName === 'RestorableCipher')?.Value).toBe(ciphertext);
    fixture.destroy();
  });

  it('treats the placeholder as non-restorable even when the field is no longer marked Encrypt', () => {
    // Name is not marked Encrypt (encryption may have been turned off since the snapshot was taken).
    const plainPlaceholder = renderEncrypted('undelete', { ID: 'rec-2', Name: ENCRYPTED_SENTINEL });
    const plainComp = plainPlaceholder.componentInstance;
    const nameRow = plainComp.Rows.find((r) => r.FieldName === 'Name');
    expect(nameRow?.IsEncryptedMasked).toBe(true);
    expect(nameRow?.Selected).toBe(false);

    const emitted = capture<RestoreCommitEvent>(plainComp.RestoreConfirmed);
    plainComp.ConfirmRestore();
    expect(emitted.flatMap((e) => e.FieldValues.map((fv) => fv.FieldName))).not.toContain('Name');
    plainPlaceholder.destroy();
  });
});
