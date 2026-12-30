import { Component, DestroyRef, ElementRef, inject, input, type AfterViewInit } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { MountDiagramStudioCanvas, type DiagramStudioOptions } from '../public-api';

@Component({ standalone: true, selector: 'mj-studio-test-host', template: '' })
class StudioTestHost implements AfterViewInit {
    public readonly Options = input.required<DiagramStudioOptions>();
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly lifecycle = inject(DestroyRef);

    public ngAfterViewInit(): void {
        const canvas = MountDiagramStudioCanvas(this.host.nativeElement, this.Options());
        this.lifecycle.onDestroy(() => canvas.Destroy());
    }
}

describe('Diagram Studio contract', () => {
    it('renders a source document in a standalone host and releases the canvas on teardown', () => {
        TestBed.configureTestingModule({ imports: [StudioTestHost] });
        const fixture = TestBed.createComponent(StudioTestHost);
        const options: DiagramStudioOptions = {
            Document: {
                ID: 'intake', Groups: [], Edges: [],
                Nodes: [{
                    ID: 'review', Kind: 'process', Label: 'Review intake', Ports: [],
                    Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 60 },
                }],
            },
            ReadOnly: true,
        };
        fixture.componentRef.setInput('Options', options);
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelector('.mj-diagram-node')?.textContent).toContain('Review intake');
        fixture.destroy();
        expect(host.childElementCount).toBe(0);
    });
});
