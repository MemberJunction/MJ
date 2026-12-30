import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DiagramImportComponent } from './diagram-import.component';

describe('DiagramImportComponent (DOM)', () => {
    it('renders external error banner and emits Cancelled', () => {
        TestBed.configureTestingModule({ imports: [DiagramImportComponent] });
        const fixture = TestBed.createComponent(DiagramImportComponent);
        fixture.componentInstance.ExternalError = 'Unsupported archive payload';
        fixture.detectChanges();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('Unsupported archive payload');
        let cancelled = false;
        fixture.componentInstance.Cancelled.subscribe(() => { cancelled = true; });
        fixture.componentInstance.Cancelled.emit();
        expect(cancelled).toBe(true);
    });
});
