// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MJRecordPreviewCardController,
    MJRecordPreviewPopoverController,
    type RecordPreviewPopoverOptions,
} from '../dom/index.js';
import { BuildInitialEditDrafts, FormatCompactRecordID, type RecordPreviewData } from '../index.js';

const summary: RecordPreviewData = {
    EntityName: 'Contacts', EntityDisplayName: 'Contact', EntityIcon: 'fa-solid fa-user',
    Title: 'Sam <Lee>', RecordID: 'a60573df-bc46-459c-949a-7ac0632ddba1', StatusValue: 'Active',
    CanEditRecord: true, NameFieldName: 'Name', NameFieldEditable: true,
    Fields: [
        { FieldName: 'Email', Label: 'Email', Value: 'sam@example.com', IsWide: true, IsStatusField: false, IsEditable: true, InputType: 'text' },
        { FieldName: 'Age', Label: 'Age', Value: '30', IsStatusField: false, IsEditable: true, InputType: 'number' },
        { FieldName: 'Region', Label: 'Region', Value: 'West', IsStatusField: false, IsEditable: true, InputType: 'select', PossibleValues: ['West', 'South'] },
        { FieldName: 'Active', Label: 'Active', Value: 'Yes', IsStatusField: false, IsEditable: true, InputType: 'boolean', PossibleValues: ['true', 'false'] },
        { FieldName: 'Owner', Label: 'Owner', Value: 'Casey', IsStatusField: false }
    ]
};
const anchor = { top: 100, bottom: 120, left: 50, right: 100, width: 50, height: 20 };

describe('MJRecordPreviewPopoverController', () => {
    let host: HTMLDivElement;
    let controller: MJRecordPreviewPopoverController;
    let options: RecordPreviewPopoverOptions;
    const get = (part: string) => host.querySelector<HTMLElement>('.mj-record-preview-' + part)!;
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    function update(changes: Partial<RecordPreviewPopoverOptions>) {
        options = { ...options, ...changes };
        controller.Update(options);
    }

    beforeEach(() => {
        host = document.createElement('div');
        document.body.append(host);
        options = { AnchorRect: anchor, Summary: summary };
        controller = new MJRecordPreviewPopoverController(host, options);
    });
    afterEach(() => {
        controller.Destroy();
        host.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('renders verified context as text and preserves primary-first keyboard order on updates', () => {
        update({
            Summary: { ...summary, BadgeLabel: 'Dropbox File', BadgeTone: 'document', SubtitlePath: '/Exports/2026' },
            VerificationLabel: 'AI Matched · 94%', VerificationState: 'suggested',
            RationaleSourceLabel: 'Gemini Decision 2', RationaleText: '<img src=x> cited in the message',
            PrimaryActionFirst: true, FooterActions: [
                { ID: 'dismiss', Variant: 'ghost', Label: 'Dismiss', OnClick: vi.fn() },
                { ID: 'open', Label: 'Open', OnClick: vi.fn() },
                { ID: 'confirm', Variant: 'primary', Label: 'Confirm', OnClick: vi.fn() },
            ],
        });
        expect(get('popover').style.width).toBe('454px');
        expect(get('badge').textContent).toBe('Dropbox File');
        expect(get('verification').textContent).toBe('AI Matched · 94%');
        expect(get('source').textContent).toBe('Gemini Decision 2');
        expect(get('explanation').textContent).toContain('<img src=x>');
        expect(get('reason').querySelector('img')).toBeNull();
        expect(get('path').textContent).toBe('/Exports/2026');
        expect(Array.from(get('footer').children, button => button.textContent)).toEqual(['Confirm', 'Open', 'Dismiss']);
        update({ VerificationLabel: 'Confirmed', VerificationState: 'confirmed', SubtitlePath: null });
        expect(get('popover').dataset.verification).toBe('confirmed');
        expect(get('path')).toBeNull();
        expect(get('verification').textContent).toBe('Confirmed');
    });

    it('renders the shared dialog, treats values as text and can reposition without replacing the card', () => {
        const card = get('popover');
        expect(card.role).toBe('dialog');
        expect(card.getAttribute('aria-label')).toBe('Contact preview: Sam <Lee>');
        expect(get('title-text').textContent).toBe(summary.Title);
        expect(get('field--wide').textContent).toContain('sam@example.com');
        expect(get('status-chip').textContent).toBe('Active');
        expect(get('footer')).toBeNull();
        expect(card.style.position).toBe('fixed');
        update({ AnchorRect: { ...anchor, left: 250, top: 700, bottom: 720 } });
        expect(get('popover')).toBe(card);
        expect(card.style.top).toBe('auto');
        expect(card.style.left).toBe('250px');
        update({ Visible: false });
        expect(host.childElementCount).toBe(0);
        update({ Visible: true, IsLoading: true });
        expect(get('loading')).toBeTruthy();
        expect(get('grid')).toBeNull();
        update({ IsLoading: false, Summary: { ...summary, Fields: [] }, AllowQuickEdit: false });
        expect(get('id-row').textContent).toContain(summary.RecordID);
        expect(get('quick-edit-btn')).toBeNull();
        update({ Summary: null });
        expect(host.childElementCount).toBe(0);
    });

    it('uses normal navigation, modified and middle clicks, and the explicit new tab button', () => {
        const navigate = vi.fn();
        update({ OnNavigate: navigate });
        const link = get('title-link');
        link.click();
        for (const key of ['shiftKey', 'ctrlKey', 'metaKey']) link.dispatchEvent(new MouseEvent('click', { [key]: true }));
        link.dispatchEvent(new MouseEvent('auxclick', { button: 1 }));
        link.dispatchEvent(new MouseEvent('auxclick', { button: 2 }));
        get('new-tab-btn').click();
        expect(navigate.mock.calls.map(([event]) => event.OpenInNewTab)).toEqual([false, true, true, true, true, true]);
        expect(navigate).toHaveBeenCalledWith({ EntityName: 'Contacts', RecordID: summary.RecordID, OpenInNewTab: false }, expect.any(MouseEvent));
    });

    it('routes editor changes without replacing focused controls or moving the caret', () => {
        const start = vi.fn();
        const save = vi.fn();
        const cancel = vi.fn();
        const change = vi.fn((name: string, value: string) => update({
            Summary: { ...summary }, EditDrafts: { ...options.EditDrafts, [name]: value }
        }));
        update({ OnDraftChange: change, OnStartEdit: start, OnSaveEdit: save, OnCancelEdit: cancel });
        get('quick-edit-btn').click();
        expect(start).toHaveBeenCalledOnce();
        update({ IsEditing: true, EditDrafts: BuildInitialEditDrafts(summary) });
        expect(get('field-value').textContent).toBe('Casey');
        expect(host.querySelector('input[type=number]')).toBeTruthy();
        const title = get('title-input') as HTMLInputElement;
        title.focus();
        title.value = 'Samuel';
        title.setSelectionRange(3, 3);
        title.dispatchEvent(new Event('input'));
        expect(change).toHaveBeenCalledWith('Name', 'Samuel');
        expect(document.activeElement).toBe(title);
        expect(title.selectionStart).toBe(3);
        const active = host.querySelector<HTMLSelectElement>('[aria-label="Edit Active"]')!;
        active.focus();
        active.value = 'false';
        active.dispatchEvent(new Event('change'));
        expect(active.selectedOptions[0]?.textContent).toBe('No');
        expect(change).toHaveBeenCalledWith('Active', 'false');
        expect(document.activeElement).toBe(active);
        get('btn--secondary').click();
        get('quick-edit-btn').click();
        expect(cancel).toHaveBeenCalledTimes(2);
        get('btn--primary').click();
        update({ IsSavingEdit: true });
        get('btn--primary').click();
        expect(save).toHaveBeenCalledOnce();
        expect(host.querySelectorAll('input:enabled, select:enabled')).toHaveLength(0);
        update({ IsSavingEdit: false, EditErrorMessage: 'Try again' });
        expect(host.querySelector('[role=alert]')?.textContent).toBe('Try again');
    });

    it('protects edits on mouse leave, cancels on Escape, and removes listeners on destroy', () => {
        const enter = vi.fn(), leave = vi.fn(), cancel = vi.fn(), close = vi.fn();
        update({ OnMouseEnter: enter, OnMouseLeave: leave, OnCancelEdit: cancel, OnClose: close });
        const card = get('popover');
        card.dispatchEvent(new MouseEvent('mouseenter'));
        card.dispatchEvent(new MouseEvent('mouseleave'));
        escape();
        update({ IsEditing: true });
        card.dispatchEvent(new MouseEvent('mouseleave'));
        escape();
        controller.Destroy();
        controller.Update(options);
        card.dispatchEvent(new MouseEvent('mouseenter'));
        escape();
        expect(host.childElementCount).toBe(0);
        for (const callback of [enter, leave, cancel, close]) expect(callback).toHaveBeenCalledOnce();
    });

    it('copies the full key, confirms success temporarily and clears the timer on teardown', async () => {
        vi.useFakeTimers();
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        const pill = get('copy-id');
        pill.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(writeText).toHaveBeenCalledWith(summary.RecordID);
        vi.advanceTimersByTime(1499);
        expect(pill.textContent).toBe('Copied!');
        vi.advanceTimersByTime(1);
        expect(pill.textContent).toBe(FormatCompactRecordID(summary.RecordID));
        await controller.CopyRecordID();
        controller.Destroy();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores stale and rejected clipboard writes', async () => {
        const copied = vi.fn();
        const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'));
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        update({ OnCopiedChange: copied });
        const pending = controller.CopyRecordID();
        update({ Summary: { ...summary, RecordID: 'B' } });
        await pending;
        await controller.CopyRecordID();
        expect(copied).not.toHaveBeenCalled();
        expect(get('copy-id').textContent).toBe('B');
    });

    it('renders host FooterActions when viewing and hides them during loading or Quick Edit', () => {
        const onConfirm = vi.fn();
        const onDismiss = vi.fn();
        update({
            FooterActions: [
                { ID: 'confirm', Label: 'Confirm', Icon: 'fa-solid fa-check', TestId: 'custom-confirm', OnClick: onConfirm },
                { ID: 'dismiss', Label: 'Dismiss', Variant: 'secondary', TestId: 'custom-dismiss', Disabled: true, OnClick: onDismiss },
            ],
        });
        const confirmBtn = host.querySelector<HTMLButtonElement>('[data-testid="custom-confirm"]')!;
        const dismissBtn = host.querySelector<HTMLButtonElement>('[data-testid="custom-dismiss"]')!;
        expect(confirmBtn).not.toBeNull();
        expect(dismissBtn.disabled).toBe(true);
        confirmBtn.click();
        expect(onConfirm).toHaveBeenCalledOnce();

        // Hidden while loading
        update({ IsLoading: true });
        expect(host.querySelector('[data-testid="custom-confirm"]')).toBeNull();

        // Hidden while Quick Editing
        update({ IsLoading: false, IsEditing: true });
        expect(host.querySelector('[data-testid="custom-confirm"]')).toBeNull();
    });

    it('preserves keyboard focus inside the popover across Loading->Resolved and Edit->Saving->View transitions', () => {
        // 1. Focus inside card while loading -> stays inside card when resolved
        update({ IsLoading: true });
        const copyWhileLoading = get('copy-id');
        copyWhileLoading.focus();
        expect(document.activeElement).toBe(copyWhileLoading);
        update({ IsLoading: false });
        const copyAfterResolve = get('copy-id');
        expect(document.activeElement).toBe(copyAfterResolve);

        // 2. Enter edit mode, focus Save, transition to IsSavingEdit (all controls disabled -> parked on card), then back to view -> restored to Quick Edit
        update({ IsEditing: true });
        const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Save')!;
        saveBtn.focus();
        expect(document.activeElement).toBe(saveBtn);
        update({ IsEditing: true, IsSavingEdit: true });
        expect(get('popover').contains(document.activeElement)).toBe(true);
        update({ IsEditing: false, IsSavingEdit: false });
        expect(document.activeElement).toBe(get('quick-edit-btn'));
    });

    it('renders inline/docked cards via MJRecordPreviewCardController without AnchorRect and supports FooterActions', () => {
        const inlineHost = document.createElement('div');
        document.body.appendChild(inlineHost);
        const onConfirm = vi.fn();
        const cardCtrl = new MJRecordPreviewCardController(inlineHost, {
            Summary: summary,
            AllowQuickEdit: true,
            FooterActions: [{ ID: 'confirm', Label: 'Confirm', TestId: 'card-confirm-btn', OnClick: onConfirm }],
        });
        const cardEl = inlineHost.querySelector('.mj-record-preview-card');
        expect(cardEl).not.toBeNull();
        expect(cardEl?.getAttribute('role')).toBe('article');
        expect(cardEl?.getAttribute('data-mj-ui-name')).toBe('MJRecordPreviewCardController');
        expect(cardEl?.textContent).toContain('Sam <Lee>');
        const confirmBtn = inlineHost.querySelector<HTMLButtonElement>('[data-testid="card-confirm-btn"]');
        expect(confirmBtn).not.toBeNull();
        confirmBtn!.click();
        expect(onConfirm).toHaveBeenCalledTimes(1);
        cardCtrl.Destroy();
        expect(inlineHost.querySelector('.mj-record-preview-card')).toBeNull();
        inlineHost.remove();
    });
});

describe('Row-level avatar rendering and fallback (Pass 2)', () => {
    it('renders row-level avatar thumbnail with onerror fallback to EntityIcon', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJRecordPreviewPopoverController(host, {
            Mode: 'inline',
            Summary: {
                EntityName: 'People',
                EntityDisplayName: 'People',
                EntityIcon: 'fa-solid fa-user',
                RecordID: 'p-42',
                Title: 'Henri Dubois',
                StatusValue: 'Active',
                ImageURL: 'https://cdn.example.com/henri.jpg',
                Fields: [{ FieldName: 'Email', Label: 'Email', Value: 'henri@example.com', IsStatusField: false }],
            },
        });
        try {
            const img = host.querySelector<HTMLImageElement>('.mj-record-preview-avatar-img');
            expect(img).toBeTruthy();
            expect(img!.src).toBe('https://cdn.example.com/henri.jpg');
            img!.dispatchEvent(new Event('error'));
            expect(host.querySelector('.mj-record-preview-avatar-img')).toBeNull();
            expect(host.querySelector('.mj-record-preview-icon-wrap i.fa-user')).toBeTruthy();
        } finally {
            ctrl.Destroy();
            host.remove();
        }
    });
});
