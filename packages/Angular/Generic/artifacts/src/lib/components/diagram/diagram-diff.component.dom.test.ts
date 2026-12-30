import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DiagramDiffComponent } from './diagram-diff.component';

describe('DiagramDiffComponent (DOM)', () => {
    it('mounts cleanly with empty version inputs', () => {
        TestBed.configureTestingModule({ imports: [DiagramDiffComponent] });
        const fixture = TestBed.createComponent(DiagramDiffComponent);
        fixture.detectChanges();
        expect(fixture.nativeElement).toBeTruthy();
    });
});
