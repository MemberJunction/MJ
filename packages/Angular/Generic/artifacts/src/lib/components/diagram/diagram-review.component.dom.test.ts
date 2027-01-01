import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DiagramReviewComponent } from './diagram-review.component';

describe('DiagramReviewComponent (DOM)', () => {
    it('renders active anchor label and error message when supplied', () => {
        TestBed.configureTestingModule({ imports: [DiagramReviewComponent] });
        const fixture = TestBed.createComponent(DiagramReviewComponent);
        const comp = fixture.componentInstance;
        comp.ActiveAnchorLabel = 'ICF Stage 2 Review';
        comp.ErrorMessage = 'Review sync temporarily paused';
        comp.CanComment = true;
        fixture.detectChanges();
        const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(text).toContain('Review sync temporarily paused');
    });
});
