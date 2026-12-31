import { describe, expect, it, vi } from 'vitest';
import { MJPageEntity } from '@memberjunction/core-entities';
import { PageSettingsPanelComponent } from './page-settings-panel.component';

function makePage(overrides: Partial<MJPageEntity> = {}): MJPageEntity {
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Executive Briefing',
        Slug: 'executive-briefing',
        IsPasswordProtected: false,
        PasswordHint: null,
        PasswordUpdatedAt: null,
        ...overrides,
    } as MJPageEntity;
}

describe('PageSettingsPanelComponent', () => {
    it('validates custom password length (4..100 chars) and emits set/generate/clear events cleanly', () => {
        const component = Object.create(PageSettingsPanelComponent.prototype) as PageSettingsPanelComponent;
        Object.defineProperty(component, 'cdr', { value: { markForCheck: vi.fn() } });
        component.PasswordChangeRequested = { emit: vi.fn() } as unknown as PageSettingsPanelComponent['PasswordChangeRequested'];
        component.RecordOpenRequested = { emit: vi.fn() } as unknown as PageSettingsPanelComponent['RecordOpenRequested'];

        const page = makePage();
        component.Page = page;
        expect(component.RequirePasscode).toBe(false);

        // Enable toggle and test too-short and too-long validation
        component.OnToggleRequirePasscode(true);
        component.OnPasscodeInput('abc');
        component.SaveCustomPasscode();
        expect(component.ValidationError).toContain('at least 4');
        expect(component.PasswordChangeRequested.emit).not.toHaveBeenCalled();

        component.OnPasscodeInput('a'.repeat(101));
        component.SaveCustomPasscode();
        expect(component.ValidationError).toContain('at most 100');
        expect(component.PasswordChangeRequested.emit).not.toHaveBeenCalled();

        // Valid custom passcode + hint
        component.OnPasscodeInput('BOARD-2026-PASS');
        component.OnHintInput('Check your printed card');
        component.SaveCustomPasscode();
        expect(component.ValidationError).toBeNull();
        expect(component.PasswordChangeRequested.emit).toHaveBeenCalledWith(
            expect.objectContaining({
                PageID: page.ID,
                Action: 'set',
                Password: 'BOARD-2026-PASS',
                PasswordHint: 'Check your printed card',
            }),
        );

        // One-click generate emits action='generate' and displays one-time GeneratedPassword on outcome
        component.GeneratePasscode();
        expect(component.PasswordChangeRequested.emit).toHaveBeenCalledWith(
            expect.objectContaining({ PageID: page.ID, Action: 'generate', PasswordHint: 'Check your printed card' }),
        );

        component.LastOutcome = {
            Success: true,
            PageID: page.ID,
            Action: 'generate',
            Message: 'Generated passcode.',
            IsPasswordProtected: true,
            PasswordHint: 'Check your printed card',
            GeneratedPassword: 'CEDAR-7K4M',
        };
        expect(component.GeneratedPassword).toBe('CEDAR-7K4M');
        expect(component.PasscodeInput).toBe('');

        // Clear password emits action='clear'
        component.RemovePassword();
        expect(component.PasswordChangeRequested.emit).toHaveBeenCalledWith(
            expect.objectContaining({ PageID: page.ID, Action: 'clear' }),
        );
    });
});
