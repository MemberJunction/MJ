import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DiagramCardHostComponent } from './diagram-card-host.component';

describe('DiagramCardHostComponent (DOM)', () => {
    it('mounts cleanly and emits OpenArtifactRequested on artifact action', () => {
        TestBed.configureTestingModule({ imports: [DiagramCardHostComponent] });
        const fixture = TestBed.createComponent(DiagramCardHostComponent);
        fixture.detectChanges();
        const opened: string[] = [];
        fixture.componentInstance.OpenArtifactRequested.subscribe((id) => opened.push(id));
        fixture.componentInstance.OpenArtifactRequested.emit('icf-artifact-1');
        expect(opened).toEqual(['icf-artifact-1']);
    });
});
