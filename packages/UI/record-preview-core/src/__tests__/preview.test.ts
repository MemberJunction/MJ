import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BalancePreviewFieldGrid, BuildInitialEditDrafts, BuildRecordPreviewData,
    ExtractPreviewRowIconClass,
    ExtractPreviewRowImageUrl,
    IsSafePreviewImageUrl, CoercePreviewDraftValue,
    ComputePopoverPosition, ComputeQuickEditDiff, FormatCompactRecordID, FormatPreviewFieldValue,
    FormatPreviewTitle, IsPreviewFieldQuickEditable, IsPreviewFieldWide, IsUuidString,
    RecordPreviewHoverIntentMachine, ResolvePreviewFieldInputType, SelectPreviewCandidateFields
} from '../index.js';

describe('viewport geometry', () => {
    const anchor = { top: 100, bottom: 120, left: 800, right: 900, width: 100, height: 20 };
    it('prefers below and clamps both horizontal edges', () => {
        expect(ComputePopoverPosition(anchor, 900, 600).Style).toMatchObject({ top: '128px', left: '560px', 'z-index': '10050' });
        expect(ComputePopoverPosition({ ...anchor, left: -20 }, 900, 600).Style.left).toBe('12px');
    });

    it('flips after measuring a tall card', () => {
        const rect = { ...anchor, top: 350, bottom: 370 };
        expect(ComputePopoverPosition(rect, 900, 600).OpenAbove).toBe(false);
        expect(ComputePopoverPosition(rect, 900, 600, 300).Style).toMatchObject({ bottom: '258px', top: 'auto' });
    });

    it.each([[-100, -80], [20, 50], [0, 250], [400, 420]])('contains a card at %i..%i on small screens', (top, bottom) => {
        const { Style, OpenAbove } = ComputePopoverPosition({ ...anchor, top, bottom }, 200, 180);
        expect(parseFloat(Style.left!) + parseFloat(Style.width!)).toBeLessThanOrEqual(200);
        expect(parseFloat(Style[OpenAbove ? 'bottom' : 'top']!) + parseFloat(Style['max-height']!)).toBeLessThanOrEqual(180);
    });
});

describe('hover intent', () => {
    afterEach(() => { vi.useRealTimers(); });
    function setup() {
        vi.useFakeTimers();
        const options = { OnOpen: vi.fn(), OnClose: vi.fn(), IsLocked: vi.fn(() => false) };
        return { machine: new RecordPreviewHoverIntentMachine(options), ...options };
    }

    it('waits for sustained hover and lets the pointer cross into the card', () => {
        const { machine, OnOpen, OnClose } = setup();
        machine.RequestOpen({ SourceID: 'A' });
        expect(machine.ActiveSourceID).toBe('A');
        vi.advanceTimersByTime(259);
        expect(OnOpen).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(OnOpen).toHaveBeenCalledOnce();
        machine.RequestClose('A');
        vi.advanceTimersByTime(179);
        machine.CancelClose();
        vi.runAllTimers();
        expect(OnClose).not.toHaveBeenCalled();
        machine.RequestClose();
        vi.advanceTimersByTime(180);
        expect(OnClose).toHaveBeenCalledOnce();
        expect(machine.ActiveSourceID).toBeNull();
    });

    it('ignores stale leaves and cancels pending opens on departure or destruction', () => {
        const { machine, OnOpen, OnClose } = setup();
        machine.RequestOpen({ SourceID: 'A' });
        machine.RequestClose('A');
        vi.runAllTimers();
        expect(OnOpen).not.toHaveBeenCalled();
        machine.RequestOpen({ SourceID: 'B', HoverDelayMs: 0 });
        machine.RequestClose('A', 0);
        expect(OnClose).not.toHaveBeenCalled();
        machine.RequestOpen({ SourceID: 'C' });
        machine.Destroy();
        machine.RequestOpen({ SourceID: 'D' });
        expect(vi.getTimerCount()).toBe(0);
        expect(OnOpen).toHaveBeenCalledOnce();
    });

    it('rechecks the edit lock when timers fire but permits an explicit dismissal', () => {
        const { machine, OnOpen, OnClose, IsLocked } = setup();
        machine.RequestOpen({ SourceID: 'A', HoverDelayMs: 0 });
        machine.RequestClose();
        IsLocked.mockReturnValue(true);
        vi.runAllTimers();
        machine.RequestOpen({ SourceID: 'B', HoverDelayMs: 0 });
        expect(OnOpen).toHaveBeenCalledOnce();
        expect(OnClose).not.toHaveBeenCalled();
        machine.CloseImmediately();
        expect(OnClose).toHaveBeenCalledOnce();
    });
});

const name = { Name: 'Name', TSType: 'string' };
const fields = [
    name, { Name: 'Qty', TSType: 'number' }, { Name: 'Paid', TSType: 'boolean' },
    { Name: 'Owner', TSType: 'string', RelatedEntity: 'People', RelatedEntityNameFieldMap: 'Person' },
    { Name: 'Email', TSType: 'string' }, { Name: 'Stage', TSType: 'string' }
];
const entity = { Name: 'Order', Fields: fields, NameField: name };
const row = { Name: '  Coffee ', Qty: 4, Paid: 1, Owner: 'key', Person: 'Sam', Email: 'sam@example.com', Stage: 'Sent' };

describe('summary and editing', () => {
    it('excludes hidden, long, key and name columns and prefers a usable default view', () => {
        const defaults = [{ Name: 'A', DefaultInView: true }, { Name: 'B', DefaultInView: true }];
        const hidden = [name, { Name: 'ID', IsPrimaryKey: true }, { Name: '__mj_x' }, { Name: 'Old', Status: 'Disabled' },
            { Name: 'Blob', MaxLength: -1 }, { Name: 'Text', MaxLength: 501 }];
        expect(SelectPreviewCandidateFields({ ...entity, Fields: hidden })).toEqual([]);
        expect(SelectPreviewCandidateFields({ ...entity, Fields: [...fields, ...defaults] })).toEqual(defaults);
    });

    it('balances short runs, recognizes wide values and finds status beyond the four visible slots', () => {
        const data = BuildRecordPreviewData(entity, '1', row);
        expect(data.Title).toBe('Coffee');
        expect(data.StatusValue).toBe('Sent');
        expect(data.Fields.map(f => f.IsWide)).toEqual([false, false, true, true]);
        expect(data.Fields[2]).toMatchObject({ Value: 'Sam', RawValue: 'key', IsEditable: false });
        expect(BalancePreviewFieldGrid(data.Fields.slice(0, 1))[0]?.IsWide).toBe(true);
        expect(IsPreviewFieldWide(name, 'https://example.org')).toBe(true);
    });

    it('abbreviates UUID titles without exposing the generated title for editing', () => {
        const id = 'bb22ff21-bef3-47ad-9069-ec8704d931f3';
        expect(IsUuidString(id)).toBe(true);
        expect(FormatCompactRecordID(' 19 ')).toBe('19');
        expect(FormatPreviewTitle(id, id, 'Order')).toBe('Order · bb22ff…31f3');
        expect(BuildRecordPreviewData(entity, id, { Name: id }).NameFieldEditable).toBe(false);
        expect(BuildRecordPreviewData(entity, id, null).CanEditRecord).toBe(false);
    });

    it('respects entity and field permissions and resolves choice controls', () => {
        expect(BuildRecordPreviewData({ ...entity, UserPermissions: { CanUpdate: false } }, '1', row).CanEditRecord).toBe(false);
        for (const restriction of [{ IsVirtual: true }, { EntityIDFieldName: 'Type' }, { ReadOnly: true }, { AllowUpdateAPI: false }]) {
            expect(IsPreviewFieldQuickEditable({ ...name, ...restriction }, true)).toBe(false);
        }
        expect(ResolvePreviewFieldInputType({ ...name, EntityFieldValues: [{ Value: 'A' }] })).toEqual({ InputType: 'select', PossibleValues: ['A'] });
    });

    it('formats dates and empty values without exposing invalid dates', () => {
        expect(FormatPreviewFieldValue(null, name)).toBe('');
        expect(FormatPreviewFieldValue(new Date(NaN), name)).toBe('');
        const date = '2026-12-01';
        expect(FormatPreviewFieldValue(date, { ...name, TSType: 'Date' })).toBe(new Date(date).toLocaleDateString());
        expect(FormatPreviewFieldValue('a'.repeat(81), name)).toBe('a'.repeat(77) + '…');
    });

    it('includes drafts added outside the summary unless they match the freshly loaded record', () => {
        const summary = BuildRecordPreviewData(entity, '1', row);
        const drafts = BuildInitialEditDrafts(summary);
        drafts['Phone'] = '555-0199';
        drafts['Notes'] = undefined;
        const current = vi.fn().mockReturnValue('555-0100');
        expect(ComputeQuickEditDiff(summary, drafts, current)).toEqual({ Phone: '555-0199' });
        expect(current).toHaveBeenCalledExactlyOnceWith('Phone');
        expect(ComputeQuickEditDiff(summary, drafts, () => '555-0199')).toEqual({});
        expect(ComputeQuickEditDiff(summary, drafts)).toEqual({ Phone: '555-0199' });
    });

    it('skips untouched drafts and compares coerced numbers to provider values', () => {
        const summary = BuildRecordPreviewData(entity, '1', row);
        const drafts = BuildInitialEditDrafts(summary);
        expect(drafts).toEqual({ Name: 'Coffee', Paid: 'true', Qty: '4', Email: row.Email });
        expect(ComputeQuickEditDiff(summary, drafts)).toEqual({});
        const refreshed: typeof drafts = { ...drafts, Name: 'New name', Qty: '9' };
        expect(ComputeQuickEditDiff(summary, { ...drafts, Qty: '6' }, name => refreshed[name]))
            .toEqual({ Qty: 6 });
        expect(ComputeQuickEditDiff(summary, { ...drafts, Qty: ' ', Paid: 'false', Owner: 'another' }))
            .toEqual({ Qty: null, Paid: false, Owner: 'another' });
        expect(ComputeQuickEditDiff(summary, { Qty: '05' }, () => 5)).toEqual({});
        const custom = new Date('2026-01-01');
        expect(ComputeQuickEditDiff(summary, { Qty: '5' }, () => 4, () => custom)).toEqual({ Qty: custom });
        expect(CoercePreviewDraftValue(' yes ', { TSType: 'boolean' })).toBe(true);
        expect(CoercePreviewDraftValue('invalid', { TSType: 'number' })).toBe('invalid');
    });
});

describe('Row-level avatar/logo/icon support (Pass 2)', () => {
    it('validates safe image URLs and rejects unsafe schemes including javascript and svg data URLs', () => {
        expect(IsSafePreviewImageUrl('https://cdn.example.com/avatar.jpg')).toBe('https://cdn.example.com/avatar.jpg');
        expect(IsSafePreviewImageUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg==');
        expect(IsSafePreviewImageUrl('javascript:alert(1)')).toBeNull();
        expect(IsSafePreviewImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
        expect(IsSafePreviewImageUrl('data:text/html;base64,PGh0bWw+')).toBeNull();
    });

    it('extracts AvatarURL / ExtendedType=Image and RowIconClass while excluding image URLs from text fields', () => {
        const entity = {
            Name: 'People',
            DisplayNameOrName: 'People',
            Icon: 'fa-solid fa-user',
            NameField: { Name: 'FullName', TSType: 'string' },
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, TSType: 'string' },
                { Name: 'FullName', TSType: 'string', DefaultInView: true },
                { Name: 'Email', TSType: 'string', DefaultInView: true },
                { Name: 'AvatarURL', TSType: 'string', ExtendedType: 'Image', DefaultInView: true },
                { Name: 'IconClass', TSType: 'string', DefaultInView: false },
            ],
        };
        const row = {
            ID: 'p-1',
            FullName: 'Henri Dubois',
            Email: 'henri@example.com',
            AvatarURL: 'https://cdn.example.com/henri.png',
            IconClass: 'fa-solid fa-user-tie',
        };
        expect(ExtractPreviewRowImageUrl(entity, row)).toBe('https://cdn.example.com/henri.png');
        expect(ExtractPreviewRowIconClass(entity, row)).toBe('fa-solid fa-user-tie');
        const preview = BuildRecordPreviewData(entity, 'p-1', row);
        expect(preview.ImageURL).toBe('https://cdn.example.com/henri.png');
        expect(preview.RowIconClass).toBe('fa-solid fa-user-tie');
        expect(preview.Fields.some((f) => f.FieldName === 'AvatarURL')).toBe(false);
    });
});
