import { describe, it, expect, beforeEach } from 'vitest';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MJCardComponent as PrimitiveCardComponent } from '@memberjunction/ui-primitives-core/angular';
import {
    MJCardGridComponent,
    MJGridCardComponent,
    MJCardTitleDirective,
    MJCardActionsDirective,
    MJCardToolsDirective,
    MJCardFooterDirective,
} from './card-grid.component';

@Component({
    standalone: true,
    imports: [
        MJCardGridComponent,
        MJGridCardComponent,
        PrimitiveCardComponent,
        MJCardTitleDirective,
        MJCardActionsDirective,
        MJCardToolsDirective,
        MJCardFooterDirective,
    ],
    template: `
        <mj-card-grid [(MaximizedCardId)]="maximizedCard">
            <mj-grid-card CardId="card-1" Title="Card One" Icon="fa-solid fa-chart-line" [AllowMaximize]="true">
                <p id="body-1">Content of Card One</p>
                <mj-card id="primitive-card" Level="sunken" Padding="sm">Primitive Card Inside Grid</mj-card>
            </mj-grid-card>
            <mj-grid-card CardId="card-2" Title="Card Two" [AllowMaximize]="true">
                <ng-template mjCardActions>
                    <button id="btn-custom">Action</button>
                </ng-template>
                <p id="body-2">Content of Card Two</p>
                <ng-template mjCardFooter>
                    <span id="footer-2">Footer Two</span>
                </ng-template>
            </mj-grid-card>
        </mj-card-grid>
    `,
})
class TestHostComponent {
    public maximizedCard: string | null = null;
}

describe('MJCardGridComponent & MJGridCardComponent DOM Tests', () => {
    let fixture: ComponentFixture<TestHostComponent>;
    let host: TestHostComponent;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [TestHostComponent],
        }).compileComponents();

        fixture = TestBed.createComponent(TestHostComponent);
        host = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('renders grid cards alongside @memberjunction/ui-primitives-core <mj-card> with zero selector collision', () => {
        const compiled = fixture.nativeElement as HTMLElement;
        expect(compiled.querySelector('#body-1')?.textContent).toContain('Content of Card One');
        expect(compiled.querySelector('#body-2')?.textContent).toContain('Content of Card Two');
        expect(compiled.querySelector('.mj-card__title')?.textContent).toContain('Card One');
        const primitiveCard = compiled.querySelector('#primitive-card');
        expect(primitiveCard).not.toBeNull();
        expect(primitiveCard?.classList.contains('mj-card-sunken')).toBe(true);
    });

    it('delegates base card surface classes to ui-primitives-core ComputeCardProps', () => {
        const compiled = fixture.nativeElement as HTMLElement;
        const gridCards = compiled.querySelectorAll('.mj-grid-card');
        expect(gridCards.length).toBe(2);
        expect(gridCards[0].classList.contains('mj-card')).toBe(true);
        expect(gridCards[0].classList.contains('mj-card-elevated')).toBe(true);
    });

    it('renders custom actions and footer templates', () => {
        const compiled = fixture.nativeElement as HTMLElement;
        expect(compiled.querySelector('#btn-custom')).not.toBeNull();
        expect(compiled.querySelector('#footer-2')?.textContent).toContain('Footer Two');
    });

    it('maximizes a card on toggle button click and hides siblings', () => {
        const compiled = fixture.nativeElement as HTMLElement;
        const toggleButtons = compiled.querySelectorAll<HTMLButtonElement>('.mj-card__toggle-btn');
        expect(toggleButtons.length).toBe(2);

        // Click maximize on Card 1
        toggleButtons[0].click();
        fixture.detectChanges();

        expect(host.maximizedCard).toBe('card-1');
        const cards = compiled.querySelectorAll('.mj-grid-card');
        expect(cards[0].classList.contains('mj-card--maximized')).toBe(true);
        expect(cards[1].classList.contains('mj-card--hidden')).toBe(true);

        // Click restore on Card 1
        const restoreButton = compiled.querySelector<HTMLButtonElement>('.mj-card--maximized .mj-card__toggle-btn');
        restoreButton?.click();
        fixture.detectChanges();

        expect(host.maximizedCard).toBeNull();
        expect(cards[0].classList.contains('mj-card--maximized')).toBe(false);
        expect(cards[1].classList.contains('mj-card--hidden')).toBe(false);
    });

    it('restores on Escape key', () => {
        const compiled = fixture.nativeElement as HTMLElement;
        const toggleButtons = compiled.querySelectorAll<HTMLButtonElement>('.mj-card__toggle-btn');
        toggleButtons[1].click();
        fixture.detectChanges();

        expect(host.maximizedCard).toBe('card-2');
        const cards = compiled.querySelectorAll('.mj-grid-card');
        expect(cards[1].classList.contains('mj-card--maximized')).toBe(true);

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        fixture.detectChanges();

        expect(host.maximizedCard).toBeNull();
        expect(cards[1].classList.contains('mj-card--maximized')).toBe(false);
    });

    it('keeps card-grid styles in card-grid.scss with semantic tokens only and no :has(> .mj-card) collision hack', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const scss = readFileSync(join(__dirname, 'card-grid.scss'), 'utf8');
        const tsSource = readFileSync(join(__dirname, 'card-grid.component.ts'), 'utf8');

        expect(scss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/);
        expect(scss).not.toContain('mj-card:has(> .mj-card)');
        expect(tsSource).not.toContain('CARD_GRID_CSS');
        // Global stylesheet must target the mj-card-grid tag (not :host) with box-sizing: border-box
        expect(scss).not.toContain(':host');
        expect(scss).toMatch(/mj-card-grid\s*\{[^}]*display:\s*flex;[^}]*box-sizing:\s*border-box;/s);
        // Header/title/actions layout blocks must not use !important so host overrides work cleanly
        for (const block of ['&__header', '&__title-group', '&__title-row', '&__actions']) {
            const match = scss.match(new RegExp(`${block}\\s*\\{([^}]*)\\}`));
            expect(match, `expected ${block} block`).not.toBeNull();
            expect(match![1]).not.toContain('!important');
        }
    });
});
